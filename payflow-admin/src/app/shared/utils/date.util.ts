import { formatDate as ngFormatDate } from '@angular/common';

/**
 * Date helpers. The API sends and expects ISO-8601 UTC strings.
 *
 * Display rule (one format app-wide, browser time zone, 24h): show dates with the `pfDate` pipe
 * or formatDisplayDateTime / formatDisplayDateTimeSeconds / formatDisplayDate. No ISO strings,
 * toLocaleString() or ad-hoc formats in the UI. CSV / PDF exports may keep their own formats.
 */

export const DEFAULT_DATE_TIME_FORMAT = 'dd MMM yyyy, HH:mm';
export const DEFAULT_DATE_FORMAT = 'dd MMM yyyy';
export const PRECISE_DATE_TIME_FORMAT = 'dd MMM yyyy, HH:mm:ss';

export type DateInput = string | number | Date | null | undefined;

/** Formats in the browser's time zone. Returns the fallback for empty or invalid input. */
export function formatDateTime(
  value: DateInput,
  format: string = DEFAULT_DATE_TIME_FORMAT,
  fallback = '-',
): string {
  if (value === null || value === undefined || value === '') {
    return fallback;
  }
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return fallback;
  }
  return ngFormatDate(date, format, 'en-US');
}

/**
 * THE display format for a date and time anywhere in the UI: "31 Jan 2026, 15:00" (24h).
 * Same as the `pfDate` pipe's default. Empty or invalid input gives the fallback.
 */
export function formatDisplayDateTime(value: DateInput, fallback = '-'): string {
  return formatDateTime(value, DEFAULT_DATE_TIME_FORMAT, fallback);
}

/**
 * Display date and time with seconds, "31 Jan 2026, 15:00:07", where seconds matter (audit and
 * activity detail, webhook attempts). Same as `pfDate: 'seconds'`.
 */
export function formatDisplayDateTimeSeconds(value: DateInput, fallback = '-'): string {
  return formatDateTime(value, PRECISE_DATE_TIME_FORMAT, fallback);
}

/** Display date without time, "31 Jan 2026". Same as `pfDate: 'date'`. */
export function formatDisplayDate(value: DateInput, fallback = '-'): string {
  return formatDateTime(value, DEFAULT_DATE_FORMAT, fallback);
}

/** "2026-01-31" (value of pf-date-picker) -> ISO start of that local day; undefined when empty. */
export function toIsoStartOfDay(dateValue: string | null | undefined): string | undefined {
  const date = parseLocalDate(dateValue);
  return date ? date.toISOString() : undefined;
}

/**
 * "2026-01-31" -> ISO start of the NEXT local day. Use for the `to` query parameter, which
 * the API treats as exclusive, so that the picked day is fully included.
 */
export function toIsoEndOfDayExclusive(dateValue: string | null | undefined): string | undefined {
  const date = parseLocalDate(dateValue);
  if (!date) {
    return undefined;
  }
  date.setDate(date.getDate() + 1);
  return date.toISOString();
}

/** Value of a `datetime` pf-date-picker ("2026-01-31T09:30") -> ISO string; undefined when empty. */
export function toIsoDateTime(dateTimeValue: string | null | undefined): string | undefined {
  if (!dateTimeValue) {
    return undefined;
  }
  const date = new Date(dateTimeValue);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/** "3 minutes ago", "in 2 hours", "just now". */
export function formatRelativeTime(
  value: DateInput,
  now: Date = new Date(),
  fallback = '-',
): string {
  if (value === null || value === undefined || value === '') {
    return fallback;
  }
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return fallback;
  }
  const diffSeconds = Math.round((date.getTime() - now.getTime()) / 1000);
  const absolute = Math.abs(diffSeconds);
  if (absolute < 10) {
    return 'just now';
  }
  const units: Array<[number, string]> = [
    [60, 'second'],
    [60, 'minute'],
    [24, 'hour'],
    [30, 'day'],
    [12, 'month'],
    [Number.POSITIVE_INFINITY, 'year'],
  ];
  let amount = absolute;
  let unit = 'second';
  for (const [size, name] of units) {
    unit = name;
    if (amount < size) {
      break;
    }
    amount = Math.floor(amount / size);
  }
  const label = `${amount} ${unit}${amount === 1 ? '' : 's'}`;
  return diffSeconds < 0 ? `${label} ago` : `in ${label}`;
}

/** 45210 -> "45.2 s"; 231 -> "231 ms"; 3900000 -> "1 h 5 min". */
export function formatDuration(ms: number | null | undefined, fallback = '-'): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) {
    return fallback;
  }
  if (ms < 1000) {
    return `${Math.round(ms)} ms`;
  }
  const seconds = ms / 1000;
  if (seconds < 60) {
    return `${seconds.toFixed(1)} s`;
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes} min ${Math.round(seconds % 60)} s`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours} h ${minutes % 60} min`;
  }
  return `${Math.floor(hours / 24)} d ${hours % 24} h`;
}

function parseLocalDate(dateValue: string | null | undefined): Date | null {
  if (!dateValue) {
    return null;
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateValue);
  if (!match) {
    return null;
  }
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(date.getTime()) ? null : date;
}
