import { ChangeDetectorRef, Component, inject, OnInit, input } from "@angular/core";

import { ReactiveFormsModule, FormGroup, FormsModule } from "@angular/forms";
import { VmsCardComponent } from "../../../../../shared/components/layout-components/vms-card/vms-card.component";
import { VmsButtonComponent } from "../../../../../shared/components/forms-components/vms-button/vms-button.component";
import { VmsFieldGroupComponent } from "../../../../../shared/components/forms-components/vms-field-group/vms-field-group.component";
import { VmsInputComponent } from "../../../../../shared/components/forms-components/vms-input/vms-input.component";
import { VmsSwitchComponent } from "../../../../../shared/components/forms-components/vms-switch/vms-switch.component";
import { ApiService } from "../../../../../shared/services/api.service";
import { ActivatedRoute } from "@angular/router";
import { AddRuleComponent } from "./add-rule/add-rule.component";
import { VmsModalComponent } from "../../../../../shared/components/layout-components/vms-modal/vms-modal.component";
import { ViewRulesComponent } from "./view-rules/view-rules.component";
import { SimpleAccessService } from "../../../../../shared/services/simpleaccess.service";
import { Subject, takeUntil } from "rxjs";
import { VmsSpinnerComponent } from "../../../../../shared/components/ui-components/vms-spinner/vms-spinner.component";
import { VmsToastComponent } from "../../../../../shared/components/notification-components/vms-toast/vms-toast.component";
import { CardSchemeBlockingComponent } from "./card-scheme-blocking/card-scheme-blocking.component";
import { TerminalRefundBlockComponent } from "./terminal-refund-block/terminal-refund-block.component";

interface CountData {
  whitelistipaddress?: number;
  restrictissuercountry?: number;
  restrictbinrange?: number;
  restrictcard?: number;
  restrictusercountry?: number;
  restrictemail?: number;
  restrictmobilenumber?: number;
  restrictdomain?: number;
  restrictupi?: number;
  allowed_currencies?: number;
}

interface VelocityMappingItem {
  limitType: string;
  threshold: string;
  limit: string;
  // Maximum amount that may be configured for this limit type. Fed to the input
  // as maxValue, which refuses any entry above it.
  // Undefined means no upper bound (per-transaction rows).
  maxLimit?: number;
}

@Component({
  selector: "app-velocity-monitoring",
  imports: [
    ReactiveFormsModule,
    VmsCardComponent,
    VmsButtonComponent,
    VmsFieldGroupComponent,
    VmsInputComponent,
    VmsSwitchComponent,
    FormsModule,
    AddRuleComponent,
    VmsModalComponent,
    ViewRulesComponent,
    VmsSpinnerComponent,
    VmsToastComponent,
    CardSchemeBlockingComponent,
    TerminalRefundBlockComponent
  ],
  templateUrl: "./velocity-monitoring.component.html",
  styleUrl: "./velocity-monitoring.component.scss",
})
export class VelocityMonitoringComponent implements OnInit {
  readonly merchantId = input("");
  id: string | null = null;
  merchant: any[] = [];
  isEditModalOpen = false;
  isViewModalOpen = false;
  currentRuleType = '';
  currentRuleTitle = '';
  activeTab = 'payin';

  // Payout modal states
  isPayoutEditModalOpen = false;
  isPayoutViewModalOpen = false;
  currentPayoutRuleType = '';
  currentPayoutRuleTitle = '';

  private readonly cdr = inject(ChangeDetectorRef);

