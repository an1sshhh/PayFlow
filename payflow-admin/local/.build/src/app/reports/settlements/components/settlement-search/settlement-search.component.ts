import { Component, OnInit, ChangeDetectorRef, OnDestroy, inject, input, output } from '@angular/core';
import { CommonModule, DatePipe } from '@angular/common';
import { FormsModule, ReactiveFormsModule, FormBuilder, FormGroup } from '@angular/forms';
import { catchError, takeUntil, tap } from 'rxjs/operators';
import { of, Subject, Subscription } from 'rxjs';

// VMS Components
import { VmsButtonComponent } from '../../../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsSelectComponent } from '../../../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsDatePickerComponent } from '../../../../shared/components/forms-components/vms-date-picker/vms-date-picker.component';
import { VmsTextAreaComponent } from '../../../../shared/components/forms-components/vms-text-area/vms-text-area.component';
import { VmsTableComponent, TableColumn, TableRow } from '../../../../shared/components/data-components/vms-table/vms-table.component';

// Services
import { ApiService } from '../../../../shared/services/api.service';
import { environment } from '../../../../../environments/environment';
import { SimpleAccessService } from '../../../../shared/services/simpleaccess.service';


// Interfaces
interface Settlement {
  _id: string;
  txnid: string;
  tdr: number;
  tax: number;
  amount: number;
  settlement_amount: number;
  currency: string;
  settlement_currency: string;
  net_amount: number;
  selected?: boolean;
}

interface Merchant {
  _id: string;
  name: string;
  mid: string;
}

interface BankAccount {
  _id: string;
  name: string;
  acc_no: string;
}

interface TotalAmount {
  currency: string;
  amount: number;
  settlement_amount: number;
}

interface NetAmount {
  settlement_currency: string;
  net_amount: number;
}

@Component({
  selector: 'app-settlement-search',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    ReactiveFormsModule,
    VmsButtonComponent,
    VmsSelectComponent,
    VmsDatePickerComponent,
    VmsTextAreaComponent,
    VmsTableComponent,
  
    
  ],
  templateUrl: './settlement-search.component.html',
  styleUrls: ['./settlement-search.component.scss'],
  providers: [DatePipe]
})
export class SettlementSearchComponent implements OnInit, OnDestroy {
  private readonly API_URL = `${environment.apiUrl}/base`;
  private readonly subscriptions: Subscription[] = [];

  // Injected services
  private readonly apiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly datePipe = inject(DatePipe);
  private readonly fb = inject(FormBuilder);

  // Component properties
  isLoading = false;
  isSearching = false;
  hasSearched = false;
  isOrderData = false;

  // Modal properties - now using Output for communication
  readonly modalClosed = output<void>();
  readonly settlementCreated = output<void>();

  readonly id = input('');
  readonly mer_name = input('');
  readonly action = input('view');

  // Search filter
  search_filter = {
    from_date: new Date().toISOString().split('T')[0],
    to_date: new Date().toISOString().split('T')[0],
    mrt_id: null as string | null,
  };

  filtermodel = {
    id: {},
    from_date: '',
    to_date: '',
    merchant_id: '',
    sortby: 'order._id',
    page: 0,
    pagesize: 10,
    sortdirection: -1,
  };

  // Data arrays
  merchants: Merchant[] = [];
  order_group: Settlement[] = [];
  new_order_group: Settlement[] = [];
  total_transaction_amt: TotalAmount[] = [];
  total_net_amt: NetAmount[] = [];
  bankitems: BankAccount[] = [];
  merchantOptions: { id: string; itemName: string }[] = [];
  // Form data
  settlementForm = {
    bankaccount: '',
    note: '',
    merchantid: ''
  };

  myForm!: FormGroup;

  // VMS Table Configuration - Fixed like newsettlement
  tableColumns: TableColumn[] = [
    { key: 'txnid', label: 'Transaction ID', type: 'text', width: '150px' },
    { key: 'amount_display', label: 'Amount', type: 'text', width: '120px' },
    { key: 'tdr', label: 'TDR', type: 'number', width: '80px' },
    { key: 'tax', label: 'Tax', type: 'number', width: '80px' },
    { key: 'settlement_amount_display', label: 'Settlement Amt', type: 'text', width: '120px' }
  ];

  tableData: TableRow[] = [];
  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  editAccess = false;

  constructor() {
    this.initializeForm();
    this.loadMerchants();
  }

  ngOnInit(): void {
    // Component initialization
    this.simpleAccessService.getData("Reports", "Settlements").pipe(takeUntil(this.destroy$)).subscribe(data => {

      if (data?.access?.includes("Export")) {
        this.editAccess = true;
      }
    });
  }

