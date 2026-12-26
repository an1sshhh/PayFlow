import { Directive, Input, OnInit, OnChanges, SimpleChanges, ChangeDetectorRef, inject, output } from '@angular/core';
import { DatePipe } from '@angular/common';
import { TableColumn, TableRow } from '../../shared/components/data-components/vms-table/vms-table.component';
import { VmsSelectOption } from '../../shared/components/forms-components/vms-select/vms-select.component';
import { ApiService } from '../../shared/services/api.service';
import { AuthService } from '../../shared/services/auth.service';
import { environment } from '../../../environments/environment';
import { Subject, takeUntil } from 'rxjs';
import { SimpleAccessService } from '../../shared/services/simpleaccess.service';

export interface CurrencyGroup {
    _id: string;
    currency_order: any[];
    total_amount: number;
    settlement_amount: number;
}

export interface RefundCurrencyGroup {
    _id: string;
    refund_order?: any[];
    currency_order?: any[];
    total_amount: number;
    settlement_amount: number;
}

export interface OrderResult {
    alldata: {
        _id: string;
        status: string;
        from_date: string;
        to_date: string;
        merchant_id: string;
        merchant_name?: string;
    };
    groupdata?: CurrencyGroup[];
    refund_groupdata?: RefundCurrencyGroup[];
    order?: any[]; // Array of individual transactions
    cashback_order?: any[]; // Alternative name for order array
    total_amount?: any[]; // Array of currency totals
    totalamount?: any[]; // Alternative name for currency totals
    settlement_currency?: string; // Used in template
    netamount?: number; // Used in template
    total?: number;
}

export interface SettlementForm {
    settlement_type: string;
    bankaccount: string;
    note: string;
    merchantid: string;
}

@Directive()
export abstract class BaseSettlementComponent implements OnInit, OnChanges {
    protected readonly apiService = inject(ApiService);
    protected readonly authService = inject(AuthService);
    protected readonly cdr = inject(ChangeDetectorRef);
    protected readonly datePipe = inject(DatePipe);
    protected readonly simpleAccessService = inject(SimpleAccessService);
    protected readonly destroy$ = new Subject<void>();

    // TODO: Skipped for migration because:
    //  Your application code writes to the input. This prevents migration.
    @Input() settlementId: string | null = null;
    // TODO: Skipped for migration because:
    //  This input is used in a control flow expression (e.g. `@if` or `*ngIf`)
    //  and migrating would break narrowing currently.
    @Input() settlementData: any = null;
    // TODO: Skipped for migration because:
    //  Your application code writes to the input. This prevents migration.
    @Input() action: string = 'view';
    // TODO: Skipped for migration because:
    //  Your application code writes to the input. This prevents migration.
    @Input() id: string | null = null;
    // TODO: Skipped for migration because:
    //  Your application code writes to the input. This prevents migration.
    @Input() mer_name: string = '';
    readonly save = output<void>(); //NOSONAR
    readonly cancel = output<void>(); //NOSONAR

    // API URL
    API_URL = environment.apiUrl;

    // Loading states
    isLoading = true;
    isUpdating = false;
    hasBackendError = false;
    backendErrorMessage = '';

    // Data
    order_result: OrderResult | null = null;
    currency_group: CurrencyGroup[] = [];
    refund_currency_group: RefundCurrencyGroup[] = [];
    bankAccounts: VmsSelectOption[] = [];

    // Pagination
    paginator = {
        page: 0,
        pageSize: 10,
        total: 0
    };

    // Filter model for API calls
    filtermodel = {
        "id": "",
        "sortby": "order._id",
        "page": 0,
        "pagesize": 10,
        "sortdirection": -1,
    };

    // Settlement form
    settlementForm: SettlementForm = {
        settlement_type: '',
        bankaccount: '',
        note: '',
        merchantid: ''
    };

    // UI state
    is_bank_selected: boolean = false;

    // Settlement type options
    settlementTypeOptions: VmsSelectOption[] = [
        { id: 'BANK', itemName: 'Bank' },
        { id: 'PAYOUT', itemName: 'Payout' },
        { id: 'MANUAL', itemName: 'Manual' }
    ];

    // Table columns for transaction display
    transactionColumns: TableColumn[] = [
        { key: 'txnid', label: 'Transaction ID', width: '150px', type: 'text' },
        { key: 'tdr', label: 'TDR', width: '100px', type: 'text' },
        { key: 'tax', label: 'Tax', width: '100px', type: 'text' },
        { key: 'trans_amt', label: 'Trans Amt', width: '120px', type: 'text' },
        { key: 'settlement_amt', label: 'Settlement Amt', width: '140px', type: 'text' }
    ];

