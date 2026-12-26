import { SortColumn} from './../../../shared/components/navigation-components/vms-sort-by/vms-sort-by.component';
import { Component, OnInit, OnDestroy, inject, ChangeDetectorRef, input, viewChild } from '@angular/core';

import { RouterModule, Router } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { UserService, User } from '../../../shared/services/user.service';
import { ApiService } from "./../../../shared/services/api.service";
import { environment } from "../../../../environments/environment";
import { VmsButtonComponent } from '../../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsTableComponent, TableColumn, ActionOption } from '../../../shared/components/data-components/vms-table/vms-table.component';
import { VmsModalComponent } from '../../../shared/components/layout-components/vms-modal/vms-modal.component';
import { VmsInputComponent } from '../../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsSelectComponent } from '../../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsPaginationComponent } from '../../../shared/components/navigation-components/vms-pagination/vms-pagination.component';
import { CommonEditComponent, EntityConfig } from '../../../shared/components/common-edit/common-edit.component';
import { PaymentMethodConfigService } from '../../../shared/services/payment-method-config.service';
import { VmsToastComponent } from '../../../shared/components/notification-components/vms-toast/vms-toast.component';
import { SimpleAccessService } from '../../../shared/services/simpleaccess.service';
import { Subject, takeUntil } from 'rxjs';

interface FilterModel {
  model: string;
  filters: Record<string, unknown>;
  sortby: string;
  page: number;
  pagesize: number;
  sortdirection: number;
  fields: string[];
  search?: string;
}

interface FilterValues {
  code: string;
  name: string;
  status: string | { id: string; itemName: string };
}



@Component({
  selector: 'app-wallets',
  standalone: true,
  imports: [RouterModule, FormsModule, VmsButtonComponent, VmsTableComponent, VmsModalComponent, VmsInputComponent, VmsSelectComponent, VmsPaginationComponent, CommonEditComponent, VmsToastComponent],
  templateUrl: './wallets.component.html',
  styleUrl: './wallets.component.scss'
})
export class WalletsComponent implements OnInit, OnDestroy {
  readonly type = input('');

  // Constants
  private readonly DEFAULT_PAGE_SIZE = 10;
  private readonly STATUS_ACTIVE = 'Active';
  private readonly STATUS_INACTIVE = 'Inactive';
  private readonly BADGE_COLOR_GREEN = 'green';
  private readonly BADGE_COLOR_RED = 'red';
  readonly commonEditComponent = viewChild.required<CommonEditComponent>('commonEdit');
  // Access control properties
  canEdit = false;
  canView = false;
  canCreate = false;
  canDelete = false;
  access: string[] = []; // Store the access array directly from SimpleAccessService

  private readonly destroy$ = new Subject<void>();

  // VMS Pagination properties - following credit-card pattern
  totalRecords = 0;
  totalPages = 0;
  currentPage = 1;

  users: User[] = [];
  filteredUsers: User[] = [];
  isLoading = false;
  openDropdownId: string | null = null;
  columns1: TableColumn[] = [
    { key: 'code', label: 'Code' },
    { key: 'name',label: 'Name' },
    { 
      key: 'imageUrl', // Using processed imageUrl instead of raw image field
      label: 'Image', 
      type: 'img'
    },
    { 
      key: 'displayStatus', // Using displayStatus for table display
      label: 'Status', 
      type: 'badge',
      badgeMapping: {
        colors: {
          'Active': 'green',
          'Inactive': 'red'
        }
      }
    }    
  ];

  walletTableOptions: ActionOption[] = [
    { label: 'Edit', icon: 'edit' }
  ];

  private readonly ApiService = inject(ApiService);
  private readonly router: Router = inject(Router);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly configService = inject(PaymentMethodConfigService);
  private readonly simpleAccessService = inject(SimpleAccessService);

  filtermodel: FilterModel = this.createInitialFilterModel();

  filters: FilterValues = {
    code: '',
    name: '',
    status: '' as string | { id: string; itemName: string }
  };

