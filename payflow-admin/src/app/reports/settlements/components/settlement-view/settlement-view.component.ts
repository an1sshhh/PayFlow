import { Component, OnInit, OnChanges, Input, ChangeDetectorRef, inject, output } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';

// VMS Components
import { VmsCardComponent } from '../../../../shared/components/layout-components/vms-card/vms-card.component';
import { VmsButtonComponent } from '../../../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsSelectComponent } from '../../../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsTextAreaComponent } from '../../../../shared/components/forms-components/vms-text-area/vms-text-area.component';
import { VmsTableComponent, TableColumn } from '../../../../shared/components/data-components/vms-table/vms-table.component';
import { VmsPaginationComponent } from '../../../../shared/components/navigation-components/vms-pagination/vms-pagination.component';
import { VmsModalComponent } from '../../../../shared/components/layout-components/vms-modal/vms-modal.component';

// Services
import { ApiService } from '../../../../shared/services/api.service';
import { environment } from '../../../../../environments/environment';
import { Subject, takeUntil } from 'rxjs';
import { SimpleAccessService } from '../../../../shared/services/simpleaccess.service';

interface SettlementData {
  alldata: {
    status: string;
    from_date: string;
    to_date: string;
    merchant_id: string;
  };
  groupdata: CurrencyGroup[];
  refund_groupdata: CurrencyGroup[];
  totalamount: TotalAmount[];
  settlement_currency: string;
  netamount: number;
  total: number;
}

interface CurrencyGroup {
  _id: string;
  currency_order?: TransactionOrder[];
  refund_order?: TransactionOrder[];
  total_amount: number;
  settlement_amount: number;
}

interface TransactionOrder {
  txnid?: string;
  order_id: string;
  tdr: number;
  tax: number;
  amount: number;
  currency: string;
  settlement_amount: number;
}

interface TotalAmount {
  _id: string;
  total_amount: number;
  settlement_amount: number;
}

interface BankAccount {
  _id: string;
  name: string;
  acc_no: string;
}

interface SettlementForm {
  settlement_type: string;
  bankaccount: string;
  note: string;
  merchantid: string;
}

@Component({
  selector: 'app-settlement-view',
  standalone: true,
  imports: [
    FormsModule,
    VmsCardComponent,
    VmsButtonComponent,
    VmsSelectComponent,
    VmsTextAreaComponent,
    VmsTableComponent,
    VmsPaginationComponent,
    VmsModalComponent
],
  templateUrl: './settlement-view.component.html',
  styleUrl: './settlement-view.component.scss',
  providers: [DatePipe]
})
export class SettlementViewComponent implements OnInit, OnChanges {

  private readonly apiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly datePipe = inject(DatePipe);

  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  @Input() id!: string;
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  @Input() mer_name!: string;
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  @Input() action!: string;
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  @Input() isModalOpen = false;

  readonly modalClosed = output<boolean>();
  readonly settlementUpdated = output<void>();

  API_URL = environment.apiUrl;
  isLoading = true;

  order_result?: SettlementData;
  currency_group: CurrencyGroup[] = [];
  refund_currency_group: CurrencyGroup[] = [];
  // Precomputed table rows derived from currency_group / refund_currency_group.
  // Rebuilt only when those source arrays change, so the template binds a
  // stable reference instead of calling getTransactionTableData() /
  // getRefundTableData() every CD cycle.
  transactionTableData: any[] = [];
  refundTableData: any[] = [];
  bankitems: BankAccount[] = [];
  is_bank_selected = false;

  paginator = {
    page: 1,
    pageSize: 10,
    total: 0
  };

  filtermodel = {
    id: {},
    sortby: 'order._id',
    page: 0,
    pagesize: 10,
    sortdirection: -1,
  };

  settlementForm: SettlementForm = {
    settlement_type: '',
    bankaccount: '',
    note: '',
    merchantid: ''
  };

  // Table columns for transactions
  transactionColumns: TableColumn[] = [
    { key: 'transaction_id', label: 'Transaction ID', width: '200px' },
    { key: 'tdr', label: 'TDR', width: '100px', type: 'text' },
    { key: 'tax', label: 'Tax', width: '100px', type: 'text' },
    { key: 'trans_amount', label: 'Trans Amt', width: '150px', type: 'text' },
    { key: 'settlement_amount', label: 'Settlement Amt', width: '150px', type: 'text' }
  ];

  // Table columns for refunds
  refundColumns: TableColumn[] = [
    { key: 'transaction_id', label: 'Transaction ID', width: '200px' },
    { key: 'tdr', label: 'TDR', width: '100px', type: 'text' },
    { key: 'tax', label: 'Tax', width: '100px', type: 'text' },
    { key: 'trans_amount', label: 'Trans Amt', width: '120px', type: 'text' },
    { key: 'refund_amount', label: 'Refund Amt', width: '120px', type: 'text' },
    { key: 'settlement_amount', label: 'Settlement Amt', width: '150px', type: 'text' }
  ];

  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  editAccess: boolean = false;

