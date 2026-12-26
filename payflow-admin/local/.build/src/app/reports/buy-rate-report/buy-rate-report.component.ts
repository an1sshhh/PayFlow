import {
  Component,
  OnInit,
  OnDestroy,
  ChangeDetectorRef,
  inject,
  viewChild
} from '@angular/core';
import { CommonModule, DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterModule } from '@angular/router';
import { Subject, takeUntil } from 'rxjs';

// VMS Components
import { VmsCardComponent } from '../../shared/components/layout-components/vms-card/vms-card.component';

import { VmsSelectOption } from '../../shared/components/forms-components/vms-select/vms-select.component';
import { TableColumn } from '../../shared/components/data-components/vms-table/vms-table.component';
import { VmsPaginationComponent } from '../../shared/components/navigation-components/vms-pagination/vms-pagination.component';
import { VmsFiltersComponent, FilterList } from '../../shared/components/navigation-components/vms-filters/vms-filters.component';

// Services
import { ApiService } from '../../shared/services/api.service';
import { environment } from '../../../environments/environment';
import { SimpleAccessService } from '../../shared/services/simpleaccess.service';
import { VmsSpinnerComponent } from '../../shared/components/ui-components/vms-spinner/vms-spinner.component';
import { VmsButtonComponent } from '../../shared/components/forms-components/vms-button/vms-button.component';

// Interfaces
interface BuyRateData {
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
}

interface Merchant {
  _id: string;
  name: string;
  mid: string;
}

interface AcquirerSummary {
  acq_name: string;
  total_amount: number;
  total_tdr: number;
}

interface StaticSummaryItem {
  name: string;
  transaction: string | number;
  toBePaid: string | number;
}

@Component({
  selector: 'app-buy-rate-report',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    RouterModule,
    VmsCardComponent,
    VmsPaginationComponent,
    VmsFiltersComponent,
    VmsSpinnerComponent,
    VmsButtonComponent
  ],
  templateUrl: './buy-rate-report.component.html',
  styleUrls: ['./buy-rate-report.component.scss'],
  providers: [DatePipe]
})
export class BuyRateReportComponent implements OnInit, OnDestroy {
  private readonly destroy$ = new Subject<void>();
  private readonly apiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly datePipe = inject(DatePipe);
  private readonly simpleAccessService = inject(SimpleAccessService);
  readonly vmsFilters = viewChild(VmsFiltersComponent);

  // Search filters
  search_filter = {
    from_date: this.datePipe.transform(new Date(), 'yyyy-MM-dd') || '', // NOSONAR - Fallback to empty string if transformation fails
    to_date: this.datePipe.transform(new Date(), 'yyyy-MM-dd') || '', // NOSONAR - Fallback to empty string if transformation fails
    merchant: '',
    merchant_ids: [] as string[], // For multi-merchant selection
    status: '',
    fileName: 'csv'
  };

  // Multi-merchant functionality
  multiMerchant = false;
  showMerchantDropdownMulti = false;
  merchantFilter = '';
  allMerchants: Merchant[] = [];
  selectedMerchants: Merchant[] = [];

  // Loading states
  isLoading = false;
  isExport = false;

  // Data arrays
  merchants: Merchant[] = [];
  buyRateList: BuyRateData[] = [];
  acq_data: AcquirerSummary[] = [];

  // Totals
  acq_total_tdr = 0;

  // Pagination
  paginator = {
    page: 0,
    pageSize: 10,
    total: 0
  };

  acquirerPaginator = {
    page: 0,
    pageSize: 10,
    total: 0
  };

  // API URL
  API_URL = environment.apiUrl;

  // Filter model for export URL
  filtermodel = '';

  // Expose Math to template
  Math = Math;

  // Format type
  formatType = 'csv';

  // Filter list for VMS Filters
  filterList: FilterList[] = [];

  // Static data for fallback display when no API data is available
  staticTransactionList: any[] = [];

  staticSummaryList: StaticSummaryItem[] = [];

  staticTotalTDR = '5387.868';

