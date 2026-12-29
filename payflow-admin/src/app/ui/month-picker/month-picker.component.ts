import { A11yModule } from '@angular/cdk/a11y';
import { NgClass, NgStyle } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  TemplateRef,
  afterNextRender,
  computed,
  forwardRef,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';
import moment from 'moment';
import { MONTHS } from '../calendar/calendar.component';
import { PfFieldRef } from '../field/field-ref';
import { PfFieldShellComponent } from '../field/field-shell.component';
import { PfIconComponent } from '../icon/icon.component';
import { PfPopup } from '../popup/popup';

export interface PfMonthRange {
  from: Date;
  to: Date;
}

const YEARS_EACH_WAY = 100;

/**
 * Picks a first and a last month, or one month with [range]="false".
 *
 *   <pf-month-picker label="Month of billing" formControlName="month" />
 *
 * Emits {from, to}, or one Date. Each is the 1st of its month at local midnight.
 */
@Component({
  selector: 'pf-month-picker',
  standalone: true,
  imports: [A11yModule, NgClass, NgStyle, PfFieldShellComponent, PfIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './month-picker.component.html',
  styleUrl: './month-picker.component.scss',
  providers: [PfPopup, { provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => PfMonthPickerComponent), multi: true }],
})
export class PfMonthPickerComponent implements ControlValueAccessor {
  readonly range = input<boolean>(true);
  readonly placeholder = input<string>('Select month');
  readonly required = input<boolean>(false);
  readonly disabled = input<boolean>(false);
  readonly label = input<string>('Month');
  readonly errorMessage = input<string>('');
  readonly inputStyles = input<Record<string, string>>({});
  readonly labelStyles = input<Record<string, string>>({});
  readonly inputClass = input<string>('');
  readonly labelClass = input<string>('');
  readonly displayFormat = input<string>('MMM YYYY');
  readonly width = input<string>('350px');

  private readonly control = viewChild.required<ElementRef<HTMLInputElement>>('control');
  private readonly box = viewChild.required<ElementRef<HTMLElement>>('box');
  private readonly panel = viewChild.required<TemplateRef<unknown>>('panel');
  private readonly grid = viewChild<ElementRef<HTMLElement>>('grid');
  private readonly injector = inject(Injector);

  protected readonly popup = inject(PfPopup);
  protected readonly from = signal<Date | null>(null);
  protected readonly to = signal<Date | null>(null);
  /** Text the form wrote that is not a month. Shown as it is. */
  private readonly written = signal('');
  private formValue: unknown = null;
  private readonly disabledByForm = signal(false);
  /** The month the arrow keys are on. */
  protected readonly cursor = signal(monthOf(new Date()));
  protected readonly year = computed(() => this.cursor().getFullYear());

  protected readonly isDisabled = computed(() => this.disabled() || this.disabledByForm());
  protected readonly field = new PfFieldRef('month-picker', this.label, this.errorMessage);
  protected readonly text = computed(() => {
    const [from, to] = [this.from(), this.to()];
    const format = (date: Date) => moment(date).format(this.displayFormat());
    if (!from) return this.written();
    if (!this.range()) return format(from);
    return to ? `${format(from)} - ${format(to)}` : '';
  });
  protected readonly hint = computed(() => (this.from() && !this.to() ? 'Now pick the last month' : 'Pick the first month'));

  protected readonly months = computed(() =>
    MONTHS.map((name, index) => {
      const date = new Date(this.year(), index, 1);
      const time = date.getTime();
      const from = this.from()?.getTime();
      const to = this.to()?.getTime();
      return {
        date,
        short: name.slice(0, 3),
        label: `${name} ${this.year()}`,
        start: time === from,
        end: time === to,
        between: from !== undefined && to !== undefined && time >= from && time <= to,
        active: index === this.cursor().getMonth(),
      };
    }),
  );
  protected readonly canGoBack = computed(() => this.year() > new Date().getFullYear() - YEARS_EACH_WAY);
  protected readonly canGoForward = computed(() => this.year() < new Date().getFullYear() + YEARS_EACH_WAY);

  protected toggle(): void {
    if (this.popup.isOpen()) this.closeAndReturn();
    else this.open();
  }

  protected onControlKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape' && this.popup.isOpen()) {
      this.closeWithEscape(event);
    } else if (['Enter', ' ', 'ArrowDown'].includes(event.key)) {
      event.preventDefault();
      this.open();
    }
  }

  protected closeWithEscape(event: Event): void {
    event.preventDefault();
    event.stopPropagation();
    this.closeAndReturn();
  }

  protected closeAndReturn(): void {
    this.popup.close();
    this.dropHalfRange();
    this.control().nativeElement.focus({ preventScroll: true });
  }

  protected onGridKeydown(event: KeyboardEvent): void {
    const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -3, ArrowDown: 3, PageUp: -12, PageDown: 12 };
    const step = steps[event.key];
    if (!step) return;
    event.preventDefault();
    this.move(step);
    afterNextRender(() => this.focusCursor(), { injector: this.injector });
  }

  protected move(months: number): void {
    const to = new Date(this.year(), this.cursor().getMonth() + months, 1);
    if (Math.abs(to.getFullYear() - new Date().getFullYear()) <= YEARS_EACH_WAY) this.cursor.set(to);
  }

  protected pick(date: Date): void {
    this.cursor.set(date);
    this.written.set('');
    const from = this.from();
    if (!this.range()) {
      this.from.set(date);
      this.emit(date);
    } else if (from && !this.to()) {
      const [first, last] = from <= date ? [from, date] : [date, from];
      this.from.set(first);
      this.to.set(last);
      this.emit({ from: first, to: last });
    } else {
      this.from.set(date);
      this.to.set(null);
    }
  }

  private emit(value: Date | PfMonthRange): void {
    this.formValue = value;
    this.onChange(value);
    this.onTouched();
    this.closeAndReturn();
  }

  private open(): void {
    if (this.isDisabled() || this.popup.isOpen()) return;
    this.popup.open(this.box().nativeElement, this.panel(), {
      dismissed: () => {
        this.dropHalfRange();
        if (this.popup.isSheet()) this.control().nativeElement.focus({ preventScroll: true });
      },
    });
    this.focusCursor();
  }

  /** Closed after the first month only: go back to what the form still holds. */
  private dropHalfRange(): void {
    if (this.range() && !this.to()) this.writeValue(this.formValue);
  }

  private focusCursor(): void {
    this.grid()?.nativeElement.querySelector<HTMLElement>('[tabindex="0"]')?.focus({ preventScroll: true });
  }

  writeValue(value: unknown): void {
    this.formValue = value;
    const range = value as Partial<PfMonthRange> | null | undefined;
    const from = value instanceof Date ? value : range?.from instanceof Date ? range.from : null;
    const to = range?.to instanceof Date ? range.to : null;
    this.from.set(from && monthOf(from));
    this.to.set(to && monthOf(to));
    this.written.set(typeof value === 'string' ? value : '');
    this.cursor.set(monthOf(to ?? from ?? new Date()));
  }

  registerOnChange(fn: (value: Date | PfMonthRange) => void): void {
    this.onChange = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }

  setDisabledState(isDisabled: boolean): void {
    this.disabledByForm.set(isDisabled);
  }

  private onChange: (value: Date | PfMonthRange) => void = () => undefined;
  private onTouched: () => void = () => undefined;
}

function monthOf(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}
