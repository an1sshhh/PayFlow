import {
  Component,
  OnInit,
  OnDestroy,
  ChangeDetectorRef,
  inject
} from '@angular/core';
import { DatePipe } from '@angular/common';
import { Subject, takeUntil, interval, startWith, switchMap, Subscription } from 'rxjs';

import {
  ActionOption, DateFilterValue, FilterList, FilterValue, PfFilterFieldComponent, PfFilterPillComponent, PfPaginationComponent, PfTableComponent,
  TableColumn, TableRow,
} from '../../ui/data';
import { PfInputComponent, PfSelectOption } from '../../ui/forms';
import { PfButtonComponent, PfSectionComponent } from '../../ui/layout';

// Services
import { ApiService } from '../../shared/services/api.service';
import { environment } from '../../../environments/environment';
import { SimpleAccessService } from '../../shared/services/simpleaccess.service';
import { ActivityLogService } from '../../shared/services/activity-log.service';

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
    PfButtonComponent,
    PfFilterFieldComponent,
    PfFilterPillComponent,
    PfInputComponent,
    PfPaginationComponent,
    PfSectionComponent,
    PfTableComponent,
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
  type: PfSelectOption | null = null;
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
  readonly tableColumns: TableColumn[] = [
    { key: 'createdAt', label: 'Download date', type: 'date', filterFormat: 'dd MMM yyyy, hh:mm a', width: '180px', card: 'title' },
    { key: 'statusText', label: 'Status', type: 'badge', width: '120px', badgeMapping: { colors: { Processing: 'purple', Completed: 'green' } } },
    { key: 'filter', label: 'Filters', width: '420px', card: 'summary' },
  ];
  readonly rowActions: ActionOption[] = [{ label: 'Download', icon: 'download', disabled: row => !row['fileName'] || row['status'] !== 'COMPLETED' }];
  readonly noActions: ActionOption[] = [];
  private rowsOf: SubscriptionReportData[] | null = null;
  private rows: TableRow[] = [];

  // Filter buttons
  readonly dateField: FilterList = { label: 'Date', key: 'date', config: { type: 'date' }, data: [] };
  readonly typeField: FilterList = { label: 'Type', key: 'type', data: this.subscriptionTypes.map(type => ({ id: type, itemName: type })) };
  statusField: FilterList = { label: 'Status', key: 'status', data: [] };
  /** The filter whose choices are open. */
  openField: FilterList | null = null;
  /** The dates being chosen; they apply on Apply. */
  dateDraft: DateFilterValue | null = null;
  private readonly simpleAccessService = inject(SimpleAccessService);
  exportAccess = false;
  private pollSubscription: Subscription | null = null;

  constructor() {
    this.todayDate = new Date().toISOString().split('T')[0];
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

  onPillOpened(field: FilterList): void {
    if (field === this.dateField) this.dateDraft = this.appliedDates;
    this.openField = field;
  }

  onPillClosed(): void {
    this.openField = null;
  }

  onDatePicked(value: FilterValue): void {
    this.dateDraft = value as DateFilterValue | null;
  }

  onTypePicked(value: FilterValue): void {
    this.onTypeChange((value as PfSelectOption | null) ?? this.typeOptions[0]);
  }

  onStatusPicked(value: FilterValue): void {
    this.onStatusChange((value as PfSelectOption | null) ?? this.statusOptions[0]);
  }

  get pickedStatus(): PfSelectOption | null {
    return this.statusCode ? { id: this.statusCode, itemName: this.statusCode } : null;
  }

  /** The applied dates as the picker writes them, DD/MM/YYYY. */
  private get appliedDates(): DateFilterValue | null {
    const { from_date, to_date } = this.search_filter;
    if (!from_date || !to_date) return null;
    const [start, end] = [from_date, to_date].map(date => date.split('-').reverse().join('/'));
    return { start, end };
  }

  get dateText(): string {
    const dates = this.appliedDates;
    if (!dates) return '';
    return dates.start === dates.end ? dates.start : `${dates.start} – ${dates.end}`;
  }

  // Handle date filter changes
  onFiltersChange(filterValues: Record<string, unknown>): void {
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

  // Select options
  readonly typeOptions: PfSelectOption[] = [{ id: '', itemName: 'Select type' }, ...this.subscriptionTypes.map(type => ({ id: type, itemName: type }))];
  statusOptions: PfSelectOption[] = [{ id: '', itemName: 'All statuses' }];

  private setStatuses(status: string[]): void {
    this.status = status;
    this.statusOptions = [{ id: '', itemName: 'All statuses' }, ...status.map(name => ({ id: name, itemName: name }))];
    this.statusField = { label: 'Status', key: 'status', data: this.statusOptions.filter(option => option.id) };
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
  onTypeChange(value: PfSelectOption): void {
    this.type = value;
    this.statusCode = ''; // Reset status when type changes
    this.getSelectedValue();
  }

  // Status change handler
  onStatusChange(value: PfSelectOption): void {
    this.statusCode = value.id;
  }

  // Order token change handler
  onOrderTokenChange(value: string): void {
    this.orderToken = value;
  }

  // Get status options based on selected type
  getSelectedValue(): void {
    if (!this.type?.id) {
      this.setStatuses([]);
      return;
    }

    if (this.type.id === 'Subscriptions') {
      this.setStatuses([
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
      ]);
    } else if (this.type.id === 'Plans') {
      this.setStatuses([
        'Created',
        'Fetched'
      ]);
    } else if (this.type.id === 'AddOns') {
      this.setStatuses([
        'Created',
        'Fetched',
        'Deleted'
      ]);
    } else {
      this.setStatuses([]);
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
    this.setStatuses([]);

    // Clearing the dates searches again, as it does from the date button
    this.onFiltersChange({ date: null });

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

  // Table rows, rebuilt only when the list changes
  get tableRows(): TableRow[] {
    if (this.rowsOf !== this.reportsList) {
      this.rowsOf = this.reportsList;
      this.rows = this.reportsList.map(item => ({
        ...item,
        id: item._id,
        filter: item.filter || 'No filter specified',
        statusText: this.formatStatus(item.status),
      }));
    }
    return this.rows;
  }

  onAction(event: { row: TableRow }): void {
    const report = event.row as unknown as SubscriptionReportData;
    this.onDownloadClick(report);
    const link = document.createElement('a');
    link.href = this.downloadLink(report.fileName);
    link.target = '_blank';
    link.download = '';
    link.click();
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

  // Placeholder for filter merchants (if needed in future)
  filterMerchants(): void {
    // Implementation for filtering merchants if needed
  }
}