  // Velocity mapping configuration
  velocityMappings: VelocityMappingItem[] = [
    { limitType: 'Daily Transaction Limit', threshold: "dailyThresholdAmount", limit: "dailyLimitAmount", maxLimit: 100000000 },
    { limitType: 'Weekly Transaction Limit', threshold: "weeklyThresholdAmount", limit: "weeklyLimitAmount", maxLimit: 700000000 },
    { limitType: 'Monthly Transaction Limit', threshold: "monthlyThresholdAmount", limit: "monthlyLimitAmount", maxLimit: 3000000000 },
    { limitType: 'Quarterly Transaction Limit', threshold: "quarterlyThresholdAmount", limit: "quarterlyLimitAmount", maxLimit: 9000000000 },
    { limitType: 'Half Yearly Transaction Limit', threshold: "halfYearlyThresholdAmount", limit: "halfYearlyLimitAmount", maxLimit: 18000000000 },
    { limitType: 'Yearly Transaction Limit', threshold: "yearlyThresholdAmount", limit: "yearlyLimitAmount", maxLimit: 36500000000 },
    { limitType: 'Per Transaction Amount Limit for Debit Card', threshold: "debitCardThresholdAmount", limit: "debitCardLimitAmount" },
    { limitType: 'Per Transaction Amount Limit for Credit Card', threshold: "creditCardThresholdAmount", limit: "creditCardLimitAmount" },
    { limitType: 'Per Transaction Amount Limit for UPI', threshold: "upiThresholdAmount", limit: "upiLimitAmount" },
    { limitType: 'Per Transaction Amount Limit for Wallet', threshold: "walletThresholdAmount", limit: "walletLimitAmount" },
    { limitType: 'Per Transaction Amount Limit for Banks', threshold: "bankThresholdAmount", limit: "bankLimitAmount" }
  ];

  customer: any = {
    is_active: false,  // Default to false; will be loaded from DB
    velocityMappings: {
      dailyThresholdCount: 100,
      dailyLimitCount: 1000,
      weeklyThresholdCount: 0,
      weeklyLimitCount: 0,
      monthlyThresholdCount: 0,
      monthlyLimitCount: 0,
      dailyThresholdAmount: 0,
      dailyLimitAmount: 0,
      weeklyThresholdAmount: 0,
      weeklyLimitAmount: 0,
      monthlyThresholdAmount: 0,
      monthlyLimitAmount: 0,
      quarterlyThresholdAmount: 0,
      quarterlyLimitAmount: 0,
      halfYearlyThresholdAmount: 0,
      halfYearlyLimitAmount: 0,
      yearlyThresholdAmount: 0,
      yearlyLimitAmount: 0,
      debitCardThresholdAmount: 0,
      debitCardLimitAmount: 0,
      creditCardThresholdAmount: 0,
      creditCardLimitAmount: 0,
      upiThresholdAmount: 0,
      upiLimitAmount: 0,
      walletThresholdAmount: 0,
      walletLimitAmount: 0,
      bankThresholdAmount: 0,
      bankLimitAmount: 0
    },
  };

  // Payout customer data
  payoutCustomer: any = {
    is_active: false,  // Default to false; will be loaded from DB
    velocityMappings: {
      dailyThresholdCount: 100,
      dailyLimitCount: 1000,
      weeklyThresholdCount: 0,
      weeklyLimitCount: 0,
      monthlyThresholdCount: 0,
      monthlyLimitCount: 0,
      dailyThresholdAmount: 0,
      dailyLimitAmount: 0,
      weeklyThresholdAmount: 0,
      weeklyLimitAmount: 0,
      monthlyThresholdAmount: 0,
      monthlyLimitAmount: 0,
      quarterlyThresholdAmount: 0,
      quarterlyLimitAmount: 0,
      halfYearlyThresholdAmount: 0,
      halfYearlyLimitAmount: 0,
      yearlyThresholdAmount: 0,
      yearlyLimitAmount: 0,
      debitCardThresholdAmount: 0,
      debitCardLimitAmount: 0,
      creditCardThresholdAmount: 0,
      creditCardLimitAmount: 0,
      upiThresholdAmount: 0,
      upiLimitAmount: 0,
      walletThresholdAmount: 0,
      walletLimitAmount: 0,
      bankThresholdAmount: 0,
      bankLimitAmount: 0
    },
  };

  isLoading = false;
  merchantName = '';
  velocityForm!: FormGroup;
  private readonly apiService = inject(ApiService);
  private readonly activatedRoute = inject(ActivatedRoute);

  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';

