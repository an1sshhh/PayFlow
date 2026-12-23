import { Component, input } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';

import {
  PfButtonComponent,
  PfEmptyStateComponent,
  PfInputComponent,
  PfSelectComponent,
  PfTextAreaComponent,
} from '../../../../shared/components';
import { COUNTRY_OPTIONS } from '../../../../payment-method/payment-method.countries';
import {
  BUSINESS_TYPE_OPTIONS,
  CURRENT_GATEWAY_OPTIONS,
  EMPLOYEE_OPTIONS,
  FUNDED_OPTIONS,
  MONTHLY_VOLUME_OPTIONS,
  OnboardingForm,
  contactGroup,
} from '../create-merchant.models';

/** One section of the optional Create Merchant details: profile extras, bank, GST or contacts. */
@Component({
  selector: 'app-onboarding-details',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfButtonComponent,
    PfEmptyStateComponent,
    PfInputComponent,
    PfSelectComponent,
    PfTextAreaComponent,
  ],
  templateUrl: './onboarding-details.component.html',
  styleUrls: ['./onboarding-details.component.scss'],
})
export class OnboardingDetailsComponent {
  readonly form = input.required<OnboardingForm>();
  readonly section = input.required<'profile' | 'bank' | 'gst' | 'contacts'>();

  // A copy, not the bare import: in the Vitest bundle a class field set to an identifier
  // imported from a shared chunk reads as undefined.
  protected readonly countryOptions = [...COUNTRY_OPTIONS];
  protected readonly businessTypes = BUSINESS_TYPE_OPTIONS;
  protected readonly volumes = MONTHLY_VOLUME_OPTIONS;
  protected readonly employees = EMPLOYEE_OPTIONS;
  protected readonly gateways = CURRENT_GATEWAY_OPTIONS;
  protected readonly funded = FUNDED_OPTIONS;

  protected addContact(): void {
    this.form().controls.contacts.push(contactGroup());
  }

  protected removeContact(index: number): void {
    this.form().controls.contacts.removeAt(index);
  }
}
