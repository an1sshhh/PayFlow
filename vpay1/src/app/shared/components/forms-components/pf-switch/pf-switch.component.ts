import { Component, input } from '@angular/core';

import { PfValidationMessageComponent } from '../pf-validation-message/pf-validation-message.component';
import { PfControlBase } from '../pf-control.base';

/**
 * On / off toggle (`role="switch"`). Use for settings that take effect as a whole
 * (enable a gateway, enable a rule, force a gateway down).
 *
 *   <pf-switch formControlName="enabled" label="Enabled" description="Route payments to this gateway"></pf-switch>
 *   <pf-switch [value]="job.enabled" [ariaLabel]="'Enable ' + job.name" size="sm"></pf-switch>  in a table cell
 */
@Component({
  selector: 'pf-switch',
  standalone: true,
  imports: [PfValidationMessageComponent],
  templateUrl: './pf-switch.component.html',
  styleUrls: ['./pf-switch.component.scss'],
})
export class PfSwitchComponent extends PfControlBase<boolean> {
  readonly description = input<string>('');
  readonly size = input<'sm' | 'md'>('md');
  /** Put the label before the switch. */
  readonly labelFirst = input<boolean>(false);

  /** The description and the error (or hint) both describe the switch. */
  protected get switchDescribedBy(): string | null {
    const description = this.description() ? `${this.controlId()}-description` : '';
    const ids = [description, this.describedBy ?? ''].filter(Boolean).join(' ');
    return ids || null;
  }

  protected emptyValue(): boolean {
    return false;
  }

  protected toggle(): void {
    if (this.isDisabled() || this.readonly()) {
      return;
    }
    this.updateValue(!this.current());
    this.markTouched();
  }
}