  // Validation errors for velocity mappings
  velocityErrors: { [key: string]: string } = {};
  payoutVelocityErrors: { [key: string]: string } = {};

  countData: CountData = {
    whitelistipaddress: 0,
    restrictissuercountry: 0,
    restrictbinrange: 0,
    restrictcard: 0,
    restrictusercountry: 0,
    restrictemail: 0,
    restrictmobilenumber: 0,
    restrictdomain: 0,
    restrictupi: 0,
  };

  payoutCountData: CountData = {
    whitelistipaddress: 0,
    restrictissuercountry: 0,
    restrictbinrange: 0,
    restrictcard: 0,
    restrictusercountry: 0,
    restrictemail: 0,
    restrictmobilenumber: 0,
    restrictdomain: 0,
    restrictupi: 0,
  };
  // Separate counts for bin range allow/block
  binRangeAllowCount = 0;
  binRangeBlockCount = 0;

  // Separate counts for whitelist IP active/inactive
  ipActiveCount = 0;
  ipInactiveCount = 0;

  // Card scheme counts
  cardSchemeAllowCount = 0;
  cardSchemeBlockCount = 0;

  // Card scheme modal state
  isCardSchemeAddOpen = false;
  isCardSchemeViewOpen = false;
  isCardSchemeEditOpen = false;
  cardSchemeEditRow: any = null;

  // Block Terminal Refund: number of terminals whose refunds are blocked
  terminalRefundBlockedCount = 0;
  isTerminalRefundAddOpen = false;
  isTerminalRefundViewOpen = false;

  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  editAccess: boolean = false;


  ngOnInit(): void {
    this.isLoading = true;

    this.activatedRoute.paramMap.subscribe((params) => {
      const id = params.get("id");
      this.id = id;

      // Load data sequentially to ensure proper loading
      this.loadMerchantList();
      this.getCount();
      this.getPayoutCount();
      this.getBinRangeCounts();
      this.getCardSchemeCounts();
      this.getTerminalRefundBlockCounts();
      this.loadVelocityDetails();
      this.loadPayoutVelocityDetails();

      this.simpleAccessService.getData("Merchant Management", "Merchant List").pipe(takeUntil(this.destroy$)).subscribe(data => {
        if (data?.access?.includes("Edit")) {
          this.editAccess = true;
        }

        // Small delay to ensure all API calls have started
        setTimeout(() => {
          this.isLoading = false;
          this.cdr.detectChanges();
        }, 1000);
      });
    });
  }

  save(): void { } // NOSONAR

  // Shared rule set so payin and payout validate identically.
  // The per-limit-type ceiling is enforced at the input (see maxLimit -> maxValue),
  // which blocks over-cap entry outright, so there is no ceiling error to raise here.
  private applyVelocityValidation(
    mapping: VelocityMappingItem,
    values: { [key: string]: any },
    errors: { [key: string]: string }
  ): void {
    const threshold = Number(values[mapping.threshold]) || 0;
    const limit = Number(values[mapping.limit]) || 0;

    // Clear any existing error for this row
    delete errors[mapping.threshold];

    // Validate: threshold should not be greater than limit
    // Only skip validation if both threshold and limit are 0 (not configured)
    if (threshold > limit && (threshold !== 0 || limit !== 0)) {
      errors[mapping.threshold] = 'Limit must be greater than threshold';
    }
  }

  // Validate velocity mapping when threshold or limit changes
  validateVelocityMapping(mapping: VelocityMappingItem): void {
    this.applyVelocityValidation(mapping, this.customer.velocityMappings, this.velocityErrors);
    this.cdr.detectChanges();
  }

  // Check if there are any validation errors
  hasValidationErrors(): boolean {
    return Object.keys(this.velocityErrors).length > 0;
  }

