import { ChangeDetectionStrategy, Component, input, signal } from '@angular/core';

import { uniqueId } from '../../../utils/object.util';

/**
 * Tooltip around any content; shown on hover and on keyboard focus, linked with
 * aria-describedby. Keep the text short (one sentence).
 *
 *   <pf-tooltip text="Smoothed success rate over the last 60 minutes">
 *     <pf-icon name="info" [size]="14"></pf-icon>
 *   </pf-tooltip>
 */
@Component({
  selector: 'pf-tooltip',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './pf-tooltip.component.html',
  styleUrls: ['./pf-tooltip.component.scss'],
})
export class PfTooltipComponent {
  readonly text = input.required<string>();
  readonly position = input<'top' | 'bottom' | 'left' | 'right'>('top');
  /** Make the wrapper focusable (for non-interactive content such as an icon). */
  readonly focusable = input<boolean>(true);

  protected readonly tooltipId = uniqueId('pf-tooltip');
  protected readonly visible = signal(false);

  protected show(): void {
    this.visible.set(true);
  }

  protected hide(): void {
    this.visible.set(false);
  }
}
