import {
  Component,
  inject,
  Input,
  OnInit,
  OnChanges,
  SimpleChanges,
  input,
  output
} from "@angular/core";
import { VmsInputComponent } from "../../../../../../shared/components/forms-components/vms-input/vms-input.component";
import { FormsModule } from "@angular/forms";
import { VmsButtonComponent } from "../../../../../../shared/components/forms-components/vms-button/vms-button.component";
import { ApiService } from "../../../../../../shared/services/api.service";
import { binSpansOverlap } from "../../../../../../shared/utils/bin-span";
import { VmsSelectComponent, VmsSelectOption } from "../../../../../../shared/components/forms-components/vms-select/vms-select.component";
import { BackendService } from "../../../../../../shared/services/backend.service";
import { forkJoin } from "rxjs";
import { BulkBinUploadComponent } from "./bulk-bin-upload/bulk-bin-upload.component";
import { countryOptions, countryToIso, findCountry, phoneCountryOptions, validatePhoneNumberLength } from "../country-utils";
import { VmsSwitchComponent } from "../../../../../../shared/components/forms-components/vms-switch/vms-switch.component";

@Component({
  selector: "app-add-rule",
  imports: [VmsInputComponent, FormsModule, VmsButtonComponent, VmsSelectComponent,  BulkBinUploadComponent, VmsSwitchComponent],
  templateUrl: "./add-rule.component.html",
  styleUrl: "./add-rule.component.scss",
})


export class AddRuleComponent implements OnInit, OnChanges {
  // Tab management
  activeTab: 'manual' | 'bulk' = 'manual';
  
  value = ""; // used for other types
  binFrom = ""; // used for restrictbinrange
  binTo = "";
  binFromError = ""; // inline validation error for From field
  binToError = "";   // inline validation error for To field
  binType: any = { id: '', itemName: '' }; // used for restrictbinrange
  binSchema: any = { id: '', itemName: '' }; // used for restrictbinrange
  binCardType: any = { id: '', itemName: '' }; // used for restrictbinrange
  binStatus: any = { id: false, itemName: 'Block' }; // used for restrictbinrange status (Allow/Block/Inactive) - Block by default
  binDescription = ""; // used for restrictbinrange
  binDynamicDescriptorSupport = false; // used for restrictbinrange
  inputError = ""; // Validation error message
  originalIndex: number = -1; // Track original index for editing
  isSaving = false; // Loading state for save button
  // Country Master (used by restrictmobilenumber) — saved to monitoring.countrymaster as ISO codes
  selectedCountryMaster: { id: string; itemName: string }[] = [];
  // Country select for mobile number (displayed beside the mobile number input)
  selectedMobileCountry: { id: string; itemName: string; dialCode?: string } = { id: '', itemName: '' };

  // Allowed Currencies (allowed_currencies) — stored as [{ value: "INR" }, ...] in monitoring.allowed_currencies
  currencyOptions: VmsSelectOption[] = [];
  selectedCurrencies: VmsSelectOption[] = [];

  readonly id = input<string | null>(null);
  // TODO: Skipped for migration because:
  //  This input is used in a control flow expression (e.g. `@if` or `*ngIf`)
  //  and migrating would break narrowing currently.
  @Input() type!: string;
  readonly title = input.required<string>();
  readonly isPayout = input<boolean>(false);
  readonly editData = input<any>(null); // Data to edit
  readonly isEditMode = input<boolean>(false); // Flag to indicate edit mode
  readonly onCancel = output<any>(); //NOSONAR
  readonly onSave = output<any>(); //NOSONAR
  private readonly apiService = inject(ApiService);
  private readonly backendService = inject(BackendService);
  private readonly IPV4_REGEX =  /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
  // Block Card Number: numeric digits only, 13 to 16 digits inclusive.
  // Bound to the template's [maxLength] so the input cap and the check cannot drift apart.
  readonly CARD_NUMBER_MIN_LENGTH = 13;
  readonly CARD_NUMBER_MAX_LENGTH = 16;
  private readonly CARD_NUMBER_REGEX = /^[0-9]{13,16}$/;

