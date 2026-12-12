import { ChangeDetectionStrategy, Component, input } from '@angular/core';

import {
  PfCardComponent,
  PfNotificationBannerComponent,
  PfProgressBarComponent,
  PfTableCellDirective,
  PfTableColumn,
  PfTableComponent,
} from '../../../../shared/components';
import { Currency } from '../../../../shared/models';
import { formatDuration, formatMoney, formatNumber, formatPercent } from '../../../../shared/utils';
import { GatewayPerformanceRow } from '../../dashboard.service';

/** Per-gateway performance: success rate, latency, traffic share, fallback rate, volume. */
@Component({
  selector: 'app-gateway-performance',
  standalone: true,
  imports: [
    PfCardComponent,
    PfNotificationBannerComponent,
    PfProgressBarComponent,
    PfTableCellDirective,
    PfTableComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './gateway-performance.component.html',
  styleUrls: ['./gateway-performance.component.scss'],
})
export class GatewayPerformanceComponent {
  readonly rows = input<readonly GatewayPerformanceRow[]>([]);
  readonly currency = input<Currency>('INR');
  readonly rangeLabel = input<string>('');
  readonly loading = input<boolean>(false);
  readonly error = input<string | null>(null);

  protected readonly columns: PfTableColumn<GatewayPerformanceRow>[] = [
    { key: 'name', label: 'Gateway', subKey: 'gatewayCode' },
    { key: 'successRate', label: 'Success rate', width: '170px' },
    {
      key: 'avgLatencyMs',
      label: 'Avg latency',
      align: 'right',
      format: (row) => (row.avgLatencyMs > 0 ? formatDuration(row.avgLatencyMs) : '-'),
    },
    { key: 'share', label: 'Traffic share', width: '150px', hideOn: 'mobile' },
    {
      key: 'fallback',
      label: 'Fallback rate',
      align: 'right',
      format: (row) => (row.fallback === null ? '-' : formatPercent(row.fallback)),
      hideOn: 'mobile',
    },
    {
      key: 'payments',
      label: 'Payments',
      align: 'right',
      format: (row) => `${formatNumber(row.payments)} (${formatNumber(row.failed)} failed)`,
      hideOn: 'tablet',
    },
    {
      key: 'fallbackWins',
      label: 'Fallback wins',
      align: 'right',
      format: (row) => formatNumber(row.fallbackWins),
      hideOn: 'tablet',
    },
    {
      key: 'capturedAmount',
      label: 'Captured',
      align: 'right',
      format: (row) => formatMoney(row.capturedAmount, this.currency()),
      hideOn: 'mobile',
    },
  ];

  protected percent(ratio: number): number {
    return Math.round(Math.max(0, Math.min(1, ratio)) * 1000) / 10;
  }

  protected rateText(row: GatewayPerformanceRow): string {
    return row.payments > 0 ? formatPercent(row.successRate) : 'no traffic';
  }

  protected rateTone(row: GatewayPerformanceRow): 'success' | 'warning' | 'navy' {
    if (row.payments === 0) {
      return 'navy';
    }
    return row.successRate >= 0.8 ? 'success' : 'warning';
  }
}
