import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { PfIconComponent } from '../icon/icon.component';
import { PfIconName } from '../icon/icon-paths';

const ICONS: Record<'error' | 'warning' | 'info' | 'success', PfIconName> = {
  error: 'error',
  warning: 'warning',
  info: 'info',
  success: 'success',
};

/** A line of feedback under something that is not one of our own fields. */
@Component({
  selector: 'pf-validation-message',
  standalone: true,
  imports: [PfIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (show()) {
      <p [class]="type()" [class.animated]="animated()">
        @if (icon()) {
          <pf-icon [name]="iconName()" [size]="16" />
        }
        <span>{{ message() }}</span>
      </p>
    }
  `,
  styleUrl: './validation-message.component.scss',
  host: { 'aria-live': 'polite', '(click)': 'show() && messageClick.emit()' },
})
export class PfValidationMessageComponent {
  readonly message = input<string>('');
  readonly type = input<'error' | 'warning' | 'info' | 'success'>('error');
  readonly show = input<boolean>(true);
  readonly icon = input<boolean>(true);
  readonly animated = input<boolean>(true);

  readonly messageClick = output<void>();

  protected readonly iconName = computed(() => ICONS[this.type()]);
}
