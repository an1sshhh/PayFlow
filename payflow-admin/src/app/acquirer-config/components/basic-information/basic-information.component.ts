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
import { AcquirerModalMode, AcquirerPayType } from '../../acquirer-config.models';
import {
  ACQUIRER_PROFILE_STATUS_OPTIONS,
  ACQUIRER_SERVICES,
  PAY_TYPE_OPTIONS,
  serviceLabel,
} from '../../acquirer-config.service';
import { AcquirerForm } from '../edit-acquirer/acquirer-form';
import { AcquirerProfileForm, NO_BRACES_MESSAGE } from '../edit-acquirer/acquirer-profile-form';

/**
 * "Basic Information" tab: identity, pay type, integration type, base currency, status,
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
  /** Reference-panel settings (pay type, integration type, base currency, downtime count). */
  readonly profile = input<AcquirerProfileForm | null>(null);
  readonly mode = input<AcquirerModalMode>('edit');
  readonly payType = input<AcquirerPayType>('pay_in');
  /** Selected services of the pay type; defaults to the PayFlow services. */
  readonly serviceLabels = input<readonly string[] | null>(null);
  readonly integrationOptions = input<SelectOption<string>[]>([]);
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
  protected readonly payTypeOptions = PAY_TYPE_OPTIONS;
  protected readonly noBracesMessage = NO_BRACES_MESSAGE;

  protected readonly isCreate = computed(() => this.mode() === 'create');
  protected readonly isPayOut = computed(() => this.payType() === 'pay_out');
  protected readonly labels = computed(
    () => this.serviceLabels() ?? this.selectedServices().map(serviceLabel),
  );
  protected readonly hasServices = computed(() => this.labels().length > 0);
  protected readonly selectedLabels = computed(() => this.labels().join(', '));
  protected readonly integrationLabel = computed(() =>
    this.isPayOut() ? 'Payout integration type' : 'Integration type',
  );
}
