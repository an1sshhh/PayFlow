import { Component, OnInit, ChangeDetectorRef, inject } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { VmsTabsComponent } from '../shared/components/layout-components/vms-tabs/vms-tabs.component';
import { VmsDatePickerComponent } from '../shared/components/forms-components/vms-date-picker/vms-date-picker.component';
import { VmsSelectComponent, VmsSelectOption } from '../shared/components/forms-components/vms-select/vms-select.component';
import { VmsButtonComponent } from '../shared/components/forms-components/vms-button/vms-button.component';
import { VmsTableComponent, TableColumn, TableRow } from '../shared/components/data-components/vms-table/vms-table.component';
import { VmsModalComponent } from '../shared/components/layout-components/vms-modal/vms-modal.component';
import { VmsPaginationComponent } from '../shared/components/navigation-components/vms-pagination/vms-pagination.component';
import { NewsettlementComponent } from './component/newsettlement/newsettlement.component';
import { ViewSettelementComponent } from './component/view-settelement/view-settelement.component';
import { ApiService } from '../shared/services/api.service';
import { AuthService } from '../shared/services/auth.service';
import { environment } from '../../environments/environment';
import { ApiResponse } from '../shared/models/common.model';
import { EditSettelementComponent } from './component/edit-settelement/edit-settelement.component';

