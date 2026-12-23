import { Component, effect, input } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';

import { PfInputComponent, PfTextAreaComponent } from '../../../../shared/components';
import { RegistrationDetail } from '../../reg-newreq.models';

/** About Your Company tab: policy page URLs and the company description (read-only). */
@Component({
  selector: 'app-about-company',
  standalone: true,
  imports: [ReactiveFormsModule, PfInputComponent, PfTextAreaComponent],
  templateUrl: './about-company.component.html',
  styleUrls: ['./about-company.component.scss'],
})
export class AboutCompanyComponent {
  readonly registrationData = input<RegistrationDetail | null>(null);

  protected readonly form = new FormGroup({
    aboutUs: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
    contactUs: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
    privacyPolicy: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
    tandc: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
    cancellationRefundPolicy: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
    aboutCompany: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
  });

  constructor() {
    effect(() => {
      const data = this.registrationData();
      this.form.reset({
        aboutUs: data?.about_us ?? '',
        contactUs: data?.contact_us ?? '',
        privacyPolicy: data?.privacy_policy ?? '',
        tandc: data?.tandc ?? '',
        cancellationRefundPolicy: data?.cancellation_refund_policy ?? '',
        aboutCompany: data?.about_company ?? '',
      });
    });
  }
}
