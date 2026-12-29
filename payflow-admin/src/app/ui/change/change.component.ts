import { ChangeDetectionStrategy, Component, booleanAttribute, computed, input } from '@angular/core';
import { PfIconComponent } from '../icon/icon.component';

/**
 * How a figure moved against the previous period. A number is a percentage; text is shown as given,
 * and a leading minus makes it a fall. Green is favourable, amber is not, so say which way is good.
 *
 *   <pf-change [value]="2.45" />                      +2.45%
 *   <pf-change [value]="-0.3" good="down" chip />     a small tag with an arrow, for table cells
 */
@Component({
  selector: 'pf-change',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PfIconComponent],
  template: `
    @if (text(); as shown) {
      @if (chip() && direction()) {
        <pf-icon [name]="direction() === 'up' ? 'arrow-up' : 'arrow-down'" [size]="12" />
      }
      <span>{{ shown }}</span>
    }
  `,
  styleUrl: './change.component.scss',
  host: { '[class.chip]': 'chip() && !!text()', '[attr.data-tone]': 'tone()' },
})
export class PfChangeComponent {
  readonly value = input<number | string | null | undefined>(null);
  /** The favourable direction. `none` keeps the figure grey. */
  readonly good = input<'up' | 'down' | 'none'>('up');
  readonly chip = input(false, { transform: booleanAttribute });

  protected readonly direction = computed<'up' | 'down' | null>(() => {
    const value = this.value();
    if (typeof value === 'number') return value > 0 ? 'up' : value < 0 ? 'down' : null;
    const text = value?.trim();
    if (!text || !/[1-9]/.test(text)) return null;
    return /^[-−–]/.test(text) ? 'down' : 'up';
  });

  protected readonly text = computed(() => {
    const value = this.value();
    if (value === null || value === undefined) return '';
    if (typeof value === 'string') return value.trim();
    if (!Number.isFinite(value)) return '';
    const size = Math.abs(value).toLocaleString('en-US', { maximumFractionDigits: 2 });
    return `${value > 0 ? '+' : value < 0 ? '−' : ''}${size}%`;
  });

  protected readonly tone = computed(() => {
    const direction = this.direction();
    if (!direction || this.good() === 'none') return 'neutral';
    return direction === this.good() ? 'good' : 'bad';
  });
}
