const { GatewayTxnKind, GatewayTxnStatus } = require('../../types/gatewayOutcome.js');
const { isDuplicateKeyError } = require('../index.js');
const GatewayTransaction = require('../models/gatewayTransaction.js');

/**
 * Writes the acquirer's own records into `gateway_transactions` - the external side that
 * settlements are generated from. Acquirer clients call these
 * with what the ACQUIRER reported (API responses, verified callbacks, the transaction sync); nothing
 * written here is PayFlow's own guess.
 *
 * Merging rules (webhooks arrive out of order, the sync job re-reads old records):
 *  - a status never moves backwards: PENDING < FAILED < AUTHORIZED < CAPTURED / VOIDED
 *    (a failed charge can still become authorized - "late authorization" - but a captured one
 *    never becomes authorized again); refunds: PENDING < PROCESSED / FAILED
 *  - amounts that only grow (amountRefunded, fee, tax) keep their largest reported value
 *  - settlement fields are never touched here
 */

const PAYMENT_STATUS_RANK = Object.freeze({
	[GatewayTxnStatus.PENDING]: 0,
	[GatewayTxnStatus.FAILED]: 1,
	[GatewayTxnStatus.AUTHORIZED]: 2,
	[GatewayTxnStatus.CAPTURED]: 3,
	[GatewayTxnStatus.VOIDED]: 3,
});

const REFUND_STATUS_RANK = Object.freeze({
	[GatewayTxnStatus.PENDING]: 0,
	[GatewayTxnStatus.FAILED]: 1,
	[GatewayTxnStatus.PROCESSED]: 1,
});

const LIVE_STATUSES = [GatewayTxnStatus.AUTHORIZED, GatewayTxnStatus.CAPTURED];

/**
 * @typedef {object} GatewayPaymentRecord the acquirer's view of one charge (or of an order that
 *          has no charge yet: gatewayPaymentRef null)
 * @property {string} gatewayCode
 * @property {string} gatewayRef          the reference PayFlow keeps on the payment (Razorpay: order id)
 * @property {string|null} gatewayPaymentRef the charge id (Razorpay: pay_...)
 * @property {string|null} [paymentId]    PayFlow payment id, when the acquirer echoes it
 * @property {string|null} [attemptId]
 * @property {string|null} [merchantId]
 * @property {string|null} [method]
 * @property {string} currency
 * @property {number} amount
 * @property {number} [amountCaptured]
 * @property {number} [amountRefunded]
 * @property {number} [fee]
 * @property {number} [tax]
 * @property {string} status              GatewayTxnStatus
 * @property {string|null} [gatewayStatus] the acquirer's own status word
 * @property {string|null} [errorCode]    GatewayErrorCode of a failed charge
 * @property {string} source              API | WEBHOOK | SYNC | CHECKOUT
 * @property {boolean} [demo]
 */

/**
 * @typedef {object} GatewayRefundRecord
 * @property {string} gatewayCode
 * @property {string|null} gatewayRef      the refunded payment's gatewayRef, when known
 * @property {string} gatewayRefundRef
 * @property {string|null} gatewayPaymentRef the refunded charge
 * @property {string|null} [paymentId]
 * @property {string|null} [refundId]
 * @property {boolean} [reversal]         a charge PayFlow reversed, not one of its refunds
 * @property {string|null} [merchantId]
 * @property {string} currency
 * @property {number} amount
 * @property {string} status              PENDING | PROCESSED | FAILED
 * @property {string|null} [gatewayStatus]
 * @property {string|null} [errorCode]
 * @property {string} source
 * @property {boolean} [demo]
 */

const max = (a, b) => Math.max(Number.isSafeInteger(a) ? a : 0, Number.isSafeInteger(b) ? b : 0);

