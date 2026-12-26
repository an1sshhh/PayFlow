import { ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { LowerCasePipe } from '@angular/common';
import { Subject, finalize, takeUntil, timeout } from 'rxjs';

import { VmsPaginationComponent } from '../../../shared/components/navigation-components/vms-pagination/vms-pagination.component';

import { ApiService } from '../../../shared/services/api.service';
import { environment } from '../../../../environments/environment';
import type { ReconCompareRow } from '../../../reports/recon-txn-compare/recon-txn-compare.component';

const REPORT_TYPE = 'recon-txn-compare';

@Component({
  selector: 'app-recon-txn-compare-view',
  standalone: true,
  imports: [LowerCasePipe, VmsPaginationComponent],
  templateUrl: './recon-txn-compare.component.html',
  styleUrls: ['./recon-txn-compare.component.scss']
})
export class ReconTxnCompareViewComponent implements OnInit, OnDestroy {
  private readonly apiService = inject(ApiService);
  private readonly cdr        = inject(ChangeDetectorRef);
  private readonly destroy$   = new Subject<void>();

  readonly API_URL = environment.apiUrl;

  isLoading = false;
  tableData: ReconCompareRow[] = [];
  paginator = { page: 1, pageSize: 10, total: 0 };

  // Filters received from the parent view.component via event (defaults to today, like the scheduler)
  private activeFilters: any = {};

  // ── Lifecycle ────────────────────────────────────────────────────────────
  ngOnInit(): void {
    window.addEventListener('applyReportFilters', this.onApplyFilters);
    window.addEventListener('resetReportFilters', this.onResetFilters);
    window.addEventListener('downloadSearchCSV',  this.onDownloadCSV);
    window.addEventListener('downloadSearchPDF',  this.onDownloadPDF);

    const stored = localStorage.getItem('reportFilters');
    if (stored) {
      try {
        const parsed = JSON.parse(stored);
        if (parsed.reportType === REPORT_TYPE) this.activeFilters = parsed;
      } catch (_) {}
    }
    if (!this.activeFilters.from_date && !this.activeFilters.to_date) {
      this.activeFilters = this.todayFilters();
    }

    this.fetchCompare();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
    window.removeEventListener('applyReportFilters', this.onApplyFilters);
    window.removeEventListener('resetReportFilters', this.onResetFilters);
    window.removeEventListener('downloadSearchCSV',  this.onDownloadCSV);
    window.removeEventListener('downloadSearchPDF',  this.onDownloadPDF);
  }

  private todayFilters(): any {
    const d = new Date();
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    return { reportType: REPORT_TYPE, from_date: day, to_date: day };
  }

  // ── Parent filter events ─────────────────────────────────────────────────
  private onApplyFilters = (e: any): void => {
    const detail = e.detail || {};
    if (detail.reportType && detail.reportType !== REPORT_TYPE) return;
    this.activeFilters = detail;
    this.paginator.page = 1;
    this.fetchCompare();
  };

  private onResetFilters = (e: any): void => {
    const detail = e?.detail || {};
    if (detail.reportType && detail.reportType !== REPORT_TYPE) return;
    this.activeFilters = this.todayFilters();
    this.paginator.page = 1;
    this.fetchCompare();
  };

  private onDownloadCSV = (e: any): void => {
    if (!this.isForThisReport(e)) return;
    this.triggerDownload('download', e.detail);
  };

  private onDownloadPDF = (e: any): void => {
    if (!this.isForThisReport(e)) return;
    this.triggerDownload('download/pdf', e.detail);
  };

  private isForThisReport(e: any): boolean {
    const type = e?.detail?.reportType;
    return !type || type === REPORT_TYPE;
  }

  /** Both files are built server-side with the scheduler's builders, so they match the emailed report. */
  private triggerDownload(path: string, detail: any): void {
    const f = detail && Object.keys(detail).length > 1 ? detail : this.activeFilters;
    const query = new URLSearchParams();
    if (f.from_date) query.set('from_date', f.from_date);
    if (f.to_date)   query.set('to_date',   f.to_date);
    window.open(`${this.API_URL}/reports/view/recon-txn-compare/${path}?${query.toString()}`, '_blank');
  }

  // ── Pagination ────────────────────────────────────────────────────────────
  onPageChange(event: { page: number; pageSize: number }): void {
    this.paginator.page = event.page;
    this.paginator.pageSize = event.pageSize;
    this.fetchCompare();
  }

  /** Amounts come back null when the order has no value; show a dash like the other columns. */
  show(v: number | null | undefined): string | number {
    return v === null || v === undefined ? '-' : v;
  }

  // ── Result dots ──────────────────────────────────────────────────────────
  dotClass(val: boolean | null): string {
    if (val === null || val === undefined) return 'dot-na';
    return val ? 'dot-match' : 'dot-diff';
  }

  dotTitle(field: string, val: boolean | null): string {
    if (val === null || val === undefined) return `${field}: not compared`;
    return `${field}: ${val ? 'match' : 'differs'}`;
  }

  // ── Fetch ────────────────────────────────────────────────────────────────
  private fetchCompare(): void {
    this.isLoading = true;
    this.cdr.detectChanges();

    const f = this.activeFilters;
    const body = {
      page: this.paginator.page,
      pagesize: this.paginator.pageSize,
      filters: { from_date: f.from_date || '', to_date: f.to_date || '' }
    };

    this.apiService.post(`${this.API_URL}/base/recon-txn-compare/list`, body)
      .pipe(
        timeout(30000),
        takeUntil(this.destroy$),
        finalize(() => { this.isLoading = false; this.cdr.detectChanges(); })
      )
      .subscribe({
        next: (response: any) => {
          const payload = response?.data?.items
            ? response.data
            : (response?.items ? response : (response?.data || {}));

          this.paginator.total = payload?.total || response?.pagination?.totalItems || 0;
          this.tableData = (payload?.items || []).map((item: any) => ({
            ...item,
            id: item.id || item._id
          }));
          this.cdr.detectChanges();
        },
        error: () => {
          this.tableData = [];
          this.paginator.total = 0;
          this.cdr.detectChanges();
        }
      });
  }
}
