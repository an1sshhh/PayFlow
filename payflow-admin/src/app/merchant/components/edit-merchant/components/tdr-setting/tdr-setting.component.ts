/* eslint-disable @typescript-eslint/no-inferrable-types */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { ChangeDetectorRef, Component, inject, Input, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { CommonModule } from '@angular/common';
import { VmsCardComponent } from '../../../../../shared/components/layout-components/vms-card/vms-card.component';

import { VmsSelectComponent, VmsSelectOption } from '../../../../../shared/components/forms-components/vms-select/vms-select.component';
import { TableColumn } from '../../../../../shared/components/data-components/vms-table/vms-table.component';
import { VmsButtonComponent } from '../../../../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsInputComponent } from '../../../../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsFieldGroupComponent } from '../../../../../shared/components/forms-components/vms-field-group/vms-field-group.component';
import { ApiService } from "../../../../../shared/services/api.service";
import { environment } from "../../../../../../environments/environment";
import { ActivatedRoute } from '@angular/router';
import { VmsSpinnerComponent } from '../../../../../shared/components/ui-components/vms-spinner/vms-spinner.component';
import { VmsToastComponent } from '../../../../../shared/components/notification-components/vms-toast/vms-toast.component';

interface WalletMethod {
  key: string;
  label: string;
}

interface BankMethod {
  key: string;
  label: string;
}

interface Customer {
  allow_international_pay: any;
  _id?: string;
  allow_payin?: boolean;
  allow_payout?: boolean;
  is_qr_code?: boolean;
  is_bank_transfer?: boolean;
  is_subscription?: boolean;
  card_tokenization?: boolean;
  services?: {
    creditcards?: {
      selected?: boolean;
      fixedfees?: number;
      gst?: number;
      above?: number;
      abovecharge?: number;
      abovetype?: string;
      below?: number;
      belowcharge?: number;
      belowtype?: string;
    };
    debitcards?: {
      selected?: boolean;
      fixedfees?: number;
      gst?: number;
      above?: number;
      abovecharge?: number;
      abovetype?: string;
      below?: number;
      belowcharge?: number;
      belowtype?: string;
    };
    upis?: {
      selected?: boolean;
      fixedfees?: number;
      gst?: number;
      above?: number;
      abovecharge?: number;
      abovetype?: string;
      below?: number;
      belowcharge?: number;
      belowtype?: string;
    };
    banks?: {
      selected?: boolean;
      methods?: any;
    };
    wallets?: {
      selected?: boolean;
      methods?: any;
    };
  };
  payout_services?: {
    upis?: {
      selected?: boolean;
      fixedfees?: number;
      gst?: number;
      above?: number;
      abovecharge?: number;
      abovetype?: string;
      below?: number;
      belowcharge?: number;
      belowtype?: string;
    };
    banks?: {
      selected?: boolean;
      methods?: any;
      percentfees?: number;
      fixedfees?: number;
      gst?: number;
    };
    wallets?: {
      selected?: boolean;
      methods?: any;
    };
  };
}

@Component({
  selector: 'app-tdr-setting',
  imports: [
    CommonModule,
    FormsModule,
    VmsCardComponent,
    VmsSelectComponent,
    VmsInputComponent,
    VmsButtonComponent,
    VmsFieldGroupComponent,
    VmsSpinnerComponent,
    VmsToastComponent
  ],
  templateUrl: './tdr-setting.component.html',
  styleUrl: './tdr-setting.component.scss'
})
export class TdrSettingComponent implements OnInit {
  // Helper to convert unknown to string for template safety
  toStr(key: unknown): string { // NOSONAR - Accepts any type for template flexibility
    return String(key);
  }
  // Helper to safely get wallet property for a wallet object
  getWalletProp(wallet: any, prop: string): any {
    return wallet && typeof wallet === 'object' && prop in wallet ? wallet[prop] : '';
  }
  // Unified getter/setter for TDR fields based on selectedtype
  private getTdrService() {
    if (this.selectedtype === 'creditcard' && this.customer?.services?.creditcards) {
      return this.customer.services.creditcards;
    }
    if (this.selectedtype === 'debitcard' && this.customer?.services?.debitcards) {
      return this.customer.services.debitcards;
    }
    if (this.selectedtype === 'upi' && this.customer?.services?.upis) {
      return this.customer.services.upis;
    }
    if (this.selectedtype === 'payoutupi' && this.customer?.payout_services?.upis) {
      return this.customer.payout_services.upis;
    }
    // Add more as needed
    return undefined;
  }

