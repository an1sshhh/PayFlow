import { Component, OnInit, ChangeDetectorRef, inject, input, output } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { VmsDatePickerComponent } from '../../../shared/components/forms-components/vms-date-picker/vms-date-picker.component';
import { VmsSelectComponent, VmsSelectOption } from '../../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsButtonComponent } from '../../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsTableComponent, TableColumn, TableRow } from '../../../shared/components/data-components/vms-table/vms-table.component';

import { VmsTextAreaComponent } from '../../../shared/components/forms-components/vms-text-area/vms-text-area.component';

import { VmsSpinnerComponent } from '../../../shared/components/ui-components/vms-spinner/vms-spinner.component';

import { ApiService } from '../../../shared/services/api.service';
import { AuthService } from '../../../shared/services/auth.service';
import { environment } from '../../../../environments/environment';
import { ApiResponse } from '../../../shared/models/common.model';
import { Subject, takeUntil } from 'rxjs';
import { SimpleAccessService } from '../../../shared/services/simpleaccess.service';

interface SettlementOrder {
  order_id: string;
  txnid: string;
  transaction_id?: string;
  currency: string;
  amount: number;
  tdr: number;
  tax: number;
  settlement_amount: number;
  net_amount: number;
  settlement_currency: string;
  customer_name?: string;
  status?: string;
  created_at?: string;
  selected?: boolean;
}

interface SettlementTotals {
  currency: string;
  amount: number;
  settlement_amount: number;
}

interface NetSettlementTotals {
  settlement_currency: string;
  net_amount: number;
}

