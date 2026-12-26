const { GatewayTxnKind, GatewayTxnStatus } = require('../../types/gatewayOutcome.js');
const { baseOptions, idField, moneyField, defineModel, Schema } = require('../modelHelpers.js');

/**
 * The gateway's OWN record of what it processed, which settlements are generated from. Written
 * from the acquirer's answers only (API responses, verified callbacks, the transaction sync job) through
 * src/database/dbo/gatewayTransactionDBO.js; settlement sets its two fields. Nothing here is
 * PayFlow's own guess.
 *
 * Razorpay: one PAYMENT row per attempt, keyed by the Razorpay order (`gatewayRef` = order_...)
 * with the Razorpay payment on it (`gatewayPaymentRef` = pay_...); REFUND rows carry the
 * Razorpay refund (`gatewayRefundRef` = rfnd_...).
 */
const gatewayTransactionSchema = new Schema(
	{
		_id: idField('gatewayTransaction'),
		gatewayCode: { type: String, required: true },
		kind: { type: String, default: GatewayTxnKind.PAYMENT }, // GatewayTxnKind
		gatewayRef: { type: String, required: true }, // gateway payment id (refunds: the parent's)
		gatewayRefundRef: { type: String, default: null }, // gateway refund id (refunds only)
		// The acquirer's id of the actual charge when it differs from gatewayRef (Razorpay: the
		// pay_... of an order_...); for refunds: the refunded charge.
		gatewayPaymentRef: { type: String, default: null },
		paymentId: { type: String, required: true }, // PayFlow payment id = the merchant reference sent
		attemptId: { type: String, default: null },
		refundId: { type: String, default: null },
		// Refunds only: PayFlow reversed a charge it did not keep (no Refund record exists for it).
		reversal: { type: Boolean, default: false },
		// When the sync reported this refund as made outside PayFlow (once).
		externalReportedAt: { type: Date, default: null },
		merchantId: { type: String, default: null },
		method: { type: String, default: null },
		currency: { type: String, required: true },
		amount: moneyField({ required: true }),
		amountCaptured: moneyField({ default: 0 }),
		amountRefunded: moneyField({ default: 0 }),
		fee: moneyField({ default: 0 }), // what the gateway charges for this transaction (tax included)
		tax: moneyField({ default: 0 }), // the tax part of `fee` (Razorpay: GST on the fee)
		status: { type: String, default: GatewayTxnStatus.PENDING }, // GatewayTxnStatus
		gatewayStatus: { type: String, default: null }, // the acquirer's own status word (e.g. 'captured')
		source: { type: String, default: null }, // what wrote it last: API | WEBHOOK | SYNC | CHECKOUT
		lastSyncedAt: { type: Date, default: null }, // last refresh from the acquirer
		demo: { type: Boolean, default: false }, // seeded demo data (npm run seed), not a real acquirer record
		errorCode: { type: String, default: null }, // GatewayErrorCode
		pendingOutcome: { type: String, default: null }, // SUCCESS | FAILED: how a PENDING one will resolve
		pendingResolveAt: { type: Date, default: null },
		captureOnResolve: { type: Boolean, default: false },
		authorizedAt: { type: Date, default: null },
		capturedAt: { type: Date, default: null },
		voidedAt: { type: Date, default: null },
		processedAt: { type: Date, default: null },
		failedAt: { type: Date, default: null },
		settlementId: { type: String, default: null }, // set when included in a settlement
		settledAt: { type: Date, default: null },
	},
	baseOptions('gateway_transactions')
);

// Idempotent authorize: one gateway record per attempt (a replayed call mirrors the stored state).
gatewayTransactionSchema.index(
	{ gatewayCode: 1, attemptId: 1 },
	{ unique: true, partialFilterExpression: { attemptId: { $type: 'string' } } }
);
// Idempotent refund: one gateway record per PayFlow refund.
gatewayTransactionSchema.index(
	{ gatewayCode: 1, refundId: 1 },
	{ unique: true, partialFilterExpression: { refundId: { $type: 'string' } } }
);
// capture / void / fetchStatus by the gateway's own id.
gatewayTransactionSchema.index({ gatewayCode: 1, gatewayRef: 1 });
// Razorpay charge / refund lookups (webhooks, sync).
gatewayTransactionSchema.index(
	{ gatewayCode: 1, gatewayPaymentRef: 1 },
	{ partialFilterExpression: { gatewayPaymentRef: { $type: 'string' } } }
);
gatewayTransactionSchema.index(
	{ gatewayCode: 1, gatewayRefundRef: 1 },
	{ partialFilterExpression: { gatewayRefundRef: { $type: 'string' } } }
);
// Gateway records of a payment.
gatewayTransactionSchema.index({ paymentId: 1 });
// Settlement generation: unsettled captured payments / processed refunds of a gateway + currency.
gatewayTransactionSchema.index({ gatewayCode: 1, currency: 1, settlementId: 1, kind: 1, status: 1 });
// Refunds the last sync read (the ones made outside PayFlow).
gatewayTransactionSchema.index({ gatewayCode: 1, kind: 1, lastSyncedAt: -1 });
// Gateway transaction list in the panel.
gatewayTransactionSchema.index({ gatewayCode: 1, createdAt: -1 });
// Pending records that are due to resolve.
gatewayTransactionSchema.index({ status: 1, pendingResolveAt: 1 });

module.exports = defineModel('GatewayTransaction', gatewayTransactionSchema, 'gateway_transactions');
