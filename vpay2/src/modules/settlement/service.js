const ApiError = require('../../core/ApiError.js');
const { findGatewayByCode } = require('../../database/dbo/gatewayDBO.js');
const { withTransaction } = require('../../database/index.js');
const Gateway = require('../../database/models/gateway.js');
const GatewayTransaction = require('../../database/models/gatewayTransaction.js');
const Payment = require('../../database/models/payment.js');
const Settlement = require('../../database/models/settlement.js');
const SettlementItem = require('../../database/models/settlementItem.js');
const { lockManager, lockKey } = require('../../shared/lock/index.js');
const { recordActivity } = require('../../shared/utils/activity.js');
const { newId, randomDigits } = require('../../shared/utils/ids.js');
const { extraLogger } = require('../../shared/utils/logger.js');
const { formatMinor, sumMinor } = require('../../shared/utils/money.js');
const { parsePagination, parseSort, paginate, dateRangeFilter } = require('../../shared/utils/pagination.js');
const { ok, created, page, fail, unwrap } = require('../../shared/utils/serviceResult.js');
const { ActivityActions, ActivityResourceTypes } = require('../../types/activityActions.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');
const { ErrorCodes } = require('../../types/errorCodes.js');
const { GatewayTxnKind, GatewayTxnStatus } = require('../../types/gatewayOutcome.js');
const { DEFAULT_CURRENCY } = require('../../types/paymentMethods.js');
const { PaymentStatus } = require('../../types/paymentStatus.js');
const { SettlementStatus } = require('../../types/reconciliation.js');
const { StepStatus } = require('../../types/stepStatus.js');
const ledgerService = require('../ledger/service.js');

/**
 * Gateway settlements (docs/CONTRACT.md sections 12.5, 13.12).
 *
 * A settlement is the gateway paying PayFlow what it holds for one currency: captured payments
 * minus gateway fees minus processed refunds, taken from the gateway's own records
 * (`gateway_transactions`). Generation runs under `lockKey.settlement(gatewayCode)` and writes the
 * settlement, its items, the `settlementId` marks on the gateway records and the ledger posting in
 * ONE database transaction. The unique index on `SettlementItem.gatewayTransactionId` and the
 * guarded `settlementId: null` update make settling a gateway record twice impossible even
 * without the lock.
 */

const SETTLEMENT_LOCK_TTL_MS = 30000;
const REFERENCE_ATTEMPTS = 20;
const SETTLEMENT_SORT_FIELDS = ['createdAt', 'netAmount'];
const ITEM_SORT_FIELDS = ['occurredAt'];

/** Rows of a gateway + currency that a settlement cut at `periodEnd` would pay out. */
function unsettledFilter(gatewayCode, currency, periodEnd) {
	return {
		gatewayCode,
		currency,
		settlementId: null,
		$or: [
			{ kind: GatewayTxnKind.PAYMENT, status: GatewayTxnStatus.CAPTURED, capturedAt: { $lt: periodEnd } },
			{ kind: GatewayTxnKind.REFUND, status: GatewayTxnStatus.PROCESSED, processedAt: { $lt: periodEnd } },
		],
	};
}

/** The settled amount of one gateway record. */
function settledAmountOf(row) {
	if (row.kind === GatewayTxnKind.REFUND) return row.amount;
	return row.amountCaptured > 0 ? row.amountCaptured : row.amount;
}

/** One SettlementItem per gateway record: payment net = amount - fee, refund net = -amount. */
function buildItem(row, settlementId) {
	const isRefund = row.kind === GatewayTxnKind.REFUND;
	const amount = settledAmountOf(row);
	const fee = isRefund ? 0 : (row.fee ?? 0);
	return {
		_id: newId('settlementItem'),
		settlementId,
		gatewayCode: row.gatewayCode,
		kind: row.kind,
		gatewayTransactionId: row._id,
		gatewayRef: row.gatewayRef,
		gatewayRefundRef: row.gatewayRefundRef ?? null,
		paymentId: row.paymentId,
		refundId: row.refundId ?? null,
		merchantId: row.merchantId ?? null,
		currency: row.currency,
		amount,
		fee,
		net: isRefund ? -amount : amount - fee,
		occurredAt: (isRefund ? row.processedAt : row.capturedAt) ?? row.createdAt,
	};
}

