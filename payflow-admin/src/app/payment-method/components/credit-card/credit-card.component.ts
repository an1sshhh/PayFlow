
import { Component, OnInit, OnDestroy, inject, ChangeDetectorRef, input, viewChild } from '@angular/core';

import { RouterModule, Router } from '@angular/router';
import { FormsModule } from '@angular/forms';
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

export interface CardItem {
  _id?: string;
  id: string; // Required for VmsTable compatibility
  code: string;
  name: string;
  status: boolean | string;
  image: string;
  [key: string]: any;
}

@Component({
  selector: 'app-credit-card',
  standalone: true,
  imports: [
    RouterModule,
    FormsModule,
    VmsButtonComponent,
    VmsTableComponent,
    VmsModalComponent,
    VmsInputComponent,
    VmsSelectComponent,
    VmsPaginationComponent,
    CommonEditComponent,
    VmsToastComponent
],
  templateUrl: './credit-card.component.html',
  styleUrls: ['./credit-card.component.scss']
})
export class CreditCardComponent implements OnInit, OnDestroy {
  readonly type = input('cards');
  readonly commonEditComponent = viewChild.required<CommonEditComponent>('commonEdit');
  readonly isEdit = input('true');

  // Card type display name
  cardTypeName = 'Card'; // Will be set to 'Debit Card' or 'Credit Card' based on type

  // Access control properties
  canEdit = false;
  canView = false;
  canCreate = false;
  canDelete = false;
  componentTitle = 'Masters-Payment Methods'; // This should match the component title in your access control system
  access: any[] = []; // Store the access array directly from SimpleAccessService

  private readonly destroy$ = new Subject<void>();

  // Core properties
  isLoading = false;
  items: CardItem[] = [];

  // VMS Pagination properties - following card-token pattern
  totalRecords = 0;
  totalPages = 0;
  currentPage = 1;

  paginator = {
    page: 1,
    pageSize: 10,
    total: 0
  };
  initdone = false;
  API_URL = environment.apiUrl;

  // Services
  private readonly apiService = inject(ApiService);
  private readonly router = inject(Router);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly configService = inject(PaymentMethodConfigService);
  private readonly simpleAccessService = inject(SimpleAccessService);

  // Filter model and properties
  filtermodel: any;
  filters = {
    code: '',
    name: '',
    status: '' as any // Allow both string and VmsSelectOption object
  };

  // Edit modal properties
  isEditModalOpen = false;
  selectedCardId = '';
  selectedCardData: any = null;
  editConfig!: EntityConfig;

  // Toast properties
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';