  // Block Domain: validates a domain name or full URL.
  // Accepts an optional http/https scheme, then a valid host made of one or more
  // dot-separated labels (letters/digits/hyphens, not starting/ending with a hyphen)
  // ending in a TLD of at least 2 letters, with an optional port/path/query/fragment.
  private readonly DOMAIN_REGEX =
    /^(https?:\/\/)?([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}(:\d{1,5})?(\/[^\s]*)?$/;

  // Block Domain: max length of the value allowed
  private readonly DOMAIN_MAX_LENGTH = 250;

  // Error shown when the new IP/range overlaps an existing IP range
  private readonly OVERLAP_ERROR = "IP already exists";

  // A BIN may never be configured twice for a merchant, as a single entry or
  // inside a range. The message names whichever kind of rule already covers it.
  private readonly BIN_OVERLAP_RANGE_ERROR =
    "BIN already exists. Please enter a BIN that is not already configured in an existing BIN Range.";
  private readonly BIN_OVERLAP_SINGLE_ERROR =
    "BIN already exists. Please enter a BIN that is not already configured in the System.";

  readonly countryList = countryOptions;

  /** Country options with flag images and dial codes for the mobile number country select */
  readonly countryListWithFlags = phoneCountryOptions;

  statusOptions = [
    { id: true, itemName: 'Allow' },
    { id: false, itemName: 'Block' },
    { id: 'inactive', itemName: 'Inactive' }
  ];

  ipStatusOptions = [
    { id: 'Active', itemName: 'Active' },
    { id: 'Inactive', itemName: 'Inactive' }
  ];

  ipStatus: any = { id: 'Active', itemName: 'Active' };
  rangeEnd = ""; // optional range end IP for whitelistipaddress
  rangeEndError = ""; // validation error for range end

  binTypeOptions = [
    { id: 'Credit', itemName: 'Credit' },
    { id: 'Debit', itemName: 'Debit' }
  ]
  binSchemaOptions = [
    { id: 'Visa', itemName: 'Visa' },
    { id: 'MasterCard', itemName: 'MasterCard' },
  ]

  binCardTypeOptions = [
    { id: 'POINT', itemName: 'POINT' },
    { id: 'CASH', itemName: 'CASH' }
  ]

  customer = {
    _id: "",
    monitoring: {
      whitelistipaddress: [],
      restrictusercountry: [],
      restrictissuercountry: [],
      restrictbinrange: [],
      restrictcard: [],
      restrictemail: [],
      restrictdomain: [],
      restrictmobilenumber: [],
      restrictupi: [],
      allowed_currencies: [],
    },
  };

  ngOnInit(): void {
    if (this.isEditMode() && this.editData()) {
      this.loadEditData();
    }
    this.loadCountryMaster();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['editData'] || changes['isEditMode']) {
      if (this.isEditMode() && this.editData()) {
        this.loadEditData();
      } else {
        this.clearInputs();
      }
    }

    // The parent keeps this component alive inside the modal and only changes `type`
    // when a rule is opened, so ngOnInit sees an empty type. Reload the currency options
    // whenever the rule type, merchant or edited row changes (also refreshes the list
    // after a save so freshly added currencies are no longer offered).
    if (changes['type'] || changes['id'] || changes['isPayout'] || changes['editData'] || changes['isEditMode']) {
      this.loadCurrencyOptions();
    }
  }

  onIpChange(value: string): void {
    this.value = value.replace(/[^0-9.]/g, '');
    this.validateInput();
    if (this.rangeEnd) {
      this.validateRangeEnd();
    }
  }

  onRangeEndChange(value: string): void {
    this.rangeEnd = value.replace(/[^0-9.]/g, '');
    this.validateRangeEnd();
  }

  validateRangeEnd(): void {
    this.rangeEndError = "";
    if (this.rangeEnd) {
      const ip = this.rangeEnd.trim();
      if (!this.IPV4_REGEX.test(ip)) {
        this.rangeEndError = "Please enter a valid IPv4 address.";
      } else if (this.value && this.IPV4_REGEX.test(this.value.trim())) {
        if (this.ipToNumber(ip) <= this.ipToNumber(this.value.trim())) {
          this.rangeEndError = "Range End must be greater than IP Address.";
        }
      }
    }
  }

  private ipToNumber(ip: string): number {
    return ip.split('.').reduce((acc, octet) => (acc << 8) + Number(octet), 0) >>> 0;
  }

