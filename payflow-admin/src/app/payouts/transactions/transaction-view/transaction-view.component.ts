import { Component, Input, OnInit, OnChanges, SimpleChanges, inject, ChangeDetectorRef, input, output } from '@angular/core';

import { VmsCardComponent } from '../../../shared/components/layout-components/vms-card/vms-card.component';
import { ApiService } from '../../../shared/services/api.service';
import { ApiResponse } from '../../../shared/models/common.model';
import { environment } from '../../../../environments/environment';
import { VmsTableComponent } from '../../../shared/components/data-components/vms-table/vms-table.component';
import { VmsButtonComponent } from '../../../shared/components/forms-components/vms-button/vms-button.component';
import type { User } from '../../../shared/services/auth.service';
import { AuthService } from '../../../shared/services/auth.service';

interface TransactionData {
  id: string;
  transaction_id: string;
  order_id: string;
  customer_name?: string;
  customer_email: string;
  customer_mobile: string;
  customer_first_name?: string;
  customer_last_name?: string;
  initiated_on: string;
  merchant_name: string;
  acquirer_name: string;
  currency: string;
  amount: string;
  status: string;
  url?: string;
  success_url?: string;
  fail_url?: string;
  pg_cancel_url?: string;
  [key: string]: string | number | boolean | Date | null | undefined;
}

@Component({
  selector: 'app-transaction-view',
  imports: [VmsCardComponent, VmsTableComponent, VmsButtonComponent],
  templateUrl: './transaction-view.component.html',
  styleUrl: './transaction-view.component.scss',
})
export class TransactionViewComponent implements OnInit, OnChanges {
  // Constants
  private readonly DEFAULT_PAGE_SIZE = 100;
  private readonly DEFAULT_SORT_DIRECTION = 1;
  private readonly AMOUNT_DIVISOR = 100;
  private readonly DEFAULT_AMOUNT = '0.00';
  private readonly STATUS_NA = 'N/A';

