import { A11yModule } from '@angular/cdk/a11y';
import { NgClass, NgStyle } from '@angular/common';
import { ChangeDetectionStrategy, Component, ElementRef, TemplateRef, computed, forwardRef, inject, input, signal, viewChild } from '@angular/core';
import { ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';
import moment from 'moment';
import { PfCalendarComponent } from '../calendar/calendar.component';
import { PfFieldRef } from '../field/field-ref';
import { PfFieldShellComponent } from '../field/field-shell.component';
import { PfIconComponent } from '../icon/icon.component';
import { PfPopup } from '../popup/popup';

/**
 * Picks one day.
 *
 *   <pf-date-picker label="From date" [(ngModel)]="from" [maxDate]="today" />
 *
 * Emits a Date at local midnight. Accepts a Date, text in `format`, or an ISO date.
 * Days after today are blocked unless maxDate says otherwise.
 */
@Component({
  selector: 'pf-date-picker',
  standalone: true,
  imports: [A11yModule, NgClass, NgStyle, PfCalendarComponent, PfFieldShellComponent, PfIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './date-picker.component.html',
  styleUrl: './date-picker.component.scss',
  providers: [PfPopup, { provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => PfDatePickerComponent), multi: true }],
  host: { '(focusout)': 'onFocusOut($event)' },
})
export class PfDatePickerComponent implements ControlValueAccessor {
  readonly minDate = input<Date | null>(null);
  readonly maxDate = input<Date | null>(new Date());
  readonly placeholder = input<string>('Select date');
  readonly required = input<boolean>(false);
  readonly disabled = input<boolean>(false);
  readonly label = input<string>('');
  /** Shown once a required field was left empty. */
  readonly errorMessage = input<string>('Please select a valid date');
  readonly format = input<string>('DD/MM/YYYY');
  readonly inputStyles = input<Record<string, string>>({});
  readonly labelStyles = input<Record<string, string>>({});
  readonly inputClass = input<string>('');
  readonly labelClass = input<string>('');
  /** Has no effect. Pages set it, and it never changed anything. */
  readonly type = input<'date' | 'datetime' | 'month'>('date');
  readonly width = input<string>('350px');

  private readonly control = viewChild.required<ElementRef<HTMLInputElement>>('control');
  private readonly box = viewChild.required<ElementRef<HTMLElement>>('box');
  private readonly panel = viewChild.required<TemplateRef<unknown>>('panel');
  private readonly calendar = viewChild(PfCalendarComponent);

  protected readonly popup = inject(PfPopup);
  protected readonly date = signal<Date | null>(null);
  private readonly left = signal(false);
  private readonly disabledByForm = signal(false);

  protected readonly text = computed(() => {
    const date = this.date();
    return date ? moment(date).format(this.format()) : '';
  });
  protected readonly isDisabled = computed(() => this.disabled() || this.disabledByForm());
  private readonly shownError = computed(() => (this.left() && this.required() && !this.date() ? this.errorMessage() : ''));
  protected readonly field = new PfFieldRef('date-picker', this.label, this.shownError);

  /** Pages close the calendar by setting this to false. */
  get dropdownVisible(): boolean {
    return this.popup.isOpen();
  }
  set dropdownVisible(visible: boolean) {
    if (visible) this.open();
    else this.popup.close();
  }

  protected toggle(): void {
    this.dropdownVisible = !this.dropdownVisible;
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape' && this.dropdownVisible) {
      this.closeWithEscape(event);
    } else if (['Enter', ' ', 'ArrowDown'].includes(event.key)) {
      event.preventDefault();
      this.open();
    }
  }

  /** Only the calendar closes, not the dialog around the field. */
  protected closeWithEscape(event: Event): void {
    event.preventDefault();
    event.stopPropagation();
    this.closeAndReturn();
  }

  protected closeAndReturn(): void {
    this.popup.close();
    this.control().nativeElement.focus({ preventScroll: true });
  }

  protected pick(date: Date): void {
    this.date.set(date);
    this.onChange(date);
    this.onTouched();
    this.closeAndReturn();
  }

  protected onFocusOut(event: FocusEvent): void {
    // Moving into the calendar is not leaving the field.
    if (this.dropdownVisible || this.popup.contains(event.relatedTarget)) return;
    this.leave();
  }

  private open(): void {
    if (this.isDisabled() || this.dropdownVisible) return;
    this.popup.open(this.box().nativeElement, this.panel(), {
      dismissed: () => {
        if (this.popup.isSheet()) this.control().nativeElement.focus({ preventScroll: true });
        this.leave();
      },
    });
    this.calendar()?.focusCursor();
  }

  private leave(): void {
    this.left.set(true);
    this.onTouched();
  }

  writeValue(value: unknown): void {
    this.date.set(this.parse(value));
    this.left.set(false);
  }

  registerOnChange(fn: (date: Date) => void): void {
    this.onChange = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }

  setDisabledState(isDisabled: boolean): void {
    this.disabledByForm.set(isDisabled);
  }

  private onChange: (date: Date) => void = () => undefined;
  private onTouched: () => void = () => undefined;

  private parse(value: unknown): Date | null {
    if (value instanceof Date) return value;
    if (typeof value !== 'string' || !value.trim()) return null;
    const strict = [this.format(), 'YYYY-MM-DD'].map(format => moment(value, format, true)).find(date => date.isValid());
    const date = strict ?? moment(value);
    return date.isValid() ? date.toDate() : null;
  }
}