@Component({
  selector: 'app-newsettlement',
  standalone: true,
  imports: [
    FormsModule,
    VmsDatePickerComponent,
    VmsSelectComponent,
    VmsButtonComponent,
    VmsTableComponent,
    VmsTextAreaComponent,
    VmsSpinnerComponent
],
  providers: [DatePipe],
  templateUrl: './newsettlement.component.html',
  styleUrls: ['./newsettlement.component.scss']
})
export class NewsettlementComponent implements OnInit {
  private readonly apiService = inject(ApiService);
  private readonly authService = inject(AuthService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly datePipe = inject(DatePipe);

  readonly settlementId = input<string | null>(null);
  readonly settlementData = input<any>(null);
  readonly save = output<void>(); // NOSONAR
  readonly cancel = output<void>(); // NOSONAR

  // Search filters
  search_filter = {
    from_date: this.datePipe.transform(new Date(), 'yyyy-MM-dd'),
    to_date: this.datePipe.transform(new Date(), 'yyyy-MM-dd'),
    mrt_id: null as string | null,
  };

  // Data
  merchants: VmsSelectOption[] = [];
  settlementOrders: SettlementOrder[] = [];
  selectedOrders: SettlementOrder[] = [];
  bankAccounts: VmsSelectOption[] = [];

  // Totals
  totalTransactionAmounts: SettlementTotals[] = [];
  totalNetAmounts: NetSettlementTotals[] = [];

  // Form
  settlementForm = {
    bankaccount: '',
    note: '',
    merchantid: ''
  };

  // UI State
  isLoading: boolean = false;
  isSearching: boolean = false;
  hasSearched: boolean = false;
  isOrderData: boolean = false;

  // Table configuration for VMS table
  tableColumns: TableColumn[] = [
    { key: 'order_id', label: 'Order ID', width: '150px', type: 'text' },
    { key: 'transaction_id', label: 'Transaction ID', width: '150px', type: 'text' },
    { key: 'amount_display', label: 'Amount', width: '120px', type: 'text' },
    { key: 'customer_name', label: 'Customer', width: '120px', type: 'text' },
    { key: 'status', label: 'Status', width: '100px', type: 'badge' },
    { key: 'created_at', label: 'Date', width: '120px', type: 'date' }
  ];

  tableData: TableRow[] = [];

  // API URL
  API_URL = environment.apiUrl;
  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  editAccess: boolean = false;

  ngOnInit() {
    this.loadMerchants();
    this.simpleAccessService.getData("Payments", "Settlements").pipe(takeUntil(this.destroy$)).subscribe(data => {

      if (data?.access?.includes("Edit")) {
        this.editAccess = true;
      }
    });
  }

  // Load merchants list
  private loadMerchants(): void {
    this.apiService.post(`${this.API_URL}/base/list`, {
      "model": "merchant",
      "fields": ["mid", "name"]
    }).subscribe({
      next: (result: ApiResponse<any>) => {
        if (result.data?.items) {
          this.merchants = result.data.items.map((merchant: any) => ({
            id: merchant._id,
            itemName: merchant.name,
          }));
        }
        this.cdr.detectChanges();
      },
      error: (error) => {
        console.error('Error loading merchants:', error);
        this.cdr.detectChanges();
      }
    });
  }

  // Date change handlers
  onDateChange(value: any, type: string): void {
    if (type === "fromDate") {
      this.search_filter.from_date = this.datePipe.transform(value, 'yyyy-MM-dd');
    } else if (type === "toDate") {
      this.search_filter.to_date = this.datePipe.transform(value, 'yyyy-MM-dd');
    }
  }

  // Merchant change handler
  onMerchantChange(value: any): void {
    this.search_filter.mrt_id = value || null;
  }

  // Search for settlements
  searchSettlements(): void {
    if (!this.search_filter.from_date || !this.search_filter.to_date || !this.search_filter.mrt_id) {
      alert('Please select From Date, To Date, and Merchant');
      return;
    }

    this.isSearching = true;
    this.isOrderData = false;

    // Build query parameters
    let queryParams = '';
    if (this.search_filter.from_date) {
      queryParams += `from_date=${this.search_filter.from_date}`;
    }
    if (this.search_filter.to_date) {
      queryParams += (queryParams ? '&' : '') + `to_date=${this.search_filter.to_date}`;
    }
    if (this.search_filter.mrt_id) {
      queryParams += (queryParams ? '&' : '') + `mrt_id=${this.search_filter.mrt_id}`;
    }

    const url = `${this.API_URL}/base/settlement/search${queryParams ? '?' + queryParams : ''}`;

    this.apiService.get(url).subscribe({
      next: (data: any) => {
        this.hasSearched = true;
        this.isSearching = false;

        if (data.data?.length > 0) {
          this.settlementOrders = data.data.map((order: any) => ({
            ...order,
            selected: true // All orders selected by default
          }));

          this.selectedOrders = [...this.settlementOrders];
          this.loadMerchantBankAccounts(this.search_filter.mrt_id!);
          this.calculateTotals();
          this.updateTableData();
        } else {
          this.settlementOrders = [];
          this.selectedOrders = [];
          this.isOrderData = true;
        }

        this.cdr.detectChanges();
      },
      error: (error) => {
        console.error('Error searching settlements:', error);
        this.isSearching = false;
        this.hasSearched = true;
        this.isOrderData = true;
        this.settlementOrders = [];
        this.selectedOrders = [];
        this.cdr.detectChanges();
      }
    });
  }

  // Load merchant bank accounts
  private loadMerchantBankAccounts(merchantId: string): void {
    const bankFilterModel = {
      "model": "settlement_bank_account",
      "filters": { "merchant": merchantId },
      "sortby": "updatedAt",
      "page": 0,
      "pagesize": 10,
      "sortdirection": -1,
      "fields": ["name", "acc_no"]
    };

    this.apiService.post(`${this.API_URL}/base/filter`, bankFilterModel).subscribe({
      next: (result: any) => {
        if (result.items) {
          this.bankAccounts = result.items.map((account: any) => ({
            id: account._id,
            itemName: `${account.name} - ${account.acc_no}`
          }));
        }
        this.cdr.detectChanges();
      },
      error: (error) => {
        console.error('Error loading bank accounts:', error);
        this.cdr.detectChanges();
      }
    });
  }

  // Handle order selection change
  onOrderSelectionChange(order: SettlementOrder, isChecked: boolean): void {
    order.selected = isChecked;

    if (isChecked) {
      if (!this.selectedOrders.find(o => o.order_id === order.order_id)) {
        this.selectedOrders.push(order);
      }
    } else {
      const index = this.selectedOrders.findIndex(o => o.order_id === order.order_id);
      if (index > -1) {
        this.selectedOrders.splice(index, 1);
      }
    }

    this.calculateTotals();
    this.updateTableData();
  }

  // Check if all orders are selected
  areAllSelected(): boolean {
    return this.settlementOrders.length > 0 &&
      this.settlementOrders.every(order => order.selected);
  }

  // Toggle select all orders
  toggleSelectAll(selectAll: boolean): void {
    this.settlementOrders.forEach(order => {
      order.selected = selectAll;
    });

    if (selectAll) {
      this.selectedOrders = [...this.settlementOrders];
    } else {
      this.selectedOrders = [];
    }

    this.calculateTotals();
    this.updateTableData();
  }

  // Update table data for VMS table
  private updateTableData(): void {
    this.tableData = this.settlementOrders.map(order => ({
      id: order.order_id,
      order_id: order.order_id,
      transaction_id: order.transaction_id || order.txnid, // NOSONAR
      amount_display: `${order.currency} ${(order.amount / 100).toFixed(2)}`,
      customer_name: order.customer_name || 'N/A', // NOSONAR
      status: order.status || 'pending', // NOSONAR
      created_at: order.created_at,
      _originalOrder: order, // Keep reference to original order
      _selected: order.selected || false // NOSONAR // Track selection state
    }));
    this.cdr.detectChanges();
  }

  // Handle VMS table row selection
  onTableRowSelected(event: { row: TableRow; selected: boolean }): void {
    const originalOrder = (event.row as any)._originalOrder as SettlementOrder;
    if (originalOrder) {
      this.onOrderSelectionChange(originalOrder, event.selected);
    }
  }

  // Handle VMS table select all
  onTableAllRowsSelected(event: { selected: boolean }): void {
    this.toggleSelectAll(event.selected);
    this.updateTableData();
  }

  // Calculate settlement totals
  private calculateTotals(): void {
    const currencyTotals: { [key: string]: SettlementTotals } = {};
    const settlementCurrencyTotals: { [key: string]: NetSettlementTotals } = {};

    this.selectedOrders.forEach(order => {
      // Transaction amount totals by currency
      if (!currencyTotals[order.currency]) {
        currencyTotals[order.currency] = {
          currency: order.currency,
          amount: 0,
          settlement_amount: 0
        };
      }
      currencyTotals[order.currency].amount += Number(order.amount / 100);
      currencyTotals[order.currency].settlement_amount += Number(order.settlement_amount);

      // Net amount totals by settlement currency
      if (!settlementCurrencyTotals[order.settlement_currency]) {
        settlementCurrencyTotals[order.settlement_currency] = {
          settlement_currency: order.settlement_currency,
          net_amount: 0
        };
      }
      settlementCurrencyTotals[order.settlement_currency].net_amount += Number(order.net_amount);
    });

    this.totalTransactionAmounts = Object.values(currencyTotals);
    this.totalNetAmounts = Object.values(settlementCurrencyTotals);
  }

  // Update table data
  // Save settlement
  saveSettlement(): void {
    if (this.selectedOrders.length === 0) {
      alert('Please select at least one transaction');
      return;
    }

    if (!this.settlementForm.bankaccount) {
      alert('Please select a bank account');
      return;
    }

    this.isLoading = true;

    const saveData = {
      data: this.search_filter,
      newData: this.selectedOrders,
      result: this.totalTransactionAmounts,
      net_amount: this.totalNetAmounts,
      bankaccount: this.settlementForm.bankaccount,
      note: this.settlementForm.note
    };

    this.apiService.post(`${this.API_URL}/base/settlement/save`, saveData).subscribe({
      next: (result: any) => {
        this.isLoading = false;
        if (result.status === false) {
          alert('Failed to save the settlement');
        } else {
          alert('Settlement saved successfully');
          // TODO: The 'emit' function requires a mandatory void argument
          this.save.emit();
        }
        this.cdr.detectChanges();
      },
      error: (error) => {
        console.error('Error saving settlement:', error);
        this.isLoading = false;
        alert('Error saving settlement');
        this.cdr.detectChanges();
      }
    });
  }

  // Cancel settlement
  onCancel(): void {
    // TODO: The 'emit' function requires a mandatory void argument
    this.cancel.emit();
  }

  // Getters for template binding
  get fromDate(): string {
    return this.search_filter.from_date || ''; // NOSONAR
  }

  set fromDate(value: string) {
    this.search_filter.from_date = value;
  }

  get toDate(): string {
    return this.search_filter.to_date || ''; // NOSONAR
  }

  set toDate(value: string) {
    this.search_filter.to_date = value;
  }

  get selectedMerchant(): string {
    return this.search_filter.mrt_id || ''; // NOSONAR
  }

  set selectedMerchant(value: string) {
    this.search_filter.mrt_id = value || null; // NOSONAR
  }

  get selectedBankAccount(): string {
    return this.settlementForm.bankaccount;
  }

  set selectedBankAccount(value: string) {
    this.settlementForm.bankaccount = value;
  }

  get note(): string {
    return this.settlementForm.note;
  }

  set note(value: string) {
    this.settlementForm.note = value;
  }
}
