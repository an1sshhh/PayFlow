import moment from 'moment-timezone';

/** Quick date presets shared by the recon reports (same set as the Transactions page). */
export type DatePreset = 'today' | 'yesterday' | 'weekly' | 'monthly' | 'lastMonth' | 'custom';

export const DATE_PRESETS: { id: DatePreset; label: string }[] = [
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: 'weekly', label: 'Weekly' },
  { id: 'monthly', label: 'This month' },
  { id: 'lastMonth', label: 'Last month' },
  { id: 'custom', label: 'Custom' },
];

/** Dates are IST calendar days, like the Transactions page and the server's day boundaries. */
const TIMEZONE = 'Asia/Kolkata';

function asLocalDate(m: moment.Moment): Date {
  return new Date(m.year(), m.month(), m.date());
}

/** India's current calendar day as a local-midnight Date (what the date picker produces). */
export function istToday(): Date {
  return asLocalDate(moment().tz(TIMEZONE));
}

/** From/To for a preset, or null for 'custom' (which leaves the pickers as they are). */
export function presetRange(preset: DatePreset): { from: Date; to: Date } | null {
  if (preset === 'custom') { return null; }

  const now = moment().tz(TIMEZONE);
  let from = now.clone();
  let to = now.clone();

  switch (preset) {
    case 'yesterday':
      from = now.clone().subtract(1, 'day');
      to = from.clone();
      break;
    case 'weekly':
      from = now.clone().subtract(6, 'days');
      break;
    case 'monthly':
      from = now.clone().startOf('month');
      break;
    case 'lastMonth':
      from = now.clone().subtract(1, 'month').startOf('month');
      to = now.clone().subtract(1, 'month').endOf('month');
      break;
  }
  return { from: asLocalDate(from), to: asLocalDate(to) };
}

/** A picker value as a valid Date, or null when it was cleared / unparseable. */
export function toDateOrNull(value: Date | string | null | undefined): Date | null {
  if (value === null || value === undefined || value === '') { return null; }
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** `yyyy-MM-dd` for the API, from the picker's local calendar day. */
export function toApiDay(date: Date | null): string {
  return date ? moment(date).format('YYYY-MM-DD') : '';
}

/** Why the From/To pair can't be searched yet, or null when it's fine. */
export function validateDateRange(from: Date | null, to: Date | null): string | null {
  if (!from || !to) { return 'Please select both a From and a To date.'; }
  if (from.getTime() > to.getTime()) { return 'From date cannot be after To date.'; }
  return null;
}
