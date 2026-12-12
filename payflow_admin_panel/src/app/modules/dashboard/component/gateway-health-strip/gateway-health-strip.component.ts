import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';

import { PfBadgeComponent, PfIconComponent } from '../../../../shared/components';
import { formatDuration, formatPercent } from '../../../../shared/utils';
import { GatewayPerformanceRow } from '../../dashboard.service';

/** One tile per gateway: health, circuit breaker state, success rate and latency. */
@Component({
  selector: 'app-gateway-health-strip',
  standalone: true,
  imports: [RouterLink, PfBadgeComponent, PfIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './gateway-health-strip.component.html',
  styleUrls: ['./gateway-health-strip.component.scss'],
})
export class GatewayHealthStripComponent {
  readonly rows = input<readonly GatewayPerformanceRow[]>([]);
  readonly loading = input<boolean>(false);
  readonly error = input<string | null>(null);
  /** Link the tiles to the gateway configuration page. */
  readonly linkToConfig = input<boolean>(false);

  protected rate(row: GatewayPerformanceRow): string {
    return row.payments > 0 ? formatPercent(row.successRate) : 'no traffic';
  }

  protected latency(row: GatewayPerformanceRow): string {
    return row.avgLatencyMs > 0 ? formatDuration(row.avgLatencyMs) : '-';
  }
}
