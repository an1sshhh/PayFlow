import { Component, computed, input, output } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';

import {
  PfButtonComponent,
  PfCardComponent,
  PfCheckboxComponent,
  PfEmptyStateComponent,
  PfNotificationBannerComponent,
  PfSpinnerComponent,
} from '../../../shared/components';
import { PaymentMethod } from '../../../shared/models';
import { AcquirerProfileForm } from '../edit-acquirer/acquirer-profile-form';

/**
 * "Services Mapping" tab: which wallets and which banks the acquirer serves, shown for the
 * Wallets and Net Banking services selected in Basic Information. For an existing acquirer the
 * rows are every active master plus the stored ones whose master is now inactive (marked), as
 * `GET gateways/:code/services` lists them.
 */
@Component({
  selector: 'app-services-mapping',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfButtonComponent,
    PfCardComponent,
    PfCheckboxComponent,
    PfEmptyStateComponent,
    PfNotificationBannerComponent,
    PfSpinnerComponent,
  ],
  templateUrl: './services-mapping.component.html',
  styleUrls: ['./services-mapping.component.scss'],
})
export class ServicesMappingComponent {
  readonly profile = input.required<AcquirerProfileForm>();
  readonly selectedServices = input<readonly PaymentMethod[]>([]);
  readonly loading = input<boolean>(false);
  /** Load error of the services, shown with a Retry. */
  readonly error = input<string | null>(null);

  readonly retry = output<void>();

  protected readonly wallets = computed(() => this.selectedServices().includes('wallet'));
  protected readonly banks = computed(() => this.selectedServices().includes('netbanking'));
  /** Read after each load (the rows are replaced while `loading` is true). */
  protected readonly hasInactive = computed(() => {
    this.loading();
    const controls = this.profile().controls;
    return [
      ...(this.wallets() ? controls.wallets.controls : []),
      ...(this.banks() ? controls.banks.controls : []),
    ].some((group) => !group.controls.active.value);
  });
}
