import { Component, computed, input, signal } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';

import {
  PfCardComponent,
  PfEmptyStateComponent,
  PfFieldGroupComponent,
  PfInputComponent,
  PfTab,
  PfTabsComponent,
} from '../../../shared/components';
import { PaymentMethod } from '../../../shared/models';
import { serviceLabel } from '../../acquirer-config.service';
import { AcquirerForm } from '../edit-acquirer/acquirer-form';

/**
 * "TDR Settings" tab: the fee of each selected service, a percentage of the amount plus a fixed
 * fee per payment. A service that is not selected is not offered (its fee is sent as null).
 */
@Component({
  selector: 'app-tdr',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfCardComponent,
    PfEmptyStateComponent,
    PfFieldGroupComponent,
    PfInputComponent,
    PfTabsComponent,
  ],
  templateUrl: './tdr.component.html',
  styleUrls: ['./tdr.component.scss'],
})
export class TdrComponent {
  readonly form = input.required<AcquirerForm>();
  readonly selectedServices = input<readonly PaymentMethod[]>([]);

  private readonly picked = signal<string>('');

  protected readonly tabs = computed<PfTab[]>(() =>
    this.selectedServices().map((method) => ({ id: method, label: serviceLabel(method) })),
  );
  /** The picked sub-tab while its service stays selected, else the first service. */
  protected readonly activeService = computed<PaymentMethod | null>(() => {
    const services = this.selectedServices();
    const picked = services.find((method) => method === this.picked());
    return picked ?? services[0] ?? null;
  });
  protected readonly activeLabel = computed(() => {
    const method = this.activeService();
    return method ? serviceLabel(method) : '';
  });

  protected selectService(id: string): void {
    this.picked.set(id);
  }
}
