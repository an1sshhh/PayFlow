import {
  Component,
  inject,
  OnInit,
  ChangeDetectorRef,
  OnDestroy
} from '@angular/core';

import { FormsModule } from '@angular/forms';
import { Router, RouterModule } from '@angular/router';
import { ApiService } from '../shared/services/api.service';
import { environment } from '../../environments/environment';
import { Subject, takeUntil } from 'rxjs';

// VMS Components
import { VmsButtonComponent } from '../shared/components/forms-components/vms-button/vms-button.component';
import { VmsInputComponent } from '../shared/components/forms-components/vms-input/vms-input.component';
import { VmsTableComponent, TableRow, TableColumn, ActionOption } from '../shared/components/data-components/vms-table/vms-table.component';
import { VmsModalComponent } from '../shared/components/layout-components/vms-modal/vms-modal.component';
import { VmsPaginationComponent } from '../shared/components/navigation-components/vms-pagination/vms-pagination.component';
import { VmsToastComponent } from '../shared/components/notification-components/vms-toast/vms-toast.component';
import { EditCardTokenComponent } from './components/edit-card-token/edit-card-token.component';
import { SimpleAccessService } from '../shared/services/simpleaccess.service';

// TypeScript interfaces
interface CardTokenDetails extends TableRow {
  _id: string;
  mask_card_details: string;
  is_blocked: boolean | string;
  created_at: Date | string;
  updated_at: Date | string;
  updated_by?: string;
}

interface CardTokenFilters {
  [key: string]: any;
  _id: string;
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
    VmsTableComponent,
    VmsModalComponent,
    VmsPaginationComponent,
    EditCardTokenComponent,
    VmsToastComponent
],
  templateUrl: './card-token.component.html',
  styleUrl: './card-token.component.scss'
})
export class CardTokenComponent implements OnInit, OnDestroy {
  // Access control properties
  canEdit = false;
  canView = false;
  canCreate = false;
  canDelete = false;
  canExport = false;
  componentTitle = 'Masters-Card Token'; // This should match the component title in your access control system
  access: any[] = []; // Store the access array directly from SimpleAccessService

  // Services
  private readonly apiService = inject(ApiService);
  private readonly router = inject(Router);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly simpleAccessService = inject(SimpleAccessService);
  private readonly destroy$ = new Subject<void>();

  // Environment
  API_URL = environment.apiUrl;

  // Data properties
  items: CardTokenDetails[] = [];
  allItems: CardTokenDetails[] = [];
  isLoading = false;
  totalRecords = 0;
  totalPages = 0;
  currentPage = 1;

  // Filter model
  filtermodel: FilterModel = {
    model: "mst_card_token_details",
    filters: {},
    sortby: "updated_at",
    page: 0,
    pagesize: 10,
    sortdirection: -1,
    search: "",
    fields: ["_id", "mask_card_details", "is_blocked", "created_at", "updated_at", "updated_by"]
  };

  // Filters
  filters: CardTokenFilters = {
    _id: ""
  };

  // Export functionality
  filterreport: string = "";

  get filterreportUrl(): string {
    return this.filterreport;
  }

  // Math utility for template
  Math = Math;

  // Modal state
  isEditModalOpen = false;
  selectedTokenId = '';
  selectedTokenData: any = null;
  isEdit = true; // Set based on your access logic

  // Toast properties
  showToast = false;
  toastMessage = "";
  toastType: "success" | "error" | "warning" | "info" = "success";

  // Table configuration
  columns: TableColumn[] = [
    { key: '_id', label: 'ID' },
    { key: 'mask_card_details', label: 'Card Data' },
    { key: 'is_blocked_display', label: 'Status', type: 'badge' },
    { key: 'updated_at_display', label: 'Updated At' },
    { key: 'updated_by', label: 'Updated By' }
  ];

  tableOptions: ActionOption[] = [
    {
      label: "Edit",
      icon: "edit"
    }
  ];

  ngOnInit(): void {
    this.initializeAccessControl();
    this.loadInitialData();
  }