  // Table columns for main data
  tableColumns: TableColumn[] = [
    { key: 'trans_id', label: 'Transaction ID', type: 'text' },
    { key: 'merchant_order_token', label: 'Order ID', type: 'text' },
    { key: 'acquirer_id', label: 'Payment ID', type: 'text' },
    { key: 'acquirer_name', label: 'Acquirer', type: 'text' },
    { key: 'amount_display', label: 'Amount', type: 'text' },
    { key: 'merchant_fee', label: 'Merchant Fee', type: 'text' }
  ];

  // Acquirer summary table columns
  acquirerTableColumns: TableColumn[] = [
    { key: 'acq_name', label: 'Name', type: 'text' },
    { key: 'total_amount_display', label: 'Transaction', type: 'text' },
    { key: 'total_tdr_display', label: 'To be paid', type: 'text' }
  ];

  constructor() { }

  ngOnInit(): void {
    this.loadMerchants();
    this.roleAccess();
    this.initializeFilterList();
    this.generateReport();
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

  // VMS Select Options
  get merchantOptions(): VmsSelectOption[] {
    return [
      { id: '', itemName: 'All Merchants' },
      ...this.merchants.map(merchant => ({
        id: merchant._id,
        itemName: merchant.name
      }))
    ];
  }

  get statusOptions(): VmsSelectOption[] {
    return [
      { id: '', itemName: 'All Status' },
      { id: 'success', itemName: 'Success' },
      { id: 'failed', itemName: 'Failed' },
      { id: 'pending', itemName: 'Pending' }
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
        next: (response: unknown) => {
          const res = response as { data?: { items?: Merchant[] }; items?: Merchant[] };
          this.allMerchants = res.data?.items || res.items || []; // NOSONAR - OR operator needed for multiple fallback checks
          this.merchants = [...this.allMerchants]; // Initialize with all merchants
          this.updateMerchantFilterData(); // Update filter data
          this.cdr.detectChanges();
        },
        error: (error: unknown) => {
          console.error('Error loading merchants:', error);
        }
      });
  }

  // Multi-merchant functionality
  toggleMultiMerchant(enabled: boolean): void {
    this.multiMerchant = enabled;

    // Reset merchant selections when toggling
    this.search_filter.merchant = '';
    this.search_filter.merchant_ids = [];
    this.selectedMerchants = [];
    this.showMerchantDropdownMulti = false;

    this.cdr.detectChanges();
  }

  toggleMultiMerchantDropdown(): void {
    this.showMerchantDropdownMulti = !this.showMerchantDropdownMulti;
    this.cdr.detectChanges();
  }

  get filteredMerchants(): Merchant[] {
    if (!this.allMerchants || this.allMerchants.length === 0) { // NOSONAR - OR operator needed to check multiple conditions
      return [];
    }

    const term = this.merchantFilter.toLowerCase();
    return this.allMerchants.filter(m => m.name.toLowerCase().includes(term));
  }

  isMerchantSelected(merchantId: string): boolean {
    return this.search_filter.merchant_ids.includes(merchantId);
  }

  toggleMerchantSelection(merchantId: string, isSelected: boolean): void {
    if (isSelected) {
      // Add merchant if not already selected
      if (!this.search_filter.merchant_ids.includes(merchantId)) {
        this.search_filter.merchant_ids.push(merchantId);
      }
    } else {
      // Remove merchant from selection
      const index = this.search_filter.merchant_ids.indexOf(merchantId);
      if (index > -1) {
        this.search_filter.merchant_ids.splice(index, 1);
      }
    }

    // Update selected merchants for display
    this.updateSelectedMerchants();
    this.cdr.detectChanges();
  }

  areAllMerchantsSelected(): boolean {
    return this.filteredMerchants.length > 0 &&
      this.filteredMerchants.every(merchant => this.isMerchantSelected(merchant._id));
  }

