import {
  Component,
  OnInit,
  OnDestroy,
  ChangeDetectorRef,
  inject,
  viewChild
} from '@angular/core';
import { DatePipe } from '@angular/common';
import { Subject, takeUntil } from 'rxjs';

import { FilterList, PfFiltersComponent, PfPaginationComponent, PfTableComponent, TableColumn, TableRow } from '../../ui/data';
import { PfButtonComponent, PfSectionComponent } from '../../ui/layout';

// Custom Components
import { ProfitAndLossSummaryComponent } from './components/profit-and-loss-summary/profit-and-loss-summary.component';

// Services
import { ApiService } from '../../shared/services/api.service';
import { environment } from '../../../environments/environment';
import { SimpleAccessService } from '../../shared/services/simpleaccess.service';

// Interfaces
interface ProfitLossData {
  trans_id: string;
  merchant_order_token: string;
  acquirer_id: string;
  merchant: {
    name: string;
  };
  acquirer_name: string;
  curr_code: string;
  amount: number;
  fees_details?: {
    total_tdr: number;
  };
  acq_fees_details?: {
    total_tdr: number;
  };
}

interface Merchant {
  _id: string;
  name: string;
  mid: string;
}

interface MerchantSummary {
  merchant_name: string;
  total_amount: number;
  total_tdr: number;
}

interface AcquirerSummary {
  acq_name: string;
  total_amount: number;
  total_tdr: number;
}

interface ChartOptions {
  series: number[];
  chart: {
    width: number;
    type: string;
  };
  labels: string[];
  responsive: any[];
}

/** 482,500.00 */
const money = (value: number): string => value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

@Component({
  selector: 'app-profit-and-loss',
  standalone: true,
  imports: [
    PfButtonComponent,
    PfFiltersComponent,
    PfPaginationComponent,
    PfSectionComponent,
    PfTableComponent,
    ProfitAndLossSummaryComponent,
  ],
  templateUrl: './profit-and-loss.component.html',
  styleUrl: './profit-and-loss.component.scss',
  providers: [DatePipe]
})
export class ProfitAndLossComponent implements OnInit, OnDestroy {
  protected readonly money = money;
  readonly prorationModal = viewChild.required(ProfitAndLossSummaryComponent);

  private readonly destroy$ = new Subject<void>();
  private readonly apiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly datePipe = inject(DatePipe);

  // Search filters
  search_filter = {
    from_date: this.datePipe.transform(new Date(), 'yyyy-MM-dd') || '', // NOSONAR - OR operator needed for fallback empty string
    to_date: this.datePipe.transform(new Date(), 'yyyy-MM-dd') || '', // NOSONAR - OR operator needed for fallback empty string
    mrt_id: ''
  };

  // Loading states
  isLoading = false;
  isExport = false;

  // Data arrays
  merchants: Merchant[] = [];
  pandllist: ProfitLossData[] = [];
  merchant_data: MerchantSummary[] = [];
  acq_data: AcquirerSummary[] = [];

  // Totals
  mer_total_tdr = 0;
  acq_total_tdr = 0;
  profit = 0;
  loss = 0;

  // Pagination (0-based for backend, 1-based for display)
  paginator = {
    page: 1, // Display page (1-based)
    pageSize: 10,
    total: 0
  };

  merchantPaginator = {
    page: 1, // Display page (1-based)
    pageSize: 10,
    total: 0
  };

  // Alias for backward compatibility
  mer_paginator = this.merchantPaginator;

  acquirerPaginator = {
    page: 1, // Display page (1-based)
    pageSize: 10,
    total: 0
  };

  // Alias for backward compatibility
  acq_paginator = this.acquirerPaginator;

  // Chart options
  chartOptions: ChartOptions | null = null;
  proChartOptions: ChartOptions | null = null;

  // API URL
  API_URL = environment.apiUrl;

  // Filter model for export URL
  filtermodel = '';

  // Reference to the filters for programmatic reset
  readonly filtersComponent = viewChild(PfFiltersComponent);

  // Filter list
  filterList: FilterList[] = [];

