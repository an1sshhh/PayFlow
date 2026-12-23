import { ChangeDetectionStrategy, Component, input } from '@angular/core';

import { PfIconComponent, PfTooltipComponent } from '../../../../shared/components';

/**
 * Small "(i)" that explains a metric or section in plain language. Opens on hover and on
 * keyboard focus (pf-tooltip), and the text is linked with aria-describedby.
 *
 *   <app-dashboard-info-tip [text]="help" label="About currency summary"></app-dashboard-info-tip>
 */
@Component({
  selector: 'app-dashboard-info-tip',
  standalone: true,
  imports: [PfIconComponent, PfTooltipComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './dashboard-info-tip.component.html',
  styleUrls: ['./dashboard-info-tip.component.scss'],
})
export class DashboardInfoTipComponent {
  readonly text = input.required<string>();
  /** Accessible name of the (i). */
  readonly label = input<string>('What does this mean?');
  readonly position = input<'top' | 'bottom' | 'left' | 'right'>('bottom');
}
