import { Component, OnInit, ChangeDetectorRef, inject, OnDestroy, viewChild } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { VmsTableComponent, TableColumn, ActionOption } from '../shared/components/data-components/vms-table/vms-table.component';
import { VmsInputComponent } from '../shared/components/forms-components/vms-input/vms-input.component';
import { VmsButtonComponent } from '../shared/components/forms-components/vms-button/vms-button.component';
import { VmsPaginationComponent } from '../shared/components/navigation-components/vms-pagination/vms-pagination.component';
import { VmsModalComponent } from '../shared/components/layout-components/vms-modal/vms-modal.component';
import { VmsFiltersComponent, FilterList } from '../shared/components/navigation-components/vms-filters/vms-filters.component';
import { WebAnalyticsViewComponent } from './components/web-analytics-view/web-analytics-view.component';
import { ApiService } from '../shared/services/api.service';
import { environment } from '../../environments/environment';
import { SimpleAccessService } from '../shared/services/simpleaccess.service';
import { Subject, takeUntil } from 'rxjs';

interface WebAnalyticsData {
  _id: string;
  order_id: string;
  event: string;
  event_req?: any;
  event_response?: any;
  useragent?: any;
  ipaddress?: string;
  createdAt: string;
  pay_type?: string;
  message?: string;
  browser?: string;
}

interface FilterModel {
  model: string;
  filters: any;
  sortby: string;
  page: number;
  pagesize: number;
  sortdirection: number;
  fields: string[];
}

interface Filters {
  order_id: string;
}

@Component({
  selector: 'app-web-analytics',
  imports: [
    FormsModule,
    VmsTableComponent,
    VmsInputComponent,
    VmsButtonComponent,
    VmsPaginationComponent,
    VmsModalComponent,
    VmsFiltersComponent,
    WebAnalyticsViewComponent
],
  providers: [DatePipe],
  templateUrl: './web-analytics.component.html',
  styleUrl: './web-analytics.component.scss'
})
export class WebAnalyticsComponent implements OnInit, OnDestroy {
  // Access control properties
  canEdit = false;
  canView = false;
  canCreate = false;
  canDelete = false;
  canExport = false;
  componentTitle = 'Reports-Web Analytics'; // This should match the component title in your access control system
  access: any[] = []; // Store the access array directly from SimpleAccessService

  private readonly destroy$ = new Subject<void>();

  private readonly apiService = inject(ApiService);
  private readonly cd = inject(ChangeDetectorRef);
  private readonly datePipe = inject(DatePipe);
  private readonly simpleAccessService = inject(SimpleAccessService);

  readonly vmsFilters = viewChild(VmsFiltersComponent);

  API_URL = environment.apiUrl;

  paginator = {
    page: 1,
    pageSize: 10,
    total: 0
  };

  items: WebAnalyticsData[] = [];
  finaldata: WebAnalyticsData[] = [];
  isLoading = true;

  filtermodel: FilterModel = {
    model: "webanalytics",
    filters: {},
    sortby: "createdAt",
    page: 0,
    pagesize: 10,
    sortdirection: -1,
    fields: ['order_id', 'event', 'event_req', 'event_response', 'createdAt', 'useragent', 'ipaddress']
  };

  filters: Filters = {
    order_id: ""
  };

  // Filter configuration for VMS Filters component
  filterList: FilterList[] = [
    {
      label: 'Date Range',
      key: 'dateRange',
      config: {
        type: 'date',
        enableSearch: false,
        isMulti: false
      },
      data: []
    }
  ];

  // Applied filters from VMS Filters
  appliedFilters: any = {};

  filterreport = '';
  initdone = false;
  maxDate = new Date(); // For date picker max date restriction

  // Table configuration
  tableColumns: TableColumn[] = [
    { key: 'order_id', label: 'ORDER ID' },
    { key: 'event', label: 'EVENT' },
    { key: 'pay_type', label: 'Payment Method' },
    { key: 'message', label: 'Payment Message' },
    { key: 'browser', label: 'Browser' },
    { key: 'created_at_display', label: 'Created On' }
  ];

  tableOptions: ActionOption[] = [
    {
      label: "View",
      icon: "eye"
    }
  ];

  tableData: any[] = [];

  // Modal properties
  showModal = false;
  selectedOrderId = '';

  ngOnInit(): void {
    this.initializeAccessControl();
    this.filterdata();
  }

