import { Component, OnInit, OnDestroy, inject, ChangeDetectorRef, viewChild } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';
import { RouterModule } from '@angular/router';

// VMS Components
import { VmsButtonComponent } from '../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsTableComponent, TableColumn, ActionOption } from '../../shared/components/data-components/vms-table/vms-table.component';
import { VmsPaginationComponent } from '../../shared/components/navigation-components/vms-pagination/vms-pagination.component';
import { VmsFiltersComponent, FilterList } from '../../shared/components/navigation-components/vms-filters/vms-filters.component';
import { VmsModalComponent } from '../../shared/components/layout-components/vms-modal/vms-modal.component';

// Custom Components
import { SettlementViewComponent } from './components/settlement-view/settlement-view.component';
import { SettlementSearchComponent } from './components/settlement-search/settlement-search.component';

// Services
import { ApiService } from '../../shared/services/api.service';
import { environment } from '../../../environments/environment';
import { Subject, takeUntil } from 'rxjs';
import { SimpleAccessService } from '../../shared/services/simpleaccess.service';

interface Settlement {
  _id: string;
  display_from_date: string;
  display_to_date: string;
  settlement_currency: string;
  total_net_amount: number;
  merchant: {
    name: string;
    _id: string;
  };
  merchant_id: {
    name: string;
  };
  status: string;
  utr_id?: string;
}

interface Merchant {
  _id: string;
  name: string;
}

@Component({
  selector: 'app-settlements',
  standalone: true,
  imports: [
    FormsModule,
    ReactiveFormsModule,
    RouterModule,
    VmsButtonComponent,
    VmsTableComponent,
    VmsPaginationComponent,
    VmsFiltersComponent,
    VmsModalComponent,
    SettlementViewComponent,
    SettlementSearchComponent
],
  templateUrl: './settlements.component.html',
  styleUrl: './settlements.component.scss',
  providers: [DatePipe]
})
export class SettlementsComponent implements OnInit, OnDestroy {

  private readonly apiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly datePipe = inject(DatePipe);

  readonly settlementViewComponent = viewChild.required(SettlementViewComponent);

  // Active tab management
  activeTabId = 1; // 1 = Unsettled, 2 = Settled

  // Filter model
  search_filter = {
    from_date: this.datePipe.transform(new Date(), 'yyyy-MM-dd'),
    to_date: this.datePipe.transform(new Date(), 'yyyy-MM-dd'),
    mrt_id: ''
  };

  // Data arrays
  merchants: Merchant[] = [];
  settlementList: Settlement[] = [];
  // Precomputed table rows (settlementList + display-formatted fields).
  // Rebuilt only when settlementList changes, so the template binds a stable
  // reference instead of calling getTableData() every CD cycle.
  tableData: any[] = [];

  // Loading and pagination
  isLoading = true;
  manage = true; // User permission

  // VMS Pagination properties
  totalRecords = 0;
  totalPages = 0;
  currentPage = 1;
  pageSize = 10;
  Math = Math;

  paginator = {
    page: 0,
    pageSize: 10,
    total: 100
  };

  // Modal state
  settlementViewModalOpen = false;
  selectedSettlementId = '';
  selectedMerchantName = '';
  settlementViewAction = 'view';

  // Settlement Search Modal state
  settlementSearchModalOpen = false;

  // API URL
  API_URL = environment.apiUrl;

  // VMS Filters configuration
  filterList: FilterList[] = [];

  // Table configuration for unsettled transactions
  unsettledTableColumns: TableColumn[] = [
    { key: '_id', label: 'Settlement ID', width: '150px' },
    { key: 'display_from_date', label: 'From Date', type: 'date', width: '120px' },
    { key: 'display_to_date', label: 'To Date', type: 'date', width: '120px' },
    { key: 'settlement_currency', label: 'Settlement Currency', width: '140px' },
    { key: 'total_net_amount', label: 'Total Net Amount', width: '150px' },
    { key: 'merchant.name', label: 'Merchant Name', width: '180px' },
    { key: 'status', label: 'Status', type: 'badge', width: '120px' }
  ];

  // Table configuration for settled transactions
  settledTableColumns: TableColumn[] = [
    { key: '_id', label: 'Settlement ID', width: '150px' },
    { key: 'display_from_date', label: 'From Date', type: 'date', width: '120px' },
    { key: 'display_to_date', label: 'To Date', type: 'date', width: '120px' },
    { key: 'settlement_currency', label: 'Settlement Currency', width: '140px' },
    { key: 'total_net_amount', label: 'Total Net Amount', width: '150px' },
    { key: 'merchant.name', label: 'Merchant Name', width: '180px' },
    { key: 'status', label: 'Status', type: 'badge', width: '120px' },
    { key: 'utr_id', label: 'UTR ID', width: '150px' }
  ];