    transactionTableData: TableRow[] = [];
    refundTableData: TableRow[] = [];
    editAccess: boolean = false;

    ngOnInit(): void {
        // Always show basic info immediately
        this.isLoading = false;

        // Reset pagination to page 1 when component opens
        this.paginator.page = 0;
        this.filtermodel.page = 0;

        // Ensure pagination settings are synchronized
        this.filtermodel.pagesize = this.paginator.pageSize;

        // First check if we have settlementData and process it
        if (this.settlementData) {
            this.processSettlementData();
        }

        // Use either settlementId or id for backward compatibility
        const activeId = this.settlementId || this.id; // NOSONAR
        if (activeId) {
            this.getGroupSettlements();
        }

        this.simpleAccessService.getData("Payments", "Settlements").pipe(takeUntil(this.destroy$)).subscribe(data => {
            if (data?.access?.includes("Edit")) {
                this.editAccess = true;
            }
        });
    }

    ngOnChanges(changes: SimpleChanges): void {
        // Handle changes to settlementData
        if (changes['settlementData'] && this.settlementData) {
            this.processSettlementData();
        }

        // Handle changes to settlement ID
        if ((changes['settlementId'] || changes['id']) && (this.settlementId || this.id)) { // NOSONAR
            this.paginator.page = 0;
            this.filtermodel.page = 0;
            this.getGroupSettlements();
        }
    }

    // Process data from settlementData input
    protected processSettlementData(): void {
        this.order_result = this.settlementData;

        const orderData = this.settlementData?.order || // NOSONAR
            this.settlementData?.cashback_order || // NOSONAR
            this.settlementData?.result_data?.order || // NOSONAR
            this.settlementData?.result_data?.cashback_order || // NOSONAR
            [];

        const totalAmountData = this.settlementData?.total_amount || // NOSONAR
            this.settlementData?.totalamount || // NOSONAR
            this.settlementData?.total_amount1 || // NOSONAR
            this.settlementData?.result_data?.total_amount || // NOSONAR
            this.settlementData?.result_data?.totalamount || // NOSONAR
            this.settlementData?.result_data?.total_amount1 || // NOSONAR
            this.settlementData?.alldata?.total_amount || // NOSONAR
            this.settlementData?.settlement_totals || // NOSONAR
            this.settlementData?.currency_totals || // NOSONAR
            [];

        if (!totalAmountData.length) {
            if (this.settlementData?.netamount || this.settlementData?.total_settlements || this.settlementData?.settlement_amount) { // NOSONAR
                const singleTotal = {
                    currency: this.settlementData?.settlement_currency || 'USD', // NOSONAR
                    amount: this.settlementData?.netamount || this.settlementData?.total_settlements || this.settlementData?.settlement_amount || 0, // NOSONAR
                    settlement_amount: this.settlementData?.settlement_amount || this.settlementData?.netamount || 0 // NOSONAR
                };
                this.updateCurrencyCards([singleTotal]);
            }

            if (this.settlementData?.alldata) {
                const alldataTotal = {
                    currency: this.settlementData.alldata?.settlement_currency || 'USD', // NOSONAR
                    amount: this.settlementData.alldata?.netamount || this.settlementData.alldata?.total_amount || 0, // NOSONAR
                    settlement_amount: this.settlementData.alldata?.settlement_amount || this.settlementData.alldata?.netamount || 0 // NOSONAR
                };
                if (alldataTotal.amount > 0) {
                    this.updateCurrencyCards([alldataTotal]);
                }
            }
        } else {
            this.updateCurrencyCards(totalAmountData);
        }

        this.updateTableDataFromOrder(orderData);

        const groupData = this.settlementData?.groupdata || this.settlementData?.result_data?.groupdata; // NOSONAR
        if (groupData?.length) {
            this.currency_group = [...this.currency_group, ...groupData];
        }

        const refundGroupData = this.settlementData?.refund_groupdata || this.settlementData?.result_data?.refund_groupdata; // NOSONAR
        if (refundGroupData?.length) {
            this.refund_currency_group = refundGroupData;
            this.updateRefundTableData();
        }

        const merchantId = this.settlementData?.alldata?.merchant_id || // NOSONAR
            this.settlementData?.result_data?.alldata?.merchant_id || // NOSONAR
            this.settlementData?.merchant_id;
        if (merchantId) {
            this.getMerchantBankAccounts(merchantId);
            this.settlementForm.merchantid = merchantId;
        }

        this.paginator.total = orderData.length || this.settlementData?.total || 0; // NOSONAR
        this.cdr.detectChanges();
    }

