import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../environments/environment';
import { ApiService } from '../shared/services/api.service';

// ─── Interfaces ──────────────────────────────────────────────────────────────

export interface TriggerConfig {
  cron?: {
    cronExpression: string;
    timezone?: string;
    catchUpMissed?: boolean;
  };
  interval?: {
    intervalMs: number;
    startAfterMs?: number;
    maxRuns?: number;
  };
  once?: {
    runAt: string;
    deleteAfterRun?: boolean;
  };
  event?: {
    eventName: string;
    source?: string;
    filter?: Record<string, unknown>;
  };
}

export interface SchedulerJob {
  _id?: string;
  jobId: string;
  name: string;
  description?: string;
  triggerType: 'cron' | 'interval' | 'once' | 'event';
  triggerConfig: TriggerConfig;
  handler: string;
  isEnabled: boolean;
  retries: number;
  timeoutMs?: number;
  lastRunAt?: string;
  nextRunAt?: string;
  lastStatus?: 'success' | 'failed' | 'partial' | 'timeout' | 'skipped' | 'running' | 'missed';
  tenantId?: string;
  createdBy?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface StepResult {
  stepIndex: number;
  stepName: string;
  status: 'success' | 'failed' | 'skipped';
  startedAt?: string;
  durationMs?: number;
  input?: unknown;
  output?: unknown;
  error?: {
    message: string;
    type: string;
    code?: string;
    stack?: string;
  };
  warning?: string;
  retryAttempt?: number;
  isLastStep?: boolean;
  metadata?: unknown;
}

export interface JobRun {
  _id?: string;
  jobId: string;
  runNumber: number;
  triggeredBy: 'cron' | 'manual' | 'event' | 'catchup';
  triggeredByUserId?: string;
  triggerNote?: string;
  startedAt: string;
  completedAt?: string;
  durationMs?: number;
  attempt: number;
  finalStatus: 'success' | 'failed' | 'partial' | 'timeout' | 'skipped';
  steps: StepResult[];
  error?: {
    message: string;
    type: string;
    code?: string;
    stack?: string;
  };
  tenantId?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface PaginatedResponse<T> {
  data: T[];
  pagination: PaginationMeta;
}

// ─── Service ─────────────────────────────────────────────────────────────────

@Injectable({ providedIn: 'root' })
export class SchedulerService {
  private readonly http = inject(HttpClient);
  private readonly apiService = inject(ApiService);

  /** Base path for all scheduler API calls — proxied through the Express server */
  private readonly base = `${environment.apiUrl}/scheduler`;

  // ── Jobs ────────────────────────────────────────────────────────────────

  /**
   * List all jobs with optional pagination.
   */
  getJobs(page = 1, limit = 10): Observable<{ data: PaginatedResponse<SchedulerJob> }> {
    const params = new HttpParams()
      .set('page', String(page))
      .set('limit', String(limit));
    return this.http.get<{ data: PaginatedResponse<SchedulerJob> }>(`${this.base}/jobs`, { params });
  }

  /**
   * Get a single job by its jobId.
   */
  getJobById(jobId: string): Observable<{ data: SchedulerJob }> {
    return this.http.get<{ data: SchedulerJob }>(`${this.base}/jobs/${jobId}`);
  }

  /**
   * Create a new scheduled job.
   */
  createJob(data: Partial<SchedulerJob>): Observable<{ data: SchedulerJob }> {
    return this.http.post<{ data: SchedulerJob }>(`${this.base}/jobs`, data);
  }

  /**
   * Partially update a job.
   */
  updateJob(jobId: string, data: Partial<SchedulerJob>): Observable<{ data: SchedulerJob }> {
    return this.http.patch<{ data: SchedulerJob }>(`${this.base}/jobs/${jobId}`, data);
  }

  /**
   * Delete a job. hard=true → permanent delete; hard=false → disable only.
   */
  deleteJob(jobId: string, hard = false): Observable<{ message: string }> {
    const params = new HttpParams().set('hard', String(hard));
    return this.http.delete<{ message: string }>(`${this.base}/jobs/${jobId}`, { params });
  }

  /**
   * List all registered handler IDs (for the Add Job form dropdown).
   */
  listHandlers(): Observable<{ data: any[] }> {
    // Call the base API endpoint that returns available scheduler handlers
    return this.http.get<{ data: any[] }>(`${environment.apiUrl}/base/scheduler-handlers`);
  }

  /**
   * Get list of active merchants for PGP_DECRYPTION job assignment.
   * Uses ApiService for proper encryption/decryption handling.
   * Route: GET /api/merchant/getMerchantList
   */
  getMerchantList(): Observable<{ data: any[] }> {
    return this.apiService.get('/merchant/merchant/getMerchantList');
  }

  /**
   * Get list of merchants with PGP configuration for PGP_DECRYPTION job assignment.
   * Uses ApiService for proper encryption/decryption handling.
   * Route: GET /api/merchant/getPgpMerchantList
   */
  getPgpMerchantList(): Observable<{ data: any[] }> {
    return this.apiService.get('/merchant/merchant/getMerchantList');
  }

  // ── Runs ─────────────────────────────────────────────────────────────────

  /**
   * Get all runs across all jobs (paginated).
   */
  getRuns(page = 1, limit = 20): Observable<{ data: PaginatedResponse<JobRun> }> {
    const params = new HttpParams()
      .set('page', String(page))
      .set('limit', String(limit));
    return this.http.get<{ data: PaginatedResponse<JobRun> }>(`${this.base}/runs`, { params });
  }

  /**
   * Get runs for a specific job (most recent first).
   */
  getRunsForJob(jobId: string, limit = 50): Observable<{ data: { data: JobRun[]; total: number } }> {
    const params = new HttpParams().set('limit', String(limit));
    return this.http.get<{ data: { data: JobRun[]; total: number } }>(
      `${this.base}/runs/job/${jobId}`,
      { params }
    );
  }

  /**
   * Get a single run by its MongoDB _id.
   */
  getRunById(runId: string): Observable<{ data: JobRun }> {
    return this.http.get<{ data: JobRun }>(`${this.base}/runs/${runId}`);
  }

  /**
   * Get just the steps array for a run.
   */
  getRunSteps(runId: string): Observable<{ data: StepResult[] }> {
    return this.http.get<{ data: StepResult[] }>(`${this.base}/runs/${runId}/steps`);
  }

  // ── Trigger ──────────────────────────────────────────────────────────────

  /**
   * Manually trigger a job. Responds 202 immediately (fire-and-forget).
   */
  triggerJob(
    jobId: string,
    options: { note?: string; payload?: Record<string, unknown> } = {}
  ): Observable<{ data: { jobId: string; runNumber: number } }> {
    return this.http.post<{ data: { jobId: string; runNumber: number } }>(
      `${this.base}/trigger/${jobId}`,
      options
    );
  }
}