  // Table columns for main data
  readonly tableColumns: TableColumn[] = [
    { key: 'trans_id', label: 'Transaction', descp_key: 'order_line', width: '200px', card: 'detail' },
    { key: 'acquirer_id', label: 'Payment ID', width: '160px', card: 'detail' },
    { key: 'merchant_name', label: 'Merchant', width: '180px', card: 'summary' },
    { key: 'acquirer_name', label: 'Acquirer', width: '180px', card: 'detail' },
    { key: 'amount_display', label: 'Amount', type: 'number', width: '150px', card: 'title' },
    { key: 'merchant_fee', label: 'Merchant fee', type: 'number', width: '120px', card: 'detail' },
    { key: 'acquirer_fee', label: 'Acquirer fee', type: 'number', width: '120px', card: 'detail' },
    { key: 'outcome', label: 'Result', type: 'badge', width: '110px', badgeMapping: { colors: { Profit: 'green', Loss: 'orange', 'Break-even': 'grey' } } },
    { key: 'difference', label: 'Difference', type: 'number', width: '120px', card: 'summary' },
  ];

  // Merchant summary table columns
  readonly merchantTableColumns: TableColumn[] = [
    { key: 'merchant_name', label: 'Name', card: 'title' },
    { key: 'total_amount_display', label: 'Transactions', type: 'number', card: 'summary' },
    { key: 'total_tdr_display', label: 'Charges', type: 'number', card: 'summary' },
  ];

  // Acquirer summary table columns
  readonly acquirerTableColumns: TableColumn[] = [
    { key: 'acq_name', label: 'Name', card: 'title' },
    { key: 'total_amount_display', label: 'Transactions', type: 'number', card: 'summary' },
    { key: 'total_tdr_display', label: 'To be paid', type: 'number', card: 'summary' },
  ];

  // Table rows, rebuilt when their data arrives
  rows: TableRow[] = [];
  merchantRows: TableRow[] = [];
  acquirerRows: TableRow[] = [];

  private readonly simpleAccessService = inject(SimpleAccessService);
  editAccess: boolean = false;
  exportAccess: boolean = false;
  constructor() { }

