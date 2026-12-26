import { Component, OnInit, OnChanges, SimpleChanges, input } from '@angular/core';

import { FormsModule } from '@angular/forms';
import { VmsInputComponent } from '../../../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsTextAreaComponent } from '../../../../shared/components/forms-components/vms-text-area/vms-text-area.component';

@Component({
  selector: 'app-about-company',
  standalone: true,
  imports: [
    FormsModule,
    VmsInputComponent,
    VmsTextAreaComponent
],
  templateUrl: './about-company.component.html',
  styleUrl: './about-company.component.scss'
})
export class AboutCompanyComponent implements OnInit, OnChanges {
  readonly registrationData = input<any>(null);

  // Local properties for two-way binding
  aboutCompany: string = '';
  aboutUs: string = '';
  contactUs: string = '';
  privacyPolicy: string = '';
  tandc: string = '';
  cancellationRefundPolicy: string = '';

  constructor() {}
isLoading: boolean = false;
  ngOnInit() {
    this.updateLocalProperties();
  }

  ngOnChanges(changes: SimpleChanges) {
    if (changes['registrationData']) {
      this.updateLocalProperties();
    }
  }

  private updateLocalProperties() {
    const registrationData = this.registrationData();
    if (registrationData) {
      this.aboutCompany = registrationData.about_company || '';
      this.aboutUs = registrationData.about_us || '';
      this.contactUs = registrationData.contact_us || '';
      this.privacyPolicy = registrationData.privacy_policy || '';
      this.tandc = registrationData.tandc || '';
      this.cancellationRefundPolicy = registrationData.cancellation_refund_policy || '';
    }
  }

  // Helper method to validate URL format (optional)
  isValidUrl(url: string): boolean {
    if (!url) return false;
    try {
      new URL(url);
      return true;
    } catch {
      return false;
    }
  }

  // Helper method to get URL validation status (optional)
  getUrlValidationClass(url: string): string {
    if (!url) return '';
    return this.isValidUrl(url) ? 'valid-url' : 'invalid-url';
  }
}