    public openModal(id: string, action: string = 'view', merchantName: string = ''): void {
        this.settlementId = id;
        this.id = id;
        this.action = action;
        this.mer_name = merchantName;

        this.paginator.page = 0;
        this.filtermodel.page = 0;

        this.getGroupSettlements();
    }

    getGroupSettlements(): void {
        const activeId = this.settlementId || this.id; // NOSONAR
        if (!activeId) {
            console.error('No settlement ID provided');
            this.isLoading = false;
            return;
        }

        this.isLoading = true;
        this.hasBackendError = false;
        this.backendErrorMessage = '';

        this.filtermodel.id = activeId;

        this.apiService.post('/base/settlement/group', this.filtermodel).subscribe({
            next: (result: any) => {
                this.handleSuccessfulResponse(result);
                this.cdr.detectChanges();
            },
            error: (error) => {
                this.handleErrorResponse(error);
                this.cdr.detectChanges();
            }
        });
    }

    protected handleSuccessfulResponse(result: any): void {
        this.order_result = result.result_data;

        let orderData: any[] = [];
        if (this.order_result?.groupdata?.length) {
            this.order_result.groupdata.forEach(group => {
                if (group.currency_order && Array.isArray(group.currency_order)) {
                    orderData = [...orderData, ...group.currency_order];
                }
            });
        }

        if (orderData.length === 0) {
            orderData = this.order_result?.order || // NOSONAR
                this.order_result?.cashback_order || // NOSONAR
                [];
        }

        const totalAmountData = this.order_result?.totalamount || // NOSONAR
            this.order_result?.total_amount || // NOSONAR
            [];

        this.updateTableDataFromOrder(orderData);
        this.updateCurrencyCards(totalAmountData);

        if (this.order_result?.groupdata?.length) {
            this.currency_group = this.order_result.groupdata;
        }

        if (this.order_result?.refund_groupdata?.length) {
            this.refund_currency_group = this.order_result.refund_groupdata;
            this.updateRefundTableData();
        }

        if (this.order_result?.alldata?.merchant_id) {
            this.getMerchantBankAccounts(this.order_result.alldata.merchant_id);
            this.settlementForm.merchantid = this.order_result.alldata.merchant_id;
        }

        this.paginator.total = this.order_result?.total || orderData.length || 0; // NOSONAR
        this.isLoading = false;
        this.cdr.detectChanges();
    }

    protected updateTableDataFromOrder(orderData: any[]): void {
        this.transactionTableData = [];

        if (orderData.length === 0) {
            return;
        }

        orderData.forEach((order, index) => {
            const txnid = order.txnid || order.order_id || order._id || order.id || `txn_${index}`; // NOSONAR
            const amount = order.amount || order.transaction_amount || order.trans_amount || 0; // NOSONAR
            const currency = order.currency || order.settlement_currency || 'USD'; // NOSONAR
            const tdr = order.tdr || order.commission || order.fee || 0; // NOSONAR
            const tax = order.tax || order.gst || order.vat || 0; // NOSONAR
            const settlementAmount = order.settlement_amount || order.net_amount || amount; // NOSONAR

            const tableRow = {
                id: txnid,
                txnid: txnid,
                tdr: tdr.toString(),
                tax: tax.toString(),
                trans_amt: `${currency} ${(amount / 100).toFixed(2)}`,
                settlement_amt: `${currency} ${(settlementAmount / 100).toFixed(2)}`
            };

            this.transactionTableData.push(tableRow);
        });

        this.cdr.detectChanges();
    }

