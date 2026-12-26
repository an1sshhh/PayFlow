
/* eslint-disable @typescript-eslint/no-explicit-any */
import { ChangeDetectorRef, Component, ElementRef, inject, OnDestroy, OnInit, input, viewChild } from '@angular/core';

import { FormsModule } from '@angular/forms';
import { VmsCardComponent } from '../../../../../shared/components/layout-components/vms-card/vms-card.component';
import { VmsFieldGroupComponent } from '../../../../../shared/components/forms-components/vms-field-group/vms-field-group.component';
import { VmsSwitchComponent } from '../../../../../shared/components/forms-components/vms-switch/vms-switch.component';
import { VmsSelectComponent, VmsSelectOption } from '../../../../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsInputComponent } from '../../../../../shared/components/forms-components/vms-input/vms-input.component';
import { MaskedKeyComponent } from "../../../../../shared/masked-key";
import { ApiService } from "../../../../../shared/services/api.service";
import { environment } from "../../../../../../environments/environment";
import { Router, ActivatedRoute } from '@angular/router';
import { VmsSpinnerComponent } from '../../../../../shared/components/ui-components/vms-spinner/vms-spinner.component';
import { VmsToastComponent } from '../../../../../shared/components/notification-components/vms-toast/vms-toast.component';
import { BackendService } from '../../../../../shared/services/backend.service';

interface Currency {
  _id: string;
  code: string;
  name: string;
}

interface Timezone {
  _id: string;
  zoneName: string;
  gmtOffset: number;
  gmtOffsetName: string;
  abbreviation: string;
  tzName: string;
  country: string;
  displayName: string;
  shortDisplay: string;
}

interface Reseller {
  _id: string;
  name: string;
}

interface WhitelabelItem {
  _id: string;
  app_name: string;
  url: string;
  desc: string;
}

interface Customer {
  _id: string;
  name: string;
  email: string;
  contact: string;
  website: string;
  address: string;
  mid: string;
  password: string;
  business_type: string;
  allow_payin: boolean;
  allow_payout: boolean;
  basecurrency: { id: string };
  settelement_currency: { id: string };
  status: { id: string };
  reseller_id: { id: string };
  whitelabel_id: { id: string };
  timezone: string;
  domain_name: string;
}

@Component({
  selector: 'app-basic-merchant',
  imports: [
    FormsModule,
    VmsCardComponent,
    VmsFieldGroupComponent,
    VmsSwitchComponent,
    VmsSelectComponent,
    VmsInputComponent,
    MaskedKeyComponent,
    VmsSpinnerComponent,
    VmsToastComponent
],
  templateUrl: './basic-merchant.component.html',
  styleUrl: './basic-merchant.component.scss'
})
export class BasicMerchantComponent implements OnInit, OnDestroy {
  readonly merchantId = input('');
  id: string | null = null;

  customer: Customer = {
    _id: '',
    name: '',
    email: '',
    contact: '',
    website: '',
    address: '',
    mid: '',
    password: '',
    business_type: '',
    allow_payin: false,
    allow_payout: false,
    basecurrency: '' as any,
    settelement_currency: '' as any,
    status: '' as any,
    reseller_id: '' as any,
    whitelabel_id: '' as any,
    timezone: '' as any,
    domain_name: ''
  };
  pay_message = false;
  isLoading = false;

  // Merchant logo editing
  isLogoUploading = false;
  logoPreviewUrl: string | null = null;
  private logoCacheBuster = Date.now();
  readonly logoFileInput = viewChild<ElementRef<HTMLInputElement>>('logoFileInput');

  // Toast properties
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';

  private readonly ApiService = inject(ApiService);
  private readonly router: Router = inject(Router);
  private readonly activatedRoute = inject(ActivatedRoute);
  private readonly cdr = inject(ChangeDetectorRef);
  API_URL = environment.apiUrl;

  currencies: Currency[] = [];
  reseller: Reseller[] = [];
  whitelabel: WhitelabelItem[] = [];
  timezones: Timezone[] = [];
  filteredTimezones: Timezone[] = [];

  // Options for VMS select components
  currencyOptions: VmsSelectOption[] = [];
  statusOptions: VmsSelectOption[] = [
    { id: 'A', itemName: 'Approved' },
    { id: 'S', itemName: 'Suspended' },
  ];

  resellerOptions: VmsSelectOption[] = [];
  whitelabelOptions: VmsSelectOption[] = [];
  timezoneOptions: VmsSelectOption[] = [];

  private readonly backendService = inject(BackendService);

  ngOnInit(): void {

    if (this.merchantId()) {
      this.loadMerchantBasicDetails();
      this.loadCurrencies();
      this.loadWhitelabels();
      this.loadResellers();
      this.loadTimezones()


    } else {
      this.loadData();
    }
  }
  //load currency api


  loadMerchantBasicDetails(): void {
    this.isLoading = true;
    this.ApiService.get("/merchant/basic/byid/" + this.merchantId()).subscribe({
      next: (response: any) => {
        if (response?.data?.merchantdata) {
          this.customer = response.data.merchantdata;
        }
        this.isLoading = false;
        this.cdr.detectChanges();
      },
      error: (error) => {
        console.error('Error loading merchant data:', error);
        this.showErrorToast('Failed to load merchant data. Please try again.');
        this.isLoading = false;
        this.cdr.detectChanges();
      }
    });
  }