  // Table configuration
  columns: TableColumn[] = [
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

  tableOptions: ActionOption[] = [
    { label: 'Edit', icon: 'edit' }
  ];

  ngOnInit(): void {
    // Set card type display name based on type input
    this.cardTypeName = this.type() === 'DC' ? 'Debit Card' : 'Credit Card';

    this.initializeAccessControl();

    this.filtermodel = {
      model: 'cards',
      filters: { type: this.type() },
      sortby: 'updatedAt',
      page: 1,
      pagesize: 10,
      sortdirection: -1,
      fields: ['code', 'name', 'status', 'image', '_id']
    };

    // Initialize edit configuration
    this.editConfig = this.configService.getCardsConfig();

    this.filterdata();
  }

  /**
   * Initialize access control permissions for the credit card component
   */
  private initializeAccessControl(): void {
    this.simpleAccessService.getData("Masters", "Payment Methods").pipe(takeUntil(this.destroy$)).subscribe(data => {
      if (data?.access) {
        this.access = data.access;

        // Update access control flags based on access array
        this.canView = this.access.includes('View') || this.access.includes('read') || this.access.includes('write');
        this.canEdit = this.access.includes('Edit') || this.access.includes('write');
        this.canCreate = this.access.includes('create') || this.access.includes('add') || this.access.includes('write') || this.access.includes('Edit');
        this.canDelete = this.access.includes('delete') || this.access.includes('remove') || this.access.includes('write');

      } else {
        // Set all access to false if no data
        this.canView = false;
        this.canEdit = false;
        this.canCreate = false;
        this.canDelete = false;
      }
    });
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  /**
   * Process raw card items to add proper image URLs following the old pattern
   */
  private processItemsWithImageUrls(rawItems: any[]): any[] {
    const timestamp = new Date().getTime(); // Add cache-busting timestamp
    return rawItems.map(item => {
      return {
        ...item,
        // Add processed imageUrl with cache-busting to prevent showing old cached images
        imageUrl: item.image && item._id 
          ? `${this.API_URL}/base/get/image/preview/cards/image/${item._id}?t=${timestamp}`
          : './assets/vms_images/card_nav.svg', // Fallback image for cards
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

    this.filtermodel.filters = { type: this.type() };
    
    // Set pagination parameters - convert 1-based currentPage to 0-based page
    this.filtermodel.page = this.currentPage;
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

    this.apiService.post(this.API_URL + "/base/filter", this.filtermodel).subscribe({
      next: (res: any) => {
        // Handle different response structures
        const responseData = res.data || res;
        const rawItems = responseData.items || [];

        // Process the items to add proper image URLs
        this.items = this.processItemsWithImageUrls(rawItems);

        // Set VMS pagination properties
        this.totalRecords = res.pagination?.totalItems || responseData.total || 0;
        this.totalPages = Math.ceil(this.totalRecords / this.paginator.pageSize);

        // Keep legacy paginator for compatibility
        this.paginator.total = responseData.total || 0;
        this.paginator.page = this.filtermodel.page;

        this.initdone = true;
        this.isLoading = false;
        this.cdr.detectChanges();
      },
      error: (err: any) => {
        console.error('Error fetching credit cards:', err);
        this.isLoading = false;
        this.cdr.detectChanges();
      }
    });
  }

  sort(event: any): void {
    this.filtermodel.sortby = event;
    this.filterdata();
  }

  paginate(event: any): void {
    if (this.initdone) {
      this.filtermodel.page = event.page;
      this.filtermodel.pagesize = event.pageSize;
      this.filterdata();
    }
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

  reset_filters(): void {
    this.filters.status = "";
    this.filters.code = "";
    this.filters.name = "";

    this.currentPage = 1;
    this.totalRecords = 0;
    this.totalPages = 0;

    this.filterdata();
  }

  // Edit Modal Methods
  add_new(): void {
    // Check create access before allowing new card creation
    if (!this.canCreate) {
      this.showErrorToast(`You do not have permission to create new ${this.cardTypeName.toLowerCase()}s. Please contact your administrator for access.`);
      return;
    }
    this.selectedCardId = '';
    this.selectedCardData = null;
    this.isEditModalOpen = true;
  }

  onActionClicked(event: any): void {
    if (event.option && event.option.label === 'Edit') {
      this.editCard(event.row);
    }
  }

  editCard(cardData: any): void {
    // Check edit access before allowing card editing
    if (!this.canEdit) {
      this.showErrorToast(`You do not have permission to edit ${this.cardTypeName.toLowerCase()}s. Please contact your administrator for access.`);
      return;
    }
    this.selectedCardId = cardData.id || cardData._id;
    
    // Prepare card data for editing - ensure status is boolean for VmsSelect
    let statusValue;
    if (typeof cardData.status === 'boolean') {
      // If we already have boolean, use it
      statusValue = cardData.status;
    } else if (cardData.status === 'Active' || cardData.displayStatus === 'Active') {
      // If status is string 'Active', convert to true
      statusValue = true;
    } else if (cardData.status === 'Inactive' || cardData.displayStatus === 'Inactive') {
      // If status is string 'Inactive', convert to false
      statusValue = false;
    } else {
      // Default fallback
      statusValue = false;
    }
    
    // Prepare data for common-edit component
    // Note: Remove imageUrl as it's for display only, keep original image field
    const editData = {
      ...cardData,
      status: statusValue,
      // Keep original image field, remove processed imageUrl
      image: cardData.image
    };
    
    // Remove display-specific fields that shouldn't be edited
    delete editData.imageUrl;
    delete editData.displayStatus;    
    this.selectedCardData = editData;
        
    this.isEditModalOpen = true;
  }

  onEditModalClose(): void {
    this.isEditModalOpen = false;
    this.selectedCardId = '';
    this.selectedCardData = null;

    // Reset the form data in the common-edit component
    const commonEditComponent = this.commonEditComponent();
    if (commonEditComponent) {
      commonEditComponent.resetFormData();
    }
  }

  onCardUpdated(data: any): void {
    // The common-edit component already saved the data and emitted the response
    // We just need to handle the response here without making another API call
    
    try {
      // Check if the save was successful
      if (data && (data.status !== false && data.success !== false)) {
        this.showSuccessToast(data.message || 'Card saved successfully');
        this.onEditModalClose();
        
        // Add a small delay before reloading to ensure server-side processing is complete
        setTimeout(() => {
          this.filterdata(); // Reload the data with new cache-busting timestamps
        }, 200);
      } else {
        // Handle error case
        const errorMessage = data?.message || data?.error?.message || 'Failed to save card';
        this.showErrorToast(errorMessage);
        // Don't close modal on error so user can retry
      }
    } catch (error) {
      console.error('Error handling card save response:', error);
      this.showErrorToast('An unexpected error occurred');
    }
  }

  // Toast methods
  private showSuccessToast(message: string): void {
    this.showToast = false;
    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = 'success';
      this.showToast = true;
      this.cdr.markForCheck();
      this.cdr.detectChanges();
    }, 10);
  }

  private showErrorToast(message: string): void {
    this.showToast = false;
    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = 'error';
      this.showToast = true;
      this.cdr.markForCheck();
      this.cdr.detectChanges();
    }, 10);
  }

  onToastClosed(): void {
    this.showToast = false;
    this.cdr.detectChanges();
  }

  // Test method to manually trigger pagination
  testPagination(pageNumber: number): void {
    this.currentPage = pageNumber;
    this.filterdata();
  }

  /**
   * Force refresh a specific card's image in the table
   * Useful when an image has been updated but might be cached
   */
  refreshCardImage(cardId: string): void {
    const cardIndex = this.items.findIndex(item => item.id === cardId || item._id === cardId);
    if (cardIndex >= 0) {
      const card = this.items[cardIndex];
      if (card.image && card._id) {
        const timestamp = new Date().getTime();
        card['imageUrl'] = `${this.API_URL}/base/get/image/preview/cards/image/${card._id}?t=${timestamp}`;
        this.cdr.detectChanges();
      }
    }
  }

  // Math object for template
  Math = Math;
}




