import { Component, OnInit, OnDestroy, inject, ChangeDetectorRef } from '@angular/core';
import { CommonModule, DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subject } from 'rxjs';

import { VmsTableComponent, TableColumn } from '../../../shared/components/data-components/vms-table/vms-table.component';
import { VmsPaginationComponent } from '../../../shared/components/navigation-components/vms-pagination/vms-pagination.component';

import { environment } from '../../../../environments/environment';

@Component({
  selector: 'app-sftp-scheduler-logs',
  standalone: true,
  imports: [CommonModule, FormsModule, VmsTableComponent, VmsPaginationComponent],
  providers: [DatePipe],
  templateUrl: './sftp-scheduler-logs.component.html',
  styleUrls: ['./sftp-scheduler-logs.component.scss']
})
export class SftpSchedulerLogsComponent implements OnInit, OnDestroy {
  private readonly cdr      = inject(ChangeDetectorRef);
  private readonly destroy$ = new Subject<void>();

  readonly API_URL = environment.apiUrl;

  isLoading      = false;
  items:    any[] = [];
  tableData: any[] = [];

  paginator = { page: 1, pageSize: 10, total: 0 };

  // Filters from parent view.component
  private activeFilters: any = {};

  // Journey modal state
  showModal        = false;
  journeyLoading   = false;
  journeyLogs:   any[] = [];
  selectedJobName  = '';

  // ── Table columns ──────────────────────────────────────────────────────────
  tableColumns: TableColumn[] = [
    { key: 'name',         label: 'Job Name' },
    { key: 'job_date',     label: 'Job Date',      type: 'date', filterFormat: 'MMM d, yyyy, h:mm a' },
    { key: 'status',       label: 'Status',        type: 'badge', width: '120px' },
    { key: 'started_at',   label: 'Started At',    type: 'date', filterFormat: 'MMM d, yyyy, h:mm a' },
    { key: 'completed_at', label: 'Completed At',  type: 'date', filterFormat: 'MMM d, yyyy, h:mm a' }
  ];

  tableOptions = [{ label: 'View Logs', icon: 'eye' }];

  // ── Lifecycle ────────────────────────────────────────────────────────────
  ngOnInit(): void {
    window.addEventListener('applyReportFilters', this.onApplyFilters);
    window.addEventListener('resetReportFilters', this.onResetFilters);
    window.addEventListener('downloadSearchCSV', this.onDownloadCSV);

    const stored = localStorage.getItem('reportFilters');
    if (stored) {
      try {
        const p = JSON.parse(stored);
        if (!p.reportType || p.reportType === 'sftp-scheduler-logs') this.activeFilters = p;
      } catch (_) {}
    }

    this.fetchLogs();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
    window.removeEventListener('applyReportFilters', this.onApplyFilters);
    window.removeEventListener('resetReportFilters', this.onResetFilters);
    window.removeEventListener('downloadSearchCSV', this.onDownloadCSV);
  }

  // ── Parent events ─────────────────────────────────────────────────────────
  private onApplyFilters = (e: any): void => {
    const d = e.detail || {};
    if (d.reportType && d.reportType !== 'sftp-scheduler-logs') return;
    this.activeFilters = d;
    this.paginator.page = 1;
    this.fetchLogs();
    this.cdr.detectChanges();
  };

  private onResetFilters = (e: any): void => {
    const d = e?.detail || {};
    if (d.reportType && d.reportType !== 'sftp-scheduler-logs') return;
    this.activeFilters = {};
    this.paginator.page = 1;
    this.fetchLogs();
    this.cdr.detectChanges();
  };

  // ── CSV Download ──────────────────────────────────────────────────────────
  private onDownloadCSV = (e: any): void => {
    const detail = e?.detail || {};
    if (detail.reportType && detail.reportType !== 'sftp-scheduler-logs') return;
    this.exportCsv();
  };

  exportCsv(): void {
    const f = this.activeFilters;
    const body = {
      filters: {
        step:        (f.step || '').trim(),
        step_status: f.step_status || '',
        retry:       f.retry !== undefined ? f.retry : undefined
      }
    };

    fetch(`${this.API_URL}/reports/export/sftp-scheduler-logs`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })
      .then(r => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.blob();
      })
      .then(blob => {
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `sftp-scheduler-logs-${new Date().getTime()}.csv`;
        a.click();
        window.URL.revokeObjectURL(url);
      })
      .catch(err => {
        console.error('Error downloading CSV:', err);
        alert('Failed to download CSV. Please try again.');
      });
  };

  // ── Fetch cron jobs ───────────────────────────────────────────────────────
  private fetchLogs(): void {
    this.isLoading = true;
    this.cdr.detectChanges();

    const f = this.activeFilters;
    const body = {
      page:    this.paginator.page,
      pagesize: this.paginator.pageSize,
      filters: {
        name:      (f.sftp_job_name   || '').trim(),
        status:    f.sftp_status      || '',
        from_date: f.from_date        || '',
        to_date:   f.to_date          || ''
      }
    };

    fetch(`${this.API_URL}/reports/view/sftp-scheduler-logs/list`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })
      .then(r => r.json())
      .then((res: any) => {
        const payload = res?.data || {};
        this.items           = payload.items || [];
        this.paginator.total = payload.total  || 0;
        this.tableData       = this.items.map(j => ({
          _id:          j._id,
          name:         j.name || '-',
          job_date:     j.job_date,
          status:       this.formatStatus(j.status),
          started_at:   j.started_at,
          completed_at: j.completed_at
        }));
        this.isLoading = false;
        this.cdr.detectChanges();
      })
      .catch(() => {
        this.items = []; this.tableData = []; this.paginator.total = 0;
        this.isLoading = false;
        this.cdr.detectChanges();
      });
  }

  // ── Table actions ─────────────────────────────────────────────────────────
  onActionClicked(event: { option: any; row: any }): void {
    if (event.option.label === 'View Logs') {
      this.openJourneyModal(event.row);
    }
  }

  openJourneyModal(row: any): void {
    this.selectedJobName = row.name || row._id;
    this.showModal       = true;
    this.journeyLogs     = [];
    this.journeyLoading  = true;
    this.cdr.detectChanges();

    fetch(`${this.API_URL}/reports/view/sftp-scheduler-logs/journey/${row._id}`, { credentials: 'include' })
      .then(r => r.json())
      .then((res: any) => {
        this.journeyLogs    = (res?.data || []);
        this.journeyLoading = false;
        this.cdr.detectChanges();
      })
      .catch(() => { this.journeyLoading = false; this.cdr.detectChanges(); });
  }

  closeModal(): void { this.showModal = false; this.journeyLogs = []; }

  // ── Pagination ────────────────────────────────────────────────────────────
  onPageChange(event: { page: number; pageSize: number }): void {
    this.paginator.page     = event.page;
    this.paginator.pageSize = event.pageSize;
    this.fetchLogs();
  }

  // ── Helpers ───────────────────────────────────────────────────────────────
  formatStatus(s: string): string {
    const map: Record<string, string> = { pending: 'Pending', in_progress: 'In Progress', completed: 'Completed', failed: 'Failed' };
    return map[s] ?? s;
  }

  formatStepName(step: string): string {
    return (step || '').replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  }

  stepStatusClass(status: string): string {
    if (status === 'success') return 'badge-success';
    if (status === 'failed')  return 'badge-failed';
    return 'badge-pending';
  }

  get journeyStats() {
    const success = this.journeyLogs.filter(l => l.step_status === 'success').length;
    const failed  = this.journeyLogs.filter(l => l.step_status === 'failed').length;
    return { total: this.journeyLogs.length, success, failed };
  }
}
