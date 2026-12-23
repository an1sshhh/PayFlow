import { Component, input } from '@angular/core';

import { PfIconComponent } from '../../ui-components/pf-icon/pf-icon.component';
import { PfValidationMessageComponent } from '../pf-validation-message/pf-validation-message.component';
import { PfControlBase } from '../pf-control.base';

/**
 * Checkbox with a label (the `label` input or projected content).
 *
 *   <pf-checkbox formControlName="fallbackEnabled" label="Fall back to the next gateway"></pf-checkbox>
 *   <pf-checkbox [value]="canView" label="View" [hideLabel]="true"></pf-checkbox>   under a "View" header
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
  /**
   * Keeps the label (and description) for screen readers but hides it visually, for a checkbox
   * whose column or row header already shows the same words (permission matrices, table cells).
   */
  readonly hideLabel = input<boolean>(false);

  protected emptyValue(): boolean {
    return false;
  }

  protected onToggle(event: Event): void {
    this.updateValue((event.target as HTMLInputElement).checked);
    this.markTouched();
  }
}