  saveVelocitySettings(): void {
    // Validate all velocity mappings before saving
    this.velocityMappings.forEach(mapping => {
      this.validateVelocityMapping(mapping);
    });

    // If there are validation errors, prevent save
    if (this.hasValidationErrors()) {
      this.showErrorToast('Please fix validation errors before saving');
      return;
    }

    // Send data to merchant_transaction_limit endpoint for new collection
    const transactionData = {
      mid: this.id,
      merchant_id: this.id,
      velocity_mapping: {
        daily_transaction_limit: {
          threshold: Number(this.customer.velocityMappings['dailyThresholdAmount']) || 0,
          limit: Number(this.customer.velocityMappings['dailyLimitAmount']) || 0
        },
        weekly_transaction_limit: {
          threshold: Number(this.customer.velocityMappings['weeklyThresholdAmount']) || 0,
          limit: Number(this.customer.velocityMappings['weeklyLimitAmount']) || 0
        },
        monthly_transaction_limit: {
          threshold: Number(this.customer.velocityMappings['monthlyThresholdAmount']) || 0,
          limit: Number(this.customer.velocityMappings['monthlyLimitAmount']) || 0
        },
        quarterly_transaction_limit: {
          threshold: Number(this.customer.velocityMappings['quarterlyThresholdAmount']) || 0,
          limit: Number(this.customer.velocityMappings['quarterlyLimitAmount']) || 0
        },
        half_yearly_transaction_limit: {
          threshold: Number(this.customer.velocityMappings['halfYearlyThresholdAmount']) || 0,
          limit: Number(this.customer.velocityMappings['halfYearlyLimitAmount']) || 0
        },
        yearly_transaction_limit: {
          threshold: Number(this.customer.velocityMappings['yearlyThresholdAmount']) || 0,
          limit: Number(this.customer.velocityMappings['yearlyLimitAmount']) || 0
        }
      },
      per_transaction_limits: {
        debit_card: {
          threshold: Number(this.customer.velocityMappings['debitCardThresholdAmount']) || 0,
          limit: Number(this.customer.velocityMappings['debitCardLimitAmount']) || 0
        },
        credit_card: {
          threshold: Number(this.customer.velocityMappings['creditCardThresholdAmount']) || 0,
          limit: Number(this.customer.velocityMappings['creditCardLimitAmount']) || 0
        },
        upi: {
          threshold: Number(this.customer.velocityMappings['upiThresholdAmount']) || 0,
          limit: Number(this.customer.velocityMappings['upiLimitAmount']) || 0
        },
        wallet: {
          threshold: Number(this.customer.velocityMappings['walletThresholdAmount']) || 0,
          limit: Number(this.customer.velocityMappings['walletLimitAmount']) || 0
        },
        bank_transfer: {
          threshold: Number(this.customer.velocityMappings['bankThresholdAmount']) || 0,
          limit: Number(this.customer.velocityMappings['bankLimitAmount']) || 0
        }
      }
    };

    // Save to transaction limit collection
    this.apiService.put(`/merchant-transaction-limit/update-by-merchant/${this.id}`, transactionData).subscribe({
      next: (res: any) => {
        if (res.status) {
          this.showSuccessToast('Velocity settings saved successfully');
          this.cdr.detectChanges(); // ✅ Trigger change detection to show toast immediately
        } else {
          // Fallback to original merchant save
          this.saveVelocitySettingsToMerchant();
        }
      },
      error: (error: any) => {
        console.error('Error saving to transaction limit:', error);
        // Fallback to original merchant save
        this.saveVelocitySettingsToMerchant();
      },
    });
  }

  private saveVelocitySettingsToMerchant(): void {
    this.customer = { ...this.customer, _id: this.id, value: "velocity" };

    this.apiService.post("/base/create", { model: "merchant", data: this.customer }).subscribe({
      next: (res: any) => {
        if (res.status) {
          this.showSuccessToast('Velocity settings saved successfully');
          this.cdr.detectChanges();
        } else {
          this.showErrorToast('Failed to save velocity settings');
        }
      },
      error: (error: any) => {
        console.error('Error saving velocity settings:', error);
        this.showErrorToast('Error saving velocity settings');
      },
    });
  }