  /**
   * Initialize access control permissions for the web analytics component
   */
  private initializeAccessControl(): void {
    this.simpleAccessService.getData("Masters", "Web Analytics").pipe(takeUntil(this.destroy$)).subscribe(data => {
      if (data?.access) {
        this.access = data.access;

        // Update access control flags based on access array
        this.canView = this.access.includes('View') || this.access.includes('read') || this.access.includes('write');
        this.canEdit = this.access.includes('Edit') || this.access.includes('write');
        this.canCreate = this.access.includes('create') || this.access.includes('add') || this.access.includes('write') || this.access.includes('Edit');
        this.canDelete = this.access.includes('delete') || this.access.includes('remove') || this.access.includes('write');
        this.canExport = this.access.includes('Export') || this.access.includes('export') || this.access.includes('write') || this.access.includes('Edit');

      } else {
        // Set all access to false if no data
        this.canView = false;
        this.canEdit = false;
        this.canCreate = false;
        this.canDelete = false;
        this.canExport = false;
      }
    });
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  search() {
    // Reset pagination when searching
    this.resetPagination();
    this.filterdata();
  }

  onChange(value: any, type: keyof Filters) {
    if (type === "order_id") {
      this.filters[type] = value;
    }
  }

  onOrderIdChange(value: string) {
    this.filters.order_id = value;
  }

  // Handle filter changes from VMS Filters component
  onFilterChange(filterData: any) {
    this.appliedFilters = filterData;
    // Reset pagination when filters change
    this.resetPagination();
    this.filterdata();
  }

  convertDateFormat(dateString: string): string {
    if (!dateString) return '';

    // Convert DD/MM/YYYY to YYYY-MM-DD
    const parts = dateString.split('/');
    if (parts.length === 3) {
      const [day, month, year] = parts;
      return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
    }
    return dateString;
  }

  filterdata() {
    this.isLoading = true;
    this.cd.detectChanges();
    this.filtermodel.filters = {};

    // Sync filtermodel with paginator - exactly like self-ledger
    this.filtermodel.page = this.paginator.page; // Convert to 0-based
    this.filtermodel.pagesize = this.paginator.pageSize;

    // Handle date range filter from VMS Filters
    if (this.appliedFilters.dateRange && this.appliedFilters.dateRange.start && this.appliedFilters.dateRange.end) { // NOSONAR
      // Convert DD/MM/YYYY to YYYY-MM-DD format
      const fromDate = this.convertDateFormat(this.appliedFilters.dateRange.start);
      const toDate = this.convertDateFormat(this.appliedFilters.dateRange.end);

      this.filtermodel.filters = {
        createdAt: {
          $gte: fromDate,
          $lte: toDate
        }
      };
    }

    // Handle order ID search filter
    if (this.filters.order_id !== "") {
      this.filtermodel.filters["order_id"] = "/" + this.filters.order_id + "/";
    }

    // Build filter report for export
    let filter = "";
    if (this.appliedFilters.dateRange && this.appliedFilters.dateRange.start && this.appliedFilters.dateRange.end) { // NOSONAR
      const fromDate = this.convertDateFormat(this.appliedFilters.dateRange.start);
      const toDate = this.convertDateFormat(this.appliedFilters.dateRange.end);
      filter += `from_date=${fromDate}`;
      filter += `&to_date=${toDate}`;
    }

    if (this.filters.order_id) {
      if (filter) filter += "&";
      filter += `order_id=${this.filters.order_id}`;
    }

    this.filterreport = filter;

    // Only set event filter if no date filter is applied
    if (!this.filtermodel.filters.createdAt) {
      this.filtermodel.filters.event = "Page Load";
    }


    this.apiService.post('/base/filter', this.filtermodel).subscribe({
      next: (res: any) => {
        this.initdone = true;

        // Handle both response structures: res.pagination and res.data
        const items = res.data?.items || [];
        const totalItems = res.pagination?.totalItems || res.data?.total || 0;

        this.items = items;
        this.paginator.total = totalItems;

        // Process data like the old code
        this.items.forEach(obj => {
          obj.pay_type = this.extractPayType(obj.event_req);
          obj.message = this.extractMessage(obj.event_response);
          obj.browser = this.extractBrowserName(obj.useragent);
        });

        // Remove duplicate filtering to fix pagination
        this.finaldata = this.items;

        this.transformDataForDisplay();

        // Set loading to false after all data processing is complete
        this.isLoading = false;
        this.cd.detectChanges();
      },
      error: (error) => {
        console.error('Error fetching web analytics data:', error);
        this.isLoading = false;
        this.cd.detectChanges();
      }
    });
  }

  transformDataForDisplay() {
    this.tableData = this.finaldata.map(analytics => ({
      ...analytics,
      order_id: analytics.order_id || 'NA', // NOSONAR
      event: analytics.event || 'NA', // NOSONAR
      pay_type: analytics.pay_type || 'NA', // NOSONAR
      message: analytics.message || 'NA', // NOSONAR
      browser: analytics.browser || 'NA', // NOSONAR
      created_at_display: this.datePipe.transform(analytics.createdAt, 'medium') || analytics.createdAt // NOSONAR
    }));

  }

  removeDuplicateOrders(orders: WebAnalyticsData[]): Promise<WebAnalyticsData[]> {
    return new Promise((resolve) => {
      const seenOrderIds = new Set();
      const filtered = orders.filter(order => {
        if (seenOrderIds.has(order.order_id)) {
          return false;
        } else {
          seenOrderIds.add(order.order_id);
          return true;
        }
      });
      resolve(filtered);
    });
  }

  onPageClick(event: { page: number; pageSize: number }) {
    if (this.initdone) {

      // Update paginator state - exactly like self-ledger
      this.paginator.page = event.page;
      this.paginator.pageSize = event.pageSize;

      // Update filter model for API (convert to 0-based) - exactly like self-ledger
      this.filtermodel.page = event.page;
      this.filtermodel.pagesize = event.pageSize;

      this.filterdata();
      this.cd.detectChanges();
    }
  }

  // Method to reset pagination to page 1  
  private resetPagination() {
    this.paginator.page = 1;
    this.paginator.total = 0;
    this.filtermodel.page = 0;
  }

  // Alternative pagination method following old code pattern
  paginate(event: { page: number; pageSize: number }) {
    if (this.initdone) {
      this.filtermodel.page = event.page;
      this.filtermodel.pagesize = event.pageSize;
      this.paginator.page = event.page + 1; // Convert to 1-based for display
      this.paginator.pageSize = event.pageSize;
      this.filterdata();
    }
  }

  onSort(event: any) {
    this.filtermodel.sortby = event.column;
    this.filtermodel.sortdirection = event.direction;
    this.filterdata();
  }

  // Alternative sort method following old code pattern
  sort(event: any) {
    this.filtermodel.sortby = event;
    this.filterdata();
  }

  resetFilters() {
    this.filters.order_id = "";
    this.appliedFilters = {};
    // Reset pagination when resetting filters
    this.resetPagination();

    // Clear VMS Filters UI selections
    this.vmsFilters()?.resetFilters();

    // Fallback: force re-render of filters to guarantee UI reset
    const currentFilterList = [...this.filterList];
    this.filterList = [];
    this.cd.detectChanges();
    setTimeout(() => {
      this.filterList = currentFilterList;
      this.cd.detectChanges();
    }, 0);

    this.filterdata();
  }

  reset_filters() {
    this.resetFilters();
  }

  exportData() {
    // Check export access before allowing data export
    if (!this.canExport) {
      console.error('You do not have permission to export web analytics data. Please contact your administrator for access.');
      return;
    }
    const exportUrl = `${this.API_URL}/base/webanalysisreport?${this.filterreport}`;
    window.open(exportUrl, '_blank');
  }

  openModal(orderId: string) {
    this.selectedOrderId = orderId;
    this.showModal = true;
  }

  onModalClose() {
    this.showModal = false;
    this.selectedOrderId = '';
  }

  onActionClicked(event: any) {
    if (event.option && event.option.label === 'View') {
      this.openModal(event.row.order_id);
    }
  }

  /**
   * Extracts the payment type from the event request object
   * @param eventReq - The event request object
   * @returns The payment type or "NA" if not available
   */
  private extractPayType(eventReq: any): string {
    if (!eventReq) {
      return "NA";
    }
    
    return eventReq.pay_type ? eventReq.pay_type : "NA";
  }

  /**
   * Extracts the message from the event response object
   * @param eventResponse - The event response object
   * @returns The message or "NA" if not available
   */
  private extractMessage(eventResponse: any): string {
    if (!eventResponse) {
      return "NA";
    }
    
    return eventResponse.message ? eventResponse.message : "NA";
  }

  /**
   * Extracts the browser name from the user agent object
   * @param useragent - The user agent object
   * @returns The browser name or "NA" if not available
   */
  private extractBrowserName(useragent: any): string {
    if (!useragent) {
      return "NA";
    }
    
    return useragent.browser?.name ? useragent.browser.name : "NA";
  }
}
