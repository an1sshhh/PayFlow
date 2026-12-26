import { Component, inject, OnInit, ChangeDetectorRef } from "@angular/core";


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
import { VmsSearchBarComponent } from "../../shared/components/forms-components/vms-search-bar/vms-search-bar.component";
import { ViewMerchantLedgerComponent } from "./components/view-merchant-ledger/view-merchant-ledger.component";
import { VmsCardComponent } from "../../shared/components/layout-components/vms-card/vms-card.component";
import { SimpleAccessService } from "../../shared/services/simpleaccess.service";
import { Subject, takeUntil } from "rxjs";
import { VmsSpinnerComponent } from "../../shared/components/ui-components/vms-spinner/vms-spinner.component";


interface LedgerEntry {
  message: string;
  id: string;
  _id: string;
  merchantId: string;
  merchantName?: string;
  merchant_name?: string;
  merchant?: string; // Add this property
  transactionType: string;
  transaction_id?: string; // Add this property
  trans_id: string;
  paymentMode: string;
  amount: number;
  balance: number;
  description: string;
  reference: string;
  status: boolean | string;
  payment_type: string;
  created_at: string | null;
  updated_at: string | null;
  currency_code: string;
  currency_symbol: string;
  balanceAmount: number;
}

interface MerchantBalance {
  name: string;
  balanceAmount: number | null;
  _id?: string;
}

interface MerchantOption {
  id: number;
  itemName: string;
  originalId?: string;
}

