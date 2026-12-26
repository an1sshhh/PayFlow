import { Component, OnInit, OnDestroy, inject, ChangeDetectorRef } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { interval, Subject, Subscription } from 'rxjs';
import { startWith, switchMap, takeUntil } from 'rxjs/operators';

// VMS Components
import { VmsButtonComponent } from '../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsTableComponent, TableColumn, ActionOption } from '../../shared/components/data-components/vms-table/vms-table.component';
import { VmsFiltersComponent, FilterList } from '../../shared/components/navigation-components/vms-filters/vms-filters.component';
import { VmsPaginationComponent } from '../../shared/components/navigation-components/vms-pagination/vms-pagination.component';

// Services
import { ApiService } from '../../shared/services/api.service';
import { environment } from '../../../environments/environment';

@Component({
  selector: 'app-order-transaction-report',
  standalone: true,
  imports: [
    FormsModule,
    VmsButtonComponent,
    VmsTableComponent,
    VmsFiltersComponent,
    VmsPaginationComponent
],
  templateUrl: './order-transaction-report.component.html',
  styleUrl: './order-transaction-report.component.scss',
  providers: [DatePipe]
})
export class OrderTransactionReportComponent implements OnInit, OnDestroy {

  private readonly apiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly datePipe = inject(DatePipe);
  private readonly destroy$ = new Subject<void>();

  API_URL = environment.apiUrl;

  // ── Filter model ──────────────────────────────────────────────────────────
  search_filter = {
    from_date:  null as string | null,
    to_date:    null as string | null,
    status:     '',
    merchant:   '',
    acquirer:   ''
  };

  startDate = '';
  endDate = '';

  // ── Dropdown data ─────────────────────────────────────────────────────────
  statuscodes: any[] = [];
  merchants:   any[] = [];
  acquirers:   any[] = [];

  // ── Table / pagination ────────────────────────────────────────────────────
  reportsList:   any[] = [];
  // Precomputed table rows (reportsList + derived statusDisplay). Rebuilt only
  // when reportsList or currentlyDownloading changes, so the template binds a
  // stable reference instead of calling getTableData() every CD cycle.
  tableData: any[] = [];
  isLoading      = true;
  totalRecords   = 0;
  totalPages     = 0;
  currentPage    = 1;

  paginator = { page: 1, pageSize: 10, total: 0 };

  filtermodel = { id: {}, sortby: '_id', page: 1, pagesize: 10, sortdirection: -1 };

  // ── Download tracking ────────────────────────────────────────────────────
  currentlyDownloading: string | null = null;
  downloadInProgress = false;

  // ── Auto-refresh ──────────────────────────────────────────────────────────
  timeInterval?: Subscription;

  // ── VMS config ────────────────────────────────────────────────────────────
  filterList: FilterList[] = [];
  private loadingCounter = 0;
  private readonly totalApiCalls = 3;

  tableColumns: TableColumn[] = [
    { key: 'createdAt',       label: 'Generated Date', type: 'date', width: '160px' },
    { key: 'filter',          label: 'Applied Filters' },
    { key: 'statusDisplay',   label: 'Status',         type: 'badge', width: '120px' }
  ];

  tableOptions: ActionOption[] = [
    { label: 'Download', icon: 'download' }
  ];

  // ── Constructor: load dropdowns ───────────────────────────────────────────
  constructor() {
    this.apiService.post(`${this.API_URL}/base/list`, {
      model: 'status_codes', fields: ['abbreviation', 'desc']
    }).subscribe({
      next: (data: any) => { this.statuscodes = data.data.items || []; this.checkAllDataLoaded(); },
      error: (err) => console.error('Error loading status codes:', err)
    });

    this.apiService.post(`${this.API_URL}/base/list`, {
      model: 'merchant', fields: ['mid', 'name']
    }).subscribe({
      next: (data: any) => { this.merchants = data.data.items || []; this.checkAllDataLoaded(); },
      error: (err) => console.error('Error loading merchants:', err)
    });

    this.apiService.post(`${this.API_URL}/base/list`, {
      model: 'acquirer', fields: ['code', 'name']
    }).subscribe({
      next: (data: any) => { this.acquirers = data.data.items || []; this.checkAllDataLoaded(); },
      error: (err) => console.error('Error loading acquirers:', err)
    });
  }