/** @private the $set of a payment record merged onto an existing row (or a new one) */
function paymentChanges(existing, record, now) {
	const set = { source: record.source, lastSyncedAt: now };
	const currentRank = existing ? (PAYMENT_STATUS_RANK[existing.status] ?? 0) : -1;
	const incomingRank = PAYMENT_STATUS_RANK[record.status] ?? 0;
	const advances = incomingRank >= currentRank;

	if (record.gatewayPaymentRef) set.gatewayPaymentRef = record.gatewayPaymentRef;
	if (record.method && !existing?.method) set.method = record.method;
	if (record.merchantId && !existing?.merchantId) set.merchantId = record.merchantId;
	if (Number.isSafeInteger(record.amount)) set.amount = record.amount;
	set.amountRefunded = max(existing?.amountRefunded, record.amountRefunded);
	set.fee = max(existing?.fee, record.fee);
	set.tax = max(existing?.tax, record.tax);
	if (record.demo) set.demo = true;

	if (advances) {
		set.status = record.status;
		set.gatewayStatus = record.gatewayStatus ?? null;
		set.errorCode = record.status === GatewayTxnStatus.FAILED ? (record.errorCode ?? null) : null;
		if (Number.isSafeInteger(record.amountCaptured)) set.amountCaptured = record.amountCaptured;
		if (LIVE_STATUSES.includes(record.status) && !existing?.authorizedAt) set.authorizedAt = now;
		if (record.status === GatewayTxnStatus.CAPTURED && !existing?.capturedAt) set.capturedAt = now;
		if (record.status === GatewayTxnStatus.FAILED && !existing?.failedAt) set.failedAt = now;
		if (record.status === GatewayTxnStatus.VOIDED && !existing?.voidedAt) set.voidedAt = now;
	}
	return set;
}

/** @private */
async function updateRow(row, set) {
	return GatewayTransaction.findOneAndUpdate({ _id: row._id }, { $set: set }, { returnDocument: 'after' })
		.lean()
		.exec();
}

/** @private inserts a row; a concurrent insert of the same unique key is reported as null */
async function insertRow(doc) {
	try {
		const [created] = await GatewayTransaction.create([doc]);
		return created.toObject();
	} catch (error) {
		if (isDuplicateKeyError(error)) return null;
		throw error;
	}
}

/** @returns {Promise<object|null>} the attempt row of an order (the one PayFlow created it for) */
async function findOrderRow(gatewayCode, gatewayRef) {
	if (!gatewayRef) return null;
	return GatewayTransaction.findOne({
		gatewayCode,
		gatewayRef,
		kind: GatewayTxnKind.PAYMENT,
		attemptId: { $type: 'string' },
	})
		.sort({ createdAt: 1 })
		.lean()
		.exec();
}

/** @returns {Promise<object|null>} the PAYMENT row of one charge */
async function findChargeRow(gatewayCode, gatewayPaymentRef) {
	if (!gatewayPaymentRef) return null;
	return GatewayTransaction.findOne({ gatewayCode, gatewayPaymentRef, kind: GatewayTxnKind.PAYMENT }).lean().exec();
}

/** @returns {Promise<object|null>} the PAYMENT row written for one PayFlow attempt */
async function findAttemptRow(gatewayCode, attemptId) {
	if (!attemptId) return null;
	return GatewayTransaction.findOne({ gatewayCode, attemptId, kind: GatewayTxnKind.PAYMENT }).lean().exec();
}

/** @returns {Promise<object|null>} the newest PAYMENT row of a PayFlow payment */
async function findLatestPaymentRow(gatewayCode, paymentId) {
	if (!paymentId) return null;
	return GatewayTransaction.findOne({ gatewayCode, paymentId, kind: GatewayTxnKind.PAYMENT })
		.sort({ createdAt: -1 })
		.lean()
		.exec();
}

/** @returns {Promise<object|null>} the REFUND row of a PayFlow refund or of an acquirer refund id */
async function findRefundRow(gatewayCode, { gatewayRefundRef, refundId } = {}) {
	if (gatewayRefundRef) {
		const row = await GatewayTransaction.findOne({ gatewayCode, gatewayRefundRef, kind: GatewayTxnKind.REFUND })
			.lean()
			.exec();
		if (row) return row;
	}
	if (refundId) return GatewayTransaction.findOne({ gatewayCode, refundId, kind: GatewayTxnKind.REFUND }).lean().exec();
	return null;
}

