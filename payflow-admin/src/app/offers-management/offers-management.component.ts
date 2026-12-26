import {
  Component,
  inject,
  OnInit,
  OnDestroy,
  ChangeDetectorRef,
  viewChild
} from '@angular/core';

import { FormsModule } from '@angular/forms';
import { Router, RouterModule } from '@angular/router';
import { ApiService } from '../shared/services/api.service';
import { environment } from '../../environments/environment';

// VMS Components
import { VmsButtonComponent } from '../shared/components/forms-components/vms-button/vms-button.component';
import { VmsInputComponent } from '../shared/components/forms-components/vms-input/vms-input.component';
import { VmsSelectComponent } from '../shared/components/forms-components/vms-select/vms-select.component';
import { VmsTableComponent, TableRow, TableColumn, ActionOption } from '../shared/components/data-components/vms-table/vms-table.component';
import { VmsCardComponent } from '../shared/components/layout-components/vms-card/vms-card.component';
import { VmsModalComponent } from '../shared/components/layout-components/vms-modal/vms-modal.component';
import { VmsPaginationComponent } from '../shared/components/navigation-components/vms-pagination/vms-pagination.component';

import {  FilterList } from '../shared/components/navigation-components/vms-filters/vms-filters.component';
import { VmsToastComponent } from '../shared/components/notification-components/vms-toast/vms-toast.component';
import { SimpleAccessService } from '../shared/services/simpleaccess.service';
import { Subject, takeUntil } from 'rxjs';

// Local Components
import { EditOffersComponent } from './components/edit-offers/edit-offers.component';

// TypeScript interfaces
interface Offer extends TableRow {
  _id: string;
  code: string;
  offer_desc: string;
  banner?: string;
  startfrom: Date | string;
  endon: Date | string;
  amount_threshold: number;
  count_threshold: number;
  terms?: string;
  status: boolean | string;
}

interface OfferFilters {
  status: string | any; // NOSONAR // Allow both string and VmsSelectOption object 
  code: string;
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
  selector: 'app-offers-management',
  standalone: true,
  imports: [
    FormsModule,
    RouterModule,
    VmsButtonComponent,
    VmsInputComponent,
    VmsSelectComponent,
    VmsTableComponent,
    VmsCardComponent,
    VmsModalComponent,
    VmsPaginationComponent,
    EditOffersComponent,
    VmsToastComponent
],
  templateUrl: './offers-management.component.html',
  styleUrl: './offers-management.component.scss'
})
export class OffersManagementComponent implements OnInit, OnDestroy {
  // Access control properties
  canEdit = false;
  canView = false;
  canCreate = false;
  canDelete = false;
  componentTitle = 'Masters-Offers'; // This should match the component title in your access control system
  access: any[] = []; // Store the access array directly from SimpleAccessService
  
  private readonly destroy$ = new Subject<void>();

  // ViewChild to access the edit component
  readonly editOffersComponent = viewChild.required<EditOffersComponent>('editOffersComponent');

  // Services
  private readonly apiService = inject(ApiService);
  private readonly router = inject(Router);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly simpleAccessService = inject(SimpleAccessService);
  
  // Environment
  API_URL = environment.apiUrl;
  
  // Data properties
  items: Offer[] = [];
  allItems: Offer[] = [];
  isLoading = false;
  totalRecords = 0;
  totalPages = 0;
  currentPage = 1;
  
  // Filter model
  filtermodel: FilterModel = {
    model: "coupons",
    filters: {},
    sortby: "code",
    page: 1,
    pagesize: 10,
    sortdirection: -1,
    search: "",
    fields: ["_id", "code", "offer_desc", "banner", "startfrom", "endon", "amount_threshold", "count_threshold", "status", "rules", "taget_audience", "outcome", "terms"]
  };
  
  // Filters
  filters: OfferFilters = {
    status: "" as any, // Allow both string and VmsSelectOption object
    code: ""
  };

  // Export functionality
  get filterreport(): string {
    const params = new URLSearchParams();
    
    if (this.filters.status) params.append('status', this.filters.status);
    if (this.filters.code) params.append('code', this.filters.code);
    
    return params.toString();
  }
  