  loadMerchantList() {
    this.apiService.get("/merchant/merchant/getMerchantList").subscribe({
      next: (res: any) => {
        this.merchant = res.data || [];
        // Find the current merchant's name by ID
        const currentMerchant = this.merchant.find((m: any) => m._id === this.id);
        this.merchantName = currentMerchant?.name || '';
        this.cdr.detectChanges();
      },
      error: (error: any) => {
        this.cdr.detectChanges();
      },
    });
  }

  getCount() {
    this.apiService.post("/restrict/getMerchantCount", { id: this.id }).subscribe({
      next: (res: any) => {

        this.countData = res?.data || {};
        this.cdr.detectChanges();
      },
      error: (error: any) => {

        this.cdr.detectChanges();
      },
    });
  }

  getBinRangeCounts() {
    this.apiService.get("/merchant/velocity/byid/" + this.id).subscribe({
      next: (res: any) => {
        const monitoring = res?.data?.monitoring || {};

        // Bin range counts — handle both boolean (legacy) and string (new) status values
        const binRanges = monitoring.restrictbinrange || [];
        this.binRangeAllowCount = binRanges.filter((item: any) => 
          item.status === true || item.status === 'active'
        ).length;
        this.binRangeBlockCount = binRanges.filter((item: any) => 
          item.status === false || item.status === 'blocked' || item.status === undefined
        ).length;

        // Whitelist IP counts
        const ipList = monitoring.whitelistipaddress || [];
        this.ipActiveCount = ipList.filter((item: any) => item.status === 'Active').length;
        this.ipInactiveCount = ipList.filter((item: any) => item.status !== 'Active').length;

        this.cdr.detectChanges();
      },
      error: () => {
        this.cdr.detectChanges();
      },
    });
  }

  loadVelocityDetails() {
    // First, try to load from the new merchant_transaction_limit collection for is_active
    console.log('[VelocityMonitoring] Loading velocity details for merchant ID:', this.id);
    this.apiService.get(`/merchant-transaction-limit/by-merchant/${this.id}`).subscribe({
      next: (res: any) => {
        console.log('[VelocityMonitoring] Velocity API response:', res);
        if (res.status && res.data) {
          // Load is_active from transaction limit collection
          if (res.data.is_active !== undefined) {
            this.customer.is_active = res.data.is_active;
          }
          
          // Load velocity mappings
          if (res.data.velocity_mapping) {
            const vm = res.data.velocity_mapping;
            const velocityMappings: any = {};
            velocityMappings['dailyThresholdAmount'] = vm.daily_transaction_limit?.threshold || 0;
            velocityMappings['dailyLimitAmount'] = vm.daily_transaction_limit?.limit || 0;
            velocityMappings['weeklyThresholdAmount'] = vm.weekly_transaction_limit?.threshold || 0;
            velocityMappings['weeklyLimitAmount'] = vm.weekly_transaction_limit?.limit || 0;
            velocityMappings['monthlyThresholdAmount'] = vm.monthly_transaction_limit?.threshold || 0;
            velocityMappings['monthlyLimitAmount'] = vm.monthly_transaction_limit?.limit || 0;
            velocityMappings['quarterlyThresholdAmount'] = vm.quarterly_transaction_limit?.threshold || 0;
            velocityMappings['quarterlyLimitAmount'] = vm.quarterly_transaction_limit?.limit || 0;
            velocityMappings['halfYearlyThresholdAmount'] = vm.half_yearly_transaction_limit?.threshold || 0;
            velocityMappings['halfYearlyLimitAmount'] = vm.half_yearly_transaction_limit?.limit || 0;
            velocityMappings['yearlyThresholdAmount'] = vm.yearly_transaction_limit?.threshold || 0;
            velocityMappings['yearlyLimitAmount'] = vm.yearly_transaction_limit?.limit || 0;

            if (res.data.per_transaction_limits) {
              const ptl = res.data.per_transaction_limits;
              velocityMappings['debitCardThresholdAmount'] = ptl.debit_card?.threshold || 0;
              velocityMappings['debitCardLimitAmount'] = ptl.debit_card?.limit || 0;
              velocityMappings['creditCardThresholdAmount'] = ptl.credit_card?.threshold || 0;
              velocityMappings['creditCardLimitAmount'] = ptl.credit_card?.limit || 0;
              velocityMappings['upiThresholdAmount'] = ptl.upi?.threshold || 0;
              velocityMappings['upiLimitAmount'] = ptl.upi?.limit || 0;
              velocityMappings['walletThresholdAmount'] = ptl.wallet?.threshold || 0;
              velocityMappings['walletLimitAmount'] = ptl.wallet?.limit || 0;
              velocityMappings['bankThresholdAmount'] = ptl.bank_transfer?.threshold || 0;
              velocityMappings['bankLimitAmount'] = ptl.bank_transfer?.limit || 0;
            }

            console.log('[VelocityMonitoring] Mapped velocityMappings:', velocityMappings);
            this.customer.velocityMappings = {
              ...this.customer.velocityMappings,
              ...velocityMappings
            };
          }

          console.log('[VelocityMonitoring] Updated customer.velocityMappings:', this.customer.velocityMappings);
          this.cdr.detectChanges();
        } else {
          // Fallback to legacy endpoint if new collection is empty
          console.log('[VelocityMonitoring] No data in new collection, falling back to legacy');
          this.loadLegacyVelocityDetails();
        }
      },
      error: (error: any) => {
        // Fallback to legacy endpoint on error
        console.error('[VelocityMonitoring] Error loading from merchant_transaction_limit:', error);
        this.loadLegacyVelocityDetails();
      },
    });
  }

