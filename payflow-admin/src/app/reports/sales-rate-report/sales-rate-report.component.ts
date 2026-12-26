import {
  Component,
  OnInit,
  OnDestroy,
  ChangeDetectorRef,
  inject,
  viewChild
} from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterModule } from '@angular/router';
import { Subject, takeUntil } from 'rxjs';

// VMS Components
import { VmsCardComponent } from '../../shared/components/layout-components/vms-card/vms-card.component';
import { TableColumn } from '../../shared/components/data-components/vms-table/vms-table.component';
import { VmsPaginationComponent } from '../../shared/components/navigation-components/vms-pagination/vms-pagination.component';
import { VmsSelectOption } from '../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsFiltersComponent, FilterList } from '../../shared/components/navigation-components/vms-filters/vms-filters.component';

// Services
import { ApiService } from '../../shared/services/api.service';
import { environment } from '../../../environments/environment';
import { SimpleAccessService } from '../../shared/services/simpleaccess.service';
import { VmsSpinnerComponent } from '../../shared/components/ui-components/vms-spinner/vms-spinner.component';
import { VmsButtonComponent } from '../../shared/components/forms-components/vms-button/vms-button.component';

// Interfaces
interface SalesRateData {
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

interface MerchantSummary {
  merchant_name: string;
  total_amount: number;
  total_tdr: number;
}

interface ReportItem {
  _id: string;
  filename: string;
  status: string;
  created_at: string;
}

@Component({
  selector: 'app-sales-rate-report',
  standalone: true,
  imports: [
    FormsModule,
    RouterModule,
    VmsCardComponent,
    VmsPaginationComponent,
    VmsSpinnerComponent,
    VmsFiltersComponent,
    VmsButtonComponent
],
  templateUrl: './sales-rate-report.component.html',
  styleUrl: './sales-rate-report.component.scss',
  providers: [DatePipe]
})
export class SalesRateReportComponent implements OnInit, OnDestroy {
  private readonly destroy$ = new Subject<void>();
  private readonly apiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly datePipe = inject(DatePipe);

  // Search filters
  search_filter = {
    from_date: this.datePipe.transform(new Date(), 'yyyy-MM-dd') || '', // NOSONAR - OR operator needed for fallback empty string
    to_date: this.datePipe.transform(new Date(), 'yyyy-MM-dd') || '', // NOSONAR - OR operator needed for fallback empty string
    merchant: '',
    status: '',
    fileName: 'csv'
  };

  // Loading states
  isLoading = false;
  isExport = false;

  // Data arrays
  merchants: Merchant[] = [];
  salesRateList: SalesRateData[] = [];
  merchant_data: MerchantSummary[] = [];
  reportsList: ReportItem[] = [];

  // Totals
  mer_total_tdr = 0;

  // Pagination
  paginator = {
    page: 0,
    pageSize: 10,
    total: 0
  };

