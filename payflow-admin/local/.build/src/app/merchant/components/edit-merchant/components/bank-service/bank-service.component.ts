/* eslint-disable @typescript-eslint/no-explicit-any */
import { Component, Input, inject, OnInit, ChangeDetectorRef } from '@angular/core';

import { FormsModule } from '@angular/forms';
import { VmsCardComponent } from '../../../../../shared/components/layout-components/vms-card/vms-card.component';
import { VmsFieldGroupComponent } from '../../../../../shared/components/forms-components/vms-field-group/vms-field-group.component';
import { VmsSwitchComponent } from '../../../../../shared/components/forms-components/vms-switch/vms-switch.component';
import { ApiService } from "../../../../../shared/services/api.service";
import { environment } from "../../../../../../environments/environment";
import { Router, ActivatedRoute } from '@angular/router';
import { VmsCheckboxComponent } from "../../../../../shared/components/forms-components/vms-checkbox/vms-checkbox.component";
import { VmsSpinnerComponent } from '../../../../../shared/components/ui-components/vms-spinner/vms-spinner.component';
import { VmsToastComponent } from '../../../../../shared/components/notification-components/vms-toast/vms-toast.component';


interface Customer {
  _id?: string;
  allow_payin: boolean;
  allow_payout: boolean;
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
  payout_services: {
    upis: { selected: boolean };
    neft: { selected: boolean };
    imps: { selected: boolean };
    rtgs: { selected: boolean };
  };
}

@Component({
  selector: 'app-bank-service',
  imports: [
    FormsModule,
    VmsCardComponent,
    VmsFieldGroupComponent,
    VmsSwitchComponent,
    VmsCheckboxComponent,
    VmsSpinnerComponent,
    VmsToastComponent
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



  // Ensure nested payout_services properties exist so the template can bind to them safely
  private ensurePayoutServicesDefaults(): void {
    if (!this.customer?.payout_services) return;
    if (!this.customer.payout_services.upis) this.customer.payout_services.upis = { selected: false };
    if (!this.customer.payout_services.neft) this.customer.payout_services.neft = { selected: false };
    if (!this.customer.payout_services.imps) this.customer.payout_services.imps = { selected: false };
    if (!this.customer.payout_services.rtgs) this.customer.payout_services.rtgs = { selected: false };
  }

  private extractServiceMethods(methodsObj: any): { key: string; label: string }[] {
    return Object.keys(methodsObj ?? {}).map(key => {
      const method = methodsObj ? methodsObj[key] : null;
      return { key, label: method?.name ?? key };
    });
  }

  loadBankServiceData(): void {
    this.isLoading$ = true;
    this.ApiService.get("/merchant/services/byid/" + this.merchantId).subscribe({
      next: (response: any) => {
        console.log('Bank service data loaded:', response);
        if (response?.data) {
          this.customer = response.data.merchantdata;
          this.platform_country = response.data.platform_country;

          this.ensurePayoutServicesDefaults();

          this.walletMethods = this.customer?.services?.wallets?.methods
            ? this.extractServiceMethods(this.customer.services.wallets.methods)
            : [];
          this.bankMethods = this.customer?.services?.banks?.methods
            ? this.extractServiceMethods(this.customer.services.banks.methods)
            : [];
        }
        this.isLoading$ = false;
        this.cdr.detectChanges();
      },
      error: (error) => {
        console.error('Error loading bank service data:', error);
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
            this.loadBankServiceData();
            this.showSuccessToast('Bank services saved successfully!');
          } else {
            // Error in response
            const errorMessage = response?.message ?? 'Failed to save bank services. Please try again.';
            console.error('Save failed:', errorMessage);
            this.showErrorToast(errorMessage);
          }
        },
        error: (error) => {
          clearTimeout(timeoutId); // Clear the timeout since we got a response
          this.isLoading$ = false;
          const errorMessage = error?.message ?? 'An error occurred while saving. Please try again.';
          console.error('Error saving bank services:', error);
          this.showErrorToast(errorMessage);
        }
      });

    } catch (error) {
      clearTimeout(timeoutId); // Clear the timeout since we caught an error
      console.error('Error in save method:', error);
      this.isLoading$ = false;
      this.showErrorToast('An unexpected error occurred. Please try again.');
    }
  }
}
