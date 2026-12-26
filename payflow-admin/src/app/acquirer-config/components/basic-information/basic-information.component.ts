import {
  Component,
  Input,
  OnInit,
  OnChanges,
  SimpleChanges,
  ChangeDetectorRef,
  inject,
  input
} from "@angular/core";
import { VmsInputComponent } from "../../../shared/components/forms-components/vms-input/vms-input.component";
import {
  VmsSelectComponent,
  VmsSelectOption,
} from "../../../shared/components/forms-components/vms-select/vms-select.component";
import { VmsCheckboxComponent } from "../../../shared/components/forms-components/vms-checkbox/vms-checkbox.component";

import { FormsModule } from "@angular/forms";

@Component({
  selector: "app-basic-information",
  imports: [
    FormsModule,
    VmsInputComponent,
    VmsSelectComponent,
    VmsCheckboxComponent
],
  templateUrl: "./basic-information.component.html",
  styleUrl: "./basic-information.component.scss",
})
export class BasicInformationComponent implements OnInit, OnChanges {
  selected = '';
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  @Input() customer: {
    code: string;
    name: string;
    type: string;
    basecurrency: string;
    allowedcurrency: string[];
    maxDowntimeCount: number;

    services: {
      creditcards: { selected: boolean };
      debitcards: { selected: boolean };
      upis: { selected: boolean };
      wallets: { selected: boolean };
      banks: { selected: boolean };
      neft: { selected: boolean };   // Added for payout
      imps: { selected: boolean };   // Added for payout
      rtgs: { selected: boolean };   // Added for payout
      [key: string]: { selected: boolean; methods?: { [key: string]: unknown } };
    };
    status: boolean | null;
    pay_type: string;
    status_mapping?: unknown[];
    [key: string]: unknown;
  } | null = null;
  readonly currencyList = input<{
    code: string;
    name: string;
}[]>([]);
  readonly integrationData = input<{
    integrationinfo: Record<string, unknown>;
    intergrationkeys: string[];
    payoutintegrationinfo: Record<string, unknown>;
    payoutintegrationkeys: string[];
}>({
    integrationinfo: {},
    intergrationkeys: [],
    payoutintegrationinfo: {},
    payoutintegrationkeys: [],
});

  payoutIntegrationTypeOptions: VmsSelectOption[] = [
    { id: "api", itemName: "API" },
    { id: "sftp", itemName: "SFTP" },
    { id: "web_service", itemName: "Web Service" },
  ];
  integrationTypeOptions: VmsSelectOption[] = [
    { id: "api", itemName: "API" },
    { id: "redirect", itemName: "Redirect" },
    { id: "web_service", itemName: "Web Service" },
  ];
  statusOptions: VmsSelectOption[] = [];
  currencyOptions: VmsSelectOption[] = [];

  payTypeOptions: VmsSelectOption[] = [
    { id: "pay_in", itemName: "Pay-In" },
    { id: "pay_out", itemName: "Pay-Out" },
  ];

  private readonly cdr: ChangeDetectorRef = inject(ChangeDetectorRef);

  // Computed properties for integration options
  get currentIntegrationTypeOptions(): VmsSelectOption[] {
    const integrationData = this.integrationData();
    if (
      integrationData?.integrationinfo &&
      integrationData?.intergrationkeys
    ) {
      return integrationData.intergrationkeys.map((key) => ({
        id: key,
        itemName:
          (this.integrationData().integrationinfo[key] as { title?: string })
            ?.title || key, // NOSONAR
      }));
    }
    return this.integrationTypeOptions; // fallback to static options
  }

  get currentPayoutIntegrationTypeOptions(): VmsSelectOption[] {
    const integrationData = this.integrationData();
    if (
      integrationData?.payoutintegrationinfo &&
      integrationData?.payoutintegrationkeys
    ) {
      return integrationData.payoutintegrationkeys.map((key) => ({
        id: key,
        itemName:
          (
            this.integrationData().payoutintegrationinfo[key] as {
              title?: string;
            }
          )?.title || key, // NOSONAR
      }));
    }
    return this.payoutIntegrationTypeOptions; // fallback to static options
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes["customer"]?.currentValue) {
      this.initializeFormFields();
      // Trigger change detection to update the status binding
      this.cdr.detectChanges();
    }

