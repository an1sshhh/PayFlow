import {
  Component,
  OnInit,
  ChangeDetectorRef,
  Input,
  OnDestroy,
  inject,
  input,
  output,
  viewChild
} from '@angular/core';

import { ReactiveFormsModule, FormsModule } from '@angular/forms';
import { ApiService } from '../../../shared/services/api.service';
import { environment } from '../../../../environments/environment';

// VMS Components
import { VmsModalComponent } from '../../../shared/components/layout-components/vms-modal/vms-modal.component';
import { VmsButtonComponent } from '../../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsTableComponent, TableColumn, ActionOption } from '../../../shared/components/data-components/vms-table/vms-table.component';
import { VmsInputComponent } from '../../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsSelectComponent } from '../../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsPaginationComponent } from '../../../shared/components/navigation-components/vms-pagination/vms-pagination.component';
import { VmsToastComponent } from '../../../shared/components/notification-components/vms-toast/vms-toast.component';

// Local Components
import { CommonEditComponent } from '../../../shared/components/common-edit/common-edit.component';
import { PaymentMethodConfigService } from '../../../shared/services/payment-method-config.service';
import { SimpleAccessService } from '../../../shared/services/simpleaccess.service';
import { Subject, takeUntil } from 'rxjs';

@Component({
  selector: 'app-banks',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    FormsModule,
    VmsModalComponent,
    VmsButtonComponent,
    VmsTableComponent,
    VmsInputComponent,
    VmsSelectComponent,
    VmsPaginationComponent,
    CommonEditComponent,
    VmsToastComponent
],
  templateUrl: './banks.component.html',
  styleUrl: './banks.component.scss'
})
export class BanksComponent implements OnInit, OnDestroy {
  readonly type = input<string>('banks');
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  @Input() isEdit: boolean = false;
  readonly modalClose = output<void>();
  readonly saveResult = output<any>();

  // Access control properties
  canEdit = false;
  canView = false;
  canCreate = false;
  canDelete = false;
  componentTitle = 'Masters-Payment Methods';
  access: any[] = [];

  private readonly destroy$ = new Subject<void>();

  // Constants
  private readonly DEFAULT_PAGE_SIZE = 10;
  private readonly FALLBACK_IMAGE = './assets/vms_images/bank.svg';
  private readonly STATUS_ACTIVE = 'Active';
  private readonly STATUS_INACTIVE = 'Inactive';
  private readonly BADGE_COLOR_GREEN = 'green';
  private readonly BADGE_COLOR_RED = 'red';
  private readonly MODEL_NAME = 'banks';
  private readonly TOAST_DELAY_MS = 10;

  // Additional properties for edit functionality
  editConfig: any;
  
  // ViewChild reference for CommonEditComponent
  readonly commonEditComponent = viewChild.required<CommonEditComponent>('commonEdit');
  API_URL = environment.apiUrl;
  initdone = false;
  selectedBankId = '';
  selectedBankData: any = null;
  isEditModalOpen = false;

  // VMS Pagination properties
  totalRecords = 0;
  totalPages = 0;
  currentPage = 1;

  // Legacy paginator for compatibility
  paginator = {
    page: 0,
    pageSize: 10,
    total: 100
  };
  items: any[] = [];
  banks: any[] = [];
  cards: any[] = [];
  countries: any[] = [];
  isLoading = true;
  activeTabId = 1;
  filtermodel: any;
  filters = {
    code: "",
    name: "",
    status: "" as any
  };
  // Table configuration
  columns: TableColumn[] = this.createTableColumns();

  tableOptions: ActionOption[] = [
    { label: 'Edit', icon: 'edit' }
  ];

  showToast = false;
  toastMessage = "";
  toastType: "success" | "error" | "warning" | "info" = "success";

  Math = Math;

  private readonly apiService = inject(ApiService);
  private readonly cd = inject(ChangeDetectorRef);
  private readonly configService = inject(PaymentMethodConfigService);
  private readonly simpleAccessService = inject(SimpleAccessService);

