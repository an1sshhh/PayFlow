import { ChangeDetectionStrategy, Component, input } from '@angular/core';

import { PfStatsWidgetComponent } from '../../../../shared/components';
import { Currency } from '../../../../shared/models';
import { KpiTile } from '../../dashboard.service';

/** KPI tiles: volume, payments, success rate, fees, refunds, merchant balance, fallback. */
@Component({
  selector: 'app-dashboard-kpis',
  standalone: true,
  imports: [PfStatsWidgetComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './dashboard-kpis.component.html',
  styleUrls: ['./dashboard-kpis.component.scss'],
})
export class DashboardKpisComponent {
  readonly tiles = input<readonly KpiTile[]>([]);
  readonly currency = input<Currency>('INR');
  readonly loading = input<boolean>(false);
}