  toggleAllMerchants(selectAll: boolean): void {
    if (selectAll) {
      // Add all filtered merchants that aren't already selected
      this.filteredMerchants.forEach(merchant => {
        if (!this.search_filter.merchant_ids.includes(merchant._id)) {
          this.search_filter.merchant_ids.push(merchant._id);
        }
      });
    } else {
      // Remove all filtered merchants from selection
      this.filteredMerchants.forEach(merchant => {
        const index = this.search_filter.merchant_ids.indexOf(merchant._id);
        if (index > -1) {
          this.search_filter.merchant_ids.splice(index, 1);
        }
      });
    }

    this.updateSelectedMerchants();
    this.cdr.detectChanges();
  }

  private updateSelectedMerchants(): void {
    this.selectedMerchants = this.allMerchants.filter(m =>
      this.search_filter.merchant_ids.includes(m._id)
    );
  }

  getSelectedMerchantsDisplay(): string {
    if (this.search_filter.merchant_ids.length === 0) {
      return 'Select merchants';
    } else if (this.search_filter.merchant_ids.length === 1) {
      const merchant = this.allMerchants.find(m => m._id === this.search_filter.merchant_ids[0]);
      return merchant ? merchant.name : '1 selected';
    } else {
      return `${this.search_filter.merchant_ids.length} selected`;
    }
  }

  // Date change handler
  onDateChange(value: string, type: 'from_date' | 'to_date'): void {
    this.search_filter[type] = this.datePipe.transform(value, 'yyyy-MM-dd') || ''; // NOSONAR - OR operator needed for fallback empty string
    this.validateDateRange();
    this.cdr.detectChanges();
  }

  // Generic change handler for backward compatibility
  onChange(value: any, type: string): void {
    if (type === 'from_date' || type === 'to_date') { // NOSONAR - OR operator needed to check multiple conditions
      this.search_filter[type] = this.datePipe.transform(value, 'yyyy-MM-dd') || ''; // NOSONAR - OR operator needed for fallback empty string
      this.validateDateRange();
    } else if (type === 'merchant') {
      this.search_filter.merchant = value;
    } else if (type === 'status') {
      this.search_filter.status = value;
    }
    this.cdr.detectChanges();
  }

  // Merchant change handler
  onMerchantChange(value: string): void {
    this.search_filter.merchant = value;
    this.cdr.detectChanges();
  }

  // Status change handler
  onStatusChange(value: string): void {
    this.search_filter.status = value;
    this.cdr.detectChanges();
  }

  // Validate date range
  private validateDateRange(): void {
    // Date range validation removed - allow any date range
  }