/** Totals of a batch of items (all integers, minor units). */
function totalsOf(items) {
	const payments = items.filter((item) => item.kind === GatewayTxnKind.PAYMENT);
	const refunds = items.filter((item) => item.kind === GatewayTxnKind.REFUND);
	const grossAmount = sumMinor(payments.map((item) => item.amount));
	const feeAmount = sumMinor(payments.map((item) => item.fee));
	const refundAmount = sumMinor(refunds.map((item) => item.amount));
	return {
		grossAmount,
		feeAmount,
		refundAmount,
		netAmount: grossAmount - feeAmount - refundAmount,
		paymentCount: payments.length,
		refundCount: refunds.length,
	};
}

/**
 * Gateway fees of payments PayFlow never booked a capture for: charges that turned up after the
 * payment was FAILED / CANCELLED and were reversed (the gateway keeps its fee on them). Nothing is
 * receivable for these payments, so their fee is posted as a platform expense.
 * @returns {Promise<number>} minor units
 */
async function absorbedFeesOf(items, session) {
	const charged = items.filter((item) => item.kind === GatewayTxnKind.PAYMENT && item.fee > 0 && item.paymentId);
	if (charged.length === 0) return 0;
	const unbooked = await Payment.find({
		_id: { $in: [...new Set(charged.map((item) => item.paymentId))] },
		status: { $in: [PaymentStatus.FAILED, PaymentStatus.CANCELLED] },
	})
		.select('_id')
		.session(session)
		.lean();
	const ids = new Set(unbooked.map((payment) => payment._id));
	return sumMinor(charged.filter((item) => ids.has(item.paymentId)).map((item) => item.fee));
}

/** `STL-<GATEWAY CODE UPPERCASE>-<YYYYMMDD>-<4 digits>`, unique among the stored settlements. */
async function newReference(gatewayCode, session) {
	const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
	for (let attempt = 0; attempt < REFERENCE_ATTEMPTS; attempt++) {
		const reference = `STL-${gatewayCode.toUpperCase()}-${day}-${randomDigits(4)}`;
		const taken = await Settlement.exists({ reference }).session(session);
		if (!taken) return reference;
	}
	throw ApiError.internal('Could not allocate a unique settlement reference', ErrorCodes.INTERNAL_ERROR);
}

/**
 * The transaction body of a generation: select, insert settlement + items, mark the gateway
 * records, post to the ledger, mark POSTED. Safe to re-run (withTransaction retries it whole).
 * @returns {Promise<object|null>} the posted settlement, or null when there is nothing to settle
 */
async function settleBatch({ gatewayCode, currency, periodEnd }, ctx, session) {
	const rows = await GatewayTransaction.find(unsettledFilter(gatewayCode, currency, periodEnd))
		.sort({ createdAt: 1, _id: 1 })
		.session(session)
		.lean();
	if (rows.length === 0) return null;

	const settlementId = newId('settlement');
	const items = rows.map((row) => buildItem(row, settlementId));
	const totals = totalsOf(items);
	const absorbedFeeAmount = await absorbedFeesOf(items, session);
	const periodStart = new Date(Math.min(...items.map((item) => item.occurredAt.getTime())));
	const reference = await newReference(gatewayCode, session);

	await Settlement.create(
		[
			{
				_id: settlementId,
				gatewayCode,
				currency,
				reference,
				periodStart,
				periodEnd,
				status: SettlementStatus.GENERATED,
				...totals,
				absorbedFeeAmount,
				createdBy: ctx?.actor?.id ?? null,
			},
		],
		{ session }
	);
	await SettlementItem.insertMany(items, { session });

	// Guarded mark: a record that another settlement took in the meantime is not matched, and the
	// count check aborts the whole transaction.
	const settledAt = new Date();
	const marked = await GatewayTransaction.updateMany(
		{ _id: { $in: rows.map((row) => row._id) }, settlementId: null },
		{ $set: { settlementId, settledAt } },
		{ session }
	);
	if (marked.modifiedCount !== rows.length) {
		throw ApiError.conflict(
			'Some gateway transactions were settled by another operation. Retry shortly.',
			ErrorCodes.CONCURRENT_MODIFICATION
		);
	}

	const { transaction } = unwrap(
		await ledgerService.postSettlement(
			{ settlementId, gatewayCode, currency, netAmount: totals.netAmount, absorbedFeeAmount },
			{ session, requestId: ctx?.requestId }
		)
	);

	const settlement = await Settlement.findOneAndUpdate(
		{ _id: settlementId },
		{ $set: { status: SettlementStatus.POSTED, ledgerTransactionId: transaction?._id ?? null, postedAt: new Date() } },
		{ returnDocument: 'after', session }
	).lean();

	await recordActivity({
		ctx,
		action: ActivityActions.SETTLEMENT_GENERATED,
		resourceType: ActivityResourceTypes.SETTLEMENT,
		resourceId: settlementId,
		merchantId: null,
		description: `Settlement ${reference} generated for ${gatewayCode}: net ${formatMinor(totals.netAmount, currency)}`,
		metadata: { gatewayCode, currency, ...totals },
		session,
	});
	return settlement;
}

