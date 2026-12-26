import { Injectable } from '@angular/core';
import { HttpClient, HttpParams, HttpResponse } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../../environments/environment';

export interface ReportFilter {
  reportType: string;
  filters: {
    merchant?: string;
    acquirer?: string;
    dateFrom?: string;
    dateTo?: string;
    status?: string;
    [key: string]: any;
  };
  page?: number;
  limit?: number;
}

export interface ReportConfig {
  _id?: string;
  reportId: string;
  name: string;
  category: string;
  view: boolean;
  schedule: boolean;
}

export interface ScheduleConfig {
  _id?: string;
  reportType: string;
  name: string;
  frequency: {
    type: 'daily' | 'weekly' | 'monthly' | 'custom';
    cronExpression?: string;
    timezone?: string;
    daily?: {
      enabled?: boolean;
    };
    weekly?: {
      day: string;
      enabled?: boolean;
    };
    monthly?: {
      date: number;
      enabled?: boolean;
    };
  };
  recipients: {
    emailIds: string[];
  };
  docFormat: {
    pdf: boolean;
    csv: boolean;
    excel: boolean;
  };
  filters?: any;
  status: 'active' | 'paused';
  lastExecuted?: Date;
  nextScheduledAt?: Date;
}

export interface ScheduleLog {
  _id: string;
  scheduleId: string;
  reportType: string;
  executedAt: Date;
  status: 'success' | 'failed' | 'running';
  recordsProcessed?: number;
  error?: string;
  emailsSent: number;
  emailsFailed: number;
  retryCount: number;
}

@Injectable({
  providedIn: 'root'
})
export class ReportsApiService {
  private baseUrl = `${environment.apiUrl}/reports`;

  constructor(private http: HttpClient) {}

  // ────────────────────────────────────────────────────────────────────────────
  // VIEW OPERATIONS
  // ────────────────────────────────────────────────────────────────────────────

  /**
   * Filter and view reports with pagination
   */
  filterReports(filter: ReportFilter): Observable<any> {
    return this.http.post(`${this.baseUrl}/view/filter`, filter);
  }

  /**
   * Export report to PDF
   */
  exportPDF(reportType: string, filters: any): Observable<Blob> {
    const params = new HttpParams()
      .set('reportType', reportType)
      .set('filters', JSON.stringify(filters));

    return this.http.get(`${this.baseUrl}/view/export/pdf`, {
      params,
      responseType: 'blob'
    });
  }

  /**
   * Export report to CSV
   */
  exportCSV(reportType: string, filters: any): Observable<Blob> {
    const params = new HttpParams()
      .set('reportType', reportType)
      .set('filters', JSON.stringify(filters));

    return this.http.get(`${this.baseUrl}/view/export/csv`, {
      params,
      responseType: 'blob'
    });
  }

  /**
   * Export report to Excel
   */
  exportExcel(reportType: string, filters: any): Observable<Blob> {
    const params = new HttpParams()
      .set('reportType', reportType)
      .set('filters', JSON.stringify(filters));

    return this.http.get(`${this.baseUrl}/view/export/excel`, {
      params,
      responseType: 'blob'
    });
  }

  // ────────────────────────────────────────────────────────────────────────────
  // MIS REPORTS
  // ────────────────────────────────────────────────────────────────────────────

  /**
   * Generate & download an MIS report file for a given MIS Config + date range.
   * Filename comes back on the Content-Disposition header, so we return the
   * full HttpResponse (not just the Blob) and let the component read it.
   */
  generateMisReport(misConfigId: string, fromDate?: string, toDate?: string): Observable<HttpResponse<Blob>> {
    let params = new HttpParams().set('misConfigId', misConfigId);
    if (fromDate) params = params.set('from_date', fromDate);
    if (toDate) params = params.set('to_date', toDate);

    return this.http.get(`${this.baseUrl}/view/mis-reports/generate`, {
      params,
      responseType: 'blob',
      observe: 'response'
    });
  }

  // ────────────────────────────────────────────────────────────────────────────
  // SCHEDULE OPERATIONS
  // ────────────────────────────────────────────────────────────────────────────

  /**
   * Create a new schedule
   */
  createSchedule(schedule: ScheduleConfig): Observable<any> {
    return this.http.post(`${this.baseUrl}/schedule/create`, schedule);
  }

  /**
   * Update an existing schedule
   */
  updateSchedule(id: string, schedule: Partial<ScheduleConfig>): Observable<any> {
    return this.http.put(`${this.baseUrl}/schedule/${id}`, schedule);
  }

  /**
   * Filter schedules with pagination
   */
  filterSchedules(filters: any): Observable<any> {
    return this.http.post(`${this.baseUrl}/schedule/filter`, filters);
  }

  /**
   * Delete a schedule
   */
  deleteSchedule(id: string): Observable<any> {
    return this.http.delete(`${this.baseUrl}/schedule/${id}`);
  }

  /**
   * Get schedule by ID
   */
  getScheduleById(id: string): Observable<any> {
    return this.http.get(`${this.baseUrl}/schedule/${id}`);
  }

  /**
   * Get execution logs for a schedule
   */
  getScheduleLogs(scheduleId: string, page: number = 1, limit: number = 20): Observable<any> {
    return this.http.post(`${this.baseUrl}/schedule/${scheduleId}/logs`, {
      page,
      limit
    });
  }

  /**
   * Get all available report types from config
   */
  getReportConfigs(): Observable<ReportConfig[]> {
    return this.http.get<ReportConfig[]>(`${this.baseUrl}/config`);
  }

  /**
   * Trigger a schedule manually (run now)
   */
  triggerSchedule(scheduleId: string): Observable<any> {
    return this.http.post(`${this.baseUrl}/schedule/${scheduleId}/trigger`, {});
  }

  /**
   * Pause/Resume a schedule
   */
  toggleScheduleStatus(scheduleId: string, status: 'active' | 'paused'): Observable<any> {
    return this.http.patch(`${this.baseUrl}/schedule/${scheduleId}/status`, { status });
  }
}
