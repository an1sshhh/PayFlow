import { Component, inject, OnInit, ChangeDetectorRef, viewChild } from "@angular/core";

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
import { EditAcquirerComponent } from "./components/edit-acquirer/edit-acquirer.component";
import { VmsToastComponent } from "../shared/components/notification-components/vms-toast/vms-toast.component";
import { Subject, takeUntil } from "rxjs";
import { SimpleAccessService } from "../shared/services/simpleaccess.service";

interface Acquirer {
  id: string; // Changed from _id to id to match TableRow
  _id: string;
  code: string;
  name: string;
  type: string;
  basecurrency: string;
  status: boolean | string;
  pay_type: string;
  created_at: string | null;
}

@Component({
  selector: "app-acquirer-config",
  standalone: true,
  imports: [
    VmsButtonComponent,
    VmsTableComponent,
    VmsFiltersComponent,
    VmsSearchBarComponent,
    VmsPaginationComponent,
    VmsModalComponent,
    EditAcquirerComponent,
    VmsToastComponent
],
  templateUrl: "./acquirer-config.component.html",
  styleUrl: "./acquirer-config.component.scss",
})
export class AcquirerConfigComponent implements OnInit {
  filtermodel: {
    model: string;
    filters: Record<string, string | boolean | unknown>; // NOSONAR
    sortby: string;
    page: number;
    pagesize: number;
    sortdirection: number;
    search: string;
    fields: string[];
  } = {
      model: "acquirer",
      filters: {},
      sortby: "updatedAt",
      page: 0,
      pagesize: 10,
      sortdirection: -1,
      search: "",
      fields: [
        "_id",
        "code",
        "name",
        "basecurrency",
        "type",
        "pay_type",
        "status",
      ],
    };

  filters: {
    code: string;
    name: string;
    status: string;
  } = {
      code: "",
      name: "",
      status: "",
    };

  private readonly ApiService = inject(ApiService);
  private readonly router: Router = inject(Router);
  private readonly cdr = inject(ChangeDetectorRef);
  API_URL = environment.apiUrl;

  acquirers: Acquirer[] = [];
  allAcquirers: Acquirer[] = [];
  isLoading = false;
  totalRecords = 0;
  totalPages = 0;
  currentPage = 1;

  isModalOpen = false;
  selectedAcquirerId?: string;
  selectedAcquirerData?: Acquirer;
  modalMode: 'create' | 'edit' | 'view' = 'edit';
  modalTitle = 'Edit Acquirer';

  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';

  columns: TableColumn[] = [
    { key: "code", label: "Code" },
    { key: "name", label: "Name" },
    { key: "type", label: "Type" },
    { key: "basecurrency", label: "Base Currency" },
    { key: "pay_type", label: "Pay Type" },
    {
      key: "status", label: "Status", type: "badge", badgeMapping:
      {
        colors: {
          true: 'green',
          false: 'red',
          null: 'orange',
          Active: 'green',
          Suspended: 'red',
          InActive: 'orange',
        }
      }
    },
  ];

  tableOptions: ActionOption[] = [
    {
      label: "Edit",
      binding: ["id"],
      icon: "edit",
    },
  ];

  filterList: FilterList[] = [];

  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  editAccess: boolean = false;

  readonly vmsFilters = viewChild(VmsFiltersComponent);

  ngOnInit(): void {
    this.filterdata();
    this.loadFilterOptions();
    this.simpleAccessService.getData("Configurations", "Acquirer Configuration").pipe(takeUntil(this.destroy$)).subscribe(data => {

      if (data?.access?.includes("Edit")) {
        this.editAccess = true;
      }
      this.cdr.detectChanges();
    });
  }