  // Services
  private readonly authService = inject(AuthService);
  private readonly apiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);

  // State properties
  isLoading = false;
  user$: User | null = null;
  userEmail = '';
  activeTab = 'overview';
  isLoadingWebhook = false;

  // Data properties
  auditTableData: any[] = [];
  logsdata: any[] = [];
  webhookdata: Record<string, unknown>[] = [];
  webhook_statusdata: Record<string, unknown>[] = [];
  refund_details: Record<string, unknown>[] = [];

  // Input/Output
  readonly ruleId = input<number | null>(null);
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  @Input() selectedRuleData: TransactionData | null = null;
  readonly save = output<void>();
  readonly cancelEvent = output<void>();

  // API URL
  API_URL = environment.apiUrl;

  // Table configuration
  auditTableColumns: {
    key: string;
    label: string;
    width: string;
    type?: "number" | "img" | "date" | "text" | "badge" | "action";
  }[] = this.createAuditTableColumns();

  ledgerRes: any = null;

  /**
   * Create audit table columns configuration
   */
  private createAuditTableColumns() {
    return [
      { key: 'createdAt', label: 'Executed At', width: '180px', type: 'date' as const },
      { key: 'message', label: 'Message', width: '180px', type: 'text' as const },
      { key: 'prev_status', label: 'Prev Status', width: '120px', type: 'text' as const },
      { key: 'status', label: 'Status', width: '120px', type: 'badge' as const },
      { key: 'executed_by', label: 'Executed By', width: '180px', type: 'text' as const },
      { key: 'action', label: 'Action', width: '150px', type: 'action' as const }
    ];
  }

  getFormattedAmount(): string {
    const amount = this.selectedRuleData?.amount;
    if (!amount) return this.DEFAULT_AMOUNT;
    const numAmount = typeof amount === 'string' ? parseFloat(amount) : amount;
    return (numAmount / this.AMOUNT_DIVISOR).toLocaleString();
  }

  // Event handlers for vms-table
  onUpdateStatus = (row: any) => {
    // Implement your update status logic here
  }

  rowSelected(event: any) {
    // Handle row selection
  }

  allRowsSelected(event: any) {
    // Handle all rows selection
  }

  emitAttribute(event: any) {
    // Handle attribute emission
  }

  iconClick(event: any) {
    // Handle icon click
  }

  actionClicked(event: any) {
    // Handle action click for webhook table if needed
  }

  ngOnInit(): void {
    this.isLoading = true;
    this.initializeUser();
  }

  /**
   * Initialize logged-in user from AuthService
   */
  private initializeUser(): void {
    if (this.authService.isLoggedIn()) {
      const user = this.authService.getCurrentUser();
      if (user) {
        this.user$ = user;
        this.userEmail = user.email;
      }
    }
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['selectedRuleData']) {
      this.handleRuleDataChange(changes['selectedRuleData']);
      this.handlePaymetLedgerData(changes['selectedRuleData'])
    }
  }

  /**
   * Handle changes to selectedRuleData
   */
  private handleRuleDataChange(change: any): void {
    const newValue = change.currentValue;

    if (this.isValidTransactionData(newValue)) {
      this.loadTransactionLogs();
      this.cdr.detectChanges();
    } else {
      this.handleInvalidRuleData(change.previousValue);
    }
  }

  /**
   * Handle invalid rule data by keeping previous valid data if available
   */
  private handleInvalidRuleData(previousValue: any): void {
    if (previousValue && this.isValidTransactionData(previousValue)) {
      this.selectedRuleData = previousValue;
    } else {
      this.selectedRuleData = null;
    }
    this.cdr.detectChanges();
  }

  private loadTransactionLogs(): void {
    if (!this.selectedRuleData?.order_id) {
      return;
    }

    const filtermodel = this.createFilterModel('payout_order_logs',
      { order_id: this.selectedRuleData.id },
      ['title', 'raw_data', 'createdAt']
    );

    this.apiService.post(`${this.API_URL}/base/filter`, filtermodel).subscribe({
      next: (result: any) => {
        this.logsdata = result.data["items"] || [];
      },
      error: (error) => {
        console.error("Error loading transaction logs:", error);
        this.logsdata = [];
      }
    });
  }

  /**
   * Create a standardized filter model
   */
  private createFilterModel(
    model: string,
    filters: Record<string, unknown>,
    fields: string[]
  ): Record<string, unknown> {
    return {
      model,
      filters,
      sortby: 'createdAt',
      page: 0,
      pagesize: this.DEFAULT_PAGE_SIZE,
      sortdirection: this.DEFAULT_SORT_DIRECTION,
      fields
    };
  }

  private isValidTransactionData(data: any): boolean {
    // Check if data exists and is not an empty array
    if (!data || Array.isArray(data) || typeof data !== 'object') {
      return false;
    }

    // Check if it has required properties
    return data.id || data.transaction_id || data.order_id;
  }

  // Tab management method
  setActiveTab(tab: string): void {
    this.activeTab = tab;
    if (tab === 'audit') {
      this.isLoadingWebhook = true;
      this.loadWebhookData();
    }
  }

  // Load webhook data
  private loadWebhookData(): void {
    if (!this.selectedRuleData) return;

    const transId = this.getTransactionId();
    if (!transId) return;

    this.isLoadingWebhook = true;
    this.loadWebhookDataAPI(transId);
    this.loadWebhookStatusData(transId);
    this.loadRefundData(String(transId));
  }

  /**
   * Get transaction ID from various possible fields
   */
  private getTransactionId(): string | undefined {
    const transId = this.selectedRuleData?.['trans_id'] ||
      this.selectedRuleData?.['transaction_id'] ||
      this.selectedRuleData?.['id'];

    return transId ? String(transId) : undefined;
  }

  /**
   * Load webhook data from API
   */
  private loadWebhookDataAPI(transId: string): void {
    const webhookFilterModel = this.createFilterModel(
      'webhook_data',
      { order_id: transId },
      ['data', 'prev_status', 'webhook_resp', 'status', 'createdAt']
    );

    this.apiService.post(`${this.API_URL}/base/filter`, webhookFilterModel).subscribe({
      next: (result: ApiResponse<unknown>) => {
        this.handleWebhookDataResponse(result);
      },
      error: () => {
        this.webhookdata = [];
        this.isLoadingWebhook = false;
        this.cdr.detectChanges();
      }
    });
  }

  /**
   * Handle webhook data API response
   */
  private handleWebhookDataResponse(result: ApiResponse<unknown>): void {
    const data = result.data as Record<string, unknown>;
    this.webhookdata = ((data["items"] as Record<string, unknown>[]) || []).map((item, idx) => ({
      id: item['createdAt'] || idx,
      ...item
    }));
    this.isLoadingWebhook = false;
    this.cdr.detectChanges();
  }

  /**
   * Load webhook status data from API
   */
  private loadWebhookStatusData(transId: string): void {
    const webhookStatusModel = this.createFilterModel(
      'order_model',
      { trans_id: transId },
      ['status', 'message', 'createdAt']
    );

    this.apiService.post(`${this.API_URL}/base/filter`, webhookStatusModel).subscribe({
      next: (result: ApiResponse<unknown>) => {
        this.handleWebhookStatusResponse(result);
      },
      error: () => {
        this.webhook_statusdata = [];
        this.auditTableData = [];
        this.cdr.detectChanges();
      }
    });
  }

  /**
   * Handle webhook status API response
   */
  private handleWebhookStatusResponse(result: ApiResponse<unknown>): void {
    const data = result.data as Record<string, unknown>;
    this.webhook_statusdata = (data["items"] as Record<string, unknown>[]) || [];

    if (this.webhook_statusdata.length > 0) {
      this.webhook_statusdata[0]['prev_status'] = this.selectedRuleData?.['status'];
    }

    this.auditTableData = this.webhook_statusdata.map(data1 => ({
      ...data1,
      executed_by: data1['executed_by'] || data1['user'] || data1['email'] || this.userEmail,
      action: 'update'
    }));

    this.cdr.detectChanges();
  }

  private loadRefundData(_transId: string): void {
    // This would need to be implemented based on your API structure
    // For now, setting empty array
    this.refund_details = [];
  }

  handleSave(): void {
    // TODO: The 'emit' function requires a mandatory void argument
    this.save.emit();
  }

  handleCancel(): void {
    // TODO: The 'emit' function requires a mandatory void argument
    this.cancelEvent.emit();
  }

  getStatusClass(): string {
    const status = this.selectedRuleData?.status?.toLowerCase();
    const statusMap: Record<string, string> = {
      'captured': 'status-success',
      'success': 'status-success',
      'pending': 'status-pending',
      'failed': 'status-failed',
      'error': 'status-failed'
    };
    return statusMap[status || ''] || 'status-default'; // NOSONAR
  }

  formatDate(date: string | undefined): string {
    if (!date || date === this.STATUS_NA) return this.STATUS_NA;
    try {
      return new Date(date).toLocaleDateString();
    } catch {
      return this.STATUS_NA;
    }
  }

  getStringValue(value: string | number | boolean | Date | null | undefined | unknown): string { //NOSONAR
    if (value === null || value === undefined) return this.STATUS_NA; //NOSONAR
    return String(value); //NOSONAR
  }

  getMerchantName(data: TransactionData): string {
    if (data['merchant_name']) return String(data['merchant_name']);

    const merchant = this.getMerchantObject(data);
    if (merchant?.['name']) return String(merchant['name']); //NOSONAR

    return this.STATUS_NA;
  }

  getMerchantId(data: TransactionData): string {
    const merchant = this.getMerchantObject(data);
    if (merchant?.['mid']) return String(merchant['mid']); //NOSONAR
    if (merchant?.['id']) return String(merchant['id']); //NOSONAR

    return this.STATUS_NA;
  }

  /**
   * Get merchant object from transaction data
   */
  private getMerchantObject(data: TransactionData): Record<string, unknown> | null {
    const merchant = data['merchant'];
    if (merchant && typeof merchant === 'object' && !(merchant instanceof Date)) {
      return merchant as Record<string, unknown>;
    }
    return null;
  }

  getPaymentMethod(data: TransactionData): string {
    const paymentDetails = data['payment_method_details'];
    if (paymentDetails && typeof paymentDetails === 'object' && !(paymentDetails instanceof Date)) {
      const detailsObj = paymentDetails as Record<string, unknown>;
      if (detailsObj['type']) return String(detailsObj['type']); //NOSONAR
    }
    return data['payment_method'] ? String(data['payment_method']) : this.STATUS_NA;
  }

  getStatusVariant(): string {
    const status = this.selectedRuleData?.['status'];
    const statusVariantMap: Record<string, string> = {
      'completed': 'success',
      'success': 'success',
      'successful': 'success',
      'failed': 'danger',
      'error': 'danger',
      'declined': 'danger',
      'pending': 'warning',
      'processing': 'warning',
      'created': 'info',
      'initiated': 'info'
    };
    return statusVariantMap[status?.toLowerCase() || ''] || 'secondary'; // NOSONAR
  }

  getUrlFromResponse(): string {
    if (!this.selectedRuleData) return this.STATUS_NA;

    const urlFields = [
      'url',
      'redirect_url',
      'success_url',
      'merchant_url',
      'callback_url',
      'return_url',
      'website_url',
      'site_url'
    ];

    for (const field of urlFields) {
      if (this.selectedRuleData[field]) {
        return String(this.selectedRuleData[field]);
      }
    }

    return this.STATUS_NA;
  }

  // Helper method to format webhook data for display
  formatWebhookData(data: unknown): string {
    if (!data) return this.STATUS_NA;
    if (typeof data === 'string') return data;
    try {
      return JSON.stringify(data, null, 2);
    } catch {
      return String(data);//NOSONAR
    }
  }

  handlePaymetLedgerData(change: any): void {
    const newValue = change.currentValue;
    if (newValue && typeof newValue === 'object' && !Array.isArray(newValue)) {
      console.log('Payment ledger data:', newValue);
      const ledgerPayload = this.createFilterModel(
        'payment_ledger',
        { trans_id: newValue.transaction_id },
        ['paymentMode', 'balanceAmount', 'balanceCount']
      );
      console.log('Payment ledger payload:', ledgerPayload);
      this.apiService.post(`${this.API_URL}/base/filter`, ledgerPayload).subscribe({
        next: (result: ApiResponse<unknown>) => {
          console.log('Payment ledger response:', result);
          const data = result?.data as Record<string, unknown> | undefined;
          this.ledgerRes = data?.['items'] || [];
          this.cdr.detectChanges();
        },
        error: () => {
          console.error('Error fetching payment ledger data');
          this.cdr.detectChanges();
        }
      });
    }
  }
}

