import { Component, OnInit, OnDestroy, inject, ChangeDetectorRef, input, viewChild } from '@angular/core';

import { RouterModule, Router } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { User } from '../../../shared/services/user.service';
import { ApiService } from "./../../../shared/services/api.service";
import { environment } from "../../../../environments/environment";
import { VmsButtonComponent } from '../../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsTableComponent, TableColumn } from '../../../shared/components/data-components/vms-table/vms-table.component';
import { VmsModalComponent } from '../../../shared/components/layout-components/vms-modal/vms-modal.component';
import { VmsInputComponent } from '../../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsSelectComponent } from '../../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsPaginationComponent } from '../../../shared/components/navigation-components/vms-pagination/vms-pagination.component';
import { CommonEditComponent, EntityConfig } from '../../../shared/components/common-edit/common-edit.component';
import { PaymentMethodConfigService } from '../../../shared/services/payment-method-config.service';
import { VmsToastComponent } from '../../../shared/components/notification-components/vms-toast/vms-toast.component';
import { SimpleAccessService } from '../../../shared/services/simpleaccess.service';
import { Subject, takeUntil } from 'rxjs';



@Component({
  selector: 'app-upi',
  standalone: true,
  imports: [RouterModule, FormsModule, VmsButtonComponent, VmsTableComponent, VmsModalComponent, VmsInputComponent, VmsSelectComponent, VmsPaginationComponent, CommonEditComponent, VmsToastComponent],
  templateUrl: './upi.component.html',
  styleUrl: './upi.component.scss'
})
export class UpiComponent implements OnInit, OnDestroy {
  readonly type = input('');

  // Access control properties
  canEdit = false;
  canView = false;
  canCreate = false;
  canDelete = false;
  access: any[] = []; // Store the access array directly from SimpleAccessService

  private readonly destroy$ = new Subject<void>();

  // Constants
  private readonly TOAST_DELAY_MS = 10;
  private readonly FALLBACK_IMAGE = './assets/vms_images/walletmoney.svg';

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
    { key: 'name', label: 'Name' },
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
  