  // Real-time keypress filter — prevent invalid chars from appearing at all
  onIpKeypress(event: KeyboardEvent): void {
    const char = event.key;
    // Allow control keys (backspace, delete, tab, enter, arrows, etc.)
    if (event.ctrlKey || event.metaKey || event.altKey || 
        ['Backspace', 'Delete', 'Tab', 'Enter', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(char)) {
      return;
    }
    // Only allow digits (0-9) and dot (.)
    if (!/[0-9.]/.test(char)) {
      event.preventDefault();
    }
  }

  // Handle paste — filter pasted content immediately
  onIpPaste(event: ClipboardEvent): void {
    const pastedText = event.clipboardData?.getData('text') || '';
    const cleaned = pastedText.replace(/[^0-9.]/g, '');
    if (cleaned !== pastedText) {
      event.preventDefault();
      this.value = cleaned;
      this.validateInput();
    }
  }

  // Handle paste on the Card Number field.
  // The native maxlength truncates the RAW pasted string before digitOnly strips
  // separators, so a formatted PAN like "4111-1111-1111-1111" (19 chars) would be
  // cut to 16 chars and then de-dashed into a silently wrong 13-digit value that
  // still passes validation. Extract the digits first, then apply the cap.
  onCardPaste(event: ClipboardEvent): void {
    const pastedText = event.clipboardData?.getData('text') || '';
    const digits = pastedText.replace(/\D+/g, '');
    if (digits !== pastedText) {
      event.preventDefault();
      this.value = digits.slice(0, this.CARD_NUMBER_MAX_LENGTH);
      this.validateInput();
    }
  }

  private loadEditData(): void {
    if (this.type === "restrictbinrange") {
      this.binFrom = this.editData().from || "";
      this.binTo = this.editData().to || "";
      // editData.fullData.status is the raw stored value: true/false/'active'/'blocked'/'inactive'
      const editData = this.editData();
      const raw = editData.fullData?.status ?? editData.status;
      if (raw === 'inactive' || raw === 'Inactive') {
        this.binStatus = { id: 'inactive', itemName: 'Inactive' };
      } else if (raw === true || raw === 'active' || raw === 'Allow') {
        this.binStatus = { id: true, itemName: 'Allow' };
      } else {
        this.binStatus = { id: false, itemName: 'Block' };
      }
      this.binCardType = { id: this.editData().cardType || '', itemName: this.editData().cardType || '' };
      this.binSchema = { id: this.editData().scheme || '', itemName: this.editData().scheme || '' };
      this.binType = { id: this.editData().type || '', itemName: this.editData().type || '' };
      this.binDescription = this.editData().description || "";
      this.binDynamicDescriptorSupport = this.editData().fullData?.dynamic_descriptor_support_bin === true;
    } else if (this.type === "allowed_currencies") {
      // Row name holds the stored currency code; the label is refined once the master list loads
      const code: string = this.editData().name || "";
      this.selectedCurrencies = code ? [{ id: code, itemName: code }] : [];
    } else if (this.type === "whitelistipaddress") {
      this.value = this.editData().name || "";
      this.ipStatus = { id: this.editData().status || 'Active', itemName: this.editData().status || 'Active' };
      this.rangeEnd = this.editData().range_end || "";
    } else {
      this.value = this.editData().name || "";
      // Countries are saved as ISO codes; migrate legacy full-name values (e.g. "India") to ISO (e.g. "IN")
      // so the country dropdown can match the stored value when editing.
      if (this.type === "restrictusercountry" || this.type === "restrictissuercountry") {
        this.value = countryToIso(this.value);
      }
      // Mobile numbers are saved with dial code prefix (e.g. "+91 9876543210").
      // Parse it back into the country selector and the plain number input.
      if (this.type === "restrictmobilenumber" && this.value) {
        const dialCodeMatch = this.value.match(/^(\+\d+)\s+(.+)$/);
        if (dialCodeMatch) {
          const dialCode = dialCodeMatch[1];
          const number = dialCodeMatch[2];
          const matchedCountry = this.countryListWithFlags.find(c => c.dialCode === dialCode);
          if (matchedCountry) {
            this.selectedMobileCountry = matchedCountry;
          }
          this.value = number;
        }
      }
    }
    this.originalIndex = this.editData().id - 1;

    // Flag a stored card number that predates the 13-16 digit rule as soon as the
    // modal opens, so Update is disabled up front rather than the save silently
    // bouncing off the same check on click.
    if (this.type === "restrictcard") {
      this.validateInput();
    }
  }

  closeModal() {
    this.clearInputs(); // Clear inputs when modal is closed
    this.onCancel.emit(undefined);
  }

  // Clear all input fields and errors
  clearInputs(): void {
    this.value = "";
    this.binFrom = "";
    this.binTo = "";
    this.binFromError = "";
    this.binToError = "";
    this.binStatus = { id: false, itemName: 'Block' };
    this.binCardType = { id: '', itemName: '' };
    this.binSchema = { id: '', itemName: '' };
    this.binType = { id: '', itemName: '' };
    this.binDescription = "";
    this.binDynamicDescriptorSupport = false;
    this.inputError = "";
    this.originalIndex = -1;
    this.isSaving = false;
    this.ipStatus = { id: 'Active', itemName: 'Active' };
    this.rangeEnd = "";
    this.rangeEndError = "";
    this.selectedCountryMaster = [];
    this.selectedMobileCountry = { id: '', itemName: '', dialCode: '' };
    this.selectedCurrencies = [];
  }

  // Validate input based on type
  validateInput(): void {
  this.inputError = "";

  if (this.type === "restrictcard" && this.value) {
    if (!this.CARD_NUMBER_REGEX.test(this.value)) {
      if (!/^\d+$/.test(this.value)) {
        this.inputError = "Only numeric values are allowed.";
      } else if (this.value.length < this.CARD_NUMBER_MIN_LENGTH) {
        this.inputError = `Card number must be at least ${this.CARD_NUMBER_MIN_LENGTH} digits.`;
      } else {
        this.inputError = `Card number cannot exceed ${this.CARD_NUMBER_MAX_LENGTH} digits.`;
      }
    }
  }

  else if (this.type === "restrictmobilenumber") {
    if (!this.getDialCode()) {
      this.inputError = "Please select a country code.";
    } else if (this.value && !/^\d+$/.test(this.value)) {
      this.inputError = "Only numeric values are allowed.";
    } else if (this.value) {
      // Validate the number length against the selected country code.
      this.inputError = validatePhoneNumberLength(this.selectedMobileCountry?.id, this.value);
    }
  }

  else if (this.type === "restrictdomain" && this.value) {
    const domain = this.value.trim();
    if (domain.length > this.DOMAIN_MAX_LENGTH) {
      this.inputError = `Domain cannot exceed ${this.DOMAIN_MAX_LENGTH} characters.`;
    } else if (/\s/.test(domain)) {
      this.inputError = "Domain cannot contain spaces.";
    } else if (!this.DOMAIN_REGEX.test(domain)) {
      this.inputError = "Please enter a valid domain or URL (e.g. example.com).";
    }
  }

  else if (this.type === "whitelistipaddress" && this.value) {
    const ip = this.value.trim();
    if (!this.IPV4_REGEX.test(ip)) {
      this.inputError = "Please enter a valid IPv4 address.";
    }
  }

  else if (this.type === "restrictemail" && this.value) {
    const email = this.value.trim();
    const EMAIL_REGEX = /^[A-Za-z0-9_%+-]+(\.[A-Za-z0-9_%+-]+)*@[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)*\.[A-Za-z]{2,}$/;
    if (!EMAIL_REGEX.test(email)) {
      this.inputError = "Please enter a valid email address.";
    }
  }
}

  

  // Validate a single BIN field — must be 6 to 12 numeric digits
  private validateBinField(value: string, fieldLabel: string = 'BIN'): string {
    const val = String(value || '').trim();
    if (!val) {
      return `${fieldLabel} is required`;
    }
    if (!/^[0-9]+$/.test(val)) {
      return `${fieldLabel} must contain only numbers`;
    }
    if (val.length < 6 || val.length > 12) {
      return "BIN must be 6 to 12 digits";
    }
    if (val.startsWith("0")) {
      return `${fieldLabel} cannot start with 0`;
    }
    if (/^0+$/.test(val)) {
      return `${fieldLabel} cannot be all zeros`;
    }
    return "";
  }

  // Live validation handlers bound to (valueChange) on the BIN inputs
  onBinFromChange(val: any): void {
    this.binFrom = String(val ?? "");
    if (this.binFromError) {
      this.binFromError = this.validateBinField(this.binFrom, 'From Card');
    }
  }

  onBinToChange(val: any): void {
    this.binTo = String(val ?? "");
    if (this.binToError) {
      this.binToError = this.validateBinField(this.binTo, 'To Card');
    }
  }

  // Blur handlers — validate on focus lost
  onBinFromBlur(): void {
    this.binFromError = this.validateBinField(this.binFrom, 'From Card');
  }

  onBinToBlur(): void {
    this.binToError = this.validateBinField(this.binTo, 'To Card');
  }

  // Validate BIN range fields — returns true if valid
  private validateBinRange(): boolean {
    this.binFromError = this.validateBinField(this.binFrom, 'From Card');
    this.binToError   = this.validateBinField(this.binTo, 'To Card');

    if (this.binFromError || this.binToError) {
      return false;
    }

    // From and To must have the same number of digits (e.g. 6 & 6, or 9 & 9)
    if (this.binFrom.trim().length !== this.binTo.trim().length) {
      this.binToError = "BIN length not matched";
      return false;
    }

    if (Number(this.binFrom) > Number(this.binTo)) {
      this.binToError = "To Card must be greater than or equal to From Card";
      return false;
    }

    return true;
  }

  // Check if there are validation errors
  hasValidationError(): boolean {
    return this.inputError.length > 0;
  }

  save() {
    // Strip non-IP characters from IP value before validation/save
    if (this.type === 'whitelistipaddress' && this.value) {
      this.value = this.value.replace(/[^0-9.]/g, '');
    }

    if (this.type === 'restrictemail' && this.value) {
      this.value = this.value.trim();
    }

    // Validate input before save
    this.validateInput();

    // If validation error exists, prevent save
    if (this.hasValidationError()) {
      return;
    }

     if (
    this.type === 'whitelistipaddress' &&
    !this.IPV4_REGEX.test(this.value)
  ) {
    this.inputError = 'Please enter a valid IPv4 address.';
    return;
  }

    // Validate range end if provided
    if (this.type === 'whitelistipaddress' && this.rangeEnd?.trim()) {
      this.rangeEnd = this.rangeEnd.replace(/[^0-9.]/g, '');
      if (!this.IPV4_REGEX.test(this.rangeEnd)) {
        this.rangeEndError = 'Please enter a valid IPv4 address.';
        return;
      }
    }

    // Validation
    if (this.type === "restrictbinrange") {
      if (!this.validateBinRange()) {
        return;
      }
      if (!this.binStatus) {
        this.onSave.emit({ status: false, message: "Please select a status." });
        return;
      }

    } else if (this.type === 'restrictmobilenumber' && !this.getDialCode()) {
      this.onSave.emit({ status: false, message: "Please select a country code." });
      return;
    } else if (this.type === 'allowed_currencies') {
      if (!this.selectedCurrencies.length) {
        this.onSave.emit({ status: false, message: "Please select at least one currency." });
        return;
      }
    } else if (!this.value) {
      this.onSave.emit({ status: false, message: "Please enter a value." });
      return;
    }

    this.isSaving = true;

    this.customer = {
      _id: this.id() ?? "",
      monitoring: {
        whitelistipaddress: [],
        restrictusercountry: [],
        restrictissuercountry: [],
        restrictbinrange: [],
        restrictcard: [],
        restrictemail: [],
        restrictdomain: [],
        restrictmobilenumber: [],
        restrictupi: [],
        allowed_currencies: [],
      },
    };

    this.apiService.get("/merchant/velocity/byid/" + this.id()).subscribe({
      next: (merchant: any) => {

        // Determine which monitoring field to use based on isPayout
        const monitoringField = this.isPayout() ? 'payout_monitoring' : 'monitoring';

        // Initialize monitoring structure if it doesn't exist
        if (!merchant.data?.[monitoringField]) {
          merchant.data[monitoringField] = {
            whitelistipaddress: [],
            restrictusercountry: [],
            restrictissuercountry: [],
            restrictbinrange: [],
            restrictcard: [],
            restrictemail: [],
            restrictdomain: [],
            restrictmobilenumber: [],
            restrictupi: [],
          };
        }

        this.customer.monitoring = merchant.data[monitoringField];

        // Ensure the monitoring list exists
        if (!this.customer.monitoring[this.type as keyof typeof this.customer.monitoring]) {
          this.customer.monitoring[this.type as keyof typeof this.customer.monitoring] = [];
        }

        const monitoringList = this.customer.monitoring[this.type as keyof typeof this.customer.monitoring];

        if (this.type === "restrictbinrange") {
          // Get the status value:
          // true → 'active'/Allow, false → 'blocked'/Block, 'inactive' → inactive
          // Stored in monitoring as boolean (true/false) or 'inactive' string
          const rawStatus = this.binStatus?.id;
          const statusValue = rawStatus === 'inactive' ? 'inactive' : (rawStatus === true);

          // Get the values from the new select components
          const binCardType = this.binCardType ?
            (typeof this.binCardType === 'object' ? this.binCardType.id : this.binCardType) : '';

          const binSchema = this.binSchema ?
            (typeof this.binSchema === 'object' ? this.binSchema.id : this.binSchema) : '';

          const binType = this.binType ?
            (typeof this.binType === 'object' ? this.binType.id : this.binType) : '';

          const newRange = {
            from: this.binFrom,
            to: this.binTo,
            status: statusValue,
            cardType: binCardType || null,
            scheme: binSchema || null,
            type: binType || null,
            description: this.binDescription,
            dynamic_descriptor_support_bin: this.binDynamicDescriptorSupport
          };

          // No BIN may be configured twice for this merchant — as a single entry
          // or as part of a range. In edit mode the rule's own span is skipped so
          // it never conflicts with itself. The server enforces this too.
          //
          // Only merchants with "Use New BIN Config" enabled are subject to this;
          // legacy merchants keep the previous duplicate-'from' behaviour below.
          if (merchant.data?.use_new_bin_config === true) {
            const overlapError = this.findBinOverlapError(monitoringList as any[]);
            if (overlapError) {
              this.isSaving = false;
              this.onSave.emit({ status: false, message: overlapError });
              return;
            }
          }

          if (this.isEditMode()) {
            // Edit mode: replace the existing entry matched by original 'from' value.
            // This avoids the pagination-index bug — 'from' values are unique per merchant.
            const originalFrom = String(this.editData()?.from ?? this.binFrom);
            const targetIndex = (monitoringList as any[]).findIndex(
              (item: any) => String(item.from) === originalFrom
            );
            if (targetIndex >= 0) {
              (monitoringList as any[])[targetIndex] = newRange;
            } else if (this.originalIndex >= 0 && this.originalIndex < (monitoringList as any[]).length) {
              // Fallback to index if 'from' match fails
              (monitoringList as any[])[this.originalIndex] = newRange;
            } else {
              (monitoringList as any[]).push(newRange);
            }
          } else {
            // Add mode. With the new BIN config the overlap check above already
            // rejected any configured BIN, an exact duplicate 'from' included;
            // legacy merchants still get this duplicate-'from' check.
            const exists = (monitoringList as any[]).some(item =>
              item.from === this.binFrom
            );

            if (exists) {
              this.isSaving = false;
              this.onSave.emit({ status: false, message: "A rule with this BIN 'From' value already exists." });
              return;
            }

            (monitoringList as any[]).push(newRange);
          }
        } else if (this.type === "allowed_currencies") {
          const currencyList = monitoringList as { value: string }[];
          const selectedCodes = this.selectedCurrencies.map((currency) => String(currency.id));

          if (this.isEditMode() && this.originalIndex >= 0) {
            // Edit replaces the single entry; it may not collide with another configured currency
            const newCode = selectedCodes[0];
            const duplicate = currencyList.some(
              (item, idx) => idx !== this.originalIndex && item.value === newCode
            );
            if (duplicate) {
              this.isSaving = false;
              this.onSave.emit({ status: false, message: "This currency already exists." });
              return;
            }
            if (this.originalIndex < currencyList.length) {
              currencyList[this.originalIndex] = { value: newCode };
            }
          } else {
            const existingCodes = new Set(currencyList.map((item) => item.value));
            const newCodes = selectedCodes.filter((code) => !existingCodes.has(code));
            if (!newCodes.length) {
              this.isSaving = false;
              this.onSave.emit({ status: false, message: "The selected currencies already exist." });
              return;
            }
            newCodes.forEach((code) => currencyList.push({ value: code }));
          }
        } else if (this.type && this.value) {
          // Check if in edit mode
          if (this.isEditMode() && this.originalIndex >= 0) {
            // Update existing rule at the original index
            if (this.originalIndex < (monitoringList as any[]).length) {
              if (this.type === 'whitelistipaddress') {
                const status = this.ipStatus?.id || 'Active';
                const entry: any = { value: this.value, status };
                if (this.rangeEnd?.trim()) {
                  entry.range_end = this.rangeEnd.trim();
                }
                (monitoringList as any[])[this.originalIndex] = entry;
              } else {
                // For mobile number rules, prepend the dial code (e.g. "+91 9876543210")
                const savedValue = this.type === 'restrictmobilenumber' && this.getDialCode()
                  ? `${this.getDialCode()} ${this.value}`
                  : this.value;
                (monitoringList as any[])[this.originalIndex] = { value: savedValue };
              }
            }
          } else {
            if (this.type === 'whitelistipaddress') {
              // Add mode - reject IPs/ranges that overlap an existing IP range
              const newStart = this.ipToNumber(this.value.trim());
              const newEnd = this.rangeEnd?.trim() ? this.ipToNumber(this.rangeEnd.trim()) : newStart;

              const overlapsExistingRange = (monitoringList as any[]).some((item: any) => {
                if (!item?.value || !this.IPV4_REGEX.test(item.value)) {
                  return false;
                }
                const existingStart = this.ipToNumber(item.value);
                const existingEnd = item.range_end && this.IPV4_REGEX.test(item.range_end)
                  ? this.ipToNumber(item.range_end)
                  : existingStart;
                // Overlap when the ranges intersect at any point (inclusive bounds)
                return newStart <= existingEnd && newEnd >= existingStart;
              });

              if (overlapsExistingRange) {
                this.isSaving = false;
                this.onSave.emit({ status: false, message: this.OVERLAP_ERROR });
                return;
              }
            } else {
              // Add mode - check for duplicates.
              // For country types, compare in a normalized way (ISO code) so a legacy entry stored
              // as a full name (e.g. "India") still blocks adding the same country as ISO (e.g. "IN").
              const isCountryType =
                this.type === 'restrictusercountry' || this.type === 'restrictissuercountry';
              // For mobile number rules, build the full value with dial code for comparison
              const mobileFullValue = this.type === 'restrictmobilenumber' && this.getDialCode()
                ? `${this.getDialCode()} ${this.value}`
                : this.value;
              const normalizedValue = mobileFullValue.trim().toLowerCase();
              const exists = (monitoringList as any[]).some(item =>
                isCountryType
                  ? countryToIso(item.value) === this.value
                  : (item.value?.trim()?.toLowerCase() === normalizedValue)
              );

              if (exists) {
                this.clearInputs(); // Clear inputs on duplicate error
                this.onSave.emit({ status: false, message: "This value already exists." });
                return;
              }
            }

            if (this.type === 'whitelistipaddress') {
              const status = this.ipStatus?.id || 'Active';
              const entry: any = { value: this.value, status };
              if (this.rangeEnd?.trim()) {
                entry.range_end = this.rangeEnd.trim();
              }
              (monitoringList as any[]).push(entry);
            } else {
              // For mobile number rules, prepend the dial code (e.g. "+91 9876543210")
              const savedValue = this.type === 'restrictmobilenumber' && this.getDialCode()
                ? `${this.getDialCode()} ${this.value}`
                : this.value;
              (monitoringList as any[]).push({ value: savedValue.trim() });
            }
          }
        }

        // Country Master — persist selected countries alongside Block Mobile Number rules.
        // Stored as ISO codes in monitoring.countrymaster (merged into the same monitoring object).
        // Pay-In only, matching the card dropdown and the modal field visibility.
        if (this.type === "restrictmobilenumber" && !this.isPayout()) {
          (this.customer.monitoring as any).countrymaster = this.selectedCountryMaster.map(
            (country) => country.id
          );
        }

        this.createRules();
      },
      error: (err: any) => {
        console.error("API error:", err);
        this.isSaving = false;
        this.clearInputs(); // Clear inputs on fetch error

      },
    });
  }

  createRules() {
    // Determine which monitoring field to use based on isPayout
    const monitoringField = this.isPayout() ? 'payout_monitoring' : 'monitoring';
    let updateData: any = {
      _id: this.id(),
      [monitoringField]: this.customer.monitoring,
    };

    // Only add updatedata for restrictbinrange type
    if (this.type === "restrictbinrange") {
      updateData.updatedata = this.buildBinRangeObject();
    }

    const successMessage = this.isEditMode() ? "Rule updated successfully" : "Rule added successfully";
    const errorMessage = this.isEditMode() ? "Error updating rule" : "Error adding rule";
    
    this.apiService
      .post("/base/create", { model: "merchant", data: updateData })
      .subscribe({
        next: (res: any) => {
          // Check for successful response — only treat as success when status is explicitly true
          if (res.status === true) {
            this.isSaving = false;
            this.clearInputs(); // Clear inputs after successful save
            this.onSave.emit({ status: true, message: successMessage });

            this.closeModal();
          } else {
            this.isSaving = false;
            this.clearInputs(); // Clear inputs on save error
            this.onSave.emit({ status: false, message: res.message || errorMessage });
          }
        },
        error: (err: any) => {
          console.error("Error saving rule:", err);
          this.isSaving = false;
          this.clearInputs(); // Clear inputs on API error
          const apiErrorMessage = err?.error?.message || err?.message || `${errorMessage}. Please try again.`;
          this.onSave.emit({ status: false, message: apiErrorMessage });
        },
      });
  }



  onCountryChange(event: any) {
    // Save the ISO country code (e.g. "IN" for India) instead of the full country name
    if (event && typeof event === 'object' && event.id) {
      this.value = event.id;
    } else if (typeof event === 'string') {
      this.value = event;
    }
  }

  /**
   * Handle country selection for the mobile number rule.
   * vms-select only emits `{ id, itemName }` in single-select mode, so re-resolve
   * the full option from countryListWithFlags to keep the dialCode available.
   */
  onMobileCountryChange(event: any): void {
    if (event && typeof event === 'object' && event.id) {
      const fullOption = this.countryListWithFlags.find(
        (c) => String(c.id) === String(event.id)
      );
      this.selectedMobileCountry = fullOption ?? event;
    }
    // Re-validate so a stale "Please select a country code" error clears
    // when the user picks a country after typing the number.
    this.validateInput();
  }

  /**
   * Resolve the dial code of the selected mobile country.
   * Falls back to a lookup by id in case the stored selection only
   * carries `{ id, itemName }` (vms-select strips extra fields in single-select mode).
   */
  private getDialCode(): string {
    if (this.selectedMobileCountry?.dialCode) {
      return this.selectedMobileCountry.dialCode;
    }
    return this.countryListWithFlags.find(
      (c) => String(c.id) === String(this.selectedMobileCountry?.id)
    )?.dialCode || "";
  }

  /**
   * Load the merchant's saved Country Master list (monitoring.countrymaster)
   * and map the stored ISO codes back to dropdown options.
   * Country Master is Pay-In only, so this is skipped for other rule types and payout.
   */
  private loadCountryMaster(): void {
    const merchantId = this.id();
    if (!merchantId || this.type !== "restrictmobilenumber" || this.isPayout()) return;

    this.apiService.get("/merchant/velocity/byid/" + merchantId).subscribe({
      next: (res: any) => {
        const codes: string[] = res?.data?.monitoring?.countrymaster || [];
        this.selectedCountryMaster = codes
          .map((code) => findCountry(code))
          .filter((country): country is { id: string; itemName: string } => !!country);
      },
      error: () => {
        // Leave selection empty on load error
      },
    });
  }

  /**
   * Load the currency master (same source as Base Currency in acquirer basic information)
   * and the merchant's already-configured currencies, so those are not offered again.
   * In edit mode the entry being edited stays selectable.
   */
  private loadCurrencyOptions(): void {
    const merchantId = this.id();
    if (!merchantId || this.type !== "allowed_currencies") return;

    forkJoin({
      master: this.backendService.listData({ model: "currencies", fields: ["code", "name"] }),
      merchant: this.apiService.get<{ monitoring?: Record<string, { value: string }[]>; payout_monitoring?: Record<string, { value: string }[]> }>(
        "/merchant/velocity/byid/" + merchantId
      ),
    }).subscribe({
      next: ({ master, merchant }) => {
        const payload = (master as { data?: unknown } | null)?.data ?? master;
        const items = (payload as { items?: unknown } | null)?.items;
        const currencies = Array.isArray(items) ? (items as { code: string; name: string }[]) : [];

        const monitoringField = this.isPayout() ? "payout_monitoring" : "monitoring";
        const configured = (merchant?.data?.[monitoringField]?.["allowed_currencies"] ?? []).map((item) => item.value);
        const editingCode = this.isEditMode() ? String(this.editData()?.name ?? "") : "";

        this.currencyOptions = currencies
          .filter((currency) => !configured.includes(currency.code) || currency.code === editingCode)
          .map((currency) => ({ id: currency.code, itemName: `${currency.name} (${currency.code})` }));

        // Replace the placeholder label (plain code) of the edited entry with the full label
        this.selectedCurrencies = this.selectedCurrencies.map(
          (selected) => this.currencyOptions.find((option) => option.id === selected.id) ?? selected
        );
      },
      error: () => {
        // Leave options empty on load error
      },
    });
  }

  /**
   * vms-select emits an array in multi-select mode (add) and a single option in edit mode.
   */
  onCurrencyChange(event: VmsSelectOption | VmsSelectOption[] | null): void {
    if (Array.isArray(event)) {
      this.selectedCurrencies = event;
    } else {
      this.selectedCurrencies = event ? [event] : [];
    }
  }

  /**
   * Track Country Master selections made in the modal.
   */
  onCountryMasterChange(event: any): void {
    this.selectedCountryMaster = (event || []).filter(
      (item: any) => !!item?.id
    );
  }

  /**
   * Check the BIN span being saved against every BIN already configured for this
   * merchant. Returns the message for the first conflict, or "" when the span is free.
   *
   * The message names the kind of rule that already occupies the BIN: an existing
   * range (from !== to) or an existing single BIN entry.
   */
  private findBinOverlapError(existingRanges: any[]): string {
    const from = Number(this.binFrom);
    const to = Number(this.binTo);

    if (!Number.isFinite(from) || !Number.isFinite(to)) {
      return "";
    }

    // In edit mode the entry being replaced is matched by its original 'from',
    // exactly as the save below does, so it is not treated as a conflict.
    const originalFrom = this.isEditMode()
      ? String(this.editData()?.from ?? "")
      : null;

    for (const item of existingRanges || []) {
      if (originalFrom !== null && String(item.from) === originalFrom) {
        continue;
      }

      const itemFrom = Number(item.from);
      const itemTo = Number(item.to);
      if (!Number.isFinite(itemFrom) || !Number.isFinite(itemTo)) {
        continue;
      }

      // Inclusive overlap, across BIN lengths — any card matching both spans is a conflict.
      if (binSpansOverlap(from, to, itemFrom, itemTo)) {
        return itemFrom === itemTo
          ? this.BIN_OVERLAP_SINGLE_ERROR
          : this.BIN_OVERLAP_RANGE_ERROR;
      }
    }

    return "";
  }

  private buildBinRangeObject() {
    const cardType = this.binCardType && typeof this.binCardType === 'object'
      ? this.binCardType.id
      : this.binCardType || '';

    const scheme = this.binSchema && typeof this.binSchema === 'object'
      ? this.binSchema.id
      : this.binSchema || '';

    const type = this.binType && typeof this.binType === 'object'
      ? this.binType.id
      : this.binType || '';

    // Resolve status: 'inactive' string → 'inactive', true → true (Allow), anything else → false (Block)
    const rawStatus = this.binStatus?.id;
    const resolvedStatus = rawStatus === 'inactive' ? 'inactive' : (rawStatus === true);

    return {
      from: this.binFrom,
      to: this.binTo,
      status: resolvedStatus,
      cardType: cardType || null,
      scheme: scheme || null,
      type: type || null,
      description: this.binDescription || '',
      dynamic_descriptor_support_bin: this.binDynamicDescriptorSupport,
    };
  }

  // Returns true when the submit button should be disabled
  get isSubmitDisabled(): boolean {

  if (this.type === 'restrictbinrange') {
    return (
      !this.binFrom?.trim() ||
      !this.binTo?.trim() ||
      !!this.binFromError ||
      !!this.binToError
    );
  }

  if (
    this.type === 'restrictusercountry' ||
    this.type === 'restrictissuercountry'
  ) {
    return !this.value?.trim();
  }

  if (this.type === 'whitelistipaddress') {
    return (
      !this.value?.trim() ||
      !!this.inputError ||
      !!this.rangeEndError
    );
  }

  if (this.type === 'allowed_currencies') {
    return !this.selectedCurrencies.length;
  }

  return (
    !this.value?.trim() ||
    !!this.inputError
  );
}

  // Handle bulk upload completion
  onBulkUploadComplete(event: any): void {
    if (event.status === true) {
      this.onSave.emit({ status: true, message: event.message });
      this.closeModal();
    } else {
      this.onSave.emit({ status: false, message: event.message });
    }
  }

}

