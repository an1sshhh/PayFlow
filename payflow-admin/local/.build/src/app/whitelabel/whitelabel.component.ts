import { Component, inject, OnInit, ChangeDetectorRef } from "@angular/core";

import { ApiService } from "../shared/services/api.service";
import { environment } from "../../environments/environment";
import { VmsButtonComponent } from "../shared/components/forms-components/vms-button/vms-button.component";
import {
  ActionOption,
  TableColumn,
  VmsTableComponent,
} from "../shared/components/data-components/vms-table/vms-table.component";
import {
  FilterList,
  VmsFiltersComponent,
} from "../shared/components/navigation-components/vms-filters/vms-filters.component";
import { VmsSearchBarComponent } from "../shared/components/forms-components/vms-search-bar/vms-search-bar.component";
import { Router } from "@angular/router";
import { VmsPaginationComponent } from "../shared/components/navigation-components/vms-pagination/vms-pagination.component";
import { VmsModalComponent } from "../shared/components/layout-components/vms-modal/vms-modal.component";
import { EditWhitelabelComponent } from "./components/edit-whitelabel/edit-whitelabel.component";
import { VmsToastComponent } from "../shared/components/notification-components/vms-toast/vms-toast.component";

interface Whitelabel {
  id: string; // Changed from _id to id to match TableRow
  _id: string;
  app_name: string;
  url: string;
  merchanturl: string;
  color: string;
  desc: string;
  logo: string;
  status: boolean | string;
  created_at: string | null;
}
@Component({
  selector: 'app-whitelabel',
  standalone: true,
  imports: [
    VmsButtonComponent,
    VmsTableComponent,
    VmsFiltersComponent,
    VmsSearchBarComponent,
    VmsPaginationComponent,
    VmsModalComponent,
    EditWhitelabelComponent,
    VmsToastComponent
],
  templateUrl: './whitelabel.component.html',
  styleUrl: './whitelabel.component.scss'
})
export class WhitelabelComponent implements OnInit {
  filtermodel: {
    model: string;
    filters: Record<string, string | boolean | any>; // NOSONAR
    sortby: string;
    page: number;
    pagesize: number;
    sortdirection: number;
    search: string;
    fields: string[];
  } = {
      model: "whitelabel",
      filters: {},
      sortby: "_id",
      page: 0,
      pagesize: 10,
      sortdirection: -1,
      search: "",
      fields: ["app_name", "url", "desc", "logo", "createdAt"],
    };

  filters: {
    app_name: string;
    url: string;
    status: string;
  } = {
      app_name: "",
      url: "",
      status: "",
    };

  private readonly ApiService = inject(ApiService);
  private readonly router: Router = inject(Router);
  private readonly cdr = inject(ChangeDetectorRef);
  API_URL = environment.apiUrl;

  whitelabels: Whitelabel[] = [];
  allWhitelabels: Whitelabel[] = [];
  isLoading = false;
  totalRecords = 0;
  totalPages = 0;
  currentPage = 1;

  // Modal properties
  isModalOpen = false;
  modalMode: 'create' | 'view' | 'edit' = 'create';
  selectedWhitelabelId: string | null = null;
  selectedWhitelabelData: any = null; // Add this property

  // Toast properties
  showToast = false;
  toastMessage = "";
  toastType: "success" | "error" | "warning" | "info" = "success";


  columns: TableColumn[] = [
    { key: "app_name", label: "APP NAME" },
    { key: "url", label: "URL" },
    { key: "desc", label: "DESC" },
    { key: "logo", label: "LOGO", type: "img" },
  ];

  tableOptions: ActionOption[] = [
    {
      label: "Edit",
      binding: ["id"],
      icon: "edit",
    },
  ];

  filterList: FilterList[] = [];

  ngOnInit(): void {
    this.filterdata();
    this.loadFilterOptions();
  }


