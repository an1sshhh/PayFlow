const { SettlementStatus } = require('../../types/settlementStatus.js');
const { baseOptions, idField, moneyField, defineModel, Schema } = require('../modelHelpers.js');

/** A batch of settled payments and refunds for one gateway. Its line items are SettlementItem documents. */
const settlementSchema = new Schema(
	{
		_id: idField('settlement'),
		gatewayCode: { type: String, required: true },
		currency: { type: String, required: true },
		reference: { type: String, required: true }, // bank reference, STL-<GATEWAY>-<yyyymmdd>-<6 chars>
		periodStart: { type: Date, required: true },
		periodEnd: { type: Date, required: true },
		status: { type: String, default: SettlementStatus.GENERATED }, // SettlementStatus
		grossAmount: moneyField({ default: 0 }), // sum of captured amounts
		feeAmount: moneyField({ default: 0 }), // sum of gateway fees
		refundAmount: moneyField({ default: 0 }), // sum of processed refunds
		netAmount: moneyField({ default: 0 }), // gross - fee - refund (may be negative)
		// part of feeAmount kept by the gateway on late charges PayFlow reversed (posted as platform_expense)
		absorbedFeeAmount: moneyField({ default: 0 }),
		paymentCount: { type: Number, default: 0 },
		refundCount: { type: Number, default: 0 },
		ledgerTransactionId: { type: String, default: null },
		createdBy: { type: String, default: null }, // user id
		postedAt: { type: Date, default: null },
	},
	baseOptions('settlements')
);

// The bank reference identifies a settlement.
settlementSchema.index({ reference: 1 }, { unique: true });
// Settlement list, newest first, optionally per gateway.
settlementSchema.index({ createdAt: -1 });
settlementSchema.index({ gatewayCode: 1, createdAt: -1 });

module.exports = defineModel('Settlement', settlementSchema, 'settlements');