  // VP-3288 — Business Logic Flow: TDR amounts must never be negative.
  // Clamp any negative input to 0 before it's stored, so the value shown/sent
  // is always non-negative regardless of what the user typed.
  private clampNonNegative(val: number): number {
    const num = Number(val);
    if (isNaN(num) || num < 0) return 0;
    return num;
  }

  private clampPercentage(val: number): number {
    const num = this.clampNonNegative(val);
    return num > 100 ? 100 : num;
  }

  // Sanitizes TDR/fee values keyed by property name (used for wallet/bank/payout
  // method maps where the property name determines whether it's a percentage
  // field like 'gst' or a plain amount field).
  private sanitizeTdrValue(prop: string, value: any): any {
    const tdrFieldPattern = /^(above|below|abovecharge|belowcharge|fixedfees|gst|percentfees)$/i;
    if (!tdrFieldPattern.test(prop)) return value;
    return /^gst$/i.test(prop) ? this.clampPercentage(value) : this.clampNonNegative(value);
  }

  get aboveAmount() {
    return this.getTdrService()?.above ?? 0;
  }
  set aboveAmount(val: number) {
    const svc = this.getTdrService();
    if (svc) svc.above = this.clampNonNegative(val);
  }

  get aboveCharge() {
    return this.getTdrService()?.abovecharge ?? 0;
  }
  set aboveCharge(val: number) {
    const svc = this.getTdrService();
    if (svc) svc.abovecharge = this.clampNonNegative(val);
  }

  get aboveType() {
    return this.getTdrService()?.abovetype ?? '';
  }
  set aboveType(val: string) {
    const svc = this.getTdrService();
    if (svc) svc.abovetype = val;
  }

  get belowAmount() {
    return this.getTdrService()?.below ?? 0;
  }
  set belowAmount(val: number) {
    const svc = this.getTdrService();
    if (svc) svc.below = this.clampNonNegative(val);
  }

  get belowCharge() {
    return this.getTdrService()?.belowcharge ?? 0;
  }
  set belowCharge(val: number) {
    const svc = this.getTdrService();
    if (svc) svc.belowcharge = this.clampNonNegative(val);
  }

  get belowType() {
    return this.getTdrService()?.belowtype ?? '';
  }
  set belowType(val: string) {
    const svc = this.getTdrService();
    if (svc) svc.belowtype = val;
  }

  get fixedFees() {
    return this.getTdrService()?.fixedfees ?? 0;
  }
  set fixedFees(val: number) {
    const svc = this.getTdrService();
    if (svc) svc.fixedfees = this.clampNonNegative(val);
  }

  get gst() {
    return this.getTdrService()?.gst ?? 0;
  }
  set gst(val: number) {
    const svc = this.getTdrService();
    if (svc) svc.gst = this.clampPercentage(val);
  }
  // Safely convert value to number for template binding
  toNumber(val: any): number {
    const num = Number(val);
    return isNaN(num) ? 0 : num;
  }
  // Helper to get wallet property value
  getWalletMethodProperty(walletKey: string | unknown, prop: string): any { // NOSONAR - Union with unknown needed for template flexibility
    const keyStr = String(walletKey);
    return this.customer?.services?.wallets?.methods?.[keyStr]?.[prop] ?? '';
  }

  // Helper to set wallet property value
  setWalletMethodProperty(walletKey: string | unknown, prop: string, value: any): void { // NOSONAR - Union with unknown needed for template flexibility
    const keyStr = String(walletKey);
    if (this.customer?.services?.wallets?.methods?.[keyStr]) {
      this.customer.services.wallets.methods[keyStr][prop] = this.sanitizeTdrValue(prop, value);
      this.hasUnsavedChanges = true;
    }
  }

  // Helper to get bank property value
  getBankMethodProperty(bankKey: string | unknown, prop: string): any { // NOSONAR - Union with unknown needed for template flexibility
    const keyStr = String(bankKey);
    return this.customer?.services?.banks?.methods?.[keyStr]?.[prop] ?? '';
  }


