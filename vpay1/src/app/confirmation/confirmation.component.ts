import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';

import {
  IconName,
  PfApiPendingBannerComponent,
  PfCardComponent,
  PfEmptyStateComponent,
  PfIconComponent,
  PfListViewComponent,
  PfPageHeaderComponent,
  PfSpinnerComponent,
} from '../shared/components';
import { ApiError } from '../shared/services/api.service';
import { ToasterService } from '../shared/services/toaster.service';
import { apiErrorMessage, isApiPending } from '../shared/utils/api-pending.util';
import { ConfirmationOrder, ConfirmationTone } from './confirmation.models';
import { ConfirmationService } from './confirmation.service';

const TONE_ICONS: Record<ConfirmationTone, IconName> = {
  success: 'check-circle',
  failed: 'x-circle',
  pending: 'alert-circle',
};

/** Public payment callback page: /callback/confirmation/:id. */
@Component({
  selector: 'app-confirmation',
  standalone: true,
  imports: [
    PfPageHeaderComponent,
    PfApiPendingBannerComponent,
    PfCardComponent,
    PfEmptyStateComponent,
    PfIconComponent,
    PfListViewComponent,
    PfSpinnerComponent,
  ],
  templateUrl: './confirmation.component.html',
  styleUrls: ['./confirmation.component.scss'],
})
export class ConfirmationComponent implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly service = inject(ConfirmationService);
  private readonly toaster = inject(ToasterService);

  protected readonly apiPending = signal(false);
  protected readonly loading = signal(true);
  protected readonly orderId = signal('');
  protected readonly order = signal<ConfirmationOrder | null>(null);

  protected readonly outcome = computed(() => {
    const order = this.order();
    return order ? this.service.outcome(order) : null;
  });
  protected readonly outcomeIcon = computed<IconName>(() => {
    const outcome = this.outcome();
    return outcome ? TONE_ICONS[outcome.tone] : 'info';
  });
  protected readonly details = computed(() => {
    const order = this.order();
    return order ? this.service.details(order) : [];
  });

  ngOnInit(): void {
    this.orderId.set(this.route.snapshot.paramMap.get('id') ?? '');
    this.load();
  }

  private load(): void {
    this.loading.set(true);
    this.service.load(this.orderId()).subscribe({
      next: (order) => {
        this.order.set(order);
        this.loading.set(false);
      },
      error: (error: unknown) => {
        this.order.set(null);
        this.loading.set(false);
        if (isApiPending(error)) {
          this.apiPending.set(true);
          return;
        }
        // A token the API does not know is shown as "Order Not Found", not as an error.
        if (!(error instanceof ApiError && error.status === 404)) {
          this.toaster.error(apiErrorMessage(error));
        }
      },
    });
  }
}
