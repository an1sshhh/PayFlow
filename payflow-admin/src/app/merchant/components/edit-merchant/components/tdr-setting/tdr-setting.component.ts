/* eslint-disable @typescript-eslint/no-inferrable-types */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { ChangeDetectorRef, Component, computed, inject, Input, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { KeyValuePipe, NgTemplateOutlet } from '@angular/common';

import { ApiService } from "../../../../../shared/services/api.service";
import { sectionEdits } from '../../merchant-edits';
import { money } from '../../merchant-facts';
import { InlineFieldComponent, SIGN_ROOM } from '../fees-safety/inline-field.component';
import { currencySign, merchantCurrency } from '../fees-safety/merchant-currency';
import { environment } from "../../../../../../environments/environment";
import { ActivatedRoute } from '@angular/router';
import { PfSectionComponent, PfSpinnerComponent, PfToastComponent } from '../../../../../ui/layout';
import { PfInputComponent, PfSelectComponent, type PfSelectOption } from '../../../../../ui/forms';
import { PfTabsComponent, type TableColumn } from '../../../../../ui/data';
import { PfIconComponent } from '../../../../../ui';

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
}

@Component({
  selector: 'app-tdr-setting',
  imports: [
    FormsModule,
    InlineFieldComponent,
    KeyValuePipe,
    NgTemplateOutlet,
    PfIconComponent,
    PfInputComponent,
    PfSectionComponent,
    PfSelectComponent,
    PfSpinnerComponent,
    PfTabsComponent,
    PfToastComponent,
  ],
  templateUrl: './tdr-setting.component.html',
  styleUrl: './tdr-setting.component.scss'
})
export class TdrSettingComponent implements OnInit {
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

  // Sanitizes TDR/fee values keyed by property name (used for wallet/bank
  // method maps where the property name determines whether it's a percentage
  // field like 'gst' or a plain amount field).
  private sanitizeTdrValue(prop: string, value: any): any {
    const tdrFieldPattern = /^(above|below|abovecharge|belowcharge|fixedfees|gst|percentfees)$/i;
    if (!tdrFieldPattern.test(prop)) return value;
    return /^gst$/i.test(prop) ? this.clampPercentage(value) : this.clampNonNegative(value);
  }

  /** The stored fee of a card type, wallet or bank, for the template. */
  protected fee(value: unknown): any {
    return value ?? {};
  }

  /** Every fee field is changed here, so none can become negative. */
  protected setFee(fee: any, prop: string, value: any): void {
    fee[prop] = this.sanitizeTdrValue(prop, value);
  }

  /** The type is stored as its id, or as the whole option once it was picked here. Anything but percent counts as fixed. */
  protected isPercent(type: any): boolean {
    return (type?.id ?? type) === 'percent';
  }

  protected amount(value: unknown): string {
    return money(value, this.currency() || undefined);
  }

  protected chargeWords(fee: any, side: 'above' | 'below'): string {
    const value = fee[side + 'charge'];
    return this.isPercent(fee[side + 'type']) ? `${Number(value) || 0}%` : this.amount(value);
  }

