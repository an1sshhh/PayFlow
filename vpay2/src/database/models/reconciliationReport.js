const { ReconReportStatus } = require('../../types/reconciliation.js');
const { baseOptions, idField, defineModel, Schema } = require('../modelHelpers.js');

/** One reconciliation run: PayFlow's books compared with the gateways' books for a period. */
const reconciliationReportSchema = new Schema(
	{
		_id: idField('reconciliationReport'),
		gatewayCodes: { type: [String], default: [] },
		periodStart: { type: Date, required: true },
		periodEnd: { type: Date, required: true },
		status: { type: String, default: ReconReportStatus.QUEUED }, // ReconReportStatus
		// Refresh gateway_transactions from the acquirers (client.syncTransactions) before comparing.
		syncFirst: { type: Boolean, default: true },
		// null until COMPLETED. Shape: docs/CONTRACT.md section 7 (ReconciliationReport.summary).
		summary: { type: Schema.Types.Mixed, default: null },
		error: { type: String, default: null },
		triggeredBy: { type: String, default: null }, // user id
		jobId: { type: String, default: null },
		startedAt: { type: Date, default: null },
		completedAt: { type: Date, default: null },
	},
	baseOptions('reconciliation_reports')
);

// Report list, newest first.
reconciliationReportSchema.index({ createdAt: -1 });
// "Is a run already in progress?" check before a new run is queued.
reconciliationReportSchema.index({ status: 1, createdAt: -1 });

module.exports = defineModel('ReconciliationReport', reconciliationReportSchema, 'reconciliation_reports');
