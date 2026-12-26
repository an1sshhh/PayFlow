import { Component, inject, OnInit, OnDestroy, ChangeDetectorRef, viewChild } from "@angular/core";
import { FormsModule } from '@angular/forms';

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
import { ViewLoadMoneyComponent } from "./components/view/view-load-money/view-load-money.component";
import { CreateLoadMoneyComponent } from "./components/create/create-load-money/create-load-money.component";
import { VmsSpinnerComponent } from "../../shared/components/ui-components/vms-spinner/vms-spinner.component";

import { of, first, catchError, Subject, takeUntil } from "rxjs";
import { VmsToastComponent } from "../../shared/components/notification-components/vms-toast/vms-toast.component";
import { SimpleAccessService } from "../../shared/services/simpleaccess.service";

interface LoadMoneyTransaction {
  id: string;
  _id: string;
  amount: number;
  currency: string;
  status: boolean | string;
  transaction_id: string;
  merchant_name: string;
  merchant: string;
  payment_mode: string;
  recharge_amount: number;
  bank_ref_no: string;
  bank_txn_date: string;
  created_at: string | null;
  createdAt: string | null;
  addAmount?: number;
  maxAmount?: number;
  startDate: string;
  endDate: string;
  frequency: string;
  count: number;
  weekStartDay: string;

}

interface UserModel {
  id: string;
  // Add other user properties as needed
}

// Add interface for role access structure
interface RoleAccess {
  title: string;
  access?: string[];
  submenu?: {
    title: string;
    access?: string[];
  }[];
}

interface ApiResponse<T> {
  roles?: RoleAccess[];
  data?: T;
  // Add other common response properties
}

