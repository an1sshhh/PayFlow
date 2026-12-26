import { Component, inject, OnInit, ChangeDetectorRef, viewChildren } from "@angular/core";

import { ApiService } from "../../shared/services/api.service";
import { environment } from "../../../environments/environment";
import {
  ActionOption,
  TableColumn,
  VmsTableComponent,
} from "../../shared/components/data-components/vms-table/vms-table.component";
import {
  FilterList,
} from "../../shared/components/navigation-components/vms-filters/vms-filters.component";
import { Router } from "@angular/router";
import { VmsPaginationComponent } from "../../shared/components/navigation-components/vms-pagination/vms-pagination.component";
import { VmsModalComponent } from "../../shared/components/layout-components/vms-modal/vms-modal.component";
import { EditRegNewreqComponent } from "./component/edit-reg-newreq/edit-reg-newreq.component";
import { VmsToastComponent } from "../../shared/components/notification-components/vms-toast/vms-toast.component";
import { VmsSearchBarComponent } from "../../shared/components/forms-components/vms-search-bar/vms-search-bar.component";
import { VmsButtonComponent } from "../../shared/components/forms-components/vms-button/vms-button.component";
import { VmsSelectComponent } from "../../shared/components/forms-components/vms-select/vms-select.component";
import { FormsModule } from "@angular/forms";

interface MerchantRegistration {
  id: string; // Changed from _id to id to match TableRow
  _id: string;
  fname: string;
  lname: string;
  name: string;
  email: string;
  email_id: string;
  phone: string;
  phone_number: string;
  company_name: string;
  status: boolean | string;
  approver_status: string;
  created_at: string | null;
}

