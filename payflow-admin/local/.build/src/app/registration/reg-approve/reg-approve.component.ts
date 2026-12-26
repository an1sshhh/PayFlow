import { Component, inject, OnInit, ChangeDetectorRef, viewChild } from "@angular/core";

import { ApiService } from "../../shared/services/api.service";
import { environment } from "../../../environments/environment";
import { VmsModalComponent } from "../../shared/components/layout-components/vms-modal/vms-modal.component";
import {
  ActionOption,
  TableColumn,
  VmsTableComponent,
} from "../../shared/components/data-components/vms-table/vms-table.component";
import {
  FilterList,
  VmsFiltersComponent,
} from "../../shared/components/navigation-components/vms-filters/vms-filters.component";
import { Router } from "@angular/router";
import { VmsPaginationComponent } from "../../shared/components/navigation-components/vms-pagination/vms-pagination.component";
import { RegApproveModalComponent } from "./reg-approve-modal/reg-approve-modal.component";
import { VmsSpinnerComponent } from "../../shared/components/ui-components/vms-spinner/vms-spinner.component";
import { VmsToastComponent } from "../../shared/components/notification-components/vms-toast/vms-toast.component";
import { SimpleAccessService } from "../../shared/services/simpleaccess.service";
import { VmsSearchBarComponent } from "../../shared/components/forms-components/vms-search-bar/vms-search-bar.component";
import { Subject, takeUntil } from "rxjs";
import { VmsButtonComponent } from "../../shared/components/forms-components/vms-button/vms-button.component";


interface Approve {
  id: string; // Changed from _id to id to match TableRow
  _id: string;
  name: string;
  email: string;
  phone: string;
  type: string;
  basecurrency: string;
  status: boolean | string;
  pay_type: string;
  created_at: string | null;
}

@Component({
  selector: 'app-reg-approve',
  imports: [
    VmsTableComponent,
    VmsFiltersComponent,
    VmsPaginationComponent,
    VmsModalComponent,
    RegApproveModalComponent,
    VmsSpinnerComponent,
    VmsToastComponent,
    VmsSearchBarComponent,
    VmsButtonComponent
],
  templateUrl: './reg-approve.component.html',
  styleUrl: './reg-approve.component.scss'
})
export class RegApproveComponent implements OnInit {
  filtermodel: {
    model: string;
    filters: Record<string, string | boolean | any>; // NOSONAR - 'any' used for flexible filter values
    sortby: string;
    page: number;
    pagesize: number;
    sortdirection: number;
    search: string;
    fields: string[];
  } = {
      model: "merchant_registration",
      filters: {},
      sortby: "_id",
      page: 0,
      pagesize: 10,
      sortdirection: -1,
      search: "",
      fields: [
        "status",
        "fname",
        "lname",
        "phone",
        "email",
        "company_name",
        "name",
        "email_id",
        "phone_number",
        "approver_status"
      ],
    };

  filters: {
    name: string;
    status: string;
    email: string;
    phone: string;
  } = {
      name: "",
      status: "",
      email: "",
      phone: "",
    };

  paginator = {
    page: 1,
    pageSize: 10,
    total: 0
  };


  private readonly ApiService = inject(ApiService);
  private readonly router: Router = inject(Router);
  private readonly cdr = inject(ChangeDetectorRef);
  API_URL = environment.apiUrl;

  acquirers: Approve[] = [];
  allAcquirers: Approve[] = [];
  isLoading = false;
  totalRecords = 0;
  totalPages = 0;
  currentPage = 1;
  isEditModalOpen = false;
  selectedRuleId = '';
  selectedRegistrationData: any = null;

  // Tracks whether the user has typed into the search bar (for Reset button gating)
  searchTouched = false;
   
  //duplicate hasActiveFilters
  // Reset is enabled only when the search input has text or a status filter is applied
  // get hasActiveFilters(): boolean {
  //   return this.searchTouched || this.filters.status !== '' || this.filtermodel.search !== '';
  // }

