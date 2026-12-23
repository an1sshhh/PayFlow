/** Dashboard aggregates (CONTRACT 13.14). All amounts are integer minor units. */
import { Currency, PaymentMethod } from './common.model';
import { CircuitState, HealthStatus } from './gateway.model';

export type DashboardInterval = 'hour' | 'day';

export interface DashboardQuery {
  /** ISO-8601; default: the last 24 hours. */
  from?: string;
  to?: string;
  currency?: Currency;
}

export interface DashboardTimeseriesQuery extends DashboardQuery {
  interval?: DashboardInterval;
}

export interface DashboardOverview {
  period: { from: string; to: string };
  currency: Currency;
  payments: {
    total: number;
    captured: number;
    authorized: number;
    pending: number;
    failed: number;
    cancelled: number;
    /** 0-1, 4 decimals. */
    successRate: number;
  };
  volume: {
    capturedAmount: number;
    refundedAmount: number;
    netAmount: number;
    averageTicket: number;
  };
  fees: { gatewayFee: number; platformFee: number };
  refunds: { total: number; processed: number; pending: number; failed: number };
  routing: { fallbackPayments: number; fallbackRecovered: number; averageAttempts: number };
  balance: { merchantPayable: number };
}

export interface DashboardTimeseriesPoint {
  bucketStart: string;
  payments: number;
  captured: number;
  failed: number;
  capturedAmount: number;
  refundedAmount: number;
  /** 0-1 */
  successRate: number;
}

export interface DashboardGatewayStat {
  gatewayCode: string;
  name: string;
  healthStatus: HealthStatus;
  circuitState: CircuitState;
  payments: number;
  captured: number;
  failed: number;
  /** 0-1 */
  successRate: number;
  capturedAmount: number;
  avgLatencyMs: number;
  /** Payments this gateway completed as attempt 2 or later. */
  fallbackWins: number;
  /** Authorize attempts sent to this gateway in the window (additive field of the API). */
  attempts?: number;
  /** 0-1: this gateway's share of all attempts in the window (additive field of the API). */
  trafficShare?: number;
  /** 0-1: attempts on this gateway that timed out or failed retryably and fell over (additive). */
  fallbackRate?: number;
}

export interface DashboardMethodStat {
  method: PaymentMethod;
  payments: number;
  captured: number;
  /** 0-1 */
  successRate: number;
  capturedAmount: number;
}

export interface DashboardFailureStat {
  /** A payment failure code, e.g. `CARD_DECLINED`. */
  code: string;
  count: number;
  /** 0-1 */
  share: number;
}

export type JobStatus = 'QUEUED' | 'ACTIVE' | 'COMPLETED' | 'DEAD';

export interface JobQueueStats {
  byStatus: Record<JobStatus, number>;
  ready: number;
  delayed: number;
  workerRunning: boolean;
}

/** `GET /dashboard/system` (admin). */
export interface DashboardSystem {
  jobs: JobQueueStats;
  webhooks: { pending: number; retrying: number; failedLast24h: number };
  openDiscrepancies: number;
  gatewaysDown: string[];
}