  constructor() {
    this.filtermodel = this.createInitialFilterModel();
    this.editConfig = this.configService.getBanksConfig();
  }

  /**
   * Create table columns configuration
   */
  private createTableColumns(): TableColumn[] {
    return [
      { key: 'code', label: 'Bank Code' },
      { key: 'name', label: 'Bank Name' },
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
            true: this.BADGE_COLOR_GREEN,
            false: this.BADGE_COLOR_RED,
            [this.STATUS_ACTIVE]: this.BADGE_COLOR_GREEN,
            [this.STATUS_INACTIVE]: this.BADGE_COLOR_RED
          }
        }
      }
    ];
  }

  /**
   * Create initial filter model
   */
  private createInitialFilterModel(): any {
    return {
      "model": this.MODEL_NAME,
      "filters": {},
      "sortby": "code",
      "page": 0,
      "pagesize": this.DEFAULT_PAGE_SIZE,
      "sortdirection": -1,
      "fields": ["code", "name", "image", "_id", "status"]
    };
  }

  ngOnInit(): void {
    this.initializeAccessControl();
    this.filterdata();
  }

  /**
   * Initialize access control permissions for the banks component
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
   * Process raw bank items to add proper image URLs
   */
  private processItemsWithImageUrls(rawItems: any[]): any[] {
    const timestamp = `${new Date().getTime()}_${Math.random().toString(36).substr(2, 9)}`; //NOSONAR // Enhanced cache-busting
    return rawItems.map(item => {
      return {
        ...item,
        // Add processed imageUrl with enhanced cache-busting to prevent showing old cached images
        imageUrl: item.image && item._id 
          ? `${this.API_URL}/base/get/image/preview/banks/image/${item._id}?t=${timestamp}&cache=false`
          : './assets/vms_images/bank.svg', // Fallback image
        // Keep original boolean status for editing
        status: item.status,
        // Add displayStatus for table display
        displayStatus: item.status === true ? 'Active' : 'Inactive',
        id: item.id || item._id || '', // Ensure id is never undefined
      };
    });
  }

  filterdata(): void {
    this.isLoading = true;
    this.filtermodel.filters = this.buildFilters();

    this.filtermodel.page = this.currentPage;
    this.filtermodel.pagesize = this.paginator.pageSize;

    this.apiService.post(this.API_URL + '/base/filter', this.filtermodel).subscribe({
      next: (response: any) => {
        this.handleFilterResponse(response);
      },
      error: () => {
        this.handleFilterError();
      }
    });
  }

  /**
   * Build filters object from current filter values
   */
  private buildFilters(): Record<string, unknown> {
    const filters: Record<string, unknown> = {};

    this.addCodeFilter(filters);
    this.addNameFilter(filters);
    this.addStatusFilter(filters);

    return filters;
  }

  /**
   * Add code filter if present
   */
  private addCodeFilter(filters: Record<string, unknown>): void {
    if (this.filters.code !== "") {
      filters["code"] = "/" + this.filters.code + "/";
    }
  }

  /**
   * Add name filter if present
   */
  private addNameFilter(filters: Record<string, unknown>): void {
    if (this.filters.name !== "") {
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
   * Handle filter response
   */
  private handleFilterResponse(response: any): void {
    const responseData = response.data || response;
    const rawItems = responseData.items || [];

    this.items = this.processItemsWithImageUrls(rawItems);
    this.updatePaginationFromResponse(response, responseData);

    this.initdone = true;
    this.isLoading = false;
    this.cd.detectChanges();
  }

  /**
   * Update pagination properties from API response
   */
  private updatePaginationFromResponse(response: any, responseData: any): void {
    this.totalRecords = response.pagination?.totalItems || responseData.total || 0;
    this.totalPages = Math.ceil(this.totalRecords / this.paginator.pageSize);

    this.paginator.total = responseData.total || 0;
    this.paginator.page = this.filtermodel.page;
  }

  /**
   * Handle filter error
   */
  private handleFilterError(): void {
    this.isLoading = false;
    this.initdone = true;
    this.cd.detectChanges();
  }

  setActiveTab(tabId: number): void {
    this.activeTabId = tabId;
  }

  getActiveTabCSSClass(tabId: number): string {
    if (tabId !== this.activeTabId) {
      return '';
    }
    return 'active';
  }

  sort(event: any): void {
    this.filtermodel.sortby = event;
    this.filterdata();
  }

  // VMS Pagination handler - following correct pattern
  onPageChange(event: { page: number; pageSize: number } | number): void {
    this.updateCurrentPage(event);
    this.filterdata();
  }

  /**
   * Update current page from pagination event
   * VMS pagination sends 1-based page numbers; filterdata converts to 0-based for the API.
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
  paginate(event: any): void {
    if (this.initdone === true) {
      this.filtermodel.page = event.page;
      this.filtermodel.pagesize = event.pageSize;
      this.filterdata();
    }
  }

  edit(id: string, bankData?: any): void {
    if (!this.checkAccessPermission(this.canEdit, 'edit banks')) return;

    this.openEditModal(id, bankData);
  }

  /**
   * Check access permission and show error if denied
   */
  private checkAccessPermission(hasPermission: boolean, action: string): boolean {
    if (!hasPermission) {
      this.showErrorToast(`You do not have permission to ${action}. Please contact your administrator for access.`);
      return false;
    }
    return true;
  }

  /**
   * Open edit modal for bank
   */
  openEditModal(id: string, bankData?: any): void {
    this.selectedBankId = id;
    
    if (bankData) {
      // Prepare bank data for editing - ensure status is boolean for VmsSelect
      let statusValue;
      if (typeof bankData.status === 'boolean') {
        // If we already have boolean, use it
        statusValue = bankData.status;
      } else if (bankData.status === 'Active' || bankData.displayStatus === 'Active') {
        // If status is string 'Active', convert to true
        statusValue = true;
      } else if (bankData.status === 'Inactive' || bankData.displayStatus === 'Inactive') {
        // If status is string 'Inactive', convert to false
        statusValue = false;
      } else {
        // Default fallback
        statusValue = true;
      }
      
      // Prepare data for common-edit component
      // Note: Remove imageUrl as it's for display only, keep original image field
      const editData = {
        ...bankData,
        status: statusValue,
        // Keep original image field, remove processed imageUrl
        image: bankData.image
      };
      
      // Remove display-specific fields that shouldn't be edited
      delete editData.imageUrl;
      delete editData.displayStatus;
            
      this.selectedBankData = editData;
    } else {
      this.selectedBankData = null;
    }
    
    this.isEdit = true;
    this.isEditModalOpen = true;
  }

  onEditModalClose(): void {
    
    // Close modal and reset state
    this.isEditModalOpen = false;
    this.selectedBankId = '';
    this.selectedBankData = null;
    this.isEdit = false;
    
    // Force reset the common-edit component with slight delay to ensure ViewChild is available
    setTimeout(() => {
      const commonEditComponent = this.commonEditComponent();
      if (commonEditComponent) {
        commonEditComponent.forceCompleteReset();
      }
    }, 50);
    
  }

  // onBankUpdated(response: any): void {
  //   this.filterdata(); // Refresh the list
  //   this.onEditModalClose();
  // }
    onBankUpdated(data: any): void {
    // The common-edit component already saved the data and emitted the response
    // We just need to handle the response here without making another API call
    
    try {
      // Check if the save was successful
      if (data && (data.status !== false && data.success !== false)) {
        this.showSuccessToast(data.message || 'Bank saved successfully');
        
        // Store the bank ID before closing modal for image refresh
        const bankIdToRefresh = this.selectedBankId;
        
        this.onEditModalClose();
        
        // Immediately refresh the specific bank's image if we have an ID
        if (bankIdToRefresh) {
          setTimeout(() => {
            this.refreshBankImage(bankIdToRefresh);
          }, 50);
        }
        
        // Add a small delay before reloading to ensure server-side processing is complete
        setTimeout(() => {
          this.filterdata(); // Reload the data with new cache-busting timestamps
        }, 200);
      } else {
        // Handle error case
        const errorMessage = data?.message || data?.error?.message || 'Failed to save bank';
        this.showErrorToast(errorMessage);
        // Don't close modal on error so user can retry
      }
    } catch (error) {
      console.error('Error handling bank save response:', error);
      this.showErrorToast('An unexpected error occurred');
    }
  }

  onActionClicked(event: any): void {
    if (event.option.label === 'Edit') {
      this.edit(event.row._id || event.row.id, event.row);
    } else if (event.option.label === 'Delete') {
      this.deleteBank(event.row._id || event.row.id);
    }
  }

  deleteBank(id: string): void {
    if (!this.checkAccessPermission(this.canDelete, 'delete banks')) return;

    if (confirm('Are you sure you want to delete this bank?')) {
      this.apiService.delete(`${this.API_URL}/base/delete/${this.type()}/${id}`).subscribe({
        next: () => {
          this.showSuccessToast('Bank deleted successfully.');
          this.filterdata();
        },
        error: (error: any) => {
          console.error('Error deleting bank:', error);
          this.showErrorToast('Failed to delete bank. Please try again.');
        }
      });
    }
  }

  // Math object for template (already declared above)

  /**
   * Force refresh a specific bank's image in the table
   * Useful when an image has been updated but might be cached
   */
  refreshBankImage(bankId: string): void {
    const bankIndex = this.items.findIndex(item => item.id === bankId || item['_id'] === bankId);
    if (bankIndex >= 0) {
      const bank = this.items[bankIndex];
      if (bank.image && bank['_id']) {
        // Use a more aggressive timestamp to force cache invalidation
        const timestamp = `${new Date().getTime()}_${Math.random().toString(36).substr(2, 9)}`; //NOSONAR
        const newImageUrl = `${this.API_URL}/base/get/image/preview/banks/image/${bank['_id']}?t=${timestamp}&cache=false`;
        
        // Update the image URL and force immediate detection
        bank['imageUrl'] = newImageUrl;
        this.cd.markForCheck();
        this.cd.detectChanges();
        
        // Force another detection after a very short delay
        setTimeout(() => {
          this.cd.detectChanges();
        }, 10);
      }
    }
  }

  reset_filters(): void {
    this.filters = {
      code: "",
      name: "",
      status: ""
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

  add_new(): void {
    // Check create access before allowing new bank creation
    if (!this.canCreate) {
      this.showErrorToast('You do not have permission to create new banks. Please contact your administrator for access.');
      return;
    }
    // Reset the Banks component state
    this.selectedBankId = '';
    this.selectedBankData = null;
    this.isEdit = true;
    
    // Open modal first
    this.isEditModalOpen = true;
    
    // Force reset the common-edit component after modal opens
    setTimeout(() => {
      const commonEditComponent = this.commonEditComponent();
      if (commonEditComponent) {
        commonEditComponent.forceCompleteReset();
      } else {
        console.warn('Banks CommonEditComponent not found for reset');
      }
    }, 100);
  }


  private showSuccessToast(message: string): void {
    this.showToastWithType(message, 'success');
  }

  private showErrorToast(message: string): void {
    this.showToastWithType(message, 'error');
  }

  /**
   * Show toast with specified type
   */
  private showToastWithType(message: string, type: 'success' | 'error' | 'warning' | 'info'): void {
    this.showToast = false;

    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = type;
      this.showToast = true;
      this.cd.markForCheck();
      this.cd.detectChanges();
    }, this.TOAST_DELAY_MS);
  }

  onToastClosed(): void {
    this.showToast = false;
    this.cd.detectChanges();
  }
}