@Component({
  selector: 'app-merchant-ledger',
  standalone: true,
  imports: [
    VmsButtonComponent,
    VmsTableComponent,
    VmsFiltersComponent,
    VmsPaginationComponent,
    VmsModalComponent,
    VmsSearchBarComponent,
    ViewMerchantLedgerComponent,
    VmsCardComponent,
    VmsSpinnerComponent
],
  templateUrl: './merchant-ledger.component.html',
  styleUrl: './merchant-ledger.component.scss'
})
export class MerchantLedgerComponent implements OnInit {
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
      model: "payment_ledger",
      filters: {},
      sortby: "createdAt",
      page: 0,
      pagesize: 10,
      sortdirection: -1,
      search: "",
      fields: ["merchant_name", "paymentMode", "amount", "balanceAmount", "balanceCount", "trans_id", "createdAt", "message"],
    };

  filters: {
    transaction_id: string;
    merchant: string;
    payment_type: string;
    status: string;
  } = {
      transaction_id: "",
      merchant: "",
      payment_type: "",
      status: "",
    };

  // Export functionality
  filterreport: string = "";
  isExport = true;

  private readonly ApiService = inject(ApiService);
  private readonly router: Router = inject(Router);
  private readonly cdr = inject(ChangeDetectorRef);

  API_URL = environment.apiUrl;

  ledgerEntries: LedgerEntry[] = [];
  allLedgerEntries: LedgerEntry[] = [];
  isLoading = false;
  totalRecords = 0;
  totalPages = 0;
  currentPage = 1;

  isModalOpen = false;
  isEditMode = false;
  selectedEntryId?: string;
  selectedEntry?: LedgerEntry;
  merchant_balance: MerchantBalance[] = [];
  modalInitialized = false;

  columns: TableColumn[] = [
    { key: "merchant_name", label: "MERCHANT" },
    {
      key: "paymentMode", label: "PAYMENT TYPE", type: "badge",
      badgeMapping: {
        colors: {
          Credit: 'green',
          Debit: 'red',
        }
      }
    },
    { key: "trans_id", label: "TRANSACTION ID" },
    { key: "amount", label: "AMOUNT" },
    { key: "balanceAmount", label: "BALANCE AMOUNT" },
    { key: "balanceCount", label: "BALANCE COUNT" },
    {
      key: "created_at", label: "DATE"
    },
  ];

  tableOptions: ActionOption[] = [
    {
      label: "View",
      binding: ["id"],
      icon: "eye",
    },
  ];

  filterList: FilterList[] = [];
  merchantList: MerchantBalance[] = [];
  merchantOptions: MerchantOption[] = [];
  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  exportAccess = false;

  ngOnInit(): void {
    // Initialize empty filter list first
    this.loadFilterOptions();
    // Load merchants list first, then update filters
    this.loadMerchantsList();
    // Load data after filters are set up
    this.filterdata();

    this.simpleAccessService.getData("Payouts", "Merchant Ledger").pipe(takeUntil(this.destroy$)).subscribe(data => {

      if (data?.access?.includes("Export")) {
        this.exportAccess = true;
      }
      this.cdr.detectChanges();
    });
  }
  loadMerchantsList(): void {
    this.ApiService.get(`${this.API_URL}/merchant/merchant/getMerchantList`).subscribe({
      next: (response: any) => {
        if (response.status && response.data) {
          this.merchantList = response.data;
          // Convert string IDs to numbers for filter compatibility
          this.merchantOptions = this.merchantList.map((merchant, index) => ({
            id: index + 1, // Use numeric ID
            itemName: merchant.name ?? 'Unknown Merchant',
            originalId: merchant._id // Keep original ID for reference
          }));

          // Update filter options after merchants are loaded
          this.loadFilterOptions();
          this.cdr.detectChanges();

        }
      },
      error: (error) => {
        console.error('Error loading merchants:', error);
        // Initialize empty merchant options on error
        this.merchantOptions = [];
        this.loadFilterOptions();
        this.cdr.detectChanges();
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
      },
      {
        label: "Payment Type",
        key: "payment_type",
        icon: "info_black.svg",
        config: {
          type: "select",
          get: "itemName",
          enableSearch: false,
          isMulti: false,
        },
        data: [
          { id: 1, itemName: "Credit" },
          { id: 2, itemName: "Debit" },
        ],
      },
      {
        label: "Status",
        key: "status",
        icon: "info_black.svg",
        config: {
          type: "select",
          get: "itemName",
          enableSearch: false,
          isMulti: false,
        },
        data: [
          { id: 1, itemName: "RELEASE" },
          { id: 2, itemName: "HOLD" },
          { id: 3, itemName: "SUCCESS" },
          { id: 4, itemName: "FAILED" },
        ],
      },
    ];
  }

  onTableAction(event: any): void {
    if (event.option.label === 'View') {
      this.openViewModal(event.row);
    }
  }

  // Open modal for editing
  openEditModal(entry: any): void {
    // Ensure modal is properly closed before opening
    if (this.isModalOpen) {
      this.closeModal();
      // Use setTimeout to ensure state is cleared before opening new modal
      setTimeout(() => {
        this.performEditModal(entry);
      }, 100);
    } else {
      this.performEditModal(entry);
    }
  }

  private performEditModal(entry: any): void {
    this.selectedEntryId = entry._id ?? entry.id;
    this.selectedEntry = entry;
    this.isEditMode = true;
    this.isModalOpen = true;
    this.modalInitialized = true;
    this.cdr.detectChanges();
  }

  // Open modal for viewing
  openViewModal(entry: any): void {
    // Ensure modal is properly closed before opening
    if (this.isModalOpen) {
      this.closeModal();
      // Use setTimeout to ensure state is cleared before opening new modal
      setTimeout(() => {
        this.performViewModal(entry);
      }, 100);
    } else {
      this.performViewModal(entry);
    }
  }

  private performViewModal(entry: any): void {
    this.selectedEntryId = entry._id ?? entry.id;
    this.selectedEntry = entry;
    this.isEditMode = false;
    this.isModalOpen = true;
    this.modalInitialized = true;
    this.cdr.detectChanges();
  }

  // Open modal for creating
  navigateToCreate(): void {
    // Ensure modal is properly closed before opening
    if (this.isModalOpen) {
      this.closeModal();
      // Use setTimeout to ensure state is cleared before opening new modal
      setTimeout(() => {
        this.performCreateModal();
      }, 100);
    } else {
      this.performCreateModal();
    }
  }

  private performCreateModal(): void {
    this.selectedEntryId = undefined;
    this.selectedEntry = undefined;
    this.isEditMode = false;
    this.isModalOpen = true;
    this.modalInitialized = true;
    this.cdr.detectChanges();
  }

  // Close modal
  closeModal(): void {
    this.isModalOpen = false;
    this.selectedEntryId = undefined;
    this.selectedEntry = undefined;
    this.isEditMode = false;
    this.modalInitialized = false;

    // Force change detection to ensure UI updates
    this.cdr.detectChanges();

    // Clear any pending timeouts or operations
    setTimeout(() => {
      this.cdr.detectChanges();
    }, 50);
  }

  // Handle save from modal
  onEntrySave(entry: any): void {
    this.closeModal();

    setTimeout(() => {
      this.filterdata();
    }, 200);
  }

  onModalBackdropClick(): void {
    this.closeModal();
  }

  canOpenModal(): boolean {
    return !this.isModalOpen && !this.modalInitialized;
  }

  forceResetModal(): void {
    this.isModalOpen = false;
    this.isEditMode = false;
    this.selectedEntryId = undefined;
    this.selectedEntry = undefined;
    this.modalInitialized = false;
    this.cdr.detectChanges();
  }

  filterdata() {
    this.isLoading = true;
    this.cdr.detectChanges();
    this.filtermodel.filters = {};

    // Build filters for API call
    if (this.filters.merchant) {
      this.filtermodel.filters['merchant'] = this.filters.merchant;
    }

    if (this.filters.payment_type) {
      this.filtermodel.filters['payment_type'] = this.filters.payment_type;
    }

    if (this.filters.status) {
      this.filtermodel.filters['status'] = this.filters.status;
    }

    if (this.filters.transaction_id) {
      this.filtermodel.filters['transaction_id'] = this.filters.transaction_id;
    }

    // Build filterreport string for export like old code
    const exportFilters: Record<string, string> = {};

    if (this.filters.merchant !== "") {
      exportFilters["merchant"] = "/" + this.filters.merchant + "/";
    }

    if (this.filters.payment_type !== "") {
      exportFilters["payment_type"] = "/" + this.filters.payment_type + "/";
    }

    if (this.filters.status !== "") {
      exportFilters["status"] = "/" + this.filters.status + "/";
    }

    if (this.filters.transaction_id !== "") {
      exportFilters["transaction_id"] = "/" + this.filters.transaction_id + "/";
    }

    let filter = "";
    Object.keys(exportFilters).forEach((filt: string, index) => {
      if (index == 0) {
        if (exportFilters[filt]) {
          filter += `${filt}=${exportFilters[filt]}`;
        }
      } else {
        if (exportFilters[filt]) {
          filter += `&${filt}=${exportFilters[filt]}`;
        }
      }
    });

    this.filterreport = filter;




    this.ApiService.post(
      this.API_URL + "/base/filter",
      this.filtermodel
    ).subscribe({
      next: (res: any) => {
        // Handle new API response structure
        if (res.status && res.data && res.pagination) {
          const responseData = res.data.items ?? [];
          console.log('API response data:', responseData);
          this.allLedgerEntries = responseData.map((item: LedgerEntry) => ({
            ...item,
            id: item._id, // Map _id to id for the table
            payment_type: item.payment_type === 'CR' ? "Credit" : "Debit",
            balanceAmount: item.balanceAmount !== undefined && item.balanceAmount !== null ? item.balanceAmount / 100 : 0,
            amount: item.amount !== undefined && item.amount !== null ? item.amount / 100 : 0,
            message: item.message || '' // Ensure message is always a string
          }));
          console.log('Loaded ledger entries:', this.allLedgerEntries);
          this.ledgerEntries = [...this.allLedgerEntries];
          this.totalRecords = res.pagination.totalItems ?? 0;
          this.totalPages = res.pagination.totalPages ?? 0;
          this.currentPage = res.pagination.currentPage ?? 1;
        } else {
          // Handle error or empty response
          this.allLedgerEntries = [];
          this.ledgerEntries = [];
          this.totalRecords = 0;
          this.totalPages = 0;
          this.currentPage = 1;
        }
        this.isLoading = false;
        this.cdr.detectChanges();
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
    this.ApiService.get(this.API_URL + '/base/payment-ledger/balance').subscribe({
      next: (res: any) => {
        console.log('Merchant balance response:', res);
        this.merchant_balance = res ?? [];
        this.cdr.detectChanges();
      },
      error: (error) => {
        console.error('Error loading merchant balance:', error);
        this.merchant_balance = [];
        this.cdr.detectChanges();
      }
    });
  }


  onPageChange(event: { page: number, pageSize: number }) {
    this.filtermodel.page = event.page; // API expects 0-based page index
    this.filtermodel.pagesize = event.pageSize;
    this.currentPage = event.page; // Update the current page display
    this.cdr.detectChanges();
    this.filterdata();
  }
  formatBalance(balance: number | null | undefined): string {
    if (balance === null || balance === undefined || isNaN(balance)) {
      return '0.00';
    }
    balance = balance / 100;
    return balance.toLocaleString('en-IN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
  }

  onSearch(event: any) {
    this.filters.transaction_id = event;
    this.filtermodel.page = 0;
    this.currentPage = 1; // Reset to first page when searching

    this.cdr.detectChanges();
    this.filterdata();
  }
  onResetFilters(): void {
    this.filters = {
      transaction_id: "",
      merchant: "",
      payment_type: "",
      status: "",
    };
    this.filtermodel.search = "";
    this.filtermodel.page = 0;
    this.currentPage = 1; // Reset current page display
    const currentFilterList = [...this.filterList];
    this.filterList = [];
    this.cdr.detectChanges();

    // Restore the filter list after a brief moment
    setTimeout(() => {
      this.filterList = currentFilterList;
      this.cdr.detectChanges();
    }, 0);

    this.filterdata();
  }

  // Export functionality like old code
  exportData(): void {
    const exportUrl = `${this.API_URL}/base/paymentLedgerreports?${this.filterreport}`;
    window.open(exportUrl, '_blank');
  }

  onApplyFilter(event: {
    merchant?: { id: number; itemName: string };
    payment_type?: { id: number; itemName: string };
    status?: { id: number; itemName: string };
    value?: string;
  }) {
    this.filtermodel.page = 0;
    this.currentPage = 1; // Reset to first page when applying filters

    if (event.merchant) {
      // Find the original merchant ID using the numeric ID
      const selectedMerchant = this.merchantOptions.find(opt => opt.id === event.merchant!.id);
      this.filters.merchant = selectedMerchant ? (selectedMerchant as any).itemName : "";
    } else {
      this.filters.merchant = "";
    }

    if (event.payment_type) {
      // Map numeric ID to string value for payment_type
      const paymentTypeMap: { [key: number]: string } = {
        1: "CR",
        2: "DR"
      };
      this.filters.payment_type = paymentTypeMap[event.payment_type.id] ?? "";
    } else {
      this.filters.payment_type = "";
    }

    if (event.status) {
      // Map numeric ID to string value for status
      const statusMap: { [key: number]: string } = {
        1: "RELEASE",
        2: "HOLD",
        3: "SUCCESS",
        4: "FAILED"
      };
      this.filters.status = statusMap[event.status.id] ?? "";
    } else {
      this.filters.status = "";
    }
    this.cdr.detectChanges();
    this.filterdata();
  }
}