  private checkAllDataLoaded(): void {
    this.loadingCounter++;
    if (this.loadingCounter >= this.totalApiCalls) {
      this.initializeFilters();
    }
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────
  ngOnInit(): void {
    this.getReports();
    this.setupAutoRefresh();
  }

  ngOnDestroy(): void {
    this.timeInterval?.unsubscribe();
    this.destroy$.next();
    this.destroy$.complete();
  }

  // ── Auto-refresh every 20 s (mirrors transactions.component) ─────────────
  setupAutoRefresh(): void {
    this.timeInterval = interval(20000).pipe(
      startWith(0),
      switchMap(() =>
        this.apiService.post(`${this.API_URL}/base/order-transaction-report/list`, this.filtermodel)
      )
    ).subscribe({
      next: (res: any) => {
        this.reportsList = res.data?.items || [];
        this.buildTableData();
        this.cdr.detectChanges();
      },
      error: (err) => console.error('Auto-refresh error:', err)
    });
  }

  // ── Generate report ───────────────────────────────────────────────────────
  generateReport(): void {
    const params: string[] = [];

    if (this.search_filter.from_date) params.push(`from_date=${this.search_filter.from_date}`);
    if (this.search_filter.to_date)   params.push(`to_date=${this.search_filter.to_date}`);
    if (this.search_filter.status)    params.push(`status=${this.search_filter.status}`);
    if (this.search_filter.merchant)  params.push(`merchant=${this.search_filter.merchant}`);
    if (this.search_filter.acquirer)  params.push(`acquirer=${this.search_filter.acquirer}`);

    const queryString = params.length ? `?${params.join('&')}` : '';

    this.apiService.get(`${this.API_URL}/base/order-transaction-report/generate${queryString}`)
      .subscribe({
        next: (data: any) => {
          if (data?.data?.data) {
            this.reportsList = [data.data.data, ...this.reportsList];
            this.buildTableData();
          }
          this.currentPage = 1;
          this.getReports();
          this.cdr.detectChanges();
        },
        error: (err) => console.error('Error generating report:', err)
      });
  }

  // ── Fetch reports list ────────────────────────────────────────────────────
  getReports(): void {
    this.isLoading = true;
    this.filtermodel.page     = this.currentPage;
    this.filtermodel.pagesize = this.paginator.pageSize;

    this.apiService.post(`${this.API_URL}/base/order-transaction-report/list`, this.filtermodel)
      .subscribe({
        next: (data: any) => {
          const payload = data?.data;
          if (payload?.items) {
            this.reportsList   = payload.items;
            this.totalRecords  = payload.pagination?.totalItems ?? 0;
            this.totalPages    = payload.pagination?.totalPages ?? 0;
            this.currentPage   = payload.pagination?.currentPage ?? this.currentPage;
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
        error: (err) => {
          console.error('Error fetching reports:', err);
          this.isLoading = false;
          this.cdr.detectChanges();
        }
      });
  }

  // ── Pagination ────────────────────────────────────────────────────────────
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

  // ── Reset ─────────────────────────────────────────────────────────────────
  onReset(): void {
    this.search_filter = { from_date: null, to_date: null, status: '', merchant: '', acquirer: '' };
    this.startDate     = '';
    this.endDate       = '';
    this.currentPage   = 1;
    this.totalRecords  = 0;
    this.totalPages    = 0;
    this.paginator     = { page: 1, pageSize: 10, total: 0 };
    this.filtermodel   = { id: {}, sortby: '_id', page: 1, pagesize: 10, sortdirection: -1 };
    this.initializeFilters();
    this.getReports();
  }

  // ── VMS filter handling ───────────────────────────────────────────────────
  onVmsFilterChange(filterValues: Record<string, unknown>): void {
    const dateFilter = filterValues['date'];
    if (dateFilter && typeof dateFilter === 'object') {
      const d = dateFilter as { start?: string; end?: string };
      if (d.start) {
        this.startDate = d.start;
        const parsed = this.parseDate(d.start);
        this.search_filter.from_date = this.datePipe.transform(parsed, 'yyyy-MM-dd');
      }
      if (d.end) {
        this.endDate = d.end;
        const parsed = this.parseDate(d.end);
        this.search_filter.to_date = this.datePipe.transform(parsed, 'yyyy-MM-dd');
      }
    }

    const statusFilter = filterValues['status'];
    if (statusFilter != null) {
      this.search_filter.status = this.extractFilterValue(statusFilter, this.statuscodes, 'abbreviation');
    }

    const merchantFilter = filterValues['merchant'];
    if (merchantFilter != null) {
      this.search_filter.merchant = this.extractFilterValue(merchantFilter, this.merchants, 'mid');
    }

    const acquirerFilter = filterValues['acquirer'];
    if (acquirerFilter != null) {
      this.search_filter.acquirer = this.extractFilterValue(acquirerFilter, this.acquirers, 'code');
    }

    this.cdr.detectChanges();
  }

  // ── Table actions ─────────────────────────────────────────────────────────
  onActionClicked(event: { option: ActionOption; row: any }): void {
    const { option, row } = event;

    if (option.label === 'Download') {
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
  }

  downloadFile(report: any): void {
    if (this.downloadInProgress) {
      alert('Another download is already in progress. Please wait.');
      return;
    }

    this.currentlyDownloading = report.fileName;
    this.downloadInProgress   = true;
    this.buildTableData(); // statusDisplay reflects the "Downloading" state
    this.cdr.detectChanges();

    const url = `${this.API_URL}/base/order-transaction-report/download/${report.fileName}`;
    const link = document.createElement('a');
    link.href     = url;
    link.target   = '_blank';
    link.download = report.fileName;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    setTimeout(() => {
      this.downloadInProgress   = false;
      this.currentlyDownloading = null;
      this.buildTableData();
      this.cdr.detectChanges();
    }, 3000);
  }

  // ── Table data transform ──────────────────────────────────────────────────
  // Rebuild the precomputed table rows. Call whenever reportsList or the
  // download state (currentlyDownloading, which feeds statusDisplay) changes.
  private buildTableData(): void {
    this.tableData = this.reportsList.map((report) => ({
      ...report,
      statusDisplay: this.getStatusDisplay(report)
    }));
  }

  getStatusDisplay(report: any): string {
    if (report.status === 'INITIATED') return 'Processing';
    if (report.status === 'FAILED')    return 'Failed';
    if (report.status === 'COMPLETED') {
      return this.currentlyDownloading === report.fileName ? 'Downloading' : 'Ready';
    }
    return report.status || 'Unknown';
  }

  // ── VMS filters init ──────────────────────────────────────────────────────
  initializeFilters(): void {
    this.filterList = [
      {
        label: 'Status',
        key: 'status',
        config: { type: 'select', get: 'itemName', enableSearch: true, isMulti: false },
        data: [
          { id: 0, itemName: 'All Statuses' },
          ...this.statuscodes.map((sts, i) => ({ id: i + 1, itemName: sts.desc }))
        ]
      },
      {
        label: 'Merchant',
        key: 'merchant',
        config: { type: 'select', get: 'itemName', enableSearch: true, isMulti: false },
        data: [
          { id: 0, itemName: 'All Merchants' },
          ...this.merchants.map((mrt, i) => ({ id: i + 1, itemName: mrt.name }))
        ]
      },
      {
        label: 'Acquirer',
        key: 'acquirer',
        config: { type: 'select', get: 'itemName', enableSearch: true, isMulti: false },
        data: [
          { id: 0, itemName: 'All Acquirers' },
          ...this.acquirers.map((acq, i) => ({ id: i + 1, itemName: acq.name }))
        ]
      },
      {
        label: 'Date Range',
        key: 'date',
        config: { type: 'date' },
        data: []
      }
    ];
    this.cdr.detectChanges();
  }

  // ── Helpers ───────────────────────────────────────────────────────────────
  parseDate(dateString: any): Date {
    if (!dateString) return new Date();
    if (dateString instanceof Date) return dateString;
    const s = String(dateString);
    if (s.match(/^\d{4}-\d{2}-\d{2}/)) return new Date(s);
    if (s.includes('/')) {
      const [day, month, year] = s.split('/');
      return new Date(parseInt(year, 10), parseInt(month, 10) - 1, parseInt(day, 10));
    }
    const d = new Date(s);
    return isNaN(d.getTime()) ? new Date() : d;
  }

  private extractFilterValue(filterValue: unknown, dataArray: Record<string, any>[], key: string): string {
    if (typeof filterValue === 'object' && filterValue !== null && 'id' in filterValue) {
      const obj = filterValue as { id: number };
      if (obj.id === 0) return '';
      return dataArray[obj.id - 1]?.[key] ?? '';
    }
    if (Array.isArray(filterValue) && filterValue.length > 0) {
      return dataArray.find((_, i) => i + 1 === filterValue[0])?.[key] ?? '';
    }
    return '';
  }

  trackByReportId(_: number, report: any): any {
    return report._id || report.id || _;
  }
}
