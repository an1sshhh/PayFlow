import { Component, Input, OnInit, OnChanges, SimpleChanges, inject, ChangeDetectorRef, DestroyRef, input, output } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import moment from 'moment';
import { ActionOption, PfTableComponent, PfTabsComponent, paymentTypeText } from '../../ui/data';
import { PfTextAreaComponent } from '../../ui/forms';
import { PfAlertComponent, PfBadgeComponent, PfButtonComponent, PfDescriptionItem, PfDescriptionListComponent, PfEmptyStateComponent, PfModalComponent, PfSectionComponent, PfSpinnerComponent, PfToastComponent } from '../../ui/layout';
import { PfIconComponent } from '../../ui/icon/icon.component';
import { STATUS_COLORS, currencyLabel, statusBadge, statusText } from '../transaction-status';
import { ApiService } from '../../shared/services/api.service';
import { ApiResponse } from '../../shared/models/common.model';
import { environment } from '../../../environments/environment';
import type { User } from '../../shared/services/auth.service';
import { AuthService } from '../../shared/services/auth.service';
import { SimpleAccessService, SimpleUserAccess } from '../../shared/services/simpleaccess.service';
import { RefundAmountComponent } from '../refund-amount/refund-amount.component';
import { StatusChangeComponent } from '../status-change/status-change.component';

interface TableRow {
  id: string | number;
  [key: string]: any;
}

// Type alias for table column type
type TableColumnType = "number" | "img" | "date" | "text" | "badge" | "action";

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
  imports: [
    FormsModule, NgTemplateOutlet, PfAlertComponent, PfBadgeComponent, PfButtonComponent, PfDescriptionListComponent, PfEmptyStateComponent,
    PfIconComponent, PfModalComponent, PfSectionComponent, PfSpinnerComponent, PfTableComponent, PfTabsComponent, PfTextAreaComponent, PfToastComponent, RefundAmountComponent, StatusChangeComponent,
  ],
  templateUrl: './transaction-view.component.html',
  styleUrl: './transaction-view.component.scss',
})
export class TransactionViewComponent implements OnInit, OnChanges {
  getFormattedAmount(): string {
    const amount = this.selectedRuleData?.amount;
    if (!amount) return '0.00';
    return this.toMajor(typeof amount === 'string' ? parseFloat(amount) : amount);
  }