  /** "₹12 up to ₹2,000, 1.5% above that, plus ₹3 each time" */
  protected feeWords(value: unknown): string {
    const fee = this.fee(value);
    const first = Number(fee.above) > 0
      ? `${this.chargeWords(fee, 'below')} up to ${this.amount(fee.above)}, ${this.chargeWords(fee, 'above')} above that`
      : `${this.chargeWords(fee, 'above')} on each payment`;
    return Number(fee.fixedfees) > 0 ? `${first}, plus ${this.amount(fee.fixedfees)} each time` : first;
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
    }
  };
  platform_country = '';
  selectedtype = 'creditcard';

  walletMethods: WalletMethod[] = [];
  bankMethods: BankMethod[] = [];

  // Form state
  hasUnsavedChanges = false;

  private readonly apiService = inject(ApiService);
  private readonly activatedRoute = inject(ActivatedRoute);
  private readonly cdr = inject(ChangeDetectorRef);

  private readonly currency = merchantCurrency(() => this.merchantId);
  protected readonly sign = computed(() => currencySign(this.currency()));
  protected readonly signRoom = SIGN_ROOM;

  API_URL = environment.apiUrl;

  chargeTypes: PfSelectOption[] = [
    { id: 'percent', itemName: 'Percent (%)' },
    { id: 'fixed', itemName: 'Fixed Amount' }
  ];
  isLoading: boolean = false;
  payinTypes: any;
  creditCardColumns!: TableColumn[];

  readonly edits = sectionEdits({
    id: 'tdr',
    read: () => ({ customer: this.customer }),
    write: value => Object.assign(this, value),
    place: 'fees/payment',
    load: () => this.loadTdrServiceData(),
    // Its errors are shown and reported below; the promise is for callers that wait.
    save: () => void this.save().catch(() => undefined),
  });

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

  /** The open card type or UPI. */
  protected get openService(): any {
    const s = this.customer?.services;
    return { creditcard: s?.creditcards, debitcard: s?.debitcards, upi: s?.upis }[this.selectedtype];
  }

  /** The payment methods to choose from. None while pay-in is off. */
  protected get tabs(): { type: string; label: string }[] {
    return this.customer.allow_payin && this.customer.services ? this.services.filter(service => service.selected) : [];
  }

  protected get openTab(): number {
    return this.tabs.findIndex(tab => tab.type === this.selectedtype);
  }

  protected get methodName(): string {
    return this.services.find(service => service.type === this.selectedtype)?.label ?? '';
  }

  /** The payment methods, in this order. */
  get services(): { type: string; label: string; selected: boolean }[] {
    const s = this.customer?.services;
    return [
      { type: 'creditcard', label: 'Credit card', selected: !!s?.creditcards?.selected },
      { type: 'debitcard', label: 'Debit card', selected: !!s?.debitcards?.selected },
      { type: 'upi', label: 'UPI', selected: !!s?.upis?.selected },
      { type: 'wallet', label: 'Wallets', selected: !!s?.wallets?.selected },
      { type: 'nb', label: 'Net banking', selected: !!s?.banks?.selected },
    ];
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
          this.edits.failed('The save took too long. Try again.');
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
              this.edits.saved();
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
              this.edits.failed(errorMessage);
              reject(new Error(errorMessage));
            }
          },
          error: (error) => {
            clearTimeout(timeoutId); // Clear the timeout since we got a response
            console.error('Error saving TDR settings:', error);
            this.isLoading = false;
            const errorMessage = error?.message || 'An error occurred while saving. Please try again.';
            this.showErrorToast(errorMessage);
            this.edits.failed(errorMessage);
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        });

      } catch (error) {
        clearTimeout(timeoutId); // Clear the timeout since we caught an error
        console.error('Error in save method:', error);
        this.isLoading = false;
        this.showErrorToast('An unexpected error occurred. Please try again.');
        this.edits.failed('An unexpected error occurred. Please try again.');
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }


  loadTdrServiceData(): void {
    this.isLoading = true;
    this.edits.keep();

    this.apiService.get("/merchant/services/byid/" + this.merchantId).subscribe({
      next: (response: any) => {
        if (response?.data?.merchantdata) {
          this.customer = { ...response.data.merchantdata };
          this.platform_country = response.data.platform_country;
          this.customer.allow_payin = response.data.merchantdata.allow_payin;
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

          // Set default selected service and accordion states
          this.setDefaultSelectedService();
          this.edits.loaded();
        } else {
          this.edits.notLoaded();
        }

        this.isLoading = false;

        // Force change detection to ensure UI updates
        this.cdr.detectChanges();

      },
      error: (error) => {
        console.error('Error loading TDR service data:', error);
        this.edits.notLoaded();
        this.isLoading = false;
        this.showErrorToast('Failed to load TDR service data. Please try again.');
        this.cdr.detectChanges();
      }
    });
  }
  setDefaultSelectedService() {
    // A reload, such as after saving, leaves the open method open.
    if (this.services.some(service => service.type === this.selectedtype && service.selected)) return;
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