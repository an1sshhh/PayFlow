import { Component, OnInit, OnDestroy, inject, ChangeDetectorRef } from '@angular/core';

import { interval, Subject, Subscription } from 'rxjs';
import { startWith, switchMap, takeUntil } from 'rxjs/operators';

import { ActionOption, PfPaginationComponent, PfTableComponent, TableColumn } from '../../../ui/data';
import { PfSectionComponent } from '../../../ui/layout';

import { ApiService } from '../../../shared/services/api.service';
import { environment } from '../../../../environments/environment';

@Component({
  selector: 'app-order-transaction-report',
  standalone: true,
  imports: [PfPaginationComponent, PfSectionComponent, PfTableComponent],
  templateUrl: './order-transaction-report.component.html',
  styleUrls: ['./order-transaction-report.component.scss']
})
export class OrderTransactionReportComponent implements OnInit, OnDestroy {
  private readonly apiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy$ = new Subject<void>();

  API_URL = environment.apiUrl;
  currentFilters: any = {};

  reportsList: any[] = [];
  // Precomputed table rows (reportsList + derived statusDisplay). Rebuilt only
  // when reportsList or currentlyDownloading changes, so the template binds a
  // stable reference instead of calling getTableData() every CD cycle.
  tableData: any[] = [];
  isLoading = true;
  downloadInProgress = false;
  currentlyDownloading: string | null = null;

  totalRecords = 0;
  totalPages = 0;
  currentPage = 1;
  paginator = { page: 1, pageSize: 10, total: 0 };
  filtermodel: any = { sortby: '_id', page: 1, pagesize: 10, sortdirection: -1 };

  private autoRefresh?: Subscription;

  tableColumns: TableColumn[] = [
    { key: 'createdAt', label: 'Generated date', type: 'date', filterFormat: 'dd MMM yyyy, hh:mm a', width: '170px', card: 'title' },
    { key: 'filter', label: 'Applied filters', width: '420px', card: 'summary' },
    {
      key: 'statusDisplay', label: 'Status', type: 'badge', width: '120px',
      badgeMapping: { colors: { Ready: 'green', Processing: 'purple', Downloading: 'blue', Failed: 'red' } },
    },
  ];

  tableOptions: ActionOption[] = [
    { label: 'Download', icon: 'download' }
  ];

