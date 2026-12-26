import { ChangeDetectorRef, Component, inject, Input, OnDestroy, OnInit, OnChanges, SimpleChanges } from '@angular/core';
import { Subject, takeUntil } from 'rxjs';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { VmsCardComponent } from '../../../../../shared/components/layout-components/vms-card/vms-card.component';
import { VmsFieldGroupComponent } from '../../../../../shared/components/forms-components/vms-field-group/vms-field-group.component';
import { VmsSelectComponent, VmsSelectOption } from '../../../../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsButtonComponent } from '../../../../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsCheckboxComponent } from '../../../../../shared/components/forms-components/vms-checkbox/vms-checkbox.component';
import { VmsInputComponent } from '../../../../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsTextAreaComponent } from '../../../../../shared/components/forms-components/vms-text-area/vms-text-area.component';
import { VmsModalComponent } from '../../../../../shared/components/layout-components/vms-modal/vms-modal.component';
import { ApiService } from '../../../../../shared/services/api.service';
import { SimpleAccessService } from '../../../../../shared/services/simpleaccess.service';
import { environment } from '../../../../../../environments/environment';
import { AddContactComponent } from './add-contact/add-contact.component';
import { VmsSpinnerComponent } from '../../../../../shared/components/ui-components/vms-spinner/vms-spinner.component';
import { VmsSwitchComponent } from '../../../../../shared/components/forms-components/vms-switch/vms-switch.component';
import { VmsToastComponent } from '../../../../../shared/components/notification-components/vms-toast/vms-toast.component';

interface Contact {
  name: string;
  contact: string;
  emailId: string;
}

type EmailTriggerValue = string | boolean | VmsSelectOption;

interface Customer {
  _id: string;
  setupcost: string;
  maintenance_cost: string;
  rolling_reserve: string;
  rolling_reserve_days: string;
  refund_fees: string;
  chargeback_fees: string;
  min_bank_transfer_amt: string;
  is_surcharge_on: boolean;
  surcharge_percentfees: string;
  surcharge_fixedfees: string;
  settlement_cycle: string | VmsSelectOption;
  payout_settlement_cycle: string | VmsSelectOption;
  transfer_balance: string;
  webhook_header: string;
  webhook: any[];
  send_custom_webhook:boolean,
  prefix: string;
  template: string | VmsSelectOption;
  is_random_customer: boolean;
  email_trigger: EmailTriggerValue;
  allow_acq_mail: string | VmsSelectOption;
  payflow_public_rsa: string;
  payflow_private_rsa: string;
  client_public_rsa: string;
  client_private_rsa: string;
  aes_salt: string;
  save_card_html: string;
  card_token_payment_html: string;
  is_bank_transfer: boolean;
  more_contact?: Contact[]; // Array of contact objects
  request_headers: any;
  response_headers: any;
  showHeaders: boolean;
  oauth2_config: string;
  balance_api: string;
  balance_api_headers: string;
  balance_api_body: string;
  reedem_api: string;
  reedem_api_headers: string;
  reedem_api_body: string;
  cancel_reedem_api: string;
  cancel_reedem_api_headers: string;
  cancel_reedem_api_body: string;
  token_api: string;
  points_multiplier: string;
  dummyCardNo: string;
  session_timeout: number;
  VacUrl: string;
  VacMerchId: string;
  VacKeyId: string;
  VacPrivateKey: string;
  VacPublicKey: string;
  'Save Card Exp'?: number;
  hash_secret?: string;
  hash_payload?: string;
  hash_payload_prefix?: string;
  custom_report_hash_payload?: string;
  custom_report_hash_payload_prefix?: string;
  enable_custom_report_hash?: boolean;
  enable_hash_validation?: boolean;
  hash_tokenization?: boolean;
  hash_passkey?: boolean;
  hash_direct?: boolean;
  hash_card_tokenization_direct?: boolean;
  APPLE_PAY_MERCHANT_ID: string;
  WEBHOOK_DEC_KEY?: string;
  WEBHOOK_SECRET?: string;
  allow_refund: boolean;
  allow_merchant_refund: boolean;
  merchant_hash?: string;
  use_new_bin_config: boolean;
  mask_status_response: boolean;
  enable_seamless: boolean;
  enable_file_encryption: boolean;
  encryption_password: string;

  // Pay-Out specific settings (mirrors the Pay-In fields above)
  payout_prefix?: string;
  payout_template?: string | VmsSelectOption;
  payout_is_random_customer: boolean;
  payout_email_trigger?: EmailTriggerValue;
  payout_allow_acq_mail?: string | VmsSelectOption;
  payout_setupcost?: string;
  payout_maintenance_cost?: string;
  payout_rolling_reserve?: string;
  payout_rolling_reserve_days?: string;
  payout_refund_fees?: string;
  payout_chargeback_fees?: string;
  payout_min_bank_transfer_amt?: string;
  payout_is_surcharge_on: boolean;
  payout_surcharge_percentfees?: string;
  payout_surcharge_fixedfees?: string;
  webhook_payout?: { method?: string; url: string };
  payout_webhook_header?: string;
  payout_client_public_rsa?: string;
  payout_client_private_rsa?: string;
  payout_payflow_public_rsa?: string;
  payout_payflow_private_rsa?: string;
  payout_rsa_public_key?: string;
  payout_rsa_private_key?: string;
  payout_aes_salt?: string;
  payout_hash_secret?: string;
  payout_hash_payload?: string;
  payout_hash_payload_prefix?: string;
  payout_is_hash_enabled?: boolean;
  payout_showHeaders?: boolean;
  payout_request_headers?: any;
  payout_response_headers?: any;
  payout_save_card_html?: string;
  payout_card_token_payment_html?: string;
  payout_oauth2_config?: string;
  payout_balance_api?: string;
  payout_balance_api_headers?: string;
  payout_balance_api_body?: string;
  payout_reedem_api?: string;
  payout_reedem_api_headers?: string;
  payout_reedem_api_body?: string;
  payout_cancel_reedem_api?: string;
  payout_cancel_reedem_api_headers?: string;
  payout_cancel_reedem_api_body?: string;
  payout_token_api?: string;
  payout_points_multiplier?: string;
  payout_dummyCardNo?: string;
}

interface FieldErrors {
  setupcost: string | null;
  maintenance_cost: string | null;
  rolling_reserve: string | null;
  rolling_reserve_days: string | null;
  refund_fees: string | null;
  chargeback_fees: string | null;
  points_multiplier: string | null;
  session_timeout: string | null;
}

// Keys allowed in Pay-In "Payload Keys": request body keys + request header keys
const HASH_REQUEST_BODY_KEYS = [
  'desc', 'curr_code', 'amount', 'merchant_order_token', 'customer_email', 'customer_mobile',
  'customer_first_name', 'customer_last_name', 'ord_title', 'success_url', 'fail_url',
  'pg_cancel_url', 'api_key', 'recurring', 'recurring_date', 'additional_info'
];
// Sub-keys of request body objects (usable as `parent.child` or just `child`)
const HASH_REQUEST_SUB_KEYS: Record<string, any> = {
  additional_info: {
    cust_id: null,
    card_token_details: { option: null, enc_card_token_details: null },
    module: { id: null, name: null, logo: null, currency: null, title: null, minimum_amount_eligible: null },
    is_point_conversion: null,
    point_conversion_details: {
      source: {
        type: null, id: null, name: null, logo: null, currency: null,
        minimum_points_required: null, maximum_points_allowed: null, incrementStep: null
      },
      destination: { type: null, id: null, name: null, logo: null, currency: null, conversion_ratio: null }
    }
  }
};
const flattenKeys = (obj: Record<string, any>, prefix = ''): string[] =>
  Object.entries(obj).flatMap(([k, v]) => {
    const path = prefix ? `${prefix}.${k}` : k;
    return v ? [path, k, ...flattenKeys(v, path)] : [path, k];
  });