  // Action options for VMS table
  unsettledTableOptions: ActionOption[] = [
    { label: 'Edit', icon: 'edit' },
    { label: 'View', icon: 'eye' }
  ];

  settledTableOptions: ActionOption[] = [
    { label: 'View', icon: 'eye' }
  ];

  // Currently active columns/options for the active tab. Rebuilt only when
  // activeTabId changes (see setActiveTab), so the template binds stable
  // references instead of calling getTableColumns()/getTableOptions() every
  // CD cycle.
  tableColumns: TableColumn[] = this.unsettledTableColumns;
  tableOptions: ActionOption[] = this.unsettledTableOptions;

  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  editAccess: boolean = false;

  constructor() {
    // Load merchants data
    this.loadMerchants();
    this.initializeFilters();
  }

  ngOnInit(): void {
    this.loadSettlements();
    this.simpleAccessService.getData("Reports", "Settlements").pipe(takeUntil(this.destroy$)).subscribe(data => {

      if (data?.access?.includes("Edit")) {
        this.editAccess = true;
      }
    });
  }

  ngOnDestroy(): void { //NOSONAR
    // No subscriptions to clean up currently
  }

  // VMS Select Options for merchants
  get merchantOptions() {
    return [
      { id: '', itemName: 'All Merchants' },
      ...this.merchants.map(mrt => ({ id: mrt._id, itemName: mrt.name }))
    ];
  }

  // Tab management methods
  setActiveTab(tabId: number): void {
    this.activeTabId = tabId;
    this.buildTableConfig();
    this.loadSettlements();
  }

  getActiveTabCSSClass(tabId: number): string {
    return this.activeTabId === tabId ? 'active' : '';
  }

  // Load merchants data
  loadMerchants(): void {
    this.apiService.post(`${this.API_URL}/base/list`, {
      model: 'merchant',
      fields: ['name', '_id']
    }).subscribe({
      next: (data: any) => {
        this.merchants = data.data.items || [];
        this.updateMerchantFilterData(); // Update VMS filter data
        this.cdr.detectChanges();
      },
      error: (err) => console.error('Error loading merchants:', err)
    });
  }

  // Load settlements data based on active tab
  loadSettlements(): void {
    this.isLoading = true;

    const endpoint = {
      status: this.activeTabId === 1 ? 'Unsettled' : 'Settled',
      page: this.currentPage,
      pagesize: this.pageSize
    };
    const filters = this.buildFilterQuery();

    this.apiService.post(`${this.API_URL}/base/settlement?${filters}`, endpoint).subscribe({
      next: (data: any) => {

        this.settlementList = data.items || [];
        this.totalRecords = data.total || 0;
        this.totalPages = Math.ceil(this.totalRecords / this.pageSize);
        this.currentPage = data.currentPage || this.currentPage;
        this.paginator.total = data.total || 0;
        this.buildTableData();
        this.isLoading = false;
        this.cdr.detectChanges();
      },
      error: (err) => {
        console.error('Error loading settlements:', err);
        this.isLoading = false;
        this.cdr.detectChanges();
      }
    });
  }

  // Build filter query string
  buildFilterQuery(): string {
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
    return filter;
  }

  // Filter change handler
  onChange(value: any, type: string): void {
    if (type === 'from_date') {
      this.search_filter.from_date = this.datePipe.transform(value, 'yyyy-MM-dd');
    } else if (type === 'to_date') {
      this.search_filter.to_date = this.datePipe.transform(value, 'yyyy-MM-dd');
    } else {
      this.search_filter[type as keyof typeof this.search_filter] = value;
    }

    // Reset to first page when filters change
    this.currentPage = 1;
    this.loadSettlements();
  }

  // Reset filters
  reset_filters(): void {
    this.search_filter = {
      from_date: this.datePipe.transform(new Date(), 'yyyy-MM-dd'),
      to_date: this.datePipe.transform(new Date(), 'yyyy-MM-dd'),
      mrt_id: ''
    };

    // Reset pagination
    this.currentPage = 1;
    this.totalRecords = 0;
    this.totalPages = 0;

    this.paginator = {
      page: 0,
      pageSize: 10,
      total: 100
    };

    // Reinitialize filter list to clear VMS filters
    this.initializeFilters();
    this.updateMerchantFilterData();

    this.loadSettlements();
  }

  // Create new settlement
  newSettlements(): void {
    // Navigate to settlement creation or open modal

    // Implementation depends on your routing/modal structure
  }

  // View settlement details - Updated to support modal
  view(settlementId: string, merchantName: string, mode: string = 'view'): void {


    this.selectedSettlementId = settlementId;
    this.selectedMerchantName = merchantName;
    this.settlementViewAction = mode;
    this.settlementViewModalOpen = true;

    // Use setTimeout to ensure the component is available after modal state change
    setTimeout(() => {
      const settlementViewComponent = this.settlementViewComponent();
      if (settlementViewComponent) {
        settlementViewComponent.openModal(settlementId, merchantName, mode);
      }
    }, 100);
  }