  ngOnDestroy(): void {
    this.subscriptions.forEach(sub => sub.unsubscribe());
  }

  private initializeForm(): void {
    this.myForm = this.fb.group({
      txn_id_list: this.fb.array([])
    });
  }

  private loadMerchants(): void {
    const merchantFilter = {
      model: 'merchant',
      fields: ['mid', 'name']
    };

    this.apiService.post(`${this.API_URL}/list`, merchantFilter).subscribe({
      next: (response: any) => {
        this.merchants = response.data?.items || []; // NOSONAR - OR operator needed for fallback empty array
        this.merchantOptions = this.merchants.map(merchant => ({
          id: merchant._id,
          itemName: merchant.name
        }));
        this.cdr.detectChanges();
      },
      error: (error: any) => {
        console.error('Error loading merchants:', error);
        // Use console.error instead of toastr for now
      }
    });
  }



  // Getters for template binding - Added like newsettlement
  get fromDate(): string {
    return this.datePipe.transform(this.search_filter.from_date, 'dd/MM/yyyy') || ''; // NOSONAR - OR operator needed for fallback empty string
  }

  set fromDate(value: string) {
    // Convert from DD/MM/YYYY to yyyy-MM-dd
    if (value) {
      const date = new Date(value);
      this.search_filter.from_date = this.datePipe.transform(date, 'yyyy-MM-dd') || ''; // NOSONAR - OR operator needed for fallback empty string
    } else {
      this.search_filter.from_date = '';
    }
  }

  get toDate(): string {
    return this.datePipe.transform(this.search_filter.to_date, 'dd/MM/yyyy') || ''; // NOSONAR - OR operator needed for fallback empty string
  }

  set toDate(value: string) {
    // Convert from DD/MM/YYYY to yyyy-MM-dd
    if (value) {
      const date = new Date(value);
      this.search_filter.to_date = this.datePipe.transform(date, 'yyyy-MM-dd') || ''; // NOSONAR - OR operator needed for fallback empty string
    } else {
      this.search_filter.to_date = '';
    }
  }

  get selectedMerchant(): string {
    return this.search_filter.mrt_id || ''; // NOSONAR - OR operator needed for fallback empty string
  }

  set selectedMerchant(value: string) {
    this.search_filter.mrt_id = value || null; // NOSONAR - OR operator needed for fallback null
  }

  // Update table data for VMS table - Added like newsettlement
  private updateTableData(): void {
    this.tableData = this.order_group.map(order => ({
      id: order._id,
      txnid: order.txnid,
      amount_display: `${order.currency} ${(order.amount / 100).toFixed(2)}`,
      tdr: order.tdr,
      tax: order.tax,
      settlement_amount_display: `${order.currency} ${order.settlement_amount.toFixed(2)}`,
      _originalOrder: order,
      _selected: this.new_order_group.includes(order)
    }));
    this.cdr.detectChanges();
  }

  // Handle VMS table row selection - Added like newsettlement
  onTableRowSelected(event: { row: TableRow; selected: boolean }): void {
    const originalOrder = (event.row as any)._originalOrder as Settlement;
    if (originalOrder) {
      this.onSettleChange(originalOrder, event.selected);
    }
  }

  // Handle VMS table select all - Added like newsettlement
  onTableAllRowsSelected(event: { selected: boolean }): void {
    this.onSelectAll(event.selected);
  }

  // Event handlers
  onDateChange(value: string, type: 'from_date' | 'to_date'): void {
    const formattedDate = this.datePipe.transform(value, 'yyyy-MM-dd') || ''; // NOSONAR - OR operator needed for fallback empty string
    this.search_filter[type] = formattedDate;
    this.filtermodel[type] = formattedDate;
  }

  onMerchantChange(merchantId: string): void {
    this.search_filter.mrt_id = merchantId || null; // NOSONAR - OR operator needed for fallback null
    this.filtermodel.merchant_id = merchantId;
  }

  onSelectAll(checked: boolean): void {
    this.order_group.forEach(order => {
      order.selected = checked;
    });

    if (checked) {
      this.new_order_group = [...this.order_group];
    } else {
      this.new_order_group = [];
    }

    this.calculateTotals();
    this.updateTableData();
  }

  onSettleChange(settlement: Settlement, isChecked: boolean): void {
    settlement.selected = isChecked;

    if (isChecked) {
      if (!this.new_order_group.find(s => s._id === settlement._id)) {
        this.new_order_group.push(settlement);
      }
    } else {
      const index = this.new_order_group.findIndex(x => x._id === settlement._id);
      if (index > -1) {
        this.new_order_group.splice(index, 1);
      }
    }

    this.calculateTotals();
    this.updateTableData();
  }

