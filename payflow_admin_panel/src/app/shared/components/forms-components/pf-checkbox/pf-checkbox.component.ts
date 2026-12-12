import { Component, input } from '@angular/core';

import { PfIconComponent } from '../../ui-components/pf-icon/pf-icon.component';
import { PfValidationMessageComponent } from '../pf-validation-message/pf-validation-message.component';
import { PfControlBase } from '../pf-control.base';

/**
 * Checkbox with a label (the `label` input or projected content).
 *
 *   <pf-checkbox formControlName="fallbackEnabled" label="Fall back to the next gateway"></pf-checkbox>
 */
@Component({
  selector: 'pf-checkbox',
  standalone: true,
  imports: [PfIconComponent, PfValidationMessageComponent],
  templateUrl: './pf-checkbox.component.html',
  styleUrls: ['./pf-checkbox.component.scss'],
})
export class PfCheckboxComponent extends PfControlBase<boolean> {
  readonly indeterminate = input<boolean>(false);
  readonly description = input<string>('');

  protected emptyValue(): boolean {
    return false;
  }

  protected onToggle(event: Event): void {
    this.updateValue((event.target as HTMLInputElement).checked);
    this.markTouched();
  }
}