/**
 * Records an order / attempt the acquirer accepted but nobody has paid yet (status PENDING).
 * Idempotent on (gatewayCode, attemptId).
 * @param {GatewayPaymentRecord} record must carry attemptId and paymentId
 * @returns {Promise<object>} the row
 */
async function recordOrder(record) {
	const existing = await findAttemptRow(record.gatewayCode, record.attemptId);
	if (existing) return existing;
	const inserted = await insertRow({
		gatewayCode: record.gatewayCode,
		kind: GatewayTxnKind.PAYMENT,
		gatewayRef: record.gatewayRef,
		gatewayPaymentRef: null,
		paymentId: record.paymentId,
		attemptId: record.attemptId,
		merchantId: record.merchantId ?? null,
		method: record.method ?? null,
		currency: record.currency,
		amount: record.amount,
		status: GatewayTxnStatus.PENDING,
		gatewayStatus: record.gatewayStatus ?? null,
		source: record.source,
		lastSyncedAt: new Date(),
		demo: record.demo === true,
	});
	return inserted ?? findAttemptRow(record.gatewayCode, record.attemptId);
}

/**
 * Records what the acquirer reports about one charge. Finds its row by the charge id; a charge
 * seen for the first time takes the order's attempt row when that row has no charge yet (or only
 * a failed one, which then moves to a row of its own); any further charge of the same order gets
 * its own row - so a second live charge stays visible.
 *
 * @param {GatewayPaymentRecord} record
 * @returns {Promise<object|null>} the row as stored
 */
async function recordPayment(record, attempt = 0) {
	const now = new Date();
	const byCharge = await findChargeRow(record.gatewayCode, record.gatewayPaymentRef);
	if (byCharge) return updateRow(byCharge, paymentChanges(byCharge, record, now));

	const orderRow = await findOrderRow(record.gatewayCode, record.gatewayRef);
	if (orderRow && !orderRow.gatewayPaymentRef) {
		const claimed = await GatewayTransaction.findOneAndUpdate(
			{ _id: orderRow._id, gatewayPaymentRef: null },
			{ $set: paymentChanges(orderRow, record, now) },
			{ returnDocument: 'after' }
		)
			.lean()
			.exec();
		if (claimed) return claimed;
		// Somebody else attached a charge meanwhile: start over.
		if (attempt < 2) return recordPayment(record, attempt + 1);
	}

	const incomingLive = LIVE_STATUSES.includes(record.status);
	if (orderRow && orderRow.gatewayPaymentRef && !LIVE_STATUSES.includes(orderRow.status) && incomingLive) {
		// The attempt row holds a failed / unpaid charge and a live one arrives: the live charge is
		// the attempt's result; the earlier one keeps a row of its own.
		const { _id: _ignored, createdAt: _c, updatedAt: _u, ...previous } = orderRow;
		await insertRow({ ...previous, attemptId: null, settlementId: null, settledAt: null });
		const reset = {
			gatewayPaymentRef: null,
			status: GatewayTxnStatus.PENDING,
			errorCode: null,
			failedAt: null,
			amountRefunded: 0,
			fee: 0,
			tax: 0,
		};
		const fresh = { ...orderRow, ...reset };
		return updateRow(orderRow, { ...reset, ...paymentChanges(fresh, record, now) });
	}

	const inserted = await insertRow({
		gatewayCode: record.gatewayCode,
		kind: GatewayTxnKind.PAYMENT,
		gatewayRef: record.gatewayRef ?? record.gatewayPaymentRef,
		paymentId: record.paymentId ?? orderRow?.paymentId ?? `external:${record.gatewayPaymentRef}`,
		attemptId: null,
		merchantId: record.merchantId ?? orderRow?.merchantId ?? null,
		currency: record.currency,
		amount: record.amount,
		...paymentChanges(null, record, now),
	});
	return inserted ?? findChargeRow(record.gatewayCode, record.gatewayPaymentRef);
}