  filterdata() {
    this.isLoading = true;
    this.filtermodel.filters = {};
    if (this.filters.code) {
      this.filtermodel.filters["code"] = "/" + this.filters.code + "/";
    }
    if (this.filters.name) {
      this.filtermodel.filters["name"] = "/" + this.filters.name + "/";
    }
    if (this.filters.status) {
      if (this.filters.status === "true") {
        this.filtermodel.filters["status"] = true;
      } else if (this.filters.status === "false") {
        this.filtermodel.filters["status"] = false;
      } else if (this.filters.status === "null") {
        this.filtermodel.filters["status"] = null;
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
        // Handle new API response structure
        if (res.status && res.data?.items && res.pagination) {
          const responseData = res.data.items || [];
          this.allAcquirers = responseData.map((item: Acquirer) => ({
            ...item,
            id: item._id, // Map _id to id for the table
            status: item.status === true ? "Active" : item.status === false ? "Suspended" : "InActive", // NOSONAR // NESTED TERNARY
          }));
          this.acquirers = [...this.allAcquirers];
          this.totalRecords = res.pagination.totalItems || 0;
          this.totalPages = res.pagination.totalPages || 0;
          this.currentPage = res.pagination.currentPage || 1;
        } else {
          // Handle error or empty response
          this.allAcquirers = [];
          this.acquirers = [];
          this.totalRecords = 0;
          this.totalPages = 0;
          this.currentPage = 1;
        }
      },
      error: (err) => {
        console.error("error", err);
        this.isLoading = false;
        this.cdr.detectChanges();
      },
      complete: () => {
        this.isLoading = false;
        this.cdr.detectChanges();
      },
    });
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
          { id: 2, itemName: "Suspended" },
          { id: 3, itemName: "InActive" }
        ],
      },
    ];
  }

  onApplyFilter(event: {
    status?: { id: number; itemName: string };
    value?: string;
  }) {
    this.filtermodel.page = 0;
    if (event.status) {
      if (event.status.itemName === "Active") {
        this.filters.status = "true";
      } else if (event.status.itemName === "Suspended") {
        this.filters.status = "false";
      } else if (event.status.itemName === "InActive") {
        this.filters.status = "null";
      } else {
        this.filters.status = "";
      }
    } else {
      this.filters.status = "";
    }
    this.filterdata();
  }

  navigateToCreate(): void {
    this.selectedAcquirerId = undefined;
    this.selectedAcquirerData = undefined;
    this.modalMode = 'create';
    this.modalTitle = 'Create Acquirer';

    // Force recreation of the modal component (destroy if present), then open on next microtask
    this.isModalOpen = false;
    this.cdr.detectChanges();

    Promise.resolve().then(() => {
      this.isModalOpen = true;
      this.cdr.detectChanges();
    });

  }

  onPageChange(event: { page: number, pageSize: number }) {
    this.filtermodel.page = event.page;
    this.filtermodel.pagesize = event.pageSize;
    this.currentPage = event.page;
    this.filterdata();
  }

  onSearch(event: Event) {
    const query = (event.target as HTMLInputElement).value.toLowerCase();
    this.filtermodel.search = query;
    this.filtermodel.page = 0;
    this.filterdata();
  }

  // Search by CODE using vms-search-bar
  onCodeSearch(value: string) {
    this.filters.code = value;
    this.filtermodel.page = 0;
    this.filterdata();
  }

  // Search by Name using vms-search-bar
  onNameSearch(value: string) {
    this.filters.name = value;
    this.filtermodel.page = 0;
    this.filterdata();
  }

  // Reset search filters
  resetSearchFilters() {
    this.filters.code = "";
    this.filters.name = "";
    this.filters.status = "";
    this.filtermodel.page = 0;
    this.currentPage = 1;

    // Also clear dropdown selections in VMS Filters
    this.vmsFilters()?.resetFilters();

    // Fallback: force re-render of filters to guarantee UI reset
    const currentFilterList = [...this.filterList];
    this.filterList = [];
    this.cdr.detectChanges();
    setTimeout(() => {
      this.filterList = currentFilterList;
      this.cdr.detectChanges();
    }, 0);

    this.filterdata();
  }

  onTableAction(event: any) {
    if (event.option.label === "Edit") {
      // Ensure modal is destroyed before setting inputs so it initializes cleanly
      this.isModalOpen = false;
      this.cdr.detectChanges();

      this.selectedAcquirerId = event.row.id;
      this.selectedAcquirerData = event.row;
      this.modalMode = 'edit';
      this.modalTitle = 'Edit Acquirer';

      // Open on next microtask and run change detection
      Promise.resolve().then(() => {
        this.isModalOpen = true;
        this.cdr.detectChanges();
      });
    }
  }
  closeModal() {
    this.isModalOpen = false;
    this.selectedAcquirerId = undefined;
    this.selectedAcquirerData = undefined;
    this.modalMode = 'edit';
    this.modalTitle = 'Edit Acquirer';
    this.cdr.detectChanges();
  }

  onModalSave(event: any) {
    if (event.status) {
      this.showSuccessToast(event.message || 'Acquirer saved successfully!');
      this.filterdata(); // Refresh the data
      setTimeout(() => {
        this.closeModal(); // Close modal after toast
      }, 500);
    } else {
      this.showErrorToast(event.message || 'Failed to Save Acquirer.');
      this.closeModal();
    }
  }

  onModalCancel(event: any) {
    if (event === null || event === undefined) {
      this.closeModal();
      return;
    }
    else if (event.status === false && event.message) {
      this.showErrorToast(event.message);
    } else if (event.status === false) {
      this.showErrorToast('Failed to Save Acquirer.');
    }
    this.closeModal();
  }

  private showSuccessToast(message: string): void {
    this.toastMessage = message;
    this.toastType = 'success';
    this.showToast = true;
    this.cdr.detectChanges();
  }
  onToastClosed(): void {
    this.showToast = false;
    this.cdr.detectChanges();
  }

  private showErrorToast(message: string): void {
    this.toastMessage = message;
    this.toastType = 'error';
    this.showToast = true;
    this.cdr.detectChanges();
  }
}
