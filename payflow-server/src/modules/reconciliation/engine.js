const GatewayTransaction = require('../../database/models/gatewayTransaction.js');
const LedgerTransaction = require('../../database/models/ledgerTransaction.js');
const Payment = require('../../database/models/payment.js');
const Refund = require('../../database/models/refund.js');
const { formatMinor } = require('../../shared/utils/money.js');
const { GatewayTxnKind, GatewayTxnStatus } = require('../../types/gatewayOutcome.js');
const { ledgerIdempotencyKey } = require('../../types/ledgerAccounts.js');
const { CapturedPaymentStatuses, PaymentStatus } = require('../../types/paymentStatus.js');
const { DiscrepancyEntityType, DiscrepancySeverity, DiscrepancyType } = require('../../types/reconciliation.js');
const { RefundStatus } = require('../../types/refundStatus.js');

/**
 * The comparison of one gateway and one period (docs/CONTRACT.md section 12.6): the gateway's
 * books (`gateway_transactions`) against PayFlow's (`payments`, `refunds`, `ledger_transactions`).
 * Read-only: it returns the discrepancies, the caller stores them.
 *
 * Scope. Gateway rows created in [periodStart, periodEnd) plus payments / refunds of the gateway
 * created in that window. Records on the other side of a match are loaded by id even when they
 * fall just outside the window, so a payment created a moment before the cut-off is not reported
 * as missing just because its gateway record was written a moment after it.
 */

const Severity = Object.freeze({
	[DiscrepancyType.MISSING_INTERNAL]: DiscrepancySeverity.HIGH,
	[DiscrepancyType.MISSING_GATEWAY]: DiscrepancySeverity.HIGH,
	[DiscrepancyType.AMOUNT_MISMATCH]: DiscrepancySeverity.HIGH,
	[DiscrepancyType.STATUS_MISMATCH]: DiscrepancySeverity.MEDIUM,
	[DiscrepancyType.FEE_MISMATCH]: DiscrepancySeverity.LOW,
	[DiscrepancyType.DUPLICATE_GATEWAY]: DiscrepancySeverity.HIGH,
	[DiscrepancyType.LEDGER_MISMATCH]: DiscrepancySeverity.HIGH,
});

/** Internal payment statuses that agree with each gateway payment status. */
const AgreeingPaymentStatuses = Object.freeze({
	// A record the gateway still shows unpaid holds no money (Razorpay: an order nobody paid stays
	// "created"), so a payment PayFlow cancelled or failed agrees with it.
	[GatewayTxnStatus.PENDING]: [
		PaymentStatus.CREATED,
		PaymentStatus.PENDING,
		PaymentStatus.CANCELLED,
		PaymentStatus.FAILED,
	],
	// Razorpay has no void: a payment PayFlow cancelled stays "authorized" at Razorpay until Razorpay
	// releases the uncaptured authorization on its own (then the row turns VOIDED).
	[GatewayTxnStatus.AUTHORIZED]: [PaymentStatus.AUTHORIZED, PaymentStatus.CANCELLED],
	[GatewayTxnStatus.CAPTURED]: CapturedPaymentStatuses,
	[GatewayTxnStatus.FAILED]: [PaymentStatus.FAILED],
	// A voided authorization is CANCELLED; a pending payment that expired is voided and FAILED.
	[GatewayTxnStatus.VOIDED]: [PaymentStatus.CANCELLED, PaymentStatus.FAILED],
});

/** Internal refund statuses that agree with each gateway refund status. */
const AgreeingRefundStatuses = Object.freeze({
	[GatewayTxnStatus.PENDING]: [RefundStatus.PENDING],
	[GatewayTxnStatus.PROCESSED]: [RefundStatus.PROCESSED],
	[GatewayTxnStatus.FAILED]: [RefundStatus.FAILED],
});

const LIVE_ROW_STATUSES = [GatewayTxnStatus.AUTHORIZED, GatewayTxnStatus.CAPTURED];

const isCaptured = (payment) => CapturedPaymentStatuses.includes(payment.status);

/** What the gateway says it captured on a payment row. */
const rowCapturedAmount = (row) => (row.amountCaptured > 0 ? row.amountCaptured : row.amount);