  ngOnInit(): void {
    window.addEventListener('applyReportFilters', this.onApplyFilters);
    window.addEventListener('resetReportFilters', this.onResetFilters);
    window.addEventListener('generateAsyncReport', this.onGenerateAsync);

    const stored = localStorage.getItem('reportFilters');
    if (stored) {
      try {
        const parsed = JSON.parse(stored);
        if (!parsed.reportType || parsed.reportType === 'order-transaction') {
          this.currentFilters = parsed;
        }
      } catch (_) {}
    }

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

  private onApplyFilters = (event: any): void => {
    const detail = event.detail || {};
    if (detail.reportType && detail.reportType !== 'order-transaction') return;
    this.currentFilters = detail;
    this.cdr.detectChanges();
  };

  private onResetFilters = (event: any): void => {
    const detail = event?.detail || {};
    if (detail.reportType && detail.reportType !== 'order-transaction') return;
    this.currentFilters = {};
    this.cdr.detectChanges();
  };

  private onGenerateAsync = (event: any): void => {
    const detail = event.detail || {};
    if (detail.reportType && detail.reportType !== 'order-transaction') return;
    this.currentFilters = detail;
    this.cdr.detectChanges();
    this.generateReport();
  };

  private setupAutoRefresh(): void {
    this.autoRefresh = interval(20000).pipe(
      startWith(0),
      switchMap(() => this.apiService.post(`${this.API_URL}/reports/view/order-transaction/list`, this.filtermodel)),
      takeUntil(this.destroy$)
    ).subscribe({
      next: (res: any) => {
        this.reportsList = res?.items || [];
        this.buildTableData();
        this.cdr.detectChanges();
      },
      error: () => {}
    });
  }

  generateReport(): void {
    const filters = this.currentFilters;
    const params: Record<string, string> = {};

    if (filters.from_date) params['from_date'] = filters.from_date;
    if (filters.to_date) params['to_date'] = filters.to_date;
    if (filters.status) params['status'] = filters.status;
    if (filters.curr_code) params['curr_code'] = filters.curr_code;
    if (filters.merchant_mid) params['merchant_mid'] = filters.merchant_mid;
    if (filters.merchant_id) params['merchant_id'] = filters.merchant_id;
    if (filters.acquirer_code) params['acquirer_code'] = filters.acquirer_code;
    if (filters.acquirer_id) params['acquirer_id'] = filters.acquirer_id;

    const queryString = Object.keys(params).length
      ? `?${new URLSearchParams(params).toString()}`
      : '';

    this.apiService.get(`${this.API_URL}/reports/view/order-transaction/generate${queryString}`)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res: any) => {
          if (res?.data) {
            this.reportsList = [res.data, ...this.reportsList];
            this.buildTableData();
            this.currentPage = 1;
            this.getReports();
          }
          this.isLoading = false;
          this.cdr.detectChanges();
        },
        error: () => {
          this.isLoading = false;
          this.cdr.detectChanges();
        }
      });
  }

  getReports(): void {
    this.isLoading = true;
    this.filtermodel.page = this.currentPage;
    this.filtermodel.pagesize = this.paginator.pageSize;

    this.apiService.post(`${this.API_URL}/reports/view/order-transaction/list`, this.filtermodel)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res: any) => {
          if (res?.items) {
            this.reportsList = res.items || [];
            this.totalRecords = res.total || 0;
            this.totalPages = res.total_pages || Math.ceil(this.totalRecords / this.filtermodel.pagesize);
            this.currentPage = res.current_page || this.currentPage;
            this.paginator.total = this.totalRecords;
          } else {
            this.reportsList = [];
            this.totalRecords = 0;
            this.totalPages = 0;
          }
          this.buildTableData();
          this.isLoading = false;
          this.cdr.detectChanges();
        },
        error: () => {
          this.isLoading = false;
          this.cdr.detectChanges();
        }
      });
  }

  onPageChange(event: any): void {
    if (typeof event === 'object' && event !== null) {
      this.currentPage = event.page;
      if (event.pageSize && event.pageSize !== this.paginator.pageSize) {
        this.paginator.pageSize = event.pageSize;
        this.currentPage = 1;
      } else if (event.pageSize) {
        this.paginator.pageSize = event.pageSize;
      }
    } else {
      this.currentPage = event;
    }
    this.getReports();
  }

  onActionClicked(event: { option: ActionOption; row: any }): void {
    const { option, row } = event;
    if (option.label !== 'Download') return;

    if (row.status === 'INITIATED') {
      alert('File is still being processed. Please wait.');
      return;
    }
    if (row.status === 'FAILED') {
      alert('Report generation failed. Please generate a new report.');
      return;
    }
    if (row.status !== 'COMPLETED') {
      alert('File is not ready for download.');
      return;
    }
    if (this.downloadInProgress) {
      alert('Another download is already in progress. Please wait.');
      return;
    }

    this.downloadFile(row);
  }

  downloadFile(report: any): void {
    this.currentlyDownloading = report.fileName;
    this.downloadInProgress = true;
    this.buildTableData(); // statusDisplay reflects the "Downloading" state
    this.cdr.detectChanges();

    const url = `${this.API_URL}/reports/view/order-transaction/download/${report.fileName}`;
    const link = document.createElement('a');
    link.href = url;
    link.target = '_blank';
    link.download = report.fileName;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    setTimeout(() => {
      this.downloadInProgress = false;
      this.currentlyDownloading = null;
      this.buildTableData();
      this.cdr.detectChanges();
    }, 3000);
  }

  // Rebuild the precomputed table rows. Call whenever reportsList or the
  // download state (currentlyDownloading, which feeds statusDisplay) changes.
  private buildTableData(): void {
    this.tableData = this.reportsList.map((report) => ({
      id: report._id,
      ...report,
      statusDisplay: this.getStatusDisplay(report)
    }));
  }

  getStatusDisplay(report: any): string {
    if (report.status === 'INITIATED') return 'Processing';
    if (report.status === 'FAILED') return 'Failed';
    if (report.status === 'COMPLETED') {
      return this.currentlyDownloading === report.fileName ? 'Downloading' : 'Ready';
    }
    return report.status || 'Unknown';
  }
}