  // Helper to set bank property value
  setBankMethodProperty(bankKey: string | unknown, prop: string, value: any): void { // NOSONAR - Union with unknown needed for template flexibility
    const keyStr = String(bankKey);
    if (this.customer?.services?.banks?.methods?.[keyStr]) {
      this.customer.services.banks.methods[keyStr][prop] = this.sanitizeTdrValue(prop, value);
      this.hasUnsavedChanges = true;
    }
  }

  // Helper methods for payout wallet properties
  getPayoutWalletMethodProperty(walletKey: string | unknown, prop: string): any { // NOSONAR - Union with unknown needed for template flexibility
    const keyStr = String(walletKey);
    return this.customer?.payout_services?.wallets?.methods?.[keyStr]?.[prop] ?? '';
  }

  setPayoutWalletMethodProperty(walletKey: string | unknown, prop: string, value: any): void { // NOSONAR - Union with unknown needed for template flexibility
    const keyStr = String(walletKey);
    if (this.customer?.payout_services?.wallets?.methods?.[keyStr]) {
      this.customer.payout_services.wallets.methods[keyStr][prop] = this.sanitizeTdrValue(prop, value);
      this.hasUnsavedChanges = true;
    }
  }

  // Helper methods for payout bank properties  
  getPayoutBankProperty(prop: string): any {
    return (this.customer?.payout_services?.banks as any)?.[prop] ?? '';
  }

  setPayoutBankProperty(prop: string, value: any): void {
    if (this.customer?.payout_services?.banks) {
      (this.customer.payout_services.banks as any)[prop] = this.sanitizeTdrValue(prop, value);
      this.hasUnsavedChanges = true;
    }
  }

  // Numeric input validation for TDR fields
  validateNumericInputTdr(event: KeyboardEvent): boolean {
    const allowedKeys = ['Backspace', 'Tab', 'ArrowLeft', 'ArrowRight', 'Delete'];
    if (allowedKeys.includes(event.key)) return true;
    if (!/\d/.test(event.key)) {
      event.preventDefault();
      return false;
    }
    return true;
  }
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  @Input() merchantId = '';

  id: string | null = null;
  customer: Customer = {
    allow_payin: true,
    allow_international_pay: false,
    allow_payout: true,
    services: {
      creditcards: {
        selected: true,
        fixedfees: 0,
        gst: 0,
        above: 0,
        abovecharge: 0,
        abovetype: '',
        below: 0,
        belowcharge: 0,
        belowtype: ''
      },

      debitcards: {
        selected: false,
        fixedfees: 0,
        gst: 0,
        above: 0,
        abovecharge: 0,
        abovetype: '',
        below: 0,
        belowcharge: 0,
        belowtype: ''
      },
      upis: {
        selected: false,
        fixedfees: 0,
        gst: 0,
        above: 0,
        abovecharge: 0,
        abovetype: '',
        below: 0,
        belowcharge: 0,
        belowtype: ''
      },
      banks: {
        selected: false,
        methods: {}
      },
      wallets: {
        selected: false,
        methods: {}
      }
    },
    payout_services: {
      upis: {
        selected: false,
        fixedfees: 0,
        gst: 0,
        above: 0,
        abovecharge: 0,
        abovetype: '',
        below: 0,
        belowcharge: 0,
        belowtype: ''
      },
      banks: {
        selected: false,
        percentfees: 0,
        fixedfees: 0,
        gst: 0
      },
      wallets: {
        selected: false,
        methods: {}
      }
    }
  };
  platform_country = '';
  selectedtype = 'creditcard';

  walletMethods: WalletMethod[] = [];
  bankMethods: BankMethod[] = [];
  payoutWalletMethods: WalletMethod[] = [];

  // Accordion state
  payinExpanded = true;
  payoutExpanded = false;

  // Form state
  hasUnsavedChanges = false;

  private readonly apiService = inject(ApiService);
  private readonly activatedRoute = inject(ActivatedRoute);
  private readonly cdr = inject(ChangeDetectorRef);

  API_URL = environment.apiUrl;

  chargeTypes: VmsSelectOption[] = [
    { id: 'percent', itemName: 'Percent (%)' },
    { id: 'fixed', itemName: 'Fixed Amount' }
  ];
  isLoading: boolean = false;
  payinTypes: any;
  creditCardColumns!: TableColumn[];

  // Toast properties
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';

  ngOnInit(): void {
    this.activatedRoute.paramMap.subscribe(param => {
      this.id = param.get('id');
      this.merchantId = this.id ? this.id : '';
    });

    if (this.merchantId) {
      this.loadTdrServiceData();
      this.serviceTypeSelection('creditcard');
    }
  }