  filterdata() {
    this.isLoading = true;
    this.filtermodel.filters = {};
    if (this.filters.app_name) {
      this.filtermodel.filters["app_name"] = "/" + this.filters.app_name + "/";
    }
    if (this.filters.url) {
      this.filtermodel.filters["url"] = "/" + this.filters.url + "/";
    }
    if (this.filters.status) {
      this.filtermodel.filters["status"] = this.filters.status == "true";
    }

    this.ApiService.post(
      this.API_URL + "/base/filter",
      this.filtermodel
    ).subscribe({
      next: (res: any) => {
        // Handle new API response structure
        if (res.status && res.data && res.pagination) {
          const responseData = res.data.items ?? [];
          this.allWhitelabels = responseData.map((item: Whitelabel) => ({
            ...item,
            id: item._id, // Map _id to id for the table
            status: item.status ? "Active" : "Inactive",
            logo: `${this.API_URL}/coupon_mgmt/assets/image/whitelabel/${item._id}` // Image URL for the img type
          }));
          this.whitelabels = [...this.allWhitelabels];
          this.totalRecords = res.pagination.totalItems ?? 0;
          this.totalPages = res.pagination.totalPages ?? 0;
          this.currentPage = res.pagination.currentPage ?? 1;
        } else {
          // Handle error or empty response
          this.allWhitelabels = [];
          this.whitelabels = [];
          this.totalRecords = 0;
          this.totalPages = 0;
          this.currentPage = 1;
        }
      },
      error: (err) => {
        console.error("error", err);
        this.showErrorToast('Failed to load whitelabel data. Please try again.');
        this.isLoading = false;
        this.cdr.detectChanges();
      },
      complete: () => {
        this.isLoading = false;
        this.cdr.detectChanges();
      },
    });
  }
  onCodeSearch(event: string) {
    this.filters.app_name = event;
    this.filtermodel.page = 0;
    this.filterdata();
  }

  onDescriptionSearch(event: string) {
    this.filters.url = event;
    this.filtermodel.page = 0;
    this.filterdata();
  }


  loadFilterOptions(): void {
    this.filterList = [
      // {
      //   label: "Status",
      //   key: "status",
      //   icon: "info_black.svg",
      //   config: {
      //     type: "select",
      //     get: "itemName",
      //     enableSearch: true,
      //     isMulti: false,
      //   },
      //   data: [
      //     { id: 1, itemName: "Active" },
      //     { id: 2, itemName: "Inactive" },
      //   ],
      // },
    ];
  }

  onApplyFilter(event: {
    status?: { id: number; itemName: string };
    value?: string;
  }) {
    this.filtermodel.page = 0;
    if (event.status) {
      this.filters.status = event.status.itemName === "Active" ? "true" : "false";
    } else {
      this.filters.status = "";
    }
    this.filterdata();
  }

  navigateToCreate(): void {
    this.openModal('create');
  }

  // Modal methods
  openModal(mode: 'create' | 'view' | 'edit', id?: string, rowData?: any): void {
    this.modalMode = mode;
    this.selectedWhitelabelId = id ?? null;
    this.selectedWhitelabelData = rowData ?? null;

    this.isModalOpen = true;
  }

  closeModal(result?: any): void {
    this.isModalOpen = false;
    this.selectedWhitelabelId = null;
    this.selectedWhitelabelData = null;

    // Handle toast messages from modal result immediately
    if (result && result.status === true) {
      // Show success toast immediately after modal closes
      setTimeout(() => {
        this.showSuccessToast(result.message ?? 'Operation completed successfully!');
      }, 100);
    } else if (result && result.status === false) {
      this.showErrorToast(result.message ?? 'Operation failed. Please try again.');
    }

    // Refresh data after modal closes to reflect any changes
    if (result && result.status === true) {
      this.filterdata();
    }
  }



  onTableAction(event: { option: ActionOption; row: any }): void {
    const { option, row } = event;
    const action = option.label.toLowerCase();

    switch (action) {
      case 'view':
        this.openModal('view', row.id, row);
        break;
      case 'edit':
        this.openModal('edit', row.id, row);
        break;
      case 'delete':
        this.handleDelete(row.id);
        break;
    }
  }

  private handleDelete(id: string): void {
    if (confirm('Are you sure you want to delete this whitelabel?')) {
      // Implement delete logic here
      // After successful deletion, refresh the data
      this.filterdata();
    }
  }

  onPageChange(event: { page: number, pageSize: number }) {
    this.filtermodel.page = event.page;
    this.filtermodel.pagesize = event.pageSize;
    this.currentPage = event.page;
    this.filterdata();
  }

  reset(): void {
    this.filters = {
      app_name: "",
      url: "",
      status: "",
    };

    this.filtermodel.page = 0;
    this.filtermodel.pagesize = 10;

    this.filtermodel.search = "";

    this.filtermodel.filters = {};

    this.filterdata();
  }

  getModalTitle(): string {
    switch (this.modalMode) {
      case 'create':
        return 'Create Whitelabel';
      case 'view':
        return 'View Whitelabel';
      case 'edit':
        return 'Edit Whitelabel';
      default:
        return 'Whitelabel';
    }
  }

  // Toast methods following KYC configuration pattern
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