  loadTimezones(): void {
    this.isLoading = true;
    this.backendService.getTimezones().subscribe({
      next: (response: any) => {
        if (response?.items) {
          this.timezones = response.items;
          this.filteredTimezones = this.timezones;
          this.updateTimezoneOptions();

          // Set India as default if no timezone is selected
          if (!this.customer.timezone && this.timezones.length > 0) {
            const indiaTimezone = this.timezones.find((tz: Timezone) =>
              tz.country === 'India' ||
              tz.zoneName === 'Asia/Kolkata' ||
              tz.zoneName === 'Asia/Calcutta' ||
              tz.shortDisplay.toLowerCase().includes('india')
            );

            if (indiaTimezone) {
              this.customer.timezone = indiaTimezone._id;
            } else {
              // Fallback to first timezone if India not found
              this.customer.timezone = this.timezones[0]._id;
            }
          }
        }
        this.isLoading = false;
        this.cdr.detectChanges();
      },
      error: (error) => {
        console.error('Error loading timezones:', error);
        this.showErrorToast('Failed to load timezones. Please refresh the page.');
        this.isLoading = false;
        this.cdr.detectChanges();
      }
    });
  }

  loadData(): void {
    //loadDATA
  }

  loadCurrencies(): void {
    // Using the baseService pattern you provided with the specific URL
    this.isLoading = true;
    const filtermodel = {
      "model": "currencies",
      "fields": ["_id", "code", "name"]
    };

    this.ApiService.post(this.API_URL + "/base/list", filtermodel).subscribe({
      next: (response: any) => {

        if (response?.data?.items) {
          this.currencies = response.data.items;
          this.updateCurrencyOptions();

        }
        this.isLoading = false;
        this.cdr.detectChanges();
      },
      error: (error) => {
        console.error('Error loading currencies:', error);
        this.isLoading = false;
        this.cdr.detectChanges();
      }
    });
  }

  loadResellers(): void {
    this.isLoading = true;
    this.ApiService.get("/reseller/reseller/getResellerList").subscribe({
      next: (response: any) => {

        if (response?.data) {
          this.reseller = response.data;
          this.updateResellerOptions();
        }
        this.isLoading = false;
        this.cdr.detectChanges();
      },
      error: (error) => {
        console.error('Error loading resellers:', error);
        this.isLoading = false;
        this.cdr.detectChanges();
      }
    });
  }

  loadWhitelabels(): void {
    this.isLoading = true;
    this.ApiService.get("/merchant/whitelabel/getWhitelabelList").subscribe({
      next: (response: any) => {

        if (response?.data) {
          this.whitelabel = response.data;
          this.updateWhitelabelOptions();
        }
        this.isLoading = false;
        this.cdr.detectChanges();
      },
      error: (error) => {
        console.error('Error loading whitelabels:', error);
        this.isLoading = false;
        this.cdr.detectChanges();
      }
    });
  }


  updateResellerOptions(): void {
    this.resellerOptions = this.reseller.map(reseller => ({
      id: reseller._id,
      itemName: reseller.name,
      value: reseller._id,
      label: reseller.name
    }));
  }

  updateWhitelabelOptions(): void {
    this.whitelabelOptions = this.whitelabel.map(whitelabel => ({
      id: whitelabel._id,
      itemName: whitelabel.app_name,
      value: whitelabel._id,
      label: whitelabel.app_name
    }));
  }

  updateTimezoneOptions(): void {
    this.timezoneOptions = this.timezones.map(timezone => ({
      id: timezone.zoneName, // Use zoneName instead of _id
      itemName: timezone.shortDisplay,
      value: timezone.zoneName, // Use zoneName instead of _id
      label: timezone.shortDisplay
    }));
  }

  private flattenCustomerForSave(customer: Customer): any {
    return {
      ...customer,
      basecurrency: typeof customer.basecurrency === 'object'
        ? customer.basecurrency.id : customer.basecurrency,
      settelement_currency: typeof customer.settelement_currency === 'object'
        ? customer.settelement_currency.id : customer.settelement_currency,
      status: typeof customer.status === 'object'
        ? customer.status.id : customer.status,
      reseller_id: typeof customer.reseller_id === 'object'
        ? customer.reseller_id.id : customer.reseller_id,
      whitelabel_id: typeof customer.whitelabel_id === 'object'
        ? customer.whitelabel_id.id : customer.whitelabel_id,
      timezone: typeof customer.timezone === 'object' && customer.timezone !== null && 'id' in customer.timezone
        ? (customer.timezone as { id: string }).id : customer.timezone
    };
  }