/**
 * Records what the acquirer reports about one refund (idempotent on its refund id).
 * @param {GatewayRefundRecord} record
 * @returns {Promise<object|null>}
 */
async function recordRefund(record) {
	const now = new Date();
	const existing = await findRefundRow(record.gatewayCode, record);
	const charge = existing ? null : await findChargeRow(record.gatewayCode, record.gatewayPaymentRef);
	const advances = !existing || (REFUND_STATUS_RANK[record.status] ?? 0) >= (REFUND_STATUS_RANK[existing.status] ?? 0);
	const set = { source: record.source, lastSyncedAt: now, gatewayRefundRef: record.gatewayRefundRef };
	if (record.gatewayPaymentRef) set.gatewayPaymentRef = record.gatewayPaymentRef;
	if (existing && record.refundId && !existing.refundId) set.refundId = record.refundId;
	if (record.reversal) set.reversal = true;
	if (record.demo) set.demo = true;
	if (advances && existing?.status !== record.status) {
		set.status = record.status;
		set.gatewayStatus = record.gatewayStatus ?? null;
		set.errorCode = record.status === GatewayTxnStatus.FAILED ? (record.errorCode ?? null) : null;
		if (record.status === GatewayTxnStatus.PROCESSED) set.processedAt = now;
		if (record.status === GatewayTxnStatus.FAILED) set.failedAt = now;
	}
	if (existing) return updateRow(existing, set);

	const inserted = await insertRow({
		gatewayCode: record.gatewayCode,
		kind: GatewayTxnKind.REFUND,
		gatewayRef: record.gatewayRef ?? charge?.gatewayRef ?? record.gatewayPaymentRef ?? record.gatewayRefundRef,
		paymentId: record.paymentId ?? charge?.paymentId ?? `external:${record.gatewayPaymentRef ?? 'unknown'}`,
		refundId: record.refundId ?? null,
		merchantId: record.merchantId ?? charge?.merchantId ?? null,
		method: charge?.method ?? null,
		currency: record.currency,
		amount: record.amount,
		fee: 0,
		status: GatewayTxnStatus.PENDING,
		...set,
	});
	return inserted ?? findRefundRow(record.gatewayCode, record);
}

/**
 * Processed refunds the acquirer reported since `syncedSince` that no PayFlow refund or reversal
 * stands behind and that were not reported yet.
 * @param {{ gatewayCode: string, merchantId?: string|null, syncedSince: Date }} input
 * @returns {Promise<object[]>} lean REFUND rows
 */
async function listUnreportedExternalRefunds({ gatewayCode, merchantId, syncedSince }) {
	return GatewayTransaction.find({
		gatewayCode,
		kind: GatewayTxnKind.REFUND,
		lastSyncedAt: { $gte: syncedSince },
		...(merchantId ? { merchantId } : {}),
		status: GatewayTxnStatus.PROCESSED,
		refundId: null,
		reversal: { $ne: true },
		externalReportedAt: null,
	})
		.lean()
		.exec();
}

/** @returns {Promise<boolean>} false when somebody else already reported this refund */
async function markExternalRefundReported(rowId, options = {}) {
	const result = await GatewayTransaction.updateOne(
		{ _id: rowId, externalReportedAt: null },
		{ $set: { externalReportedAt: new Date() } },
		{ session: options.session ?? null }
	).exec();
	return result.modifiedCount === 1;
}

module.exports = {
	PAYMENT_STATUS_RANK,
	findOrderRow,
	findChargeRow,
	findAttemptRow,
	findLatestPaymentRow,
	findRefundRow,
	recordOrder,
	recordPayment,
	recordRefund,
	listUnreportedExternalRefunds,
	markExternalRefundReported,
};
