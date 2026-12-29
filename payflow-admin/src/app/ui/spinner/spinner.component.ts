import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/**
 * Something is loading. Set `label` to say what, or to '' when nearby text already does.
 *
 *   <pf-spinner label="Loading transactions" />
 */
@Component({
  selector: 'pf-spinner',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <span
      [class]="'mark mark--' + type() + ' mark--' + size()"
      [style.color]="color() || null"
      [attr.role]="label() ? 'status' : null"
      [attr.aria-hidden]="label() ? null : 'true'"
    >
      @if (type() !== 'circular') {
        <i></i><i></i><i></i>
      }
      @if (label()) {
        <span class="text">{{ label() }}</span>
      }
    </span>
  `,
  styleUrl: './spinner.component.scss',
  host: { '[class.is-overlay]': 'overlay()' },
})
export class PfSpinnerComponent {
  readonly size = input<'small' | 'medium' | 'large'>('medium');
  /** Any CSS colour. Follows the surrounding text inside a button, purple elsewhere. */
  readonly color = input<string>('');
  readonly type = input<'circular' | 'dots' | 'pulse'>('circular');
  /** Covers the whole window. */
  readonly overlay = input<boolean>(false);
  readonly label = input<string>('Loading');
}