  items: CardItem[] = [];
  paginator = {
    page: 0,
    pageSize: this.DEFAULT_PAGE_SIZE,
    total: 0
  };
  initdone = false;
  isEdit = false;
  Math = Math;

  reset_filters(): void {
    this.filters = {
      code: '',
      name: '',
      status: ''
    };

    this.resetPagination();
    this.filterdata();
  }

  /**
   * Reset pagination to initial state
   */
  private resetPagination(): void {
    this.currentPage = 1;
    this.totalRecords = 0;
    this.totalPages = 0;
  }

  // Edit modal properties
  isEditModalOpen = false;
  selectedWalletId = '';
  selectedWalletData: Record<string, unknown> | null = null;
  editConfig!: EntityConfig;

  // Toast properties
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'info';

  /**
   * Show error toast message
   */
  showErrorToast(message: string): void {
    this.toastMessage = message;
    this.toastType = 'error';
    this.showToast = true;
  }

  // Filter options - unused legacy properties kept for compatibility
  // statusOptions: unknown[] = [];
  // roleOptions: unknown[] = [];
  // filterList: unknown = [];
  // Filter values
  private _selectedStatus = 'all';
  private _selectedRole = 'all';
  searchQuery = '';
  // userData: User[] = [];
  API_URL = environment.apiUrl;

  get selectedStatus() {
    return this._selectedStatus;
  }

  set selectedStatus(value: string) {
    this._selectedStatus = value;
    this.applyFilters();
  }

  get selectedRole() {
    return this._selectedRole;
  }

  set selectedRole(value: string) {
    this._selectedRole = value;
    this.applyFilters();
  }

  // VMS Table configuration
  tableColumns: TableColumn[] = [
    {
      key: 'name',
      label: 'Member Name',
      width: '200px',
      descp_key: 'memberInfo',
      descp_type: 'text'
    },
    { key: 'email', label: 'Email Id', width: '250px' },
    { key: 'role', label: 'Role', width: '120px' },
    { key: 'status', label: 'Status', width: '150px', type: 'badge' }
  ];

  tableOptions: ActionOption[] = [
    { label: 'View', route: '/users/view/:id', binding: ['id'], icon: 'view' },
    { label: 'Edit', route: '/users/edit/:id', binding: ['id'], icon: 'edit' },
    { label: 'Delete', route: '/users/delete/:id', binding: ['id'], icon: 'trash' }
  ];

  sortColumns: SortColumn[] = [
    { key: 'memberSince', label: 'Member Since', type: 'date' },
    { key: 'availablePoints', label: 'Available Points', type: 'number' },
    { key: 'name', label: 'Customer Name', type: 'string' }
  ];


  private readonly userService = inject(UserService);

  /**
   * Create wallet table columns configuration
   */
  private createWalletColumns(): TableColumn[] {
    return [
      { key: 'code', label: 'Code' },
      { key: 'name', label: 'Name' },
      {
        key: 'imageUrl',
        label: 'Image',
        type: 'img'
      },
      {
        key: 'status',
        label: 'Status',
        type: 'badge',
        badgeMapping: {
          colors: {
            [this.STATUS_ACTIVE]: this.BADGE_COLOR_GREEN,
            [this.STATUS_INACTIVE]: this.BADGE_COLOR_RED,
            true: this.BADGE_COLOR_GREEN,
            false: this.BADGE_COLOR_RED
          }
        }
      }
    ];
  }

  /**
   * Create initial filter model configuration
   */
  private createInitialFilterModel(): FilterModel {
    return {
      model: 'wallets',
      filters: {},
      sortby: 'updatedAt',
      page: 0,
      pagesize: this.DEFAULT_PAGE_SIZE,
      sortdirection: -1,
      fields: ['code', 'name', 'status', 'image', '_id'],
      search: ''
    };
  }

  ngOnInit(): void {
    this.initializeAccessControl();
    this.editConfig = this.configService.getWalletsConfig();
    this.filterdata();
  }

  /**
   * Initialize access control permissions for the wallets component
   */
  private initializeAccessControl(): void {
    this.simpleAccessService.getData("Masters", "Payment Methods").pipe(takeUntil(this.destroy$)).subscribe(data => {
      this.access = data?.access ?? [];
      this.updateAccessFlags();
    });
  }

