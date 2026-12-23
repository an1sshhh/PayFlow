const { baseOptions, idField, moneyField, defineModel, Schema } = require('../modelHelpers.js');

/** One line of a settlement: a gateway payment (positive net) or refund (negative net). */
const settlementItemSchema = new Schema(
	{
		_id: idField('settlementItem'),
		settlementId: { type: String, required: true },
		gatewayCode: { type: String, required: true },
		kind: { type: String, required: true }, // GatewayTxnKind
		gatewayTransactionId: { type: String, required: true },
		gatewayRef: { type: String, required: true },
		gatewayRefundRef: { type: String, default: null },
		paymentId: { type: String, required: true },
		refundId: { type: String, default: null },
		merchantId: { type: String, default: null },
		currency: { type: String, required: true },
		amount: moneyField({ required: true }),
		fee: moneyField({ default: 0 }),
		net: moneyField({ required: true }), // payment: amount - fee; refund: -amount
		occurredAt: { type: Date, required: true }, // capturedAt / processedAt of the gateway record
	},
	baseOptions('settlement_items', { timestamps: { createdAt: true, updatedAt: false } })
);

// A gateway transaction is settled exactly once.
settlementItemSchema.index({ gatewayTransactionId: 1 }, { unique: true });
// Line items of a settlement in chronological order.
settlementItemSchema.index({ settlementId: 1, occurredAt: 1 });
// "Was this payment settled?"
settlementItemSchema.index({ paymentId: 1 });

module.exports = defineModel('SettlementItem', settlementItemSchema, 'settlement_items');
