import { Component, inject, OnInit, OnDestroy, ChangeDetectorRef } from "@angular/core";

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
import { ViewSelfLedgerComponent } from "./components/view-self-ledger/view-self-ledger.component";
import { AddSelfLedgerComponent } from "./components/add-self-ledger/add-self-ledger.component";
import { SimpleAccessService } from "../../shared/services/simpleaccess.service";
import { Subject, takeUntil, first, catchError, of } from "rxjs";
import { VmsSpinnerComponent } from "../../shared/components/ui-components/vms-spinner/vms-spinner.component";

interface SelfLedgerEntry {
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
  balanceAmount?: number;
  createdAt?: string;
}

interface SelfBalance {
  balance: number;
}

@Component({
  selector: 'app-self-ledger',
  standalone: true,
  imports: [
    FormsModule,
    VmsButtonComponent,
    VmsTableComponent,
    VmsFiltersComponent,
    VmsPaginationComponent,
    VmsModalComponent,
    VmsToastComponent,
    ViewSelfLedgerComponent,
    AddSelfLedgerComponent,
    VmsSpinnerComponent
],
  templateUrl: './self-ledger.component.html',
  styleUrl: './self-ledger.component.scss'
})
export class SelfLedgerComponent implements OnInit, OnDestroy {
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
      model: "self_ledger", // Adjust this based on your API model name
      filters: {},
      sortby: "_id",
      page: 0, // 0-based for API
      pagesize: 10,
      sortdirection: -1,
      search: "",
      fields: ["admin_id", "username", "email", "recharge_amount", "balanceAmount", "payment_type", "bank_txn_date", "createdAt", "redeem_amount", "merchant"
      ],
    };

  filters: {
    transaction_id: string;

    start_date: string;
    end_date: string;
  } = {
      transaction_id: "",
      start_date: "",
      end_date: "",
    };


  private readonly ApiService = inject(ApiService);
  private readonly router: Router = inject(Router);
  private readonly cdr = inject(ChangeDetectorRef);

  API_URL = environment.apiUrl;

  selfLedgerEntries: SelfLedgerEntry[] = [];
  allSelfLedgerEntries: SelfLedgerEntry[] = [];
  isLoading = false;

  // Using the same pattern as transactions component
  paginator = {
    page: 1,
    pageSize: 10,
    total: 0
  };

  isModalOpen = false;
  isAddModalOpen = false;
  selectedEntry?: SelfLedgerEntry;

  // Toast properties - following KYC configuration pattern
  showToast = false;
  toastMessage = "";
  toastType: "success" | "error" | "warning" | "info" = "success";

  selfBalance: SelfBalance | null = null;
  admin_balance = '0';
  isBalanceLoading = false;
  // store admin id from profile API for reuse
  adminId: string | null = null;



  columns: TableColumn[] = [
    { key: "email", label: "ADMIN" },
    { key: "recharge_amount", label: "AMOUNT", },
    {
      key: "payment_type_display",
      label: "PAYMENT TYPE",
      type: "badge",
      badgeMapping: {
        colors: {
          Credited: 'green',
          Debited: 'red',
          // Add more mappings as needed
        }
      }
    }, { key: "balanceAmount", label: "ACCOUNT BALANCE", },
    { key: "transferred_to", label: "TRANSFERRED TO" },
    { key: "createdAt", label: "TRANSACTION DATE" },

  ];

  tableOptions: ActionOption[] = [
    { label: "View", icon: "eye" },
  ];

  filterList: FilterList[] = [
    {
      label: "Date Range",
      key: "date_range",
      config: {
        type: 'date'
      },
      data: []
    }
  ];
  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  addAccess = false;

  ngOnInit() {

    this.loadUser();

    this.simpleAccessService.getData("Payouts", "Self Ledger").pipe(takeUntil(this.destroy$)).subscribe(data => {

      if (data?.access?.includes("Add")) {
        this.addAccess = true;
      }
      this.cdr.detectChanges();
    });

    this.filterdata();
  }
  private loadUser(): void {
    this.ApiService.get(this.API_URL + '/user_management/get_profile').subscribe({
      next: (res: any) => {
        const adminId = res.data?._id;
        this.adminId = adminId ?? null;
        if (this.adminId) {
          this.loadAdminBalance(this.adminId);
        }
        this.cdr.detectChanges();
        this.isLoading = false;
      },
      error: (err) => {
        console.error("Error fetching user profile:", err);
        this.isLoading = false;
        this.cdr.detectChanges();
      }
    });
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  openAddModal(): void {
    this.isAddModalOpen = true;
    this.cdr.detectChanges();
  }
  closeAddModal(): void {
    this.isAddModalOpen = false;
    this.cdr.detectChanges();
    // Refresh balance and data after adding entry
    if (this.adminId) {
      this.loadAdminBalance(this.adminId);
    }
    this.filterdata();
    this.cdr.detectChanges();
  }


  // Handler that accepts the saved event payload from child component
  onAddSaved(event: { status?: boolean; message?: string } | undefined): void {
    console.log('Add saved event received in parent:', event);
    if (event?.status) {
      this.showSuccessToast(event.message || "Self ledger entry created successfully");
      this.closeAddModal();
      this.cdr.detectChanges();
    } else if (event?.status === false) {
      this.showErrorToast(event.message || "Failed to create self ledger entry");
    }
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

  onTableAction(event: any) {
    if (event.option.label === 'View') {
      this.isModalOpen = false;
      this.selectedEntry = undefined;

      setTimeout(() => {
        this.selectedEntry = event.row;
        this.isModalOpen = true;
        this.cdr.detectChanges();
      }, 100);
    }
  }

  // View entry
  viewEntry(entry: SelfLedgerEntry): void {
    this.isModalOpen = false;
    this.selectedEntry = undefined;

    setTimeout(() => {
      this.selectedEntry = entry;
      this.isModalOpen = true;
      this.cdr.detectChanges();
    }, 100);
  }

  // Close modal
  closeModal(): void {
    this.isModalOpen = false;
    this.selectedEntry = undefined;
    this.cdr.detectChanges();
  }

  filterdata() {
    this.isLoading = true;
    this.cdr.detectChanges();
    this.filtermodel.filters = {};

    // Sync filtermodel with paginator
    this.filtermodel.page = this.paginator.page; // API expects 0-based
    this.filtermodel.pagesize = this.paginator.pageSize;

    if (this.filters.transaction_id) {
      this.filtermodel.filters['transaction_id'] = this.filters.transaction_id;
    }
    if (this.filters.start_date && this.filters.end_date) {
      this.filtermodel.filters['bank_txn_date'] = {
        $gte: this.filters.start_date,
        $lte: this.filters.end_date
      };
    } else if (this.filters.start_date) {
      this.filtermodel.filters['start_date'] = this.filters.start_date;
    } else if (this.filters.end_date) {
      this.filtermodel.filters['end_date'] = this.filters.end_date;
    }
    this.ApiService.post(
      this.API_URL + "/base/filter",
      this.filtermodel
    ).subscribe({
      next: (res: any) => {
        // Handle new API response structure
        if (res.status && res.data && res.pagination) {
          const responseData = res.data.items ?? [];
          this.allSelfLedgerEntries = responseData.map((item: SelfLedgerEntry) => ({
            ...item,
            id: item._id, // Map _id to id for the table
            // Display amount based on recharge_amount or redeem_amount
            recharge_amount: item.recharge_amount ? item.recharge_amount : item.redeem_amount,
            // Keep original payment_type for conditional logic
            payment_type_display: item.payment_type === 'CR' ? "Credited" : "Debited",
            payment_type_badge: item.payment_type === 'CR' ? "success" : "danger",
            // Handle transferred to column based on payment type
            transferred_to: item.payment_type === 'DR' ? item.merchant : 'Admin',
            // Format date
            // createdAt: item.createdAt
            createdAt: this.formatDate(item.createdAt ?? '')

          }));
          this.selfLedgerEntries = [...this.allSelfLedgerEntries];

          // Update paginator object following transactions pattern
          this.paginator.total = res.pagination.totalItems ?? 0;
        } else {
          // Handle error or empty response
          this.allSelfLedgerEntries = [];
          this.selfLedgerEntries = [];
          this.paginator.total = 0;
        }
        this.isLoading = false;
        this.cdr.detectChanges();
      },
      error: (err) => {
        console.error("error", err);
        this.showErrorToast("Failed to load self ledger entries");
        this.isLoading = false;
        this.cdr.detectChanges();
      },
      complete: () => {
        this.isLoading = false;
        this.cdr.detectChanges();
      },
    });

  }

  onPageClick(event: { page: number; pageSize: number }) {

    // Update paginator state
    this.paginator.page = event.page;
    this.paginator.pageSize = event.pageSize;

    // Update filter model for API (convert to 0-based)
    this.filtermodel.page = event.page - 1;
    this.filtermodel.pagesize = event.pageSize;

    this.filterdata();
    this.cdr.detectChanges();
  }

  // Method to reset pagination to page 1  
  private resetPagination() {
    this.paginator.page = 1;
    this.paginator.total = 0;
    this.filtermodel.page = 0;
  }

  formatBalance(balance: number): string {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: 'INR',
      minimumFractionDigits: 2
    }).format(balance);
  }

  onSearch(event: any) {
    // Reset pagination when searching
    this.resetPagination();

    this.filters.transaction_id = event.target.value;
    this.filterdata();
  }

  onResetFilters(): void {
    // Reset pagination when resetting filters
    this.resetPagination();

    this.filters = {
      transaction_id: "",
      start_date: "",
      end_date: "",
    };
    this.filterdata();
  }


  onApplyFilter(event: any): void {
    // Reset pagination when applying filters
    this.resetPagination();

    // Handle date_range filter
    if (event.date_range) {
      if (event.date_range.start && event.date_range.end) {
        // Convert DD/MM/YYYY to YYYY-MM-DD format
        this.filters.start_date = this.convertDateFormat(event.date_range.start);
        this.filters.end_date = this.convertDateFormat(event.date_range.end);
      } else {
        this.filters.start_date = '';
        this.filters.end_date = '';
      }
    }

    this.cdr.detectChanges();
    this.filterdata();
  }

  convertDateFormat(dateString: string): string {
    if (!dateString) return '';

    // Convert DD/MM/YYYY to YYYY-MM-DD
    const parts = dateString.split('/');
    if (parts.length === 3) {
      const [day, month, year] = parts;
      return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
    }
    return dateString;
  }

  formatDateForAPI(date: Date, isStartDate = true): string {
    if (!date) return '';

    // Create a new date to avoid mutation
    const apiDate = new Date(date);

    if (isStartDate) {
      // Set to start of day (00:00:00)
      apiDate.setHours(0, 0, 0, 0);
    } else {
      // Set to end of day (23:59:59)
      apiDate.setHours(23, 59, 59, 999);
    }

    // Return in YYYY-MM-DD format (matching old moment format)
    return apiDate.toISOString().split('T')[0];
  }

  formatDate(dateString: string | Date): string {
    if (!dateString) return '';

    const date = new Date(dateString);

    // Check if date is valid
    if (isNaN(date.getTime())) return '';

    // Format to yyyy-MM-dd HH:mm:ss (matching old pipe format)
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    const hours = String(date.getHours()).padStart(2, '0');
    const minutes = String(date.getMinutes()).padStart(2, '0');
    const seconds = String(date.getSeconds()).padStart(2, '0');

    return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;
  }

  loadAdminBalance(adminId: string): void {
    this.isBalanceLoading = true;
    this.ApiService.get(`${this.API_URL}/base/payment_ledger/getAdminBalance/${adminId}`).pipe(
      first(),
      catchError((error) => {
        console.error('Error loading admin balance:', error);
        this.showErrorToast('Failed to load admin balance');
        return of({ balanceAmount: '0' });
      })
    ).subscribe((data: any) => {
      console.log('Admin balance data:', data);
      this.admin_balance = data.balanceAmount ?? '0';
      this.selfBalance = {
        balance: parseFloat(this.admin_balance) ?? 0
      };
      this.isBalanceLoading = false;
      this.cdr.detectChanges();
    });
  }
}

