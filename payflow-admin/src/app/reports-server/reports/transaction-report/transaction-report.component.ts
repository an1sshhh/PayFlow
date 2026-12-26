import { Component, OnInit, OnDestroy, inject, ChangeDetectorRef } from '@angular/core';

import { FormsModule } from '@angular/forms';
import { interval, Subject, Subscription } from 'rxjs';
import { startWith, switchMap, takeUntil } from 'rxjs/operators';

// VMS Components
import { VmsButtonComponent } from '../../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsTableComponent, TableColumn, ActionOption } from '../../../shared/components/data-components/vms-table/vms-table.component';
import { VmsPaginationComponent } from '../../../shared/components/navigation-components/vms-pagination/vms-pagination.component';

// Services
import { ApiService } from '../../../shared/services/api.service';
import { environment } from '../../../../environments/environment';

@Component({
  selector: 'app-transaction-report',
  standalone: true,
  imports: [
    FormsModule,
    VmsButtonComponent,
    VmsTableComponent,
    VmsPaginationComponent
],
  templateUrl: './transaction-report.component.html',
  styleUrls: ['./transaction-report.component.scss']
})
export class TransactionReportComponent implements OnInit, OnDestroy {
  private readonly apiService = inject(ApiService);
  private readonly cdr        = inject(ChangeDetectorRef);
  private readonly destroy$   = new Subject<void>();

  API_URL = environment.apiUrl;

  // Filters received from parent view.component via CustomEvent
  currentFilters: any = {};

  // Download history
  reportsList: any[] = [];
  // Precomputed table rows (reportsList + derived statusDisplay). Rebuilt only
  // when reportsList or currentlyDownloading changes, so the template binds a
  // stable reference instead of calling getTableData() every CD cycle (which
  // allocated a fresh array each tick and churned the OnPush vms-table).
  tableData: any[] = [];
  isLoading           = true;
  downloadInProgress  = false;
  currentlyDownloading: string | null = null;

  // Pagination
  totalRecords = 0;
  totalPages   = 0;
  currentPage  = 1;
  paginator    = { page: 1, pageSize: 10, total: 0 };
  filtermodel: any = { sortby: '_id', page: 1, pagesize: 10, sortdirection: -1 };

  // Auto-refresh
  private autoRefresh?: Subscription;

  // Table config
  tableColumns: TableColumn[] = [
    { key: 'createdAt',     label: 'Download Date', type: 'date',  width: '160px' },
    { key: 'filter',        label: 'Filters',                      width: '400px' },
    { key: 'statusDisplay', label: 'Status',         type: 'badge', width: '120px' }
  ];
  tableOptions: ActionOption[] = [{ label: 'Download', icon: 'download' }];

  ngOnInit(): void {
    // Listen for filter sync events from parent view.component
    window.addEventListener('applyReportFilters', this.onApplyFilters);
    window.addEventListener('resetReportFilters', this.onResetFilters);
    // Listen for the Generate button click from parent
    window.addEventListener('generateAsyncReport', this.onGenerateAsync);

    // Restore any previously set filters
    const stored = localStorage.getItem('reportFilters');
    if (stored) { try { this.currentFilters = JSON.parse(stored); } catch (_) {} }

    this.getReports();
    this.setupAutoRefresh();
  }

  ngOnDestroy(): void {
    this.autoRefresh?.unsubscribe();
    this.destroy$.next();
    this.destroy$.complete();
    window.removeEventListener('applyReportFilters', this.onApplyFilters);
    window.removeEventListener('resetReportFilters', this.onResetFilters);
    window.removeEventListener('generateAsyncReport', this.onGenerateAsync);
  }

  // ── Parent filter events ──────────────────────────────────────────────────
  private onApplyFilters = (e: any): void => {
    const detail = e.detail || {};
    // Ignore if the event targets a different report type
    if (detail.reportType && detail.reportType !== 'transactions') return;
    this.currentFilters = detail;
    this.cdr.detectChanges();
  };

  private onResetFilters = (e: any): void => {
    const detail = e?.detail || {};
    if (detail.reportType && detail.reportType !== 'transactions') return;
    this.currentFilters = {};
    this.cdr.detectChanges();
  };

  // Triggered when user clicks "Generate Report" in the parent filter bar
  private onGenerateAsync = (e: any): void => {
    const detail = e.detail || {};
    if (detail.reportType && detail.reportType !== 'transactions') return;
    this.currentFilters = detail;
    this.cdr.detectChanges();
    this.generateReport();
  };

  // ── Auto-refresh every 20s ────────────────────────────────────────────────
  private setupAutoRefresh(): void {
    this.autoRefresh = interval(20000).pipe(
      startWith(0),
      switchMap(() => this.apiService.post(`${this.API_URL}/reports/view/transactions/list`, this.filtermodel)),
      takeUntil(this.destroy$)
    ).subscribe({
      next: (res: any) => {
        this.reportsList = (res as any)?.items || [];
        this.buildTableData();
        this.cdr.detectChanges();
      },
      error: () => {}
    });
  }

