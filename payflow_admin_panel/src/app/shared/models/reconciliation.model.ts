/** Reconciliation reports and discrepancies (CONTRACT 7.4, 12.6, 13.13). Admin only. */

export type ReconReportStatus = 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED';
export type DiscrepancyType =
  | 'MISSING_INTERNAL'
  | 'MISSING_GATEWAY'
  | 'AMOUNT_MISMATCH'
  | 'STATUS_MISMATCH'
  | 'FEE_MISMATCH'
  | 'DUPLICATE_GATEWAY'
  | 'LEDGER_MISMATCH';
export type DiscrepancySeverity = 'LOW' | 'MEDIUM' | 'HIGH';
export type DiscrepancyStatus = 'OPEN' | 'RESOLVED' | 'IGNORED';
export type DiscrepancyEntityType = 'PAYMENT' | 'REFUND';
/** Types accepted by the dev-only discrepancy injection. */
export type SimulatorAnomalyType =
  | 'AMOUNT_MISMATCH'
  | 'FEE_MISMATCH'
  | 'STATUS_MISMATCH'
  | 'DUPLICATE'
  | 'MISSING_GATEWAY'
  | 'MISSING_INTERNAL';

export const DISCREPANCY_TYPES: readonly DiscrepancyType[] = [
  'MISSING_INTERNAL',
  'MISSING_GATEWAY',
  'AMOUNT_MISMATCH',
  'STATUS_MISMATCH',
  'FEE_MISMATCH',
  'DUPLICATE_GATEWAY',
  'LEDGER_MISMATCH',
];
export const DISCREPANCY_SEVERITIES: readonly DiscrepancySeverity[] = ['LOW', 'MEDIUM', 'HIGH'];
export const DISCREPANCY_STATUSES: readonly DiscrepancyStatus[] = ['OPEN', 'RESOLVED', 'IGNORED'];
export const SIMULATOR_ANOMALY_TYPES: readonly SimulatorAnomalyType[] = [
  'AMOUNT_MISMATCH',
  'FEE_MISMATCH',
  'STATUS_MISMATCH',
  'DUPLICATE',
  'MISSING_GATEWAY',
  'MISSING_INTERNAL',
];
/** The panel polls a report while it is in one of these statuses. */
export const ACTIVE_RECON_STATUSES: readonly ReconReportStatus[] = ['QUEUED', 'RUNNING'];

export interface ReconSummaryTotals {
  gatewayTransactions: number;
  internalRecords: number;
  matched: number;
  discrepancies: number;
  /** Minor units. */
  discrepancyAmount: number;
}

export interface ReconGatewaySummary {
  gatewayCode: string;
  gatewayTransactions: number;
  internalRecords: number;
  matched: number;
  discrepancies: number;
  gatewayAmount: number;
  internalAmount: number;
  differenceAmount: number;
}

/** Outcome of pulling one acquirer's transactions into `gateway_transactions`. */
export type ReconSyncStatus = 'SYNCED' | 'SKIPPED' | 'FAILED';

export interface ReconSyncResult {
  gatewayCode: string;
  status: ReconSyncStatus;
  /** Payments read from the acquirer (SYNCED only). */
  payments?: number;
  /** Refunds read from the acquirer (SYNCED only). */
  refunds?: number;
  /** HTTP requests made to the acquirer (SYNCED only). */
  requests?: number;
  /** Why it was skipped or failed. */
  reason?: string;
}

/** Body of `POST /reconciliation/sync`. Defaults: every gateway, the last 24 hours. */
export interface SyncGatewayTransactionsRequest {
  gatewayCodes?: string[];
  /** ISO-8601; the period may span at most 31 days. */
  periodStart?: string;
  periodEnd?: string;
}

/** Response of `POST /reconciliation/sync`. */
export interface SyncGatewayTransactionsResult {
  periodStart: string;
  periodEnd: string;
  results: ReconSyncResult[];
}

export interface ReconLedgerSummary {
  balanced: boolean;
  totalDebits: number;
  totalCredits: number;
}

/** `null` on the report until it is `COMPLETED`. */
export interface ReconciliationSummary {
  totals: ReconSummaryTotals;
  byType: Record<DiscrepancyType, number>;
  bySeverity: Record<DiscrepancySeverity, number>;
  byGateway: ReconGatewaySummary[];
  ledger: ReconLedgerSummary;
  /** The acquirer sync that ran before the comparison; null for a run with `syncFirst: false`. */
  sync?: ReconSyncResult[] | null;
}

export interface ReconciliationReport {
  id: string;
  gatewayCodes: string[];
  periodStart: string;
  periodEnd: string;
  status: ReconReportStatus;
  summary: ReconciliationSummary | null;
  error: string | null;
  triggeredBy: string | null;
  jobId: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DiscrepancySide {
  /** Minor units. */
  amount: number | null;
  status: string | null;
  /** Minor units. */
  fee: number | null;
}

export interface Discrepancy {
  id: string;
  reportId: string;
  gatewayCode: string;
  type: DiscrepancyType;
  severity: DiscrepancySeverity;
  status: DiscrepancyStatus;
  entityType: DiscrepancyEntityType;
  paymentId: string | null;
  refundId: string | null;
  merchantId: string | null;
  gatewayTransactionId: string | null;
  gatewayRef: string | null;
  gatewayRefundRef: string | null;
  /** What PayFlow recorded. */
  internal: DiscrepancySide;
  /** What the gateway recorded. */
  gateway: DiscrepancySide;
  /** Minor units; may be negative. */
  differenceAmount: number;
  description: string;
  resolutionNote: string | null;
  resolvedBy: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RunReconciliationRequest {
  gatewayCodes?: string[];
  /** ISO-8601; the period may span at most 31 days. */
  periodStart?: string;
  periodEnd?: string;
  /** Pull the acquirers' transactions of the period first (API default: true). */
  syncFirst?: boolean;
}

export interface UpdateDiscrepancyRequest {
  status: DiscrepancyStatus;
  resolutionNote?: string;
}

/** Dev-only: plants a discrepancy in the gateway side (`gateway_transactions`) of a payment. */
export interface InjectDiscrepancyRequest {
  type: SimulatorAnomalyType;
  /** Required for every type except `MISSING_INTERNAL`. */
  paymentId?: string;
  /** Minor units. */
  delta?: number;
}

export interface ReconciliationReportListQuery {
  page?: number;
  limit?: number;
  sort?: string;
  status?: ReconReportStatus;
  gatewayCode?: string;
}

export interface DiscrepancyListQuery {
  page?: number;
  limit?: number;
  sort?: string;
  type?: DiscrepancyType[];
  severity?: DiscrepancySeverity[];
  status?: DiscrepancyStatus[];
  gatewayCode?: string;
  reportId?: string;
  paymentId?: string;
}