  /**
   * Update access control flags based on the access array
   */
  private updateAccessFlags(): void {
    const hasAccess = (permissions: string[]) => permissions.some(p => this.access.includes(p));

    this.canView = hasAccess(['View', 'read', 'write']);
    this.canEdit = hasAccess(['Edit', 'write']);
    this.canCreate = hasAccess(['create', 'add', 'write', 'Edit']);
    this.canDelete = hasAccess(['delete', 'remove', 'write']);
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  /**
   * Process raw wallet items to add proper image URLs following the old pattern
   */
  private processItemsWithImageUrls(rawItems: any[]): any[] {
    return rawItems.map(item => {
      const timestamp = new Date().getTime(); // Cache-busting timestamp
      return {
        ...item,
        // Add processed imageUrl based on the old pattern: {{API_URL}}/base/get/image/preview/wallets/image/{{customer._id}}
        imageUrl: item.image && item._id 
          ? `${this.API_URL}/base/get/image/preview/wallets/image/${item._id}?t=${timestamp}`
          : './assets/vms_images/bank.svg', // Fallback image
        // Keep original boolean status for editing
        status: item.status,
        // Add displayStatus for table display
        displayStatus: item.status === true ? 'Active' : 'Inactive',
        id: item._id || item.id, // Ensure id is present for VMS table
      };
    });
  }

  filterdata() {
    this.isLoading = true;
    this.filtermodel.filters = this.buildFilters();
    this.filtermodel.page = this.currentPage;
    this.filtermodel.pagesize = this.paginator.pageSize;

    this.ApiService.post(
      this.API_URL + "/base/filter",
      this.filtermodel
    ).subscribe({
      next: (res) => {
        this.handleFilterResponse(res as unknown as Record<string, unknown>);
      },
      error: (err) => {
        this.handleFilterError(err);
      },
      complete: () => {
        this.completeFilterRequest();
      },
    });
  }

  /**
   * Handle filter request error
   */
  private handleFilterError(err: unknown): void {
    console.error('Error fetching wallets:', err);
    this.isLoading = false;
    this.cdr.detectChanges();
  }

  /**
   * Complete filter request
   */
  private completeFilterRequest(): void {
    this.isLoading = false;
    this.cdr.detectChanges();
  }

  /**
   * Build filters object from current filter values
   */
  private buildFilters(): Record<string, unknown> {
    const filters: Record<string, unknown> = {};

    this.addCodeFilter(filters);
    this.addNameFilter(filters);
    this.addStatusFilter(filters);
    this.addSearchFilter(filters);

    return filters;
  }

  /**
   * Add code filter if present
   */
  private addCodeFilter(filters: Record<string, unknown>): void {
    if (this.filters.code) {
      filters["code"] = "/" + this.filters.code + "/";
    }
  }

  /**
   * Add name filter if present
   */
  private addNameFilter(filters: Record<string, unknown>): void {
    if (this.filters.name) {
      filters["name"] = "/" + this.filters.name + "/";
    }
  }

  /**
   * Add status filter if present
   */
  private addStatusFilter(filters: Record<string, unknown>): void {
    if (this.filters.status && this.filters.status !== "" && this.filters.status !== null) {
      if (typeof this.filters.status === 'object' && this.filters.status.id !== undefined) {
        if (this.filters.status.id !== '') {
          filters["status"] = this.filters.status.id === "true";
        }
      } else {
        filters["status"] = this.filters.status === "true";
      }
    }
  }

  /**
   * Add search filter if present
   */
  private addSearchFilter(filters: Record<string, unknown>): void {
    if (this.filtermodel.search) {
      filters["$or"] = [
        { name: { $regex: this.filtermodel.search, $options: "i" } },
        { code: { $regex: this.filtermodel.search, $options: "i" } },
      ];
    }
  }

  /**
   * Handle the response from filter API
   */
  private handleFilterResponse(res: Record<string, unknown>): void {
    const responseData = this.extractResponseData(res);
    const rawItems = this.extractRawItems(responseData);

    this.items = this.processItemsWithImageUrls(rawItems);
    this.updatePaginationFromResponse(res, responseData);

    this.initdone = true;
    this.isLoading = false;
    this.cdr.detectChanges();
  }

  /**
   * Extract response data from API response
   */
  private extractResponseData(res: Record<string, unknown>): Record<string, unknown> {
    return (res['data'] ?? res) as Record<string, unknown>;
  }

  /**
   * Extract raw items array from response data
   */
  private extractRawItems(responseData: Record<string, unknown>): CardItem[] {
    return (responseData['items'] ?? []) as CardItem[];
  }

  /**
   * Update pagination properties from API response
   */
  private updatePaginationFromResponse(res: Record<string, unknown>, responseData: Record<string, unknown>): void {
    const pagination = res['pagination'] as Record<string, unknown> | undefined;
    this.totalRecords = (pagination?.['totalItems'] as number) ?? (responseData['total'] as number) ?? 0;
    this.totalPages = Math.ceil(this.totalRecords / this.paginator.pageSize);

    this.paginator.total = (responseData['total'] as number) ?? 0;
    this.paginator.page = this.filtermodel.page;
  }

  // VMS Pagination handler - following correct pattern
  onPageChange(event: { page: number; pageSize: number } | number): void {
    this.updateCurrentPage(event);
    this.filterdata();
  }

  /**
   * Update current page from pagination event
   */
  private updateCurrentPage(event: { page: number; pageSize: number } | number): void {
    if (event && typeof event === 'object' && 'page' in event) {
      this.currentPage = event.page;
      if (event.pageSize) {
        this.paginator.pageSize = event.pageSize;
      }
    } else if (typeof event === 'number') {
      this.currentPage = event;
    }
  }

  // Legacy pagination for compatibility
  paginate(event: { page: number; pageSize: number }): void {
    if (this.initdone === true) {
      this.filtermodel.page = event.page;
      this.filtermodel.pagesize = event.pageSize;
      this.filterdata();
    }
  }

  sort(sortField: string): void {
    this.filtermodel.sortby = sortField;
    this.filterdata();
  }

  navigateToCreate(): void {
    this.router.navigate(['/users/create']);
  }


  applyFilters(): void {
    this.filteredUsers = this.users.filter(user => this.matchesAllFilters(user));
  }

  /**
   * Check if user matches all filter criteria
   */
  private matchesAllFilters(user: User): boolean {
    return this.matchesStatus(user) && this.matchesRole(user) && this.matchesSearch(user);
  }

  /**
   * Check if user matches status filter
   */
  private matchesStatus(user: User): boolean {
    return this.selectedStatus === 'all' ||
      user.status.toLowerCase().replace(' ', '-') === this.selectedStatus;
  }

  /**
   * Check if user matches role filter
   */
  private matchesRole(user: User): boolean {
    return this.selectedRole === 'all' ||
      user.role.toLowerCase() === this.selectedRole;
  }

  /**
   * Check if user matches search query
   */
  private matchesSearch(user: User): boolean {
    if (!this.searchQuery) return true;

    const query = this.searchQuery.toLowerCase();
    return user.firstName.toLowerCase().includes(query) ||
      user.lastName.toLowerCase().includes(query) ||
      user.email.toLowerCase().includes(query);
  }

  onStatusChange(status: string): void {
    this.selectedStatus = status;
    this.applyFilters();
  }

  onRoleChange(role: string): void {
    this.selectedRole = role;
    this.applyFilters();
  }

  onSearchChange(): void {
    this.applyFilters();
  }

  // Edit Modal Methods
  add_new(): void {
    // Check create access before allowing new wallet creation
    if (!this.canCreate) {
      this.showErrorToast('You do not have permission to create new wallets. Please contact your administrator for access.');
      return;
    }
    // Reset the Wallets component state
    this.selectedWalletId = '';
    this.selectedWalletData = null;
    this.isEdit = true;

    
    // Open modal first
    this.isEditModalOpen = true;
    
    // Force reset the common-edit component after modal opens
    setTimeout(() => {
      const commonEditComponent = this.commonEditComponent();
      if (commonEditComponent) {
        commonEditComponent.forceCompleteReset();
      } else {
        console.warn('Wallets CommonEditComponent not found for reset');
      }
    }, 100);
    
  }

  onActionClicked(event: { option: ActionOption; row: CardItem }): void {
    if (event.option && event.option.label === 'Edit') {
      this.editWallet(event.row);
    }
  }

  editWallet(walletData: CardItem): void {
    if (!this.checkAccessPermission(this.canEdit, 'edit wallets')) return;

    const walletId = walletData.id ?? walletData['_id'] as string;
    this.openEditModal(walletId, walletData);
  }

  /**
   * Check access permission and show error if denied
   */
  private checkAccessPermission(hasPermission: boolean, action: string): boolean {
    if (!hasPermission) {
      this.showToastLocal(
        `You do not have permission to ${action}. Please contact your administrator for access.`,
        'error'
      );
      return false;
    }
    return true;
  }

  /**
   * Open edit modal for wallet
   */
  openEditModal(walletId: string, walletData: any): void {
    this.selectedWalletId = walletData.id || walletData._id || walletId;
    this.selectedWalletData = walletData;
    this.isEdit = true;
    this.isEditModalOpen = true;
  }

  onEditModalClose(): void {
    this.clearModalState();
  }

  /**
   * Clear modal state
   */
  private clearModalState(): void {
    this.isEditModalOpen = false;
    this.selectedWalletId = '';
    this.selectedWalletData = null;
    
    // Force reset the common-edit component when modal closes
    const commonEditComponent = this.commonEditComponent();
    if (commonEditComponent) {
      commonEditComponent.forceCompleteReset();
    }
    
  }

  onWalletUpdated(data: any): void {
    // The common-edit component already saved the data and emitted the response
    // We just need to handle the response here without making another API call

    try {
      // Check if the save was successful
      if (data && (data.status !== false && data.success !== false)) {
        this.showToastLocal(data.message || 'Wallet saved successfully', 'success');

        // Store the wallet ID before closing modal for image refresh
        const walletIdToRefresh = this.selectedWalletId;

        this.onEditModalClose();

        // Immediately refresh the specific wallet's image if we have an ID
        if (walletIdToRefresh) {
          setTimeout(() => {
            this.refreshWalletImage(walletIdToRefresh);
          }, 50);
        }

        // Add a small delay before reloading to ensure server-side processing is complete
        setTimeout(() => {
          this.filterdata(); // Reload the data with new cache-busting timestamps
        }, 200);
      } else {
        // Handle error case
        const errorMessage = data?.message || data?.error?.message || 'Failed to save wallet';
        this.showToastLocal(errorMessage, 'error');
        // Don't close modal on error so user can retry
      }
    } catch (error) {
      console.error('Error handling wallet save response:', error);
      this.showToastLocal('An unexpected error occurred', 'error');
    }
  }


  /**
   * Show toast notification (simplified helper for local toast display)
   */
  private showToastLocal(message: string, type: 'success' | 'error' | 'warning' | 'info'): void {
    this.showToast = false;
    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = type;
      this.showToast = true;
      this.cdr.detectChanges();
    }, 10);
  }

  onToastClosed(): void {
    this.showToast = false;
    this.cdr.detectChanges();
  }

  /**
   * Force refresh a specific wallet's image in the table
   * Useful when an image has been updated but might be cached
   */
  refreshWalletImage(walletId: string): void {
    const walletIndex = this.items.findIndex(item => item.id === walletId || item['_id'] === walletId);
    if (walletIndex >= 0) {
      const wallet = this.items[walletIndex];
      if (wallet.image && wallet['_id']) {
        const timestamp = new Date().getTime();
        wallet['imageUrl'] = `${this.API_URL}/base/get/image/preview/wallets/image/${wallet['_id']}?t=${timestamp}`; //NOSONAR
        this.cdr.detectChanges();
      }
    }
  }
}
export interface CardItem {
  id: string;
  code: string;
  name: string;
  status: boolean | string;
  image: string;
  [key: string]: unknown; // For any additional dynamic fields
}






