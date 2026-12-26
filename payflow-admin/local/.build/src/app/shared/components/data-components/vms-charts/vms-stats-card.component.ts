import { Component, input, ChangeDetectionStrategy } from '@angular/core';


export interface StatisticItem {
  label: string;
  value: string | number;
  color?: string;
  icon?: string;
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'vms-stats-card',
  standalone: true,
  imports: [],
  templateUrl: './vms-stats-card.component.html',
  styleUrls: ['./vms-stats-card.component.scss']
})
export class VmsStatsCardComponent {
  readonly title = input<string>('');
  readonly mainValue = input<string | number>('');
  readonly mainLabel = input<string>('');
  readonly statistics = input<StatisticItem[]>([]);
  readonly showChart = input<boolean>(false);
  readonly chartType = input<'donut' | 'progress'>('donut');
  readonly chartValue = input<number>(0);
  readonly chartMax = input<number>(100);
  readonly chartColor = input<string>('#1A5FBE');
}
