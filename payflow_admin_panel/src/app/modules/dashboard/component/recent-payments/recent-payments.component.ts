import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { Router } from '@angular/router';

import {
  PfButtonComponent,
  PfCardComponent,
  PfNotificationBannerComponent,
  PfTableColumn,
  PfTableComponent,
} from '../../../../shared/components';
import { Payment } from '../../../../shared/models';
import { gatewayLabel, humanize } from '../../../../shared/utils';

/** The latest payments with a link to each payment and to the full list. */
@Component({
  selector: 'app-recent-payments',
  standalone: true,
  imports: [PfButtonComponent, PfCardComponent, PfNotificationBannerComponent, PfTableComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './recent-payments.component.html',
  styleUrls: ['./recent-payments.component.scss'],
})
export class RecentPaymentsComponent {
  private readonly router = inject(Router);

  readonly payments = input<readonly Payment[]>([]);
  readonly loading = input<boolean>(false);
  readonly error = input<string | null>(null);
  readonly showMerchant = input<boolean>(false);

  protected readonly columns = computed<PfTableColumn<Payment>[]>(() => [
    {
      key: 'id',
      label: 'Payment',
      type: 'code',
      subKey: 'orderId',
      link: (row) => ['/transactions', row.id],
    },
    { key: 'amount', label: 'Amount', type: 'money', align: 'right' },
    { key: 'status', label: 'Status', type: 'badge', badgeDomain: 'payment' },
    {
      key: 'gatewayCode',
      label: 'Gateway',
      format: (row) =>
        row.gatewayCode
          ? `${gatewayLabel(row.gatewayCode)}${row.attemptCount > 1 ? ' (fallback)' : ''}`
          : '-',
      hideOn: 'mobile',
    },
    {
      key: 'method',
      label: 'Method',
      format: (row) => humanize(row.method.toUpperCase()),
      hideOn: 'tablet',
    },
    ...(this.showMerchant()
      ? [
          {
            key: 'merchantId',
            label: 'Merchant',
            type: 'code',
            hideOn: 'tablet',
          } as PfTableColumn<Payment>,
        ]
      : []),
    { key: 'createdAt', label: 'Created', type: 'date', dateFormat: 'relative' },
  ]);

  protected open(payment: Payment): void {
    void this.router.navigate(['/transactions', payment.id]);
  }

  protected viewAll(): void {
    void this.router.navigate(['/transactions']);
  }
}
