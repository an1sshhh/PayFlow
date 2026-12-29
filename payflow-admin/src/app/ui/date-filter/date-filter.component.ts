import { ChangeDetectionStrategy, Component, computed, forwardRef, input, linkedSignal, signal } from '@angular/core';
import { ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';
import moment from 'moment';
import { PfCalendarComponent, day } from '../calendar/calendar.component';

export type PfDatePreset = 'today' | 'yesterday' | 'last_7_days' | 'last_30_days' | 'custom';

/** Both days as DD/MM/YYYY text, first and last included. */
export interface PfDateRangeText {
  start: string;
  end: string;
}

const FORMAT = 'DD/MM/YYYY';

const PRESETS: { id: PfDatePreset; label: string; from?: number; to?: number }[] = [
  { id: 'today', label: 'Today', from: 0, to: 0 },
  { id: 'yesterday', label: 'Yesterday', from: 1, to: 1 },
  { id: 'last_7_days', label: 'Last 7 days', from: 6, to: 0 },
  { id: 'last_30_days', label: 'Last 30 days', from: 29, to: 0 },
  { id: 'custom', label: 'Custom dates' },
];

/**
 * Date range for a filter panel: quick ranges, or two days picked in a calendar.
 *
 *   <pf-date-filter [formControlName]="key" [maxDate]="today" />
 *
 * Emits {start, end} once the range is complete, never half of one.
 */
@Component({
  selector: 'pf-date-filter',
  standalone: true,
  imports: [PfCalendarComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './date-filter.component.html',
  styleUrl: './date-filter.component.scss',
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => PfDateFilterComponent), multi: true }],
})
export class PfDateFilterComponent implements ControlValueAccessor {
  readonly minDate = input<Date | null>(null);
  readonly maxDate = input<Date | null>(new Date());
  /** Without the quick ranges: pick a first and last day rather than one day. */
  readonly range = input<boolean>(false);
  /** Lets the last day be the same as the first. */
  readonly allowSameDateRange = input<boolean>(false);
  readonly isSideViewVisible = input<boolean>(true);
  /** The quick range shown as picked while there is no value. */
  readonly sideViewSelectedOption = input<PfDatePreset | null>(null);
  /** Has no effect. Pages set it, and only the flat layout ever existed. */
  readonly displayType = input<'flat' | 'dropdown'>('flat');

  protected readonly presets = PRESETS;
  protected readonly preset = linkedSignal<PfDatePreset | null>(() => this.sideViewSelectedOption());
  protected readonly start = signal<Date | null>(null);
  protected readonly end = signal<Date | null>(null);
  protected readonly isDisabled = signal(false);

  protected readonly picksRange = computed(() => this.range() || this.isSideViewVisible());
  protected readonly showsCalendar = computed(() => this.preset() === 'custom' || !this.isSideViewVisible());
  protected readonly startText = computed(() => text(this.start()));
  protected readonly endText = computed(() => text(this.end()));

  protected choose({ id, from, to }: (typeof PRESETS)[number]): void {
    this.preset.set(id);
    // Custom keeps the range that is applied, as a starting point.
    if (from === undefined || to === undefined) return;
    this.start.set(daysAgo(from));
    this.end.set(daysAgo(to));
    this.emit();
  }

  protected pickDay(date: Date): void {
    const start = this.start();
    const completes = !!start && !this.end() && (this.allowSameDateRange() ? date >= start : date > start);
    if (!this.picksRange()) this.start.set(date);
    if (completes || !this.picksRange()) {
      this.end.set(date);
      this.emit();
    } else {
      this.start.set(date);
      this.end.set(null);
    }
  }

  private emit(): void {
    this.onTouched();
    this.onChange({ start: this.startText(), end: this.endText() });
  }

  writeValue(value: Partial<Record<'start' | 'end', string | Date>> | null | undefined): void {
    const start = parse(value?.start);
    const end = parse(value?.end);
    const complete = !!start && !!end;
    this.start.set(complete ? start : null);
    this.end.set(complete ? end : null);
    if (complete) {
      const match = PRESETS.find(
        ({ from, to }) => from !== undefined && to !== undefined && +daysAgo(from) === +start && +daysAgo(to) === +end,
      );
      this.preset.set(match?.id ?? 'custom');
    } else {
      this.preset.set(this.sideViewSelectedOption());
    }
  }

  registerOnChange(fn: (value: PfDateRangeText) => void): void {
    this.onChange = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }

  setDisabledState(isDisabled: boolean): void {
    this.isDisabled.set(isDisabled);
  }

  private onChange: (value: PfDateRangeText) => void = () => undefined;
  private onTouched: () => void = () => undefined;
}

function daysAgo(days: number): Date {
  return moment().subtract(days, 'day').startOf('day').toDate();
}

function parse(value: string | Date | undefined): Date | null {
  if (!value) return null;
  const date = moment(value, FORMAT);
  return date.isValid() ? day(date.toDate()) : null;
}

function text(date: Date | null): string {
  return date ? moment(date).format(FORMAT) : '';
}
