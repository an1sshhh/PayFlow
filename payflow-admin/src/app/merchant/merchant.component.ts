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
import { VmsInputComponent } from "../shared/components/forms-components/vms-input/vms-input.component";
import { Router, RouterModule, RouterOutlet } from "@angular/router";
import { VmsPaginationComponent } from "../shared/components/navigation-components/vms-pagination/vms-pagination.component";
import { SimpleAccessService } from "../shared/services/simpleaccess.service";
import { Subject, takeUntil } from "rxjs";

interface Merchant {
  id: string; // Changed from _id to id to match TableRow
  _id: string;
  code: string;
  name: string;
  type: string;
  basecurrency: string;
  status: boolean | string;
  pay_type: string;
  created_at: string | null;
  skip_status_check_rate_limit?: boolean;
  status_check_limit?: string;

}
@Component({
  selector: 'app-merchant',
  standalone: true,
  imports: [
    VmsButtonComponent,
    VmsTableComponent,
    VmsFiltersComponent,
    VmsPaginationComponent,
    RouterModule,
    RouterOutlet,
    VmsInputComponent
],
  templateUrl: './merchant.component.html',
  styleUrl: './merchant.component.scss'
})
export class MerchantComponent implements OnInit {
  filtermodel: {
    model: string;
    filters: Record<string, string | boolean | object>;
    sortby: string;
    page: number;
    pagesize: number;
    sortdirection: number;
    search: string;
    fields: string[];
  } = {
      model: "merchant",
      filters: {},
      sortby: "_id",
      page: 0,
      pagesize: 10,
      sortdirection: -1,
      search: "",
      fields: ["code", "name", "basecurrency", "type", "status", "mid", "skip_status_check_rate_limit"]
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

  // Enhanced search property
  searchQuery: string = "";

  private readonly ApiService = inject(ApiService);
  private readonly router: Router = inject(Router);
  private readonly cdr = inject(ChangeDetectorRef);
  API_URL = environment.apiUrl;

  merchants: Merchant[] = [];
  allMerchants: Merchant[] = [];
  isLoading = false;
  totalRecords = 0;
  totalPages = 0;
  currentPage = 1;

  // Modal state
  isEditModalOpen = false;
  selectedMerchantId = '';

  columns: TableColumn[] = [
    { key: "mid", label: "MID" },
    { key: "name", label: "Name" },
    { key: "basecurrency", label: "Currency" },
    {
      key: "status", label: "Status", type: "badge", badgeMapping: {
        colors: {
          "Approved": 'green',
          "Suspended": 'red',
          "Registered": 'blue'
        }
      }
    },
    // Internal and temporary: amber when this merchant's status checks skip the limit, so a forgotten switch stands out.
    {
      key: "status_check_limit", label: "Status Check Limit", type: "badge", badgeMapping: {
        colors: {
          "Skipped": 'orange',
          "Enforced": 'grey'
        }
      }
    },
  ];

  tableOptions: ActionOption[] = [
    {
      label: "Edit",
      route: "/merchant-route/edit/:id",
      binding: ["id"],
      icon: "edit",
    },
  ];


  filterList: FilterList[] = [];
  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  editAccess: boolean = false;

readonly vmsFiltersComponent = viewChild.required(VmsFiltersComponent);

  ngOnInit(): void {
    this.filterdata();
    this.loadFilterOptions();
    this.simpleAccessService.getData("Merchant Management", "Merchant List").pipe(takeUntil(this.destroy$)).subscribe(data => {

      if (data?.access?.includes("Edit")) {
        this.editAccess = true;
      }
    });
  }


  filterdata() {
    this.isLoading = true;
    this.filtermodel.filters = {};

    // Apply individual filters - using simple regex pattern that backend can handle
    if (this.filters.code?.trim()) {
      // Use simple regex pattern for MID search - backend will process it
      this.filtermodel.filters["mid"] = "/" + this.filters.code.trim() + "/";
    }
    if (this.filters.name?.trim()) {
      // Use simple regex pattern for name search - backend will process it  
      this.filtermodel.filters["name"] = "/" + this.filters.name.trim() + "/";
    }
    if (this.filters.status && this.filters.status !== "") {
      // Handle status filter - convert string to boolean for true/false, keep as string for other values
      if (this.filters.status === "true" || this.filters.status === "false") {
        this.filtermodel.filters["status"] = (this.filters.status === "true");
      } else {
        this.filtermodel.filters["status"] = this.filters.status;
      }
    }

    // Enhanced search functionality - search in both name and mid
    if (this.searchQuery?.trim()) {
      const searchTerm = this.searchQuery.trim();
      this.filtermodel.filters["$or"] = [
        { name: "/" + searchTerm + "/" },
        { mid: "/" + searchTerm + "/" },
        { code: "/" + searchTerm + "/" }
      ];
    }

    // Legacy search support (for vms-search component)
    if (this.filtermodel.search?.trim()) {
      const searchTerm = this.filtermodel.search.trim();
      this.filtermodel.filters["$or"] = [
        { name: "/" + searchTerm + "/" },
        { mid: "/" + searchTerm + "/" },
        { code: "/" + searchTerm + "/" }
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
          this.allMerchants = responseData.map((item: Merchant) => ({
            ...item,
            id: item._id, // Map _id to id for the table
            // Only a stored boolean true means the limit is skipped.
            status_check_limit: item.skip_status_check_rate_limit === true ? 'Skipped' : 'Enforced',
            status: item.status === 'A' ? 'Approved' : item.status === 'S' ? 'Suspended' : item.status === 'R' ? 'Registered' : item.status === true ? 'Active' : item.status === false ? 'Inactive' : 'Unknown', // NOSONAR // NESTED TERNARY
          })); // NOSONAR // NESTED TERNARY
          this.merchants = [...this.allMerchants];
          this.totalRecords = res.pagination.totalItems ?? 0;
          this.totalPages = res.pagination.totalPages ?? 0;
          this.currentPage = res.pagination.currentPage ?? 1;
        } else {
          // Handle error or empty response
          this.allMerchants = [];
          this.merchants = [];
          this.totalRecords = 0;
          this.totalPages = 0;
          this.currentPage = 1;
        }
        if (!this.editAccess) {
          this.tableOptions = [
            {
              label: "Edit",
              route: "/merchant-route/edit/:id",
              binding: ["id"],
              icon: "edit",
            }
          ];
          this.cdr.detectChanges();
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
          { id: 1, itemName: "All" },
          { id: 2, itemName: "Registered" },
          { id: 3, itemName: "Suspended" },
          { id: 4, itemName: "Rejected" },
          { id: 5, itemName: "Approved" },
          { id: 6, itemName: "Active" },
          { id: 7, itemName: "Inactive" },
        ],
      },
    ];
  }

