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
import { Subject, takeUntil, interval, startWith, switchMap, Subscription } from 'rxjs';

// VMS Components
import { VmsButtonComponent } from '../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsCardComponent } from '../../shared/components/layout-components/vms-card/vms-card.component';
import { VmsSelectComponent, VmsSelectOption } from '../../shared/components/forms-components/vms-select/vms-select.component';
import { TableColumn } from '../../shared/components/data-components/vms-table/vms-table.component';
import { VmsPaginationComponent } from '../../shared/components/navigation-components/vms-pagination/vms-pagination.component';
import { VmsInputComponent } from '../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsFiltersComponent, FilterList } from '../../shared/components/navigation-components/vms-filters/vms-filters.component';

// Services
import { ApiService } from '../../shared/services/api.service';
import { environment } from '../../../environments/environment';
import { SimpleAccessService } from '../../shared/services/simpleaccess.service';
import { ActivityLogService } from '../../shared/services/activity-log.service';
import { VmsSpinnerComponent } from '../../shared/components/ui-components/vms-spinner/vms-spinner.component';

// Interfaces
interface SubscriptionReportData {
  _id: string;
  createdAt: string;
  filter: string;
  fileName: string;
  status: string;
}

interface Merchant {
  _id: string;
  name: string;
  mid: string;
}

@Component({
  selector: 'app-subscription',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    RouterModule,
    VmsButtonComponent,
    VmsCardComponent,
    VmsSelectComponent,
    VmsPaginationComponent,
    VmsInputComponent,
    VmsSpinnerComponent,
    VmsFiltersComponent
  ],
  templateUrl: './subscription.component.html',
  styleUrls: ['./subscription.component.scss'],
  providers: [DatePipe]
})
export class SubscriptionComponent implements OnInit, OnDestroy {
  private readonly destroy$ = new Subject<void>();
  private readonly apiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly datePipe = inject(DatePipe);
  private readonly activityLog = inject(ActivityLogService);

  // Search filters
  search_filter = {
    from_date: '',
    to_date: '',
    status: '',
    merchant: '',
    acquirer: '',
    fileName: 'csv'
  };

  // Loading states
  isLoading = false;
  isExport = false;

  // Data arrays
  merchants: Merchant[] = [];
  reportsList: SubscriptionReportData[] = [];

  // Subscription specific data
  subscriptionTypes = ['Plans', 'Subscriptions', 'AddOns'];
  status: string[] = [];
  type: { id: string; name: string } | null = null;
  statusCode = '';
  orderToken = '';
  subType = '';
  todayDate = '';
  todayDateObject = new Date();

  // Pagination
  paginator = {
    page: 1,
    pageSize: 10,
    total: 0
  };

  // API URL
  API_URL = environment.apiUrl;

  // Filter model for export URL
  filtermodel = {
    id: {},
    sortby: '_id',
    page: 1,
    pagesize: 10,
    sortdirection: -1
  };

  // Table columns for reports history
  tableColumns: TableColumn[] = [
    { key: 'createdAt', label: 'Download Date', type: 'date' },
    { key: 'filter', label: 'Filters', type: 'text' },
    { key: 'actions', label: 'Action', type: 'text' }
  ];

  // VMS Filters
  filterList: FilterList[] = [];
  private readonly simpleAccessService = inject(SimpleAccessService);
  exportAccess = false;
  private pollSubscription: Subscription | null = null;

  constructor() {
    this.todayDate = new Date().toISOString().split('T')[0];
    this.initializeFilters();
  }

  ngOnInit(): void {
    this.loadMerchants();
    this.roleAccess();
    this.getReports();

    // Start polling reports every 10 seconds
    this.startPollingReports();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();

    if (this.pollSubscription) {
      this.pollSubscription.unsubscribe();
    }
  }

  // Check role access for export functionality
  private roleAccess(): void {
    // For now, set isExport to true. You can implement proper role checking later
    this.isExport = true;
  }

  // Initialize VMS Filters
  private initializeFilters(): void {
    this.filterList = [
      {
        label: 'Date Range',
        key: 'date',
        config: { type: 'date' },
        data: []
      }
    ];
  }

  // Reference to vms-filters for programmatic reset
  readonly vmsFiltersRef = viewChild(VmsFiltersComponent);

  // Handle VMS filter changes
  onVmsFilterChange(filterValues: Record<string, unknown>): void {
    // Handle date range filter
    if (filterValues['date'] && typeof filterValues['date'] === 'object') {
      const date = filterValues['date'] as { start: string; end: string };
      if (date.start && date.end) {
        // Convert date format from DD/MM/YYYY to YYYY-MM-DD
        const convertDateFormat = (dateString: string): string => {
          const [day, month, year] = dateString.split('/');
          return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
        };

        this.search_filter.from_date = convertDateFormat(date.start);
        this.search_filter.to_date = convertDateFormat(date.end);
      } else {
        // Date range was empty - clear filters
        this.search_filter.from_date = '';
        this.search_filter.to_date = '';
      }
    } else {
      // Date filter was cleared
      this.search_filter.from_date = '';
      this.search_filter.to_date = '';
    }

    this.validateDateRange();

    // Apply filter immediately (same as clicking Search button)
    this.generateReport();
  }