  // Generate report
  generateReport(): void {
    this.isLoading = true;

    // Prepare search filter with appropriate merchant field
    const searchParams = { ...this.search_filter };

    // Use merchant_ids for multi-merchant, merchant for single merchant
    if (this.multiMerchant) {
      // For multi-merchant, remove single merchant field and use merchant_ids
      delete (searchParams as any).merchant;
      if (searchParams.merchant_ids.length === 0) {
        // If no merchants selected in multi mode, don't filter by merchant
        delete (searchParams as any).merchant_ids;
      }
    } else {
      // For single merchant, remove merchant_ids field
      delete (searchParams as any).merchant_ids;
      if (!searchParams.merchant) {
        // If no merchant selected in single mode, don't filter by merchant
        delete (searchParams as any).merchant;
      }
    }

    // Build filter string for export
    let filter = '';
    Object.keys(searchParams).forEach((key, index) => {
      const value = (searchParams as any)[key];
      if (value && (typeof value !== 'object' || (Array.isArray(value) && value.length > 0))) { // NOSONAR - OR operator needed to check multiple conditions
        const valueStr = Array.isArray(value) ? value.join(',') : value;
        if (index === 0) {
          filter += `${key}=${valueStr}`;
        } else {
          filter += `&${key}=${valueStr}`;
        }
      }
    });

    // Store filter for export URL
    this.filtermodel = filter;

    // Filter object for pagination
    const filterObj = {
      page: this.paginator.page,
      pagesize: this.paginator.pageSize,
      sortby: "_id",
      sortdirection: -1
    };

    // Use POST method to match the old working implementation
    const requestData = {
      ...searchParams,
      ...filterObj
    };

    // API call for buy rate report
    this.apiService.post(`${this.API_URL}/base/buyratereport`, requestData)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (response: any) => {
          this.buyRateList = response.items || []; // NOSONAR - OR operator needed for fallback empty array
          this.paginator.total = response.total?.length ? response.total[0].count : 0;

          // Load acquirer summary
          this.loadAcquirerSummary();

          this.isLoading = false;
          this.cdr.detectChanges();
        },
        error: (error: any) => {
          console.error('Error generating report:', error);
          this.isLoading = false;
          this.cdr.detectChanges();
        }
      });
  }

  // Load acquirer summary
  private loadAcquirerSummary(): void {
    // Prepare search filter with appropriate merchant field
    const searchParams = { ...this.search_filter };

    // Use merchant_ids for multi-merchant, merchant for single merchant
    if (this.multiMerchant) {
      delete (searchParams as any).merchant;
      if (searchParams.merchant_ids.length === 0) {
        delete (searchParams as any).merchant_ids;
      }
    } else {
      delete (searchParams as any).merchant_ids;
      if (!searchParams.merchant) {
        delete (searchParams as any).merchant;
      }
    }

    const summaryfilter = {
      ...searchParams,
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
          this.acq_total_tdr = response.final_obj?.tdr_total_acq || 0; // NOSONAR - OR operator needed for fallback zero
          this.acquirerPaginator.total = response.final_obj?.total_acq || 0; // NOSONAR - OR operator needed for fallback zero
          this.cdr.detectChanges();
        },
        error: (error: any) => {
          console.error('Error loading acquirer summary:', error);
          this.cdr.detectChanges();
        }
      });
  }

  // Get table data with formatted values
  getTableData() {
    return this.buyRateList.map((item: any) => ({
      id: item.trans_id, // Add required id property
      ...item,
      amount_display: `${item.curr_code} ${(item.amount / 100).toFixed(2)}`,
      merchant_fee: `${item.curr_code} ${(item.fees_details?.total_tdr || 0).toFixed(2)}` // NOSONAR - OR operator needed for fallback zero
    }));
  }

  // Get acquirer summary table data
  getAcquirerTableData() {
    return this.acq_data.map((item: any) => ({
      id: item.acq_name, // Add required id property
      ...item,
      total_amount_display: (item.total_amount / 100).toFixed(2),
      total_tdr_display: item.total_tdr.toFixed(2)
    }));
  }

  // Reset filters
  reset_filters(): void {
    this.search_filter = {
      from_date: this.datePipe.transform(new Date(), 'yyyy-MM-dd') || '', // NOSONAR - OR operator needed for fallback empty string
      to_date: this.datePipe.transform(new Date(), 'yyyy-MM-dd') || '', // NOSONAR - OR operator needed for fallback empty string
      merchant: '',
      merchant_ids: [],
      status: '',
      fileName: 'csv'
    };
    this.multiMerchant = false;
    this.selectedMerchants = [];
    this.showMerchantDropdownMulti = false;
    this.merchantFilter = '';

    // Reset the VMS Filters dropdown UI
    this.vmsFilters()?.resetFilters();

    this.cdr.detectChanges();
    this.generateReport();
  }

  // Pagination handlers
  onPaginate(event: { page: number; pageSize: number }): void {

    this.paginator.page = event.page;
    this.paginator.pageSize = event.pageSize;
    this.cdr.detectChanges();
    this.generateReport();
  }

  // Alias for backward compatibility
  paginate(event: { page: number; pageSize: number }): void {
    this.onPaginate(event);
  }

  onAcquirerPaginate(event: { page: number; pageSize: number }): void {

    this.acquirerPaginator.page = event.page;
    this.acquirerPaginator.pageSize = event.pageSize;
    this.cdr.detectChanges();
    this.loadAcquirerSummary();
  }

  // Export handler
  onExport(): void {
    // Prepare search filter with appropriate merchant field
    const searchParams = { ...this.search_filter };

    // Use merchant_ids for multi-merchant, merchant for single merchant
    if (this.multiMerchant) {
      delete (searchParams as any).merchant;
      if (searchParams.merchant_ids.length === 0) {
        delete (searchParams as any).merchant_ids;
      }
    } else {
      delete (searchParams as any).merchant_ids;
      if (!searchParams.merchant) {
        delete (searchParams as any).merchant;
      }
    }

    let filter = '';
    Object.keys(searchParams).forEach((key, index) => {
      const value = (searchParams as any)[key];
      if (value && (typeof value !== 'object' || (Array.isArray(value) && value.length > 0))) { // NOSONAR - OR operator needed to check multiple conditions
        const valueStr = Array.isArray(value) ? value.join(',') : value;
        if (index === 0) {
          filter += `${key}=${valueStr}`;
        } else {
          filter += `&${key}=${valueStr}`;
        }
      }
    });

    const exportUrl = `${this.API_URL}/base/buyrateexport?${filter}`;
    window.open(exportUrl, '_blank');
  }

  // Download link for reports
  downloadLink(filename: string): string {
    const filetype = filename.split('.')[1];
    if (filetype === 'pdf') {
      return `${this.API_URL}/base/get/pdfreport/${filename}`;
    } else {
      return `${this.API_URL}/base/get/file/${filename}`;
    }
  }

  // Initialize filter list for VMS Filters
  private initializeFilterList(): void {
    this.filterList = [
      {
        label: 'Date Range',
        key: 'dateRange',
        config: {
          type: 'date',
          get: 'itemName'
        },
        data: []
      },
      {
        label: 'Merchant',
        key: 'merchant',
        config: {
          type: 'select',
          get: 'itemName',
          enableSearch: true,
          isMulti: false
        },
        data: [{ id: 0, itemName: 'All Merchants' }]
      }
    ];
  }

  // Update filter list with merchant data
  private updateMerchantFilterData(): void {
    const merchantFilter = this.filterList.find(f => f.key === 'merchant');
    if (merchantFilter) {
      merchantFilter.data = [
        { id: 0, itemName: 'All Merchants' },
        ...this.merchants.map((merchant, index) => ({
          id: index + 1,
          itemName: merchant.name,
          merchant_id: merchant._id
        }))
      ];
      this.cdr.detectChanges();
    }
  }

  // Handle filter apply from VMS Filters
  onFilterApply(filterValues: Record<string, unknown>): void {
    this.applyDateRange(filterValues['dateRange']);
    this.applyMerchantFilter(filterValues['merchant']);
    this.paginator.page = 0;
    this.cdr.detectChanges();
    this.generateReport();
  }

  private applyDateRange(dateRangeValue: unknown): void {
    if (!dateRangeValue || typeof dateRangeValue !== 'object') return; // NOSONAR - OR operator needed to check multiple conditions
    const { start, end } = dateRangeValue as { start?: string; end?: string };
    if (!start || !end) return; // NOSONAR - OR operator needed to check multiple conditions

    const toIso = (d: string): string => {
      const [day, month, year] = d.split('/');
      return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
    };

    this.search_filter.from_date = toIso(start);
    this.search_filter.to_date = toIso(end);
  }

  private applyMerchantFilter(merchantValue: unknown): void {
    if (merchantValue === undefined || merchantValue === null) return; // NOSONAR - OR operator needed to check multiple conditions

    if (typeof merchantValue === 'object' && 'id' in (merchantValue as any)) {
      const { id } = merchantValue as { id: number };
      if (id === 0) {
        this.search_filter.merchant = '';
        return;
      }
      const selected = this.merchants[id - 1];
      this.search_filter.merchant = selected ? selected._id : '';
      return;
    }

    if (typeof merchantValue === 'string') {
      this.search_filter.merchant = merchantValue === 'All Merchants' ? '' : merchantValue;
    }
  }
}