  onApplyFilter(event: any) {
    this.filtermodel.page = 0;
    if (event?.status) {
      // Map status names to their corresponding values
      switch (event.status.itemName) {
        case "All":
          this.filters.status = "";
          break;
        case "Registered":
          this.filters.status = "N";
          break;
        case "Suspended":
          this.filters.status = "S";
          break;
        case "Rejected":
          this.filters.status = "R";
          break;
        case "Approved":
          this.filters.status = "A";
          break;
        case "Active":
          this.filters.status = "true";
          break;
        case "Inactive":
          this.filters.status = "false";
          break;
        default:
          this.filters.status = "";
      }
    } else {
      this.filters.status = "";
    }
    this.filterdata();
  }

  navigateToCreate(): void {

    //route to appropriate create component
    this.router.navigate(['merchant-route/create']);

  }

  onPageChange(event: { page: number, pageSize: number }) {
    this.filtermodel.page = event.page; // Convert to 0-based indexing for API
    this.filtermodel.pagesize = event.pageSize;
    this.currentPage = event.page;
    this.filterdata();
  }

  onSearch(value: string | Event) {
    let query: string;

    if (typeof value === 'string') {
      // Handle VMS input valueChange event - keep original case for regex search
      query = value.trim();
    } else {
      // Handle traditional input events - keep original case for regex search
      query = (value.target as HTMLInputElement).value.trim();
    }

    this.filtermodel.search = query;
    this.filtermodel.page = 0;
    this.currentPage = 1; // Reset to first page
    this.filterdata();
  }

  // Reset all filters - like the old code
  reset_filters() {
    this.filters.code = "";
    this.filters.name = "";
    this.filters.status = "";
    this.searchQuery = "";
    this.filtermodel.search = "";
    this.filtermodel.page = 0;

     // Reset the vms-filters component
  const vmsFiltersComponent = this.vmsFiltersComponent();
  if (vmsFiltersComponent) {
    vmsFiltersComponent.resetFilters();
  }
    this.filterdata();
  }

  // Enhanced search method for name and MID - case-insensitive
  onEnhancedSearch(query: string) {
    this.searchQuery = query.trim();
    this.filtermodel.page = 0;
    this.filterdata();
  }

  // Clear enhanced search
  clearEnhancedSearch() {
    this.searchQuery = "";
    this.filtermodel.page = 0;
    this.filterdata();
  }

  // Add new merchant - like the old code
  addMerchant() {
    this.router.navigate(['merchant-route/create']);
  }

  // Handle individual filter changes - case-insensitive
  onCodeFilterChange(value: string | number) {
    this.filters.code = String(value).trim();
    this.filtermodel.page = 0;
    this.filterdata();
  }

  onNameFilterChange(value: string | number) {
    this.filters.name = String(value).trim();
    this.filtermodel.page = 0;
    this.filterdata();
  }

  onActionClicked(event: { action: ActionOption; row: Merchant }) {
    if (event.action.label === 'Edit') {
      this.openEditModal(event.row._id);
    } else if (event.action.label === 'Delete') {
      this.deleteMerchant(event.row._id);
    }
  }

  openEditModal(merchantId: string): void {
    this.selectedMerchantId = merchantId;
    this.isEditModalOpen = true;
  }

  onEditModalClose(): void {
    this.isEditModalOpen = false;
    this.selectedMerchantId = '';
  }


  deleteMerchant(merchantId: string): void {
    // Implement delete logic or show confirmation modal
  }
}
