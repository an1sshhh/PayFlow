import {
  Component,
  inject,
  OnInit,
  OnDestroy,
  ChangeDetectorRef
} from '@angular/core';

import { FormsModule } from '@angular/forms';
import { RouterModule } from '@angular/router';
import { ApiService } from '../shared/services/api.service';
import { environment } from '../../environments/environment';

// VMS Components
import { VmsButtonComponent } from '../shared/components/forms-components/vms-button/vms-button.component';
import { VmsInputComponent } from '../shared/components/forms-components/vms-input/vms-input.component';
import { VmsSelectComponent } from '../shared/components/forms-components/vms-select/vms-select.component';
import { VmsTableComponent, TableRow, TableColumn, ActionOption } from '../shared/components/data-components/vms-table/vms-table.component';
import { VmsModalComponent } from '../shared/components/layout-components/vms-modal/vms-modal.component';
import { VmsPaginationComponent } from '../shared/components/navigation-components/vms-pagination/vms-pagination.component';
import {  FilterList } from '../shared/components/navigation-components/vms-filters/vms-filters.component';
import { VmsToastComponent } from '../shared/components/notification-components/vms-toast/vms-toast.component';

// Local components
import { EditMerchantCardTokenComponent } from './components/edit-merchant-card-token/edit-merchant-card-token.component';
import { SimpleAccessService } from '../shared/services/simpleaccess.service';
import { Subject, takeUntil } from 'rxjs';

// TypeScript interfaces
interface CardToken extends TableRow {
  _id: string;
  payflow_id: string;
  customer_id: string;
  reference_id: string;
  MID: string;
  card_token: string;
  card_token_exp: Date | string;
  card_id?: string;
  is_blocked: boolean | string; // Can be boolean from API or string for display
  is_deleted?: boolean;
  created_at: Date | string;
  updated_at: Date | string;
}

interface CardTokenFilters {
  payflow_id: string;
  customer_id: string;
  reference_id: string;
  MID: string;
  card_token: string;
  is_blocked: any;
}

interface StatusOption {
  id: string;
  itemName: string;
}

interface LogFilters {
  payflow_id: string;
  customer_id: string;
  reference_id: string;
  MID: string;
  card_token: string;
  card_id: string;
}

interface FilterModel {
  model: string;
  filters: any;
  sortby: string;
  page: number;
  pagesize: number;
  sortdirection: number;
  search: string;
  fields: string[];
}

@Component({
  selector: 'app-card-token',
  standalone: true,
  imports: [
    FormsModule,
    RouterModule,
    VmsButtonComponent,
    VmsInputComponent,
    VmsSelectComponent,
    VmsTableComponent,
    VmsModalComponent,
    VmsPaginationComponent,
    EditMerchantCardTokenComponent,
    VmsToastComponent
],
  templateUrl: './merchant-card-token.component.html',
  styleUrl: './merchant-card-token.component.scss'
})
export class MerchantCardTokenComponent implements OnInit, OnDestroy {
  // Access control properties
  canEdit = false;
  canView = false;
  canCreate = false;
  canDelete = false;
  canExport = false;
  componentTitle = 'Masters-Merchant Card Token'; // This should match the component title in your access control system
  access: any[] = []; // Store the access array directly from SimpleAccessService

  private readonly destroy$ = new Subject<void>();

  // Services
  private readonly apiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly simpleAccessService = inject(SimpleAccessService);

  // Environment
  API_URL = environment.apiUrl;

  // Data properties
  items: CardToken[] = [];
  allItems: CardToken[] = [];
  isLoading = false;
  totalRecords = 0;
  totalPages = 0;
  currentPage = 1;

  // Logs properties
  showCardLogs = false;
  logItems: any[] = [];
  totalLogRecords = 0;
  currentLogPage = 1;
  showError = false;
  showDownload = false;

  // Toast properties
  showToast = false;
  toastMessage = "";
  toastType: "success" | "error" | "warning" | "info" = "success";

  // Filter model
  filtermodel: FilterModel = {
    model: "mrt_card_token_details",
    filters: {},
    sortby: "created_at",
    page: 0,
    pagesize: 10,
    sortdirection: -1,
    search: "",
    fields: ["payflow_id", "customer_id", "reference_id", "MID", "card_token", "card_token_exp", "card_id", "is_blocked", "created_at"]
  };