const HASH_REQUEST_HEADER_KEYS = ['mid', 'password'];
// Keys allowed in Custom Report "Payload Keys": request body keys + request header keys
const CUSTOM_REPORT_ALLOWED_PAYLOAD_KEYS = new Set(['mid', 'password', 'fromdate', 'todate']);
const HASH_ALLOWED_PAYLOAD_KEYS = new Set([
  ...HASH_REQUEST_BODY_KEYS, ...HASH_REQUEST_HEADER_KEYS, ...flattenKeys(HASH_REQUEST_SUB_KEYS)
]);

interface HashFieldErrors {
  payload: string | null;
  secret: string | null;
  payout_payload: string | null;
  payout_secret: string | null;
  custom_report_payload: string | null;
}
@Component({
  selector: 'app-other-settings',
  imports: [
    CommonModule,
    FormsModule,
    VmsCardComponent,
    VmsFieldGroupComponent,
    VmsSelectComponent,
    VmsButtonComponent,
    VmsCheckboxComponent,
    VmsInputComponent,
    VmsTextAreaComponent,
    VmsModalComponent,
    VmsSwitchComponent,
    AddContactComponent,
    VmsSpinnerComponent,
    VmsToastComponent
  ],
  templateUrl: './other-settings.component.html',
  styleUrl: './other-settings.component.scss'
})
export class OtherSettingsComponent implements OnInit, OnChanges, OnDestroy {

  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  @Input() merchantId = '';
  id: string | null = null;

