import { Injectable, inject } from '@angular/core';
import { Observable, map } from 'rxjs';

import { ApiResponse, Pagination } from '../shared/models';
import { ApiService } from '../shared/services';
import {
  SCHEDULER_RUNS_LIMIT,
  SchedulerCustomDateRange,
  SchedulerHandler,
  SchedulerJob,
  SchedulerJobFormValue,
  SchedulerJobPage,
  SchedulerJobPayload,
  SchedulerJobRow,
  SchedulerJobRun,
  SchedulerNestedList,
  SchedulerRunRow,
  SchedulerRunStatus,
  SchedulerStepResult,
  SchedulerTriggerConfig,
  SchedulerTriggerType,
} from './scheduler.models';

const QUIET = { skipErrorToast: true } as const;

/** Configurations > Scheduler: scheduled jobs, their handlers and their runs (planned API). */
@Injectable({ providedIn: 'root' })
export class SchedulerService {
  private readonly api = inject(ApiService);

  // ── Jobs ────────────────────────────────────────────────────────────────

  /** `GET scheduler/jobs` - one page of jobs. */
  listJobs(page: number, limit: number): Observable<SchedulerJobPage> {
    return this.api
      .get<SchedulerJob[] | SchedulerNestedList<SchedulerJob>>('scheduler/jobs', { page, limit }, QUIET)
      .pipe(map((response) => toJobPage(response, page, limit)));
  }

  /** `GET scheduler/jobs/:jobId` - one job (the Job ID search). */
  getJob(jobId: string): Observable<SchedulerJobRow | null> {
    return this.api
      .get<SchedulerJob | null>(`scheduler/jobs/${encodeURIComponent(jobId)}`, null, QUIET)
      .pipe(map((response) => (response.data?.jobId ? toJobRow(response.data) : null)));
  }

  /** `POST scheduler/jobs`. */
  createJob(payload: SchedulerJobPayload): Observable<ApiResponse<SchedulerJob>> {
    return this.api.post<SchedulerJob>('scheduler/jobs', payload, QUIET);
  }

  /** `PATCH scheduler/jobs/:jobId` - full edit or the Enabled switch. */
  updateJob(
    jobId: string,
    changes: Partial<SchedulerJobPayload>,
  ): Observable<ApiResponse<SchedulerJob>> {
    return this.api.patch<SchedulerJob>(`scheduler/jobs/${encodeURIComponent(jobId)}`, changes, QUIET);
  }

  /** `DELETE scheduler/jobs/:jobId?hard=true` - permanent delete (`hard=false` only disables). */
  deleteJob(jobId: string, hard = true): Observable<ApiResponse<unknown>> {
    return this.api.delete<unknown>(`scheduler/jobs/${encodeURIComponent(jobId)}`, { hard }, QUIET);
  }

  /** `GET base/scheduler-handlers` - handlers for the Add / Edit Job form. */
  listHandlers(): Observable<SchedulerHandler[]> {
    return this.api
      .get<(SchedulerHandler | string)[]>('base/scheduler-handlers', null, QUIET)
      .pipe(map((response) => (Array.isArray(response.data) ? response.data.map(toHandler) : [])));
  }

  // ── Runs ────────────────────────────────────────────────────────────────

  /** `GET scheduler/runs/job/:jobId` - the most recent runs of a job, as table rows. */
  runsForJob(jobId: string, limit = SCHEDULER_RUNS_LIMIT): Observable<SchedulerRunRow[]> {
    return this.api
      .get<SchedulerJobRun[] | SchedulerNestedList<SchedulerJobRun>>(
        `scheduler/runs/job/${encodeURIComponent(jobId)}`,
        { limit },
        QUIET,
      )
      .pipe(map((response) => listItems(response.data).map(toRunRow)));
  }
}

// ── Mapping ───────────────────────────────────────────────────────────────

function listItems<T>(data: T[] | SchedulerNestedList<T> | null | undefined): T[] {
  if (Array.isArray(data)) {
    return data;
  }
  return Array.isArray(data?.data) ? data.data : [];
}

/** Accepts the panel envelope (`pagination`) and the scheduler's nested `{ data, pagination }`. */
export function toJobPage(
  response: ApiResponse<SchedulerJob[] | SchedulerNestedList<SchedulerJob>>,
  page: number,
  limit: number,
): SchedulerJobPage {
  const jobs = listItems(response.data);
  const rows = jobs.map(toJobRow);
  if (response.pagination) {
    return { rows, pagination: response.pagination };
  }
  const nested = Array.isArray(response.data) ? null : (response.data?.pagination ?? null);
  const currentPage = nested?.page ?? page;
  const pageLimit = nested?.limit ?? limit;
  const total = nested?.total && nested.total > 0 ? nested.total : jobs.length;
  const pagination: Pagination = {
    currentPage,
    limit: pageLimit,
    totalItems: total,
    totalPages: nested?.totalPages ?? Math.max(1, Math.ceil(total / pageLimit)),
  };
  return { rows, pagination };
}

