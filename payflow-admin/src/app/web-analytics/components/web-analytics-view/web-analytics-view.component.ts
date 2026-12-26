import { Component, OnInit, inject, ChangeDetectorRef, OnChanges, SimpleChanges, input, output } from '@angular/core';
import { CommonModule, DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { VmsTableComponent, TableColumn, ActionOption } from '../../../shared/components/data-components/vms-table/vms-table.component';
import { VmsButtonComponent } from '../../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsPaginationComponent } from '../../../shared/components/navigation-components/vms-pagination/vms-pagination.component';
import { VmsModalComponent } from '../../../shared/components/layout-components/vms-modal/vms-modal.component';
import { ApiService } from '../../../shared/services/api.service';
import { environment } from '../../../../environments/environment';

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

@Component({
  selector: 'app-web-analytics-view',
  imports: [
    CommonModule,
    FormsModule,
    VmsTableComponent,
    VmsButtonComponent,
    VmsPaginationComponent,
    VmsModalComponent
  ],
  providers: [DatePipe],
  templateUrl: './web-analytics-view.component.html',
  styleUrl: './web-analytics-view.component.scss'
})
export class WebAnalyticsViewComponent implements OnInit, OnChanges {
  readonly orderId = input<string>('');
  readonly closeModal = output<void>();

  private readonly apiService = inject(ApiService);
  private readonly cd = inject(ChangeDetectorRef);
  private readonly datePipe = inject(DatePipe);

  API_URL = environment.apiUrl;
  isLoading = true;

  paginator = {
    page: 1,
    pageSize: 10,
    total: 0
  };

  items: WebAnalyticsData[] = [];
  tableData: any[] = [];

  filtermodel: FilterModel = {
    model: "webanalytics",
    filters: {},
    sortby: "createdAt",
    page: 0,
    pagesize: 10,
    sortdirection: 1,
    fields: ['order_id', 'event', 'event_req', 'event_response', 'createdAt', 'useragent', 'ipaddress']
  };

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
      label: "View Req/Resp",
      icon: "eye"
    }
  ];

  // Popup modal state
  showReqRespModal = false;
  selectedItemReqResp: any = null;

  ngOnInit(): void {
    this.loadAnalytics();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['orderId'] && !changes['orderId'].firstChange) {
      // Reset pagination when order ID changes
      this.paginator.page = 1;
      this.filtermodel.page = 0;
      // Load new analytics data
      this.loadAnalytics();
    }
  }

  loadAnalytics() {
    this.filtermodel.filters = { order_id: this.orderId() };

    if (!this.orderId()) {
      this.items = [];
      this.tableData = [];
      this.isLoading = false;
      return;
    }

    this.isLoading = true;
    this.apiService.post('/base/filter', this.filtermodel).subscribe({
      next: (data: any) => {
        // Try both data structures to handle different API response formats
        this.items = data.items || data.data?.items || []; // NOSONAR - Logical OR needed for multiple fallback checks
        this.paginator.total = data.total || data.pagination?.totalItems || 0; // NOSONAR - Logical OR needed for multiple fallback checks
        this.isLoading = false;

        // Process data like the old code
        const setDerivedFields = (obj: WebAnalyticsData) => {
          obj.pay_type = obj.event_req?.pay_type ?? "NA";
          obj.message = obj.event_response?.message ?? "NA";
          obj.browser = obj.useragent?.browser?.name ?? "NA";
        };

        const maskVerifyUpi = (obj: WebAnalyticsData) => {
          if (obj.event !== "Verify UPI") return;
          if (obj.event_response?.data?.vpa) {
            obj.event_response.data.vpa = this.maskVPA(obj.event_response.data.vpa);
          }
          if (obj.event_req?.upi_id) {
            obj.event_req.upi_id = this.maskVPA(obj.event_req.upi_id);
          }
        };

        const maskPayNowUpi = (obj: WebAnalyticsData) => {
          const isPayNowUpi = obj.event === "Pay Now" && (obj.pay_type === "UPI" || obj.pay_type === "UPI_N_WALLETS");
          if (!isPayNowUpi) return;
          if (obj.event_req?.upi_id) {
            obj.event_req.upi_id = this.maskVPA(obj.event_req.upi_id);
          }
        };

        for (const obj of this.items) {
          setDerivedFields(obj);
          maskVerifyUpi(obj);
          maskPayNowUpi(obj);
        }

        this.transformDataForDisplay();
        this.cd.detectChanges();
      },
      error: (error) => {
        console.error('Error fetching analytics data:', error);
        this.isLoading = false;
        this.cd.detectChanges();
      }
    });
  }

  transformDataForDisplay() {
    this.tableData = this.items.map(analytics => ({
      ...analytics,
      order_id: analytics.order_id || 'NA', // NOSONAR - Logical OR needed for fallback display value
      event: analytics.event || 'NA', // NOSONAR - Logical OR needed for fallback display value
      pay_type: analytics.pay_type || 'NA', // NOSONAR - Logical OR needed for fallback display value
      message: analytics.message || 'NA', // NOSONAR - Logical OR needed for fallback display value
      browser: analytics.browser || 'NA', // NOSONAR - Logical OR needed for fallback display value
      created_at_display: this.datePipe.transform(analytics.createdAt, 'medium') || analytics.createdAt // NOSONAR - Logical OR needed for fallback display value
    }));
  }

  onPageChange(event: any) {
    // Convert VMS pagination (1-based) to backend pagination (0-based)
    this.filtermodel.page = event.page - 1;
    this.filtermodel.pagesize = event.pageSize;
    this.paginator.page = event.page;
    this.paginator.pageSize = event.pageSize;
    this.loadAnalytics();
  }

  onSort(event: any) {
    this.filtermodel.sortby = event.column;
    this.filtermodel.sortdirection = event.direction;
    this.loadAnalytics();
  }

  onActionClicked(event: any) {

    if (event.option && event.option.label === 'View Req/Resp') {
      this.openReqRespModal(event.row);
    }
  }

  openReqRespModal(data: any) {
    this.selectedItemReqResp = {
      ...data,
      event_req: data.event_req && data.event_req !== undefined ? data.event_req : "NA",
      event_response: data.event_response && data.event_response !== undefined ? data.event_response : "NA"
    };
    this.showReqRespModal = true;
  }

  closeReqRespModal() {
    this.showReqRespModal = false;
    this.selectedItemReqResp = null;
  }

  onClose() {
    // TODO: The 'emit' function requires a mandatory void argument
    this.closeModal.emit();
  }

  maskVPA(VPA: string): string {
    if (!VPA?.includes('@')) return VPA;

    const [name, domain] = VPA.split('@');
    const { length: len } = name;
    const maskedName = name[0] + '***' + name[len - 1];
    const maskedDomain = domain[0] + '***';
    const maskedVPA = maskedName + '@' + maskedDomain;
    return maskedVPA;
  }
}
