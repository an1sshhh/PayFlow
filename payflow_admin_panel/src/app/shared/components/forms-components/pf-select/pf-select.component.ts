import { Component, computed, input } from '@angular/core';

import { SelectOption } from '../../../models/common.model';
import { PfIconComponent } from '../../ui-components/pf-icon/pf-icon.component';
import { PfValidationMessageComponent } from '../pf-validation-message/pf-validation-message.component';
import { PfControlBase } from '../pf-control.base';

export type PfSelectValue = string | number | boolean | null;

/**
 * Single-choice drop-down built on the native <select> (keyboard and screen-reader friendly).
 *
 *   <pf-select formControlName="currency" label="Currency" [options]="currencyOptions"></pf-select>
 *   <pf-select label="Status" [options]="statusOptions" placeholder="All statuses"
 *              [value]="status()" (valueChange)="onStatus($event)"></pf-select>
 *
 * With `placeholder` (or `allowEmpty`) an empty first entry is offered; picking it emits null.
 * Option values may be strings, numbers or booleans and are emitted with their original type.
 */
@Component({
  selector: 'pf-select',
  standalone: true,
  imports: [PfIconComponent, PfValidationMessageComponent],
  templateUrl: './pf-select.component.html',
  styleUrls: ['./pf-select.component.scss'],
})
export class PfSelectComponent extends PfControlBase<PfSelectValue> {
  readonly options = input<ReadonlyArray<SelectOption<PfSelectValue>>>([]);
  /** Offer an empty entry even without a placeholder. */
  readonly allowEmpty = input<boolean>(false);
  readonly size = input<'sm' | 'md'>('md');

  protected readonly hasEmptyOption = computed(() => this.allowEmpty() || !!this.placeholder());
  protected readonly selectedIndex = computed(() =>
    this.options().findIndex((option) => option.value === this.current()),
  );

  protected emptyValue(): PfSelectValue {
    return null;
  }

  protected onSelect(event: Event): void {
    const index = Number((event.target as HTMLSelectElement).value);
    const option = Number.isInteger(index) && index >= 0 ? this.options()[index] : undefined;
    this.updateValue(option ? option.value : null);
  }

  protected onBlur(): void {
    this.markTouched();
  }
}
