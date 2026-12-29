/* eslint-disable @typescript-eslint/no-explicit-any */
import { Component, OnChanges, SimpleChanges, inject, ChangeDetectorRef, input } from '@angular/core';
import { ReportsApiService, ScheduleLog } from '../../../../services/reports-api.service';
import { PfPaginationComponent, PfTableComponent, TableColumn, TableRow } from '../../../../../ui/data';
import { PfAlertComponent } from '../../../../../ui/layout';

@Component({
  selector: 'app-logs',
  standalone: true,
  imports: [PfAlertComponent, PfPaginationComponent, PfTableComponent],
  templateUrl: './logs.component.html',
  styleUrl: './logs.component.scss'
})
export class LogsComponent implements OnChanges {
  readonly scheduleId = input('');
  readonly merchantName = input('');

  private readonly reportsApiService = inject(ReportsApiService);
  private readonly cdr = inject(ChangeDetectorRef);

  readonly columns: TableColumn[] = [
    { key: 'number', label: '#', type: 'number', card: 'detail' },
    { key: 'executedAt', label: 'Executed at', type: 'date', filterFormat: 'dd MMM yyyy, HH:mm', card: 'title' },
    { key: 'status', label: 'Status', type: 'badge', badgeMapping: { colors: { success: 'green', failed: 'red', running: 'purple' } } },
    { key: 'recordsProcessed', label: 'Records', type: 'number', card: 'summary' },
    { key: 'emailsSent', label: 'Emails sent', type: 'number', card: 'summary' },
    { key: 'emailsFailed', label: 'Emails failed', type: 'number', card: 'detail' },
    { key: 'retryCount', label: 'Retry count', type: 'number', card: 'detail' },
    { key: 'error', label: 'Error', card: 'detail' },
  ];
  rows: TableRow[] = [];

  logs: ScheduleLog[] = [];
  loading = false;
  error = '';
  page = 1;
  pageSize = 10;
  total = 0;

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['scheduleId'] && this.scheduleId()) {
      this.page = 1;
      this.loadLogs();
    }
  }

  loadLogs(): void {
    const scheduleId = this.scheduleId();
    if (!scheduleId) return;
    
    this.loading = true;
    this.error = '';
    
    this.reportsApiService.getScheduleLogs(scheduleId, this.page, this.pageSize)
      .subscribe({
        next: (res: any) => {
          const data = res?.data || res;
          this.logs = data?.items || [];
          this.total = data?.total || 0;
          this.rows = this.logs.map((log, i) => ({
            id: i,
            number: (this.page - 1) * this.pageSize + i + 1,
            status: log.status,
            executedAt: log.executedAt,
            recordsProcessed: log.recordsProcessed || 0,
            emailsSent: log.emailsSent || 0,
            emailsFailed: log.emailsFailed || 0,
            retryCount: log.retryCount || 0,
            error: log.error,
          }));
          this.loading = false;
          this.cdr.detectChanges();
        },
        error: (err: any) => {
          this.error = err?.error?.message || 'Failed to load logs';
          this.loading = false;
          this.cdr.detectChanges();
        }
      });
  }

  onPageChange(event: { page: number; pageSize: number }): void {
    this.page = event.page;
    this.pageSize = event.pageSize;
    this.loadLogs();
  }
}