  // ── Generate (queue CSV) ──────────────────────────────────────────────────
  generateReport(): void {
    const f = this.currentFilters;
    const params: Record<string, string> = {};
    if (f.from_date)   params['from_date']  = f.from_date;
    if (f.to_date)     params['to_date']    = f.to_date;
    if (f.status)      params['status']     = f.status;
    if (f.merchant_id) params['merchant']   = f.merchant_id;
    if (f.acquirer_id) params['acquirer']   = f.acquirer_id;
    if (f.curr_code)   params['curr_code']  = f.curr_code;
    params['fileName'] = 'csv';

    const qs = Object.keys(params).length ? '?' + new URLSearchParams(params).toString() : '';

    this.apiService.get(`${this.API_URL}/reports/view/transactions/generate${qs}`)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (data: any) => {
          if ((data as any)?.data) {
            this.reportsList = [(data as any).data, ...this.reportsList];
            this.buildTableData();
            this.currentPage = 1;
            this.getReports();
          }
          this.isLoading = false;
          this.cdr.detectChanges();
        },
        error: () => { this.isLoading = false; this.cdr.detectChanges(); }
      });
  }

  // ── Fetch download history ────────────────────────────────────────────────
  getReports(): void {
    this.isLoading             = true;
    this.filtermodel.page      = this.currentPage;
    this.filtermodel.pagesize  = this.paginator.pageSize;

    this.apiService.post(`${this.API_URL}/reports/view/transactions/list`, this.filtermodel)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (data: any) => {
          const res = data as any;
          if (res?.items) {
            this.reportsList  = res.items || [];
            this.totalRecords = res.total || 0;
            this.totalPages   = res.total_pages || Math.ceil(this.totalRecords / this.filtermodel.pagesize);
            this.currentPage  = res.current_page || this.currentPage;
            this.paginator.total = this.totalRecords;
          } else {
            this.reportsList  = [];
            this.totalRecords = 0;
            this.totalPages   = 0;
          }
          this.buildTableData();
          this.isLoading = false;
          this.cdr.detectChanges();
        },
        error: () => { this.isLoading = false; this.cdr.detectChanges(); }
      });
  }

  // ── Pagination ────────────────────────────────────────────────────────────
  onPageChange(event: any): void {
    if (typeof event === 'object' && event !== null) {
      this.currentPage = event.page;
      if (event.pageSize && event.pageSize !== this.paginator.pageSize) { this.paginator.pageSize = event.pageSize; this.currentPage = 1; }
      else if (event.pageSize) { this.paginator.pageSize = event.pageSize; }
    } else { this.currentPage = event; }
    this.getReports();
  }

  // ── Download ──────────────────────────────────────────────────────────────
  downloadLink(filename: string): string {
    if (!filename) return '';
    const ext = filename.split('.').pop();
    return ext === 'pdf'
      ? `${this.API_URL}/reports/view/transactions/download/${filename}`
      : `${this.API_URL}/reports/view/transactions/download/${filename}`;
  }

  selectForDownload(filename: string): void {
    if (this.downloadInProgress) { alert('Another download is already in progress.'); return; }
    this.currentlyDownloading = filename;
    this.downloadInProgress   = true;
    this.buildTableData(); // statusDisplay reflects the "Downloading" state
    this.cdr.detectChanges();
    setTimeout(() => { this.downloadInProgress = false; this.currentlyDownloading = null; this.buildTableData(); this.cdr.detectChanges(); }, 3000);
  }

  isFileDownloading(filename: string): boolean { return this.currentlyDownloading === filename; }
  isAnyDownloadInProgress(): boolean { return this.downloadInProgress; }

  onActionClicked(event: { option: ActionOption; row: any }): void {
    const { option, row } = event;
    if (option.label !== 'Download') return;
    if (row.status === 'INITIATED') { alert('File is still being processed. Please wait.'); return; }
    if (row.status !== 'COMPLETED') { alert('File is not ready for download.'); return; }
    if (this.isFileDownloading(row.fileName)) { alert('This file is currently being downloaded.'); return; }
    if (this.downloadInProgress) { alert('Another download is already in progress.'); return; }
    this.downloadFile(row);
  }

  downloadFile(report: any): void {
    if (this.downloadInProgress) { alert('Another download is already in progress.'); return; }
    if (report.status !== 'COMPLETED') { alert('File is not ready for download.'); return; }
    this.selectForDownload(report.fileName);
    const url = this.downloadLink(report.fileName);
    if (!url) { alert('Failed to generate download link.'); this.downloadInProgress = false; this.currentlyDownloading = null; return; }
    try {
      const link = document.createElement('a');
      link.href = url; link.target = '_blank'; link.download = report.fileName;
      link.style.display = 'none'; document.body.appendChild(link); link.click(); document.body.removeChild(link);
    } catch (_) { try { window.open(url, '_blank'); } catch (__) { alert('Failed to start download.'); this.downloadInProgress = false; this.currentlyDownloading = null; } }
  }

  // ── Table helpers ─────────────────────────────────────────────────────────
  // Rebuild the precomputed table rows. Call whenever reportsList or the
  // download state (currentlyDownloading, which feeds statusDisplay) changes.
  private buildTableData(): void {
    this.tableData = this.reportsList.map(r => ({ ...r, statusDisplay: this.getStatusDisplay(r) }));
  }

  getStatusDisplay(report: any): string {
    if (report.status === 'INITIATED') return 'Processing';
    if (report.status === 'COMPLETED') return this.isFileDownloading(report.fileName) ? 'Downloading' : 'Ready';
    return report.status || 'Unknown';
  }

  trackByReportId(_: number, r: any): any { return r._id || r.id || _; }
}
