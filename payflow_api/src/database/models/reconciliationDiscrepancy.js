const { DiscrepancyStatus } = require('../../types/reconciliation.js');
const { baseOptions, SUB, idField, moneyField, defineModel, Schema } = require('../modelHelpers.js');

// What one side of the comparison says about the transaction.
const sideSchema = new Schema(
	{
		amount: moneyField({ default: null }),
		status: { type: String, default: null },
		fee: moneyField({ default: null }),
	},
	SUB
);

/** One difference found by a reconciliation run. */
const reconciliationDiscrepancySchema = new Schema(
	{
		_id: idField('reconciliationDiscrepancy'),
		reportId: { type: String, required: true },
		gatewayCode: { type: String, required: true },
		type: { type: String, required: true }, // DiscrepancyType
		severity: { type: String, required: true }, // DiscrepancySeverity
		status: { type: String, default: DiscrepancyStatus.OPEN }, // DiscrepancyStatus
		entityType: { type: String, required: true }, // DiscrepancyEntityType
		paymentId: { type: String, default: null },
		refundId: { type: String, default: null },
		merchantId: { type: String, default: null },
		gatewayTransactionId: { type: String, default: null },
		gatewayRef: { type: String, default: null },
		gatewayRefundRef: { type: String, default: null },
		internal: { type: sideSchema, default: () => ({}) }, // PayFlow's view
		gateway: { type: sideSchema, default: () => ({}) }, // the gateway's view
		differenceAmount: moneyField({ default: 0 }), // internal - gateway
		description: { type: String, default: '' },
		resolutionNote: { type: String, default: null },
		resolvedBy: { type: String, default: null }, // user id
		resolvedAt: { type: Date, default: null },
	},
	baseOptions('reconciliation_discrepancies')
);

// Discrepancies of one report, optionally by type.
reconciliationDiscrepancySchema.index({ reportId: 1, type: 1, createdAt: -1 });
// Work queue across reports: open discrepancies by severity.
reconciliationDiscrepancySchema.index({ status: 1, severity: 1, createdAt: -1 });
// "Discrepancies of this payment".
reconciliationDiscrepancySchema.index({ paymentId: 1 });

module.exports = defineModel(
	'ReconciliationDiscrepancy',
	reconciliationDiscrepancySchema,
	'reconciliation_discrepancies'
);
