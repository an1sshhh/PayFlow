import { Component, ElementRef, computed, input, signal, viewChild } from '@angular/core';

import { formatDisplayDate, formatDisplayDateTime } from '../../../utils/date.util';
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
 *
 * The native input stays the real control (value, validation, keyboard, calendar, what screen
 * readers announce). While it is not focused, a filled picker shows its value in the app's
 * display format ("31 Jan 2026", "31 Jan 2026, 09:30") laid over the native segments, so the
 * browser locale's ambiguous "01/31/2026" never shows; an empty one shows its `placeholder`.
 * Focusing it (click, Tab or the calendar icon) brings the native segments back for typing.
 * Without a placeholder an empty picker keeps the native segments as the format hint. A
 * read-only picker keeps the display format even when focused.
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

  private readonly control = viewChild<ElementRef<HTMLInputElement>>('control');

  protected readonly nativeType = computed(() =>
    this.mode() === 'datetime' ? 'datetime-local' : 'date',
  );

  protected readonly focused = signal(false);
  /** Some segments typed but no complete date yet: the native value is '' but text is visible. */
  private readonly partial = signal(false);
  protected readonly showPlaceholder = computed(
    () => !!this.placeholder() && !this.current() && !this.focused() && !this.partial(),
  );
  /** The value in the display format; '' when empty or not a value the native control accepts. */
  protected readonly displayText = computed(() => formatPickerValue(this.current(), this.mode()));
  /** Show the formatted value over the native segments (never while they are being edited). */
  protected readonly showDisplay = computed(
    () => !!this.displayText() && (!this.focused() || this.readonly()),
  );

  protected emptyValue(): string {
    return '';
  }

  /**
   * A value written by the form (setValue, reset) replaces anything half-typed. When the form
   * writes '' over a control that already holds '' (a partly typed date has no value yet), the
   * [value] binding does not change, so the native segments are cleared here as well;
   * otherwise "11/dd/yyyy" would survive a filter-bar Reset and hide the placeholder.
   */
  override writeValue(value: string | null | undefined): void {
    super.writeValue(value);
    this.partial.set(false);
    const native = this.control()?.nativeElement;
    if (native && !value) {
      native.value = '';
    }
  }

  protected onInput(event: Event): void {
    const control = event.target as HTMLInputElement;
    this.partial.set(control.validity.badInput);
    this.updateValue(control.value);
  }

  protected clear(): void {
    this.partial.set(false);
    this.updateValue('');
    this.markTouched();
    // The clear button disappears with the value; keep keyboard focus in the field.
    this.control()?.nativeElement.focus();
  }

  protected onBlur(): void {
    this.focused.set(false);
    this.partial.set(this.control()?.nativeElement.validity.badInput ?? false);
    this.markTouched();
  }
}

const DATE_VALUE = /^(\d{4,})-(\d{2})-(\d{2})$/;
const DATE_TIME_VALUE = /^(\d{4,})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?$/;

/**
 * "2026-12-22" -> "22 Dec 2026"; "2026-12-22T09:30" (datetime mode) -> "22 Dec 2026, 09:30".
 * Parsed as local wall-clock time (a bare "2026-12-22" given to `new Date` would be UTC and
 * could show the previous day). Returns '' for anything the native control would reject (wrong
 * shape for the mode, 31 Feb, 25:00), so the overlay never disagrees with the real value.
 */
export function formatPickerValue(
  value: string | null | undefined,
  mode: PfDatePickerMode,
): string {
  if (!value) {
    return '';
  }
  const match = (mode === 'datetime' ? DATE_TIME_VALUE : DATE_VALUE).exec(value);
  if (!match) {
    return '';
  }
  const [year, month, day, hours = 0, minutes = 0] = match
    .slice(1, 6)
    .map((part) => Number(part ?? 0));
  if (month < 1 || month > 12 || day < 1 || hours > 23 || minutes > 59) {
    return '';
  }
  const date = new Date(0);
  date.setFullYear(year, month - 1, day);
  date.setHours(hours, minutes, 0, 0);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return '';
  }
  return mode === 'datetime' ? formatDisplayDateTime(date, '') : formatDisplayDate(date, '');
}