  private ApiService = inject(ApiService);
  private router: Router = inject(Router);
  private cdr = inject(ChangeDetectorRef);
  private configService = inject(PaymentMethodConfigService);
  private simpleAccessService = inject(SimpleAccessService);
  filtermodel: any;
  filters: any = { code: '', name: '', status: '' };
  items: CardItem[] = [];
  paginator = {
    page: 0,
    pageSize: 10,
    total: 0
  };
  initdone = false;
  isEdit = false;
  Math = Math;
  reset_filters(): void {
    this.filters = {
      status: "",
      code: "",
      name: ""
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
  readonly commonEditComponent = viewChild.required<CommonEditComponent>('commonEdit');
  isEditModalOpen = false;
  selectedUpiId = '';
  selectedUpiData: any = null;
  editConfig!: EntityConfig;

  // Toast properties
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';

  // VMS Table configuration - Removed unused configuration
  API_URL = environment.apiUrl;


  ngOnInit(): void {
    this.initializeAccessControl();

    this.filtermodel = {
      model: 'upi',
      filters: {},
      sortby: 'updatedAt',
      page: 0,
      pagesize: 10,
      sortdirection: -1,
      fields: ['code', 'name', 'status', 'image', '_id'] // Added _id for image processing
    };

    // Initialize edit configuration
    this.editConfig = this.configService.getUpiConfig();

    this.filterdata();
  }

  /**
   * Initialize access control permissions for the UPI component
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
   * Process raw UPI items to add proper image URLs with cache-busting
   */
  private processItemsWithImageUrls(rawItems: any[]): any[] {
    const timestamp = new Date().getTime(); // Add cache-busting timestamp
    return rawItems.map(item => {
      return {
        ...item,
        // Add processed imageUrl with cache-busting to prevent showing old cached images
        imageUrl: item.image && item._id 
          ? `${this.API_URL}/base/get/image/preview/upi/image/${item._id}?t=${timestamp}`
          : './assets/vms_images/walletmoney.svg', // Fallback image for UPI providers
        // Keep original boolean status for editing
        status: item.status,
        // Add displayStatus for table display
        displayStatus: item.status === true ? 'Active' : 'Inactive',
        id: item.id || item._id || '', // Ensure id is never undefined
      };
    });
  }

  filterdata() {
    this.isLoading = true;
    // Always start with the required filter structure
    this.filtermodel.filters = {};

    // Set pagination parameters - convert 1-based currentPage to 0-based page
    this.filtermodel.page = this.currentPage - 1;
    this.filtermodel.pagesize = this.paginator.pageSize;

    if (this.filters.code) {
      this.filtermodel.filters["code"] = "/" + this.filters.code + "/";
    }
    if (this.filters.name) {
      this.filtermodel.filters["name"] = "/" + this.filters.name + "/";
    }

    // Status filter: handle VmsSelect object format {id: 'true', itemName: 'Active'}
    if (this.filters.status && this.filters.status !== "" && this.filters.status !== null) {
      // Check if it's an object with id property (VmsSelect format)
      if (typeof this.filters.status === 'object' && this.filters.status.id !== undefined) {
        // Only add filter if id is not empty (not "All" option)
        if (this.filters.status.id !== '') {
          this.filtermodel.filters["status"] = this.filters.status.id === "true";
        }
      } else {
        // Handle string format (fallback)
        this.filtermodel.filters["status"] = this.filters.status === "true";
      }
    }

    if (this.filtermodel.search) {
      this.filtermodel.filters["$or"] = [
        { name: { $regex: this.filtermodel.search, $options: "i" } },
        { code: { $regex: this.filtermodel.search, $options: "i" } },
      ];
    }

    this.ApiService.post(
      this.API_URL + "/base/filter",
      this.filtermodel
    ).subscribe({
      next: (res: any) => {

        // Handle different response structures
        const responseData = res.data ?? res;
        const rawItems = responseData.items ?? [];

        // Process the items to add proper image URLs
        this.items = this.processItemsWithImageUrls(rawItems);

        // Set VMS pagination properties
        this.totalRecords = res.pagination?.totalItems ?? responseData.total ?? 0;
        this.totalPages = Math.ceil(this.totalRecords / this.paginator.pageSize);

        // Keep legacy paginator for compatibility
        this.paginator.total = responseData.total ?? 0;
        this.paginator.page = this.filtermodel.page;

        this.initdone = true;
        this.isLoading = false;
        this.cdr.detectChanges();
      },
      error: (err) => {
        console.error("Error fetching UPI:", err);
        this.isLoading = false;
        this.cdr.detectChanges();
      },
      complete: () => {
        this.isLoading = false;
        this.cdr.detectChanges();
      },
    });
  }

  navigateToCreate(): void {
    this.router.navigate(['/users/create']);
  }

  // VMS Pagination handler - following correct pattern
  onPageChange(event: { page: number; pageSize: number } | number): void {

    // VMS pagination sends { page: number, pageSize: number } where page is 1-based
    if (event && typeof event === 'object' && 'page' in event) {
      this.currentPage = event.page; // Keep 1-based for display
      if (event.pageSize) {
        this.paginator.pageSize = event.pageSize;
      }
    } else if (typeof event === 'number') {
      this.currentPage = event; // Direct page number
    }

    this.filterdata();
  }

  // Legacy pagination for compatibility
  paginate(event: any): void {
    if (this.initdone) {
      this.filtermodel.page = event.page;
      this.filtermodel.pagesize = event.pageSize;
      this.filterdata();
    }
  }

  // Edit Modal Methods
  add_new(): void {
    // Check create access before allowing new UPI creation
    if (!this.canCreate) {
      this.showErrorToast('You do not have permission to create new UPI providers. Please contact your administrator for access.');
      return;
    }
    // Reset the UPI component state
    this.selectedUpiId = '';
    this.selectedUpiData = null;
    this.isEdit = true;
    
    // Open modal first
    this.isEditModalOpen = true;
    
    // Force reset the common-edit component after modal opens
    setTimeout(() => {
      const commonEditComponent = this.commonEditComponent();
      if (commonEditComponent) {
        commonEditComponent.forceCompleteReset();
      } else {
        console.warn('CommonEditComponent not found for reset');
      }
    }, 100);
    
  }

  onActionClicked(event: any): void {
    if (event.option.label === 'Edit') {
      this.editUpi(event.row);
    }
  }

  editUpi(upiData: any): void {
    if (!this.checkAccessPermission(this.canEdit, 'edit UPI providers')) return;

    const upiId = upiData.id ?? upiData._id;
    this.openEditModal(upiId, upiData);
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
   * Open edit modal for UPI
   */
  openEditModal(upiId: string, upiData: any): void {
    this.selectedUpiId = upiData.id || upiData._id;
    
    // Prepare UPI data for editing - ensure status is boolean for VmsSelect
    let statusValue;
    if (typeof upiData.status === 'boolean') {
      // If we already have boolean, use it
      statusValue = upiData.status;
    } else if (upiData.status === 'Active' || upiData.displayStatus === 'Active') {
      // If status is string 'Active', convert to true
      statusValue = true;
    } else if (upiData.status === 'Inactive' || upiData.displayStatus === 'Inactive') {
      // If status is string 'Inactive', convert to false
      statusValue = false;
    } else {
      // Default fallback
      statusValue = true;
    }
    
    this.selectedUpiData = {
      ...upiData,
      status: statusValue
    };
    
    this.isEditModalOpen = true;
    this.isEdit = true;
  }

  onEditModalClose(): void {
    
    // Close modal and reset state
    this.isEditModalOpen = false;
    this.selectedUpiId = '';
    this.selectedUpiData = null;
    this.isEdit = false;
    
    // Force reset the common-edit component
    const commonEditComponent = this.commonEditComponent();
    if (commonEditComponent) {
      commonEditComponent.forceCompleteReset();
    }
    
  }

  onUpiUpdated(data: any): void {
    // The common-edit component already saved the data and emitted the response
    // We just need to handle the response here without making another API call
    
    try {
      // Check if the save was successful
      if (data && (data.status !== false && data.success !== false)) {
        this.showSuccessToast(data.message || 'UPI provider saved successfully');
        this.onEditModalClose();
        
        // Add a small delay before reloading to ensure server-side processing is complete
        setTimeout(() => {
          this.filterdata(); // Reload the data with new cache-busting timestamps
        }, 200);
      } else {
        // Handle error case
        const errorMessage = data?.message || data?.error?.message || 'Failed to save UPI provider';
        this.showErrorToast(errorMessage);
        // Don't close modal on error so user can retry
      }
    } catch (error) {
      console.error('Error handling UPI save response:', error);
      this.showErrorToast('An unexpected error occurred');
    }
  }

  // Toast methods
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
      this.cdr.markForCheck();
      this.cdr.detectChanges();
    }, this.TOAST_DELAY_MS);
  }

  onToastClosed(): void {
    this.showToast = false;
    this.cdr.detectChanges();
  }

  /**
   * Force refresh a specific UPI's image in the table
   * Useful when an image has been updated but might be cached
   */
  refreshUpiImage(upiId: string): void {
    const upiIndex = this.items.findIndex(item => item.id === upiId || item['_id'] === upiId);
    if (upiIndex >= 0) {
      const upi = this.items[upiIndex];
      if (upi.image && upi['_id']) {
        const timestamp = new Date().getTime();
        upi['imageUrl'] = `${this.API_URL}/base/get/image/preview/upi/image/${upi['_id']}?t=${timestamp}`;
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
  [key: string]: any; // For any additional dynamic fields
}