  ngOnInit(): void {
    this.initializeFilterList();
    this.loadMerchants();
    this.roleAccess();
    this.newpandlReport();
    this.simpleAccessService.getData("Reports", "Profit and Loss").pipe(takeUntil(this.destroy$)).subscribe(data => {

      if (data?.access?.includes("Export")) {
        this.exportAccess = true;
        this.cdr.detectChanges();
      }
      if (data?.access?.includes("Export")) {
        this.editAccess = true;
        this.cdr.detectChanges();
      }
    });
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  // Check role access for export functionality
  private roleAccess(): void {
    // For now, set isExport to true. You can implement proper role checking later
    this.isExport = true;
  }

  // Select options
  get merchantOptions() {
    return [
      { id: '', itemName: 'All Merchants' },
      ...this.merchants.map(merchant => ({
        id: merchant._id,
        itemName: merchant.name
      }))
    ];
  }

  // Load merchants for dropdown
  private loadMerchants(): void {
    const merchantFilter = {
      model: 'merchant',
      fields: ['mid', 'name']
    };

    this.apiService.post(`${this.API_URL}/base/list`, merchantFilter)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (response: any) => {
          this.merchants = response.data?.items || response.items || []; // NOSONAR - OR operator needed for multiple fallback checks
          this.updateMerchantFilterData();
          this.cdr.detectChanges();
        },
        error: (error: any) => {
          console.error('Error loading merchants:', error);
        }
      });
  }

  // Initialize filter list
  private initializeFilterList(): void {
    this.filterList = [
      {
        label: 'Date',
        key: 'dateRange',
        config: {
          type: 'date',
          get: 'itemName'
        },
        data: []
      },
      {
        label: 'Merchant',
        key: 'mrt_id',
        config: {
          type: 'select',
          get: 'itemName',
          enableSearch: true,
          isMulti: false
        },
        data: []
      }
    ];
  }

  // Update filter list with merchant data
  private updateMerchantFilterData(): void {
    const merchantFilter = this.filterList.find(f => f.key === 'mrt_id');
    if (merchantFilter) {
      merchantFilter.data = [
        { id: 0, itemName: 'All Merchants' },
        ...this.merchants.map((merchant, index) => ({
          id: index + 1,
          itemName: merchant.name,
          merchant_id: merchant._id // Store the actual merchant ID
        } as any))
      ];
    }
  }

  /** The dates in use, which stay on today until others are chosen. */
  get periodText(): string {
    const { from_date, to_date } = this.search_filter;
    const day = (value: string): string => this.datePipe.transform(value, 'd MMM yyyy') || '';
    return from_date === to_date ? day(from_date) : `${day(from_date)} to ${day(to_date)}`;
  }

  /** Clearing one filter on its own means what Reset means for it: today, or every merchant. */
  onFiltersChange(values: any): void {
    if (!values?.dateRange) {
      const today = this.datePipe.transform(new Date(), 'yyyy-MM-dd') || '';
      this.search_filter.from_date = today;
      this.search_filter.to_date = today;
    }
    this.onFilterApply({ ...values, mrt_id: values?.mrt_id ?? { id: 0, itemName: 'All Merchants' } });
  }

  // Handle filter apply from the filters
  onFilterApply(filterValues: any): void {
    if (!filterValues) {
      this.generateReport();
      return;
    }
    this.applyDateRange(filterValues.dateRange);
    this.search_filter.mrt_id = this.resolveMerchantId(filterValues.mrt_id);
    this.generateReport();
  }

  private applyDateRange(range: { start?: string; end?: string } | undefined): void {
    if (!range) return;
    const from = this.parseDate(range.start);
    const to = this.parseDate(range.end);
    if (from) this.search_filter.from_date = from;
    if (to) this.search_filter.to_date = to;
  }

  private parseDate(value?: string): string {
    if (!value) return '';
    const parts = value.split('/');
    if (parts.length !== 3) return '';
    const [dd, mm, yyyy] = parts;
    if (!dd || !mm || !yyyy) return ''; // NOSONAR - OR operator needed to check multiple conditions
    return `${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}`;
  }

  private resolveMerchantId(raw: any): string {
    if (raw === undefined || raw === null) return this.search_filter.mrt_id; // NOSONAR - OR operator needed to check multiple conditions
    const id = typeof raw === 'object' ? raw.id : raw;
    if (id === 0 || id === null) return ''; // NOSONAR - OR operator needed to check multiple conditions
    const merchantFilter = this.filterList.find(f => f.key === 'mrt_id');
    const selected = merchantFilter?.data.find(d => d.id === id) as any;
    return selected?.merchant_id || this.search_filter.mrt_id; // NOSONAR - OR operator needed for fallback value
  }

  // Date change handler
  onDateChange(value: string, type: 'from_date' | 'to_date'): void {
    this.search_filter[type] = this.datePipe.transform(value, 'yyyy-MM-dd') || ''; // NOSONAR - OR operator needed for fallback empty string
  }

  // Generic change handler for backward compatibility
  onChange(value: any, type: string): void {
    if (type === 'from_date' || type === 'to_date') { // NOSONAR - OR operator needed to check multiple conditions
      this.search_filter[type] = this.datePipe.transform(value, 'yyyy-MM-dd') || ''; // NOSONAR - OR operator needed for fallback empty string
    } else if (type === 'mrt_id') {
      this.search_filter.mrt_id = value;
    }
  }

  // Merchant change handler
  onMerchantChange(value: string): void {
    this.search_filter.mrt_id = value;
  }

  // Generate report (alias for backward compatibility)
  newpandlReport(): void {
    this.generateReport();
  }

  // Generate report
  generateReport(): void {
    this.isLoading = true;
    this.cdr.detectChanges(); // Trigger change detection to show spinner

    // Build filter string
    let filter = '';
    Object.keys(this.search_filter).forEach((key, index) => {
      const value = this.search_filter[key as keyof typeof this.search_filter];
      if (value) {
        if (index === 0) {
          filter += `${key}=${value}`;
        } else {
          filter += `&${key}=${value}`;
        }
      }
    });

    // Store filter for export URL
    this.filtermodel = filter;

    // Filter object for pagination (convert to 0-based for backend)
    const filterObj = {
      page: this.paginator.page,
      pagesize: this.paginator.pageSize,
      sortby: "_id",
      sortdirection: -1
    };

    // Use POST method to match the old working implementation
    const requestData = {
      ...this.search_filter,
      ...filterObj
    };

    // API call for main P&L report using POST method like the old version
    this.apiService.post(`${this.API_URL}/base/profitandloss`, requestData)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (response: any) => {

          this.pandllist = response.items || []; // NOSONAR - OR operator needed for fallback empty array
          this.rows = this.getTableData();
          this.paginator.total = response.total?.length ? response.total[0].count : 0;

          // Load summary data
          this.loadMerchantSummary();
          this.loadAcquirerSummary();

          this.isLoading = false;
          this.cdr.detectChanges();
        },
        error: (error: any) => {
          console.error('Error generating report:', error);
          this.isLoading = false;
          this.cdr.detectChanges(); // Trigger change detection on error
        }
      });
  }

  // Load merchant summary
  private loadMerchantSummary(): void {
    const summaryfilter = {
      ...this.search_filter,
      page: this.merchantPaginator.page,
      pagesize: this.merchantPaginator.pageSize,
      sortby: "_id",
      sortdirection: -1
    };

    this.apiService.post(`${this.API_URL}/base/getMerchantSummary`, summaryfilter)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (response: any) => {

          this.merchant_data = response.final_obj?.data || []; // NOSONAR - OR operator needed for fallback empty array
          this.merchantRows = this.getMerchantTableData();
          this.mer_total_tdr = response.final_obj?.tdr_total_mer || 0; // NOSONAR - OR operator needed for fallback zero
          this.merchantPaginator.total = response.final_obj?.total_mer || 0; // NOSONAR - OR operator needed for fallback zero
          this.cdr.detectChanges();
        },
        error: (error: any) => {
          console.error('Error loading merchant summary:', error);
          this.cdr.detectChanges();
        }
      });
  }

  // Load acquirer summary
  private loadAcquirerSummary(): void {
    const summaryfilter = {
      ...this.search_filter,
      page: this.acquirerPaginator.page,
      pagesize: this.acquirerPaginator.pageSize,
      sortby: "_id",
      sortdirection: -1
    };

    this.apiService.post(`${this.API_URL}/base/getAcquirerSummary`, summaryfilter)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (response: any) => {
          this.acq_data = response.final_obj?.acq_data || []; // NOSONAR - OR operator needed for fallback empty array
          this.acquirerRows = this.getAcquirerTableData();
          this.acq_total_tdr = response.final_obj?.tdr_total_acq || 0; // NOSONAR - OR operator needed for fallback zero
          this.acquirerPaginator.total = response.final_obj?.total_acq || 0; // NOSONAR - OR operator needed for fallback zero

          this.calculateChart();
          this.cdr.detectChanges();
        },
        error: (error: any) => {
          console.error('Error loading acquirer summary:', error);
          this.cdr.detectChanges();
        }
      });
  }

  // Calculate chart data
  private calculateChart(): void {
    this.chartOptions = {
      series: [],
      chart: {
        width: 320,
        type: 'pie'
      },
      labels: ['Acquirer', 'Merchant'],
      responsive: [
        {
          breakpoint: 480,
          options: {
            chart: {
              width: 200
            },
            legend: {
              position: 'bottom'
            }
          }
        }
      ]
    };

    if ((this.mer_total_tdr - this.acq_total_tdr) > 0) {
      this.chartOptions.series.push(this.acq_total_tdr);
      this.chartOptions.series.push(this.mer_total_tdr);
      this.chartOptions.labels.push('Profit');
      this.profit = this.mer_total_tdr - this.acq_total_tdr;
      this.chartOptions.series.push(this.profit);
    } else {
      this.chartOptions.series.push(this.acq_total_tdr);
      this.chartOptions.series.push(this.mer_total_tdr);
      this.chartOptions.labels.push('Loss');
      this.loss = this.acq_total_tdr - this.mer_total_tdr;
      this.chartOptions.series.push(this.loss);
    }
  }

  // Get table data with formatted values
  getTableData() {
    return this.pandllist.map((item: any) => ({
      id: item.trans_id, // Add required id property
      ...item,
      merchant_name: item.merchant?.name || '', // NOSONAR - OR operator needed for fallback empty string
      amount_display: `${item.curr_code}\u00a0${money(item.amount / 100)}`,
      merchant_fee: `${item.curr_code}\u00a0${money(item.fees_details?.total_tdr || 0)}`, // NOSONAR - OR operator needed for fallback zero
      acquirer_fee: `${item.curr_code}\u00a0${money(item.acq_fees_details?.total_tdr || 0)}`, // NOSONAR - OR operator needed for fallback zero
      order_line: item.merchant_order_token ? `Order ${item.merchant_order_token}` : '',
      ...this.getOutcome(item)
    }));
  }

  // Get merchant summary table data
  getMerchantTableData() {
    return this.merchant_data.map((item: any) => ({
      id: item.merchant_name, // Add required id property
      ...item,
      total_amount_display: money(item.total_amount / 100),
      total_tdr_display: money(item.total_tdr)
    }));
  }

  // Get acquirer summary table data
  getAcquirerTableData() {
    return this.acq_data.map((item: any) => ({
      id: item.acq_name, // Add required id property
      ...item,
      total_amount_display: money(item.total_amount / 100),
      total_tdr_display: money(item.total_tdr)
    }));
  }

  // Whether the merchant fee covers the acquirer fee, and by how much
  private getOutcome(item: ProfitLossData): { outcome: string; difference: string } {
    const merchantFee = item.fees_details?.total_tdr || 0; // NOSONAR - OR operator needed for fallback zero
    const acquirerFee = item.acq_fees_details?.total_tdr || 0; // NOSONAR - OR operator needed for fallback zero
    const difference = merchantFee - acquirerFee;
    return {
      outcome: difference > 0 ? 'Profit' : difference < 0 ? 'Loss' : 'Break-even',
      difference: `${item.curr_code}\u00a0${money(Math.abs(difference))}`,
    };
  }

  // Reset filters
  onReset(): void {
    this.search_filter = {
      from_date: this.datePipe.transform(new Date(), 'yyyy-MM-dd') || '', // NOSONAR - OR operator needed for fallback empty string
      to_date: this.datePipe.transform(new Date(), 'yyyy-MM-dd') || '', // NOSONAR - OR operator needed for fallback empty string
      mrt_id: ''
    };
    // Reset pagination to page 1 (1-based)
    this.paginator.page = 1;
    this.merchantPaginator.page = 1;
    this.acquirerPaginator.page = 1;

    // Clear the filters so the UI resets visually
    this.filtersComponent()?.resetFilters();

    this.cdr.detectChanges();
    this.generateReport();
  }

  // Pagination handlers
  onPaginate(event: { page: number; pageSize: number }): void {
    // The pagination sends 1-based page number
    this.paginator.page = event.page;
    this.paginator.pageSize = event.pageSize;
    this.isLoading = true; // Show spinner on pagination
    this.cdr.detectChanges();
    this.generateReport();
  }

  // Alias for backward compatibility
  paginate(event: { page: number; pageSize: number }): void {
    this.onPaginate(event);
  }

  onMerchantPaginate(event: { page: number; pageSize: number }): void {
    // The pagination sends 1-based page number
    this.merchantPaginator.page = event.page;
    this.merchantPaginator.pageSize = event.pageSize;
    this.cdr.detectChanges();
    this.loadMerchantSummary();
  }

  // Alias for backward compatibility
  mer_paginate(event: { page: number; pageSize: number }): void {
    this.onMerchantPaginate(event);
  }

  onAcquirerPaginate(event: { page: number; pageSize: number }): void {
    // The pagination sends 1-based page number
    this.acquirerPaginator.page = event.page;
    this.acquirerPaginator.pageSize = event.pageSize;
    this.cdr.detectChanges();
    this.loadAcquirerSummary();
  }

  // Alias for backward compatibility
  acq_paginate(event: { page: number; pageSize: number }): void {
    this.onAcquirerPaginate(event);
  }

  // Export handler
  onExport(): void {
    let filter = '';
    Object.keys(this.search_filter).forEach((key, index) => {
      const value = this.search_filter[key as keyof typeof this.search_filter];
      if (value) {
        if (index === 0) {
          filter += `${key}=${value}`;
        } else {
          filter += `&${key}=${value}`;
        }
      }
    });

    const exportUrl = `${this.API_URL}/base/pandlreports?${filter}`;
    window.open(exportUrl, '_blank');
  }

  // Modal handlers
  openProrationModal(): void {

    const prorationModal = this.prorationModal();
    if (prorationModal) {
      prorationModal.show();
    }
  }
}