  constructor() { }

  ngOnInit(): void {
    // Only load data if id is provided and modal is open
    if (this.id && this.isModalOpen) {
      // Reset pagination when initializing
      this.paginator.page = 1;
      this.filtermodel.page = 0;
      this.getGroupSettlements();
    }
    this.simpleAccessService.getData("Reports", "Settlements").pipe(takeUntil(this.destroy$)).subscribe(data => {

      if (data?.access?.includes("Edit")) {
        this.editAccess = true;
      }
    });
  }

  ngOnChanges(): void {
    // React to input changes, especially when modal opens with new data
    if (this.id && this.isModalOpen) {
      // Reset pagination when inputs change
      this.paginator.page = 1;
      this.filtermodel.page = 0;
      this.getGroupSettlements();
    }
  }

  // Helper method for template debugging
  getOrderResultKeys(): string {
    return this.order_result ? Object.keys(this.order_result).join(', ') : 'None';
  }

  // VMS Select Options
  get settlementTypeOptions() {
    return [
      { id: '', itemName: 'Select Type' },
      { id: 'BANK', itemName: 'Bank' },
      { id: 'PAYOUT', itemName: 'Payout' },
      { id: 'MANUAL', itemName: 'Manual' }
    ];
  }

  get bankAccountOptions() {
    return [
      { id: '', itemName: 'Select Account' },
      ...this.bankitems.map(account => ({
        id: account._id,
        itemName: `${account.name} - ${account.acc_no}`
      }))
    ];
  }

  getGroupSettlements(): void {
    if (!this.id) {
      console.error('No settlement ID provided');
      return;
    }

    this.isLoading = true;
    this.filtermodel.id = this.id;



    this.apiService.post(`${this.API_URL}/base/settlement/group`, this.filtermodel).subscribe({
      next: (result: any) => {


        if (result && result.result_data) { // NOSONAR
          this.order_result = result.result_data;
          this.currency_group = this.order_result?.groupdata || []; // NOSONAR - OR operator needed for fallback empty array
          this.refund_currency_group = this.order_result?.refund_groupdata || []; // NOSONAR - OR operator needed for fallback empty array
          this.buildTransactionTableData();
          this.buildRefundTableData();

          if (this.order_result?.alldata.merchant_id) {
            this.getMerchantBankAccounts(this.order_result.alldata.merchant_id);
            this.settlementForm.merchantid = this.order_result.alldata.merchant_id;
          }

          this.paginator.total = this.order_result?.total || 0; // NOSONAR - OR operator needed for fallback zero

        } else {
          console.error('Invalid settlement data structure:', result);
        }

        this.isLoading = false;
        this.cdr.detectChanges();
      },
      error: (err) => {
        console.error('Error loading settlement data:', err);
        this.isLoading = false;
        this.cdr.detectChanges();
      }
    });
  }

  getMerchantBankAccounts(merchantId: string): void {
    const bankFilterModel = {
      model: 'settlement_bank_account',
      filters: { merchant: merchantId },
      sortby: 'updatedAt',
      page: 0,
      pagesize: 10,
      sortdirection: -1,
      fields: ['name', 'acc_no']
    };

    this.apiService.post(`${this.API_URL}/base/filter`, bankFilterModel).subscribe({
      next: (res: any) => {
        this.bankitems = res.items || []; // NOSONAR - OR operator needed for fallback empty array
        this.cdr.detectChanges();
      },
      error: (err) => console.error('Error loading bank accounts:', err)
    });
  }

  updateSettlements(): void {

    // Exact validation logic from edit-settlement component
    if ((this.settlementForm.settlement_type === 'BANK' && this.settlementForm.bankaccount !== '') || // NOSONAR - OR operator needed to check multiple conditions
      this.settlementForm.settlement_type === 'PAYOUT' || // NOSONAR - OR operator needed to check multiple conditions
      this.settlementForm.settlement_type === 'MANUAL') {

      // Exact confirmation message from edit-settlement
      const confirmation = confirm('Are you sure want to settle account.\nEnter Ok to continue.');
      if (confirmation) {
        this.isLoading = true;

        this.apiService.post(`${this.API_URL}/base/settlement/${this.id}/settle`, this.settlementForm).subscribe({
          next: (data: any) => {

            this.isLoading = false;

            if (data.status === true) {
              alert('Settlement updated successfully!');
              // TODO: The 'emit' function requires a mandatory void argument
              this.settlementUpdated.emit();
              this.closeModal();
            } else if (data.message === 'utr_id is required') {
              alert('UTR ID is required');
            } else {
              alert(data.message || 'Failed to update settlement'); // NOSONAR - OR operator needed for fallback message
            }
            this.cdr.detectChanges();
          },
          error: (err) => {
            console.error('❌ Error updating settlement:', err);
            this.isLoading = false;
            alert('Error updating settlement. Please try again.');
            this.cdr.detectChanges();
          }
        });
      }
    } else {
      // Exact error message from edit-settlement
      alert('Please select bank account');
    }
  }