  /**
   * Initialize access control permissions for the card token component
   */
  private initializeAccessControl(): void {
    this.simpleAccessService.getData("Masters", "Card Token").pipe(takeUntil(this.destroy$)).subscribe(data => {

      if (data?.access) {
        this.access = data.access;


        // Update access control flags based on access array
        this.canView = this.access.includes('View') || this.access.includes('read') || this.access.includes('write');
        this.canEdit = this.access.includes('Edit') || this.access.includes('write');
        this.canCreate = this.access.includes('create') || this.access.includes('add') || this.access.includes('write') || this.access.includes('Edit');
        this.canDelete = this.access.includes('delete') || this.access.includes('remove') || this.access.includes('write');
        this.canExport = this.access.includes('Export') || this.access.includes('export') || this.access.includes('write');

      } else {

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

  loadInitialData(): void {
    this.filterdata();
    this.roleaccess();
  }

  roleaccess(): void {
    // Implement role access logic based on your auth system
    this.isEdit = true; // Set based on actual permissions
  }

  filterdata(): void {
    this.isLoading = true;

    // Build filters - simple approach like old code
    this.filtermodel.filters = {};

    if (this.filters._id != "") {
      this.filtermodel.filters["_id"] = this.filters._id;
    }

    // Build filter report string for export
    let filter = "";
    Object.keys(this.filters).forEach((filt: string, index) => {
      if (index == 0) {
        if (this.filters[filt]) {
          filter += `${filt}=${this.filters[filt]}`;
        }
      } else {
        if (this.filters[filt]) { // NOSONAR
          filter += `&${filt}=${this.filters[filt]}`;
        }
      }
    });

    this.filterreport = filter;

    // Set current page
    this.apiService.post(`${this.API_URL}/base/filter`, this.filtermodel)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (response: any) => {

          if (response?.status && response.data?.items) {
            this.items = response.data.items.map((item: any) => this.transformDataForDisplay(item));
            this.totalRecords = response.pagination?.totalItems || 0;
            this.totalPages = response.pagination?.totalPages || 0;
            this.currentPage = response.pagination?.currentPage || 1;
          } else {
            this.items = [];
            this.totalRecords = 0;
            this.totalPages = 0;
          }

          this.isLoading = false;
          this.cdr.detectChanges();
        },
        error: (error: any) => {
          console.error('Error loading card token details:', error);

          this.items = [];
          this.totalRecords = 0;
          this.isLoading = false;
          this.cdr.detectChanges();
        }
      });
  }

  transformDataForDisplay(item: any): CardTokenDetails {
    return {
      ...item,
      is_blocked_display: item.is_blocked ? 'Blocked' : 'Active',
      updated_at_display: item.updated_at ?
        new Date(item.updated_at).toLocaleDateString('en-GB', {
          day: '2-digit',
          month: '2-digit',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit'
        }) : 'N/A',
      created_at_display: item.created_at ?
        new Date(item.created_at).toLocaleDateString('en-GB', {
          day: '2-digit',
          month: '2-digit',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit'
        }) : 'N/A'
    };
  }

  onFilterChange(): void {
    this.currentPage = 1; // Reset to first page when filtering
    this.filterdata();
  }

  onSearch(searchTerm: string | Event): void {
    // Removed global search - only use ID filter
  }

  onApplyFilter(filters: any): void {
    // Removed general filter - only use ID filter

  }

  onPageChange(event: any): void {
    const page = typeof event === 'number' ? event : event.page;
    this.currentPage = page;
    this.filtermodel.page = event.page; // Convert to 0-based indexing for API
    this.filtermodel.pagesize = event.pageSize;
    this.filterdata();
  }

  onActionClicked(event: any): void {

    if (event.option && event.option.label === 'Edit') {
      this.edit(event.row._id);
    } else if (event.option && event.option.label === 'Block/Unblock') {
      this.toggleBlock(event.row);
    }
  }

  edit(id: string): void {
    // Check edit access before allowing card token editing
    if (!this.canEdit) {
      this.showErrorToast('You do not have permission to edit card tokens. Please contact your administrator for access.');
      return;
    }
    this.selectedTokenId = id;
    this.selectedTokenData = this.items.find(item => item._id === id);
    this.isEditModalOpen = true;
  }

  toggleBlock(cardToken: CardTokenDetails): void {
    // Check edit access before allowing status change
    if (!this.canEdit) {
      this.showErrorToast('You do not have permission to change card token status. Please contact your administrator for access.');
      return;
    }
    // Implement block/unblock functionality
    const newStatus = !cardToken.is_blocked;

    const updateData = {
      model: 'mst_card_token_details',
      data: {
        _id: cardToken._id,
        is_blocked: newStatus
      }
    };

    this.apiService.post(`${this.API_URL}/user_management/create`, updateData)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (response: any) => {
          this.showSuccessToast('Card token status updated successfully');
          this.filterdata(); // Refresh data
        },
        error: (error: any) => {
          this.showErrorToast('Failed to update card token status');
          console.error('Error updating block status:', error);
        }
      });
  }

  onTokenUpdated(updatedToken: any): void {
    this.filterdata(); // Refresh the data
    this.onEditModalClose();
  }

  onEditModalClose(): void {
    this.isEditModalOpen = false;
    this.selectedTokenId = '';
    this.selectedTokenData = null;
  }

  add_new(): void {
    // Check create access before allowing new card token creation
    if (!this.canCreate) {
      this.showErrorToast('You do not have permission to create new card tokens. Please contact your administrator for access.');
      return;
    }
    this.edit('');
  }

  reset_filters(): void {
    this.filters = {
      _id: ""
    };
    this.currentPage = 1;
    this.filtermodel.page = 0;
    this.filterdata();
  }

  // Debug method to test ID filter
  testFilter(id: string): void {

    // Test if any items match by ID only
    const matchingItems = this.items.filter(item => // NOSONAR
      item._id.toLowerCase().includes(id.toLowerCase())
    );
  }

  exportToCSV(): void {
    // Check export access before allowing CSV export
    if (!this.canExport) {
      this.showErrorToast('You do not have permission to export data. Please contact your administrator for access.');
      return;
    }
    const exportUrl = `${this.API_URL}/base/getMstCardTokenLogs?${this.filterreport}`;
    window.open(exportUrl, '_blank');
  }

  saveResult(event: any) {
    if (event.status) {
      this.showSuccessToast('Record Updated Successfully');
    } else {
      this.showErrorToast('Failed to update record');
    }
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
}