/** Loads both sides of the comparison. */
async function loadRecords(gatewayCode, periodStart, periodEnd) {
	const window = { $gte: periodStart, $lt: periodEnd };
	// { gatewayCode: 1, createdAt: -1 } indexes on all three collections.
	const rowsInWindow = await GatewayTransaction.find({ gatewayCode, createdAt: window }).lean();
	const paymentsInWindow = await Payment.find({ gatewayCode, createdAt: window }).lean();
	const refundsInWindow = await Refund.find({ gatewayCode, createdAt: window }).lean();

	const rows = new Map(rowsInWindow.map((row) => [row._id, row]));
	const payments = new Map(paymentsInWindow.map((payment) => [payment._id, payment]));
	const refunds = new Map(refundsInWindow.map((refund) => [refund._id, refund]));

	// Gateway rows of the in-window internal records that were written outside the window.
	if (paymentsInWindow.length > 0 || refundsInWindow.length > 0) {
		const extraRows = await GatewayTransaction.find({
			gatewayCode,
			$or: [
				{ paymentId: { $in: paymentsInWindow.map((payment) => payment._id) }, kind: GatewayTxnKind.PAYMENT },
				{ refundId: { $in: refundsInWindow.map((refund) => refund._id) } },
			],
		}).lean();
		for (const row of extraRows) rows.set(row._id, row);
	}

	// Internal records the gateway rows point at that were created outside the window.
	const missingPaymentIds = [...new Set([...rows.values()].map((row) => row.paymentId))].filter(
		(paymentId) => !payments.has(paymentId)
	);
	if (missingPaymentIds.length > 0) {
		for (const payment of await Payment.find({ _id: { $in: missingPaymentIds } }).lean()) {
			payments.set(payment._id, payment);
		}
	}
	const refundRows = [...rows.values()].filter((row) => row.kind === GatewayTxnKind.REFUND);
	const missingRefundIds = refundRows
		.map((row) => row.refundId)
		.filter((refundId) => refundId && !refunds.has(refundId));
	const missingRefundRefs = refundRows.map((row) => row.gatewayRefundRef).filter(Boolean);
	if (missingRefundIds.length > 0 || missingRefundRefs.length > 0) {
		const extraRefunds = await Refund.find({
			$or: [{ _id: { $in: missingRefundIds } }, { gatewayRefundRef: { $in: missingRefundRefs } }],
		}).lean();
		for (const refund of extraRefunds) refunds.set(refund._id, refund);
	}

	// Ledger postings of every captured payment and processed refund in scope (unique index).
	const keys = [
		...[...payments.values()].filter(isCaptured).map((payment) => ledgerIdempotencyKey.capture(payment._id)),
		...[...refunds.values()]
			.filter((refund) => refund.status === RefundStatus.PROCESSED)
			.map((refund) => ledgerIdempotencyKey.refund(refund._id)),
	];
	const ledger =
		keys.length > 0
			? new Map(
					(await LedgerTransaction.find({ idempotencyKey: { $in: keys } }).lean()).map((txn) => [
						txn.idempotencyKey,
						txn,
					])
				)
			: new Map();

	const sortedRows = [...rows.values()].sort(
		(a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a._id.localeCompare(b._id)
	);
	return { rows: sortedRows, payments, refunds, ledger, paymentsInWindow, refundsInWindow };
}

/**
 * Compares one gateway's books with PayFlow's for a period.
 *
 * @param {string} gatewayCode
 * @param {Date} periodStart inclusive
 * @param {Date} periodEnd exclusive
 * @returns {Promise<{ discrepancies: object[], stats: { gatewayCode: string, gatewayTransactions: number,
 *          internalRecords: number, matched: number, discrepancies: number, gatewayAmount: number,
 *          internalAmount: number, differenceAmount: number } }>} discrepancies are documents without
 *          `reportId` (the caller adds it)
 */
async function reconcileGateway(gatewayCode, periodStart, periodEnd) {
	const { rows, payments, refunds, ledger, paymentsInWindow, refundsInWindow } = await loadRecords(
		gatewayCode,
		periodStart,
		periodEnd
	);

	const discrepancies = [];
	const flaggedRows = new Set();
	const paymentsWithRow = new Set();
	const refundsWithRow = new Set();
	const refundsByRef = new Map(
		[...refunds.values()].filter((refund) => refund.gatewayRefundRef).map((refund) => [refund.gatewayRefundRef, refund])
	);

	const add = (type, fields) => {
		discrepancies.push({
			gatewayCode,
			type,
			severity: Severity[type],
			entityType: DiscrepancyEntityType.PAYMENT,
			paymentId: null,
			refundId: null,
			merchantId: null,
			gatewayTransactionId: null,
			gatewayRef: null,
			gatewayRefundRef: null,
			internal: { amount: null, status: null, fee: null },
			gateway: { amount: null, status: null, fee: null },
			differenceAmount: 0,
			description: '',
			...fields,
		});
		if (fields.gatewayTransactionId) flaggedRows.add(fields.gatewayTransactionId);
	};

	const rowRefs = (row) => ({
		gatewayTransactionId: row._id,
		gatewayRef: row.gatewayRef,
		gatewayRefundRef: row.gatewayRefundRef ?? null,
	});

	/* ---------------------------------------------------------------- payment rows */
	for (const row of rows.filter((item) => item.kind !== GatewayTxnKind.REFUND)) {
		const payment = payments.get(row.paymentId);
		const gatewaySide = { amount: rowCapturedAmount(row), status: row.status, fee: row.fee ?? 0 };

		if (!payment) {
			if (row.status === GatewayTxnStatus.CAPTURED) {
				add(DiscrepancyType.MISSING_INTERNAL, {
					...rowRefs(row),
					paymentId: row.paymentId,
					merchantId: row.merchantId ?? null,
					gateway: gatewaySide,
					differenceAmount: gatewaySide.amount,
					description: `Gateway captured ${formatMinor(gatewaySide.amount, row.currency)} for payment ${row.paymentId}, which PayFlow has no record of`,
				});
			}
			continue;
		}

		const internalSide = {
			amount: payment.amountCaptured,
			status: payment.status,
			fee: payment.fees?.gatewayFee ?? 0,
		};
		const refs = { ...rowRefs(row), paymentId: payment._id, merchantId: payment.merchantId };
		const isWinningRow = payment.gatewayCode === gatewayCode && payment.gatewayRef === row.gatewayRef;

		if (!isWinningRow) {
			// Rows of attempts that lost (declined, failed over, voided) are expected and explain nothing.
			if (!LIVE_ROW_STATUSES.includes(row.status)) continue;
			if (payment.gatewayRef) {
				add(DiscrepancyType.DUPLICATE_GATEWAY, {
					...refs,
					internal: internalSide,
					gateway: gatewaySide,
					differenceAmount: gatewaySide.amount,
					description: `Gateway holds a second live transaction ${row.gatewayRef} of ${formatMinor(gatewaySide.amount, row.currency)} for payment ${payment._id} (PayFlow uses ${payment.gatewayRef})`,
				});
			} else {
				add(DiscrepancyType.STATUS_MISMATCH, {
					...refs,
					internal: internalSide,
					gateway: gatewaySide,
					description: `Gateway shows ${row.status} for payment ${payment._id}, which PayFlow recorded as ${payment.status}`,
				});
			}
			continue;
		}

		paymentsWithRow.add(payment._id);
		const agreeing = AgreeingPaymentStatuses[row.status] ?? [];
		if (!agreeing.includes(payment.status)) {
			add(DiscrepancyType.STATUS_MISMATCH, {
				...refs,
				internal: internalSide,
				gateway: gatewaySide,
				description: `Gateway shows ${row.status} for payment ${payment._id}, which PayFlow recorded as ${payment.status}`,
			});
			continue;
		}
		if (row.status !== GatewayTxnStatus.CAPTURED) continue;

		if (gatewaySide.amount !== internalSide.amount) {
			add(DiscrepancyType.AMOUNT_MISMATCH, {
				...refs,
				internal: internalSide,
				gateway: gatewaySide,
				differenceAmount: gatewaySide.amount - internalSide.amount,
				description: `Gateway captured ${formatMinor(gatewaySide.amount, row.currency)} but PayFlow recorded ${formatMinor(internalSide.amount, payment.currency)}`,
			});
		}
		if (gatewaySide.fee !== internalSide.fee) {
			add(DiscrepancyType.FEE_MISMATCH, {
				...refs,
				internal: internalSide,
				gateway: gatewaySide,
				differenceAmount: gatewaySide.fee - internalSide.fee,
				description: `Gateway charged a fee of ${formatMinor(gatewaySide.fee, row.currency)} but PayFlow recorded ${formatMinor(internalSide.fee, payment.currency)}`,
			});
		}
	}

	/* ---------------------------------------------------------------- refund rows */
	for (const row of rows.filter((item) => item.kind === GatewayTxnKind.REFUND)) {
		const refund =
			(row.refundId && refunds.get(row.refundId)) ||
			(row.gatewayRefundRef && refundsByRef.get(row.gatewayRefundRef)) ||
			null;
		const gatewaySide = { amount: row.amount, status: row.status, fee: row.fee ?? 0 };
		const base = { ...rowRefs(row), entityType: DiscrepancyEntityType.REFUND, paymentId: row.paymentId };

		if (!refund) {
			if (row.status === GatewayTxnStatus.PROCESSED) {
				add(DiscrepancyType.MISSING_INTERNAL, {
					...base,
					refundId: row.refundId ?? null,
					merchantId: row.merchantId ?? null,
					gateway: gatewaySide,
					differenceAmount: gatewaySide.amount,
					description: `Gateway processed a refund of ${formatMinor(gatewaySide.amount, row.currency)} (${row.gatewayRefundRef ?? row._id}) that PayFlow has no record of`,
				});
			}
			continue;
		}

		refundsWithRow.add(refund._id);
		const internalSide = { amount: refund.amount, status: refund.status, fee: null };
		const refs = { ...base, refundId: refund._id, paymentId: refund.paymentId, merchantId: refund.merchantId };
		if (!(AgreeingRefundStatuses[row.status] ?? []).includes(refund.status)) {
			add(DiscrepancyType.STATUS_MISMATCH, {
				...refs,
				internal: internalSide,
				gateway: gatewaySide,
				description: `Gateway shows refund ${refund._id} as ${row.status}, PayFlow as ${refund.status}`,
			});
			continue;
		}
		if (row.status === GatewayTxnStatus.PROCESSED && gatewaySide.amount !== internalSide.amount) {
			add(DiscrepancyType.AMOUNT_MISMATCH, {
				...refs,
				internal: internalSide,
				gateway: gatewaySide,
				differenceAmount: gatewaySide.amount - internalSide.amount,
				description: `Gateway refunded ${formatMinor(gatewaySide.amount, row.currency)} but PayFlow recorded ${formatMinor(internalSide.amount, refund.currency)}`,
			});
		}
	}

	/* ---------------------------------------------------------------- internal records without a gateway row */
	for (const payment of paymentsInWindow) {
		if (paymentsWithRow.has(payment._id) || !isCaptured(payment)) continue;
		add(DiscrepancyType.MISSING_GATEWAY, {
			paymentId: payment._id,
			merchantId: payment.merchantId,
			gatewayRef: payment.gatewayRef ?? null,
			internal: { amount: payment.amountCaptured, status: payment.status, fee: payment.fees?.gatewayFee ?? 0 },
			differenceAmount: payment.amountCaptured,
			description: `PayFlow captured ${formatMinor(payment.amountCaptured, payment.currency)} on ${gatewayCode} (${payment.gatewayRef}) but the gateway has no such transaction`,
		});
	}
	for (const refund of refundsInWindow) {
		if (refundsWithRow.has(refund._id) || refund.status !== RefundStatus.PROCESSED) continue;
		add(DiscrepancyType.MISSING_GATEWAY, {
			entityType: DiscrepancyEntityType.REFUND,
			paymentId: refund.paymentId,
			refundId: refund._id,
			merchantId: refund.merchantId,
			gatewayRef: refund.gatewayRef ?? null,
			gatewayRefundRef: refund.gatewayRefundRef ?? null,
			internal: { amount: refund.amount, status: refund.status, fee: null },
			differenceAmount: refund.amount,
			description: `PayFlow processed refund ${refund._id} of ${formatMinor(refund.amount, refund.currency)} but the gateway has no such refund`,
		});
	}

	/* ---------------------------------------------------------------- ledger */
	const winningRowOf = new Map(
		rows
			.filter((row) => row.kind !== GatewayTxnKind.REFUND)
			.map((row) => [`${row.paymentId}|${row.gatewayRef}`, row._id])
	);
	const paymentsOnGateway = [...payments.values()].filter(
		(payment) => payment.gatewayCode === gatewayCode && isCaptured(payment)
	);
	for (const payment of paymentsOnGateway) {
		const posting = ledger.get(ledgerIdempotencyKey.capture(payment._id));
		if (posting && posting.totalAmount === payment.amountCaptured) continue;
		const ledgerAmount = posting?.totalAmount ?? 0;
		add(DiscrepancyType.LEDGER_MISMATCH, {
			paymentId: payment._id,
			merchantId: payment.merchantId,
			gatewayTransactionId: winningRowOf.get(`${payment._id}|${payment.gatewayRef}`) ?? null,
			gatewayRef: payment.gatewayRef ?? null,
			internal: { amount: payment.amountCaptured, status: payment.status, fee: payment.fees?.gatewayFee ?? 0 },
			differenceAmount: payment.amountCaptured - ledgerAmount,
			description: posting
				? `Ledger capture of payment ${payment._id} is ${formatMinor(ledgerAmount, payment.currency)}, the payment captured ${formatMinor(payment.amountCaptured, payment.currency)}`
				: `Captured payment ${payment._id} has no capture entry in the ledger`,
		});
	}
	const refundRowOf = new Map(
		rows.filter((row) => row.kind === GatewayTxnKind.REFUND && row.refundId).map((row) => [row.refundId, row._id])
	);
	for (const refund of [...refunds.values()].filter(
		(item) => item.gatewayCode === gatewayCode && item.status === RefundStatus.PROCESSED
	)) {
		const posting = ledger.get(ledgerIdempotencyKey.refund(refund._id));
		if (posting && posting.totalAmount === refund.amount) continue;
		const ledgerAmount = posting?.totalAmount ?? 0;
		add(DiscrepancyType.LEDGER_MISMATCH, {
			entityType: DiscrepancyEntityType.REFUND,
			paymentId: refund.paymentId,
			refundId: refund._id,
			merchantId: refund.merchantId,
			gatewayTransactionId: refundRowOf.get(refund._id) ?? null,
			gatewayRef: refund.gatewayRef ?? null,
			gatewayRefundRef: refund.gatewayRefundRef ?? null,
			internal: { amount: refund.amount, status: refund.status, fee: null },
			differenceAmount: refund.amount - ledgerAmount,
			description: posting
				? `Ledger entry of refund ${refund._id} is ${formatMinor(ledgerAmount, refund.currency)}, the refund is ${formatMinor(refund.amount, refund.currency)}`
				: `Processed refund ${refund._id} has no entry in the ledger`,
		});
	}

	/* ---------------------------------------------------------------- statistics */
	let gatewayAmount = 0;
	for (const row of rows) {
		if (row.kind === GatewayTxnKind.REFUND) {
			if (row.status === GatewayTxnStatus.PROCESSED) gatewayAmount -= row.amount;
		} else if (row.status === GatewayTxnStatus.CAPTURED) {
			gatewayAmount += rowCapturedAmount(row);
		}
	}
	let internalAmount = 0;
	for (const payment of paymentsOnGateway) internalAmount += payment.amountCaptured;
	for (const refund of refunds.values()) {
		if (refund.gatewayCode === gatewayCode && refund.status === RefundStatus.PROCESSED) internalAmount -= refund.amount;
	}

	return {
		discrepancies,
		stats: {
			gatewayCode,
			gatewayTransactions: rows.length,
			internalRecords: payments.size + refunds.size,
			matched: rows.filter((row) => !flaggedRows.has(row._id)).length,
			discrepancies: discrepancies.length,
			gatewayAmount,
			internalAmount,
			differenceAmount: gatewayAmount - internalAmount,
		},
	};
}

module.exports = { reconcileGateway, Severity };