  // VMS Select Options
  get subscriptionTypeOptions(): VmsSelectOption[] {
    return [
      { id: '', itemName: 'Select Type' },
      ...this.subscriptionTypes.map(type => ({
        id: type,
        itemName: type
      }))
    ];
  }

  get statusOptions(): VmsSelectOption[] {
    return [
      { id: '', itemName: 'All Status' },
      ...this.status.map(status => ({
        id: status,
        itemName: status
      }))
    ];
  }

  get merchantOptions(): VmsSelectOption[] {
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
        next: (response: unknown) => {
          const res = response as { data?: { items?: Merchant[] }; items?: Merchant[] };
          this.merchants = res.data?.items || res.items || []; // NOSONAR - OR operator needed for multiple fallback checks
          this.cdr.detectChanges();
        },
        error: (error: unknown) => {
          console.error('Error loading merchants:', error);
        }
      });
  }

  // Date change handler
  onDateChange(value: string, type: 'from_date' | 'to_date'): void {
    this.search_filter[type] = this.datePipe.transform(value, 'yyyy-MM-dd') || ''; // NOSONAR - OR operator needed for fallback empty string
    this.validateDateRange();
  }

  // Type change handler
  onTypeChange(value: { id: string; name: string }): void {
    this.type = value;
    this.statusCode = ''; // Reset status when type changes
    this.getSelectedValue();
  }

  // Status change handler
  onStatusChange(value: { id: string, name: string }): void {
    this.statusCode = value.id;
  }

  // Order token change handler
  onOrderTokenChange(value: string): void {
    this.orderToken = value;
  }

  // Get status options based on selected type
  getSelectedValue(): void {
    if (!this.type?.id) {
      this.status = [];
      return;
    }

    if (this.type.id === 'Subscriptions') {
      this.status = [
        'Created',
        'Fetched',
        'Cancelled',
        'Update',
        'Fetch Pending Update',
        'Cancelled Update',
        'Paused',
        'Resumed',
        'Subscription Invoice',
        'Deleted Offer'
      ];
    } else if (this.type.id === 'Plans') {
      this.status = [
        'Created',
        'Fetched'
      ];
    } else if (this.type.id === 'AddOns') {
      this.status = [
        'Created',
        'Fetched',
        'Deleted'
      ];
    } else {
      this.status = [];
    }
  }

  // Validate date range
  private validateDateRange(): void {
    // Date range validation removed - allow any date range
  }

  // Generate report
  generateReport(): void {
    // Validate required fields before proceeding
    // if (!this.type || !this.type.id) {
    //   console.warn('Please select a subscription type before generating a report');
    //   // You can add a toast notification here
    //   return;
    // }

    this.isLoading = true;

    // Determine sub type based on selected type and status
    if (this.type && this.type.id === 'Subscriptions') {
      this.subType = this.subscriptionFilter();
    } else if (this.type && this.type.id === 'Plans') {
      this.subType = this.plansFilter();
    } else if (this.type && this.type.id === 'AddOns') {
      this.subType = this.addOnsFilter();
    }


    const subReportReq = {
      from_date: this.search_filter.from_date,
      to_date: this.search_filter.to_date,
      order_token: this.orderToken,
      type: this.type ? this.type.id : '',
      sub_type: this.subType
    };


    this.apiService.post(`${this.API_URL}/base/subscriptionReports`, subReportReq)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (response: unknown) => {
          const res = response as { data: SubscriptionReportData };
          this.reportsList = [res.data, ...this.reportsList];
          this.isLoading = false;
          this.cdr.detectChanges();
        },
        error: (error: unknown) => {
          console.error('Error generating report:', error);
          this.isLoading = false;
        }
      });
  }

  // Get reports (called once initially, then polling handles updates)
  getReports(): void {
    this.isLoading = true;

    this.apiService.post(`${this.API_URL}/base/subscriptionReports/list`, this.filtermodel)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (response: unknown) => {
          const res = response as { items: SubscriptionReportData[]; total?: number };
          this.reportsList = res.items || []; // NOSONAR - OR operator needed for fallback empty array
          this.paginator.total = res.total || 0; // NOSONAR - OR operator needed for fallback zero
          this.simpleAccessService.getData("Reports", "Subscriptions").pipe(takeUntil(this.destroy$)).subscribe(data => {

            if (data?.access?.includes("Export")) {
              this.exportAccess = true;
            }
          })
          this.cdr.detectChanges();
        },
        error: (error: unknown) => {
          console.error('Error loading reports:', error);
          this.isLoading = false;
        }, complete: () => {
          this.isLoading = false;
          this.cdr.detectChanges();
        }
      });
  }

  // Add a method to check if any reports are still processing
  private hasProcessingReports(): boolean {
    return this.reportsList.some(report => report.status === 'INITIATED');
  }

  // Enhanced polling method that adjusts frequency based on processing reports
  private startPollingReports(): void {
    this.pollSubscription = interval(this.hasProcessingReports() ? 5000 : 10000) // 5s if processing, 10s otherwise
      .pipe(
        startWith(0),
        switchMap(() => this.apiService.post(`${this.API_URL}/base/subscriptionReports/list`, this.filtermodel)),
        takeUntil(this.destroy$)
      )
      .subscribe({
        next: (response: unknown) => {
          const res = response as { items: SubscriptionReportData[]; total?: number };
          this.reportsList = res.items || []; // NOSONAR - OR operator needed for fallback empty array
          this.paginator.total = res.total || 0; // NOSONAR - OR operator needed for fallback zero
          this.cdr.detectChanges();

          // Restart polling with new frequency if needed
          if (this.hasProcessingReports() && this.pollSubscription) {
            // If we have processing reports but polling slowly, restart with faster interval
            this.pollSubscription.unsubscribe();
            this.startPollingReports();
          }
        },
        error: (err: unknown) => console.error('Error polling reports:', err)
      });
  }

  // Reset filters
  onReset(): void {
    this.search_filter = {
      from_date: '',
      to_date: '',
      status: '',
      merchant: '',
      acquirer: '',
      fileName: 'csv'
    };
    this.paginator = {
      page: 1,
      pageSize: 10,
      total: 0
    };
    this.filtermodel = {
      id: {},
      sortby: '_id',
      page: 1,
      pagesize: 10,
      sortdirection: -1
    };
    this.type = null;
    this.statusCode = '';
    this.orderToken = '';
    this.status = [];

    // Reset VMS filters UI
    this.vmsFiltersRef()?.resetFilters();

    // Reload reports with reset filters
    this.getReports();
  }

  // Pagination handler
  onPaginate(event: { page: number; pageSize: number }): void {
    this.paginator.page = event.page;
    this.paginator.pageSize = event.pageSize;
    this.filtermodel.page = event.page;
    this.filtermodel.pagesize = event.pageSize;
    this.getReports();
  }

  // Download link for reports
  downloadLink(filename: string): string {
    return `${this.API_URL}/base/get/subFile/${filename}`;
  }

  // Fire the export audit beacon on the actual download. The filter/search
  // POST is deliberately NOT logged (see NEVER_LOGGED_EXACT in activityAudit),
  // so this is the only activity-log entry for the Subscriptions Report page.
  onDownloadClick(report: SubscriptionReportData): void {
    this.activityLog.logExport({
      module_name: 'Subscriptions Report',
      module_label: 'Subscriptions Report',
      action_description: `Downloaded ${report.fileName}`,
      file_name: report.fileName
    });
  }

  // Filter methods for different subscription types
  private subscriptionFilter(): string {
    const filterMap: Record<string, string> = {
      'Created': 'Create Subscription PayFlow',
      'Fetched': 'Fetch Subscription PayFlow',
      'Cancelled': 'Cancel Subscription PayFlow',
      'Update': 'Update Subscription PayFlow',
      'Fetch Pending Update': 'Fetch Pending Update',
      'Cancelled Update': 'Cancel subscription update',
      'Paused': 'Pause Subscription PayFlow',
      'Resumed': 'Resume Subscription PayFlow',
      'Subscription Invoice': 'Subscription Invoice PayFlow',
      'Deleted Offer': 'Delete offer'
    };
    return filterMap[this.statusCode] || ''; // NOSONAR - OR operator needed for fallback empty string
  }

  private plansFilter(): string {
    const filterMap: Record<string, string> = {
      'Created': 'Create Plan payflow',
      'Fetched': 'Fetch Plan PayFlow'
    };
    return filterMap[this.statusCode] || ''; // NOSONAR - OR operator needed for fallback empty string
  }

  private addOnsFilter(): string {
    const filterMap: Record<string, string> = {
      'Created': 'Create AddOn',
      'Fetched': 'Fetch AddOn',
      'Deleted': 'Delete AddOn'
    };
    return filterMap[this.statusCode] || ''; // NOSONAR - OR operator needed for fallback empty string
  }

  // Get table data with formatted values
  getTableData() {
    return this.reportsList.map((item: SubscriptionReportData) => ({
      id: item._id, // Add required id property
      ...item,
      createdAt: new Date(item.createdAt).toLocaleDateString(),
      actions: item.status
    }));
  }

  // Format status for display
  formatStatus(status: string): string {
    switch (status) {
      case 'INITIATED':
        return 'Processing';
      case 'COMPLETED':
        return 'Completed';
      default:
        return status || 'Unknown'; // NOSONAR - OR operator needed for fallback value
    }
  }

  // Get status CSS class
  getStatusClass(status: string): string {
    switch (status) {
      case 'INITIATED':
        return 'status-processing';
      case 'COMPLETED':
        return 'status-completed';
      default:
        return 'status-default';
    }
  }

  // Placeholder for filter merchants (if needed in future)
  filterMerchants(): void {
    // Implementation for filtering merchants if needed
  }
}