  paginate(event: { page: number; pageSize: number }): void {


    // Update both paginator and filtermodel
    this.paginator.page = event.page;
    this.paginator.pageSize = event.pageSize;
    this.filtermodel.page = event.page - 1; // Convert to 0-based for API
    this.filtermodel.pagesize = event.pageSize;

    this.getGroupSettlements();
  }

  sort(event: string): void {
    this.filtermodel.sortby = event;
    this.getGroupSettlements();
  }

  openPrintReport(): void {
    const printUrl = `${this.API_URL}/base/settlement/generate/report/${this.id}`;
    window.open(printUrl, '_blank');
  }

  setSettlementType(value: any): void {


    // VMS select returns an object { id: 'BANK', itemName: 'Bank' }, so extract the id
    const type = typeof value === 'string' ? value : (value?.id || value); // NOSONAR - OR operator needed for fallback value

    // Update the form with just the string value
    this.settlementForm.settlement_type = type;


    // Match exact logic from edit-settlement
    if (type === 'BANK') {
      this.is_bank_selected = true;
    } else {
      this.is_bank_selected = false;
      // Reset bank account selection when changing away from BANK
      this.settlementForm.bankaccount = '';
    }

    this.cdr.detectChanges();
  }

  // Handle bank account change
  onBankAccountChange(value: any): void {


    // VMS select returns an object { id: 'account_id', itemName: 'Account Name' }, so extract the id
    const accountId = typeof value === 'string' ? value : (value?.id || value); // NOSONAR - OR operator needed for fallback value

    this.settlementForm.bankaccount = accountId;
    this.cdr.detectChanges();
  }

  // Modal management methods
  openModal(settlementId: string, merchantName: string, mode: string = 'view'): void {

    this.id = settlementId;
    this.mer_name = merchantName;
    this.action = mode;
    this.isModalOpen = true;

    // Reset previous data
    this.order_result = undefined;
    this.currency_group = [];
    this.refund_currency_group = [];
    this.bankitems = [];
    this.buildTransactionTableData();
    this.buildRefundTableData();

    // Reset pagination to first page
    this.paginator.page = 1;
    this.paginator.pageSize = 10;
    this.paginator.total = 0;
    this.filtermodel.page = 0;
    this.filtermodel.pagesize = 10;

    // Load fresh data
    this.getGroupSettlements();

    // Trigger change detection
    this.cdr.detectChanges();
  }

  closeModal(): void {
    this.isModalOpen = false;
    this.modalClosed.emit(true);

    // Reset form data
    this.settlementForm = {
      settlement_type: '',
      bankaccount: '',
      note: '',
      merchantid: ''
    };
    this.is_bank_selected = false;
  }

  // Transform transaction data for VMS table
  // Rebuild the precomputed transaction rows. Call whenever currency_group changes.
  private buildTransactionTableData(): void {
    const allTransactions: any[] = [];

    this.currency_group.forEach(currGroup => {
      if (currGroup.currency_order) {
        currGroup.currency_order.forEach(order => {
          allTransactions.push({
            transaction_id: order.txnid || order.order_id, // NOSONAR - OR operator needed for fallback value
            tdr: order.tdr,
            tax: order.tax,
            trans_amount: `${order.currency} ${(order.amount / 100).toFixed(2)}`,
            settlement_amount: `${order.currency} ${order.settlement_amount.toFixed(2)}`
          });
        });
      }
    });

    this.transactionTableData = allTransactions;
  }

  // Transform refund data for VMS table
  // Rebuild the precomputed refund rows. Call whenever refund_currency_group changes.
  private buildRefundTableData(): void {
    const allRefunds: any[] = [];

    this.refund_currency_group.forEach(currGroup => {
      if (currGroup.refund_order) {
        currGroup.refund_order.forEach(order => {
          allRefunds.push({
            transaction_id: order.txnid || order.order_id, // NOSONAR - OR operator needed for fallback value
            tdr: order.tdr,
            tax: order.tax,
            trans_amount: `${order.currency} ${(order.amount / 100).toFixed(2)}`,
            refund_amount: `${order.currency} ${(order.amount / 100).toFixed(2)}`,
            settlement_amount: `${order.currency} ${order.settlement_amount.toFixed(2)}`
          });
        });
      }
    });

    this.refundTableData = allRefunds;
  }

  // Format date for display
  formatDate(dateString: string): string {
    return this.datePipe.transform(dateString, 'dd.MM.y') || dateString; // NOSONAR - OR operator needed for fallback value
  }

  // Check if refunds exist
  hasRefunds(): boolean {
    return this.refund_currency_group.length > 0;
  }

  // Check if edit mode
  isEditMode(): boolean {
    return this.action === 'edit';
  }
}
