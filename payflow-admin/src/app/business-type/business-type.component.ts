import {
  Component,
  OnInit,
  ElementRef,
  ChangeDetectorRef,
  OnDestroy,
  viewChild
} from '@angular/core';

import { FormsModule, ReactiveFormsModule } from '@angular/forms';
// Update these paths to match your actual shared/components directory!
import { VmsButtonComponent } from '../shared/components/forms-components/vms-button/vms-button.component';
import { VmsInputComponent } from '../shared/components/forms-components/vms-input/vms-input.component';
import { VmsSelectComponent } from '../shared/components/forms-components/vms-select/vms-select.component';
import { VmsTableComponent, TableColumn, TableRow } from '../shared/components/data-components/vms-table/vms-table.component';
import { VmsModalComponent } from '../shared/components/layout-components/vms-modal/vms-modal.component';
import { VmsPaginationComponent } from '../shared/components/navigation-components/vms-pagination/vms-pagination.component';
import { ApiService } from '../shared/services/api.service';
import { CommonEditComponent, EntityConfig } from '../shared/components/common-edit/common-edit.component';
import { VmsToastComponent } from '../shared/components/notification-components/vms-toast/vms-toast.component';
import { SimpleAccessService } from '../shared/services/simpleaccess.service';
import { Subject, takeUntil } from 'rxjs';


// TypeScript interfaces
interface BusinessType {
  id: string | number;  // Required for TableRow compatibility
  _id?: string;         // Optional MongoDB _id
  code: string;
  name: string;
  image?: string;
  status: boolean;
}

interface BusinessTypeFilters {
  code: string;
  name: string;
  status: string | any; // NOSONAR // Allow both string and VmsSelectOption object 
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
  selector: 'app-business-type',
  standalone: true,
  imports: [
    FormsModule,
    ReactiveFormsModule,
    VmsButtonComponent,
    VmsInputComponent,
    VmsSelectComponent,
    VmsTableComponent,
    VmsModalComponent,
    VmsPaginationComponent,
    CommonEditComponent,
    VmsToastComponent
],
  templateUrl: './business-type.component.html',
  styleUrl: './business-type.component.scss'
})
export class BusinessTypeComponent implements OnInit, OnDestroy {
  readonly commonEditComponent = viewChild.required<CommonEditComponent>('commonEdit');

  // Access control properties
  canEdit = false;
  canView = false;
  canCreate = false;
  canDelete = false;
  componentTitle = 'Masters-Business Type'; // This should match the component title in your access control system
  access: any[] = []; // Store the access array directly from SimpleAccessService

  private readonly destroy$ = new Subject<void>();

  // Pagination properties to match other components pattern
  paginator = {
    page: 0,
    pageSize: 10,
    total: 0
  };

  // Pagination state management
  totalRecords = 0;
  totalPages = 0;
  currentPage = 1;

  // Data and state
  items: TableRow[] = [];
  isLoading = false;
  filtermodel: FilterModel;
  filters: BusinessTypeFilters = {
    code: "",
    name: "",
    status: "" as any // Allow both string and VmsSelectOption object
  };

  showToast = false;
  toastMessage = "";
  toastType: "success" | "error" | "warning" | "info" = "success";

  // Component state
  initdone = false;
  isEditModalOpen = false;
  selectedBusinessTypeId = '';
  selectedBusinessTypeData: TableRow | null = null;
  isEdit = true; // Set based on your access logic

  // Utility for template
  Math = Math;

  columns: TableColumn[] = [
    { key: 'code', label: 'Business Type Code' },
    { key: 'name', label: 'Business Type Name' },
    {
      key: 'imageUrl', // Using processed imageUrl instead of raw image field
      label: 'Image',
      type: 'img',
      width: '120px' // Set a fixed width for the image column
    },
    {
      key: 'status', label: 'Status', type: 'badge', badgeMapping: {
        colors: {
          true: 'green',
          false: 'red',
        }
      }
    },
  ];

