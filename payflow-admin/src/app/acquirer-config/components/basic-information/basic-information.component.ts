import { Component, computed, input } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';

import {
  PfCheckboxComponent,
  PfFieldGroupComponent,
  PfIconComponent,
  PfInputComponent,
  PfMultiSelectComponent,
  PfSelectComponent,
  PfSpinnerComponent,
} from '../../../shared/components';
import { CURRENCY_OPTIONS, PaymentMethod, SelectOption } from '../../../shared/models';
import { AcquirerModalMode } from '../../acquirer-config.models';
import {
  ACQUIRER_PROFILE_STATUS_OPTIONS,
  ACQUIRER_SERVICES,
  PAYIN_INTEGRATION_OPTIONS,
  serviceLabel,
} from '../../acquirer-config.service';
import { AcquirerForm } from '../edit-acquirer/acquirer-form';
import { AcquirerProfileForm, NO_BRACES_MESSAGE } from '../edit-acquirer/acquirer-profile-form';

/**
 * "Basic Information" tab: identity, integration type, base currency, status,
 * priority, downtime count, services and currencies.
 */
@Component({
  selector: 'app-basic-information',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfCheckboxComponent,
    PfFieldGroupComponent,
    PfIconComponent,
    PfInputComponent,
    PfMultiSelectComponent,
    PfSelectComponent,
    PfSpinnerComponent,
  ],
  templateUrl: './basic-information.component.html',
  styleUrls: ['./basic-information.component.scss'],
})
export class BasicInformationComponent {
  readonly form = input.required<AcquirerForm>();
  /** Acquirer code: fixed, it identifies the acquirer's client in the API's code. */
  readonly code = input.required<string>();
  readonly selectedServices = input<readonly PaymentMethod[]>([]);
  /** Reference-panel settings (integration type, base currency, downtime count). */
  readonly profile = input<AcquirerProfileForm | null>(null);
  readonly mode = input<AcquirerModalMode>('edit');
  protected readonly integrationOptions = PAYIN_INTEGRATION_OPTIONS;
  /** Base Currency options from the API (falls back to the PayFlow currencies). */
  readonly baseCurrencyOptions = input<SelectOption<string>[]>(CURRENCY_OPTIONS);
  readonly profileLoading = input<boolean>(false);

  protected readonly services = ACQUIRER_SERVICES;
  /** Without the profile form: Active / Suspended on `enabled`. */
  protected readonly statusOptions: SelectOption<boolean>[] = [
    { value: true, label: 'Active' },
    { value: false, label: 'Suspended' },
  ];
  protected readonly profileStatusOptions = ACQUIRER_PROFILE_STATUS_OPTIONS;
  protected readonly currencyOptions = CURRENCY_OPTIONS;
  protected readonly noBracesMessage = NO_BRACES_MESSAGE;

  protected readonly isCreate = computed(() => this.mode() === 'create');
  protected readonly labels = computed(() => this.selectedServices().map(serviceLabel));
  protected readonly hasServices = computed(() => this.labels().length > 0);
  protected readonly selectedLabels = computed(() => this.labels().join(', '));
}
