import { Injectable } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../../environments/environment';

export interface CronJob {
  _id: string;
  name: string;
  job_date: Date;
  status: 'pending' | 'in_progress' | 'completed' | 'failed' | 'completed_with_errors';
  started_at: Date;
  completed_at?: Date;
  error_message?: string;
  metadata?: any;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface SchedulerJourneyLog {
  _id: string;
  job_id: string;
  step: string;
  log_message?: string;
  retry: number;
  step_status: 'pending' | 'success' | 'failed';
  file_path?: string;
  file_name?: string;
  started_at: Date;
  completed_at?: Date;
  error_details?: any;
  outprocessing_file_name?: string;
  outprocessing_file_status?: boolean;
}

@Injectable({
  providedIn: 'root'
})
export class SftpSchedulerService {
  private apiUrl = `${environment.apiUrl}/base`;

  constructor(private http: HttpClient) { }

  /**
   * Get all cron jobs with pagination and filters
   */
  getCronJobs(page: number = 1, pageSize: number = 10, filters?: any): Observable<any> {
    let params = new HttpParams()
      .set('page', page.toString())
      .set('pageSize', pageSize.toString());

    if (filters) {
      if (filters.name) {
        params = params.set('name', filters.name);
      }
      if (filters.status) {
        params = params.set('status', filters.status);
      }
      if (filters.job_date_from) {
        params = params.set('job_date_from', filters.job_date_from);
      }
      if (filters.job_date_to) {
        params = params.set('job_date_to', filters.job_date_to);
      }
    }

    return this.http.get<any>(`${this.apiUrl}/cron-jobs`, { params });
  }

  /**
   * Get a specific cron job by ID
   */
  getCronJobById(jobId: string): Observable<CronJob> {
    return this.http.get<CronJob>(`${this.apiUrl}/cron-jobs/${jobId}`);
  }

  /**
   * Get scheduler journey logs for a specific job
   */
  getSchedulerJourneyLogs(jobId: string): Observable<SchedulerJourneyLog[]> {
    return this.http.get<SchedulerJourneyLog[]>(`${this.apiUrl}/journey-logs/${jobId}`);
  }

  /**
   * Retry a failed cron job
   */
  retryCronJob(jobId: string): Observable<any> {
    return this.http.post(`${this.apiUrl}/cron-jobs/${jobId}/retry`, {});
  }

  /**
   * Delete a cron job
   */
  deleteCronJob(jobId: string): Observable<any> {
    return this.http.delete(`${this.apiUrl}/cron-jobs/${jobId}`);
  }
}
