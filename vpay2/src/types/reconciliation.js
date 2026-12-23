const SettlementStatus = Object.freeze({
	GENERATED: 'GENERATED',
	POSTED: 'POSTED',
});

const ReconReportStatus = Object.freeze({
	QUEUED: 'QUEUED',
	RUNNING: 'RUNNING',
	COMPLETED: 'COMPLETED',
	FAILED: 'FAILED',
});

const DiscrepancyType = Object.freeze({
	MISSING_INTERNAL: 'MISSING_INTERNAL', // the gateway has a record PayFlow does not
	MISSING_GATEWAY: 'MISSING_GATEWAY', // PayFlow has a record the gateway does not
	AMOUNT_MISMATCH: 'AMOUNT_MISMATCH',
	STATUS_MISMATCH: 'STATUS_MISMATCH',
	FEE_MISMATCH: 'FEE_MISMATCH',
	DUPLICATE_GATEWAY: 'DUPLICATE_GATEWAY',
	LEDGER_MISMATCH: 'LEDGER_MISMATCH',
});

const DiscrepancySeverity = Object.freeze({
	LOW: 'LOW',
	MEDIUM: 'MEDIUM',
	HIGH: 'HIGH',
});

const DiscrepancyStatus = Object.freeze({
	OPEN: 'OPEN',
	RESOLVED: 'RESOLVED',
	IGNORED: 'IGNORED',
});

/** What a discrepancy is about. */
const DiscrepancyEntityType = Object.freeze({
	PAYMENT: 'PAYMENT',
	REFUND: 'REFUND',
});

/** Dev-only anomalies the simulator can inject into the gateway's books. */
const SimulatorAnomalyType = Object.freeze({
	AMOUNT_MISMATCH: 'AMOUNT_MISMATCH',
	FEE_MISMATCH: 'FEE_MISMATCH',
	STATUS_MISMATCH: 'STATUS_MISMATCH',
	DUPLICATE: 'DUPLICATE',
	MISSING_GATEWAY: 'MISSING_GATEWAY',
	MISSING_INTERNAL: 'MISSING_INTERNAL',
});

module.exports = {
	SettlementStatus,
	ReconReportStatus,
	DiscrepancyType,
	DiscrepancySeverity,
	DiscrepancyStatus,
	DiscrepancyEntityType,
	SimulatorAnomalyType,
};