    protected updateCurrencyCards(totalAmountData: any[]): void {
        this.currency_group = [];
        this.refund_currency_group = [];

        totalAmountData.forEach((currencyData, index) => {
            const currencyGroup = {
                _id: currencyData.currency || `currency_${index}`, // NOSONAR
                currency_order: [],
                total_amount: currencyData.amount || 0, // NOSONAR
                settlement_amount: currencyData.settlement_amount || 0, // NOSONAR
                currency: currencyData.currency || 'USD', // NOSONAR
                display_amount: currencyData.currency ?
                    `${currencyData.currency} ${(currencyData.amount / 100).toFixed(2)}` :
                    `${(currencyData.amount / 100).toFixed(2)}`,
                display_settlement: currencyData.currency ?
                    `${currencyData.currency} ${(currencyData.settlement_amount / 100).toFixed(2)}` :
                    `${(currencyData.settlement_amount / 100).toFixed(2)}`
            };

            this.currency_group.push(currencyGroup);
        });
    }

    protected updateRefundTableData(): void {
        this.refundTableData = [];

        if (!this.refund_currency_group?.length) {
            return;
        }

        this.refund_currency_group.forEach(curr => {
            if (curr.currency_order && Array.isArray(curr.currency_order)) {
                curr.currency_order.forEach(order => {
                    this.refundTableData.push({
                        id: order._id || order.txnid || '', // NOSONAR
                        txnid: order.txnid || order.order_id || '', // NOSONAR
                        tdr: order.tdr?.toString() || '0', // NOSONAR
                        tax: order.tax?.toString() || '0', // NOSONAR
                        trans_amt: `${curr._id} ${((order.amount || 0) / 100).toFixed(2)}`, // NOSONAR
                        settlement_amt: `${curr._id} ${((order.settlement_amount || order.amount || 0) / 100).toFixed(2)}` // NOSONAR
                    });
                });
            } else if (curr.refund_order && Array.isArray(curr.refund_order)) {
                curr.refund_order.forEach(order => {
                    this.refundTableData.push({
                        id: order.id || order.txnid || '', // NOSONAR
                        txnid: order.txnid || '', // NOSONAR
                        tdr: order.tdr?.toString() || '0', // NOSONAR
                        tax: order.tax?.toString() || '0', // NOSONAR
                        trans_amt: `${curr._id} ${((order.amount || 0) / 100).toFixed(2)}`, // NOSONAR
                        settlement_amt: `${curr._id} ${((order.settlement_amount || 0) / 100).toFixed(2)}` // NOSONAR
                    });
                });
            }
        });
    }

    protected handleErrorResponse(error: any): void {
        this.hasBackendError = true;

        if (error.status === 500 && (error.error?.message?.includes('ObjectId') || error.message?.includes('ObjectId'))) { // NOSONAR
            this.backendErrorMessage = 'Backend ObjectId compatibility issue detected. The backend needs to be updated to use "new mongoose.Types.ObjectId()" instead of "mongoose.Types.ObjectId()".';
        } else if (error.status === 500) {
            this.backendErrorMessage = 'Backend server error. Showing basic settlement information.';
        } else {
            this.backendErrorMessage = `API error (${error.status || 'Unknown'}). Showing basic settlement information.`; // NOSONAR
        }
        this.isLoading = false;
        this.cdr.detectChanges();
    }

    getMerchantBankAccounts(mid: string): void {
        const bankfiltermodel = {
            "model": "settlement_bank_account",
            "filters": { "merchant": mid },
            "sortby": "updatedAt",
            "page": 0,
            "pagesize": 10,
            "sortdirection": -1,
            "fields": ["name", "acc_no"]
        };

        this.apiService.post('/base/filter', bankfiltermodel).subscribe({
            next: (result: any) => {
                if (result.items) {
                    this.bankAccounts = result.items.map((account: any) => ({
                        id: account._id,
                        itemName: account.name
                    }));
                }
                this.cdr.detectChanges();
            },
            error: (error) => {
                this.cdr.detectChanges();
            }
        });
    }

    onSettlementTypeChange(value: any): void {
        const type = typeof value === 'string' ? value : (value?.id || value); // NOSONAR
        this.settlementForm.settlement_type = type;

        if (type == 'BANK') {
            this.is_bank_selected = true;
        } else {
            this.is_bank_selected = false;
        }

        if (type !== 'BANK') {
            this.settlementForm.bankaccount = '';
        }

        this.cdr.detectChanges();
    }

    onBankAccountChange(value: any): void {
        const bankAccountId = typeof value === 'string' ? value : (value?.id || value); // NOSONAR
        this.settlementForm.bankaccount = bankAccountId;
        this.cdr.detectChanges();
    }

