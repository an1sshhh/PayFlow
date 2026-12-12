import { ChangeDetectionStrategy, Component, input, signal } from '@angular/core';

import {
  PfButtonComponent,
  PfCardComponent,
  PfChartComponent,
  PfEmptyStateComponent,
  PfNotificationBannerComponent,
} from '../../../../shared/components';
import { Currency } from '../../../../shared/models';
import { TrendChart } from '../../dashboard.service';

type TrendMetric = 'volume' | 'count';

/** Volume and success-rate trend (or payment counts) over the selected range. */
@Component({
  selector: 'app-dashboard-trend',
  standalone: true,
  imports: [
    PfButtonComponent,
    PfCardComponent,
    PfChartComponent,
    PfEmptyStateComponent,
    PfNotificationBannerComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './dashboard-trend.component.html',
  styleUrls: ['./dashboard-trend.component.scss'],
})
export class DashboardTrendComponent {
  readonly trend = input<TrendChart | null>(null);
  readonly currency = input<Currency>('INR');
  readonly rangeLabel = input<string>('');
  readonly loading = input<boolean>(false);
  readonly error = input<string | null>(null);

  protected readonly metric = signal<TrendMetric>('volume');

  protected setMetric(metric: TrendMetric): void {
    this.metric.set(metric);
  }
}