@Component({
  selector: 'app-settlements',
  standalone: true,
  imports: [
    FormsModule,
    VmsTabsComponent,
    VmsDatePickerComponent,
    VmsSelectComponent,
    VmsButtonComponent,
    VmsTableComponent,
    VmsModalComponent,
    VmsPaginationComponent,
    NewsettlementComponent,
    ViewSettelementComponent,
    EditSettelementComponent
],
  providers: [DatePipe],
  templateUrl: './settlements.component.html',
  styleUrl: './settlements.component.scss'
})
export class SettlementsComponent implements OnInit {
  private readonly apiService = inject(ApiService);
  private readonly authService = inject(AuthService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly datePipe = inject(DatePipe);

  activeIndex = 0;

  // Search filters - matching old-settlement structure
  search_filter = {
    from_date: new Date().toISOString().split('T')[0],
    to_date: new Date().toISOString().split('T')[0],
    mrt_id: null as string | null,
  };

  isLoading: boolean = true;
  merchants: VmsSelectOption[] = [];

  // Pagination - matching old-settlement structure
  paginator = {
    page: 0,
    pageSize: 10,
    total: 100
  };

  // Filter model - matching old-settlement structure
  filtermodel = {
    "id": {},
    "sortby": "_id",
    "page": 1,  // 1-based for backend calculation
    "pagesize": 10,
    "sortdirection": -1,
    "status": "Unsettled"
  };

  settlementList: any[] = [];
  tableData: TableRow[] = [];
  initdone = false;

  // Modals
  isModalOpen: boolean = false;
  isViewModalOpen: boolean = false;
  selectedSettlementId: string | null = null;
  selectedSettlementData: any = null;
  currentAction: string = 'view'; // 'view' or 'edit'

  // Role management
  roles: any;
  manage = false;

  // API URL
  API_URL = environment.apiUrl;

  tabs = [
    { label: 'Unsettled Transactions', disabled: false },
    { label: 'Settled Transactions', disabled: false }
  ];

  tableColumns: TableColumn[] = [
    { key: '_id', label: 'Settlement ID', width: '150px', type: 'text' },
    { key: 'from_date', label: 'From Date', width: '120px', type: 'date' },
    { key: 'to_date', label: 'To Date', width: '120px', type: 'date' },
    { key: 'settlement_currency', label: 'Settlement Currency', width: '130px', type: 'text' },
    { key: 'total_settlement_amount', label: 'Total Net Amount', width: '140px', type: 'text' },
    { key: 'merchant_name', label: 'Merchant Name', width: '150px', type: 'text' },
    { key: 'status', label: 'Status', width: '100px', type: 'badge' },
    { key: 'action', label: 'ACTION', width: '150px', type: 'action' }
  ];

  ngOnInit() {
    this.loadMerchants();
    this.getSettlements();
  }

  // Load merchants list - matching old-settlement API call
  private loadMerchants(): void {
    this.apiService.post(`${this.API_URL}/base/list`, {
      "model": "merchant",
      "fields": ["mid", "name"]
    }).subscribe({
      next: (result: ApiResponse<any>) => {
        if (result.data?.items) {
          this.merchants = result.data.items.map((merchant: any) => ({
            id: merchant._id || merchant.mid,
            itemName: merchant.name
          }));
        }
        this.cdr.detectChanges();
      },
      error: (error) => {
        console.error('Error loading merchants:', error);
        this.cdr.detectChanges();
      }
    });
  }

  onTabChange(index: number): void {
    this.activeIndex = index;
    // Reset pagination when changing tabs
    this.paginator.page = 0;
    this.filtermodel.page = 1;
    this.getSettlements(index + 1);
  }

  // Generate settlements - matching old-settlement API call
  generateSettlements(): void {
    // Build query parameters for date and merchant filters
    let queryParams = '';
    if (this.search_filter.from_date) {
      queryParams += `from_date=${this.search_filter.from_date}`;
    }
    if (this.search_filter.to_date) {
      queryParams += (queryParams ? '&' : '') + `to_date=${this.search_filter.to_date}`;
    }
    if (this.search_filter.mrt_id) {
      queryParams += (queryParams ? '&' : '') + `mrt_id=${this.search_filter.mrt_id}`;
    }

    const url = `${this.API_URL}/base/settlement/generate${queryParams ? '?' + queryParams : ''}`;

    this.apiService.get(url).subscribe({
      next: (data: any) => {
        if (data.message == 'utr_id is required') {
          alert('utr_id is required');
        } else {
          this.settlementList = [data.data, ...this.settlementList];
          this.updateTableData();
        }
        this.cdr.detectChanges();
      },
      error: (error) => {
        console.error('Error generating settlements:', error);
        this.cdr.detectChanges();
      }
    });
  }

  // Get settlements - matching old-settlement API call structure
  getSettlements(tabId = 1): void {
    this.initdone = true;
    this.isLoading = true;

    // Build the request body exactly like old-settlement
    const requestBody = {
      ...this.filtermodel,
      status: tabId == 1 ? "Unsettled" : "Settled"
    };

    // Build query parameters for date and merchant filters
    let queryParams = '';
    if (this.search_filter.from_date) {
      queryParams += `from_date=${this.search_filter.from_date}`;
    }
    if (this.search_filter.to_date) {
      queryParams += (queryParams ? '&' : '') + `to_date=${this.search_filter.to_date}`;
    }
    if (this.search_filter.mrt_id) {
      queryParams += (queryParams ? '&' : '') + `mrt_id=${this.search_filter.mrt_id}`;
    }

    const url = `${this.API_URL}/base/settlement${queryParams ? '?' + queryParams : ''}`;

    this.apiService.post(url, requestBody).subscribe({
      next: (data: any) => {

        // Handle response structure similar to old implementation
        if (data?.items) {
          // Direct response with items
          this.settlementList = data.items || [];
          this.paginator.total = data.total || 0;
        } else if (data.data?.items) {
          // Nested response structure
          this.settlementList = data.data.items || [];
          this.paginator.total = data.data.total || 0;
        } else {
          // Fallback - check if data itself is an array or has items
          this.settlementList = Array.isArray(data) ? data : [];
          this.paginator.total = Array.isArray(data) ? data.length : 0;
        }
        this.isLoading = false;
        this.updateTableData();
        this.cdr.detectChanges();
      },
      error: (error) => {
        console.error('Error loading settlements:', error);
        this.settlementList = [];
        this.isLoading = false;
        this.updateTableData();
        this.cdr.detectChanges();
      }
    });
  }

  private updateTableData(): void {
    this.tableData = this.settlementList.map((settlement, index) => {
      const actions = [
        { label: 'Edit', icon: 'edit' },
        ...(settlement.status == 'inprogress' ? [{ label: 'View', icon: 'view' }] : [])
      ];
      return {
        id: settlement._id || settlement.id || index,
        ...settlement,
        merchant_name: settlement.merchant?.name || settlement.merchant_name || 'N/A',
        total_settlement_amount: this.formatSettlementAmount(settlement.total_settlement_amount),
        rowActions: actions
      };
    });
  }

  private formatSettlementAmount(amount: any): string {
    if (!amount) {
      return '0.00';
    }
    
    if (typeof amount === 'number') {
      return amount.toFixed(2);
    }
    
    return amount;
  }

  // Date change handler with auto API calling
  onDateChange(value: any, type: string): void {
    if (!value) return;

    let dateValue: string;
    if (value instanceof Date) {
      dateValue = this.datePipe.transform(value, 'yyyy-MM-dd') ?? value.toISOString().split('T')[0];
    } else if (typeof value === 'string') {
      dateValue = value;
    } else {
      return;
    }

    if (type === "fromDate") {
      this.search_filter.from_date = dateValue;
    } else if (type === "toDate") {
      this.search_filter.to_date = dateValue;
    }

    // Reset pagination when filters change
    this.paginator.page = 0;
    this.filtermodel.page = 1;
    this.getSettlements();
  }

  // Merchant change handler with auto API calling
  onMerchantChange(value: any): void {
    this.search_filter.mrt_id = value || null;

    // Reset pagination when filters change
    this.paginator.page = 0;
    this.filtermodel.page = 1;
    this.getSettlements();
  }

  // Date change handler - matching old-settlement onChange logic (keeping for backward compatibility)
  onChange(value: any, type: string): void {
    if (!value && type !== "mrt_id") return;

    if (type === "fromDate" || type === "toDate") {
      let dateValue: string;
      if (value instanceof Date) {
        dateValue = this.datePipe.transform(value, 'yyyy-MM-dd') ?? value.toISOString().split('T')[0];
      } else if (typeof value === 'string') {
        dateValue = value;
      } else {
        return;
      }

      if (type === "fromDate") {
        this.search_filter.from_date = dateValue;
      } else {
        this.search_filter.to_date = dateValue;
      }
    } else if (type === "mrt_id") {
      this.search_filter.mrt_id = value;
    }

    // Reset pagination when filters change
    this.paginator.page = 0;
    this.filtermodel.page = 1;
    this.getSettlements();
  }

  // Reset filters - matching old-settlement functionality
  onReset(): void {
    const today = new Date().toISOString().split('T')[0];
    this.search_filter.from_date = today;
    this.search_filter.to_date = today;
    this.search_filter.mrt_id = null;

    // Reset pagination when filters reset
    this.paginator.page = 0;
    this.filtermodel.page = 1;
    this.getSettlements();
  }

  // NEW: Proper pagination handler for VMS pagination component
  onPageChange(event: { page: number; pageSize: number }): void {
    // VMS pagination uses 1-based page numbers, backend expects 1-based too
    this.paginator.page = event.page - 1; // For display (0-based)
    this.paginator.pageSize = event.pageSize;
    this.filtermodel.page = event.page; // Backend expects 1-based (page * pagesize - pagesize)
    this.filtermodel.pagesize = event.pageSize;
    this.getSettlements();
  }

  // OLD: Pagination handler - keeping for backward compatibility
  paginate(event: any): void {
    this.paginator.page = event.page;
    this.paginator.pageSize = event.pageSize;
    this.filtermodel.page = event.page + 1; // Convert 0-based to 1-based for backend
    this.filtermodel.pagesize = event.pageSize;
    this.getSettlements();
  }

  // Table event handlers
  rowSelected(event: any): void {
    // Handle row selection if needed
  }

  allRowsSelected(event: any): void {
    // Handle all rows selection if needed
  }

  onEditRule(event: any): void {
    const action = event.option;
    const row = event.row;

    if (action?.label === 'Edit' || action?.icon === 'edit') {
      this.onEdit(row);
    } else if (action?.label === 'View' || action?.icon === 'view') {

      this.onViewDetails(row);
    } else { // NOSONAR

    }
  }

  emitAttribute(event: any): void { // NOSONAR
    // Handle attribute emission if needed
  }

  iconClick(event: any): void {
    // Handle icon click if needed
  }

  onNewSettlement(): void {
    this.selectedSettlementId = null;
    this.selectedSettlementData = null;
    this.currentAction = 'new';
    this.isModalOpen = true;
  }

  onViewDetails(settlement: any): void {
    const settlementId = settlement._id || settlement.id;
    this.selectedSettlementId = settlementId;
    this.selectedSettlementData = settlement;
    this.currentAction = 'view';
    this.isModalOpen = true;
    this.cdr.detectChanges();
  }

  onEdit(settlement: any): void {
    const settlementId = settlement._id || settlement.id;

    // Set modal data and open edit modal
    this.selectedSettlementId = settlementId;
    this.selectedSettlementData = settlement;
    this.currentAction = 'edit';
    this.isModalOpen = true;
    this.cdr.detectChanges();
  }

  onCloseModal(): void {
    this.isModalOpen = false;
    this.isViewModalOpen = false;
    this.selectedSettlementData = null;
    this.selectedSettlementId = null;
    this.currentAction = 'view';
    // Refresh data when modal is closed
    this.getSettlements();
  }

  // Debug method to test modal
  testViewModal(): void {
    this.selectedSettlementId = 'test-id';
    this.selectedSettlementData = {
      _id: 'test-id',
      merchant_name: 'Test Merchant',
      status: 'Unsettled'
    };
    this.currentAction = 'view';
    this.isViewModalOpen = true;
    this.cdr.detectChanges();
  }

  // Getters for template binding
  getModalTitle(): string {
    switch (this.currentAction) {
      case 'new':
        return 'New Settlement';
      case 'edit':
        return 'Edit Settlement';
      case 'view':
        return 'View Settlement Details';
      default:
        return 'Settlement';
    }
  }

  get viewModalTitle(): string {
    return this.currentAction === 'edit' ? 'Edit Settlement' : 'View Settlement';
  }
  get fromDate(): string {
    if (!this.search_filter.from_date) {
      // Initialize with today's date if null
      const today = new Date().toISOString().split('T')[0];
      this.search_filter.from_date = today;
      return today;
    }
    return this.search_filter.from_date;
  }

  set fromDate(value: string | Date) {
    if (value instanceof Date) {
      this.search_filter.from_date = value.toISOString().split('T')[0];
    } else if (typeof value === 'string') {
      this.search_filter.from_date = value;
    }
  }

  get toDate(): string {
    if (!this.search_filter.to_date) {
      // Initialize with today's date if null
      const today = new Date().toISOString().split('T')[0];
      this.search_filter.to_date = today;
      return today;
    }
    return this.search_filter.to_date;
  }

  set toDate(value: string | Date) {
    if (value instanceof Date) {
      this.search_filter.to_date = value.toISOString().split('T')[0];
    } else if (typeof value === 'string') {
      this.search_filter.to_date = value;
    }
  }

  get selectedMerchant(): string {
    return this.search_filter.mrt_id ?? '';
  }

  set selectedMerchant(value: string) {
    this.search_filter.mrt_id = value ?? null;
  }
}