  // Toast properties
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';

  columns: TableColumn[] = [
    { key: "name", label: "NAME" },
    { key: "email_id", label: "EMAIL" },
    { key: "phone_number", label: "PHONE" },
    { key: "company_name", label: "COMPANY NAME" },
    {
      key: "approver_status", label: "STATUS", type: "badge", badgeMapping: {
        colors: {
          UNAPPROVED: 'orange',
          APPROVED: 'green',
          REJECTED: 'red',
          'UNDER APPROVED': '',
        }
      }
    },
  ];



  filterList: FilterList[] = [];
  private  readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  readonly vmsFilters = viewChild(VmsFiltersComponent);
  readonly searchBar = viewChild(VmsSearchBarComponent);
  editAccess: boolean = false;
  tableOptions: ActionOption[] = [];
  ngOnInit(): void {

    this.filterdata();
    this.loadFilterOptions();

  }


  filterdata() {
    this.isLoading = true;
    this.filtermodel.filters = {};

    if (this.filters.name) {
      this.filtermodel.filters["name"] = "/" + this.filters.name + "/";
    }
    if (this.filters.email) {
      this.filtermodel.filters["email"] = "/" + this.filters.email + "/";
    }
    if (this.filters.status) {
      this.filtermodel.filters["approver_status"] = this.filters.status;
    }
    if (this.filtermodel.search) {
      this.filtermodel.filters["$or"] = [
        { name: { $regex: this.filtermodel.search, $options: "i" } },
        { fname: { $regex: this.filtermodel.search, $options: "i" } },
        { lname: { $regex: this.filtermodel.search, $options: "i" } },
        { email: { $regex: this.filtermodel.search, $options: "i" } },
        { email_id: { $regex: this.filtermodel.search, $options: "i" } },
      ];
    }

    this.ApiService.post(
      this.API_URL + "/base/filter",
      this.filtermodel
    ).subscribe({
      next: (res: any) => {
        // Handle new API response structure
        if (res.status && res.data?.items && res.pagination) {
          const responseData = res.data.items ?? [];
          this.allAcquirers = responseData.map((item: Approve) => ({
            ...item,
            id: item._id, // Map _id to id for the table
            status: item.status ? "Active" : "Inactive",
          }));
          this.acquirers = [...this.allAcquirers];
          this.totalRecords = res.pagination.totalItems ?? 0;
          this.totalPages = res.pagination.totalPages ?? 0;
          this.currentPage = res.pagination.currentPage ?? 1;
        } else {
          // Handle error or empty response
          this.allAcquirers = [];
          this.acquirers = [];
          this.totalRecords = 0;
          this.totalPages = 0;
          this.currentPage = 1;
        }
        this.simpleAccessService.getData("Registrations", "Check/Approve Request").pipe(takeUntil(this.destroy$)).subscribe(data => {

          if (data?.access?.includes("Edit")) {
            this.editAccess = true;
            this.tableOptions = [
              {
                label: "Edit",
                binding: ["_id"],
                icon: "edit",
              },
            ];
          } else {
            this.tableOptions = [
              {
                label: "View",
                binding: ["_id"],
                icon: "edit",
              }];
          }
          this.isLoading = false;
          this.cdr.detectChanges();
        });
      },
      error: (err) => {
        console.error("error", err);
        this.showErrorToast('Failed to load registration data. Please try again.');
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
        { id: 1, itemName: "ALL REQUESTS" },
        
          { id: 2, itemName: "UNAPPROVED" },
          { id: 3, itemName: "UNDER APPROVED" },
          { id: 4, itemName: "REJECTED" },
            { id: 5, itemName: "APPROVED" },
        
        ],
      },
    ];
  }

  onSearchValueChange(value: string): void {
    // Track whether the user typed something into the search box (Reset gating)
    this.searchTouched = value.trim().length > 0;
  }

