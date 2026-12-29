import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/**
 * A short status. The text carries the meaning; the colour only helps to scan.
 *
 *   <pf-badge text="Captured" type="success" />
 */
@Component({
  selector: 'pf-badge',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<span class="text">{{ text() }}</span>`,
  styleUrl: './badge.component.scss',
  host: {
    '[class]': `'type-' + type() + ' size-' + size() + ' look-' + variant() + ' at-' + position()`,
    '[class.is-pulsing]': 'pulse()',
  },
})
export class PfBadgeComponent {
  readonly text = input<string | number>('');
  readonly type = input<'primary' | 'secondary' | 'success' | 'warning' | 'danger' | 'info'>('primary');
  readonly size = input<'small' | 'medium' | 'large'>('medium');
  /** `dot` puts a coloured dot before the text. Without text only the dot shows. */
  readonly variant = input<'filled' | 'outlined' | 'dot'>('filled');
  readonly pulse = input<boolean>(false);
  /** Anything but `inline` pins the badge to a corner of its positioned parent. */
  readonly position = input<'top-right' | 'top-left' | 'bottom-right' | 'bottom-left' | 'inline'>('inline');
}