/**
 * Generates and posts the settlement of one gateway and currency: every captured payment and
 * processed refund of the gateway that is not settled yet and happened before `periodEnd`.
 *
 * @param {{ gatewayCode: string, currency?: string, periodEnd?: Date }} input
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} 201 -> Settlement; 404 GATEWAY_NOT_FOUND, 409 RESOURCE_LOCKED,
 *          422 NOTHING_TO_SETTLE
 */
async function generateSettlement(input, ctx) {
	const gatewayCode = input.gatewayCode;
	const currency = input.currency ?? DEFAULT_CURRENCY;
	const periodEnd = input.periodEnd ?? new Date();

	const gateway = await findGatewayByCode(gatewayCode);
	if (!gateway) {
		return fail(HttpStatus.NOT_FOUND, `Gateway ${gatewayCode} not found`, ErrorCodes.GATEWAY_NOT_FOUND, {
			gatewayCode,
		});
	}

	let settlement;
	try {
		settlement = await lockManager.withLock(
			lockKey.settlement(gatewayCode),
			() => withTransaction((session) => settleBatch({ gatewayCode, currency, periodEnd }, ctx, session)),
			{ ttlMs: SETTLEMENT_LOCK_TTL_MS, waitMs: 0 }
		);
	} catch (error) {
		if (ApiError.isApiError(error) && error.code === ErrorCodes.RESOURCE_LOCKED) {
			return fail(
				HttpStatus.CONFLICT,
				`A settlement for ${gatewayCode} is already being generated`,
				ErrorCodes.RESOURCE_LOCKED,
				{ gatewayCode }
			);
		}
		throw error;
	}

	if (!settlement) {
		return fail(
			HttpStatus.UNPROCESSABLE_ENTITY,
			`Nothing to settle for ${gatewayCode} in ${currency}`,
			ErrorCodes.NOTHING_TO_SETTLE,
			{ gatewayCode, currency, periodEnd }
		);
	}

	extraLogger(
		ctx?.requestId,
		{ gatewayCode, currency, amount: settlement.netAmount, status: settlement.status },
		{
			settlementId: settlement._id,
			reference: settlement.reference,
			paymentCount: settlement.paymentCount,
			refundCount: settlement.refundCount,
			grossAmount: settlement.grossAmount,
			feeAmount: settlement.feeAmount,
			refundAmount: settlement.refundAmount,
			netAmount: settlement.netAmount,
			ledgerTransactionId: settlement.ledgerTransactionId,
		},
		StepStatus.SETTLEMENT_GENERATED
	);
	return created(settlement, 'Settlement generated');
}

/**
 * GET /core/settlements/pending: what a generation would settle right now, per gateway.
 * @param {{ currency?: string }} query
 * @returns {Promise<object>} 200 -> [{ gatewayCode, currency, paymentCount, refundCount,
 *          grossAmount, feeAmount, refundAmount, netAmount }] (gateways with nothing pending omitted)
 */