  onApplyFilter(event: {
    status?: { id: number; itemName: string };
    value?: string;
  }) {
    this.filtermodel.page = 0;
    if (event.status) {
      if (event.status.itemName === 'ALL REQUESTS') {
        this.filters.status = "";
      } else if (event.status.itemName === 'ASSIGNED TO ME') {
        this.filters.status = "";
      } else if (event.status.itemName === 'UNASSIGNED') {
        this.filters.status = "";
      } else {

        this.filters.status = event.status.itemName;
      }
    } else {
      this.filters.status = "";
    }
    // Ensure the outer Reset button (bound to hasActiveFilters) reflects
    // the new filter state immediately, without waiting on the filterdata() response.
    this.cdr.markForCheck();
    this.filterdata();
  }

  onPageChange(event: { page: number, pageSize: number }) {
    this.filtermodel.page = event.page;
    this.filtermodel.pagesize = event.pageSize;
    this.currentPage = event.page;
    this.cdr.markForCheck();
    this.filterdata();
  }

  onEditRule(event: any): void {
    if (event.option.label === 'Edit' || event.option.label === 'View') {
      const status = event.row['approver_status'] ?? '';

      // Check for already processed requests (APPROVED, REJECTED, or blank status)
      if (status === 'APPROVED' || status === 'REJECTED' || status === '' || !status) {
        // Show toast for already processed requests instead of alert
        this.showInfoToast('Approved merchants cannot be edited.');
        return;
      }
      // Use bracket notation to access _id property
      this.selectedRuleId = event.row['_id'] ?? event.row['id'] ?? '';
      this.selectedRegistrationData = event.row;
      this.isEditModalOpen = true;
    }
  }

  onCloseModal(): void {
    this.isEditModalOpen = false;
    this.selectedRuleId = '';
    this.selectedRegistrationData = null;
  }
  onRegistrationUpdated(response: any): void {
    if (response?.id) {
      this.showSuccessToast('Registration updated successfully!');
    } else {
      this.showErrorToast('Failed to update registration');
    }
    this.filterdata();
    this.onCloseModal();
  }

  // Toast methods following KYC configuration pattern
  private showToast_internal(message: string, type: 'success' | 'error' | 'warning' | 'info'): void {
    this.showToast = false; // Reset first

    // Use setTimeout to ensure proper rendering
    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = type;
      this.showToast = true;
      this.cdr.markForCheck();
      this.cdr.detectChanges();
    }, 10);
  }

  private showSuccessToast(message: string): void {
    this.showToast_internal(message, 'success');
  }

  private showErrorToast(message: string): void {
    this.showToast_internal(message, 'error');
  }

  private showInfoToast(message: string): void {
    this.showToast_internal(message, 'info');
  }

  onToastClosed(): void {
    this.showToast = false;
    this.cdr.detectChanges();
  }
  // Used to enable/disable the Reset button in the template,
  // and to guard resetFilters() from firing when there is nothing to reset.
  get hasActiveFilters(): boolean {
    return (
      !!this.filters.name ||
      !!this.filters.email ||
      !!this.filters.status ||
      !!this.filters.phone ||
      !!this.filtermodel.search ||
      this.filtermodel.page !== 0
    );
  }

  resetFilters(): void {
    // Only trigger a reset (and the API call) if there is something to reset
    if (!this.hasActiveFilters) {
      return;
    }

    this.filters.name = "";
    this.filters.email = "";
    this.filters.status = "";
    this.filters.phone = "";
    this.filtermodel.search = "";
    this.filtermodel.page = 0;

    // Reset the VMS Filters dropdown UI; its emitFilter goes through onApplyFilter,
    // which performs the single filterdata() call (avoids duplicate API hits)
    const vmsFilters = this.vmsFilters();
    if (vmsFilters) {
      vmsFilters.resetFilters();
    } else {
      this.filterdata();
    }

    // Clear the search input's internal state silently — no extra search emit / API call
    this.searchBar()?.clearSilently();
  }

  onEmailSearch(query: string) {
    this.filtermodel.search = query;
    this.filtermodel.page = 0;
    this.filterdata();
  }
}


