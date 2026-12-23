import { BadgeTone } from '../shared/components';
import { Pagination, SelectOption } from '../shared/models';

/** How a job is started. The form offers `cron` and `interval`. */
export type SchedulerTriggerType = 'cron' | 'interval' | 'oneTime' | 'once' | 'event';

export interface SchedulerTriggerConfig {
  cron?: { cronExpression: string; timezone?: string; catchUpMissed?: boolean };
  interval?: { intervalMs: number; startAfterMs?: number; maxRuns?: number };
  oneTime?: { executeAt: string };
  once?: { runAt: string; deleteAfterRun?: boolean };
  event?: { eventName: string; source?: string; filter?: Record<string, unknown> };
}

/** Outcome of a job's last run (`pending` until it has run once). */
export type SchedulerRunStatus =
  | 'success'
  | 'failed'
  | 'partial'
  | 'timeout'
  | 'skipped'
  | 'running'
  | 'missed'
  | 'pending'
  | 'error';

/** Inclusive `YYYY-MM-DD` period for handlers that support a specific date range. */
export interface SchedulerCustomDateRange {
  startDate: string;
  endDate: string;
}

/** A scheduled job (`GET scheduler/jobs`). */
export interface SchedulerJob {
  _id?: string;
  jobId: string;
  name: string;
  description?: string | null;
  triggerType: SchedulerTriggerType;
  triggerConfig?: SchedulerTriggerConfig | null;
  handler: string;
  merchantId?: string | null;
  customDateRange?: SchedulerCustomDateRange | null;
  isEnabled: boolean | string;
  retries: number;
  timeoutMs?: number | null;
  lastRunAt?: string | null;
  nextRunAt?: string | null;
  lastStatus?: SchedulerRunStatus | null;
  createdAt?: string;
  updatedAt?: string;
}

/** A job ready for the table (`lastStatus` defaults to `pending`, `isEnabled` is a boolean). */
export interface SchedulerJobRow extends SchedulerJob {
  id: string;
  isEnabled: boolean;
  lastStatus: SchedulerRunStatus;
}

/** A job handler the API can run (`GET base/scheduler-handlers`). */
export interface SchedulerHandler {
  id: string;
  name: string;
  description?: string | null;
  /** The handler works on one merchant's data: Merchant becomes required. */
  requiresMerchant?: boolean;
  /** The handler can run for a specific date range ("Use Specific Date Range"). */
  supportsCustomDateRange?: boolean;
}

/** Body of `POST scheduler/jobs` and `PATCH scheduler/jobs/:jobId`. */
export interface SchedulerJobPayload {
  jobId: string;
  name: string;
  description: string;
  triggerType: SchedulerTriggerType;
  triggerConfig: SchedulerTriggerConfig;
  handler: string;
  merchantId?: string;
  customDateRange: SchedulerCustomDateRange | null;
  isEnabled: boolean;
  retries: number;
  timeoutMs: number;
}

/** One step of a run. */
export interface SchedulerStepResult {
  stepIndex?: number;
  stepName?: string;
  name?: string;
  status?: string;
  finalStatus?: string;
  startedAt?: string;
  durationMs?: number;
  input?: unknown;
  output?: unknown;
  error?: unknown;
  errorMessage?: unknown;
  warning?: string | null;
  retryAttempt?: number;
}

/** One run of a job (`GET scheduler/runs/job/:jobId`). */
export interface SchedulerJobRun {
  _id?: string;
  runId?: string;
  jobId: string;
  runNumber: number;
  triggeredBy: string;
  triggeredByUserId?: string;
  triggerNote?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
  durationMs?: number | null;
  attempt?: number | null;
  finalStatus?: string | null;
  steps?: SchedulerStepResult[] | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

export interface SchedulerRunStepRow {
  id: string;
  stepName: string;
  status: string;
  output: string;
  error: string;
}

export interface SchedulerRunRow {
  id: string;
  jobId: string;
  runNumber: number;
  triggeredBy: string;
  triggerNote: string;
  finalStatus: string;
  attempt: number;
  startedAt: string | null;
  completedAt: string | null;
  durationMs: number;
  createdAt: string | null;
  updatedAt: string | null;
  steps: SchedulerRunStepRow[];
}

export interface SchedulerJobPage {
  rows: SchedulerJobRow[];
  pagination: Pagination;
}

/** List envelope of the scheduler service: `{ data: [...], pagination: { page, limit, total } }`. */
export interface SchedulerNestedList<T> {
  data?: T[] | null;
  total?: number;
  pagination?: { page?: number; limit?: number; total?: number; totalPages?: number } | null;
}

/** Add / Edit Job form values (`getRawValue()`). */
export interface SchedulerJobFormValue {
  jobId: string;
  name: string;
  description: string;
  triggerType: SchedulerTriggerType | null;
  handler: string | null;
  merchantId: string | null;
  useCustomDateRange: boolean;
  customStartDate: string;
  customEndDate: string;
  triggerConfig: { cronExpression: string; timezone: string; intervalMs: number | null };
  retries: number | null;
  timeoutMs: number | null;
  isEnabled: boolean;
}

export const SCHEDULER_PAGE_SIZE = 10;
export const SCHEDULER_PAGE_SIZE_OPTIONS: readonly number[] = [10, 20, 50, 100];
export const SCHEDULER_RUNS_LIMIT = 50;
export const SCHEDULER_SEARCH_DEBOUNCE_MS = 300;

export const DEFAULT_CRON_EXPRESSION = '*/5 * * * *';
export const DEFAULT_TIMEZONE = 'UTC';
export const DEFAULT_INTERVAL_MS = 1_800_000;
export const DEFAULT_TIMEOUT_MS = 30_000;
export const MIN_TIMEOUT_MS = 1000;
export const MIN_INTERVAL_MS = 1000;

export const TRIGGER_TYPE_OPTIONS: SelectOption<SchedulerTriggerType>[] = [
  { value: 'cron', label: 'Cron' },
  { value: 'interval', label: 'Interval' },
];

const TRIGGER_TYPE_LABELS: Record<SchedulerTriggerType, string> = {
  cron: 'Cron',
  interval: 'Interval',
  oneTime: 'One Time',
  once: 'Once',
  event: 'Event',
};

export function triggerTypeLabel(type: string | null | undefined): string {
  return TRIGGER_TYPE_LABELS[type as SchedulerTriggerType] ?? (type || '-');
}

/** Run / step status -> badge tone (failures navy, in-flight blue, partial and missed amber). */
export const RUN_STATUS_TONES: Record<string, BadgeTone> = {
  success: 'success',
  partial: 'warning',
  running: 'primary',
  pending: 'info',
  missed: 'warning',
  failed: 'navy',
  timeout: 'navy',
  error: 'navy',
  skipped: 'neutral',
};

export function runStatusTone(status: string | null | undefined): BadgeTone {
  return RUN_STATUS_TONES[(status ?? '').toLowerCase()] ?? 'neutral';
}

export function runStatusLabel(status: string | null | undefined): string {
  const value = (status ?? '').trim();
  return value ? value.charAt(0).toUpperCase() + value.slice(1).toLowerCase() : '-';
}