    updateSettlements(): void {
        const activeId = this.settlementId || this.id; // NOSONAR

        if ((this.settlementForm.settlement_type == 'BANK' && this.settlementForm.bankaccount != '') || // NOSONAR
            this.settlementForm.settlement_type == 'PAYOUT' || // NOSONAR
            this.settlementForm.settlement_type == 'MANUAL') {

            const cnf = confirm("Are you sure want to settle account.\nEnter Ok to continue.");
            if (cnf) {
                this.isUpdating = true;
                this.apiService.post(`/base/settlement/${activeId}/settle`, this.settlementForm).subscribe({
                    next: (data: any) => {
                        this.isUpdating = false;
                        if (data.status == true) { // NOSONAR
                            // TODO: The 'emit' function requires a mandatory void argument
                            this.save.emit();
                        } else if (data.message == 'utr_id is required') {
                            alert('UTR ID is required');
                        }
                    },
                    error: (error) => {
                        this.isUpdating = false;
                        alert('Error updating settlement');
                    }
                });
            }
        } else {
            alert("Please select bank account");
        }
    }

    onPageChange(event: { page: number; pageSize: number }): void {
        this.paginator.page = event.page - 1;
        this.paginator.pageSize = event.pageSize;
        this.filtermodel.page = event.page - 1;
        this.filtermodel.pagesize = event.pageSize;

        this.loadTableDataOnly();
    }

    protected loadTableDataOnly(): void {
        const activeId = this.settlementId || this.id; // NOSONAR
        if (!activeId) {
            return;
        }

        this.filtermodel.id = activeId;

        this.apiService.post('/base/settlement/group', this.filtermodel).subscribe({
            next: (result: any) => {
                const orderResult = result.result_data;
                let orderData: any[] = [];

                if (orderResult?.groupdata?.length) {
                    orderResult.groupdata.forEach((group: any) => {
                        if (group.currency_order && Array.isArray(group.currency_order)) {
                            orderData = [...orderData, ...group.currency_order];
                        }
                    });
                }

                if (orderData.length === 0) {
                    orderData = orderResult?.order || orderResult?.cashback_order || []; // NOSONAR
                }

                this.updateTableDataFromOrder(orderData);
                this.paginator.total = orderResult?.total || orderData.length || this.paginator.total; // NOSONAR

                this.cdr.detectChanges();
            },
            error: (error) => {
                console.error('Error loading table data:', error);
                this.cdr.detectChanges();
            }
        });
    }

    onSort(event: string): void {
        this.filtermodel.sortby = event;
        this.getGroupSettlements();
    }

    openPrintReport(): void {
        const activeId = this.settlementId || this.id; // NOSONAR
        if (activeId) {
            window.open(this.printReportUrl, '_blank');
        }
    }

    onCancel(): void {
        // TODO: The 'emit' function requires a mandatory void argument
        this.cancel.emit();
    }

    get merchantName(): string {
        return this.mer_name || // NOSONAR
            this.settlementData?.merchant_name || // NOSONAR
            this.settlementData?.alldata?.merchant_name || // NOSONAR
            this.settlementData?.result_data?.alldata?.merchant_name || // NOSONAR
            this.order_result?.alldata?.merchant_name || // NOSONAR
            'N/A';
    }

    get formattedFromDate(): string {
        const fromDate = this.order_result?.alldata?.from_date || // NOSONAR
            this.settlementData?.alldata?.from_date || // NOSONAR
            this.settlementData?.result_data?.alldata?.from_date || // NOSONAR
            this.settlementData?.from_date;
        return fromDate ? this.datePipe.transform(fromDate, 'dd.MM.y') || '' : ''; // NOSONAR
    }

    get formattedToDate(): string {
        const toDate = this.order_result?.alldata?.to_date || // NOSONAR
            this.settlementData?.alldata?.to_date || // NOSONAR
            this.settlementData?.result_data?.alldata?.to_date || // NOSONAR
            this.settlementData?.to_date;
        return toDate ? this.datePipe.transform(toDate, 'dd.MM.y') || '' : ''; // NOSONAR
    }

    get canEdit(): boolean {
        return this.action === 'edit';
    }

    get showBasicView(): boolean {
        return this.hasBackendError || (!this.order_result && this.settlementData); // NOSONAR
    }

    get hasSettlementData(): boolean {
        return !!(this.order_result || this.settlementData); // NOSONAR
    }

    get printReportUrl(): string {
        const activeId = this.settlementId || this.id; // NOSONAR
        return `${this.API_URL}/base/settlement/generate/report/${activeId}`;
    }
}
