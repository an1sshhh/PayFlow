import { Component, inject, OnInit, ChangeDetectorRef, viewChild } from "@angular/core";

import { FormsModule } from "@angular/forms";

import { ApiService } from "../../shared/services/api.service";
import { environment } from "../../../environments/environment";
import { VmsButtonComponent } from "../../shared/components/forms-components/vms-button/vms-button.component";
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
import { VmsModalComponent } from "../../shared/components/layout-components/vms-modal/vms-modal.component";
import { VmsToastComponent } from "../../shared/components/notification-components/vms-toast/vms-toast.component";
import { EditIpWhitelistingComponent } from "./components/edit-ip-whitelisting/edit-ip-whitelisting.component"
import { ViewIpWhitelistingComponent } from "./components/view-ip-whitelisting/view-ip-whitelisting.component";
import { Subject, takeUntil } from "rxjs";
import { SimpleAccessService } from "../../shared/services/simpleaccess.service";
import { VmsSpinnerComponent } from "../../shared/components/ui-components/vms-spinner/vms-spinner.component";

interface IpWhitelistingEntry {
  id: string;
  _id: string;
  transactionType: string;
  transaction_id?: string;
  amount: number;
  balance: number;
  description: string;
  reference: string;
  status: boolean | string;
  payment_type: string;
  payment_type_display?: string;
  payment_type_badge?: string;
  transferred_to?: string;
  created_at: string | null;
  updated_at: string | null;
  currency_code: string;
  currency_symbol: string;
  recharge_amount?: number;
  redeem_amount?: number;
  merchant?: string;
  email?: string;
  acc_balance?: number;
  createdAt?: string;
}