  // Filters
  filters: CardTokenFilters = {
    payflow_id: "",
    customer_id: "",
    reference_id: "",
    MID: "",
    card_token: "",
    is_blocked: { id: '', itemName: 'All' }
  };

  // Log filters
  logsFilter: LogFilters = {
    payflow_id: "",
    customer_id: "",
    reference_id: "",
    MID: "",
    card_token: "",
    card_id: ""
  };

  // Log filter model
  logFilterModel: FilterModel = {
    model: "card_token_audit",
    filters: {},
    sortby: "created_at",
    page: 0,
    pagesize: 10,
    sortdirection: -1,
    search: "",
    fields: ["payflow_id", "customer_id", "reference_id", "MID", "card_token", "card_id", "action", "old_data", "new_data", "created_at", "created_by"]
  };

  // Export functionality
  get filterreport(): string {
    const params = new URLSearchParams();

    if (this.filters.payflow_id) params.append('payflow_id', this.filters.payflow_id);
    if (this.filters.customer_id) params.append('customer_id', this.filters.customer_id);
    if (this.filters.reference_id) params.append('reference_id', this.filters.reference_id);
    if (this.filters.MID) params.append('MID', this.filters.MID);
    if (this.filters.card_token) params.append('card_token', this.filters.card_token);
    if (this.filters.is_blocked && this.filters.is_blocked.id !== '') {
      params.append('is_blocked', this.filters.is_blocked.id);
    }

    return params.toString();
  }

  // Log export functionality
  get logReport(): string {
    const params = new URLSearchParams();

    if (this.logsFilter.payflow_id) params.append('payflow_id', this.logsFilter.payflow_id);
    if (this.logsFilter.customer_id) params.append('customer_id', this.logsFilter.customer_id);
    if (this.logsFilter.reference_id) params.append('reference_id', this.logsFilter.reference_id);
    if (this.logsFilter.MID) params.append('MID', this.logsFilter.MID);
    if (this.logsFilter.card_token) params.append('card_token', this.logsFilter.card_token);
    if (this.logsFilter.card_id) params.append('card_id', this.logsFilter.card_id);

    return params.toString();
  }

  // Modal state
  isEditModalOpen = false;
  selectedTokenId = '';
  selectedTokenData: any = null;
  isEdit = true; // Set based on your access logic

  // Table configuration
  columns: TableColumn[] = [
    { key: 'payflow_id', label: 'PayFlow ID' },
    { key: 'customer_id', label: 'Customer ID' },
    { key: 'reference_id', label: 'Reference ID' },
    { key: 'MID', label: 'MID' },
    { key: 'card_token', label: 'Card Token' },
    { key: 'card_id', label: 'Card ID' },
    { key: 'is_blocked_display', label: 'Status', type: 'badge' },
    { key: 'card_token_exp_display', label: 'Expiry Date' },
    { key: 'created_at_display', label: 'Created At' }
  ];

  tableOptions: ActionOption[] = [
    {
      label: "Edit",
      icon: "edit"
    }
  ];

  // Log table configuration
  logColumns: TableColumn[] = [
    { key: 'payflow_id', label: 'PayFlow ID' },
    { key: 'MID', label: 'MID' },
    { key: 'customer_id', label: 'Customer ID' },
    { key: 'reference_id', label: 'Reference ID' },
    { key: 'card_token', label: 'Card Token' },
    { key: 'card_id', label: 'Card ID' },
    { key: 'action', label: 'Action' },
    { key: 'old_data', label: 'Old Data' },
    { key: 'new_data', label: 'New Data' },
    { key: 'created_at_display', label: 'Created At' },
    { key: 'created_by', label: 'Created By' }
  ];

  // Filter configuration
  filterList: FilterList[] = [];

  // Utility for template
  Math = Math;

  // Status options for the dropdown
  statusOptions = [
    { id: '', itemName: 'All' },
    { id: 'false', itemName: 'Active' },
    { id: 'true', itemName: 'Blocked' }
  ];

  ngOnInit(): void {
    this.initializeAccessControl();
    this.loadFilterOptions();
    // Ensure we start from page 1
    this.currentPage = 1;
    this.filtermodel.page = 0; // 0-based for API
    this.filterdata();
  }