  private loadLegacyVelocityDetails(): void {
    console.log('[VelocityMonitoring] Loading legacy velocity details');
    this.apiService.get("/merchant/velocity/byid/" + this.id).subscribe({
      next: (res: any) => {
        console.log('[VelocityMonitoring] Legacy velocity response:', res);
        // Merge the loaded data with our default structure
        this.customer.velocityMappings = {
          ...this.customer.velocityMappings,
          ...res.data.velocityMappings
        };

        this.cdr.detectChanges();
      },
      error: (error: any) => {
        console.error('[VelocityMonitoring] Error loading legacy velocity details:', error);
        this.cdr.detectChanges();
      },
    });
  }

  addRule(event: Event, type: string, title: string) {
    event.preventDefault();
    this.currentRuleType = type;
    this.currentRuleTitle = title;
    this.isEditModalOpen = true;
  }

  viewRule(event: Event, type: string, title: string) {
    event.preventDefault();
    this.currentRuleType = type;
    this.currentRuleTitle = title;
    this.isViewModalOpen = true;
  }

  onCloseEditModal() {
    this.isEditModalOpen = false;
    this.currentRuleTitle = '';
    this.currentRuleType = '';
    this.getCount();
  }

  onCloseViewModal() {
    this.isViewModalOpen = false;
    this.currentRuleTitle = '';
    this.currentRuleType = '';
    this.getCount();
  }

  onSaveEditModal(event: any) {
    if (event.status === true) {
      this.showSuccessToast(event.message);
      this.getCount();
      this.getBinRangeCounts();
    } else {
      this.showErrorToast(event.message);
    }
  }

  // --------------------------------------------------------
  // Card Scheme Blocking
  // --------------------------------------------------------

  getCardSchemeCounts(): void {
    if (!this.id) return;
    this.apiService.get(`/api/merchant-card-scheme-config/${this.id}`).subscribe({
      next: (res: any) => {
        const config = res?.data;
        if (config) {
          this.cardSchemeAllowCount = (config.allowed_schemes || []).length;
          this.cardSchemeBlockCount = (config.blocked_schemes || []).length;
        } else {
          this.cardSchemeAllowCount = 0;
          this.cardSchemeBlockCount = 0;
        }
        this.cdr.detectChanges();
      },
      error: () => {
        this.cardSchemeAllowCount = 0;
        this.cardSchemeBlockCount = 0;
        this.cdr.detectChanges();
      },
    });
  }

  openCardSchemeAdd(event: Event): void {
    event.preventDefault();
    this.isCardSchemeAddOpen = true;
  }

  openCardSchemeView(event: Event): void {
    event.preventDefault();
    this.isCardSchemeViewOpen = true;
  }

