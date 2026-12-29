import { ChangeDetectorRef, Component, forwardRef, inject, input, Input, OnDestroy, OnInit, OnChanges, SimpleChanges } from '@angular/core';
import { Subject, takeUntil } from 'rxjs';
import { PfModalComponent, type PfSelectOption, PfSpinnerComponent, PfToastComponent } from '../../../../../ui';
import { EmailsSettingsComponent } from './groups/emails.component';
import { CheckoutSettingsComponent } from './groups/checkout.component';
import { RefundsSettingsComponent } from './groups/refunds.component';
import { SettlementSettingsComponent } from './groups/settlement.component';
import { BinConfigSettingsComponent } from './groups/bin-config.component';
import { RequestSecuritySettingsComponent } from './groups/request-security.component';
import { StatusChecksSettingsComponent } from './groups/status-checks.component';
import { SavedCardsSettingsComponent } from './groups/saved-cards.component';
import { ApiService } from '../../../../../shared/services/api.service';
import { SimpleAccessService } from '../../../../../shared/services/simpleaccess.service';
import { sectionEdits } from '../../merchant-edits';
import { Place } from '../../places';
import { environment } from '../../../../../../environments/environment';
import { OTHER_SETTINGS, placeOfSetting } from './other-settings.places';
import { AddContactComponent } from './add-contact/add-contact.component';

interface Contact {
  name: string;
  contact: string;
  emailId: string;
}

type EmailTriggerValue = string | boolean | PfSelectOption;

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
  settlement_cycle: string | PfSelectOption;
  webhook_header: string;
  webhook: any[];
  send_custom_webhook:boolean,
  prefix: string;
  template: string | PfSelectOption;
  is_random_customer: boolean;
  email_trigger: EmailTriggerValue;
  allow_acq_mail: string | PfSelectOption;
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
  allow_refund: boolean;
  allow_merchant_refund: boolean;
  merchant_hash?: string;
  use_new_bin_config: boolean;
  mask_status_response: boolean;
  enable_seamless: boolean;
  enable_file_encryption: boolean;
  encryption_password: string;
}

interface FieldErrors {
  setupcost: string | null;
  maintenance_cost: string | null;
  rolling_reserve: string | null;
  rolling_reserve_days: string | null;
  refund_fees: string | null;
  chargeback_fees: string | null;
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
    module: { id: null, name: null, logo: null, currency: null, title: null, minimum_amount_eligible: null }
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
  custom_report_payload: string | null;
}
@Component({
  selector: 'app-other-settings',
  imports: [
    AddContactComponent,
    EmailsSettingsComponent,
    CheckoutSettingsComponent,
    RefundsSettingsComponent,
    SettlementSettingsComponent,
    BinConfigSettingsComponent,
    RequestSecuritySettingsComponent,
    StatusChecksSettingsComponent,
    SavedCardsSettingsComponent,
    PfModalComponent,
    PfSpinnerComponent,
    PfToastComponent,
  ],
  providers: [{ provide: OTHER_SETTINGS, useExisting: forwardRef(() => OtherSettingsComponent) }],
  templateUrl: './other-settings.component.html',
  styleUrl: './other-settings.component.scss'
})
export class OtherSettingsComponent implements OnInit, OnChanges, OnDestroy {

  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  @Input() merchantId = '';
  /** The part on screen, such as `fees/refunds`. */
  readonly place = input<Place>('');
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
    allow_refund: true,
    allow_merchant_refund: false,
    merchant_hash: '',
    use_new_bin_config: false,
    mask_status_response: false,
    enable_seamless: false,
    enable_file_encryption: false, 
    encryption_password: ''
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
  // pf-switch flips itself when clicked; after a failed save it is re-created so it shows the stored value.
  statusCheckSwitchVisible = true;

  /**
   * This section is one stored record and one save, shown in seven places. `place` says which part is on
   * screen; all of it stays loaded and is sent whole.
   */
  readonly edits = sectionEdits({
    id: 'other',
    read: () => ({ customer: this.customer, saveCardDetailsMinutes: this.saveCardDetailsMinutes }),
    write: value => {
      Object.assign(this, value);
      this.lastValidSaveCardDetailsMinutes = this.saveCardDetailsMinutes;
    },
    place: placeOfSetting,
    load: () => this.loadMerchantOtherDetails(),
    save: () => this.save(),
    reset: () => {
      this.hashFieldErrors = { payload: null, secret: null, custom_report_payload: null };
      this.saveCardDetailsValidationError = this.getSaveCardDetailsMinutesError(this.saveCardDetailsMinutes);
    },
  });

