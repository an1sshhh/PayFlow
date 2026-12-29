import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { PfIconComponent } from '../icon/icon.component';

const KINDS = { success: 'Success', error: 'Error', warning: 'Warning', info: 'Information' } as const;

/**
 * A message that stays on the page, next to what it is about. For a passing message use pf-toast.
 *
 *   <pf-alert type="warning" title="View only" message="You cannot edit merchants." [dismissible]="false" />
 */
@Component({
  selector: 'pf-alert',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PfIconComponent],
  template: `
    <div [class]="'box is-' + type() + ' look-' + variant()" [attr.role]="urgent() ? 'alert' : 'status'">
      @if (showIcon()) {
        <pf-icon class="icon" [name]="type()" [size]="18" [label]="kind()" />
      }
      <div class="body">
        @if (title()) {
          <p class="title">{{ title() }}</p>
        }
        @if (message()) {
          <p class="message">{{ message() }}</p>
        }
        @if (actionText()) {
          <button type="button" class="action" (click)="onActionClick()">{{ actionText() }}</button>
        }
      </div>
      @if (dismissible()) {
        <button type="button" class="close" aria-label="Dismiss" (click)="onDismiss()">
          <pf-icon name="close" [size]="16" />
        </button>
      }
    </div>
  `,
  styleUrl: './alert.component.scss',
  // `title` is an input here. Left on the element it would also be a hover tooltip.
  host: { '[attr.title]': 'null' },
})
export class PfAlertComponent {
  readonly type = input<'success' | 'error' | 'warning' | 'info'>('info');
  readonly title = input<string>('');
  readonly message = input<string>('');
  readonly dismissible = input<boolean>(true);
  readonly showIcon = input<boolean>(true);
  readonly variant = input<'filled' | 'outlined' | 'standard'>('standard');
  readonly actionText = input<string>('');

  /** The page removes the alert; it does not hide itself. */
  readonly dismissed = output<void>();
  readonly actionClick = output<string>();

  protected readonly urgent = computed(() => this.type() === 'error' || this.type() === 'warning');
  protected readonly kind = computed(() => KINDS[this.type()]);

  onDismiss(): void {
    this.dismissed.emit();
  }

  onActionClick(): void {
    this.actionClick.emit(this.actionText());
  }
}
