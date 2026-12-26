import { ChangeDetectorRef, Component, inject, OnInit, Input, input, output } from "@angular/core";

import { ReactiveFormsModule } from "@angular/forms";
import { RouterModule, ActivatedRoute, Router } from "@angular/router";
import { VmsCardComponent } from "../../../shared/components/layout-components/vms-card/vms-card.component";
import { VmsTabsComponent } from "../../../shared/components/layout-components/vms-tabs/vms-tabs.component";
import { BasicInformationComponent } from "../basic-information/basic-information.component";
import { ServicesMappingComponent } from "../services-mapping/services-mapping.component";
import { BackendService } from "../../../shared/services/backend.service";
import { MopSettingsComponent } from "../mop-settings/mop-settings.component";
import { TdrComponent } from "../tdr/tdr.component";
import { TaxComponent } from "../tax/tax.component";
import { OtherComponent } from "../other/other.component";
import { VmsButtonComponent } from "../../../shared/components/forms-components/vms-button/vms-button.component";
import { CustomErrorService } from "../../../shared/services/custom-error.service";
import { StatusCodingMappingComponent } from "../status-coding-mapping/status-coding-mapping.component";
import { VmsSpinnerComponent } from "../../../shared/components/ui-components/vms-spinner/vms-spinner.component";
import { VmsToastComponent } from "../../../shared/components/notification-components/vms-toast/vms-toast.component";
import { Subject, takeUntil } from "rxjs";
import { SimpleAccessService } from "../../../shared/services/simpleaccess.service";

type ComponentMode = "create" | "view" | "edit";

interface IntegrationItem {
  id: string;
  title: string;
  [key: string]: unknown;
}

interface ServiceMethod {
  name: string;
  selected: boolean;
}

interface ServiceConfig {
  selected: boolean;
  methods?: { [key: string]: ServiceMethod };
  [key: string]: unknown;
}

interface CustomerData {
  code: string;
  name: string;
  type: string;
  basecurrency: string;
  allowedcurrency: string[];
  maxDowntimeCount: number;
  services: {
    creditcards: ServiceConfig;
    debitcards: ServiceConfig;
    upis: ServiceConfig;
    wallets: ServiceConfig;
    banks: ServiceConfig;
    neft: ServiceConfig;
    imps: ServiceConfig;
    rtgs: ServiceConfig;
    [key: string]: ServiceConfig;
  };
  tdr: unknown;
  tax: {
    gst: number;
    service_charge: number;
    pancard: string;
    tan_no: string;
    tds: number;
  };
  setupcost: number;
  maintenance_cost: number;
  rolling_reserve: number;
  rolling_reserve_type: string;
  rolling_reserve_days: number;
  refund_fees: number;
  chargeback_fees: number;
  settlement_cycle: number;
  week_start: string;
  week_days: number;
  mops: unknown[];
  credential: unknown[];
  status_mapping?: unknown[];
  status: boolean | null;
  pay_type: string;
  [key: string]: unknown;
}

@Component({
  selector: "app-edit-acquirer",
  imports: [
    ReactiveFormsModule,
    RouterModule,
    VmsCardComponent,
    VmsTabsComponent,
    BasicInformationComponent,
    ServicesMappingComponent,
    MopSettingsComponent,
    TdrComponent,
    TaxComponent,
    OtherComponent,
    VmsButtonComponent,
    StatusCodingMappingComponent,
    VmsSpinnerComponent,
    VmsToastComponent
],
  templateUrl: "./edit-acquirer.component.html",
  styleUrl: "./edit-acquirer.component.scss",
})
export class EditAcquirerComponent implements OnInit {
  readonly acquirerId = input<string>();
  readonly acquirerData = input<any>(); // Add this input to receive data from parent
  // TODO: Skipped for migration because:
  //  This input is used in a control flow expression (e.g. `@if` or `*ngIf`)
  //  and migrating would break narrowing currently.
  @Input() mode: ComponentMode = "create";
  readonly isModal = input(false); // Add this to know if it's in modal mode

  readonly onSave = output<any>(); //NOSONAR
  readonly onCancel = output<any>();//NOSONAR