  onCloseCardSchemeAdd(): void {
    this.isCardSchemeAddOpen = false;
    this.getCardSchemeCounts();
  }

  onCloseCardSchemeView(): void {
    this.isCardSchemeViewOpen = false;
    this.getCardSchemeCounts();
  }

  onCardSchemeEdit(row: any): void {
    this.isCardSchemeViewOpen = false;
    this.cardSchemeEditRow = row;
    this.isCardSchemeEditOpen = true;
  }

  onCloseCardSchemeEdit(): void {
    this.isCardSchemeEditOpen = false;
    this.cardSchemeEditRow = null;
    this.getCardSchemeCounts();
  }

  onCardSchemeSave(event: any): void {
    if (event.status === true) {
      this.showSuccessToast(event.message);
    } else {
      this.showErrorToast(event.message);
    }
    this.isCardSchemeAddOpen = false;
    this.isCardSchemeViewOpen = false;
    this.isCardSchemeEditOpen = false;
    this.cardSchemeEditRow = null;
    this.getCardSchemeCounts();
  }

  // --------------------------------------------------------
  // Block Terminal Refund
  // --------------------------------------------------------

  getTerminalRefundBlockCounts(): void {
    if (!this.id) return;
    // Only the count is needed here; the modals load their own terminals.
    this.apiService.get(`/merchant/terminals/refund-block/byid/${this.id}?page=1&pagesize=1`).subscribe({
      next: (res: any) => {
        this.terminalRefundBlockedCount = res?.data?.blocked_count ?? 0;
        this.cdr.detectChanges();
      },
      error: () => {
        this.terminalRefundBlockedCount = 0;
        this.cdr.detectChanges();
      },
    });
  }

  openTerminalRefundAdd(event: Event): void {
    event.preventDefault();
    this.isTerminalRefundAddOpen = true;
  }

  openTerminalRefundView(event: Event): void {
    event.preventDefault();
    this.isTerminalRefundViewOpen = true;
  }

  onCloseTerminalRefundAdd(): void {
    this.isTerminalRefundAddOpen = false;
    this.getTerminalRefundBlockCounts();
  }

  onCloseTerminalRefundView(): void {
    this.isTerminalRefundViewOpen = false;
    this.getTerminalRefundBlockCounts();
  }

  /** Result of an add (Add Rules) or a remove (View Rules): toast it and refresh the count. */
  onTerminalRefundSave(event: { status: boolean; message: string }): void {
    if (event.status === true) {
      this.showSuccessToast(event.message);
    } else {
      this.showErrorToast(event.message);
    }
    this.getTerminalRefundBlockCounts();
    this.cdr.detectChanges();
  }

  private showSuccessToast(message: string): void {
    this.toastMessage = message;
    this.toastType = 'success';
    this.showToast = true;
  }

  onToastClosed(): void {
    this.showToast = false;
  }

  private showErrorToast(message: string): void {
    this.toastMessage = message;
    this.toastType = 'error';
    this.showToast = true;
  }

  // Payout Methods
  setActiveTab(tab: string): void {
    this.activeTab = tab;
  }

  // Payout Validation
  validatePayoutVelocityMapping(mapping: VelocityMappingItem): void {
    this.applyVelocityValidation(mapping, this.payoutCustomer.velocityMappings, this.payoutVelocityErrors);
    this.cdr.detectChanges();
  }

  // Check if there are any payout validation errors
  hasPayoutValidationErrors(): boolean {
    return Object.keys(this.payoutVelocityErrors).length > 0;
  }

  // Save Payout Velocity Settings
  sapayflowoutVelocitySettings(): void {
    // Validate all velocity mappings before saving
    this.velocityMappings.forEach(mapping => {
      this.validatePayoutVelocityMapping(mapping);
    });

    // If there are validation errors, prevent save
    if (this.hasPayoutValidationErrors()) {
      return;
    }

    // Send payout data with correct field name for database
    const payoutData = {
      _id: this.id,
      payout_velocityMappings: this.payoutCustomer.velocityMappings,
      value: "payout_velocity"
    };

    this.apiService.post("/base/create", { model: "merchant", data: payoutData }).subscribe({
      next: (res: any) => {
        if (res.status) {
          this.showSuccessToast('Payout velocity settings saved successfully');
          this.cdr.detectChanges();
        }
      },
      error: (error: any) => {
        this.showErrorToast('Error saving payout velocity settings');
      },
    });
  }