@Component({
  selector: 'app-reg-newreq',
  standalone: true,
  imports: [
    VmsTableComponent,
    VmsPaginationComponent,
    VmsModalComponent,
    EditRegNewreqComponent,
    VmsToastComponent,
    VmsSearchBarComponent,
    VmsButtonComponent,
    VmsSelectComponent,
    FormsModule
],
  templateUrl: './reg-newreq.component.html',
  styleUrl: './reg-newreq.component.scss'
})
export class RegNewreqComponent implements OnInit {
  filtermodel: {
    model: string;
    filters: Record<string, string | boolean | any>; // NOSONAR - Using Record type for dynamic filters
    sortby: string;
    page: number;
    pagesize: number;
    sortdirection: number;
    search: string;
    fields: string[];
  } = {
      model: "merchant_registration",
      filters: {},
      sortby: "updatedAt",
      page: 0,
      pagesize: 10,
      sortdirection: -1,
      search: "",
      fields: [
        "_id",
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
    company_name: string;
    email: string;
    approver_status: string;
  } = {
      company_name: "",
      email: "",
      approver_status: "All",
    };

  /** Canonical set of statuses that represent a "new request". */
  private readonly NEW_REQUEST_STATUSES = ["UNAPPROVED", "UNDER APPROVED"];

  private readonly ApiService = inject(ApiService);
  private readonly router: Router = inject(Router);
  private readonly cdr = inject(ChangeDetectorRef);
  API_URL = environment.apiUrl;

  registrations: MerchantRegistration[] = [];
  allRegistrations: MerchantRegistration[] = [];
  isLoading = false;
  totalRecords = 0;
  totalPages = 0;
  currentPage = 1;
  isEditModalOpen = false;
  selectedRegistration: MerchantRegistration | null = null;
  selectedStatus = { id: 0, itemName: 'All' };
  // Toast properties
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';

  columns: TableColumn[] = [
    { key: "name", label: "Name" },
    { key: "company_name", label: "Company Name" },
    { key: "email", label: "Email" },
    { key: "phone", label: "Phone" },
    {
      key: "approver_status", label: "Approval Status", type: "badge", badgeMapping: {
        colors: {
          UNAPPROVED: 'orange',
          APPROVED: 'green',
          REJECTED: 'red',
          'UNDER APPROVED': '',
        }
      }
    },
  ];

  tableOptions: ActionOption[] = [
    {
      label: "View",
      binding: ["_id"],
      icon: "view",
    },
  ];
  selectedItem: any;
  filterList: FilterList[] = [];

  basicOptions = [
    { id: 0, itemName: "All" },
    { id: 1, itemName: "UNAPPROVED" },
    { id: 2, itemName: "UNDER APPROVED" },
  ];

  // Both search bars (email + company name), used to clear their internal input state on reset
  readonly searchBars = viewChildren(VmsSearchBarComponent);

  ngOnInit(): void {
    // Default to all new requests (UNAPPROVED + UNDER APPROVED)
    this.filters.approver_status = "All";
    this.filterdata();
  }

  filterdata() {
    this.isLoading = true;
    this.filtermodel.filters = {};

    if (this.filters.company_name) {
      this.filtermodel.filters["company_name"] = { $regex: this.filters.company_name, $options: "i" };
    }
    if (this.filters.email) {
      this.filtermodel.filters["$or"] = [
        { email: { $regex: this.filters.email, $options: "i" } },
        { email_id: { $regex: this.filters.email, $options: "i" } }
      ];
    }

    // Filter for new-request statuses. "All" surfaces the full new-request set
    // (UNAPPROVED + UNDER APPROVED); a specific selection uses exact match.
    if (this.filters.approver_status) {
      if (this.filters.approver_status === "All") {
        this.filtermodel.filters["approver_status"] = { $in: [...this.NEW_REQUEST_STATUSES] };
      } else {
        this.filtermodel.filters["approver_status"] = this.filters.approver_status;
      }
    }

    if (this.filtermodel.search) {
      // If email filter is already using $or, combine with search
      if (this.filtermodel.filters["$or"]) {
        this.filtermodel.filters["$and"] = [
          { $or: this.filtermodel.filters["$or"] },
          {
            $or: [
              { company_name: { $regex: this.filtermodel.search, $options: "i" } },
              { email: { $regex: this.filtermodel.search, $options: "i" } },
              { email_id: { $regex: this.filtermodel.search, $options: "i" } },
              { fname: { $regex: this.filtermodel.search, $options: "i" } },
              { lname: { $regex: this.filtermodel.search, $options: "i" } },
            ]
          }
        ];
        delete this.filtermodel.filters["$or"];
      } else {
        this.filtermodel.filters["$or"] = [
          { company_name: { $regex: this.filtermodel.search, $options: "i" } },
          { email: { $regex: this.filtermodel.search, $options: "i" } },
          { email_id: { $regex: this.filtermodel.search, $options: "i" } },
          { fname: { $regex: this.filtermodel.search, $options: "i" } },
          { lname: { $regex: this.filtermodel.search, $options: "i" } },
        ];
      }
    }



    this.ApiService.post(
      this.API_URL + "/base/filter",
      this.filtermodel
    ).subscribe({
      next: (res: any) => {

        // Handle new API response structure
        if (res.status && res.data?.items && res.pagination) {
          const responseData = res.data.items || [];
          this.allRegistrations = responseData.map((item: MerchantRegistration) => ({
            ...item,
            id: item._id, // Map _id to id for the table
            status: item.status ? "Active" : "Inactive",
            // Handle different email field names
            email: item.email || item.email_id || "",
            phone: item.phone || item.phone_number || "",
          }));
          this.registrations = [...this.allRegistrations];
          this.totalRecords = res.pagination.totalItems || 0;
          this.totalPages = res.pagination.totalPages || 0;
          this.currentPage = res.pagination.currentPage || 1;
        } else {
          // Handle error or empty response
          this.allRegistrations = [];
          this.registrations = [];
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


  onApplyFilter(
    event: {
      status?: { id: number; itemName: string };
      approver_status?: { id: number; itemName: string };
      value?: string;
    }
  ) {
    this.filtermodel.page = 0;

    if (event.approver_status) {
      if (event.approver_status.itemName === "All") {
        this.filters.approver_status = "All";
      } else {
        this.filters.approver_status = event.approver_status.itemName;
      }
    }

    this.filterdata();
  }

  navigateToCreate(): void {
    // Route to appropriate create component for new registration
    this.router.navigate(["/registration/create"]);
  }

  onPageChange(event: { page: number, pageSize: number }) {
    this.filtermodel.page = event.page;
    this.filtermodel.pagesize = event.pageSize;
    this.currentPage = event.page;
    this.filterdata();
  }

  onSearch(event: Event) {
    const query = (event.target as HTMLInputElement).value;
    this.filtermodel.search = query;
    this.filtermodel.page = 0;
    this.filterdata();
  }


  // Used to enable/disable the Reset button in the template,
  // and to guard resetFilters() from firing when there is nothing to reset.
  // "All" is the default status, so it does not count as an active filter.
  get hasActiveFilters(): boolean {
    return (
      !!this.filters.company_name ||
      !!this.filters.email ||
      (!!this.filters.approver_status && this.filters.approver_status !== "All") ||
      !!this.filtermodel.search ||
      this.filtermodel.page !== 0
    );
  }

  resetFilters(): void {
    // Only trigger a reset (and the API call) if there is something to reset
    if (!this.hasActiveFilters) {
      return;
    }

    this.filters.company_name = "";
    this.filters.email = "";
    this.filters.approver_status = "All";
    this.filtermodel.search = "";
    this.filtermodel.page = 0;
    // Use the same option reference so vms-select shows "All" as selected
    this.selectedStatus = this.basicOptions[0];

    // Clear the search inputs' internal state. Their debounced search('') emit
    // is ignored by onEmailSearch/onCompanySearch since the value is unchanged.
    this.searchBars().forEach(bar => bar.clearSearch());

    this.filterdata();
  }

  onTableAction(event: any) {


    if (event.option.label === 'View') {

      this.openViewModal(event.row);
    }
  }
  openViewModal(registration: MerchantRegistration): void { // Renamed method

    this.isEditModalOpen = false;
    this.selectedRegistration = null;
    this.cdr.detectChanges();

    // Use setTimeout to ensure the DOM updates before opening
    setTimeout(() => {
      this.selectedRegistration = registration;
      this.isEditModalOpen = true;
      this.cdr.detectChanges();
    }, 10);
  }


  loadRegistrationById(id: string): void {
    this.isLoading = true;

    const fields = [
      "status",
      "fname",
      "lname",
      "name",
      "phone",
      'phone_number',
      "email",
      "email_id",
      "company_name",
      "company_website",
      "approver_status",
      "kyc_documents.code",
      "kyc_documents.name",
      "kyc_documents.desc",
      "business_type",
      "business_category",
      "website",
      "address",
      "city",
      "state",
      "country",
      "area_code",
      "monthly_transactions",
      "employees",
      "current_gatewaye",
      "isstartup",
      "contacts"
    ];

    const requestBody = {
      id: id,
      model: "merchant_registration",
      fields: fields
    };

    this.ApiService.post(`${this.API_URL}/base/find/data/byid`, requestBody)
      .subscribe({
        next: (response: any) => {
          if (response?.data) {
            // Update the selected registration with detailed data
            this.selectedRegistration = {
              ...response.data,
              id: response.data._id,
              // Ensure consistent field mapping
              email: response.data.email || response.data.email_id || '',
              phone: response.data.phone || response.data.phone_number || ''
            };

            this.cdr.detectChanges();
          }
          this.isLoading = false;
        },
        error: (error) => {
          console.error('Error loading registration details:', error);
          this.isLoading = false;
          this.cdr.detectChanges();
        }
      });
  }


  openEditModal(registration: MerchantRegistration): void {

    this.selectedRegistration = registration;
    this.isEditModalOpen = true;
  }

  closeEditModal(): void {

    this.isEditModalOpen = false;
    this.selectedRegistration = null;    // Force change detection to ensure modal state is updated
    this.cdr.detectChanges();
  }

  // Handle modal state changes from VmsModal component
  onModalStateChange(isOpen: boolean): void {
    if (!isOpen) {
      this.closeEditModal();
    }
  }

  // Toast methods
  private showSuccessToast(message: string): void {
    this.toastMessage = message;
    this.toastType = 'success';
    this.showToast = true;
    this.cdr.detectChanges();
  }

  private showErrorToast(message: string): void {
    this.toastMessage = message;
    this.toastType = 'error';
    this.showToast = true;
    this.cdr.detectChanges();
  }

  private showInfoToast(message: string): void {
    this.toastMessage = message;
    this.toastType = 'info';
    this.showToast = true;
    this.cdr.detectChanges();
  }

  onToastClosed(): void {
    this.showToast = false;
  }
  onEmailSearch(query: string) {
    // Skip if unchanged (e.g. the delayed empty emit after Reset clears the input)
    if ((query ?? "") === this.filters.email) {
      return;
    }
    this.filters.email = query ?? "";
    this.filtermodel.page = 0;
    this.filterdata();
    this.cdr.detectChanges();

  }

  onCompanySearch(query: string) {
    // Skip if unchanged (e.g. the delayed empty emit after Reset clears the input)
    if ((query ?? "") === this.filters.company_name) {
      return;
    }
    this.filters.company_name = query ?? "";
    this.filtermodel.page = 0;
    this.filterdata();
    this.cdr.detectChanges();

  }

  onSelectChange(event: any) {
    this.selectedStatus = event
    if (event.itemName === 'All') {
      this.filters.approver_status = 'All';
    } else {
      this.filters.approver_status = event.itemName;
    }
    this.filtermodel.page = 0;
    this.filterdata();
    this.cdr.detectChanges();
  }

}