  // Entity configuration for CommonEditComponent
  entityConfig: EntityConfig = {
    entityType: 'businesstypes',
    fields: [
      {
        key: 'code',
        label: 'Business Type Code',
        type: 'text',
        placeholder: 'Enter unique business type code',
        required: true,
        validation: {
          minLength: 2,
          maxLength: 20
        }
      },
      {
        key: 'name',
        label: 'Business Type Name',
        type: 'text',
        placeholder: 'Enter business type name',
        required: true,
        validation: {
          minLength: 2,
          maxLength: 100
        }
      },
      {
        key: 'image',
        label: 'Business Type Image',
        type: 'image',
        required: false
      },
      {
        key: 'status',
        label: 'Status',
        type: 'select',
        required: true,
        options: [
          { id: true, itemName: 'Active' },
          { id: false, itemName: 'Suspended' }
        ]
      }
    ],
    imageField: 'image',
    imagePreviewSize: '150px',
    apiEndpoint: '/base/create'
  };

  constructor(
    private readonly el: ElementRef,
    private readonly cd: ChangeDetectorRef,
    private readonly apiService: ApiService,
    private readonly simpleAccessService: SimpleAccessService
  ) {
    this.filtermodel = {
      "model": "businesstypes",
      "filters": {},
      "sortby": "code",
      "page": 0,
      "pagesize": 10,
      "sortdirection": -1,
      "fields": ["code", "name", "image", "_id", "status"]
    };
  }

  ngOnInit(): void {
    this.initializeAccessControl();
    this.isLoading = true;
    this.filterdata();
  }

