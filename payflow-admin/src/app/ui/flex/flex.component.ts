import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

const EDGES: Record<string, string> = {
  start: 'flex-start',
  end: 'flex-end',
  between: 'space-between',
  around: 'space-around',
};

/**
 * A row or column. Rows wrap when they run out of width.
 *
 *   <pf-flex justify="between" align="center" gap="var(--pf-space-3)">...</pf-flex>
 */
@Component({
  selector: 'pf-flex',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '<ng-content />',
  styles: `
    :host {
      display: flex;
      min-width: 0;
    }
  `,
  host: {
    '[style.flex-direction]': 'direction()',
    '[style.flex-wrap]': `direction() === 'row' ? 'wrap' : null`,
    '[style.align-items]': 'alignItems()',
    '[style.justify-content]': 'justifyContent()',
    '[style.gap]': 'gap()',
  },
})
export class PfFlexComponent {
  readonly direction = input<'row' | 'column'>('row');
  readonly align = input<'start' | 'center' | 'end' | 'stretch'>('start');
  readonly justify = input<'start' | 'center' | 'end' | 'between' | 'around'>('start');
  readonly gap = input<string>('0');

  protected readonly alignItems = computed(() => EDGES[this.align()] ?? this.align());
  protected readonly justifyContent = computed(() => EDGES[this.justify()] ?? this.justify());
}