  // Handle settlement view modal closed
  onSettlementViewModalClosed(): void {
    this.settlementViewModalOpen = false;
    this.selectedSettlementId = '';
    this.selectedMerchantName = '';
    this.settlementViewAction = 'view';
  }

  // Handle settlement updated
  onSettlementUpdated(): void {
    // Refresh the settlements list after an update
    this.loadSettlements();
    this.onSettlementViewModalClosed();
  }

  // Settlement Search Modal Methods
  openSettlementSearch(): void {
    this.settlementSearchModalOpen = true;
  }

  closeSettlementSearchModal(): void {
    this.settlementSearchModalOpen = false;
  }

  onSettlementSearchModalClosed(): void {
    this.closeSettlementSearchModal();
  }

  onSettlementCreated(): void {
    this.closeSettlementSearchModal();
    // Refresh the settlements list
    this.loadSettlements();
  }

  // VMS Pagination handler - following card-token pattern
  onPageChange(event: any): void {
    const page = typeof event === 'number' ? event : event.page;
    this.currentPage = page;
    this.loadSettlements();
  }

  // Legacy pagination handler for backward compatibility
  paginate(event: { page: number; pageSize: number }): void {
    this.paginator.page = event.page - 1; // Convert to 0-based indexing
    this.paginator.pageSize = event.pageSize;
    this.onPageChange(event.page);
  }

  // Handle VMS table actions
  onActionClicked(event: { option: ActionOption; row: any }): void {
    const { option, row } = event;

    if (option.label === 'View') {
      this.view(row._id, row.merchant?.name || row.merchant_id?.name);
    } else if (option.label === 'Edit') {
      this.view(row._id, row.merchant?.name || row.merchant_id?.name, 'edit');
    }
  }

  // Transform data for VMS table
  // Rebuild the precomputed table rows. Call whenever settlementList changes.
  private buildTableData(): void {
    this.tableData = this.settlementList.map(settlement => ({
      ...settlement,
      // Ensure proper merchant name display
      'merchant.name': settlement.merchant?.name || settlement.merchant_id?.name || 'N/A',
      // Format currency display
      settlement_currency: settlement.settlement_currency || 'NA',
      total_net_amount: settlement.total_net_amount || 'NA'
    }));
  }

  // Rebuild the precomputed table columns/options for the active tab. Call
  // whenever activeTabId changes.
  private buildTableConfig(): void {
    this.tableColumns = this.activeTabId === 1 ? this.unsettledTableColumns : this.settledTableColumns;
    this.tableOptions = this.activeTabId === 1 ? this.unsettledTableOptions : this.settledTableOptions;
  }

  // TrackBy function for performance optimization
  trackBySettlementId(index: number, settlement: Settlement): string {
    return settlement._id;
  }

  // Initialize VMS filters
  initializeFilters(): void {
    this.filterList = [
      {
        label: 'Date Range',
        key: 'date_range',
        config: { type: 'date' },
        data: []
      },
      {
        label: 'Merchant',
        key: 'mrt_id',
        config: { type: 'select', enableSearch: true, isMulti: false },
        data: []
      }
    ];
  }  // Handle filter changes from VMS filters
  onFilterChange(filterValues: any): void {
    // Handle date range filter
    if (filterValues.date_range && filterValues.date_range.start && filterValues.date_range.end) { // NOSONAR
      // Convert date format from DD/MM/YYYY to YYYY-MM-DD if needed
      const convertDateFormat = (dateString: string): string => {
        if (dateString.includes('/')) {
          const [day, month, year] = dateString.split('/');
          return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
        }
        return dateString; // Return as-is if already in correct format
      };

      this.search_filter.from_date = this.datePipe.transform(
        convertDateFormat(filterValues.date_range.start),
        'yyyy-MM-dd'
      );
      this.search_filter.to_date = this.datePipe.transform(
        convertDateFormat(filterValues.date_range.end),
        'yyyy-MM-dd'
      );
    }

    // Handle merchant filter
    if (filterValues.mrt_id !== undefined) {
      this.search_filter.mrt_id = filterValues.mrt_id;
    }

    // Reset pagination and reload data
    this.currentPage = 1;
    this.paginator.page = 0;
    this.loadSettlements();
  }

  // Update merchant filter data when merchants are loaded
  updateMerchantFilterData(): void {
    const merchantFilter = this.filterList.find(filter => filter.key === 'mrt_id');
    if (merchantFilter) {
      merchantFilter.data = [
        { id: 0, itemName: 'All Merchants' },
        ...this.merchants.map(mrt => ({ id: mrt._id as any, itemName: mrt.name }))
      ];
    }
  }
}
