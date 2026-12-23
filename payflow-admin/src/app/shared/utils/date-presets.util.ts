/**
 * Date range presets and helpers for list and dashboard filters. Calendar days are India
 * Standard Time (Asia/Kolkata, UTC+05:30, no daylight saving), whatever the browser zone is.
 *
 * pf-date-picker works with 'YYYY-MM-DD' strings: use `presetRangeValues()` / `istTodayValue()`
 * for the controls and `toApiRange()` for the `from` / `to` query parameters (from inclusive,
 * to exclusive).
 */

export type DatePresetKey = 'today' | 'yesterday' | 'weekly' | 'thisMonth' | 'lastMonth' | 'custom';

export interface DatePreset {
  key: DatePresetKey;
  label: string;
}

export const DATE_PRESETS: readonly DatePreset[] = [
  { key: 'today', label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: 'weekly', label: 'Weekly' },
  { key: 'thisMonth', label: 'This month' },
  { key: 'lastMonth', label: 'Last month' },
  { key: 'custom', label: 'Custom' },
];

/** A picker date: a Date (its local calendar day counts) or a 'YYYY-MM-DD' string. */
export type PickerDate = Date | string | null | undefined;

export interface DateRange {
  from: Date;
  to: Date;
}

export interface DateRangeValues {
  from: string;
  to: string;
}

export interface ApiDateRange {
  from: string;
  to: string;
}

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

interface CalendarDay {
  year: number;
  month: number;
  day: number;
}

/** The IST calendar day of an instant. */
function istDay(instant: Date): CalendarDay {
  const shifted = new Date(instant.getTime() + IST_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth(),
    day: shifted.getUTCDate(),
  };
}

function localMidnight({ year, month, day }: CalendarDay): Date {
  return new Date(year, month, day);
}

function addDays({ year, month, day }: CalendarDay, days: number): CalendarDay {
  const date = new Date(Date.UTC(year, month, day + days));
  return { year: date.getUTCFullYear(), month: date.getUTCMonth(), day: date.getUTCDate() };
}

/** The calendar day a picker value stands for, or null when empty or invalid. */
function pickerDay(value: PickerDate): CalendarDay | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime())
      ? null
      : { year: value.getFullYear(), month: value.getMonth(), day: value.getDate() };
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) {
    return null;
  }
  return { year: Number(match[1]), month: Number(match[2]) - 1, day: Number(match[3]) };
}

/** Start of an IST calendar day as an instant. */
function istStart({ year, month, day }: CalendarDay): Date {
  return new Date(Date.UTC(year, month, day) - IST_OFFSET_MS);
}

function toValue({ year, month, day }: CalendarDay): string {
  return `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function presetDays(key: DatePresetKey, now: Date): { from: CalendarDay; to: CalendarDay } {
  const today = istDay(now);
  switch (key) {
    case 'yesterday': {
      const yesterday = addDays(today, -1);
      return { from: yesterday, to: yesterday };
    }
    case 'weekly':
      return { from: addDays(today, -6), to: today };
    case 'thisMonth':
      return { from: { ...today, day: 1 }, to: today };
    case 'lastMonth': {
      const lastOfPrevious = addDays({ ...today, day: 1 }, -1);
      return { from: { ...lastOfPrevious, day: 1 }, to: lastOfPrevious };
    }
    case 'today':
    case 'custom':
    default:
      return { from: today, to: today };
  }
}

/** The preset's IST calendar days as local-midnight Dates ('custom' = today). */
export function presetRange(key: DatePresetKey, now: Date = new Date()): DateRange {
  const { from, to } = presetDays(key, now);
  return { from: localMidnight(from), to: localMidnight(to) };
}

/** The preset's IST calendar days as pf-date-picker values ('YYYY-MM-DD'). */
export function presetRangeValues(key: DatePresetKey, now: Date = new Date()): DateRangeValues {
  const { from, to } = presetDays(key, now);
  return { from: toValue(from), to: toValue(to) };
}

/** Today in IST as a local-midnight Date (maximum date of the pickers). */
export function istToday(now: Date = new Date()): Date {
  return localMidnight(istDay(now));
}

/** Today in IST as a pf-date-picker value: `[max]="istTodayValue()"`. */
export function istTodayValue(now: Date = new Date()): string {
  return toValue(istDay(now));
}

/**
 * Picker range -> API range: `from` = ISO start of the IST day of `from`; `to` = ISO start of
 * the IST day after `to`, capped at now (the API treats `to` as exclusive). Null when a date is
 * missing.
 */
export function toApiRange(
  from: PickerDate,
  to: PickerDate,
  now: Date = new Date(),
): ApiDateRange | null {
  const fromDay = pickerDay(from);
  const toDay = pickerDay(to);
  if (!fromDay || !toDay) {
    return null;
  }
  const end = istStart(addDays(toDay, 1));
  const cappedEnd = end.getTime() > now.getTime() ? now : end;
  return { from: istStart(fromDay).toISOString(), to: cappedEnd.toISOString() };
}

/** Number of calendar days a picker range covers (inclusive), or null when incomplete. */
export function rangeDays(from: PickerDate, to: PickerDate): number | null {
  const fromDay = pickerDay(from);
  const toDay = pickerDay(to);
  if (!fromDay || !toDay) {
    return null;
  }
  const span =
    Date.UTC(toDay.year, toDay.month, toDay.day) -
    Date.UTC(fromDay.year, fromDay.month, fromDay.day);
  return Math.round(span / DAY_MS) + 1;
}

/** Validation message for a picker range, or null when it is valid. */
export function validateDateRange(from: PickerDate, to: PickerDate): string | null {
  const days = rangeDays(from, to);
  if (days === null) {
    return 'Please select both a From and a To date.';
  }
  if (days < 1) {
    return 'From date cannot be after To date.';
  }
  return null;
}
