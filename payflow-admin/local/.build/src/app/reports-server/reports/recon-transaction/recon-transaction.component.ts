import { DatePipe } from '@angular/common';
import { ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Subject, finalize, takeUntil, timeout } from 'rxjs';

import { VmsTableComponent, TableColumn } from '../../../shared/components/data-components/vms-table/vms-table.component';
import { VmsPaginationComponent } from '../../../shared/components/navigation-components/vms-pagination/vms-pagination.component';

import { ApiService } from '../../../shared/services/api.service';
import { environment } from '../../../../environments/environment';

@Component({
  selector: 'app-recon-transaction',
  standalone: true,
  imports: [FormsModule, VmsTableComponent, VmsPaginationComponent],
  providers: [DatePipe],
  templateUrl: './recon-transaction.component.html',
  styleUrls: ['./recon-transaction.component.scss']
})
export class ReconTransactionComponent implements OnInit, OnDestroy {
  private readonly apiService = inject(ApiService);
  private readonly cdr        = inject(ChangeDetectorRef);
  private readonly destroy$   = new Subject<void>();

  readonly API_URL = environment.apiUrl;

  isLoading = false;
  items: any[] = [];
  tableData: any[] = [];

  paginator = { page: 1, pageSize: 10, total: 0 };

  // Filters received from the parent view.component via event
  private activeFilters: any = {};

  tableColumns: TableColumn[] = [
    { key: 'transaction_id',  label: 'Transaction ID' },
    { key: 'mid',             label: 'Merchant ID (MID)' },
    { key: 'terminal_id',     label: 'Terminal ID' },
    { key: 'merchant_token',  label: 'Merchant Token' },
    { key: 'amount',          label: 'Amount',            type: 'number' },
    { key: 'currency',        label: 'Currency' },
    { key: 'redeem_point',    label: 'Redeem Points',     type: 'number' },
    { key: 'redeem_amount',   label: 'Redeem Amount',     type: 'number' },
    { key: 'status_code',     label: 'Status Code' },
    { key: 'status',          label: 'Status' },
    { key: 'txn_datetime',    label: 'Transaction DateTime', type: 'date', filterFormat: 'dd/MM/yyyy HH:mm:ss' },
    { key: 'createdAt',       label: 'Created Date',         type: 'date', filterFormat: 'dd/MM/yyyy HH:mm:ss' }
  ];

  // ── Lifecycle ────────────────────────────────────────────────────────────
  ngOnInit(): void {
    window.addEventListener('applyReportFilters', this.onApplyFilters);
    window.addEventListener('resetReportFilters', this.onResetFilters);
    window.addEventListener('downloadSearchCSV',  this.onDownloadCSV);

    // Restore any cached filters
    const stored = localStorage.getItem('reportFilters');
    if (stored) {
      try {
        const parsed = JSON.parse(stored);
        if (!parsed.reportType || parsed.reportType === 'recon-transaction') {
          this.activeFilters = parsed;
        }
      } catch (_) {}
    }

    this.fetchReconTransactions();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
    window.removeEventListener('applyReportFilters', this.onApplyFilters);
    window.removeEventListener('resetReportFilters', this.onResetFilters);
    window.removeEventListener('downloadSearchCSV',  this.onDownloadCSV);
  }

  // ── Parent filter events ─────────────────────────────────────────────────
  private onApplyFilters = (e: any): void => {
    const detail = e.detail || {};
    if (detail.reportType && detail.reportType !== 'recon-transaction') return;
    this.activeFilters = detail;
    this.paginator.page = 1;
    this.fetchReconTransactions();
    this.cdr.detectChanges();
  };

  private onResetFilters = (e: any): void => {
    const detail = e?.detail || {};
    if (detail.reportType && detail.reportType !== 'recon-transaction') return;
    this.activeFilters = {};
    this.paginator.page = 1;
    this.items = [];
    this.tableData = [];
    this.paginator.total = 0;
    this.cdr.detectChanges();
  };

  // Download CSV with the currently active search filters
  private onDownloadCSV = (e: any): void => {
    const detail = e?.detail || {};
    if (detail.reportType && detail.reportType !== 'recon-transaction') return;
    // Use the event filters if provided, otherwise use activeFilters from last search
    const f = Object.keys(detail).length > 1 ? detail : this.activeFilters;
    this.triggerDownload(f);
  };

  private triggerDownload(f: any): void {
    const query = new URLSearchParams();
    if (f.from_date)      query.set('from_date',     f.from_date);
    if (f.to_date)        query.set('to_date',        f.to_date);
    if (f.mid)            query.set('mid',            f.mid);
    if (f.terminal_id)    query.set('terminal_id',    f.terminal_id);
    if (f.transaction_id) query.set('transaction_id', f.transaction_id);
    if (f.merchant_token) query.set('merchant_token', f.merchant_token);
    window.open(`${this.API_URL}/reports/view/recon-transaction/download?${query.toString()}`, '_blank');
  }

  // ── Pagination ────────────────────────────────────────────────────────────
  onPageChange(event: { page: number; pageSize: number }): void {
    this.paginator.page = event.page;
    this.paginator.pageSize = event.pageSize;
    this.fetchReconTransactions();
  }

  // ── Fetch ────────────────────────────────────────────────────────────────
  private fetchReconTransactions(): void {
    this.isLoading = true;
    this.cdr.detectChanges();

    const f = this.activeFilters;
    const requestBody = {
      page:          this.paginator.page,
      pagesize:      this.paginator.pageSize,
      sortby:        'createdAt',
      sortdirection: -1,
      filters: {
        from_date:       f.from_date      || '',
        to_date:         f.to_date        || '',
        mid:             (f.mid           || '').trim(),
        terminal_id:     (f.terminal_id   || '').trim(),
        transaction_id:  (f.transaction_id || '').trim(),
        merchant_token:  (f.merchant_token || '').trim()
      }
    };

    this.apiService.post(`${this.API_URL}/reports/view/recon-transaction/list`, requestBody)
      .pipe(
        timeout(30000),
        takeUntil(this.destroy$),
        finalize(() => { this.isLoading = false; this.cdr.detectChanges(); })
      )
      .subscribe({
        next: (response: any) => {
          const payload = response?.data || {};
          this.items        = payload?.items || [];
          this.paginator.total = payload?.total || 0;

          this.tableData = this.items.map((item: any) => ({
            id:             item._id,
            transaction_id: item.transaction_id || '-',
            mid:            item.mid            || '-',
            terminal_id:    item.terminal_id    || '-',
            merchant_token: item.merchant_token || '-',
            amount:         item.amount != null ? item.amount / 100 : 0,
            currency:       item.currency       || '-',
            redeem_point:   item.redeem_point   ?? 0,
            redeem_amount:  item.redeem_amount  != null ? item.redeem_amount / 100 : 0,
            status_code:    item.status_code    || '-',
            status:         item.status         || '-',
            txn_datetime:   item.txn_datetime,
            createdAt:      item.createdAt
          }));

          this.cdr.detectChanges();
        },
        error: () => {
          this.items        = [];
          this.tableData    = [];
          this.paginator.total = 0;
          this.cdr.detectChanges();
        }
      });
  }
}