  // Field errors object for validation
  fieldErrors: FieldErrors = {
    setupcost: null,
    maintenance_cost: null,
    rolling_reserve: null,
    rolling_reserve_days: null,
    refund_fees: null,
    chargeback_fees: null,
    session_timeout: null
  };

  // Hash field validation errors
  hashFieldErrors: HashFieldErrors = {
    payload: null,
    secret: null,
    custom_report_payload: null
  };
  // Select options
  settlementCycles: PfSelectOption[] = Array.from({ length: 30 }, (_, i) => ({
    id: (i + 1).toString(),
    itemName: `T ${i + 1}`
  }));

  templateOptions: PfSelectOption[] = [];

  emailTriggerOptions: PfSelectOption[] = [
    { id: 'true', itemName: 'On' },
    { id: 'false', itemName: 'Off' }
  ];

  acquirerSwitchEmailOptions: PfSelectOption[] = [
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
    this.edits.keep();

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

          if (response.data.enable_file_encryption === undefined || response.data.enable_file_encryption === null) {
            this.customer.enable_file_encryption = false;
          } else {
            this.customer.enable_file_encryption = this.convertToBoolean(response.data.enable_file_encryption);
          }
          if (!this.customer.encryption_password) {
            this.customer.encryption_password = '';
          }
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

          // Set dropdown selections based on loaded data
          this.setDropdownSelections();
          this.edits.loaded();

          this.cdr.markForCheck();
          this.cdr.detectChanges();
        } else {
          this.edits.notLoaded();
        }
        this.isLoading = false;
      },
      error: (error: Error) => {
        console.error('Error loading merchant other details:', error);
        this.edits.notLoaded();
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
  private resolveSettlementCycleOption(value: string): PfSelectOption {
    const found = this.settlementCycles.find(option => option.id === value || option.itemName === `T ${value}`);
    return found || { id: value, itemName: `T ${value}` };
  }

  // Find by exact id, falling back to a synthesized option using the raw value as both id and label
  private resolveOptionByExactId(options: PfSelectOption[], value: string): PfSelectOption {
    const found = options.find(option => option.id === value);
    return found || { id: value, itemName: value };
  }

  // Handles both boolean/string and already-resolved option values
  private resolveEmailTriggerOption(rawValue: EmailTriggerValue): PfSelectOption {
    const value = typeof rawValue === 'object'
      ? (rawValue as PfSelectOption).id // NOSONAR - Type assertion needed for union type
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
  }

  // Dropdown change handlers
  onSettlementCycleChange(selectedOption: PfSelectOption): void {
    this.customer.settlement_cycle = selectedOption;
  }

  onTemplateChange(selectedOption: PfSelectOption): void {
    this.customer.template = selectedOption;
  }

  onEmailTriggerChange(selectedOption: PfSelectOption): void {
    this.customer.email_trigger = selectedOption;
  }

  onAcquirerSwitchEmailChange(selectedOption: PfSelectOption): void {
    this.customer.allow_acq_mail = selectedOption;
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

  // Handle validation errors from pf-input components
  onValidationError(errorMessage: string): void {
    this.toastMessage = errorMessage;
    this.toastType = 'error';
    this.showToast = true;
    this.cdr.detectChanges();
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

  save(): void {
    this.isLoading = true;

    // Payload Keys format is always validated, even when hash validation is off
    const payloadFormatError = this.getInvalidPayloadKeysError(this.customer.hash_payload_prefix as string);
    if (payloadFormatError) {
      this.hashFieldErrors.payload = payloadFormatError;
      this.showErrorToast(payloadFormatError);
      this.edits.failed(payloadFormatError, { path: 'customer.hash_payload_prefix' });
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
        this.edits.failed(message, { path: 'customer.hash_secret' });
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
      this.edits.failed(customReportFormatError, { path: 'customer.custom_report_hash_payload_prefix' });
      this.isLoading = false;
      return;
    }

    // Custom report payload keys are required when custom report hash is enabled
    if (this.customer.enable_custom_report_hash) {
      const customReportPayloadEmpty = !this.customer.custom_report_hash_payload_prefix || this.customer.custom_report_hash_payload_prefix.toString().trim() === '';
      if (customReportPayloadEmpty) {
        this.hashFieldErrors.custom_report_payload = 'Please enter Custom Report Payload Keys';
        this.showErrorToast('Please enter Custom Report Payload Keys.');
        this.edits.failed('Please enter Custom Report Payload Keys.', { path: 'customer.custom_report_hash_payload_prefix' });
        this.isLoading = false;
        return;
      }
    } else {
      this.hashFieldErrors.custom_report_payload = null;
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
      this.edits.failed(`Card token expiry: ${saveCardMinutesError}`, { path: 'saveCardDetailsMinutes' });
      this.isLoading = false;
      return;
    }

    // Safety timeout to prevent infinite loading
    const timeoutId = setTimeout(() => {
      if (this.isLoading) {
        console.warn('Save operation timed out, resetting loading state');
        this.isLoading = false;
        this.showErrorToast('Save operation timed out. Please try again.');
        this.edits.failed('The save took too long. Try again.');
      }
    }, 30000); // 30 second timeout

    try {
      // Parse and validate JSON headers before saving
      const processedCustomer = { ...this.customer };
      // Don't overwrite send_custom_webhook from other-settings; it is managed by the Webhooks tab
      delete (processedCustomer as Record<string, unknown>)['send_custom_webhook'];
      // Don't overwrite webhook array from other-settings; it is managed by the Webhooks tab
      delete (processedCustomer as Record<string, unknown>)['webhook'];

      // Handle request_headers using the safe JSON parser
      processedCustomer.request_headers = this.safeJSONParse(processedCustomer.request_headers);

      // Handle response_headers using the safe JSON parser
      processedCustomer.response_headers = this.safeJSONParse(processedCustomer.response_headers);

      // Extract values from dropdown objects for saving (matching old component behavior)
      // Settlement cycle: save the numeric value (1, 2, 3, etc.)
      processedCustomer.settlement_cycle = typeof this.customer.settlement_cycle === 'object'
        ? (this.customer.settlement_cycle as PfSelectOption).id // NOSONAR - Type assertion needed for union type
        : this.customer.settlement_cycle;

      // Template: save the template name (Temp1, Temp2, etc.)
      processedCustomer.template = typeof this.customer.template === 'object'
        ? (this.customer.template as PfSelectOption).id // NOSONAR - Type assertion needed for union type
        : this.customer.template;

      // Email trigger: save the boolean string (true/false) and convert to actual boolean
      const emailTriggerValue = typeof this.customer.email_trigger === 'object'
        ? (this.customer.email_trigger as PfSelectOption).id // NOSONAR - Type assertion needed for union type
        : this.customer.email_trigger;
      processedCustomer.email_trigger = emailTriggerValue === 'true' || emailTriggerValue === true;

      // Acquirer switch email: save the option value (none, manual, auto, both)
      processedCustomer.allow_acq_mail = typeof this.customer.allow_acq_mail === 'object'
        ? (this.customer.allow_acq_mail as PfSelectOption).id // NOSONAR - Type assertion needed for union type
        : this.customer.allow_acq_mail;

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
            this.edits.saved();
            this.loadMerchantOtherDetails();
            this.showSuccessToast('Other settings saved successfully!');
          } else {
            // Error in response
            const errorMessage = response?.message || 'Failed to save other settings. Please try again.';
            console.error('Save failed:', errorMessage);
            this.showErrorToast(errorMessage);
            this.edits.failed(errorMessage);
          }
        },
        error: (error: Error) => {
          clearTimeout(timeoutId); // Clear the timeout since we got a response
          this.isLoading = false;
          const errorMessage = error?.message || 'An error occurred while saving. Please try again.';
          console.error('Save error:', error);
          this.showErrorToast(errorMessage);
          this.edits.failed(errorMessage);
        }
      });

    } catch (error) {
      clearTimeout(timeoutId); // Clear the timeout since we caught an error
      console.error('Error in save method:', error);
      this.isLoading = false;
      this.showErrorToast('An unexpected error occurred. Please try again.');
      this.edits.failed('An unexpected error occurred. Please try again.');
    }
  }
}