  calculateTotals(): void {
    const currencyTotals: Record<string, TotalAmount> = {};
    const settlementTotals: Record<string, NetAmount> = {};

    this.new_order_group.forEach(order => {
      // Transaction amounts by currency
      if (!currencyTotals[order.currency]) {
        currencyTotals[order.currency] = {
          currency: order.currency,
          amount: 0,
          settlement_amount: 0
        };
      }
      currencyTotals[order.currency].amount += Number(order.amount / 100);
      currencyTotals[order.currency].settlement_amount += Number(order.settlement_amount);

      // Net amounts by settlement currency
      if (!settlementTotals[order.settlement_currency]) {
        settlementTotals[order.settlement_currency] = {
          settlement_currency: order.settlement_currency,
          net_amount: 0
        };
      }
      settlementTotals[order.settlement_currency].net_amount += Number(order.net_amount);
    });

    this.total_transaction_amt = Object.values(currencyTotals);
    this.total_net_amt = Object.values(settlementTotals);
  }

  // Fixed search method like newsettlement
  getGroupSettlements(): void {
    if (!this.validateSearchFilter()) {
      return;
    }

    this.isSearching = true;
    this.hasSearched = false;
    this.order_group = [];
    this.new_order_group = [];
    this.tableData = [];

    // Build query parameters like newsettlement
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

    const url = `${this.API_URL}/settlement/search${queryParams ? '?' + queryParams : ''}`;

    this.apiService.get(url).subscribe({
      next: (response: any) => {
        this.hasSearched = true;
        this.isSearching = false;

        if (response.data && response.data.length > 0) {
          this.order_group = response.data.map((order: any) => ({
            ...order,
            selected: true
          }));
          this.new_order_group = [...this.order_group];

          if (response.merchantData?.merchant?.id) {
            this.getMerchantBankAccounts(response.merchantData.merchant.id);
          }

          this.calculateTotals();
          this.updateTableData();
          this.isOrderData = false;
          this.cdr.detectChanges();
        } else {
          this.isOrderData = true;
          this.order_group = [];
          this.new_order_group = [];
          this.tableData = [];
          this.total_transaction_amt = [];
          this.total_net_amt = [];
        }

        this.cdr.detectChanges();
      },
      error: (error: any) => {
        console.error('Error fetching settlements:', error);
        this.isSearching = false;
        this.hasSearched = true;
        this.isOrderData = true;
        this.order_group = [];
        this.new_order_group = [];
        this.tableData = [];
        this.cdr.detectChanges();
      }
    });
  }

  private validateSearchFilter(): boolean {
    if (!this.search_filter.from_date || !this.search_filter.to_date) { // NOSONAR - OR operator needed to check multiple conditions
      console.error('Please select both from and to dates');
      return false;
    }
    return true;
  }

  getMerchantBankAccounts(merchantId: string): void {
    const bankFilter = {
      model: 'settlement_bank_account',
      filters: { merchant: merchantId },
      sortby: 'updatedAt',
      page: 0,
      pagesize: 10,
      sortdirection: -1,
      fields: ['name', 'acc_no']
    };

    this.apiService.post(`${this.API_URL}/filter`, bankFilter).subscribe({
      next: (response: any) => {
        this.bankitems = response.items || []; // NOSONAR - OR operator needed for fallback empty array
        this.cdr.detectChanges();
      },
      error: (error: any) => {
        console.error('Error loading bank accounts:', error);
      }
    });
  }

  saveSettlements(): void {
    if (this.new_order_group.length === 0) {
      console.error('Please select at least one settlement');
      return;
    }

    this.isLoading = true;

    const saveData = {
      data: this.search_filter,
      newData: this.new_order_group,
      result: this.total_transaction_amt,
      net_amount: this.total_net_amt,
      settlementForm: this.settlementForm
    };

    const saveSubscription = this.apiService.post(`${this.API_URL}/settlement/save`, saveData).pipe(
      tap(() => {
        // TODO: The 'emit' function requires a mandatory void argument
        this.settlementCreated.emit();
        this.closeModal();
      }),
      catchError((error) => {
        console.error('Save error:', error);
        return of();
      })
    ).subscribe({
      next: (response: any) => {
        this.isLoading = false;
        if (response.status === false) {
          console.error('Failed to save settlement');
        } else {//NOSONAR
        
        }
      },
      error: () => {
        this.isLoading = false;
        console.error('Error saving settlement');
      }
    });

    this.subscriptions.push(saveSubscription);
  }

  closeModal(): void {
    // TODO: The 'emit' function requires a mandatory void argument
    this.modalClosed.emit();
  }
}