async function getPendingSettlements(query = {}) {
	const currency = query.currency ?? DEFAULT_CURRENCY;
	const gatewayCodes = await Gateway.distinct('code');
	const now = new Date();
	const rows = await GatewayTransaction.aggregate([
		// Leading fields of { gatewayCode, currency, settlementId, kind, status }.
		{ $match: { ...unsettledFilter({ $in: gatewayCodes }, currency, now) } },
		{
			$group: {
				_id: '$gatewayCode',
				paymentCount: { $sum: { $cond: [{ $eq: ['$kind', GatewayTxnKind.PAYMENT] }, 1, 0] } },
				refundCount: { $sum: { $cond: [{ $eq: ['$kind', GatewayTxnKind.REFUND] }, 1, 0] } },
				grossAmount: {
					$sum: {
						$cond: [
							{ $eq: ['$kind', GatewayTxnKind.PAYMENT] },
							{ $cond: [{ $gt: ['$amountCaptured', 0] }, '$amountCaptured', '$amount'] },
							0,
						],
					},
				},
				feeAmount: { $sum: { $cond: [{ $eq: ['$kind', GatewayTxnKind.PAYMENT] }, '$fee', 0] } },
				refundAmount: { $sum: { $cond: [{ $eq: ['$kind', GatewayTxnKind.REFUND] }, '$amount', 0] } },
			},
		},
		{ $sort: { _id: 1 } },
	]);
	return ok(
		rows.map((row) => ({
			gatewayCode: row._id,
			currency,
			paymentCount: row.paymentCount,
			refundCount: row.refundCount,
			grossAmount: row.grossAmount,
			feeAmount: row.feeAmount,
			refundAmount: row.refundAmount,
			netAmount: row.grossAmount - row.feeAmount - row.refundAmount,
		}))
	);
}

function invalidSort(allowed) {
	const message = `sort must be one of: ${allowed.join(', ')}`;
	return fail(HttpStatus.BAD_REQUEST, message, ErrorCodes.VALIDATION_ERROR, { issues: [{ path: 'sort', message }] });
}

function settlementNotFound(settlementId) {
	return fail(HttpStatus.NOT_FOUND, 'Settlement not found', ErrorCodes.NOT_FOUND, {
		resource: 'Settlement',
		id: settlementId,
	});
}

/**
 * GET /core/settlements
 * @param {{ page?: number, limit?: number, sort?: string, from?: Date, to?: Date, gatewayCode?: string,
 *           status?: string[], currency?: string }} query
 * @returns {Promise<object>} page of Settlement
 */
async function listSettlements(query = {}) {
	const { page: currentPage, limit } = parsePagination(query);
	const { sort } = parseSort(query.sort, SETTLEMENT_SORT_FIELDS, '-createdAt');
	if (!sort) return invalidSort(SETTLEMENT_SORT_FIELDS);

	const filter = { ...dateRangeFilter(query.from, query.to) };
	if (query.gatewayCode) filter.gatewayCode = query.gatewayCode;
	if (query.status?.length > 0) filter.status = { $in: query.status };
	if (query.currency) filter.currency = query.currency;

	const { items, pagination } = await paginate(Settlement, filter, { page: currentPage, limit, sort });
	return page(items, pagination);
}

/**
 * GET /core/settlements/:settlementId
 * @param {string} settlementId
 * @returns {Promise<object>} Settlement or 404 NOT_FOUND
 */
async function getSettlement(settlementId) {
	const settlement = await Settlement.findById(settlementId).lean();
	if (!settlement) return settlementNotFound(settlementId);
	return ok(settlement);
}

/**
 * GET /core/settlements/:settlementId/items
 * @param {string} settlementId
 * @param {{ page?: number, limit?: number, sort?: string, kind?: string[] }} query
 * @returns {Promise<object>} page of SettlementItem, or 404 NOT_FOUND
 */
async function listSettlementItems(settlementId, query = {}) {
	const exists = await Settlement.exists({ _id: settlementId });
	if (!exists) return settlementNotFound(settlementId);

	const { page: currentPage, limit } = parsePagination(query);
	const { sort } = parseSort(query.sort, ITEM_SORT_FIELDS, 'occurredAt');
	if (!sort) return invalidSort(ITEM_SORT_FIELDS);

	const filter = { settlementId };
	if (query.kind?.length > 0) filter.kind = { $in: query.kind };
	const { items, pagination } = await paginate(SettlementItem, filter, { page: currentPage, limit, sort });
	return page(items, pagination);
}

Object.assign(module.exports, {
	generateSettlement,
	getPendingSettlements,
	listSettlements,
	getSettlement,
	listSettlementItems,
});
