import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

/**
 * Horizontal progress / share bar: success rates, refund share of a payment, quota usage.
 *
 *   <pf-progress-bar [value]="0.942" [max]="1" label="Success rate" [showValue]="true" format="percent"></pf-progress-bar>
 *   <pf-progress-bar [value]="7" [max]="10" label="Active API keys"></pf-progress-bar>
 *   <pf-progress-bar [indeterminate]="true" label="Reconciliation running"></pf-progress-bar>
 *
 * `label` is printed above the bar. Inside a table cell or next to its own text, name the bar
 * with `ariaLabel` instead: screen readers get the name, nothing extra is printed.
 *   <pf-progress-bar size="sm" [value]="91.3" [ariaLabel]="'Success rate of ' + name"></pf-progress-bar>
 */
@Component({
  selector: 'pf-progress-bar',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './pf-progress-bar.component.html',
  styleUrls: ['./pf-progress-bar.component.scss'],
})
export class PfProgressBarComponent {
  readonly value = input<number | null>(0);
  readonly max = input<number>(100);
  readonly label = input<string>('');
  /** Accessible name only (not printed). Falls back to `label`. */
  readonly ariaLabel = input<string>('');
  readonly showValue = input<boolean>(false);
  /** How the value is printed when `showValue`: a percentage of max, or `value / max`. */
  readonly format = input<'percent' | 'fraction'>('percent');
  readonly tone = input<'primary' | 'success' | 'warning' | 'navy'>('primary');
  readonly size = input<'sm' | 'md'>('md');
  readonly indeterminate = input<boolean>(false);

  protected readonly ratio = computed(() => {
    const max = this.max();
    const value = this.value() ?? 0;
    if (!Number.isFinite(value) || max <= 0) {
      return 0;
    }
    return Math.min(1, Math.max(0, value / max));
  });
  protected readonly widthPercent = computed(() => Math.round(this.ratio() * 1000) / 10);
  protected readonly valueText = computed(() =>
    this.format() === 'fraction'
      ? `${this.value() ?? 0} / ${this.max()}`
      : `${this.widthPercent()}%`,
  );
}