  save(): void {
    // Name is required and must not be empty/whitespace
    if (!this.customer.name || !this.customer.name.trim()) {
      this.showErrorToast('Merchant name is required and cannot be empty.');
      return;
    }
    // Normalise the trimmed value before saving
    this.customer.name = this.customer.name.trim();
    this.customer.domain_name = (this.customer.domain_name ?? '').trim();

    if (!this.validateForm()) {
      this.showErrorToast('Please fill in all required fields correctly.');
      return;
    }

    this.isLoading = true;
    const payload = this.flattenCustomerForSave(this.customer);


    // Determine API endpoint based on whether it's create or update

    const apiEndpoint = this.API_URL + "/base/create";

    const merchantId = this.merchantId();
    const requestData = merchantId ?
      { model: 'merchant', id: merchantId, data: payload } :
      { model: 'merchant', data: payload };

    this.ApiService.post(apiEndpoint, requestData).subscribe({
      next: (response: any) => {

        this.isLoading = false;

        if (response?.status) {
          const message = this.merchantId() ?
            'Merchant basic details updated successfully!' :
            'Merchant basic details created successfully!';
          this.showSuccessToast(message);
        } else {

          this.showErrorToast(response?.message ?? 'Failed to save merchant details.');
        }
      },
      error: (error) => {
        console.error('Error saving merchant data:', error);
        this.isLoading = false;

        const errorMessage = error?.error?.message ??
          error?.message ??
          'Failed to save merchant details. Please try again.';
        this.showErrorToast(errorMessage);
        this.cdr.detectChanges();
      }
    });
  }

  private validateForm(): boolean {
    // Basic validation - extend as needed
    if (!this.customer.name || !this.customer.email || !this.customer.mid) {
      return false;
    }

    // Email validation
    const emailRegex = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
    if (!emailRegex.test(this.customer.email)) {
      return false;
    }

    return true;
  }

  updateCurrencyOptions(): void {
    this.currencyOptions = this.currencies.map(currency => ({
      id: currency.code,
      itemName: `${currency.name} (${currency.code})`,
      value: currency.code,
      label: `${currency.name} (${currency.code})`
    }));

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

  onImageError(event: Event): void {
    const img = event.target as HTMLImageElement;
    // Set default placeholder image
    img.src = 'assets/images/shop.png';

  }

  ngOnDestroy(): void {
    // Clean up the preview object URL to avoid memory leaks
    this.clearLogoPreview();
  }

  /**
   * Logo source with cache-busting query param so the browser
   * always fetches the latest uploaded logo.
   */
  get logoSrc(): string {
    return `${this.API_URL}/merchant/assets/image/merchant/${this.customer._id}?v=${this.logoCacheBuster}`;
  }

  /**
   * Open the hidden file picker when the edit icon is clicked.
   */
  openLogoPicker(): void {
    this.logoFileInput()?.nativeElement.click();
  }

  /**
   * Handle file selection from the logo picker, validate it and upload it.
   */
  onLogoFileChange(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = ''; // Allow re-selecting the same file later
    if (!file) {
      return;
    }

    if (!this.isValidLogoFile(file)) {
      this.showErrorToast(
        'Please select a valid image file (JPG, JPEG, PNG, GIF, WEBP) up to 5MB.'
      );
      return;
    }

    this.uploadMerchantLogo(file);
  }

  /**
   * Validate that the selected file is an allowed image type and within size limits.
   */
  private isValidLogoFile(file: File): boolean {
    const allowedMimeTypes = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
    const maxSize = 5 * 1024 * 1024; // 5MB
    return allowedMimeTypes.includes(file.type) && file.size <= maxSize;
  }

  /**
   * Upload the new logo via multipart FormData and refresh the logo preview.
   */
  uploadMerchantLogo(file: File): void {
    const merchantId = this.merchantId();
    if (!merchantId) {
      this.showErrorToast('Merchant ID is missing. Cannot update the logo.');
      return;
    }

    this.isLogoUploading = true;

    // Show the selected file immediately while the upload is in progress
    if (this.logoPreviewUrl) {
      URL.revokeObjectURL(this.logoPreviewUrl);
    }
    this.logoPreviewUrl = URL.createObjectURL(file);
    this.cdr.detectChanges();

    const formData = new FormData();
    formData.append('merchant_logo', file, file.name);

    this.ApiService.postFormData(`/merchant/logo/${merchantId}`, formData).subscribe({
      next: (response: any) => {
        this.isLogoUploading = false;
        this.clearLogoPreview();
        if (response?.status) {
          // Cache-bust so the served logo reflects the new image
          this.logoCacheBuster = Date.now();
          this.showSuccessToast('Merchant logo updated successfully!');
        } else {
          this.showErrorToast(response?.message ?? 'Failed to update merchant logo.');
        }
        this.cdr.detectChanges();
      },
      error: (error) => {
        console.error('Error updating merchant logo:', error);
        this.isLogoUploading = false;
        this.clearLogoPreview();
        const errorMessage =
          error?.error?.message ??
          error?.message ??
          'Failed to update merchant logo. Please try again.';
        this.showErrorToast(errorMessage);
        this.cdr.detectChanges();
      }
    });
  }

  /**
   * Release the temporary preview object URL so the img falls back to logoSrc.
   */
  private clearLogoPreview(): void {
    if (this.logoPreviewUrl) {
      URL.revokeObjectURL(this.logoPreviewUrl);
      this.logoPreviewUrl = null;
    }
  }
}


