/* eslint-disable @typescript-eslint/no-explicit-any */
import { Component, Input, inject, OnInit, ChangeDetectorRef } from '@angular/core';

import { FormsModule } from '@angular/forms';
import {
  PfCheckboxComponent, PfEmptyStateComponent, PfSectionComponent, PfSpinnerComponent, PfSwitchComponent, PfToastComponent,
} from '../../../../../ui';
import { SettingRowComponent } from '../developers/setting-row.component';
import { ApiService } from "../../../../../shared/services/api.service";
import { sectionEdits } from '../../merchant-edits';
import { environment } from "../../../../../../environments/environment";
import { Router, ActivatedRoute } from '@angular/router';


interface Customer {
  _id?: string;
  allow_payin: boolean;
  is_qr_code: boolean;
  is_bank_transfer: boolean;
  is_subscription: boolean;
  card_tokenization: boolean;
  services: {
    creditcards: { selected: boolean, methods: any };
    debitcards: { selected: boolean };
    banks: { selected: boolean, methods: any };
    wallets: { selected: boolean, methods: any };
    qr: { selected: boolean };
    upis: { selected: boolean };
    banktransfer: { selected: boolean };

  };
}

@Component({
  selector: 'app-bank-service',
  imports: [
    FormsModule,
    PfCheckboxComponent,
    PfEmptyStateComponent,
    PfSectionComponent,
    PfSpinnerComponent,
    PfSwitchComponent,
    PfToastComponent,
    SettingRowComponent,
  ],
  templateUrl: './bank-service.component.html',
  styleUrl: './bank-service.component.scss'
})
export class BankServiceComponent implements OnInit {
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  @Input() merchantId = '';
  id: string | null = null;
  activeTabId = 2;
  platform_country = 'INDIA';
  isLoading$ = false;

  customer: Customer | null = null;
  walletMethods: { key: string, label: string }[] = [];
  bankMethods: { key: string, label: string }[] = [];

  readonly edits = sectionEdits({
    id: 'bank',
    read: () => ({ customer: this.customer }),
    write: value => Object.assign(this, value),
    place: 'payments/methods',
    load: () => this.loadBankServiceData(),
    save: () => this.save(),
  });

  // Toast properties
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';

  private readonly ApiService = inject(ApiService);
  private readonly router: Router = inject(Router);
  private readonly activatedRoute = inject(ActivatedRoute);
  private readonly cdr = inject(ChangeDetectorRef);
  API_URL = environment.apiUrl;

  constructor() {

  }
  ngOnInit(): void {
    this.activatedRoute.paramMap.subscribe(param => {

      this.id = param.get('id');
      this.merchantId = this.id ? this.id : '';
    });

    if (this.merchantId) {
      this.loadBankServiceData();
    }
  }



  protected openDetails(): void {
    void this.router.navigate([], { relativeTo: this.activatedRoute, queryParams: { area: 'business', tab: 'details' } });
  }

  /** Methods this merchant's record has no entry for. They have no switch, so the page names them. */
  protected get missingMethods(): string {
    const services: Partial<Record<string, unknown>> = { ...this.customer?.services };
    const names = { creditcards: 'credit cards', debitcards: 'debit cards', upis: 'UPI', wallets: 'wallets', banks: 'net banking' };
    return Object.entries(names).filter(([key]) => !services[key]).map(([, name]) => name).join(', ');
  }

  private extractServiceMethods(methodsObj: any): { key: string; label: string }[] {
    return Object.keys(methodsObj ?? {}).map(key => {
      const method = methodsObj ? methodsObj[key] : null;
      return { key, label: method?.name ?? key };
    });
  }

  loadBankServiceData(): void {
    this.isLoading$ = true;
    this.edits.keep();
    this.ApiService.get("/merchant/services/byid/" + this.merchantId).subscribe({
      next: (response: any) => {
        console.log('Bank service data loaded:', response);
        if (response?.data) {
          this.customer = response.data.merchantdata;
          this.platform_country = response.data.platform_country;

          this.walletMethods = this.customer?.services?.wallets?.methods
            ? this.extractServiceMethods(this.customer.services.wallets.methods)
            : [];
          this.bankMethods = this.customer?.services?.banks?.methods
            ? this.extractServiceMethods(this.customer.services.banks.methods)
            : [];
          this.edits.loaded();
        } else {
          this.edits.notLoaded();
        }
        this.isLoading$ = false;
        this.cdr.detectChanges();
      },
      error: (error) => {
        console.error('Error loading bank service data:', error);
        this.edits.notLoaded();
        this.isLoading$ = false;
        this.showErrorToast('Failed to load bank service data. Please try again.');
        this.cdr.detectChanges();
      }
    });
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

  save(): void {
    if (!this.customer) {
      this.showErrorToast('No bank service data available to save.');
      return;
    }

    this.isLoading$ = true;

    // Safety timeout to prevent infinite loading
    const timeoutId = setTimeout(() => {
      if (this.isLoading$) {
        console.warn('Save operation timed out, resetting loading state');
        this.isLoading$ = false;
        this.showErrorToast('Save operation timed out. Please try again.');
        this.edits.failed('The save took too long. Try again.');
      }
    }, 30000); // 30 second timeout

    try {
      const payload = {
        _id: this.customer._id ?? this.merchantId,
        ...this.customer
      };

      this.ApiService.post(this.API_URL + "/base/create", {
        model: 'merchant',
        data: payload
      }).subscribe({
        next: (response: any) => {
          clearTimeout(timeoutId); // Clear the timeout since we got a response
          this.isLoading$ = false;

          if (response?.status !== false) {
            // Success case - reload the data to reflect changes
            this.edits.saved();
            this.loadBankServiceData();
            this.showSuccessToast('Bank services saved successfully!');
          } else {
            // Error in response
            const errorMessage = response?.message ?? 'Failed to save bank services. Please try again.';
            console.error('Save failed:', errorMessage);
            this.showErrorToast(errorMessage);
            this.edits.failed(errorMessage);
          }
        },
        error: (error) => {
          clearTimeout(timeoutId); // Clear the timeout since we got a response
          this.isLoading$ = false;
          const errorMessage = error?.message ?? 'An error occurred while saving. Please try again.';
          console.error('Error saving bank services:', error);
          this.showErrorToast(errorMessage);
          this.edits.failed(errorMessage);
        }
      });

    } catch (error) {
      clearTimeout(timeoutId); // Clear the timeout since we caught an error
      console.error('Error in save method:', error);
      this.isLoading$ = false;
      this.showErrorToast('An unexpected error occurred. Please try again.');
      this.edits.failed('An unexpected error occurred. Please try again.');
    }
  }
}