  merchantPaginator = {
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

  // Table columns for main data
  tableColumns: TableColumn[] = [
    { key: 'trans_id', label: 'Transaction ID', type: 'text' },
    { key: 'merchant_order_token', label: 'Order ID', type: 'text' },
    { key: 'acquirer_id', label: 'Payment ID', type: 'text' },
    { key: 'merchant_name', label: 'Merchant', type: 'text' },
    { key: 'acquirer_name', label: 'Acquirer', type: 'text' },
    { key: 'amount_display', label: 'Amount', type: 'text' },
    { key: 'merchant_fee', label: 'Merchant Fee', type: 'text' }
  ];

  // Merchant summary table columns
  merchantTableColumns: TableColumn[] = [
    { key: 'merchant_name', label: 'Name', type: 'text' },
    { key: 'total_amount_display', label: 'Transaction', type: 'text' },
    { key: 'total_tdr_display', label: 'Charges', type: 'text' }
  ];
  private readonly simpleAccessService = inject(SimpleAccessService);
  readonly vmsFilters = viewChild(VmsFiltersComponent);
  exportAccess: boolean = false;

  constructor() { }

  ngOnInit(): void {
    this.simpleAccessService.getData("Reports", "Sale Rate Report").pipe(takeUntil(this.destroy$)).subscribe(data => {

      if (data?.access?.includes("Export")) {
        this.exportAccess = true;
        this.cdr.detectChanges();
      }
    });
    this.initializeFilterList();
    this.loadMerchants();
    this.roleAccess();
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

  get fileTypeOptions(): VmsSelectOption[] {
    return [
      { id: 'csv', itemName: 'CSV' },
      { id: 'pdf', itemName: 'PDF' }
    ];
  }

  // Initialize filter list for VMS Filters
  private initializeFilterList(): void {
    this.filterList = [
      {
        label: 'Date Range',
        key: 'dateRange',
        config: {
          type: 'date'
        },
        data: []
      },
      {
        label: 'Merchant',
        key: 'merchant',
        config: {
          type: 'select',
          enableSearch: true,
          isMulti: false
        },
        data: []
      },
      {
        label: 'File Type',
        key: 'fileName',
        config: {
          type: 'select',
          enableSearch: false,
          isMulti: false
        },
        data: [
          { id: 1, itemName: 'CSV' },
          { id: 2, itemName: 'PDF' }
        ]
      }
    ];
  }

  // Update filter list with merchants data
  private updateMerchantFilterOptions(): void {
    const merchantFilterIndex = this.filterList.findIndex(filter => filter.key === 'merchant');
    if (merchantFilterIndex !== -1) {
      this.filterList[merchantFilterIndex].data = [
        { id: 0, itemName: 'All Merchants' },
        ...this.merchants.map((merchant, index) => ({
          id: index + 1,
          itemName: merchant.name
        }))
      ];
      this.cdr.detectChanges();
    }
  }

  // Handle VMS filter changes
  onApplyFilter(filterValues: any): void {
    if (!filterValues) {
      return;
    }

    this.applyDateRange(filterValues.dateRange);
    this.resolveMerchantId(filterValues.merchant);
    this.applyFileType(filterValues.fileName);

    this.validateDateRange();
    this.cdr.detectChanges();
    this.generateReport();
  }

  private applyDateRange(dateRange: any): void {
    if (!dateRange?.start || !dateRange?.end) { // NOSONAR - OR operator needed to check multiple conditions
      return;
    }
    this.search_filter.from_date = this.convertDateFormat(dateRange.start);
    this.search_filter.to_date = this.convertDateFormat(dateRange.end);
  }

  private resolveMerchantId(rawMerchant: any): void {
    if (!rawMerchant) {
      return;
    }

    const itemName = this.extractItemName(rawMerchant);
    if (!itemName || itemName === 'All Merchants') { // NOSONAR - OR operator needed to check multiple conditions
      this.search_filter.merchant = '';
      return;
    }

    const selectedMerchant = this.merchants.find(m => m.name === itemName);
    this.search_filter.merchant = selectedMerchant ? selectedMerchant._id : '';
  }

  private applyFileType(rawFileType: any): void {
    if (!rawFileType) {
      return;
    }
    const itemName = this.extractItemName(rawFileType);
    if (!itemName) {
      return;
    }
    const fileType = itemName.toLowerCase();
    this.search_filter.fileName = fileType;
    this.formatType = fileType;
  }

  private extractItemName(value: any): string | undefined {
    if (value === 0) {
      return 'All Merchants';
    }
    if (typeof value === 'object' && value?.itemName) {
      return value.itemName;
    }
    if (typeof value === 'string') {
      return value;
    }
    return undefined;
  }

  private convertDateFormat(dateString: string): string {
    const [day, month, year] = dateString.split('/');
    return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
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
          this.updateMerchantFilterOptions();
          this.cdr.detectChanges();
        },
        error: (error: any) => {
          console.error('Error loading merchants:', error);
          this.cdr.detectChanges();
        }
      });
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
    } else if (type === 'fileName') {
      this.search_filter.fileName = value;
      this.formatType = value;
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

  // File type change handler
  onFileTypeChange(value: string): void {
    this.search_filter.fileName = value;
    this.formatType = value;
    this.cdr.detectChanges();
  }

  // Validate date range
  private validateDateRange(): void {
    // Date range validation removed - allow any date range
  }

  // Generate report
  generateReport(): void {
    this.isLoading = true;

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

    // Filter object for pagination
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

    // API call for sales rate report
    this.apiService.post(`${this.API_URL}/base/salesratereport`, requestData)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (response: any) => {

          this.salesRateList = response.items || []; // NOSONAR - OR operator needed for fallback empty array
          this.paginator.total = response.total?.length ? response.total[0].count : 0;

          // Load merchant summary
          this.loadMerchantSummary();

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

  // Get table data with formatted values
  getTableData() {
    return this.salesRateList.map((item: any) => ({
      id: item.trans_id, // Add required id property
      ...item,
      merchant_name: item.merchant?.name || '', // NOSONAR - OR operator needed for fallback empty string
      amount_display: `${item.curr_code} ${(item.amount / 100).toFixed(2)}`,
      merchant_fee: `${item.curr_code} ${(item.fees_details?.total_tdr || 0).toFixed(2)}` // NOSONAR - OR operator needed for fallback zero
    }));
  }

  // Get merchant summary table data
  getMerchantTableData() {
    return this.merchant_data.map((item: any) => ({
      id: item.merchant_name, // Add required id property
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
      status: '',
      fileName: 'csv'
    };
    this.formatType = 'csv';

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

  onMerchantPaginate(event: { page: number; pageSize: number }): void {

    this.merchantPaginator.page = event.page;
    this.merchantPaginator.pageSize = event.pageSize;
    this.cdr.detectChanges();
    this.loadMerchantSummary();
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

    const exportUrl = `${this.API_URL}/base/salesrateexport?${filter}`;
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
}