@Component({
  selector: 'app-ip-whitelisting',
  imports: [
    FormsModule,
    VmsButtonComponent,
    VmsTableComponent,
    VmsFiltersComponent,
    VmsPaginationComponent,
    VmsModalComponent,
    VmsToastComponent,
    EditIpWhitelistingComponent,
    ViewIpWhitelistingComponent,
    VmsSpinnerComponent
],
  templateUrl: './ip-whitelisting.component.html',
  styleUrl: './ip-whitelisting.component.scss'
})
export class IpWhitelistingComponent implements OnInit {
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
      model: "ip_whitelisting",
      filters: {},
      sortby: "createdAt",
      page: 0,
      pagesize: 10,
      sortdirection: -1,
      search: "",
      fields: ["merchant", "merchant_id", "type", "value", "from", "to", "createdAt"],
    };

  filters: {
    merchant: string;

  } = {
      merchant: "",
    };

  private readonly ApiService = inject(ApiService);
  private readonly router: Router = inject(Router);
  private readonly cdr = inject(ChangeDetectorRef);

  readonly vmsFilters = viewChild(VmsFiltersComponent);

  API_URL = environment.apiUrl;

  selfLedgerEntries: IpWhitelistingEntry[] = [];
  allSelfLedgerEntries: IpWhitelistingEntry[] = [];
  isLoading = false;
  totalRecords = 0;
  totalPages = 0;
  currentPage = 1;

  isModalOpen = false;
  isAddModalOpen = false;
  selectedEntry?: IpWhitelistingEntry;

  // Toast properties - following KYC configuration pattern
  showToast = false;
  toastMessage = "";
  toastType: "success" | "error" | "warning" | "info" = "success";

  selfBalance: any;

  // Merchant data
  merchantList: any[] = [];
  merchantOptions: { id: number; itemName: string }[] = [];
  isEditModalOpen = false;
  modalTitle = '';
  editMode = false;

  columns: TableColumn[] = [
    { key: "merchant", label: "MERCHANT" },
    { key: "type", label: "TYPE" },
    { key: "value", label: "IP ADDRESS" },
    { key: "createdAt", label: "CREATED DATE" },
  ];

  tableOptions: ActionOption[] = [
    {
      label: "View",
      binding: ["_id"],
      icon: "view",
    },
    {
      label: "Edit",
      binding: ["_id"],
      icon: "edit",
    },
  ];

  filterList: FilterList[] = [];
  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  editAccess: boolean = true;

  ngOnInit() {
    this.simpleAccessService.getData("Payouts", "IP Whitelisting").pipe(takeUntil(this.destroy$)).subscribe(data => {

      if (data?.access?.includes("Edit")) {
        this.editAccess = true;
      }
      this.cdr.detectChanges();
    });
    this.loadMerchantsList();
    this.filterdata();
  }

  loadMerchantsList(): void {
    this.ApiService.get(`${this.API_URL}/merchant/merchant/getMerchantList`).subscribe({
      next: (response: any) => {
        if (response.status && response.data) {
          this.merchantList = response.data;
          this.merchantOptions = this.merchantList.map((merchant, index) => ({
            id: index + 1,
            itemName: merchant.name,
            originalId: merchant._id
          }));

          this.loadFilterOptions();
          this.cdr.detectChanges();
        }
      },
      error: (error) => {
        console.error('Error loading merchants:', error);
      }
    });
  }

  loadFilterOptions(): void {
    this.filterList = [
      {
        label: "Merchant",
        key: "merchant",
        icon: "info_black.svg",
        config: {
          type: "select",
          get: "itemName",
          enableSearch: true,
          isMulti: false,
        },
        data: this.merchantOptions,
      }
    ];
  }


  closeAddModal(): void {
    this.isAddModalOpen = false;
    this.cdr.detectChanges();
    this.filterdata();
  }

  onTableAction(event: any) {
    if (event.option.label === 'View') {
      this.isModalOpen = false;
      this.selectedEntry = undefined;

      setTimeout(() => {
        this.selectedEntry = event.row;
        this.isModalOpen = true;
        this.cdr.detectChanges();
      }, 100);
    } else if (event.option.label === 'Edit') {
      // Close modal first to ensure component destruction
      this.isEditModalOpen = false;
      this.selectedEntry = undefined;
      this.editMode = false;

      // Open modal with fresh state after a delay
      setTimeout(() => {
        this.editMode = true;
        this.modalTitle = 'Edit IP Whitelisting Entry';
        this.selectedEntry = event.row;
        this.isEditModalOpen = true;
        this.cdr.detectChanges();
      }, 50);
    }
  }

  viewEntry(entry: IpWhitelistingEntry): void {
    this.isModalOpen = false;
    this.selectedEntry = undefined;

    setTimeout(() => {
      this.selectedEntry = entry;
      this.isModalOpen = true;
      this.cdr.detectChanges();
    }, 100);
  }

  closeModal(): void {
    this.isModalOpen = false;
    this.selectedEntry = undefined;
    this.cdr.detectChanges();
  }

  filterdata() {
    this.isLoading = true;
    this.cdr.detectChanges();
    this.filtermodel.filters = {};

    if (this.filters.merchant) {
      this.filtermodel.filters['merchant'] = this.filters.merchant;
    }


    this.ApiService.post(
      this.API_URL + "/base/filter",
      this.filtermodel
    ).subscribe({
      next: (res: any) => {
        if (res.status && res.data && res.pagination) {
          const responseData = res.data.items ?? [];
          this.allSelfLedgerEntries = responseData.map((item: IpWhitelistingEntry) => ({
            ...item,
            id: item._id,
            createdAt: this.formatDate(item.createdAt)
          }));
          this.selfLedgerEntries = [...this.allSelfLedgerEntries];

          this.totalRecords = res.pagination.totalItems ?? 0;
          this.totalPages = res.pagination.totalPages ?? 0;
          this.currentPage = res.pagination.currentPage ?? 1;
        } else {
          this.allSelfLedgerEntries = [];
          this.selfLedgerEntries = [];
          this.totalRecords = 0;
          this.totalPages = 0;
          this.currentPage = 1;
        }
        this.isLoading = false;
        this.cdr.detectChanges();
      },
      error: (err) => {
        console.error("error", err);
        this.showErrorToast("Failed to load IP whitelisting entries");
        this.isLoading = false;
        this.cdr.detectChanges();
      },
      complete: () => {
        this.isLoading = false;
        this.cdr.detectChanges();
      },
    });
  }

  onPageChange(event: { page: number, pageSize: number }) {

    this.filtermodel.page = event.page;
    this.filtermodel.pagesize = event.pageSize;
    this.currentPage = event.page;
    this.filterdata();
  }

  formatBalance(balance: number): string {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: 'INR',
      minimumFractionDigits: 2
    }).format(balance);
  }

  onResetFilters(): void {
    this.filters = {
      merchant: "",
    };
    this.filtermodel.page = 0;
    this.currentPage = 1;

    // Clear VMS Filters UI selections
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

  onApplyFilter(event: {
    merchant?: { id: number; itemName: string };
  }) {
    this.filtermodel.page = 0;

    if (event.merchant) {
      const selectedMerchant = this.merchantOptions.find(opt => opt.id === event.merchant!.id);
      this.filters.merchant = selectedMerchant ? selectedMerchant.itemName : "";
    } else {
      this.filters.merchant = "";
    }

    this.cdr.detectChanges();
    this.filterdata();
  }

  // Toast methods - following KYC configuration pattern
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

  onSaveResult(event: any) {
    if (event.status) {
      this.showSuccessToast(event.message);
      this.closeEditModal();
    } else {
      this.showErrorToast(event.message);
    }
  }

  formatDate(dateString: any): string {
    if (!dateString) return '';

    const date = new Date(dateString);

    if (isNaN(date.getTime())) return '';

    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    const hours = String(date.getHours()).padStart(2, '0');
    const minutes = String(date.getMinutes()).padStart(2, '0');
    const seconds = String(date.getSeconds()).padStart(2, '0');

    return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;
  }
  openAddModal(): void {
    // Close modal first to ensure component destruction
    this.isEditModalOpen = false;
    this.selectedEntry = undefined;
    this.editMode = false;
    this.modalTitle = '';

    // Open modal with fresh state after a delay to ensure previous component is destroyed
    setTimeout(() => {
      this.editMode = false;
      this.modalTitle = 'Add IP Whitelisting Entry';
      this.selectedEntry = undefined;
      this.isEditModalOpen = true;
      this.cdr.detectChanges();
    }, 50);
  }

  closeEditModal(): void {
    this.isEditModalOpen = false;
    this.selectedEntry = undefined;
    this.editMode = false;
    this.modalTitle = '';
    this.cdr.detectChanges();
    this.filterdata();
  }

}

