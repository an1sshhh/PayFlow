import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { AbstractControl } from '@angular/forms';

import { validationMessage } from '../../../utils/form.util';
import { PfIconComponent } from '../../ui-components/pf-icon/pf-icon.component';

/**
 * Field-level validation message (amber, with an icon; never red).
 *
 *   <pf-validation-message message="Amount is required."></pf-validation-message>
 *   <pf-validation-message [control]="form.controls.amount" label="Amount"></pf-validation-message>
 *
 * With `control` it shows the control's first error once the control is touched.
 * The pf- form controls render it themselves; use it directly for custom inputs.
 */
@Component({
  selector: 'pf-validation-message',
  standalone: true,
  imports: [PfIconComponent],
  changeDetection: ChangeDetectionStrategy.Default,
  templateUrl: './pf-validation-message.component.html',
  styleUrls: ['./pf-validation-message.component.scss'],
})
export class PfValidationMessageComponent {
  /** Message to show; wins over `control`. */
  readonly message = input<string>('');
  /** Control whose errors are shown once it is touched. */
  readonly control = input<AbstractControl | null>(null);
  /** Field name used in generated messages ("Amount is required."). */
  readonly label = input<string>('This field');
  readonly errorMessages = input<Record<string, string>>({});

  protected readonly staticMessage = computed(() => this.message());

  get text(): string {
    const explicit = this.staticMessage();
    if (explicit) {
      return explicit;
    }
    const control = this.control();
    if (!control || !control.invalid || !control.touched) {
      return '';
    }
    return validationMessage(control.errors, this.label(), this.errorMessages());
  }
}