  // Load Payout Velocity Details
  loadPayoutVelocityDetails() {
    this.apiService.get("/merchant/velocity/byid/" + this.id).subscribe({
      next: (res: any) => {
        // Merge the loaded data with our default structure
        if (res.data.payout_velocityMappings) {
          this.payoutCustomer.velocityMappings = {
            ...this.payoutCustomer.velocityMappings,
            ...res.data.payout_velocityMappings
          };
        }

        this.cdr.detectChanges();
      },
      error: (error: any) => {
        this.cdr.detectChanges();
      },
    });
  }

  // Get Payout Count
  getPayoutCount() {
    this.apiService.post("/restrict/getPayoutMerchantCount", { id: this.id }).subscribe({
      next: (res: any) => {
        this.payoutCountData = res?.data || {};
        this.cdr.detectChanges();
      },
      error: (error: any) => {
        this.cdr.detectChanges();
      },
    });
  }

  // Payout Rule Handlers
  addPayoutRule(event: Event, type: string, title: string) {
    event.preventDefault();
    this.currentPayoutRuleType = type;
    this.currentPayoutRuleTitle = title;
    this.isPayoutEditModalOpen = true;
  }

  viewPayoutRule(event: Event, type: string, title: string) {
    event.preventDefault();
    this.currentPayoutRuleType = type;
    this.currentPayoutRuleTitle = title;
    this.isPayoutViewModalOpen = true;
  }

  onClosePayoutEditModal() {
    this.isPayoutEditModalOpen = false;
    this.currentPayoutRuleTitle = '';
    this.currentPayoutRuleType = '';
    this.getPayoutCount();
  }

  onClosePayoutViewModal() {
    this.isPayoutViewModalOpen = false;
    this.currentPayoutRuleTitle = '';
    this.currentPayoutRuleType = '';
    this.getPayoutCount();
  }

  onSapayflowoutEditModal(event: any) {
    if (event.status === true) {
      this.showSuccessToast(event.message);
      this.getPayoutCount();
    } else {
      this.showErrorToast(event.message);
    }
  }

  // Save payout is_active toggle - use existing update-by-merchant endpoint
  sapayflowoutIsActive(): void {
    const payoutData = {
      is_active: this.payoutCustomer.is_active
    };

    this.apiService.put(`/merchant-transaction-limit/update-by-merchant/${this.id}`, payoutData).subscribe({
      next: (res: any) => {
        if (res.status) {
          this.showSuccessToast('Payout velocity monitoring ' + (this.payoutCustomer.is_active ? 'enabled' : 'disabled'));
          this.cdr.detectChanges();
        } else {
          this.showErrorToast(res.message || 'Failed to save payout velocity monitoring status');
        }
      },
      error: (error: any) => {
        console.error('Error saving payout is_active:', error);
        this.showErrorToast('Error saving payout velocity monitoring status');
      },
    });
  }

  // Save payin is_active toggle - use existing update-by-merchant endpoint
  sapayflowinIsActive(): void {
    const payinData = {
      is_active: this.customer.is_active
    };

    this.apiService.put(`/merchant-transaction-limit/update-by-merchant/${this.id}`, payinData).subscribe({
      next: (res: any) => {
        if (res.status) {
          this.showSuccessToast('Velocity monitoring ' + (this.customer.is_active ? 'enabled' : 'disabled'));
          this.cdr.detectChanges();
        } else {
          this.showErrorToast(res.message || 'Failed to save velocity monitoring status');
        }
      },
      error: (error: any) => {
        console.error('Error saving is_active:', error);
        this.showErrorToast('Error saving velocity monitoring status');
      },
    });
  }

}