  /** Orders and their refunds are stored in minor units. Blank stays blank. */
  private toMajor(minor: unknown): string {
    if (minor === null || minor === undefined || minor === '') return '';
    return (Number(minor) / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  private readonly authService = inject(AuthService);
  isLoading = false;
  user$: User | null = null;
  userEmail = '';
  showStatusChangeModal = false;

  readonly currencyLabel = currencyLabel;
  readonly statusText = statusText;
  readonly statusBadge = statusBadge;

  // Fixed lists: the tabs component redraws whenever it receives a new array.
  private readonly tabKeys = ['overview', 'audit', 'chargeback'];
  private readonly standardTabs = [{ label: 'Overview' }, { label: 'Refunds and audit' }];
  private readonly tabsWithChargeback = [...this.standardTabs, { label: 'Chargeback' }];

  get tabs(): { label: string }[] {
    return this.isChargebackEligible() ? this.tabsWithChargeback : this.standardTabs;
  }

  get tabIndex(): number {
    return this.tabKeys.indexOf(this.activeTab);
  }

  onTab(index: number): void {
    this.setActiveTab(this.tabKeys[index]);
  }

  // Define table column interface for reuse
  private createTableColumn(key: string, label: string, width: string, type?: TableColumnType) {
    return { key, label, width, type, ...(type === 'badge' ? { badgeMapping: { colors: STATUS_COLORS } } : {}) };
  }

  // Common method to transform table data with ID assignment
  private transformTableData(items: Record<string, unknown>[], prefix: string): TableRow[] {
    return (items || []).map((item, idx) => ({
      id: (item['_id'] || item['id'] || item['createdAt'] || `${prefix}_${idx}`) as string | number,
      ...item
    }));
  }

  // Transform refund data with date formatting
  private transformRefundData(items: Record<string, unknown>[]): TableRow[] {
    return (items || []).map((item, idx) => ({
      id: (item['_id'] || item['id'] || item['createdAt'] || `refund_${idx}`) as string | number,
      ...item,
      createdAt: this.orderTime(item['createdAt'])
    }));
  }

  // Common error handling method
  private handleError(message: string, error: unknown, resetCallback?: () => void): void {
    console.error(message, error);
    if (resetCallback) resetCallback();
    this.cdr.detectChanges();
  }

  // Common method to format items with date
  private formatItemsWithDate(items: Record<string, unknown>[]): Record<string, unknown>[] {
    return (items || []).map((item) => ({
      ...item,
      createdAt: this.orderTime(item['createdAt'])
    }));
  }

  webhookTableColumns: {
    key: string;
    label: string;
    width: string;
    type?: TableColumnType;
  }[] = [
      this.createTableColumn('createdAt', 'Created at', '180px', 'text'),
      this.createTableColumn('data', 'Data', '200px', 'text'),
      this.createTableColumn('prev_status', 'Previous status', '120px', 'text'),
      this.createTableColumn('webhook_resp', 'Webhook response', '200px', 'text'),
      this.createTableColumn('status', 'Status', '120px', 'badge'),
    ];

  refundTableColumns: {
    key: string;
    label: string;
    width: string;
    type?: TableColumnType;
  }[] = [
      this.createTableColumn('createdAt', 'Created at', '180px', 'text'),
      this.createTableColumn('status', 'Status', '120px', 'badge'),
      this.createTableColumn('amount', 'Amount', '120px', 'number'),
      this.createTableColumn('remaining_amnt', 'Remaining amount', '160px', 'number'),
      this.createTableColumn('reason', 'Reason', '150px', 'text'),
      this.createTableColumn('total_amount', 'Total amount', '140px', 'number'),
      this.createTableColumn('cancel_points', 'Cancel points', '150px', 'number'),
      this.createTableColumn('remaining_cancel_points', 'Remaining cancel points', '180px', 'number'),
    ];

  private readonly cdr = inject(ChangeDetectorRef);
  id: number | null = null;
  webhook: any;
  selectedData: any;
  journy_data: any[] = [];
  // Role Management: View + "Order Journey" on Payments → Transactions. Same rule as the server.
  canViewOrderJourney = false;
  private readonly simpleAccess = inject(SimpleAccessService);
  private readonly destroyRef = inject(DestroyRef);

  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';

  // Chargeback properties
  chargebackNote = '';
  chargebackSaved = false;
  isSavingChargeback = false;

  onUpdateStatus = (row: any) => {
    this.id = row.id;
    this.webhook = row.webhook;
    this.selectedData = row;
    this.showStatusChangeModal = true;
  }
  closeStatusChangeModal() {
    this.showStatusChangeModal = false;
    this.loadWebhookData();
    this.isRefundEligible();
    this.cdr.detectChanges();
  }
  auditTableColumns: {
    key: string;
    label: string;
    width: string;
    type?: TableColumnType;
  }[] = [
      this.createTableColumn('createdAt', 'Executed at', '180px', 'text'),
      this.createTableColumn('message', 'Message', '180px', 'text'),
      this.createTableColumn('prev_status', 'Previous status', '120px', 'text'),
      this.createTableColumn('status', 'Status', '120px', 'badge'),
      this.createTableColumn('executed_by', 'Executed by', '180px', 'text'),
    ];


  readonly auditActions: ActionOption[] = [{ label: 'Update status', icon: 'edit' }];
  auditTableData: TableRow[] = [];
  refundTableData: TableRow[] = [];

  readonly ruleId = input<number | null>(null);
  // TODO: Skipped for migration because:
  //  This input is used in a control flow expression (e.g. `@if` or `*ngIf`)
  //  and migrating would break narrowing currently.
  @Input() selectedRuleData: TransactionData | null = null;

  readonly save = output<void>();
  readonly cancelEvent = output<void>();

  // Inject services
  private readonly apiService = inject(ApiService);

  // Tab management
  activeTab = 'overview';

  // Modal state
  showRefundModal = false;

  // API URL
  API_URL = environment.apiUrl;

  user = '';
  // Webhook data properties
  webhookdata: TableRow[] = [];
  /** `webhookdata` as the table shows it. */
  webhookRows: TableRow[] = [];
  webhook_statusdata: Record<string, unknown>[] = [];
  refund_details: Record<string, unknown>[] = [];
  isLoadingWebhook = false;

  ngOnInit(): void {
    // Ensure overview tab is active by default
    this.activeTab = 'overview';
    this.loadUser();
    this.simpleAccess.userAccess$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((access) => {
      const allowed = this.hasOrderJourneyAccess(access);
      if (allowed === this.canViewOrderJourney) return;
      this.canViewOrderJourney = allowed;
      if (allowed) this.loadJourneyData();
      else this.journy_data = [];
      this.cdr.detectChanges();
    });
  }

  private hasOrderJourneyAccess(access: SimpleUserAccess | null): boolean {
    const page = access?.componentAccess.find((p) => p.label === 'Payments')?.children?.find((c) => c.label === 'Transactions');
    return !!page?.access?.includes('View') && page.access.includes('Order Journey');
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['selectedRuleData'] && changes['selectedRuleData'].currentValue) { // NOSONAR
      // Always reset to overview tab when new transaction data is loaded
      // But if on chargeback tab and new transaction is not eligible, force to overview
      if (this.activeTab === 'chargeback' && !this.isChargebackEligible()) { // NOSONAR
        this.activeTab = 'overview';
      } else { // NOSONAR
        // Reset to overview tab for all cases when switching transactions
        this.activeTab = 'overview';
      }

      // Reset chargeback state when switching to a different transaction
      this.chargebackNote = '';
      this.chargebackSaved = false;
      this.isSavingChargeback = false;

      // Rows of the previous transaction must not show while the new ones load
      this.journy_data = [];
      this.webhookdata = [];
      this.webhookRows = [];
      this.auditTableData = [];
      this.refund_details = [];
      this.refundTableData = [];

      // Load journey data immediately when transaction data changes
      this.loadJourneyData();

      this.cdr.detectChanges();
    }
  }


  private loadJourneyData(): void {
    const ruleId = this.ruleId();
    if (!ruleId || !this.canViewOrderJourney) return;

    const filtermodel = {
      "model": "order_journey",
      "filters": { orderid: ruleId },
      "sortby": "createdAt",
      "page": 0,
      "pagesize": 100,
      "sortdirection": 1,
      "fields": ["title", "useragent", "ipaddress", "createdAt", "failure_reason"],
    };

    this.apiService.post(`${this.API_URL}/base/filter`, filtermodel).subscribe({
      next: (result: ApiResponse<unknown>) => {
        const data = result.data || result;
        this.journy_data = this.formatItemsWithDate((data as Record<string, unknown>)["items"] as Record<string, unknown>[] || []);
        this.cdr.detectChanges();
      },
      error: (error) => this.handleError('Error loading journey data', error, () => { this.journy_data = []; })
    });
  }

  setActiveTab(tab: string): void {
    this.activeTab = tab;
    if (tab === 'audit') {
      this.isLoadingWebhook = true;
      this.loadWebhookData();
    }
    if (tab === 'chargeback') {
      this.loadChargebackData();
    }
  }

  private loadUser(): void {
    this.apiService.get(this.API_URL + '/user_management/get_profile').subscribe({
      next: (res: ApiResponse<unknown>) => {
        const data = (res.data as Record<string, unknown>) || {};
        this.userEmail = (data['email'] as string) || '';
        this.cdr.detectChanges();
        this.isLoading = false;
      },
      error: (err) => this.handleError('Error fetching user profile', err, () => {
        this.isLoading = false;
      })
    });
  }



  private loadWebhookData(): void {
    if (!this.selectedRuleData) return;

    const transId = this.selectedRuleData['trans_id'] ||
      this.selectedRuleData['transaction_id'] ||
      this.selectedRuleData['id'];

    if (!transId) {
      return;
    }

    this.isLoadingWebhook = true;
    const webhookFilterModel = {
      "model": "webhook_data",
      "filters": { order_id: transId },
      "sortby": "createdAt",
      "page": 0,
      "pagesize": 100,
      "sortdirection": 1,
      "fields": ["data", "prev_status", "webhook_resp", "status", "createdAt"],
    };

    this.apiService.post(`${this.API_URL}/base/filter`, webhookFilterModel).subscribe({
      next: (result: ApiResponse<unknown>) => {
        const data = result.data as Record<string, unknown>;
        this.webhookdata = this.transformTableData(data["items"] as Record<string, unknown>[] || [], 'webhook');
        this.webhookRows = this.webhookdata.map(item => ({
          id: item.id,
          createdAt: this.formatDate(this.getStringValue(item['createdAt'])),
          data: this.formatWebhookData(item['data']),
          prev_status: statusText(item['prev_status'] || 'N/A'),
          webhook_resp: this.formatWebhookData(item['webhook_resp']),
          status: item['status'] || 'N/A',
        }));
        this.isLoadingWebhook = false;
        this.cdr.detectChanges();
      },
      error: (error) => this.handleError('Error loading webhook data', error, () => {
        this.webhookdata = [];
        this.webhookRows = [];
        this.isLoadingWebhook = false;
      })
    });



    // Load webhook status data (matching original loadWebhookStatus method)
    const webhookStatusModel = {
      "model": "order_model",
      "filters": { trans_id: transId },
      "sortby": "createdAt",
      "page": 0,
      "pagesize": 100,
      "sortdirection": 1,
      "fields": ["status", "message", "createdAt"]
    };

    this.apiService.post(`${this.API_URL}/base/filter`, webhookStatusModel).subscribe({
      next: (result: ApiResponse<unknown>) => {
        const data = result.data as Record<string, unknown>;
        this.webhook_statusdata = (data["items"] as Record<string, unknown>[]) || []; // NOSONAR
        if (this.webhook_statusdata.length > 0) {
          this.webhook_statusdata[0]['prev_status'] = this.selectedRuleData?.['status'];
        }

        this.auditTableData = this.webhook_statusdata.map((data1: Record<string, unknown>, idx) => ({
          id: (data1['_id'] || data1['id'] || data1['createdAt'] || `audit_${idx}`) as string | number,
          ...data1,
          prev_status: statusText(data1['prev_status']),
          createdAt: this.orderTime(data1['createdAt']),
          executed_by: data1['executed_by'] || data1['user'] || data1['email'] || this.userEmail,
          action: 'update'
        }));
        this.cdr.detectChanges();
      },
      error: (error) => this.handleError('Error loading audit data', error, () => {
        this.webhook_statusdata = [];
        this.auditTableData = [];
      })
    });
    // Load refund data (matching original loadRefundData method)
    this.loadRefundData(String(transId));
  }

  private loadRefundData(transId: string): void {

    this.apiService.get(`${this.API_URL}/merchant/merchant/refund/byid/${transId}`).subscribe({
      next: (result: ApiResponse<unknown>) => {

        // Check if result is directly an array or nested under data
        let refundArray: Record<string, unknown>[] = [];

        if (Array.isArray(result)) {
          // Direct array response
          refundArray = result as Record<string, unknown>[];
        } else if (result.data) {
          // Check if data is an array or has items property
          const data = result.data as Record<string, unknown>;
          if (Array.isArray(data)) {
            refundArray = data as Record<string, unknown>[]; // NOSONAR
          } else if (data["items"] && Array.isArray(data["items"])) {
            refundArray = data["items"] as Record<string, unknown>[];
          }
        }

        // Transform refund data with common method
        const transformedRefundData = this.transformRefundData(refundArray);
        this.refund_details = transformedRefundData;
        this.refundTableData = transformedRefundData.map(row => ({
          ...row,
          amount: this.toMajor(row['amount']),
          total_amount: this.toMajor(row['total_amount']),
          remaining_amnt: this.toMajor(row['remaining_amnt']),
        }));

        this.cdr.detectChanges();
      },
      error: (error) => this.handleError('Error loading refund data', error, () => {
        this.refund_details = [];
        this.refundTableData = [];
      })
    });
  }

  private loadChargebackData(): void {
    // Only reset if we're starting fresh (no saved state)
    if (!this.chargebackSaved) {
      this.chargebackNote = '';
      this.isSavingChargeback = false;
    }
    this.cdr.detectChanges();
  }

  // Save chargeback note
  onSaveChargeback(): void {
    if (!this.chargebackNote || this.chargebackNote.trim() === '') {
      this.showErrorToast('Please enter a note');
      return;
    }

    if (!this.selectedRuleData) {
      this.showErrorToast('No transaction selected');
      return;
    }

    this.isSavingChargeback = true;
    this.chargebackSaved = false;

    const transactionId = this.selectedRuleData['_id'] ||
      this.selectedRuleData['id'] ||
      this.selectedRuleData['trans_id'] ||
      this.selectedRuleData['transaction_id'];

    const chargebackData = {
      transaction_id: transactionId,
      order_id: this.selectedRuleData['order_id'] || this.selectedRuleData['merchant_order_token'],
      note: this.chargebackNote.trim(),
      status: 'PENDING',
      created_by: this.userEmail,
      created_at: new Date().toISOString()
    };

    // API call to save chargeback
    this.apiService.post(`${this.API_URL}/base/create`, chargebackData).subscribe({
      next: () => {
        this.isSavingChargeback = false;
        this.chargebackSaved = true;
        this.showSuccessToast('Chargeback saved successfully');
        this.cdr.detectChanges();
      },
      error: (error) => this.handleError('Error saving chargeback', error, () => {
        this.isSavingChargeback = false;
        this.showErrorToast('Failed to save chargeback. Please try again.');
      })
    });
  }

  handleSave(): void {
    // TODO: The 'emit' function requires a mandatory void argument
    this.save.emit();
  }

  handleCancel(): void {
    // TODO: The 'emit' function requires a mandatory void argument
    this.cancelEvent.emit();
  }

  formatDate(date: string | number | boolean | Date | null | undefined): string {
    if (!date || date === 'N/A') return 'N/A';

    // Handle boolean values - they can't be converted to valid dates
    if (typeof date === 'boolean') {
      return 'N/A';
    }

    const at = moment(new Date(date));
    return at.isValid() ? at.format('DD MMM YYYY, HH:mm:ss') : 'N/A';
  }

  /** Order, refund and timeline createdAt are stored in the merchant's timezone: shown exactly as stored, like in the list. */
  private orderTime(value: unknown): string {
    const at = value ? moment.utc(value as string) : null;
    return at?.isValid() ? at.format('DD MMM YYYY, HH:mm:ss') : 'N/A';
  }

  getStringValue(value: string | number | boolean | Date | null | undefined | unknown): string { // NOSONAR
    if (value === null || value === undefined) return 'N/A';
    return String(value); // NOSONAR
  }

  getMerchantName(data: TransactionData): string {
    if (data['merchant_name']) return String(data['merchant_name']);

    const merchant = data['merchant'];
    if (merchant && typeof merchant === 'object' && !(merchant instanceof Date)) {
      const merchantObj = merchant as Record<string, unknown>;
      if (merchantObj['name']) return String(merchantObj['name']); // NOSONAR
    }
    return 'N/A';
  }

  getMerchantId(data: TransactionData): string {
    const merchant = data['merchant'];
    if (merchant && typeof merchant === 'object' && !(merchant instanceof Date)) {
      const merchantObj = merchant as Record<string, unknown>;
      if (merchantObj['mid']) return String(merchantObj['mid']); // NOSONAR
      if (merchantObj['id']) return String(merchantObj['id']); // NOSONAR
    }
    return 'N/A';
  }

  getPaymentMethod(data: TransactionData): string {
    const paymentDetails = data['payment_method_details'];
    if (paymentDetails && typeof paymentDetails === 'object' && !(paymentDetails instanceof Date)) {
      const detailsObj = paymentDetails as Record<string, unknown>;
      if (detailsObj['type']) return String(detailsObj['type']); // NOSONAR
    }
    return data['payment_method'] ? String(data['payment_method']) : 'N/A';
  }

  /** The value on screen, with a dash where nothing was recorded. */
  show(value: unknown): string {
    const text = String(value ?? '').trim();
    return !text || text === 'N/A' ? '–' : text;
  }

  get customerName(): string {
    const data = this.selectedRuleData;
    return this.show(data?.customer_name || `${data?.customer_first_name || ''} ${data?.customer_last_name || ''}`);
  }

  get paymentMethod(): string {
    if (!this.selectedRuleData) return this.show('');
    return this.show(paymentTypeText(this.selectedRuleData['payment_type'] || this.getPaymentMethod(this.selectedRuleData)));
  }

  // ---- What the panel lists ----

  /** Under the amount. */
  get keyFacts(): { label: string; value: string }[] {
    const data = this.selectedRuleData;
    if (!data) return [];
    return [
      { label: 'Started', value: this.show(this.orderTime(data['createdAt'])) },
      { label: 'Merchant', value: this.show(this.getMerchantName(data)) },
      { label: 'Payment method', value: this.paymentMethod },
      { label: 'Customer', value: this.customerName },
    ];
  }

  get orderFacts(): PfDescriptionItem[] {
    const data = this.selectedRuleData;
    if (!data) return [];
    return [
      { label: 'Order ID', value: this.show(data.order_id || data['merchant_order_token']) },
      ...this.recorded([
        { label: 'MID', value: this.show(this.getMerchantId(data)) },
        { label: 'Terminal', value: this.show(data['terminal_name']) },
      ]),
    ];
  }

  get methodFacts(): PfDescriptionItem[] {
    const data = this.selectedRuleData;
    if (!data) return [];
    const card = data['card_details'] as unknown as { card_type?: string; card_bin?: string } | null | undefined;
    return [
      { label: 'Type', value: this.paymentMethod },
      { label: 'Acquirer', value: this.show(data.acquirer_name) },
      ...this.recorded([
        { label: 'Card brand', value: this.show(card?.card_type) },
        { label: 'Card BIN', value: this.show(card?.card_bin) },
        { label: 'Points', value: this.show(data['numberofpointsredeemed']) },
      ]),
    ];
  }

  get customerFacts(): PfDescriptionItem[] {
    const data = this.selectedRuleData;
    return [
      { label: 'Name', value: this.customerName },
      { label: 'Mobile', value: this.show(data?.customer_mobile) },
      { label: 'Email', value: this.show(data?.customer_email), wide: true },
    ];
  }

  get technicalFacts(): PfDescriptionItem[] {
    const data = this.selectedRuleData;
    return [
      { label: 'Record ID', value: this.show(data?.id || data?.['_id']), wide: true },
      { label: 'URL', value: this.show(this.getUrlFromResponse()), wide: true },
    ];
  }

  get failureReason(): { message?: string; code?: string; source?: string; step?: string; action?: string } | null {
    const reason = this.selectedRuleData?.['failure_reason'] as { message?: string; code?: string } | null | undefined;
    return reason && typeof reason === 'object' && (reason.message || reason.code) ? reason : null;
  }

  /** Leaves out what this payment does not have. */
  private recorded(items: PfDescriptionItem[]): PfDescriptionItem[] {
    return items.filter(item => item.value !== '–');
  }

  getUrlFromResponse(): string {
    if (!this.selectedRuleData) return 'N/A';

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

    return 'N/A';
  }

  // Helper method to format webhook data for display
  formatWebhookData(data: unknown): string {
    if (!data) return 'N/A';
    if (typeof data === 'string') {
      // Truncate long strings for better display
      return data.length > 50 ? data.substring(0, 50) + '...' : data;
    }
    try {
      const jsonString = JSON.stringify(data, null, 2);
      // Truncate long JSON for better display
      return jsonString.length > 50 ? jsonString.substring(0, 50) + '...' : jsonString;
    } catch {
      return String(data); // NOSONAR
    }
  }

  // Common method to check transaction eligibility based on status
  private isTransactionEligible(allowedStatuses: string[]): boolean {
    if (!this.selectedRuleData?.status) {
      return false;
    }
    const status = this.selectedRuleData['status'].toLowerCase();
    return allowedStatuses.some(allowedStatus =>
      allowedStatus.toLowerCase() === status || allowedStatus === status
    );
  }

  // Check if transaction is eligible for refund/webhook details
  isRefundEligible(): boolean {
    const refundableStatuses = [
      'captured', 'CAPTURED', 'success', 'successful',
      'partial_refunded', 'PARTIAL_REFUNDED', 'refund_failed',
      'REFUNDED', 'refunded'
    ];
    return this.isTransactionEligible(refundableStatuses);
  }

  // Check if transaction is eligible for chargeback (only CAPTURED status)
  isChargebackEligible(): boolean {
    return this.isTransactionEligible(['captured']);
  }

  onRefundAmount(): void {

    this.showRefundModal = true;
    this.cdr.detectChanges();
  }

  // Handle resend webhook button click
  onResendWebhook(): void {
    this.resendWebhook();
  }

  private resendWebhook(): void {

    const transactionId = this.selectedRuleData?.['_id'] ||
      this.selectedRuleData?.['id'] ||
      this.selectedRuleData?.['trans_id'] ||
      this.selectedRuleData?.['transaction_id'];

    this.apiService.post(`${this.API_URL}/base/transaction/status/resendWebhook`, {
      id: transactionId
    }).subscribe({
      next: () => this.showSuccessToast('Webhook resend requested'),
      error: (error) => this.handleError('Error resending webhook', error, () => this.showErrorToast('Could not resend the webhook. Please try again.'))
    });
  }

  closeRefundModal(): void {
    this.showRefundModal = false;
    // Reload transaction data after closing refund modal
    this.loadWebhookData();
    this.isRefundEligible();
    this.cdr.detectChanges();
  }

  // Handle refund completion
  onRefundComplete(_result: unknown): void {
    this.closeRefundModal();
  }

  onSaveModal(event: { status: boolean; message: string }): void {
    if (event.status) {
      this.showSuccessToast(event.message);
      // Notify parent component that status has changed
      // TODO: The 'emit' function requires a mandatory void argument
      this.save.emit();
    } else {
      this.showErrorToast(event.message || 'Something went wrong');
    }
  }

  private showSuccessToast(message: string): void {
    this.toastMessage = message;
    this.toastType = 'success';
    this.showToast = true;
    this.cdr.detectChanges();
  }
  onToastClosed(): void {
    this.showToast = false;
    this.cdr.detectChanges();
  }

  private showErrorToast(message: string): void {
    this.toastMessage = message;
    this.toastType = 'error';
    this.showToast = true;
    this.cdr.detectChanges();
  }
}

