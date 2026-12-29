import { ChangeDetectionStrategy, Component, booleanAttribute, computed, input, output } from '@angular/core';
import { PfIconComponent } from '../icon/icon.component';
import { PfIconName } from '../icon/icon-paths';
import { PfSpinnerComponent } from '../spinner/spinner.component';

/**
 *   <pf-button label="Save" size="medium" [loading]="isSaving" (onClick)="save()" />
 *   <pf-button label="Delete merchant" [destructive]="true" (onClick)="remove()" />
 *   <pf-button icon="refresh" type="flat" size="medium" aria-label="Refresh" (onClick)="load()" />
 *
 * With `submit` it is the submit button of the form around it: Enter in a field presses it, and the
 * form's own (ngSubmit) runs. Use either that or onClick to save, not both.
 *
 *   <form (ngSubmit)="save()"> ... <pf-button submit label="Save" size="medium" /> </form>
 *
 * The inner control is a real button, so Enter and Space already activate it. A page that also
 * binds (keydown.enter) on pf-button runs its handler twice.
 */
@Component({
  selector: 'pf-button',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PfIconComponent, PfSpinnerComponent],
  templateUrl: './button.component.html',
  styleUrl: './button.component.scss',
  host: {
    '[class.is-full-width]': 'fullWidth()',
    // The name belongs on the control, not on this wrapper.
    '[attr.aria-label]': 'null',
  },
})
export class PfButtonComponent {
  readonly label = input<string>('');
  readonly type = input<'primary' | 'secondary' | 'flat'>('primary');
  readonly size = input<'small' | 'medium' | 'large'>('large');
  readonly disabled = input<boolean>(false);
  readonly loading = input<boolean>(false);
  readonly fullWidth = input<boolean>(false);
  readonly tooltip = input<string>('');

  /** Amber, for an action that removes, blocks or refunds. Works with every type. */
  readonly destructive = input(false, { transform: booleanAttribute });
  /** Makes this the submit button of the surrounding form. */
  readonly submit = input(false, { transform: booleanAttribute });
  /** Icon before the label. Without a label the button is square and needs an aria-label. */
  readonly icon = input<PfIconName | (string & {})>('');
  readonly ariaLabel = input<string>('', { alias: 'aria-label' });

  // One-off looks. Prefer type and destructive.
  readonly borderType = input<'solid' | 'dashed' | 'dotted' | 'none'>('solid');
  readonly borderWidth = input<string>('');
  readonly borderColor = input<string>('');
  readonly borderRadius = input<string>('');
  readonly customStyle = input<Record<string, unknown>>({});

  // eslint-disable-next-line @angular-eslint/no-output-on-prefix -- the name every page binds
  readonly onClick = output<Event>(); //NOSONAR

  protected readonly classes = computed(
    () => `control control--${this.type() || 'primary'} control--${this.size() || 'medium'}`,
  );

  protected readonly styles = computed(() => ({
    'border-style': this.borderType() === 'solid' ? null : this.borderType(),
    'border-width': this.borderType() === 'none' ? '0' : this.borderWidth() || null,
    'border-color': this.borderColor() || null,
    'border-radius': this.borderRadius() || null,
    ...this.customStyle(),
  }));

  protected press(event: Event): void {
    if (!this.disabled() && !this.loading()) this.onClick.emit(event);
  }
}
