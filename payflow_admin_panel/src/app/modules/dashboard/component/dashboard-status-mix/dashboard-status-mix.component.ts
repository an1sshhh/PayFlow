import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';

import {
  PfCardComponent,
  PfChartComponent,
  PfChartSeries,
  PfChartSlice,
  PfEmptyStateComponent,
  PfNotificationBannerComponent,
  PfProgressBarComponent,
} from '../../../../shared/components';
import { DashboardFailureStat } from '../../../../shared/models';
import { formatNumber, formatPercent, humanize } from '../../../../shared/utils';

/** Payment status mix (donut), method breakdown (bars) and the most frequent failure reasons. */
@Component({
  selector: 'app-dashboard-status-mix',
  standalone: true,
  imports: [
    RouterLink,
    PfCardComponent,
    PfChartComponent,
    PfEmptyStateComponent,
    PfNotificationBannerComponent,
    PfProgressBarComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './dashboard-status-mix.component.html',
  styleUrls: ['./dashboard-status-mix.component.scss'],
})
export class DashboardStatusMixComponent {
  readonly statusSlices = input<readonly PfChartSlice[]>([]);
  readonly methodCategories = input<readonly string[]>([]);
  readonly methodSeries = input<readonly PfChartSeries[]>([]);
  readonly failures = input<readonly DashboardFailureStat[]>([]);
  readonly loading = input<boolean>(false);
  readonly statusError = input<string | null>(null);
  readonly methodError = input<string | null>(null);
  readonly failureError = input<string | null>(null);

  protected failureLabel(code: string): string {
    return humanize(code);
  }

  protected failureCount(stat: DashboardFailureStat): string {
    return `${formatNumber(stat.count)} (${formatPercent(stat.share)})`;
  }

  protected sharePercent(stat: DashboardFailureStat): number {
    return Math.round(Math.max(0, Math.min(1, stat.share)) * 1000) / 10;
  }
}
