import { Component, computed, input, output } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';

import {
  PfButtonComponent,
  PfEmptyStateComponent,
  PfFieldGroupComponent,
  PfInputComponent,
  PfNotificationBannerComponent,
  PfSpinnerComponent,
} from '../../../shared/components';
import { PaymentMethod } from '../../../shared/models';
import {
  ACQUIRER_METHOD_CODE_MESSAGE,
  AcquirerMethodGroup,
  AcquirerProfileForm,
  NO_BRACES_MESSAGE,
} from '../edit-acquirer/acquirer-profile-form';

interface MopRow {
  id: string;
  /** "Name (Wallet)", "Name (Bank) - inactive". */
  label: string;
  group: AcquirerMethodGroup;
}

/**
 * "MOP Settings" tab: the acquirer's own mode-of-payment code and description of every
 * wallet and bank, for the Wallets and Net Banking services selected in Basic Information.
 * A blank code means the PayFlow master code is sent to the acquirer.
 */
@Component({
  selector: 'app-mop-settings',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfButtonComponent,
    PfEmptyStateComponent,
    PfFieldGroupComponent,
    PfInputComponent,
    PfNotificationBannerComponent,
    PfSpinnerComponent,
  ],
  templateUrl: './mop-settings.component.html',
  styleUrls: ['./mop-settings.component.scss'],
})
export class MopSettingsComponent {
  readonly profile = input.required<AcquirerProfileForm>();
  readonly selectedServices = input<readonly PaymentMethod[]>([]);
  readonly loading = input<boolean>(false);
  /** Load error of the services, shown with a Retry. */
  readonly error = input<string | null>(null);

  readonly retry = output<void>();

  protected readonly codeMessage = ACQUIRER_METHOD_CODE_MESSAGE;
  protected readonly noBracesMessage = NO_BRACES_MESSAGE;

  protected readonly wallets = computed(() => this.selectedServices().includes('wallet'));
  protected readonly banks = computed(() => this.selectedServices().includes('netbanking'));

  /** Wallets first, then banks, as the reference lists them. */
  protected readonly rows = computed<MopRow[]>(() => {
    // Read once loading is over (the template shows a spinner until then): the method arrays
    // are replaced while `loading` is true, and the tab is re-created on every visit.
    this.loading();
    const profile = this.profile();
    const row = (group: AcquirerMethodGroup, service: string, prefix: string): MopRow => ({
      id: `${prefix}-${group.controls.key.value}`,
      label:
        `${group.controls.name.value} (${service})` +
        (group.controls.active.value ? '' : ' - inactive'),
      group,
    });
    return [
      ...(this.wallets()
        ? profile.controls.wallets.controls.map((group) => row(group, 'Wallet', 'wallet'))
        : []),
      ...(this.banks()
        ? profile.controls.banks.controls.map((group) => row(group, 'Bank', 'bank'))
        : []),
    ];
  });
}
