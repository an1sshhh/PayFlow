import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { RouterLink } from '@angular/router';

import {
  formatMoney,
  formatMoneyCompact,
  formatNumber,
  formatPercent,
} from '../../../utils/money.util';
import { PfIconComponent, IconName } from '../../ui-components/pf-icon/pf-icon.component';

export type PfStatFormat = 'number' | 'money' | 'percent' | 'ms' | 'text';

export interface PfStatTrend {
  direction: 'up' | 'down' | 'flat';
  /** e.g. "+4.2% vs previous 24h" */
  label: string;
  /** Whether this direction is good news (drives green vs amber). Default: up = positive. */
  positive?: boolean;
}

/**
 * KPI tile for dashboards and summaries.
 *
 *   <pf-stats-widget label="Captured volume" [value]="overview.volume.capturedAmount" format="money"
 *                    icon="payments" hint="Last 24 hours" [loading]="loading()"></pf-stats-widget>
 *   <pf-stats-widget label="Success rate" [value]="0.9063" format="percent" tone="success"
 *                    [trend]="{ direction: 'up', label: '+1.2 pts' }"></pf-stats-widget>
 */
@Component({
  selector: 'pf-stats-widget',
  standalone: true,
  imports: [NgTemplateOutlet, RouterLink, PfIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './pf-stats-widget.component.html',
  styleUrls: ['./pf-stats-widget.component.scss'],
})
export class PfStatsWidgetComponent {
  readonly label = input.required<string>();
  readonly value = input<number | string | null | undefined>(null);
  readonly format = input<PfStatFormat>('number');
  readonly currency = input<string>('INR');
  /** money: compact notation (₹61.2L) instead of the full amount. */
  readonly compact = input<boolean>(false);
  readonly hint = input<string>('');
  readonly icon = input<IconName | null>(null);
  readonly tone = input<'primary' | 'success' | 'warning' | 'navy' | 'neutral'>('primary');
  readonly trend = input<PfStatTrend | null>(null);
  readonly loading = input<boolean>(false);
  /** Makes the whole tile a link. */
  readonly link = input<string | readonly (string | number)[] | null>(null);

  protected readonly display = computed(() => {
    const value = this.value();
    if (value === null || value === undefined || value === '') {
      return '-';
    }
    if (typeof value === 'string') {
      return value;
    }
    switch (this.format()) {
      case 'money':
        return this.compact()
          ? formatMoneyCompact(value, this.currency())
          : formatMoney(value, this.currency());
      case 'percent':
        return formatPercent(value, 1);
      case 'ms':
        return `${formatNumber(Math.round(value))} ms`;
      case 'text':
        return String(value);
      default:
        return formatNumber(value);
    }
  });

  protected readonly trendPositive = computed(() => {
    const trend = this.trend();
    if (!trend || trend.direction === 'flat') {
      return null;
    }
    return trend.positive ?? trend.direction === 'up';
  });
}
