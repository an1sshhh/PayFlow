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
import { FormsModule } from '@angular/forms';
import { Router } from "@angular/router";
import { VmsPaginationComponent } from "../shared/components/navigation-components/vms-pagination/vms-pagination.component";
import { VmsModalComponent } from "../shared/components/layout-components/vms-modal/vms-modal.component";
import { EditStatusCodesComponent } from "./components/edit-status-codes/edit-status-codes.component";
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
  selector: "app-status-codes",
  standalone: true,
  imports: [
    FormsModule,
    VmsButtonComponent,
    VmsTableComponent,
    VmsFiltersComponent,
    VmsSearchBarComponent,
    VmsPaginationComponent,
    VmsModalComponent,
    EditStatusCodesComponent,
    VmsToastComponent
],
  templateUrl: "./status-codes.component.html",
  styleUrl: "./status-codes.component.scss",
})
export class StatusCodesComponent implements OnInit {
  readonly vmsFilters = viewChild(VmsFiltersComponent);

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
      model: "status_codes",
      filters: {},
      sortby: "_id", // Sort by _id to get newest first
      page: 1,
      pagesize: 10,
      sortdirection: -1, // Descending order - newest records first
      search: "",
      fields: ["_id", "code", "desc", "message", "abbreviation", "status", "createdAt"],
    };

  filters: {
    code: string;
    name: string;
    desc: string;
    status: string;
  } = {
      code: "",
      name: "",
      desc: "",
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
  pageSize = 10;

  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';

  // Modal properties
  isModalOpen = false;
  modalTitle = '';
  modalMode: 'create' | 'view' | 'edit' = 'create';
  selectedStatusCodeId: string | null = null;

  columns: TableColumn[] = [
    { key: "code", label: "CODE" },
    { key: "desc", label: "DESCRIPTION" },
    { key: "status", label: "Status", type: "badge" },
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

  ngOnInit(): void {
    this.filterdata();
    this.loadFilterOptions();
    this.simpleAccessService.getData("Status Codes", "Status Codes List").pipe(takeUntil(this.destroy$)).subscribe(data => {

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
    if (this.filters.desc) {
      this.filtermodel.filters["desc"] = "/" + this.filters.desc + "/";
    }
    if (this.filters.status) {
      this.filtermodel.filters["status"] = this.filters.status == "true";
    }

    this.ApiService.post(
      this.API_URL + "/base/filter",
      this.filtermodel
    ).subscribe({
      next: (res: any) => {
        if (res.status && res.data && res.pagination) {
          const responseData = res.data.items || [];
          this.allAcquirers = responseData.map((item: Acquirer) => ({
            ...item,
            id: item._id,
            status: item.status ? "Active" : "Suspended",
          }));
          this.acquirers = [...this.allAcquirers];
          this.totalRecords = res.pagination.totalItems || 0;
          this.totalPages = res.pagination.totalPages || 0;
          this.currentPage = res.pagination.currentPage || 1;
        } else {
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
  onCodeSearch(event: string) {
    this.filters.code = event;
    this.filtermodel.page = 1;
    this.filterdata();
  }

  onDescriptionSearch(event: string) {
    this.filters.desc = event;
    this.filtermodel.page = 1;
    this.filterdata();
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
        ],
      },
    ];
  }

  onApplyFilter(event: {
    status?: { id: number; itemName: string };
    value?: string;
  }) {
    this.filtermodel.page = 1;
    if (event.status) {
      this.filters.status = event.status.itemName === "Active" ? "true" : "false";
    } else {
      this.filters.status = "";
    }
    this.filterdata();
  }

  navigateToCreate(): void {
    this.openModal('create', null);
  }

  openModal(mode: 'create' | 'view' | 'edit', id: string | null): void {
    this.modalMode = mode;
    this.selectedStatusCodeId = id;
    this.isModalOpen = true;

    switch (mode) {
      case 'create':
        this.modalTitle = 'Create Status Code';
        break;
      case 'view':
        this.modalTitle = 'View Status Code';
        break;
      case 'edit':
        this.modalTitle = 'Edit Status Code';
        break;
    }

    // Force change detection to ensure the child component receives the new inputs
    this.cdr.detectChanges();
  }

  closeModal(): void {
    this.isModalOpen = false;
    this.selectedStatusCodeId = null;
    this.modalMode = 'create'; // Reset to default mode

    // Force change detection to ensure component is properly destroyed
    this.cdr.detectChanges();
  }

  onModalSaved(response: any): void {
    if(response.status===true){
      this.showSuccessToast('Status code saved successfully!');
    }else if(response.status===false && response.message){
      const errorMessage = this.extractUserFriendlyMessage(response.message);
      this.showErrorToast(errorMessage);
    }else{
      this.showErrorToast('Failed to save status code.');
    }
    
    this.closeModal();
    this.filterdata(); // Refresh the table data
  }

  private extractUserFriendlyMessage(message: any): string {
    let errorString = '';
    
    // Extract the error string from various message structures
    if (typeof message === 'string') {
      errorString = message;
    } else if (message?.err) {
      errorString = message.err;
    } else if (message?.message) {
      errorString = message.message;
    } else {
      return 'Failed to save status code.';
    }

    // Check for MongoDB duplicate key error (E11000)
    if (errorString.includes('E11000') || errorString.includes('duplicate key')) {
      const dupKeyMatch = errorString.match(/dup key: \{ (\w+): "([^"]+)"/);
      if (dupKeyMatch) {
        const fieldName = dupKeyMatch[1];
        const fieldValue = dupKeyMatch[2];
        return `A status code with ${fieldName} "${fieldValue}" already exists.`;
      }
      return 'A status code with this value already exists.';
    }

    return errorString;
  }

  oncloseModal(response: any): void {
    // Don't show error toast for simple cancellation
    if (response && typeof response === 'string') {
      this.showErrorToast(response);
    }
    this.closeModal();
    // Only refresh data if there was an actual error, not for cancellation
    if (response && typeof response === 'string') {
      this.filterdata();
    }
  }

  onTableAction(event: any): void {
    const { option, row } = event;

    switch (option.label) {
      case 'View':
        this.openModal('view', row.id);
        break;
      case 'Edit':
        this.openModal('edit', row.id);
        break;
    }
  }


  onPageChange(event: { page: number, pageSize: number }) {
    this.filtermodel.page = event.page;
    this.filtermodel.pagesize = event.pageSize;
    this.filterdata();
  }
  reset(): void {
    this.filters = {
      code: "",
      name: "",
      desc: "",
      status: "",
    };

    this.filtermodel.page = 1;
    this.filtermodel.pagesize = 10;
    this.filtermodel.search = "";
    this.filtermodel.filters = {};
    this.currentPage = 1;
    this.pageSize = 10;

    this.vmsFilters()?.resetFilters();

    const currentFilterList = [...this.filterList];
    this.filterList = [];
    this.cdr.detectChanges();
    setTimeout(() => {
      this.filterList = currentFilterList;
      this.cdr.detectChanges();
    }, 0);

    this.filterdata();
  }
  private showSuccessToast(message: string): void {
    this.toastMessage = message;
    this.toastType = 'success';
    this.showToast = true;
    this.cdr.detectChanges();
  }
  onToastClosed(): void {
    this.showToast = false;
  }

  private showErrorToast(message: string): void {
    this.toastMessage = message;
    this.toastType = 'error';
    this.showToast = true;

    // Force change detection
    this.cdr.detectChanges();
  }


}