  // Modal state
  isEditModalOpen = false;
  selectedOfferId = '';
  selectedOfferData: any = null;
  isEdit = true; // Set based on your access logic
  
  // Table configuration
  columns: TableColumn[] = [
    { key: 'code', label: 'Code' },
    { key: 'offer_desc', label: 'Description' },
    { key: 'banner_display', label: 'Banner', type: 'img' },
    { key: 'startfrom_display', label: 'Start From' },
    { key: 'endon_display', label: 'End On' },
    { key: 'amount_threshold', label: 'Amount' },
    { key: 'count_threshold', label: 'Count' },
    { key: 'status_display', label: 'Status', type: 'badge' }
  ];
  
  tableOptions: ActionOption[] = [
    {
      label: "Edit",
      icon: "edit"
    }
  ];
  
  // Filter configuration
  filterList: FilterList[] = [];
  
  // Toast properties
  showToast = false;
  toastMessage = "";
  toastType: "success" | "error" | "warning" | "info" = "success";
  
  // Utility for template
  Math = Math;
  
  ngOnInit(): void {
    this.initializeAccessControl();
    this.loadFilterOptions();
    this.filterdata();
  }

  /**
   * Initialize access control permissions for the offers management component
   */
  private initializeAccessControl(): void {
    this.simpleAccessService.getData("Masters", "Offers").pipe(takeUntil(this.destroy$)).subscribe(data => {
   
      if (data?.access) {
        this.access = data.access;
  
        // Update access control flags based on access array
        this.canView = this.access.includes('View') || this.access.includes('read') || this.access.includes('write');
        this.canEdit = this.access.includes('Edit') || this.access.includes('write');
        this.canCreate = this.access.includes('create') || this.access.includes('add') || this.access.includes('write') || this.access.includes('Edit');
        this.canDelete = this.access.includes('delete') || this.access.includes('remove') || this.access.includes('write');

        
      } else {
       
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
  
  filterdata(): void {
    this.isLoading = true;
    
    // Build filter object
    this.filtermodel.filters = {};
   
    // Status filter: handle VmsSelect object format {id: 1, itemName: 'Active'}
    if (this.filters.status && this.filters.status !== "" && this.filters.status !== null) {
      if (typeof this.filters.status === 'object' && this.filters.status.id !== undefined && this.filters.status.id !== '') {
        // VmsSelect returns object format: {id: 1/0, itemName: "Active"/"Suspended"}
        this.filtermodel.filters["status"] = (this.filters.status.id === "true");
      }
    }
    
    if (this.filters.code !== "") {
      this.filtermodel.filters["code"] = "/" + this.filters.code + "/";
    }
    
    // Add search filter
    if (this.filtermodel.search) {
      this.filtermodel.filters["$or"] = [
        { code: { $regex: this.filtermodel.search, $options: "i" } },
        { offer_desc: { $regex: this.filtermodel.search, $options: "i" } }
      ];
    }

    
    this.apiService.post(`${this.API_URL}/base/filter`, this.filtermodel).subscribe({
      next: (response: any) => {
        this.isLoading = false;
  
        if (response.status && response.data && response.pagination) {
          const responseData = response.data.items || [];
          this.allItems = responseData.map((item: any) => this.transformDataForDisplay(item));
          this.items = [...this.allItems];
          
          this.totalRecords = response.pagination.totalItems || 0;
          this.totalPages = response.pagination.totalPages || 0;
          this.currentPage = response.pagination.currentPage || 1;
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
        console.error('Error fetching offers:', error);
        this.isLoading = false;
        this.allItems = [];
        this.items = [];
        this.totalRecords = 0;
        this.cdr.detectChanges();
      }
    });
  }
  
  transformDataForDisplay(item: any): Offer {
    return {
      ...item,
      id: item._id, // Map _id to id for the table
      status_display: item.status ? "Active" : "Suspended",
      startfrom_display: item.startfrom ? new Date(item.startfrom).toLocaleDateString() : 'N/A',
      endon_display: item.endon ? new Date(item.endon).toLocaleDateString() : 'N/A',
      banner_display: item.banner ? `${this.API_URL}/coupon_mgmt/assets/image/coupon/${item._id}` : null,
      // Keep original values for editing
      status: item.status,
      startfrom: item.startfrom,
      endon: item.endon
    };
  }
  
  loadFilterOptions(): void {
    this.filterList = [
      {
        label: "Status",
        key: "status",
        icon: "info_black.svg",
        config: {
          type: "select",
          get: "itemName",
          enableSearch: true,
          isMulti: false,
        },
        data: [
          { id: 1, itemName: "Active" },
          { id: 0, itemName: "Suspended" },
        ],
      },
    ];
  }
  
  onApplyFilter(filterData: any): void {
    this.filtermodel.page = 1;
    
    if (filterData.status) {
      this.filters.status = filterData.status;
    } else {
      this.filters.status = "";
    }
    
    this.filterdata();
  }
  
  onPageChange(event: { page: number, pageSize: number }): void {
    this.filtermodel.page = event.page;
    this.filtermodel.pagesize = event.pageSize;
    this.filterdata();
  }
  
  onSearch(event: Event): void {
    const query = (event.target as HTMLInputElement).value.toLowerCase();
    this.filtermodel.search = query;
    this.filtermodel.page = 1;
    this.filterdata();
  }
  
  onActionClicked(event: { option: ActionOption; row: Offer }): void {
    if ( !event?.option) {
      console.error('Invalid action event:', event);
      return;
    }
    
    const option = event.option;
    if (option.label === 'Edit') {
      this.edit(event.row._id, event.row);
    }
  }
  
  edit(id?: string, data?: any): void {
    // Check edit access before allowing offer editing
    if (!this.canEdit) {
      this.showErrorToast('You do not have permission to edit offers. Please contact your administrator for access.');
      return;
    }
    
    this.selectedOfferId = id ?? '';
    this.selectedOfferData = data || null;
    this.isEditModalOpen = true;
    
    // If no ID is provided (new entry), reset the form after modal opens
    if (!id) {
      setTimeout(() => {
        const editOffersComponent = this.editOffersComponent();
        if (editOffersComponent) {
          editOffersComponent.resetFormData();
        }
      }, 100);
    }
  }
  
  add_new(): void {
    // Check create access before allowing new offer creation
    if (!this.canCreate) {
      this.showErrorToast('You do not have permission to create new offers. Please contact your administrator for access.');
      return;
    }
    
    // Reset any existing form data before opening for new entry
    this.selectedOfferId = '';
    this.selectedOfferData = null;
    
    // Open the modal first, then reset the form
    this.isEditModalOpen = true;
    
    // Use setTimeout to ensure the ViewChild is available after the modal opens
    setTimeout(() => {
      const editOffersComponent = this.editOffersComponent();
      if (editOffersComponent) {
        editOffersComponent.resetFormData();
      }
    }, 100);
  }

  onEditModalClose(): void {
    // Reset the form data in the edit component before closing
    const editOffersComponent = this.editOffersComponent();
    if (editOffersComponent) {
      editOffersComponent.resetFormData();
    }
    
    this.isEditModalOpen = false;
    this.selectedOfferId = '';
    this.selectedOfferData = null;
  }

  onOfferUpdated(event: any): void {
    this.onEditModalClose();
    this.filterdata(); // Refresh data
  }

  onSaveResult(event: any) {
    if (event.status) {
      this.showSuccessToast(event.message);
    } else {
      this.showErrorToast(event.message);
    }
  }
  
  reset_filters(): void {
    this.filters = {
      status: "" as any, // Allow both string and VmsSelectOption object
      code: ""
    };
    this.filtermodel.search = "";
    this.filtermodel.page = 1;
    this.currentPage = 1;
    this.filterdata();
  }

  exportToCSV(): void {
    const exportUrl = `${this.API_URL}/base/offersreport?${this.filterreport}`;
    window.open(exportUrl, '_blank');
  }
  
  sort(event: any): void {
    this.filtermodel.sortby = event;
    this.filterdata();
  }
  
  paginate(event: any): void {  //NOSONAR
    this.filtermodel.page = event.page;
    this.filtermodel.pagesize = event.pageSize;
    this.filterdata();
  }

  // Toast methods - same as KYC configuration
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
}