export function toJobRow(job: SchedulerJob): SchedulerJobRow {
  return {
    ...job,
    id: job._id || job.jobId,
    isEnabled: toBoolean(job.isEnabled),
    lastStatus: (job.lastStatus ?? 'pending') as SchedulerRunStatus,
  };
}

/** `true`, `'true'` and `'enabled'` are enabled. */
function toBoolean(value: boolean | string | null | undefined): boolean {
  if (typeof value === 'string') {
    const text = value.toLowerCase();
    return text === 'enabled' || text === 'true';
  }
  return Boolean(value);
}

function toHandler(handler: SchedulerHandler | string): SchedulerHandler {
  return typeof handler === 'string' ? { id: handler, name: handler } : handler;
}

export function toRunRow(run: SchedulerJobRun): SchedulerRunRow {
  return {
    id: run._id || run.runId || `${run.jobId}-${run.runNumber}`,
    jobId: run.jobId,
    runNumber: run.runNumber,
    triggeredBy: run.triggeredBy,
    triggerNote: run.triggerNote || '-',
    finalStatus: (run.finalStatus || 'pending').toLowerCase(),
    attempt: run.attempt || 0,
    startedAt: run.startedAt ?? null,
    completedAt: run.completedAt ?? null,
    durationMs: run.durationMs || 0,
    createdAt: run.createdAt ?? null,
    updatedAt: run.updatedAt ?? null,
    steps: (run.steps ?? []).map((step, index) => ({
      id: `${index}`,
      stepName: step.stepName || step.name || '-',
      status: (step.status || step.finalStatus || 'pending').toLowerCase(),
      output: stepOutput(step),
      error: stepError(step) || '-',
    })),
  };
}

/** Skipped steps show their reason; object output reads `key: value | key: value`. */
function stepOutput(step: SchedulerStepResult): string {
  if (step.status === 'skipped' && step.warning) {
    return step.warning;
  }
  const output = step.output;
  if (output === null || output === undefined || output === '') {
    return '-';
  }
  if (typeof output === 'string') {
    return output;
  }
  if (typeof output === 'object') {
    const text = Object.entries(output)
      .filter(([, value]) => value !== null && value !== undefined && value !== '')
      .map(([key, value]) => `${key}: ${typeof value === 'object' ? JSON.stringify(value) : String(value)}`)
      .join(' | ');
    return text || '-';
  }
  return String(output);
}

function stepError(step: SchedulerStepResult): string {
  const error = step.error ?? step.errorMessage;
  if (error === null || error === undefined || error === '') {
    return step.status === 'failed' ? 'Unknown error' : '-';
  }
  if (typeof error === 'object') {
    if ('message' in error && typeof error.message === 'string') {
      return error.message;
    }
    if ('msg' in error && typeof error.msg === 'string') {
      return error.msg;
    }
    return JSON.stringify(error);
  }
  return String(error);
}

// ── Form ──────────────────────────────────────────────────────────────────

export function buildTriggerConfig(
  type: SchedulerTriggerType,
  config: SchedulerJobFormValue['triggerConfig'],
): SchedulerTriggerConfig {
  switch (type) {
    case 'cron':
      return { cron: { cronExpression: config.cronExpression.trim(), timezone: config.timezone.trim() } };
    case 'interval':
      return { interval: { intervalMs: Number(config.intervalMs) } };
    default:
      return {};
  }
}

/** Form -> create / update body. `jobId` of an edited job never changes. */
export function buildJobPayload(
  value: SchedulerJobFormValue,
  handler: SchedulerHandler | null,
  editingJobId: string | null,
): SchedulerJobPayload {
  const triggerType = value.triggerType ?? 'cron';
  const customDateRange: SchedulerCustomDateRange | null =
    value.useCustomDateRange && handler?.supportsCustomDateRange
      ? { startDate: value.customStartDate, endDate: value.customEndDate }
      : null;
  const payload: SchedulerJobPayload = {
    jobId: editingJobId ?? value.jobId.trim(),
    name: value.name.trim(),
    description: value.description.trim(),
    triggerType,
    triggerConfig: buildTriggerConfig(triggerType, value.triggerConfig),
    handler: value.handler ?? '',
    customDateRange,
    isEnabled: value.isEnabled,
    retries: Number(value.retries ?? 0),
    timeoutMs: Number(value.timeoutMs ?? 0),
  };
  if (value.merchantId) {
    payload.merchantId = value.merchantId;
  }
  return payload;
}