  ngOnInit(): void {
    this.loadTemplates();
    if (this.merchantId) {
      this.id = this.merchantId;
      // Same gate as the server route for the status check switch: Edit on Merchant List.
      this.simpleAccessService.getData('Merchant Management', 'Merchant List').pipe(takeUntil(this.destroy$)).subscribe(data => {
        this.canEditStatusCheckFlag = data?.access?.includes('Edit') === true;
        this.cdr.markForCheck();
      });
      this.loadMerchantOtherDetails();
    }
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  // Component state
  isLoading = false;
  isSurchargeEnabled = false;
  isBankTransferEnabled = false;
  countCont = 0;
  isAddContactModal = false;

  // Toast properties
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';

  // OAuth validation
  oauthCredentialsError = '';

  // Minimum allowed card token expiry (in minutes)
  readonly minSaveCardDetailsMinutes = 10;
  // Default card token expiry (in minutes) used when the merchant has no value configured
  readonly defaultSaveCardDetailsMinutes = 30;
  // UI-only value: minutes shown in form, persisted as seconds in merchant DB
  saveCardDetailsMinutes: number | null = this.defaultSaveCardDetailsMinutes;
  saveCardDetailsValidationError = '';
  private lastValidSaveCardDetailsMinutes: number | null = this.defaultSaveCardDetailsMinutes;

  // Customer data object matching the old component structure
  customer: Customer = {
    _id: '',
    setupcost: '',
    maintenance_cost: '',
    rolling_reserve: '',
    rolling_reserve_days: '',
    refund_fees: '',
    chargeback_fees: '',
    min_bank_transfer_amt: '',
    is_surcharge_on: false,
    surcharge_percentfees: '',
    surcharge_fixedfees: '',
    settlement_cycle: '',
    payout_settlement_cycle: '',
    transfer_balance: '',
    webhook_header: '',
    send_custom_webhook:false,
    webhook: [],
    prefix: '',
    template: '',
    is_random_customer: false,
    email_trigger: '',
    allow_acq_mail: '',
    payflow_public_rsa: '',
    payflow_private_rsa: '',
    client_public_rsa: '',
    client_private_rsa: '',
    aes_salt: '',
    save_card_html: '',
    card_token_payment_html: '',
    is_bank_transfer: false,
    more_contact: [],
    showHeaders: false,
    request_headers: '',
    response_headers: '',
    oauth2_config: '',
    balance_api: '',
    balance_api_headers: '',
    balance_api_body: '',
    reedem_api: '',
    reedem_api_headers: '',
    reedem_api_body: '',
    cancel_reedem_api: '',
    cancel_reedem_api_headers: '',
    cancel_reedem_api_body: '',
    token_api: '',
    points_multiplier: '',
    dummyCardNo: '',
    session_timeout: 0,
    VacUrl: '',
    VacMerchId: '',
    VacKeyId: '',
    VacPrivateKey: '',
    VacPublicKey: '',
    hash_secret: '',
    hash_payload: '',
    hash_payload_prefix: '',
    custom_report_hash_payload: '',
    custom_report_hash_payload_prefix: '',
    enable_custom_report_hash: false,
    enable_hash_validation: false,
    hash_tokenization: false,
    hash_passkey: false,
    hash_direct: false,
    hash_card_tokenization_direct: false,
    APPLE_PAY_MERCHANT_ID: '',
    WEBHOOK_DEC_KEY: '',
    WEBHOOK_SECRET: '',
    allow_refund: true,
    allow_merchant_refund: false,
    merchant_hash: '',
    use_new_bin_config: false,
    mask_status_response: false,
    enable_seamless: false,
    enable_file_encryption: false, 
    encryption_password: '',

    // Pay-Out defaults
    payout_prefix: '',
    payout_template: '',
    payout_is_random_customer: false,
    payout_email_trigger: '',
    payout_allow_acq_mail: '',
    payout_setupcost: '',
    payout_maintenance_cost: '',
    payout_rolling_reserve: '',
    payout_rolling_reserve_days: '',
    payout_refund_fees: '',
    payout_chargeback_fees: '',
    payout_min_bank_transfer_amt: '',
    payout_is_surcharge_on: false,
    payout_surcharge_percentfees: '',
    payout_surcharge_fixedfees: '',
    webhook_payout: { method: 'post', url: '' },
    payout_webhook_header: '',
    payout_client_public_rsa: '',
    payout_client_private_rsa: '',
    payout_payflow_public_rsa: '',
    payout_payflow_private_rsa: '',
    payout_rsa_public_key: '',
    payout_rsa_private_key: '',
    payout_aes_salt: '',
    payout_hash_secret: '',
    payout_hash_payload: '',
    payout_hash_payload_prefix: '',
    payout_is_hash_enabled: false,
    payout_showHeaders: false,
    payout_request_headers: '',
    payout_response_headers: '',
    payout_save_card_html: '',
    payout_card_token_payment_html: '',
    payout_oauth2_config: '',
    payout_balance_api: '',
    payout_balance_api_headers: '',
    payout_balance_api_body: '',
    payout_reedem_api: '',
    payout_reedem_api_headers: '',
    payout_reedem_api_body: '',
    payout_cancel_reedem_api: '',
    payout_cancel_reedem_api_headers: '',
    payout_cancel_reedem_api_body: '',
    payout_token_api: '',
    payout_points_multiplier: '',
    payout_dummyCardNo: ''
  };

  private readonly destroy$ = new Subject<void>();

  private readonly apiService = inject(ApiService);
  private readonly simpleAccessService = inject(SimpleAccessService);
  private readonly cdr = inject(ChangeDetectorRef);

  // Internal, temporary switch: skip the status API's STATUS_CHECK_LIMIT for this merchant.
  // Kept out of `customer` on purpose: Save sends `customer` back whole, and this switch is saved on
  // its own (PUT /merchant/skip-status-check-rate-limit/byid/:id) the moment it is flipped.
  skipStatusCheckRateLimit = false;
  canEditStatusCheckFlag = false;
  statusCheckFlagSaving = false;
  // vms-switch flips itself when clicked; after a failed save it is re-created so it shows the stored value.
  statusCheckSwitchVisible = true;

  // Field errors object for validation
  fieldErrors: FieldErrors = {
    setupcost: null,
    maintenance_cost: null,
    rolling_reserve: null,
    rolling_reserve_days: null,
    refund_fees: null,
    chargeback_fees: null,
    points_multiplier: null,
    session_timeout: null
  };

  // Hash field validation errors
  hashFieldErrors: HashFieldErrors = {
    payload: null,
    secret: null,
    payout_payload: null,
    payout_secret: null,
    custom_report_payload: null
  };
  // Select options
  settlementCycles: VmsSelectOption[] = Array.from({ length: 30 }, (_, i) => ({
    id: (i + 1).toString(),
    itemName: `T ${i + 1}`
  }));

  // Pay-In / Pay-Out tab state
  activeTab: 'payin' | 'payout' = 'payin';

  setActiveTab(tab: 'payin' | 'payout'): void {
    this.activeTab = tab;
  }

  get currentSectionOrder(): string[] {
    return this.activeTab === 'payout' ? this.payoutSectionOrder : this.payinSectionOrder;
  }

  // Card section display order — reorder these arrays to change UI order
  payinSectionOrder = [
    'template_setting',
    'email_settings',
    'refund_settings',
    'status_check_rate_limit',
    'encryption_keys',
    'hash_configuration',
    'oauth_settings',
    'session_timeout',
    'headers',
    'card_token_html',
    'vac_settings',
    'settlement',
    'other_fees',
    'cost_setting',
    'file_encryption'
  ];

  payoutSectionOrder = [
    'payout_template_setting',
    'payout_encryption_keys',
    'payout_hash_configuration',
    'payout_webhook',
    'payout_oauth_settings',
    'payout_headers',
    'payout_card_token_html',
    'payout_other_fees',
    'payout_cost_setting'
  ];

  templateOptions: VmsSelectOption[] = [];

  emailTriggerOptions: VmsSelectOption[] = [
    { id: 'true', itemName: 'On' },
    { id: 'false', itemName: 'Off' }
  ];

  acquirerSwitchEmailOptions: VmsSelectOption[] = [
    { id: 'none', itemName: 'None' },
    { id: 'manual', itemName: 'Manual' },
    { id: 'auto', itemName: 'Auto' },
    { id: 'both', itemName: 'Both' }
  ];

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['merchantId']?.currentValue) {
      this.merchantId = changes['merchantId'].currentValue;
      this.id = this.merchantId;
      this.loadMerchantOtherDetails();
      this.loadTemplates();
      this.cdr.detectChanges();
    }
  }

  // Validation method for numeric inputs
  validateNumericInput(event: KeyboardEvent, fieldName: keyof FieldErrors): void {
    const target = event.target as HTMLInputElement;
    const input = target.value + event.key;
    const isValid = /^\d*\.?\d*$/.test(input); // NOSONAR

    if (!isValid) {
      event.preventDefault();
      this.fieldErrors[fieldName] = 'Please enter a valid number';
    } else {
      this.fieldErrors[fieldName] = null;
    }
  }

  onSaveCardDetailsKeydown(event: KeyboardEvent): void {
    const allowedControlKeys = [
      'Backspace',
      'Delete',
      'Tab',
      'Enter',
      'ArrowLeft',
      'ArrowRight',
      'Home',
      'End'
    ];

    if (event.ctrlKey || event.metaKey || allowedControlKeys.includes(event.key)) {
      return;
    }

    if (!/^\d$/.test(event.key)) {
      this.saveCardDetailsValidationError = 'Only non-negative whole minutes are allowed.';
      event.preventDefault();
      return;
    }

    this.saveCardDetailsValidationError = '';
  }

  preventNumberScrollChange(event: WheelEvent): void {
    event.preventDefault();
    const target = event.target as HTMLInputElement | null;
    target?.blur();
  }

  onSaveCardDetailsPaste(event: ClipboardEvent): void {
    const pastedText = event.clipboardData?.getData('text')?.trim() || '';
    if (!/^\d+$/.test(pastedText)) {
      this.saveCardDetailsValidationError = 'Only non-negative whole minutes are allowed.';
      event.preventDefault();
      return;
    }

    this.saveCardDetailsValidationError = '';
  }

  onSaveCardDetailsMinutesChange(value: number | string | null): void {
    if (value === null || value === undefined || value === '') {
      this.saveCardDetailsMinutes = null;
      this.lastValidSaveCardDetailsMinutes = null;
      this.saveCardDetailsValidationError = this.getSaveCardDetailsMinutesError(null);
      return;
    }

    const rawValue = String(value).trim();
    if (!/^\d+$/.test(rawValue)) {
      this.saveCardDetailsValidationError = 'Only non-negative whole minutes are allowed.';
      this.saveCardDetailsMinutes = this.lastValidSaveCardDetailsMinutes;
      return;
    }

    const numericValue = Number(rawValue);
    if (!Number.isFinite(numericValue)) {
      this.saveCardDetailsValidationError = 'Only non-negative whole minutes are allowed.';
      this.saveCardDetailsMinutes = this.lastValidSaveCardDetailsMinutes;
      return;
    }

    this.saveCardDetailsMinutes = Math.max(0, Math.trunc(numericValue));
    this.lastValidSaveCardDetailsMinutes = this.saveCardDetailsMinutes;
    // Keep the typed value so the user can finish typing (e.g. "1" -> "15"),
    // but flag anything below the allowed minimum.
    this.saveCardDetailsValidationError = this.getSaveCardDetailsMinutesError(this.saveCardDetailsMinutes);
  }

  /**
   * Converts the stored expiry (seconds) into the minutes shown in the form.
   *
   * The merchant schema declares `'Save Card Exp': { type: Number, default: 0 }`, so merchants
   * that never configured an expiry come back as 0 (and older records omit the key entirely).
   * Neither is a usable expiry — it is below the allowed minimum — so both are treated as
   * "not configured" and fall back to the default.
   */
  private resolveSaveCardDetailsMinutes(rawSeconds: unknown): number {
    if (rawSeconds === null || rawSeconds === undefined || rawSeconds === '') {
      return this.defaultSaveCardDetailsMinutes;
    }

    const seconds = Number(rawSeconds);
    if (!Number.isFinite(seconds) || seconds <= 0) {
      return this.defaultSaveCardDetailsMinutes;
    }

    const minutes = Math.floor(seconds / 60);
    return minutes > 0 ? minutes : this.defaultSaveCardDetailsMinutes;
  }

  /** Returns the min-expiry error for a minutes value, or '' when acceptable. An empty/missing value is not acceptable — it is not a configured expiry. */
  private getSaveCardDetailsMinutesError(minutes: number | null): string {
    if (minutes === null || !Number.isFinite(minutes)) {
      return `Expiry is required and cannot be less than ${this.minSaveCardDetailsMinutes} minutes.`;
    }

    return minutes < this.minSaveCardDetailsMinutes
      ? `Expiry cannot be less than ${this.minSaveCardDetailsMinutes} minutes.`
      : '';
  }

  // Method for surcharge toggle
  onSurchargeChange(enabled: boolean): void {
    this.customer.is_surcharge_on = this.convertToBoolean(enabled);
    this.isSurchargeEnabled = this.customer.is_surcharge_on;
  }

  // Method for random customer toggle
  onCheckChange(enabled: boolean, propertyName: string): void {
    if (propertyName) {
      (this.customer as any)[propertyName] = this.convertToBoolean(enabled);
    } 
  }

  /** Load template options from merchant_templates collection */
  private loadTemplates(): void {
    this.apiService.post('/base/filter', {
      model: 'merchant_templates',
      filters: {},
      sortby: 'id',
      page: 1,
      pagesize: 500,
      sortdirection: 1,
      fields: ['_id', 'id', 'itemName']
    }).pipe(takeUntil(this.destroy$)).subscribe({
      next: (res: any) => {
        const items = res.data?.items || res.items || [];
        this.templateOptions = [
          { id: '', itemName: 'None' },
          ...items.map((t: any) => ({
            id: t.id || '',
            itemName: t.itemName || t.id || ''
          }))
        ];
        this.cdr.detectChanges();
      },
      error: () => {
        console.error('Failed to load merchant templates');
        this.templateOptions = [];
      }
    });
  }

  // Load merchant other details
  loadMerchantOtherDetails(): void {
    this.isLoading = true;

    this.apiService.get(`${environment.apiUrl}/merchant/others/byid/${this.merchantId}`).subscribe({
      next: (response: any) => {
        if (response?.data) {
          const { skip_status_check_rate_limit, ...otherData } = response.data;
          // Only a stored boolean true means on; anything else (missing, "true", 1, null) is off.
          this.skipStatusCheckRateLimit = skip_status_check_rate_limit === true;
          this.customer = { ...this.customer, ...otherData };

          this.saveCardDetailsMinutes = this.resolveSaveCardDetailsMinutes(
            response.data?.['Save Card Exp'] ?? response.data?.EXPIRES_IN
          );
          this.lastValidSaveCardDetailsMinutes = this.saveCardDetailsMinutes;
          this.saveCardDetailsValidationError = this.getSaveCardDetailsMinutesError(this.saveCardDetailsMinutes);

          // Convert string boolean values to actual booleans
          this.customer.is_surcharge_on = this.convertToBoolean(this.customer.is_surcharge_on);
          this.customer.is_random_customer = this.convertToBoolean(this.customer.is_random_customer);
          this.customer.is_bank_transfer = this.convertToBoolean(this.customer.is_bank_transfer);
          this.customer.send_custom_webhook = this.convertToBoolean(this.customer.send_custom_webhook);
          this.customer.payout_is_random_customer = this.convertToBoolean(this.customer.payout_is_random_customer);
          this.customer.payout_is_surcharge_on = this.convertToBoolean(this.customer.payout_is_surcharge_on);

          // Enable HASH validation flag
          if (response.data.enable_hash_validation === undefined || response.data.enable_hash_validation === null) {
            this.customer.enable_hash_validation = false;
          } else {
            this.customer.enable_hash_validation = this.convertToBoolean(response.data.enable_hash_validation);
          }

          // Enable Custom Report HASH validation flag
          this.customer.enable_custom_report_hash = this.convertToBoolean(response.data.enable_custom_report_hash);

          // Per-flow hash validation flags (Tokenization / Passkey / Direct / Card Tokenization)
          this.customer.hash_tokenization = this.convertToBoolean(response.data.hash_tokenization ?? false);
          this.customer.hash_passkey = this.convertToBoolean(response.data.hash_passkey ?? false);
          this.customer.hash_direct = this.convertToBoolean(response.data.hash_direct ?? false);
          this.customer.hash_card_tokenization_direct = this.convertToBoolean(response.data.hash_card_tokenization_direct ?? false);

          // Enable Payout HASH validation flag
          if (response.data.payout_is_hash_enabled === undefined || response.data.payout_is_hash_enabled === null) {
            this.customer.payout_is_hash_enabled = false;
          } else {
            this.customer.payout_is_hash_enabled = this.convertToBoolean(response.data.payout_is_hash_enabled);
          }

          // Payout show headers flag
          if (response.data.payout_showHeaders === undefined || response.data.payout_showHeaders === null) {
            this.customer.payout_showHeaders = false;
          } else {
            this.customer.payout_showHeaders = this.convertToBoolean(response.data.payout_showHeaders);
          }

          // Allow refund flag (default true if not set)
          if (response.data.allow_refund === undefined || response.data.allow_refund === null) {
            this.customer.allow_refund = true;
          } else {
            this.customer.allow_refund = this.convertToBoolean(response.data.allow_refund);
          }

          // Allow manual refund flag (default false if not set)
          if (response.data.allow_merchant_refund === undefined || response.data.allow_merchant_refund === null) {
            this.customer.allow_merchant_refund = false;
          } else {
            this.customer.allow_merchant_refund = this.convertToBoolean(response.data.allow_merchant_refund);
          }
          this.customer.merchant_hash = response.data.merchant_hash || '';

          // Use new BIN config flag (default false if not set)
          if (response.data.use_new_bin_config === undefined || response.data.use_new_bin_config === null) {
            this.customer.use_new_bin_config = false;
          } else {
            this.customer.use_new_bin_config = this.convertToBoolean(response.data.use_new_bin_config);
          }

          // Mask status check response flag (default false if not set)
          if (response.data.mask_status_response === undefined || response.data.mask_status_response === null) {
            this.customer.mask_status_response = false;
          } else {
            this.customer.mask_status_response = this.convertToBoolean(response.data.mask_status_response);
          }

          // Enable seamless flag (default false if not set)
          if (response.data.enable_seamless === undefined || response.data.enable_seamless === null) {
            this.customer.enable_seamless = false;
          } else {
            this.customer.enable_seamless = this.convertToBoolean(response.data.enable_seamless);
          }

          // Initialize hash payload prefix from stored hash_payload if present
          if (this.customer.hash_payload && typeof this.customer.hash_payload === 'string') {
            const parts = this.customer.hash_payload.split('|');
            if (parts.length > 1) {
              this.customer.hash_payload_prefix = parts.slice(0, -1).join('|');
            } else {
              this.customer.hash_payload_prefix = this.customer.hash_payload;
            }
          } else {
            this.customer.hash_payload_prefix = '';
          }

          // Initialize custom report hash payload prefix from stored custom_report_hash_payload if present
          if (this.customer.custom_report_hash_payload && typeof this.customer.custom_report_hash_payload === 'string') {
            const customReportParts = this.customer.custom_report_hash_payload.split('|');
            if (customReportParts.length > 1) {
              this.customer.custom_report_hash_payload_prefix = customReportParts.slice(0, -1).join('|');
            } else {
              this.customer.custom_report_hash_payload_prefix = this.customer.custom_report_hash_payload;
            }
          } else {
            this.customer.custom_report_hash_payload_prefix = '';
          }

          // Initialize payout hash payload prefix from stored payout_hash_payload if present
          if (this.customer.payout_hash_payload && typeof this.customer.payout_hash_payload === 'string') {
            const payoutParts = this.customer.payout_hash_payload.split('|');
            if (payoutParts.length > 1) {
              this.customer.payout_hash_payload_prefix = payoutParts.slice(0, -1).join('|');
            } else {
              this.customer.payout_hash_payload_prefix = this.customer.payout_hash_payload;
            }
          } else {
            this.customer.payout_hash_payload_prefix = '';
          }

          // Ensure payout webhook is a well-formed object
          if (!this.customer.webhook_payout || typeof this.customer.webhook_payout !== 'object') {
            this.customer.webhook_payout = { method: 'post', url: '' };
          }

          // Convert payout_oauth2_config object to JSON string for display
          if (this.customer.payout_oauth2_config && typeof this.customer.payout_oauth2_config === 'object') {
            this.customer.payout_oauth2_config = JSON.stringify(this.customer.payout_oauth2_config, null, 2);
          }

          // Convert payout body objects to JSON strings for display
          if (this.customer.payout_balance_api_body && typeof this.customer.payout_balance_api_body === 'object') {
            this.customer.payout_balance_api_body = JSON.stringify(this.customer.payout_balance_api_body, null, 2);
          }
          if (this.customer.payout_reedem_api_body && typeof this.customer.payout_reedem_api_body === 'object') {
            this.customer.payout_reedem_api_body = JSON.stringify(this.customer.payout_reedem_api_body, null, 2);
          }
          if (this.customer.payout_cancel_reedem_api_body && typeof this.customer.payout_cancel_reedem_api_body === 'object') {
            this.customer.payout_cancel_reedem_api_body = JSON.stringify(this.customer.payout_cancel_reedem_api_body, null, 2);
          }
          if (response.data.enable_file_encryption === undefined || response.data.enable_file_encryption === null) {
            this.customer.enable_file_encryption = false;
          } else {
            this.customer.enable_file_encryption = this.convertToBoolean(response.data.enable_file_encryption);
          }
          if (!this.customer.encryption_password) {
            this.customer.encryption_password = '';
          }
          // Ensure payout header and body strings are initialized
          if (!this.customer.payout_balance_api_headers) this.customer.payout_balance_api_headers = '';
          if (!this.customer.payout_balance_api_body) this.customer.payout_balance_api_body = '';
          if (!this.customer.payout_reedem_api_headers) this.customer.payout_reedem_api_headers = '';
          if (!this.customer.payout_reedem_api_body) this.customer.payout_reedem_api_body = '';
          if (!this.customer.payout_cancel_reedem_api_headers) this.customer.payout_cancel_reedem_api_headers = '';
          if (!this.customer.payout_cancel_reedem_api_body) this.customer.payout_cancel_reedem_api_body = '';

          // Keep email_trigger as original type for dropdown selection (will be converted in setDropdownSelections)

          if (response.data.showHeaders === undefined || response.data.showHeaders === null) {
            this.customer.showHeaders = false;
          } else {
            this.customer.showHeaders = this.convertToBoolean(response.data.showHeaders);
          }

          this.isSurchargeEnabled = this.customer.is_surcharge_on;
          this.isBankTransferEnabled = this.customer.is_bank_transfer;

          // Initialize contacts count
          this.countCont = this.customer.more_contact ? this.customer.more_contact.length : 0;

          // Ensure webhook is an array
          if (!Array.isArray(this.customer.webhook)) {
            this.customer.webhook = [];
          }

          // Convert oauth2_config object to JSON string for display
          if (this.customer.oauth2_config && typeof this.customer.oauth2_config === 'object') {
            this.customer.oauth2_config = JSON.stringify(this.customer.oauth2_config, null, 2);
          }

          // Convert body objects to JSON strings for display (headers are already strings)
          if (this.customer.balance_api_body && typeof this.customer.balance_api_body === 'object') {
            this.customer.balance_api_body = JSON.stringify(this.customer.balance_api_body, null, 2);
          }
          if (this.customer.reedem_api_body && typeof this.customer.reedem_api_body === 'object') {
            this.customer.reedem_api_body = JSON.stringify(this.customer.reedem_api_body, null, 2);
          }
          if (this.customer.cancel_reedem_api_body && typeof this.customer.cancel_reedem_api_body === 'object') {
            this.customer.cancel_reedem_api_body = JSON.stringify(this.customer.cancel_reedem_api_body, null, 2);
          }

          // Ensure header and body strings are initialized
          if (!this.customer.balance_api_headers) this.customer.balance_api_headers = '';
          if (!this.customer.balance_api_body) this.customer.balance_api_body = '';
          if (!this.customer.reedem_api_headers) this.customer.reedem_api_headers = '';
          if (!this.customer.reedem_api_body) this.customer.reedem_api_body = '';
          if (!this.customer.cancel_reedem_api_headers) this.customer.cancel_reedem_api_headers = '';
          if (!this.customer.cancel_reedem_api_body) this.customer.cancel_reedem_api_body = '';

          // Set dropdown selections based on loaded data
          this.setDropdownSelections();

          this.cdr.markForCheck();
          this.cdr.detectChanges();
        }
        this.isLoading = false;
      },
      error: (error: Error) => {
        console.error('Error loading merchant other details:', error);
        this.isLoading = false;
      }
    });
  }

  // Edit method for opening contact modal
  edit(id: string): void {
    this.isAddContactModal = true;
  }

  closeModal(): void {
    this.isAddContactModal = false;
    // Reload contacts to reflect any changes
    this.loadMerchantOtherDetails();
  }

  // Handle keyboard events for buttons
  handleKeyEvent(): void {
    // Empty handler for accessibility
  }

  // Helper method to convert various boolean representations to actual boolean
  private convertToBoolean(value: any): boolean {
    if (typeof value === 'boolean') {
      return value;
    }
    if (typeof value === 'string') {
      return value.toLowerCase() === 'true';
    }
    if (typeof value === 'number') {
      return value === 1;
    }
    return false; // Default to false for null, undefined, or other types
  }

  // Helper method to check if a string is valid JSON
  private isValidJSON(str: string): boolean {
    if (!str || typeof str !== 'string') {
      return false;
    }

    const trimmed = str.trim();

    // Must start with { or [ to be considered JSON
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
      return false;
    }

    try {
      JSON.parse(trimmed);
      return true;
    } catch {
      return false;
    }
  }

  // Helper method to safely parse JSON or return original string
  private safeJSONParse(value: any): any {
    if (typeof value === 'string' && this.isValidJSON(value)) {
      try {
        return JSON.parse(value);
      } catch {
        return value; // Return original string if parsing fails
      }
    }
    return value; // Return as-is if not a string or not valid JSON
  }

  // Find by itemName (T 1, T 2, etc.), falling back to a synthesized option
  private resolveSettlementCycleOption(value: string): VmsSelectOption {
    const found = this.settlementCycles.find(option => option.id === value || option.itemName === `T ${value}`);
    return found || { id: value, itemName: `T ${value}` };
  }

  // Find by exact id, falling back to a synthesized option using the raw value as both id and label
  private resolveOptionByExactId(options: VmsSelectOption[], value: string): VmsSelectOption {
    const found = options.find(option => option.id === value);
    return found || { id: value, itemName: value };
  }

  // Handles both boolean/string and already-resolved option values
  private resolveEmailTriggerOption(rawValue: EmailTriggerValue): VmsSelectOption {
    const value = typeof rawValue === 'object'
      ? (rawValue as VmsSelectOption).id // NOSONAR - Type assertion needed for union type
      : rawValue.toString();
    const found = this.emailTriggerOptions.find(option => option.id === value);
    return found || { id: value, itemName: value === 'true' ? 'On' : 'Off' };
  }

  // Set initial dropdown selections when loading data
  private setDropdownSelections(): void {
    // Set settlement cycle dropdown selection
    if (typeof this.customer.settlement_cycle === 'string' || typeof this.customer.settlement_cycle === 'number') {
      this.customer.settlement_cycle = this.resolveSettlementCycleOption(this.customer.settlement_cycle.toString());
    }

    // Set payout settlement cycle dropdown selection
    if (typeof this.customer.payout_settlement_cycle === 'string' || typeof this.customer.payout_settlement_cycle === 'number') {
      this.customer.payout_settlement_cycle = this.resolveSettlementCycleOption(this.customer.payout_settlement_cycle.toString());
    }

    // Set template dropdown selection - find by id (Temp1, Temp2, etc.)
    if (typeof this.customer.template === 'string') {
      this.customer.template = this.resolveOptionByExactId(this.templateOptions, this.customer.template);
    }

    // Set email trigger dropdown selection - handle both boolean and string values
    if (this.customer.email_trigger !== undefined && this.customer.email_trigger !== null) {
      this.customer.email_trigger = this.resolveEmailTriggerOption(this.customer.email_trigger);
    }

    // Set acquirer switch email dropdown selection - find by id (none, manual, auto, both)
    if (typeof this.customer.allow_acq_mail === 'string') {
      this.customer.allow_acq_mail = this.resolveOptionByExactId(this.acquirerSwitchEmailOptions, this.customer.allow_acq_mail);
    }

    // Set payout template dropdown selection
    if (typeof this.customer.payout_template === 'string') {
      this.customer.payout_template = this.resolveOptionByExactId(this.templateOptions, this.customer.payout_template);
    }

    // Set payout email trigger dropdown selection
    if (this.customer.payout_email_trigger !== undefined && this.customer.payout_email_trigger !== null) {
      this.customer.payout_email_trigger = this.resolveEmailTriggerOption(this.customer.payout_email_trigger);
    }

    // Set payout acquirer switch email dropdown selection
    if (typeof this.customer.payout_allow_acq_mail === 'string') {
      this.customer.payout_allow_acq_mail = this.resolveOptionByExactId(this.acquirerSwitchEmailOptions, this.customer.payout_allow_acq_mail);
    }
  }

  // Dropdown change handlers
  onSettlementCycleChange(selectedOption: VmsSelectOption): void {
    this.customer.settlement_cycle = selectedOption;
  }

  onPayoutSettlementCycleChange(selectedOption: VmsSelectOption): void {
    this.customer.payout_settlement_cycle = selectedOption;
  }

  onTemplateChange(selectedOption: VmsSelectOption): void {
    this.customer.template = selectedOption;
  }

  onEmailTriggerChange(selectedOption: VmsSelectOption): void {
    this.customer.email_trigger = selectedOption;
  }

  onAcquirerSwitchEmailChange(selectedOption: VmsSelectOption): void {
    this.customer.allow_acq_mail = selectedOption;
  }

  onPayoutTemplateChange(selectedOption: VmsSelectOption): void {
    this.customer.payout_template = selectedOption;
  }

  onPayoutEmailTriggerChange(selectedOption: VmsSelectOption): void {
    this.customer.payout_email_trigger = selectedOption;
  }

  onPayoutAcquirerSwitchEmailChange(selectedOption: VmsSelectOption): void {
    this.customer.payout_allow_acq_mail = selectedOption;
  }

  /** Saves the status-check switch on its own, as soon as it is flipped. */
  onStatusCheckFlagChange(enabled: boolean): void {
    if (!this.merchantId || !this.canEditStatusCheckFlag || this.statusCheckFlagSaving) {
      this.resetStatusCheckSwitch();
      return;
    }
    this.statusCheckFlagSaving = true;
    this.apiService.put(`/merchant/skip-status-check-rate-limit/byid/${this.merchantId}`, { enabled }).subscribe({
      next: (response: any) => {
        this.statusCheckFlagSaving = false;
        if (response?.status) {
          // Show what the server stored, not what was asked for.
          this.skipStatusCheckRateLimit = response.data?.skip_status_check_rate_limit === true;
          if (this.skipStatusCheckRateLimit) {
            this.showWarningToast('Status check rate limit is now skipped for this merchant. Switch it off when you are done.');
          } else {
            this.showSuccessToast('Status check rate limit is enforced for this merchant.');
          }
        } else {
          this.resetStatusCheckSwitch();
          this.showWarningToast(response?.message ?? 'Failed to update the status check rate limit setting.');
        }
      },
      error: (error) => {
        console.error('Error saving status check rate limit setting:', error);
        this.statusCheckFlagSaving = false;
        this.resetStatusCheckSwitch();
        this.showWarningToast(error?.error?.message ?? error?.message ?? 'Failed to update the status check rate limit setting.');
      }
    });
  }

  private resetStatusCheckSwitch(): void {
    this.statusCheckSwitchVisible = false;
    this.cdr.detectChanges();
    this.statusCheckSwitchVisible = true;
    this.cdr.detectChanges();
  }

  // Toast methods
  private showSuccessToast(message: string): void {
    this.toastMessage = message;
    this.toastType = 'success';
    this.showToast = true;
    this.cdr.detectChanges();
  }

  private showWarningToast(message: string): void {
    this.toastMessage = message;
    this.toastType = 'warning';
    this.showToast = true;
    this.cdr.detectChanges();
  }

  private showErrorToast(message: string): void {
    this.toastMessage = message;
    this.toastType = 'error';
    this.showToast = true;
    this.cdr.detectChanges();
  }

  private showInfoToast(message: string): void {
    this.toastMessage = message;
    this.toastType = 'info';
    this.showToast = true;
    this.cdr.detectChanges();
  }

  onToastClosed(): void {
    this.showToast = false;
  }

  // Handle validation errors from vms-input components
  onValidationError(errorMessage: string): void {
    this.toastMessage = errorMessage;
    this.toastType = 'error';
    this.showToast = true;
    this.cdr.detectChanges();
  }

  // Validate OAuth JSON credentials
  validateOAuthJSON(): void {
    if (!this.customer.oauth2_config || this.customer.oauth2_config.trim() === '') {
      this.oauthCredentialsError = '';
      return;
    }

    try {
      JSON.parse(this.customer.oauth2_config);
      this.oauthCredentialsError = '';
    } catch (e) {
      this.oauthCredentialsError = 'Invalid JSON format. Please enter valid JSON configuration.';
    }
  }

  // Clear hash payload error when user modifies payload keys
  onHashPayloadChange(value: string): void {
    this.customer.hash_payload_prefix = value;
    this.customer.hash_payload = (value || '') + '|secret_key';
    // Always validate the format, regardless of whether hash validation is switched on
    this.hashFieldErrors.payload = this.getInvalidPayloadKeysError(value);
  }

  // Validates the pipe-separated Payload Keys. Returns an error message, or null when valid/empty.
  private getInvalidPayloadKeysError(
    value: string,
    allowed: Set<string> = HASH_ALLOWED_PAYLOAD_KEYS,
    example = 'mid|password|merchant_order_token|amount'
  ): string | null {
    const raw = (value || '').toString();
    if (raw.trim() === '') return null; // emptiness is checked separately on save
    if (/\s/.test(raw)) return 'Payload Keys must not contain spaces.';
    if (raw.startsWith('|') || raw.endsWith('|')) return 'Payload Keys must not start or end with "|".';
    const keys = raw.split('|');
    if (keys.some(k => k === '')) return 'Payload Keys must not contain empty keys ("||").';
    const invalid = keys.filter(k => !allowed.has(k));
    if (invalid.length) {
      const names = [...new Set(invalid)].map(k => `"${k}"`).join(', ');
      return `${names} ${invalid.length > 1 ? 'are not valid keys' : 'is not a valid key'}. `
        + 'Please enter only keys that are sent in the API request (body or headers), '
        + 'separated by "|" and spelled exactly as in the request, e.g. ' + example + '.';
    }
    const dup = keys.filter((k, i) => keys.indexOf(k) !== i);
    if (dup.length) return `Duplicate key(s): ${[...new Set(dup)].join(', ')}.`;
    return null;
  }

  // Custom report hash payload change handler — stores keys with the trailing |secret_key
  onCustomReportHashPayloadChange(value: string): void {
    this.customer.custom_report_hash_payload_prefix = value;
    this.customer.custom_report_hash_payload = (value || '').toString().trim() ? value + '|secret_key' : '';
    this.hashFieldErrors.custom_report_payload = this.getInvalidPayloadKeysError(value, CUSTOM_REPORT_ALLOWED_PAYLOAD_KEYS, 'mid|password|fromdate|todate');
  }

  // Clear hash secret error when user modifies secret key
  onHashSecretChange(value: string): void {
    this.customer.hash_secret = value;
    if (value && value.toString().trim() !== '') {
      this.hashFieldErrors.secret = null;
    }
  }

  // Payout hash payload change handler — mirrors Pay-In onHashPayloadChange
  onPayoutHashPayloadChange(value: string): void {
    this.customer.payout_hash_payload_prefix = value;
    this.customer.payout_hash_payload = (value || '') + '|secret_key';
    if (value && value.toString().trim() !== '') {
      this.hashFieldErrors.payout_payload = null;
    }
  }

  // Payout hash secret change handler — mirrors Pay-In onHashSecretChange
  onPayoutHashSecretChange(value: string): void {
    this.customer.payout_hash_secret = value;
    if (value && value.toString().trim() !== '') {
      this.hashFieldErrors.payout_secret = null;
    }
  }

  // Method for payout surcharge toggle
  onPayoutSurchargeChange(enabled: boolean): void {
    this.customer.payout_is_surcharge_on = this.convertToBoolean(enabled);
  }

  save(): void {
    this.isLoading = true;

    // Payload Keys format is always validated, even when hash validation is off
    const payloadFormatError = this.getInvalidPayloadKeysError(this.customer.hash_payload_prefix as string);
    if (payloadFormatError) {
      this.hashFieldErrors.payload = payloadFormatError;
      this.showErrorToast(payloadFormatError);
      this.isLoading = false;
      return;
    }

    // Only validate payload/secret when hash validation is enabled
    if (this.customer.enable_hash_validation) {
      const payloadEmpty = !this.customer.hash_payload_prefix || this.customer.hash_payload_prefix.toString().trim() === '';
      const secretEmpty = !this.customer.hash_secret || this.customer.hash_secret.toString().trim() === '';

      if (payloadEmpty || secretEmpty) {
        this.hashFieldErrors.payload = payloadEmpty ? 'Please enter Payload Keys' : null;
        this.hashFieldErrors.secret = secretEmpty ? 'Please enter Secret Key' : null;

        const message = payloadEmpty && secretEmpty
          ? 'Please enter Payload Keys and Secret Key.'
          : payloadEmpty
            ? 'Please enter Payload Keys.'
            : 'Please enter Secret Key.';

        this.showErrorToast(message);
        this.isLoading = false;
        return;
      }
    } else {
      // clear any previous secret error when validation is disabled
      this.hashFieldErrors.payload = null;
      this.hashFieldErrors.secret = null;
    }

    // Custom report payload keys format is always validated, even when its hash validation is off
    const customReportFormatError = this.getInvalidPayloadKeysError(
      this.customer.custom_report_hash_payload_prefix as string, CUSTOM_REPORT_ALLOWED_PAYLOAD_KEYS, 'mid|password|fromdate|todate');
    if (customReportFormatError) {
      this.hashFieldErrors.custom_report_payload = customReportFormatError;
      this.showErrorToast(customReportFormatError);
      this.isLoading = false;
      return;
    }

    // Custom report payload keys are required when custom report hash is enabled
    if (this.customer.enable_custom_report_hash) {
      const customReportPayloadEmpty = !this.customer.custom_report_hash_payload_prefix || this.customer.custom_report_hash_payload_prefix.toString().trim() === '';
      if (customReportPayloadEmpty) {
        this.hashFieldErrors.custom_report_payload = 'Please enter Custom Report Payload Keys';
        this.showErrorToast('Please enter Custom Report Payload Keys.');
        this.isLoading = false;
        return;
      }
    } else {
      this.hashFieldErrors.custom_report_payload = null;
    }

    // Only validate payout payload/secret when payout hash validation is enabled
    if (this.customer.payout_is_hash_enabled) {
      const payoutPayloadEmpty = !this.customer.payout_hash_payload_prefix || this.customer.payout_hash_payload_prefix.toString().trim() === '';
      const payoutSecretEmpty = !this.customer.payout_hash_secret || this.customer.payout_hash_secret.toString().trim() === '';

      if (payoutPayloadEmpty || payoutSecretEmpty) {
        this.hashFieldErrors.payout_payload = payoutPayloadEmpty ? 'Please enter Payout Payload Keys' : null;
        this.hashFieldErrors.payout_secret = payoutSecretEmpty ? 'Please enter Payout Secret Key' : null;

        let payoutMessage: string;
        if (payoutPayloadEmpty && payoutSecretEmpty) {
          payoutMessage = 'Payout: Please enter Payload Keys and Secret Key.';
        } else if (payoutPayloadEmpty) {
          payoutMessage = 'Payout: Please enter Payload Keys.';
        } else {
          payoutMessage = 'Payout: Please enter Secret Key.';
        }

        this.showErrorToast(payoutMessage);
        this.isLoading = false;
        return;
      }
    } else {
      this.hashFieldErrors.payout_payload = null;
      this.hashFieldErrors.payout_secret = null;
    }

    // Card token expiry must not be below the allowed minimum
    const saveCardMinutesError = this.getSaveCardDetailsMinutesError(
      this.saveCardDetailsMinutes === null || this.saveCardDetailsMinutes === undefined
        ? null
        : Number(this.saveCardDetailsMinutes)
    );
    if (saveCardMinutesError) {
      this.saveCardDetailsValidationError = saveCardMinutesError;
      this.showErrorToast(`Card Token Expiry (Min): ${saveCardMinutesError}`);
      this.isLoading = false;
      return;
    }

    // Safety timeout to prevent infinite loading
    const timeoutId = setTimeout(() => {
      if (this.isLoading) {
        console.warn('Save operation timed out, resetting loading state');
        this.isLoading = false;
        this.showErrorToast('Save operation timed out. Please try again.');
      }
    }, 30000); // 30 second timeout

    try {
      // Parse and validate JSON headers before saving
      const processedCustomer = { ...this.customer };
      // Don't overwrite send_custom_webhook from other-settings; it is managed by the Webhooks tab
      delete (processedCustomer as Record<string, unknown>)['send_custom_webhook'];
      // Don't overwrite webhook array from other-settings; it is managed by the Webhooks tab
      delete (processedCustomer as Record<string, unknown>)['webhook'];
      // Remove GA4 fields - now managed by the Analytics tab
      delete (processedCustomer as Record<string, unknown>)['enableGaMeasurement'];
      delete (processedCustomer as Record<string, unknown>)['ga4MeasurementId'];
      delete (processedCustomer as Record<string, unknown>)['ga4Properties'];

      // Handle request_headers using the safe JSON parser
      processedCustomer.request_headers = this.safeJSONParse(processedCustomer.request_headers);

      // Handle response_headers using the safe JSON parser
      processedCustomer.response_headers = this.safeJSONParse(processedCustomer.response_headers);

      // Handle oauth2_config using the safe JSON parser
      if (processedCustomer.oauth2_config && processedCustomer.oauth2_config.trim() !== '') {
        processedCustomer.oauth2_config = this.safeJSONParse(processedCustomer.oauth2_config);
      }

      // Headers stay as strings (no parsing needed)
      // Only parse body JSON strings to objects for database storage
      if (processedCustomer.balance_api_body && processedCustomer.balance_api_body.trim() !== '') {
        processedCustomer.balance_api_body = this.safeJSONParse(processedCustomer.balance_api_body);
      }
      if (processedCustomer.reedem_api_body && processedCustomer.reedem_api_body.trim() !== '') {
        processedCustomer.reedem_api_body = this.safeJSONParse(processedCustomer.reedem_api_body);
      }
      if (processedCustomer.cancel_reedem_api_body && processedCustomer.cancel_reedem_api_body.trim() !== '') {
        processedCustomer.cancel_reedem_api_body = this.safeJSONParse(processedCustomer.cancel_reedem_api_body);
      }

      // Handle payout_oauth2_config using the safe JSON parser
      if (processedCustomer.payout_oauth2_config && processedCustomer.payout_oauth2_config.trim() !== '') {
        processedCustomer.payout_oauth2_config = this.safeJSONParse(processedCustomer.payout_oauth2_config);
      }

      // Only parse payout body JSON strings to objects for database storage
      if (processedCustomer.payout_balance_api_body && processedCustomer.payout_balance_api_body.trim() !== '') {
        processedCustomer.payout_balance_api_body = this.safeJSONParse(processedCustomer.payout_balance_api_body);
      }
      if (processedCustomer.payout_reedem_api_body && processedCustomer.payout_reedem_api_body.trim() !== '') {
        processedCustomer.payout_reedem_api_body = this.safeJSONParse(processedCustomer.payout_reedem_api_body);
      }
      if (processedCustomer.payout_cancel_reedem_api_body && processedCustomer.payout_cancel_reedem_api_body.trim() !== '') {
        processedCustomer.payout_cancel_reedem_api_body = this.safeJSONParse(processedCustomer.payout_cancel_reedem_api_body);
      }

      // Extract values from dropdown objects for saving (matching old component behavior)
      // Settlement cycles: save the numeric value (1, 2, 3, etc.)
      processedCustomer.settlement_cycle = typeof this.customer.settlement_cycle === 'object'
        ? (this.customer.settlement_cycle as VmsSelectOption).id // NOSONAR - Type assertion needed for union type
        : this.customer.settlement_cycle;

      processedCustomer.payout_settlement_cycle = typeof this.customer.payout_settlement_cycle === 'object'
        ? (this.customer.payout_settlement_cycle as VmsSelectOption).id // NOSONAR - Type assertion needed for union type
        : this.customer.payout_settlement_cycle;

      // Template: save the template name (Temp1, Temp2, etc.)
      processedCustomer.template = typeof this.customer.template === 'object'
        ? (this.customer.template as VmsSelectOption).id // NOSONAR - Type assertion needed for union type
        : this.customer.template;

      // Email trigger: save the boolean string (true/false) and convert to actual boolean
      const emailTriggerValue = typeof this.customer.email_trigger === 'object'
        ? (this.customer.email_trigger as VmsSelectOption).id // NOSONAR - Type assertion needed for union type
        : this.customer.email_trigger;
      processedCustomer.email_trigger = emailTriggerValue === 'true' || emailTriggerValue === true;

      // Acquirer switch email: save the option value (none, manual, auto, both)
      processedCustomer.allow_acq_mail = typeof this.customer.allow_acq_mail === 'object'
        ? (this.customer.allow_acq_mail as VmsSelectOption).id // NOSONAR - Type assertion needed for union type
        : this.customer.allow_acq_mail;

      // Payout template: save the template name
      processedCustomer.payout_template = typeof this.customer.payout_template === 'object'
        ? (this.customer.payout_template as VmsSelectOption).id // NOSONAR - Type assertion needed for union type
        : this.customer.payout_template;

      // Payout email trigger: save as boolean
      const payoutEmailTriggerValue = typeof this.customer.payout_email_trigger === 'object'
        ? (this.customer.payout_email_trigger as VmsSelectOption).id // NOSONAR - Type assertion needed for union type
        : this.customer.payout_email_trigger;
      processedCustomer.payout_email_trigger = payoutEmailTriggerValue === 'true' || payoutEmailTriggerValue === true;

      // Payout acquirer switch email: save the option value
      processedCustomer.payout_allow_acq_mail = typeof this.customer.payout_allow_acq_mail === 'object'
        ? (this.customer.payout_allow_acq_mail as VmsSelectOption).id // NOSONAR - Type assertion needed for union type
        : this.customer.payout_allow_acq_mail;

      const expiresInMinutes = this.saveCardDetailsMinutes === null || this.saveCardDetailsMinutes === undefined
        ? NaN
        : Number(this.saveCardDetailsMinutes);
      if (Number.isFinite(expiresInMinutes)) {
        processedCustomer['Save Card Exp'] = Math.trunc(expiresInMinutes) * 60;
        delete (processedCustomer as Record<string, unknown>)['EXPIRES_IN'];
      } else {
        delete (processedCustomer as Record<string, unknown>)['Save Card Exp'];
        delete (processedCustomer as Record<string, unknown>)['EXPIRES_IN'];
      }

      const saveData = {
        _id: this.customer._id,
        data: processedCustomer,
        model: 'merchant'
      };

      this.apiService.post(`${environment.apiUrl}/base/create`, saveData).subscribe({
        next: (response: any) => {
          clearTimeout(timeoutId); // Clear the timeout since we got a response
          this.isLoading = false;

          if (response?.status !== false) {
            // Success case - reload the data to reflect changes
            this.loadMerchantOtherDetails();
            this.showSuccessToast('Other settings saved successfully!');
          } else {
            // Error in response
            const errorMessage = response?.message || 'Failed to save other settings. Please try again.';
            console.error('Save failed:', errorMessage);
            this.showErrorToast(errorMessage);
          }
        },
        error: (error: Error) => {
          clearTimeout(timeoutId); // Clear the timeout since we got a response
          this.isLoading = false;
          const errorMessage = error?.message || 'An error occurred while saving. Please try again.';
          console.error('Save error:', error);
          this.showErrorToast(errorMessage);
        }
      });

    } catch (error) {
      clearTimeout(timeoutId); // Clear the timeout since we caught an error
      console.error('Error in save method:', error);
      this.isLoading = false;
      this.showErrorToast('An unexpected error occurred. Please try again.');
    }
  }
}