  /**
   * Initialize access control permissions for the business type component
   */
  private initializeAccessControl(): void {
    this.simpleAccessService.getData("Masters", "Business Type").pipe(takeUntil(this.destroy$)).subscribe(data => {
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
   * Process raw business type items to add proper image URLs following the old pattern
   */
  private processItemsWithImageUrls(rawItems: any[]): any[] {
    return rawItems.map(item => {
      return {
        ...item,
        imageUrl: 'data:image/png;base64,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'
        // Add processed imageUrl based on the pattern: {{API_URL}}/base/get/image/preview/businesstypes/image/{{item._id}}
        // imageUrl: item.image && item._id 
        //   ? `${environment.apiUrl}/base/get/image/preview/businesstypes/image/${item._id}`
        //   : 'data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iNjAiIGhlaWdodD0iNjAiIHZpZXdCb3g9IjAgMCA2MCA2MCIgZmlsbD0ibm9uZSIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj4KPHJlY3Qgd2lkdGg9IjYwIiBoZWlnaHQ9IjYwIiBmaWxsPSIjRjNGNEY2Ii8+CjxwYXRoIGQ9Ik0zMCAzMEMzNS41MjI5IDMwIDQwIDI1LjUyMjkgNDAgMjBDNDAgMTQuNDc3MSAzNS41MjI5IDEwIDMwIDEwQzI0LjQ3NzEgMTAgMjAgMTQuNDc3MSAyMCAyMEMyMCAyNS41MjI5IDI0LjQ3NzEgMzAgMzAgMzBaIiBmaWxsPSIjOUNBM0FGIi8+CjxwYXRoIGQ9Ik0xNSA0NUgyMFYzNUgyNVYzMEgzNVYzNUg0MFY0NUg0NVY1MEgxNVY0NVoiIGZpbGw9IiM5Q0EzQUYiLz4KPC9zdmc+Cg==' // Business placeholder SVG
      };
    });
  }

  filterdata(): void {
    this.isLoading = true;


    // Build filter object
    this.filtermodel.filters = {};
    if (this.filters.code !== "") {
      this.filtermodel.filters["code"] = "/" + this.filters.code + "/";
    }
    if (this.filters.name !== "") {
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

    // Set pagination - direct assignment like card-token component
    this.filtermodel.page = this.currentPage;
    this.filtermodel.pagesize = this.paginator.pageSize;


    const API_URL = '/base/filter';
    this.apiService.post(API_URL, this.filtermodel).subscribe({
      next: (response: any) => {
        this.initdone = true;
        this.isLoading = false;

        // Handle response structure similar to card-vault component
        if (response.status && response.data?.items && response.pagination) {
          const rawItems = response.data.items || [];
          const processedItems = this.processItemsWithImageUrls(rawItems);
          this.items = processedItems.map((item: any) => ({
            ...item,
            id: item._id || item.id || item.code || '', // Ensure id exists
          }));
          this.totalRecords = response.pagination.totalItems || 0;
          this.totalPages = response.pagination.totalPages || 0;
          this.currentPage = response.pagination.currentPage || 1;
          this.paginator.total = response.pagination.totalItems || 0;

          // Log key items for comparison
          if (this.items.length > 0) {
            this.items.slice(0, 3).forEach((item, index) => {
            });
          }

        } else {
          // Handle old response structure
          const rawItems = response.data?.items || response.items || [];
          const processedItems = this.processItemsWithImageUrls(rawItems);
          this.items = processedItems.map((item: any) => ({
            ...item,
            id: item._id || item.id || item.code || '', // Ensure id exists
          }));
          this.paginator.total = response.data?.total || response.total || 0;
          this.totalRecords = this.paginator.total;
          this.totalPages = Math.ceil(this.totalRecords / this.filtermodel.pagesize);
        }

        this.cd.detectChanges();
      },
      error: (error: any) => {
        this.isLoading = false;
        this.initdone = true;
        this.items = [];
        this.paginator.total = 0;
        this.totalRecords = 0;
        this.totalPages = 0;
        this.cd.detectChanges();
      }
    });
  }

  sort(event: any): void {
    this.filtermodel.sortby = event;
    this.filterdata();
  }

  onPageChange(event: any): void {
    const page = typeof event === 'number' ? event : event.page;
    this.currentPage = page;
    this.filterdata();
  }

  edit(id: string, data?: TableRow): void {
    // Check edit access before allowing business type editing
    if (!this.canEdit) {
      this.showErrorToast('You do not have permission to edit business types. Please contact your administrator for access.');
      return;
    }
    this.selectedBusinessTypeId = id;
    this.selectedBusinessTypeData = data || null;
    this.isEditModalOpen = true;
  }

  onEditModalClose(): void {
    this.isEditModalOpen = false;
    this.selectedBusinessTypeId = '';
    this.selectedBusinessTypeData = null;

    // Reset the form data in the common-edit component
    const commonEditComponent = this.commonEditComponent();
    if (commonEditComponent) {
      commonEditComponent.resetFormData();
    }
  }

  onBusinessTypeUpdated(event: any): void {
    if (event.success !== false && event.status !== false && !event.error) {
      this.showSuccessToast(event.message || 'Business type saved successfully');
      this.filterdata();
      this.onEditModalClose();
    } else {
      this.showErrorToast(event.message || 'Failed to save business type');
      // Don't close modal or reload data on error
    }
  }

  onActionClicked(event: any): void {
    if (event.option.label === 'Edit') {
      this.edit(event.row._id || event.row.id, event.row);
    }
    // Add delete logic if needed
  }

  reset_filters(): void {
    this.filters.status = "";
    this.filters.code = "";
    this.filters.name = "";
    this.currentPage = 1;
    this.filterdata();
  }

  add_new(): void {
    // Check create access before allowing new business type creation
    if (!this.canCreate) {
      this.showErrorToast('You do not have permission to create new business types. Please contact your administrator for access.');
      return;
    }
    this.edit('');
  }

  onSaveResult(event: any) {
    if (event.success !== false && event.status !== false) {
      this.showSuccessToast('Record  Updated Successfully');
    } else {
      this.showErrorToast('Failed to update record');
    }
  }

  // Local toast methods
  private showSuccessToast(message: string): void {
    this.showToast = false; // Reset first

    // Use setTimeout to ensure proper rendering
    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = "success";
      this.showToast = true;
      this.cd.markForCheck();
      this.cd.detectChanges();
    }, 10);
  }

  private showErrorToast(message: string): void {
    this.showToast = false; // Reset first

    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = "error";
      this.showToast = true;
      this.cd.markForCheck();
      this.cd.detectChanges();
    }, 10);
  }

  onToastClosed(): void {
    this.showToast = false;
    this.cd.detectChanges();
  }

  onCodeChange(value: string): void {
    this.filters.code = value;
    this.currentPage = 1; // Reset to first page when filtering
    this.filterdata();
  }

  onNameChange(value: string): void {
    this.filters.name = value;
    this.currentPage = 1; // Reset to first page when filtering
    this.filterdata();
  }

  onStatusChange(value: any): void {
    this.filters.status = value;
    this.currentPage = 1; // Reset to first page when filtering
    this.filterdata();
  }
}