    if (changes["currencyList"]?.currentValue) {
      this.updateCurrencyOptions();
    }
  }

  ngOnInit(): void {
    // Initialize currency options if currency list is available
    this.updateCurrencyOptions();
    this.updateStatusOptions();
    // Initialize customer object if it doesn't exist
    if (!this.customer) { // NOSONAR
      this.customer = {
        code: "",
        name: "",
        status: true, // true = Active
        pay_type: "pay_in",
        basecurrency: "INR",
        type: "",
        allowedcurrency: [],
        maxDowntimeCount: 5,
        status_mapping: [],
        services: {
          creditcards: { selected: false },
          debitcards: { selected: false },
          upis: { selected: false },
          wallets: { selected: false },
          banks: { selected: false },
          neft: { selected: false },
          imps: { selected: false },
          rtgs: { selected: false },
        },
      };
    }

    // Initialize services structure if it doesn't exist
    if (!this.customer?.services) {
      this.customer.services = {
        creditcards: { selected: false },
        debitcards: { selected: false },
        upis: { selected: false },
        wallets: { selected: false },
        banks: { selected: false },
        neft: { selected: false },
        imps: { selected: false },
        rtgs: { selected: false },
      };
    }

    // Initialize form fields if customer data is already available
    this.initializeFormFields();
  }

  private initializeFormFields(): void {
    if (!this.customer) {
      console.warn("No customer data provided to BasicInformationComponent");
      return;
    }



    // Initialize customer properties with default values if they don't exist
    this.customer.code = this.customer.code || "";
    this.customer.name = this.customer.name || "";
    // Keep the status as boolean/null - don't convert
    if (this.customer.status === undefined) {
      this.customer.status = true; // Default to active
    }

    // Normalize pay_type to always be a string
    if (this.customer.pay_type) {
      if (typeof this.customer.pay_type === 'object' && 'id' in this.customer.pay_type) {
        this.customer.pay_type = (this.customer.pay_type as { id: string }).id;
      } else if (typeof this.customer.pay_type !== 'string') {
        this.customer.pay_type = "pay_in";
      }
    } else {
      this.customer.pay_type = "pay_in";
    }

    // Normalize basecurrency to always be a string (vms-select may hand back
    // an { id, itemName } object; the backend schema expects a plain String).
    if (this.customer.basecurrency && typeof this.customer.basecurrency === 'object' && 'id' in this.customer.basecurrency) {
      this.customer.basecurrency = (this.customer.basecurrency as { id: string }).id;
    }
    this.customer.basecurrency = this.customer.basecurrency || "INR";
    this.customer.type = this.customer.type || "";
    this.customer.maxDowntimeCount = this.customer.maxDowntimeCount ?? 5;
    this.customer.status_mapping = this.customer.status_mapping || [];

    // Ensure all expected service keys exist (helps when parent data lacks new payout keys)
    const expectedServices = [
      "creditcards",
      "debitcards",
      "upis",
      "wallets",
      "banks",
      "neft",
      "imps",
      "rtgs",
    ];

    if (!this.customer.services) {
      this.customer.services = {
        creditcards: { selected: false },
        debitcards: { selected: false },
        upis: { selected: false },
        wallets: { selected: false },
        banks: { selected: false },
        neft: { selected: false },
        imps: { selected: false },
        rtgs: { selected: false },
      };
    }

    expectedServices.forEach((key) => {
      if (!Object.hasOwn(this.customer!.services, key)) {
        this.customer!.services[key] = { selected: false };
      }
    });
  }

  private updateCurrencyOptions(): void {
    const currencyList = this.currencyList();
    if (currencyList?.length > 0) {
      this.currencyOptions = currencyList.map((currency) => ({
        id: currency.code,
        itemName: `${currency.name} (${currency.code})`,
      }));
    } else {
      // Fallback to default currencies if no list is provided
      this.currencyOptions = [
        { id: "INR", itemName: "Indian Rupee (INR)" },
        { id: "USD", itemName: "US Dollar (USD)" },
        { id: "EUR", itemName: "Euro (EUR)" },
      ];
    }
  }

  private updateStatusOptions(): void {
    // Static status options with string IDs
    this.statusOptions = [
      { id: "active", itemName: "Active" },
      { id: "inactive", itemName: "InActive" },
      { id: "suspended", itemName: "Suspended" },
    ];
  }

  // Methods to get dynamic integration options
  getIntegrationTypeOptions(): VmsSelectOption[] { // NOSONAR
    const integrationData = this.integrationData();
    if (
      integrationData?.integrationinfo &&
      integrationData?.intergrationkeys
    ) {
      return integrationData.intergrationkeys.map((key) => ({
        id: key,
        itemName:
          (this.integrationData().integrationinfo[key] as { title?: string })
            ?.title || key, // NOSONAR
      }));
    }
    return this.integrationTypeOptions; // fallback to static options
  }

  getPayoutIntegrationTypeOptions(): VmsSelectOption[] { // NOSONAR
    const integrationData = this.integrationData();
    if (
      integrationData?.payoutintegrationinfo &&
      integrationData?.payoutintegrationkeys
    ) {
      return integrationData.payoutintegrationkeys.map((key) => ({
        id: key,
        itemName:
          (
            this.integrationData().payoutintegrationinfo[key] as {
              title?: string;
            }
          )?.title || key, // NOSONAR
      }));
    }
    return this.payoutIntegrationTypeOptions; // fallback to static options
  }

  // Event handlers
  onPayTypeModelChange(value: { id: string; itemName: string } | string) {
    if (!this.customer) return;

    // Extract the actual value - it might be an object with id property
    let actualValue: string;
    if (typeof value === "object" && value !== null) {
      actualValue = value?.id || "pay_in";
    } else {
      actualValue = value || "pay_in";
    }

    // Update the customer.pay_type with the correct string value
    this.customer.pay_type = actualValue;

    // Reset integration type when pay type changes
    this.customer.type = "";

    // Clear status mapping when pay type changes
    if (this.customer?.status_mapping) {
      this.customer.status_mapping = [];
    }

    // Clear services that are not available for the selected pay_type
    if (this.customer?.services) {
      if (actualValue === 'pay_out') {
        // Clear services not available in payout (only keep UPI and Net Banking)
        this.customer.services.creditcards.selected = false;
        this.customer.services.debitcards.selected = false;
        this.customer.services.wallets.selected = false;
      }
      // When switching to pay_in, keep all service selections as they are
    }

    // Trigger change detection
    this.cdr.detectChanges();
  }

  // Handles the vms-select emitting { id, itemName } on selection.
  // Base currency must always be persisted as a plain string (schema: String),
  // otherwise the object is sent to the backend and Mongoose's cast to String
  // throws a CastError, surfacing as a 500 on create for any non-default value.
  onCurrencyModelChange(value: { id: string; itemName: string } | string): void {
    if (!this.customer) return;

    let actualValue: string;
    if (typeof value === "object" && value !== null) {
      // `value` is already narrowed to a non-null object here, so use
      // direct property access instead of optional chaining.
      actualValue = value.id || "INR";
    } else {
      actualValue = value || "INR";
    }

    this.customer.basecurrency = actualValue;
    this.cdr.detectChanges();
  }

  // Helper method to check pay_type value (handles both string and object)
  isPayType(type: 'pay_in' | 'pay_out'): boolean {
    if (!this.customer?.pay_type) return false;

    const payType = this.customer.pay_type;

    // Handle string comparison
    if (typeof payType === 'string') {
      return payType === type;
    }

    // Handle object comparison
    if (typeof payType === 'object' && payType !== null && 'id' in payType) {
      return (payType as { id: string }).id === type;
    }

    return false;
  }

  checkstatus() {
    if (!this.customer) return;

    this.customer.status_mapping = [];

    if (this.customer.type) {
      let typeValue = this.customer.type;
      if (typeof typeValue === 'object' && typeValue !== null && 'id' in typeValue) {
        typeValue = (typeValue as { id: string }).id;
      }

      let statusCodes: { code: string; desc: string }[] = [];

      const integrationData = this.integrationData();
      if (
        this.customer.pay_type === "pay_in" && // NOSONAR
        integrationData.integrationinfo && // NOSONAR
        integrationData.integrationinfo[typeValue] // NOSONAR
      ) {
        const integrationInfo = integrationData.integrationinfo[
          typeValue
        ] as { statusCodes?: { code: string; desc: string }[] };
        statusCodes = integrationInfo?.statusCodes || [];
      } else if (
        this.customer.pay_type === "pay_out" && // NOSONAR
        integrationData.payoutintegrationinfo && // NOSONAR
        integrationData.payoutintegrationinfo[typeValue] // NOSONAR
      ) {
        const payoutIntegrationInfo = integrationData
          .payoutintegrationinfo[typeValue] as {
            statusCodes?: { code: string; desc: string }[]; // NOSONAR
          };
        statusCodes = payoutIntegrationInfo?.statusCodes || []; // NOSONAR
      }

      statusCodes.forEach((codes) => {
        if (this.customer?.status_mapping) {
          this.customer.status_mapping.push({
            code: "",
            aqcode: codes.code,
            trncode: "",
            desc: codes.desc,
          });
        }
      });

      this.cdr.detectChanges();
    }
  }

  // Service validation methods
  onServiceChange(serviceType: string, isChecked: boolean) {
    if (this.customer?.services?.[serviceType]) {
      this.customer.services[serviceType].selected = isChecked;
    }
  }

  hasSelectedServices(): boolean {
    if (!this.customer?.services) return false;

    const services = this.customer.services;

    // Check services based on pay_type
    if (this.isPayType('pay_out')) {
      // For payout, check UPI, NEFT, IMPS, RTGS
      return (
        services.upis?.selected === true ||
        services.neft?.selected === true ||
        services.imps?.selected === true ||
        services.rtgs?.selected === true
      );
    } else {
      // Check all services for pay_in
      return Object.keys(services).some(
        (serviceKey) => services[serviceKey]?.selected === true
      );
    }
  }

  getSelectedServices(): string[] {
    if (!this.customer?.services) return [];

    const services = this.customer.services;
    const serviceNames: { [key: string]: string } = {
      creditcards: 'Credit Cards',
      debitcards: 'Debit Cards',
      upis: 'UPI',
      wallets: 'Wallets',
      banks: 'Net Banking',
      neft: 'NEFT',
      imps: 'IMPS',
      rtgs: 'RTGS'
    };

    // Filter services based on pay_type
    let allowedServices: string[];
    if (this.isPayType('pay_out')) {
      // Only UPI, NEFT, IMPS, RTGS for payout
      allowedServices = ['upis', 'neft', 'imps', 'rtgs'];
    } else {
      // All services for pay_in
      allowedServices = ['creditcards', 'debitcards', 'upis', 'wallets', 'banks'];
    }

    return Object.keys(services)
      .filter((serviceKey) =>
        allowedServices.includes(serviceKey) &&
        services[serviceKey]?.selected === true
      )
      .map((serviceKey) => serviceNames[serviceKey] || serviceKey);
  }

  onStatusChange(event: VmsSelectOption | null) {
    if (event?.id && this.customer) {
      if (event.id === "active") {
        this.customer.status = true;
      } else if (event.id === "suspended") {
        this.customer.status = false;
      } else if (event.id === "inactive") {
        this.customer.status = null;
      }
    }
    this.cdr.detectChanges();
  }

  /**
   * Get the current status option for the vms-select component
   * Maps boolean/null values to the corresponding VmsSelectOption
   */
  get currentStatusOption(): VmsSelectOption | null {
    // Ensure status options are initialized
    if (this.statusOptions.length === 0) {
      this.updateStatusOptions();
    }

    if (!this.customer) return null;

    let statusId: string;
    if (this.customer.status === true) {
      statusId = "active";
    } else if (this.customer.status === false) {
      statusId = "suspended";
    } else if (this.customer.status === null) {
      statusId = "inactive";
    } else {
      statusId = "active"; // default fallback
    }

    const selectedOption = this.statusOptions.find(option => option?.id === statusId) || null;
    return selectedOption;
  }
}