  /**
   * Initialize access control permissions for the merchant card token component
   */
  private initializeAccessControl(): void {
    this.simpleAccessService.getData("Masters", "Merchant Card Token").pipe(takeUntil(this.destroy$)).subscribe(data => {

      if (data?.access) {
        this.access = data.access;


        // Update access control flags based on access array
        this.canView = this.access.includes('View') || this.access.includes('read') || this.access.includes('write');
        this.canEdit = this.access.includes('Edit') || this.access.includes('write');
        this.canCreate = this.access.includes('create') || this.access.includes('add') || this.access.includes('write') || this.access.includes('Edit');
        this.canDelete = this.access.includes('delete') || this.access.includes('remove') || this.access.includes('write');
        this.canExport = this.access.includes('Export') || this.access.includes('export') || this.access.includes('write');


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

  filterdata(): void {
    this.isLoading = true;

    // Build filter object
    this.filtermodel.filters = {};
    if (this.filters.payflow_id !== "") {
      this.filtermodel.filters["payflow_id"] = "/" + this.filters.payflow_id + "/";
    }
    if (this.filters.customer_id !== "") {
      this.filtermodel.filters["customer_id"] = "/" + this.filters.customer_id + "/";
    }
    if (this.filters.reference_id !== "") {
      this.filtermodel.filters["reference_id"] = "/" + this.filters.reference_id + "/";
    }
    if (this.filters.MID !== "") {
      this.filtermodel.filters["MID"] = "/" + this.filters.MID + "/";
    }
    if (this.filters.card_token !== "") {
      this.filtermodel.filters["card_token"] = "/" + this.filters.card_token + "/";
    }
    if (this.filters.is_blocked && this.filters.is_blocked.id !== undefined && this.filters.is_blocked.id !== "") {
      this.filtermodel.filters["is_blocked"] = (this.filters.is_blocked.id === "true");
    }

    // Add search filter
    if (this.filtermodel.search) {
      this.filtermodel.filters["$or"] = [
        { payflow_id: { $regex: this.filtermodel.search, $options: "i" } },
        { customer_id: { $regex: this.filtermodel.search, $options: "i" } },
        { reference_id: { $regex: this.filtermodel.search, $options: "i" } },
        { MID: { $regex: this.filtermodel.search, $options: "i" } },
        { card_token: { $regex: this.filtermodel.search, $options: "i" } }
      ];
    }

    // Always filter out deleted records
    this.filtermodel.filters["is_deleted"] = false;


    this.apiService.post(`${this.API_URL}/base/filter`, this.filtermodel).subscribe({
      next: (response: any) => {
        this.isLoading = false;

        if (response.status && response.data && response.pagination) {
          const responseData = response.data.items || [];
          this.allItems = responseData.map((item: any) => ({
            ...item,
            id: item._id, // Map _id to id for the table
            is_blocked_display: item.is_blocked ? "Blocked" : "Active", // For display only
            card_token_exp_display: item.card_token_exp ? new Date(item.card_token_exp).toLocaleDateString() : 'N/A',
            created_at_display: item.created_at ? new Date(item.created_at).toLocaleDateString() : 'N/A',
            // Keep original values for editing
            is_blocked: item.is_blocked, // Keep original boolean
            card_token_exp: item.card_token_exp,
            created_at: item.created_at
          }));
          this.items = [...this.allItems];

          this.totalRecords = response.pagination.totalItems || 0;
          this.totalPages = response.pagination.totalPages || 0;
          // Don't override currentPage from API response, keep the one we set
          // this.currentPage = (response.pagination.currentPage || 0) + 1; // Convert to 1-based for display
        } else {
          this.allItems = [];
          this.items = [];
          this.totalRecords = 0;
          this.totalPages = 0;
          this.currentPage = 1;
        }

        this.cdr.detectChanges();
      },
      error: (error: any) => {
        console.error('Error fetching card tokens:', error);
        this.showErrorToast('Failed to load card tokens data');
        this.isLoading = false;
        this.allItems = [];
        this.items = [];
        this.totalRecords = 0;
        this.cdr.detectChanges();
      }
    });
  }

  loadFilterOptions(): void {
    this.filterList = [
      {
        label: "Status",
        key: "is_blocked",
        icon: "info_black.svg",
        config: {
          type: "select",
          get: "itemName",
          enableSearch: true,
          isMulti: false,
        },
        data: [
          { id: 1, itemName: "Active" },
          { id: 2, itemName: "Blocked" },
        ],
      },
    ];
  }

  onApplyFilter(filterData: any): void {
    this.filtermodel.page = 0; // Reset to first page
    this.currentPage = 1; // Reset display page

    // Handle different filter properties from the filter component
    if (filterData.is_blocked) {
      this.filters.is_blocked = filterData.is_blocked;
    } else {
      this.filters.is_blocked = { id: '', itemName: 'All' };
    }

    this.filterdata();
  }

  onPageChange(event: { page: number, pageSize: number }): void {

    this.currentPage = event.page; // Set current page first
    this.filtermodel.page = event.page; // Convert to 0-based for API
    this.filtermodel.pagesize = event.pageSize;
    this.filterdata();
  }

  onSearch(event: Event): void {
    const query = (event.target as HTMLInputElement).value.toLowerCase();
    this.filtermodel.search = query;
    this.filtermodel.page = 0; // Reset to first page
    this.currentPage = 1; // Reset display page
    this.filterdata();
  }

  onActionClicked(event: { option: ActionOption; row: CardToken }): void {
    // Check if event and option exist
    if (!event?.option) {
      console.error('Invalid action event:', event);
      return;
    }

    const option = event.option;
    if (option.label === 'Edit') {
      this.edit(event.row._id, event.row);
    } else if (option.label === 'Block/Unblock') {
      this.toggleBlockStatus(event.row._id, event.row);
    }
  }

  edit(id: string, data?: any): void {
    // Check edit access before allowing card token editing
    if (!this.canEdit) {
      this.showErrorToast('You do not have permission to edit merchant card tokens. Please contact your administrator for access.');
      return;
    }
    this.selectedTokenId = id;
    this.selectedTokenData = data || null;
    this.isEditModalOpen = true;
  }

  onEditModalClose(): void {
    this.isEditModalOpen = false;
    this.selectedTokenId = '';
    this.selectedTokenData = null;
  }

  onTokenUpdated(response: any): void {
    if (response.status) {
      this.showSuccessToast(response.message || 'Card token updated successfully');
    } else {
      this.showErrorToast(response.message || 'Failed to update card token');
    }
    this.filterdata();
    this.onEditModalClose();
  }

  toggleBlockStatus(tokenId: string, tokenData: any): void {
    // Check edit access before allowing status change
    if (!this.canEdit) {
      this.showErrorToast('You do not have permission to change card token status. Please contact your administrator for access.');
      return;
    }
    // Now we have the original boolean value preserved
    const newStatus = !tokenData.is_blocked;
    const updateData = {
      id: tokenId,
      is_blocked: newStatus
    };

    this.apiService.put(`${this.API_URL}/base/update/card_token_details/${tokenId}`, updateData).subscribe({
      next: (response: any) => {
        this.showSuccessToast(`Card token ${newStatus ? 'blocked' : 'unblocked'} successfully`);
        this.filterdata(); // Refresh the list
      },
      error: (error: any) => {
        this.showErrorToast('Failed to update card token status');
        console.error('Error updating card token status:', error);
      }
    });
  }

  add_new(): void {
    // Check create access before allowing new card token creation
    if (!this.canCreate) {
      this.showErrorToast('You do not have permission to create new merchant card tokens. Please contact your administrator for access.');
      return;
    }
    this.edit('');
  }

  reset_filters(): void {
    this.filters = {
      payflow_id: "",
      customer_id: "",
      reference_id: "",
      MID: "",
      card_token: "",
      is_blocked: { id: '', itemName: 'All' }
    };
    this.filtermodel.search = "";
    this.filtermodel.page = 0; // Reset to first page
    this.currentPage = 1; // Reset display page
    this.filterdata();
  }

  exportToCSV(): void {
    // Check export access before allowing CSV export
    if (!this.canExport) {
      this.showErrorToast('You do not have permission to export data. Please contact your administrator for access.');
      return;
    }
    const exportUrl = `${this.API_URL}/base/cardtokenreport?${this.filterreport}`;
    window.open(exportUrl, '_blank');
  }

  exportLogsToCSV(): void {
    // Check export access before allowing logs CSV export
    if (!this.canExport) {
      this.showErrorToast('You do not have permission to export logs. Please contact your administrator for access.');
      return;
    }
    const exportUrl = `${this.API_URL}/base/getCardTokenLogs?${this.logReport}`;
    window.open(exportUrl, '_blank');
  }

  sort(event: any): void {
    this.filtermodel.sortby = event;
    this.filterdata();
  }

  paginate(event: any): void {
    this.filtermodel.page = event.page;
    this.filtermodel.pagesize = event.pageSize;
    this.filterdata();
  }

  // Logs functionality
  showLogs(): void {
    this.showCardLogs = !this.showCardLogs;
    if (this.showCardLogs) {
      // Reset log pagination when showing logs
      this.currentLogPage = 1;
      this.logFilterModel.page = 0;
      this.cardLogsFilter();
    }
  }

  cardLogsFilter(): void {
    this.isLoading = true;
    this.showError = false;
    this.showDownload = false;

    // Build log filter object
    this.logFilterModel.filters = {};
    if (this.logsFilter.payflow_id !== "") {
      this.logFilterModel.filters["payflow_id"] = "/" + this.logsFilter.payflow_id + "/";
    }
    if (this.logsFilter.customer_id !== "") {
      this.logFilterModel.filters["customer_id"] = "/" + this.logsFilter.customer_id + "/";
    }
    if (this.logsFilter.reference_id !== "") {
      this.logFilterModel.filters["reference_id"] = "/" + this.logsFilter.reference_id + "/";
    }
    if (this.logsFilter.MID !== "") {
      this.logFilterModel.filters["MID"] = "/" + this.logsFilter.MID + "/";
    }
    if (this.logsFilter.card_token !== "") {
      this.logFilterModel.filters["card_token"] = "/" + this.logsFilter.card_token + "/";
    }
    if (this.logsFilter.card_id !== "") {
      this.logFilterModel.filters["card_id"] = "/" + this.logsFilter.card_id + "/";
    }


    this.apiService.post(`${this.API_URL}/base/filter`, this.logFilterModel).subscribe({
      next: (response: any) => {
        this.isLoading = false;

        if (response?.status && response?.data?.items) {
          this.logItems = response.data.items.map((item: any) => ({
            ...item,
           created_at_display: item.created_at ? new Date(item.created_at).toLocaleDateString() : 'N/A',
            old_data: item.old_data ? JSON.stringify(item.old_data) : 'N/A',
            new_data: item.new_data ? JSON.stringify(item.new_data) : 'N/A'
          }));

          this.totalLogRecords = response.pagination?.totalItems || 0;
          // Don't override currentLogPage from API response, keep the one we set
          // this.currentLogPage = (response.pagination?.currentPage || 0) + 1; // Convert to 1-based for display
          this.showDownload = this.logItems.length > 0;
          // The empty page returned by the API still has status:true + data.items:[],
          // so without this the grid area would render blank instead of the
          // "No Log Data Found" empty state (e.g. after a card token search).
          this.showError = this.logItems.length === 0;
        } else {
          this.logItems = [];
          this.totalLogRecords = 0;
          this.currentLogPage = 1;
          this.showError = true;
        }

        this.cdr.detectChanges();
      },
      error: (error: any) => {
        console.error('Error fetching card token logs:', error);
        this.isLoading = false;
        this.logItems = [];
        this.totalLogRecords = 0;
        this.showError = true;
        this.cdr.detectChanges();
      }
    });
  }

  reset_logs_filters(): void {
    this.logsFilter = {
      payflow_id: "",
      customer_id: "",
      reference_id: "",
      MID: "",
      card_token: "",
      card_id: ""
    };
    this.logFilterModel.page = 0; // Reset to first page
    this.currentLogPage = 1; // Reset display page
    this.cardLogsFilter();
  }

  onLogPageChange(event: { page: number, pageSize: number }): void {

    this.currentLogPage = event.page; // Set current page first
    this.logFilterModel.page = event.page; // Convert to 0-based for API
    this.logFilterModel.pagesize = event.pageSize;
    this.cardLogsFilter();
  }

  // Toast methods
  private showSuccessToast(message: string): void {
    this.showToast = false; // Reset first

    // Use setTimeout to ensure proper rendering
    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = "success";
      this.showToast = true;
      this.cdr.markForCheck();
      this.cdr.detectChanges();
    }, 10);
  }

  private showErrorToast(message: string): void {
    this.showToast = false; // Reset first

    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = "error";
      this.showToast = true;
      this.cdr.markForCheck();
      this.cdr.detectChanges();
    }, 10);
  }

  onToastClosed(): void {
    this.showToast = false;
    this.cdr.detectChanges();
  }

  /**
   * Handle status selection change from vms-select component
   */
  onStatusSelectionChange(selectedOption: any): void {
    this.filters.is_blocked = selectedOption || { id: '', itemName: 'All' };

    // Reset to first page when filter changes
    this.filtermodel.page = 0;
    this.currentPage = 1;

    // Apply the filter immediately
    this.filterdata();
  }
}