  // Toast properties
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';

  activeTabIndex = 0;
  tabsList = [
    { label: "Basic Information" },
    { label: "Services Mapping" },
    { label: "MOP Settings" },
    { label: "TDR Settings" },
    { label: "Tax Settings" },
    { label: "Other Settings" },
    { label: "Status Coding Mapping" }
  ];
  customer: CustomerData | null = null;
  currencyList: { code: string; name: string; }[] = [];

  isViewMode = false;
  isLoading = false;
  statuscodes = [];

  // Integration data object for child components
  integrationData = {
    integrationinfo: {} as Record<string, IntegrationItem>,
    intergrationkeys: [] as string[],
    payoutintegrationinfo: {} as Record<string, IntegrationItem>,
    payoutintegrationkeys: [] as string[]
  };

  private readonly route: ActivatedRoute = inject(ActivatedRoute);
  private readonly router: Router = inject(Router);
  private readonly backendService = inject(BackendService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly customErrorService = inject(CustomErrorService);
  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  editAccess: boolean = false;

  ngOnInit(): void {

    this.backendService
      .listData({
        model: "currencies",
        fields: ["code", "name"],
      })
      .subscribe({
        next: (data: unknown) => {
          if (data && typeof data === 'object' && 'data' in data) {
            const nestedData = (data as { data: unknown }).data;
            if (nestedData && typeof nestedData === 'object' && 'items' in nestedData && Array.isArray((nestedData as { items: unknown[] }).items)) {
              this.currencyList = (nestedData as { items: { code: string; name: string; }[] }).items || [];
              return;
            }
          }

          if (data && typeof data === 'object' && 'items' in data && Array.isArray((data as { items: unknown[] }).items)) {
            this.currencyList = (data as { items: { code: string; name: string; }[] }).items || [];
          }
        },
        error: (error) => {
          console.error("Error fetching currency list:", error);
        },
      });
    this.backendService.listData({
      model: "status_codes",
      fields: ["code", "desc"]
    }).subscribe(data => {
      this.statuscodes = (data as any)?.data?.items ?? [];
    })

    const integrationInfo$ = this.backendService.getAcqIntegrationInfo();

    if (this.mode === 'create') {
      this.isViewMode = false;
      // For create mode, load integration info independently
      integrationInfo$.subscribe({
        next: (response: unknown) => {
          this.processIntegrationInfo(response);
          this.cdr.detectChanges();
        },
        error: (error) => {
          console.error("Error fetching acquirer integration info:", error);
        },
      });
      this.initializeEmptyCustomer();
    } else {
      // For edit mode, wait for integration info before loading the acquirer
      // so syncStatusMappingWithIntegrationConfig can run with full config data.
      integrationInfo$.subscribe({
        next: (response: unknown) => {
          this.processIntegrationInfo(response);
          this.loadAcquirer();
        },
        error: (error) => {
          console.error("Error fetching acquirer integration info:", error);
          // Still attempt to load the acquirer even if integration info fails
          this.loadAcquirer();
        },
      });
    }

    this.simpleAccessService.getData("Configurations", "Acquirer Configuration")
      .pipe(takeUntil(this.destroy$))
      .subscribe(data => {
        if (data?.access?.includes("Edit")) {
          this.editAccess = true;
        }
        this.cdr.detectChanges();
      });
  }

  private processIntegrationInfo(response: unknown): void {
    const result = response as { payin: Record<string, unknown>; payout: Record<string, unknown> };

    // Process payin integration info
    this.integrationData.integrationinfo = result.payin as Record<string, IntegrationItem>;
    const payinArray = Object.keys(this.integrationData.integrationinfo)
      .map(id => ({ ...this.integrationData.integrationinfo[id], id }))
      .sort((a, b) => a.title.localeCompare(b.title));

    // Rebuild sorted object
    this.integrationData.integrationinfo = payinArray.reduce((acc, item) => {
      acc[item.id] = item;
      return acc;
    }, {} as Record<string, IntegrationItem>);

    this.integrationData.intergrationkeys = Object.keys(this.integrationData.integrationinfo);

    // Process payout integration info
    this.integrationData.payoutintegrationinfo = result.payout as Record<string, IntegrationItem>;
    this.integrationData.payoutintegrationkeys = Object.keys(result.payout);
  }

  private loadAcquirer(): void {
    const acquirerId = this.acquirerId();
    if (!acquirerId) {
      return;
    }

    this.isLoading = true;
    this.backendService.loadAcquirer(acquirerId).subscribe({
      next: (data: any) => {
        if (
          data &&
          typeof data === "object" &&
          data !== null &&
          "config" in data
        ) {
          // Handle case where data has a config property (new acquirer)
          this.customer = {
            code: "",
            name: "",
            type: "",
            basecurrency: "INR",
            allowedcurrency: [],
            maxDowntimeCount: 5, // Default value
            services: data.config, // Use the config data which has methods populated
            tdr: {},
            tax: {
              gst: 0,
              service_charge: 0,
              pancard: "",
              tan_no: "",
              tds: 0,
            },
            setupcost: 0,
            maintenance_cost: 0,
            rolling_reserve: 0,
            rolling_reserve_type: "percent",
            rolling_reserve_days: 30,
            refund_fees: 0,
            chargeback_fees: 0,
            settlement_cycle: 1,
            week_start: "Mon",
            week_days: 5,
            mops: [],
            credential: [],
            status: data.status ?? true,
            pay_type: data.pay_type ?? "",
            // Copy status_mapping from DB data so edit mode shows saved mappings
            status_mapping: data.status_mapping ?? []
          };
        } else {
          // Handle direct customer data (existing acquirer)
          this.customer = data as CustomerData;

          // Initialize maxDowntimeCount if not present
          if (!this.customer.maxDowntimeCount) {
            this.customer.maxDowntimeCount = 5; // Default value
          }

          // Ensure services structure is properly initialized
          if (!this.customer.services) {
            this.customer.services = {
              creditcards: { selected: false },
              debitcards: { selected: false },
              upis: { selected: false },
              wallets: { selected: false },
              banks: { selected: false },
              neft: { selected: false },
              imps: { selected: false },
              rtgs: { selected: false }
            };
          } else {
            // Ensure all required service types exist
            const requiredServices = ['creditcards', 'debitcards', 'upis', 'wallets', 'banks', 'neft', 'imps', 'rtgs'];
            requiredServices.forEach(service => {
              if (!this.customer!.services[service]) {
                this.customer!.services[service] = { selected: false };
              }
            });
          }

          // Edit mode must show status_mapping exactly as saved in the DB.
          // Create mode handles auto-population via BasicInformationComponent.checkstatus().
          // Therefore, no syncStatusMappingWithIntegrationConfig() call here.
        }
        this.isLoading = false;
      },
      error: (error) => {
        console.error("Error loading acquirer:", error);
        this.initializeEmptyCustomer();
        this.isLoading = false;
      },
      complete: () => {
        this.cdr.detectChanges();
      }
    });
  }

  private initializeEmptyCustomer(): void {
    // First load default payment methods
    this.backendService.loadAcquirer(undefined).subscribe({
      next: (data: any) => {
        let defaultServices: CustomerData['services'] = {
          creditcards: { selected: false },
          debitcards: { selected: false },
          upis: { selected: false },
          wallets: { selected: false },
          banks: { selected: false },
          neft: { selected: false },
          imps: { selected: false },
          rtgs: { selected: false }
        };

        // If we get config data with methods, use it
        if (data && typeof data === "object" && "config" in data) {
          defaultServices = data.config;
          // Set all services to not selected initially for new acquirer
          Object.keys(defaultServices).forEach(service => {
            if (defaultServices[service]) {
              defaultServices[service].selected = false;
            }
          });
        }

        this.customer = {
          code: "",
          name: "",
          type: "",
          basecurrency: "INR",
          allowedcurrency: [],
          maxDowntimeCount: 5, // Default value
          services: defaultServices,
          tdr: {},
          tax: {
            gst: 0,
            service_charge: 0,
            pancard: "",
            tan_no: "",
            tds: 0,
          },
          setupcost: 0,
          maintenance_cost: 0,
          rolling_reserve: 0,
          rolling_reserve_type: "percent",
          rolling_reserve_days: 30,
          refund_fees: 0,
          chargeback_fees: 0,
          settlement_cycle: 1,
          week_start: "Mon",
          week_days: 5,
          mops: [],
          credential: [],
          status: true,
          pay_type: "pay_in",
        };
        this.cdr.detectChanges();
      },
      error: (error) => {
        console.error("Error loading default payment methods:", error);
        // Fallback to basic structure if API fails
        this.customer = {
          code: "",
          name: "",
          type: "",
          basecurrency: "INR",
          allowedcurrency: [],
          maxDowntimeCount: 5, // Default value
          services: {
            creditcards: { selected: false },
            debitcards: { selected: false },
            upis: { selected: false },
            wallets: { selected: false },
            banks: { selected: false },
            neft: { selected: false },
            imps: { selected: false },
            rtgs: { selected: false }
          },
          tdr: {},
          tax: {
            gst: 0,
            service_charge: 0,
            pancard: "",
            tan_no: "",
            tds: 0,
          },
          setupcost: 0,
          maintenance_cost: 0,
          rolling_reserve: 0,
          rolling_reserve_type: "percent",
          rolling_reserve_days: 30,
          refund_fees: 0,
          chargeback_fees: 0,
          settlement_cycle: 1,
          week_start: "Mon",
          week_days: 5,
          mops: [],
          credential: [],
          status: true,
          pay_type: "pay_in",
        };
        this.cdr.detectChanges();
      }
    });
  }

  // Validation method to check if form is ready to save
  isValidForSave(): boolean {
    if (!this.customer) return false;

    // Basic required fields
    const hasCode = !!(this.customer.code && this.customer.code.toString().trim());
    const hasName = !!(this.customer.name && this.customer.name.toString().trim());

    // Determine if integration type is required based on pay_type and available integration info
    let typeRequired = false;
    if (this.customer.pay_type === 'pay_in' && this.integrationData?.integrationinfo && Object.keys(this.integrationData.integrationinfo).length > 0) {
      typeRequired = true;
    } else if (this.customer.pay_type === 'pay_out' && this.integrationData?.payoutintegrationinfo && Object.keys(this.integrationData.payoutintegrationinfo).length > 0) {
      typeRequired = true;
    }

    const hasType = !typeRequired || (this.customer.type && this.customer.type.toString().trim() !== '');

    // Check that at least one allowed service is selected
    const servicesSelected = this.hasSelectedServices();

    return !!(hasCode && hasName && hasType && servicesSelected);
  }

  // Check if at least one service is selected
  hasSelectedServices(): boolean {
    if (!this.customer?.services) return false;

    const services = this.customer.services;
    
    // Check services based on pay_type
    if (this.customer.pay_type === 'pay_out') {
      // Check payout services: UPI, NEFT, IMPS, RTGS, Net Banking
      return (
        services.upis?.selected === true ||
        services.banks?.selected === true ||
        services['neft']?.selected === true ||
        services['imps']?.selected === true ||
        services['rtgs']?.selected === true
      );
    } else {
      // Check all services for pay_in
      return Object.keys(services).some(
        (serviceKey) => services[serviceKey]?.selected === true
      );
    }
  }

  // Save method - handles both create and update
  save(): void {
    if (!this.customer) {
      console.error("Cannot save: customer data is null");
      return;
    }
    // Validate required fields
    if (!this.isValidForSave()) {
      this.showErrorToast('Please fill all required fields and select at least one service.');
      return;
    }

    // Extract values from objects if needed (for selects that return objects)
    if (this.customer.status && typeof this.customer.status === 'object' && 'id' in this.customer.status) {
      const statusValue = (this.customer.status as { id: boolean | null }).id;
      this.customer.status = statusValue;
    }

    if (this.customer.type && typeof this.customer.type === 'object' && 'id' in this.customer.type) {
      this.customer.type = (this.customer.type as { id: string }).id;
    }
    // Base currency must be a plain string (backend schema: String). The
    // vms-select control can emit { id, itemName } on selection — unwrap it
    // here as a safety net so a non-INR currency never reaches the API as an
    // object (which previously caused a Mongoose CastError -> 500 on create).
    if (this.customer.basecurrency && typeof this.customer.basecurrency === 'object' && 'id' in this.customer.basecurrency) {
      this.customer.basecurrency = (this.customer.basecurrency as unknown as { id: string }).id;
    }
    // Extract settlement_cycle value from object
    if (this.customer.settlement_cycle && typeof this.customer.settlement_cycle === 'object' && 'id' in this.customer.settlement_cycle) {
      this.customer.settlement_cycle = (this.customer.settlement_cycle as { id: number }).id;
    }

    // Clean up services based on pay_type before saving
    if (this.customer.pay_type === 'pay_out') {
      // For payout, ensure only UPI and Net Banking are considered
      // Explicitly set non-payout services to false
      if (this.customer.services.creditcards) {
        this.customer.services.creditcards.selected = false;
      }
      if (this.customer.services.debitcards) {
        this.customer.services.debitcards.selected = false;
      }
      if (this.customer.services.wallets) {
        this.customer.services.wallets.selected = false;
      }
    }

    // Check status code mapping if it exists
    const statusMappingValid = this.checkStatusCodeMapping(this.customer.status_mapping);
    if (!statusMappingValid) { // NOSONAR
      this.showErrorToast('Status Code Mapping validation failed: Acquirer Status Code is mandatory and must be unique');
      return;
    }

    // Call the backend service
    if (this.mode === 'create') {
      this.backendService
        .create(this.customer, "acquirer")
        .subscribe({
          next: (res: any) => {
            if (res?.status) {
              this.showSuccessToast('Acquirer created successfully!');
              this.onSave.emit(res);
            } else {
              this.showErrorToast('Failed to create acquirer');
              this.onCancel.emit(res);
            }
          },
          error: (err) => {
            console.error("Error creating acquirer:", err);
            this.showErrorToast('An error occurred while creating acquirer');
            this.onCancel.emit(err);
          }
        });
    } else {
      // Update logic - implement when needed
      this.backendService
        .create(this.customer, "acquirer") // Using create for now since update doesn't exist
        .subscribe({
          next: (res: any) => {
            if (res?.status) {
              this.onSave.emit({ status: true, message: 'Acquirer updated successfully!' });
            } else {
              this.onSave.emit({ status: false, message: 'Failed to update acquirer' });
            }
          },
          error: (err) => {
            console.error("Error updating acquirer:", err);
            this.onSave.emit({ status: false, message: 'An error occurred while updating acquirer' });
            this.onCancel.emit(err);
          }
        });
    }
  }

  // Cancel method - navigate back to list
  cancel(): void {
    this.showInfoToast('Changes cancelled');
    this.onCancel.emit(undefined);
  }

  // Helper method to check status code mapping
  // Validates:
  // 1. Acquirer Status Code (aqcode) is mandatory
  // 2. No duplicate Acquirer Status Codes
  private checkStatusCodeMapping(statusArray: unknown[] | undefined): boolean {
    let statusCode = true;
    
    if (statusArray && statusArray.length > 0) {
      // Check for mandatory Acquirer Status Code fields
      for (const status of statusArray) {
        const mapping = status as { aqcode?: string };
        
        if (!mapping.aqcode || mapping.aqcode.trim() === "") {
          statusCode = false;
          break;
        }
      }

      // Check for duplicate Acquirer Status Codes
      if (statusCode) {
        const aqcodes = (statusArray as { aqcode: string }[])
          .map(m => m.aqcode?.trim().toLowerCase())
          .filter(Boolean);
        
        const uniqueAqcodes = new Set(aqcodes);
        if (uniqueAqcodes.size !== aqcodes.length) {
          statusCode = false;
        }
      }
    }
    return statusCode;
  }

  // Toast helper methods following status-codes pattern
  private showSuccessToast(message: string): void {
    this.toastMessage = message;
    this.toastType = 'success';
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
}

