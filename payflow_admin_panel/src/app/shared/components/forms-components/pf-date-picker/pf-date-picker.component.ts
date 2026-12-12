import { Component, computed, input } from '@angular/core';

import { PfIconComponent } from '../../ui-components/pf-icon/pf-icon.component';
import { PfValidationMessageComponent } from '../pf-validation-message/pf-validation-message.component';
import { PfControlBase } from '../pf-control.base';

export type PfDatePickerMode = 'date' | 'datetime';

/**
 * Date or date-time picker on the native browser control. The value is the control's local
 * string (`2026-01-31` or `2026-01-31T09:30`); convert it for the API with the helpers of
 * shared/utils/date.util.ts (`toIsoStartOfDay`, `toIsoEndOfDayExclusive`, `toIsoDateTime`).
 *
 *   <pf-date-picker formControlName="from" label="From"></pf-date-picker>
 *   <pf-date-picker formControlName="periodEnd" label="Period end" mode="datetime"></pf-date-picker>
 */
@Component({
  selector: 'pf-date-picker',
  standalone: true,
  imports: [PfIconComponent, PfValidationMessageComponent],
  templateUrl: './pf-date-picker.component.html',
  styleUrls: ['./pf-date-picker.component.scss'],
})
export class PfDatePickerComponent extends PfControlBase<string> {
  readonly mode = input<PfDatePickerMode>('date');
  /** Same format as the value. */
  readonly min = input<string>('');
  readonly max = input<string>('');
  readonly size = input<'sm' | 'md'>('md');
  readonly clearable = input<boolean>(true);

  protected readonly nativeType = computed(() =>
    this.mode() === 'datetime' ? 'datetime-local' : 'date',
  );

  protected emptyValue(): string {
    return '';
  }

  protected onInput(event: Event): void {
    this.updateValue((event.target as HTMLInputElement).value);
  }

  protected clear(): void {
    this.updateValue('');
    this.markTouched();
  }

  protected onBlur(): void {
    this.markTouched();
  }
}
