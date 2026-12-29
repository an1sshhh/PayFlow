import { Component, inject, OnInit, ChangeDetectorRef } from "@angular/core";

import { ApiService } from "../shared/services/api.service";
import { environment } from "../../environments/environment";
import {
  ActionOption,
  DropdownItem,
  FilterList,
  FilterValue,
  PfButtonComponent,
  PfFilterPillComponent,
  PfInputComponent,
  PfModalComponent,
  PfPaginationComponent,
  PfTableComponent,
  PfToastComponent,
  TableColumn,
} from "../ui";
import { PfFilterFieldComponent } from "../ui/filters/filter-field.component";
import { EditAcquirerComponent } from "./components/edit-acquirer/edit-acquirer.component";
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
    PfButtonComponent,
    PfFilterFieldComponent,
    PfFilterPillComponent,
    PfInputComponent,
    PfModalComponent,
    PfPaginationComponent,
    PfTableComponent,
    PfToastComponent,
    EditAcquirerComponent,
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
  modalTitle = 'Edit acquirer';

  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';

  columns: TableColumn[] = [
    { key: "code", label: "Code", card: "summary" },
    { key: "name", label: "Name", card: "title" },
    {
      key: "status", label: "Status", type: "badge",
      badgeMapping: { colors: { Active: "success", Suspended: "danger", Inactive: "neutral" } },
    },
    { key: "type", label: "Type" },
    { key: "basecurrency", label: "Base currency", card: "summary" },
    { key: "pay_type", label: "Pay type" },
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

  /** What the open name or code pill holds. It counts once Apply is pressed. */
  draft = '';
  /** The choice in the open status filter. It counts once Apply is pressed. */
  statusDraft?: DropdownItem;
  isStatusFilterOpen = false;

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
            status: item.status === true ? "Active" : item.status === false ? "Suspended" : "Inactive", // NOSONAR // NESTED TERNARY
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
        config: {
          type: "select",
          get: "itemName",
          enableSearch: false,
          isMulti: false,
        },
        data: [
          { id: 1, itemName: "Active" },
          { id: 2, itemName: "Suspended" },
          { id: 3, itemName: "Inactive" }
        ],
      },
    ];
  }

  private get appliedStatus(): DropdownItem | undefined {
    const name = ({ true: "Active", false: "Suspended", null: "Inactive" } as Record<string, string>)[this.filters.status];
    return this.filterList[0]?.data.find(option => option.itemName === name);
  }

  get statusText(): string {
    return String(this.appliedStatus?.itemName ?? "");
  }

  openStatusFilter(): void {
    this.statusDraft = this.appliedStatus;
    this.isStatusFilterOpen = true;
  }

  onStatusPicked(value: FilterValue): void {
    this.statusDraft = (value as DropdownItem | null) ?? undefined;
  }

  onApplyFilter(event: { status?: DropdownItem }) {
    this.filtermodel.page = 0;
    if (event.status) {
      if (event.status.itemName === "Active") {
        this.filters.status = "true";
      } else if (event.status.itemName === "Suspended") {
        this.filters.status = "false";
      } else if (event.status.itemName === "Inactive") {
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
    this.modalTitle = 'Add acquirer';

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

  // Search by code
  onCodeSearch(value: string) {
    this.filters.code = value;
    this.filtermodel.page = 0;
    this.filterdata();
  }

  // Search by name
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
      this.modalTitle = 'Edit acquirer';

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
    this.modalTitle = 'Edit acquirer';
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
      this.showErrorToast(event.message || 'Failed to save acquirer.');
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
      this.showErrorToast('Failed to save acquirer.');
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