@Component({
  selector: 'app-load-money',
  standalone: true,
  imports: [
    FormsModule,
    VmsButtonComponent,
    VmsTableComponent,
    VmsFiltersComponent,
    VmsPaginationComponent,
    VmsModalComponent,
    ViewLoadMoneyComponent,
    CreateLoadMoneyComponent,
    VmsSpinnerComponent,
    VmsToastComponent
],
  templateUrl: './load-money.component.html',
  styleUrl: './load-money.component.scss'
})
export class LoadMoneyComponent implements OnInit, OnDestroy {
  readonly viewLoadMoneyComponent = viewChild.required<ViewLoadMoneyComponent>('viewLoadMoneyRef');
  readonly createLoadMoneyComponent = viewChild.required<CreateLoadMoneyComponent>('createLoadMoneyRef');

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
      model: "load_money",
      filters: {},
      sortby: "_id",
      page: 0,
      pagesize: 10,
      sortdirection: -1,
      search: "",
      fields: ["merchant", "paymentMode", "maxAmount", "maxTxnCount", "frequency", "startDate", "endDate", "createdAt", "weekStartDay", "amount", "count", "status", "txnCountUsed", "amountUsed"]
    };

  filters: {
    merchant: string;
  } = {
      merchant: "",
    };

  private readonly ApiService = inject(ApiService);
  private readonly router: Router = inject(Router);
  private readonly cdr = inject(ChangeDetectorRef);
  API_URL = environment.apiUrl;

  loadMoneyTransactions: LoadMoneyTransaction[] = [];
  allLoadMoneyTransactions: LoadMoneyTransaction[] = [];
  isLoading = false;
  totalRecords = 0;
  totalPages = 0;
  currentPage = 1;
  merchant: any[] = [];
  admin_balance = '';
  user: UserModel | null = null;
  roles: RoleAccess[] = [];
  manage = false;
  initdone = false;
  isModalOpen = false;
  modalTitle = 'View Load Money Transaction';
  selectedTransactionId: string | null = null;
  selectedTransaction: LoadMoneyTransaction | null = null;
  isCreateModalOpen = false;
  createModalTitle = 'Add New Load Money Transaction';

  // Helper to satisfy Angular template type checking when binding to child `id`
  get selectedTransactionIdAny(): any {
    return this.selectedTransactionId as any;
  }

  // Toast properties - following KYC configuration pattern
  showToast = false;
  toastMessage = "";
  toastType: "success" | "error" | "warning" | "info" = "success";

  // Date filtering properties
  // selectedDate = 'today';
  // startDate: Date | null = null;
  // endDate: Date | null = null;
  startDateString = '';
  endDateString = '';

  columns: TableColumn[] = [
    { key: "merchant", label: "Merchant" },
    { key: "paymentMode", label: "Payment Mode" },
    {
      key: "addAmount",
      label: "Amount"
    },
    { key: "count", label: "Count" },
    { key: "frequency", label: "Frequency" },
    { key: "status", label: "Status" },
    { key: "created_at", label: "Created Date" }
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
      // disabled unless both amountUsed and txnCountUsed are zero
      disabled: (row: any) => {
        const amountUsed = row?.amountUsed ?? row?.amount_used ?? 0;
        const txnCountUsed = row?.txnCountUsed ?? row?.txn_count_used ?? 0;
        // disable = true when either value is non-zero
        console.log(`Checking if Edit should be disabled for row `, row);
        console.log(`Checking if Edit should be disabled for row ${row._id}: amountUsed=${amountUsed}, txnCountUsed=${txnCountUsed}`);
        return !((amountUsed === 0 || amountUsed === '0') && (txnCountUsed === 0 || txnCountUsed === '0'));
      }
    }
  ];


  filterList: FilterList[] = [];
  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  addAccess: boolean = false;

  readonly vmsFilters = viewChild(VmsFiltersComponent);

  ngOnInit(): void {
    this.loadUser();

    this.simpleAccessService.getData("Payouts", "Load Money").pipe(takeUntil(this.destroy$)).subscribe(data => {

      if (data?.access?.includes("Add")) {
        this.addAccess = true;
      }
    });
    this.filterdata();
    this.loadMerchantsList();
    this.loadFilterOptions();
    this.roleaccess();
  }
  // Removed stray closing brace here that was prematurely ending the class
  private loadUser(): void {
    this.ApiService.get(this.API_URL + '/user_management/get_profile').subscribe({
      next: (res: any) => {
        console.log("User profile response", res);
        const adminId = res.data?._id;
        console.log("Admin ID", adminId);
        if (adminId) {
          this.loadAdminBalance(adminId);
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

  // Format date to DD-MM-YYYY format
  private formatDate(dateValue: string): string {
    if (!dateValue) return '';

    try {
      const date = new Date(dateValue);
      if (isNaN(date.getTime())) return dateValue; // Return original if invalid

      // Format as YYYY-MM-DD
      const formatted = date.toISOString().split('T')[0];
      return formatted;
    } catch (error) {
      console.warn('Error formatting date:', dateValue, error);
      return dateValue;
    }
  }

  filterdata() {
    this.isLoading = true;
    this.filtermodel.filters = {};

    if (this.filters.merchant) {
      this.filtermodel.filters["merchant"] = this.filters.merchant;

    }

    // Date filtering logic
    if (this.startDateString && this.endDateString) {
      this.filtermodel.filters["createdAt"] = {
        $gte: this.startDateString,
        $lte: this.endDateString
      };
    }

    if (this.filtermodel.search) {
      this.filtermodel.filters["$or"] = [
        { transaction_id: { $regex: this.filtermodel.search, $options: "i" } },
        { merchant_name: { $regex: this.filtermodel.search, $options: "i" } },
        { merchant: { $regex: this.filtermodel.search, $options: "i" } },
        { bank_ref_no: { $regex: this.filtermodel.search, $options: "i" } },
      ];
    }


    this.ApiService.post(

      this.API_URL + "/base/filter",
      this.filtermodel
    ).subscribe({
      next: (res: any) => {
        console.log("API response", res);
        this.initdone = true;
        if (res.status && res.data && res.pagination) {
          const responseData = res.data.items ?? res.items ?? [];
          console.log("Raw transactions", responseData);
          this.allLoadMoneyTransactions = responseData.map((item: LoadMoneyTransaction) => ({
            ...item,
            id: item._id,
            status: item.status,
            // Format bank_txn_date to ensure consistent display (YYYY-MM-DD)
            bank_txn_date: this.formatDate(item.bank_txn_date),
            addAmount: item.amount !== undefined && item.amount !== null ? item.amount / 100 : 0,
            start_date: item.startDate,
            end_date: item.endDate,
          }));
          this.loadMoneyTransactions = [...this.allLoadMoneyTransactions];
          console.log("Formatted transactions", this.loadMoneyTransactions);
          this.totalRecords = res.pagination?.totalItems ?? res.total ?? 0;
          this.totalPages = res.pagination?.totalPages ?? 0;
          this.currentPage = res.pagination?.currentPage ?? 1;
        } else {
          this.allLoadMoneyTransactions = [];
          this.loadMoneyTransactions = [];
          this.totalRecords = 0;
          this.totalPages = 0;
          this.currentPage = 1;
        }
      },
      error: (err) => {
        console.error("error", err);
        this.showErrorToast("Failed to load load money transactions");
        this.isLoading = false;
        this.cdr.detectChanges();
      },
      complete: () => {
        this.isLoading = false;
        this.cdr.detectChanges();
      },
    });
  }

  loadMerchantsList(): void {
    this.ApiService.get(this.API_URL + "/merchant/merchant/getMerchantList").subscribe((merchant: any) => {
      this.merchant = merchant.data ?? [];
      this.updateMerchantFilterOptions();
      this.cdr.detectChanges();
    });
  }

  updateMerchantFilterOptions(): void {
    const merchantOptions = this.merchant.map((m, index) => ({
      id: index + 1,
      itemName: m.name ?? m.merchant_name ?? m.title
    }));

    // Update the filter list to include merchants
    this.loadFilterOptions();
    const merchantFilter = this.filterList.find(f => f.key === 'merchant');
    if (merchantFilter) {
      merchantFilter.data = merchantOptions;
    }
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
        data: [], // Will be populated by updateMerchantFilterOptions
      },
      {
        label: "Date Range",
        key: "date",
        config: {
          type: "date",
        },
        data: [], // Date filter doesn't need data array
      }
    ];
  }

  roleaccess(): void {
    // You'll need to implement this based on your auth service
    this.ApiService.get(this.API_URL + "/user/access").pipe(
      first(),
      catchError(() => of({ roles: [] }))
    ).subscribe((result: ApiResponse<unknown>) => {
      // Fixed: properly access roles with type safety
      this.roles = result.roles ?? [];
      this.roles.forEach((access: RoleAccess) => {
        if (access.title == "Payouts") {
          // Fixed: properly type the tr parameter
          access.submenu?.forEach((tr: { title: string; access?: string[] }) => {
            if (tr.title == "Load Money") {
              if (tr.access?.includes("Manage")) {
                this.manage = true;
              }
            }
          });
        }
      });
      this.cdr.detectChanges();
    });
  }

  loadAdminBalance(adminId: string): void {
    this.ApiService.get(this.API_URL + `/base/payment_ledger/getAdminBalance/${adminId}`).pipe(
      first(),
      catchError(() => of({ balanceAmount: '0' }))
    ).subscribe((data: any) => {
      console.log("Admin balance data", data);
      this.admin_balance = data.balanceAmount ?? '0';
      this.cdr.detectChanges();
    });
  }

  // Return true if admin balance is greater than zero
  isAdminBalancePositive(): boolean {
    if (!this.admin_balance) return false;
    // Remove commas and non-numeric characters then parse
    const normalized = String(this.admin_balance).replace(/[^0-9.-]/g, '');
    const value = Number.parseFloat(normalized);
    return !Number.isNaN(value) && value > 0;
  }

  onApplyFilter(event: {
    merchant?: { id: number; itemName: string };
    date?: { start: string; end: string };
    value?: string;
  }) {
    this.filtermodel.page = 0;

    if (event.merchant) {
      this.filters.merchant = event.merchant.itemName;
    } else {
      this.filters.merchant = "";
    }

    // Handle date filter from VMS date filter component
    if (event.date?.start && event.date?.end) {
      // Convert date format from DD/MM/YYYY to YYYY-MM-DD for API
      const convertDateFormat = (dateStr: string) => {
        const parts = dateStr.split('/');
        if (parts.length === 3) {
          return `${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`;
        }
        return dateStr;
      };

      this.startDateString = convertDateFormat(event.date.start);
      this.endDateString = convertDateFormat(event.date.end);
    } else {
      this.startDateString = '';
      this.endDateString = '';
    }

    this.filterdata();
  }

  resetFilters(): void {
    this.filters = {
      merchant: "",
    };
    this.startDateString = '';
    this.endDateString = '';
    this.filtermodel.search = "";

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

  openCreateModal(): void {
    this.selectedTransactionId = null;
    this.selectedTransaction = null;
    this.createModalTitle = 'Add New Load Money Transaction';
    this.isCreateModalOpen = true;

    // Reset the child component when opening modal
    // Use setTimeout to ensure the component is rendered before calling reset
    setTimeout(() => {
      const createLoadMoneyComponent = this.createLoadMoneyComponent();
      if (createLoadMoneyComponent) {
        (createLoadMoneyComponent as any)?.resetForm?.();
      }
    }, 0);
  }

  closeCreateModal(): void {
    this.isCreateModalOpen = false;
    this.selectedTransactionId = null;
    this.selectedTransaction = null;
    this.createModalTitle = 'Add New Load Money Transaction';

    // Clear the child component data when modal closes
    const createLoadMoneyComponent = this.createLoadMoneyComponent();
    if (createLoadMoneyComponent) {
      (createLoadMoneyComponent as any)?.resetForm?.();
    }

    // Force change detection to ensure UI updates
    this.cdr.detectChanges();
  }
  onCreateModalSaved(): void {
    this.closeCreateModal();
    this.showSuccessToast("Load money transaction created successfully");
    this.filterdata(); // Refresh the table data

    this.loadUser()

    // Ensure the form is cleared after successful save
    setTimeout(() => {
      const createLoadMoneyComponent = this.createLoadMoneyComponent();
      if (createLoadMoneyComponent) {
        (createLoadMoneyComponent as any)?.resetForm?.();
      }
    }, 100);
  }


  onPageChange(event: { page: number, pageSize: number }) {
    if (this.initdone) {
      this.filtermodel.page = event.page;
      this.filtermodel.pagesize = event.pageSize;
      this.currentPage = event.page;
      this.filterdata();
    }
  }
  reset(): void {
    this.filters = {
      merchant: "",
    };
    this.startDateString = '';
    this.endDateString = '';
    this.filtermodel.search = "";
    this.filtermodel.page = 0;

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



  onTableAction(event: any): void {
    const { option, row } = event;

    switch (option.label) { // NOSONAR
      case 'View':
        this.openViewModal(row);
        break;
      case 'Edit':
        this.openEditModal(row);
        break;
    }
  }

  openEditModal(transaction: LoadMoneyTransaction): void {
    this.selectedTransaction = transaction;
    this.selectedTransactionId = transaction._id ?? transaction.id;
    // Open the create/edit modal and set title to Edit
    this.createModalTitle = 'Edit Load Money Transaction';
    this.isCreateModalOpen = true;
    // setTimeout(() => {
    const createLoadMoneyComponent = this.createLoadMoneyComponent();
    if (createLoadMoneyComponent && (createLoadMoneyComponent as any).loadForEdit) {
      try {
        (createLoadMoneyComponent as any).loadForEdit(transaction);
      } catch (e) {
        console.warn('loadForEdit not supported by child component:', e);
      }
    }
    // Refresh admin balance when opening edit modal so parent view shows latest value
    this.loadUser()

    this.cdr.detectChanges();
    // }, 0);
  }
  openViewModal(transaction: LoadMoneyTransaction): void {
    this.selectedTransaction = transaction;

    this.selectedTransactionId = transaction._id ?? transaction.id;
    this.isModalOpen = true;
  }
  closeModal(): void {
    this.isModalOpen = false;
    this.selectedTransactionId = null;
    this.selectedTransaction = null;

    // Clear the child component data when modal closes
    if (this.viewLoadMoneyComponent()) {
      // If view component has a reset method, call it
      // For now, just force change detection
      this.cdr.detectChanges();
    }
  }

  onModalSaved(): void {
    this.closeModal();
    this.filterdata(); // Refresh the table data if needed
  }

  // Create modal handlers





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

  private showInfoToast(message: string): void {
    this.showToast = false; // Reset first

    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = "info";
      this.showToast = true;
      this.cdr.markForCheck();
      this.cdr.detectChanges();
    }, 10);
  }

  onToastClosed(): void {
    this.showToast = false;
    this.cdr.detectChanges();
  }

  onStartDateChange(event: any): void {
    this.startDateString = event.target.value;
    if (this.startDateString && this.endDateString) {
      this.filterdata();
    }
  }

  onEndDateChange(event: any): void {
    this.endDateString = event.target.value;
    if (this.startDateString && this.endDateString) {
      this.filterdata();
    }
  }
}