  serviceTypeSelection(type: string): void {
    this.selectedtype = type;
  }

  // Toast methods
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



  // Save method that can be called from parent component
  save(): Promise<any> {
    return new Promise((resolve, reject) => {
      if (!this.customer) {
        this.showErrorToast('No TDR data available to save.');
        reject(new Error('No customer data available'));
        reject(new Error('No customer data available'));
        return;
      }

      this.isLoading = true;

      // Safety timeout to prevent infinite loading
      const timeoutId = setTimeout(() => {
        if (this.isLoading) {
          console.warn('Save operation timed out, resetting loading state');
          this.isLoading = false;
          this.showErrorToast('Save operation timed out. Please try again.');
          reject(new Error('Save operation timed out'));
        }
      }, 30000); // 30 second timeout

      try {
        // Create the customer object matching your structure
        const payload = {
          _id: this.id,
          is_qr_code: this.customer.is_qr_code,
          is_bank_transfer: this.customer.is_bank_transfer,
          is_subscription: this.customer.is_subscription,
          card_tokenization: this.customer.card_tokenization ? this.customer.card_tokenization : false,
          services: {
            creditcards: {
              selected: this.customer.services?.creditcards?.selected,
              fixedfees: this.customer.services?.creditcards?.fixedfees,
              gst: this.customer.services?.creditcards?.gst,
              above: this.customer.services?.creditcards?.above,
              abovecharge: this.customer.services?.creditcards?.abovecharge,
              abovetype: this.customer.services?.creditcards?.abovetype,
              below: this.customer.services?.creditcards?.below,
              belowcharge: this.customer.services?.creditcards?.belowcharge,
              belowtype: this.customer.services?.creditcards?.belowtype
            },
            debitcards: {
              selected: this.customer.services?.debitcards?.selected,
              fixedfees: this.customer.services?.debitcards?.fixedfees,
              gst: this.customer.services?.debitcards?.gst,
              above: this.customer.services?.debitcards?.above,
              abovecharge: this.customer.services?.debitcards?.abovecharge,
              abovetype: this.customer.services?.debitcards?.abovetype,
              below: this.customer.services?.debitcards?.below,
              belowcharge: this.customer.services?.debitcards?.belowcharge,
              belowtype: this.customer.services?.debitcards?.belowtype
            },
            upis: {
              selected: this.customer.services?.upis?.selected,
              fixedfees: this.customer.services?.upis?.fixedfees,
              gst: this.customer.services?.upis?.gst,
              above: this.customer.services?.upis?.above,
              abovecharge: this.customer.services?.upis?.abovecharge,
              abovetype: this.customer.services?.upis?.abovetype,
              below: this.customer.services?.upis?.below,
              belowcharge: this.customer.services?.upis?.belowcharge,
              belowtype: this.customer.services?.upis?.belowtype
            },
            banks: {
              selected: this.customer.services?.banks?.selected,
              methods: this.customer.services?.banks?.methods
            },
            wallets: {
              selected: this.customer.services?.wallets?.selected,
              methods: this.customer.services?.wallets?.methods,

            }
          },
          payout_services: {
            upis: {
              selected: this.customer.payout_services?.upis?.selected,
              fixedfees: this.customer.payout_services?.upis?.fixedfees,
              gst: this.customer.payout_services?.upis?.gst,
              above: this.customer.payout_services?.upis?.above,
              abovecharge: this.customer.payout_services?.upis?.abovecharge,
              abovetype: this.customer.payout_services?.upis?.abovetype,
              below: this.customer.payout_services?.upis?.below,
              belowcharge: this.customer.payout_services?.upis?.belowcharge,
              belowtype: this.customer.payout_services?.upis?.belowtype
            },
            banks: {
              selected: this.customer.payout_services?.banks?.selected,
              percentfees: this.customer.payout_services?.banks?.percentfees,
              fixedfees: this.customer.payout_services?.banks?.fixedfees,
              gst: this.customer.payout_services?.banks?.gst
            },
            wallets: {
              selected: this.customer.payout_services?.wallets?.selected,
              methods: this.customer.payout_services?.wallets?.methods
            }
          }
        };


        this.apiService.post(this.API_URL + "/base/create", {
          model: 'merchant',
          data: payload
        }).subscribe({
          next: (response: any) => {
            clearTimeout(timeoutId); // Clear the timeout since we got a response
            this.isLoading = false;
            this.hasUnsavedChanges = false;

            if (response?.status !== false) {
              // Success case - show success message first, then reload data after a brief delay
              this.showSuccessToast('TDR settings saved successfully!');

              // Add a small delay before reloading to ensure server has processed the update
              setTimeout(() => {
                this.loadTdrServiceData();
              }, 500);

              resolve(response);
            } else {
              // Error in response
              const errorMessage = response?.message || 'Failed to save TDR settings. Please try again.';
              console.error('Save failed:', errorMessage);
              this.showErrorToast(errorMessage);
              reject(new Error(errorMessage));
            }
          },
          error: (error) => {
            clearTimeout(timeoutId); // Clear the timeout since we got a response
            console.error('Error saving TDR settings:', error);
            this.isLoading = false;
            const errorMessage = error?.message || 'An error occurred while saving. Please try again.';
            this.showErrorToast(errorMessage);
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        });

      } catch (error) {
        clearTimeout(timeoutId); // Clear the timeout since we caught an error
        console.error('Error in save method:', error);
        this.isLoading = false;
        this.showErrorToast('An unexpected error occurred. Please try again.');
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }


  loadTdrServiceData(): void {
    this.isLoading = true;

    this.apiService.get("/merchant/services/byid/" + this.merchantId).subscribe({
      next: (response: any) => {
        if (response?.data) {
          this.customer = { ...response.data.merchantdata };
          this.platform_country = response.data.platform_country;
          this.customer.allow_payin = response.data.merchantdata.allow_payin;
          this.customer.allow_payout = response.data.merchantdata.allow_payout;
          this.customer.card_tokenization = this.customer.card_tokenization ? this.customer.card_tokenization : false;


          // Extract wallet methods for payin
          if (this.customer?.services?.wallets?.methods) {
            const walletMethodsObj = this.customer.services.wallets.methods;
            this.walletMethods = Object.keys(walletMethodsObj ?? {}).map(key => {
              const method = walletMethodsObj ? walletMethodsObj[key] : null;
              return { key, label: method?.name || key };
            });
          } else {
            this.walletMethods = [];
          }

          // Extract bank methods
          if (this.customer?.services?.banks?.methods) {
            const bankMethodsObj = this.customer.services.banks.methods;
            this.bankMethods = Object.keys(bankMethodsObj ?? {}).map(key => {
              const method = bankMethodsObj ? bankMethodsObj[key] : null;
              return { key, label: method?.name || key };
            });
          } else {
            this.bankMethods = [];
          }

          // Extract payout wallet methods
          if (this.customer?.payout_services?.wallets?.methods) {
            const payoutWalletMethodsObj = this.customer.payout_services.wallets.methods;
            this.payoutWalletMethods = Object.keys(payoutWalletMethodsObj ?? {}).map(key => {
              const method = payoutWalletMethodsObj ? payoutWalletMethodsObj[key] : null;
              return { key, label: method?.name || key };
            });
          } else {
            this.payoutWalletMethods = [];
          }

          // Set default selected service and accordion states
          this.setDefaultSelectedService();

        }

        this.isLoading = false;

        // Force change detection to ensure UI updates
        this.cdr.detectChanges();

      },
      error: (error) => {
        console.error('Error loading TDR service data:', error);
        this.isLoading = false;
        this.showErrorToast('Failed to load TDR service data. Please try again.');
        this.cdr.detectChanges();
      }
    });
  }
  setDefaultSelectedService() {
    // Implementation of setting default selected service
    // For example, you might want to set 'creditcard' as default if available
    if (this.customer?.services?.creditcards?.selected) {
      this.selectedtype = 'creditcard';
    } else if (this.customer?.services?.debitcards?.selected) {
      this.selectedtype = 'debitcard';
    } else if (this.customer?.services?.upis?.selected) {
      this.selectedtype = 'upi';
    } else if (this.customer?.services?.banks?.selected) {
      this.selectedtype = 'nb'; // Assuming 'nb' stands for Net Banking
    } else if (this.customer?.services?.wallets?.selected) {
      this.selectedtype = 'wallet';
    } else {
      this.selectedtype = 'creditcard'; // Fallback default
    }
    // You can expand this logic based on your requirements
    // For example, you might want to set initial values for the TDR settings based on the selected service   
  }


}