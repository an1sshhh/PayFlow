/**
 * Pure formatting helpers of the dashboard: IST labels, percentages, compact counts and the
 * period-over-period deltas. Calendar days and clock times are India Standard Time
 * (UTC+05:30, no daylight saving) whatever the browser zone is.
 */
import { PaymentMethod } from '../../shared/models';
import { formatNumber, humanize } from '../../shared/utils';
import { KpiDelta } from './dashboard.models';

export const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;
export const HOUR_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * HOUR_MS;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const NO_REASON_LABEL = 'No reason recorded';
export const UNKNOWN_FAILURE_CODE = 'UNKNOWN';

interface IstParts {
  year: number;
  month: number;
  day: number;
  hours: number;
  minutes: number;
  seconds: number;
}

const pad = (value: number): string => String(value).padStart(2, '0');

function toMs(value: string | number | Date): number {
  return value instanceof Date
    ? value.getTime()
    : typeof value === 'number'
      ? value
      : Date.parse(value);
}

function istParts(value: string | number | Date): IstParts {
  const shifted = new Date(toMs(value) + IST_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth(),
    day: shifted.getUTCDate(),
    hours: shifted.getUTCHours(),
    minutes: shifted.getUTCMinutes(),
    seconds: shifted.getUTCSeconds(),
  };
}

/** '14:30' (IST). */
export function istTime(value: string | number | Date): string {
  const p = istParts(value);
  return `${pad(p.hours)}:${pad(p.minutes)}`;
}

/** '14:30:05' (IST). */
export function istTimeWithSeconds(value: string | number | Date): string {
  const p = istParts(value);
  return `${pad(p.hours)}:${pad(p.minutes)}:${pad(p.seconds)}`;
}

/** The IST calendar day of an instant: '2026-12-16'. */
export function istDayKey(value: string | number | Date): string {
  const p = istParts(value);
  return `${p.year}-${pad(p.month + 1)}-${pad(p.day)}`;
}

/** '16 Dec' (IST). */
export function istShortDate(value: string | number | Date): string {
  const p = istParts(value);
  return `${p.day} ${MONTHS[p.month]}`;
}

/** '16 Dec 2026 14:30:05' (IST) - the "Generated" line of an export. */
export function istDateTime(value: string | number | Date): string {
  const p = istParts(value);
  return `${p.day} ${MONTHS[p.month]} ${p.year} ${istTimeWithSeconds(value)}`;
}

/** Start of an IST calendar day ('YYYY-MM-DD') in epoch ms, or NaN when malformed. */
export function istDayStart(day: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(day);
  if (!match) {
    return Number.NaN;
  }
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) - IST_OFFSET_MS;
}

/** 'YYYY-MM-DD' -> '16 Dec 2026'. */
export function dayLabel(day: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(day);
  return match ? `${Number(match[3])} ${MONTHS[Number(match[2]) - 1]} ${match[1]}` : day;
}

/** 'YYYY-MM-DD' -> '16 Dec'. */
export function dayShortLabel(day: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(day);
  return match ? `${Number(match[3])} ${MONTHS[Number(match[2]) - 1]}` : day;
}

/** '16 Dec 2026' or '1 Dec 2026 – 16 Dec 2026'. */
export function rangeLabel(fromDay: string, toDay: string): string {
  const from = dayLabel(fromDay);
  const to = dayLabel(toDay);
  return from === to ? from : `${from} – ${to}`;
}

/** '20261201-20261216' (export file names). */
export function rangeSlug(fromDay: string, toDay: string): string {
  return `${fromDay.replace(/-/g, '')}-${toDay.replace(/-/g, '')}`;
}

/** 'Currency summary' -> 'currency-summary'. */
export function slugify(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

/** Ratio 0-1 -> '83%' (whole percent, as the dashboard shows rates). */
export function pct(ratio: number | null | undefined): string {
  const value = ratio ?? 0;
  return `${Math.round((Number.isFinite(value) ? value : 0) * 100)}%`;
}

/** part / whole as a 0-1 ratio; 0 when whole is 0. */
export function ratioOf(part: number, whole: number): number {
  return whole > 0 ? part / whole : 0;
}

/** 1,284 / 12.9K / 4.2M - the full value goes in the tooltip. */
export function compactCount(value: number | null | undefined): string {
  const v = value ?? 0;
  if (v >= 10_000_000) {
    return `${(v / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  }
  if (v >= 100_000) {
    return `${(v / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  }
  return formatNumber(v, '0');
}

/** Count with Indian digit grouping; 0 for missing values. */
export function count(value: number | null | undefined): string {
  return formatNumber(value ?? 0, '0');
}

/** A count with its noun: "1 acquirer", "3 acquirers", "2 currencies". */
export function countOf(
  value: number | null | undefined,
  singular: string,
  plural = `${singular}s`,
): string {
  return `${count(value)} ${(value ?? 0) === 1 ? singular : plural}`;
}

/**
 * Title of a table's in-body empty state: a search with no match names the query, otherwise
 * `idle` (nothing in the selected range).
 */
export function emptyTitle(
  search: string,
  noun: string,
  idle = 'No data for these filters',
): string {
  const query = search.trim();
  return query ? `No ${noun} matches "${query}"` : idle;
}

/** What to try when nothing is in the selected range (banner, tables and charts alike). */
export const EMPTY_HINT = 'Try a wider date range or clear a filter.';

/** Hint under emptyTitle(): a search with no match, otherwise `idle`. */
export function emptyHint(search: string, idle = EMPTY_HINT): string {
  return search.trim() ? 'Clear the search to see every row.' : idle;
}

/** Success-rate tone: good at 70% and above, mid from 40%, low below. */
export function rateTone(ratio: number | null | undefined): 'good' | 'mid' | 'low' {
  const value = ratio ?? 0;
  if (value >= 0.7) {
    return 'good';
  }
  return value >= 0.4 ? 'mid' : 'low';
}

/**
 * pf-badge tone of a success rate (never an error colour: low rates are amber). With a
 * `volume` of 0 there is no result to judge, so the badge stays neutral (as the glance tile).
 */
export function rateBadgeTone(
  ratio: number | null | undefined,
  volume?: number | null,
): 'success' | 'primary' | 'warning' | 'neutral' {
  if (volume === 0) {
    return 'neutral';
  }
  const tone = rateTone(ratio);
  return tone === 'good' ? 'success' : tone === 'mid' ? 'primary' : 'warning';
}

/** 'CARD_DECLINED' -> 'Card declined'; the missing-code bucket reads 'No reason recorded'. */
export function failureReason(code: string): string {
  return !code || code === UNKNOWN_FAILURE_CODE ? NO_REASON_LABEL : humanize(code);
}

const METHOD_LABELS: Record<PaymentMethod, string> = {
  card: 'Card',
  upi: 'UPI',
  netbanking: 'Netbanking',
  wallet: 'Wallet',
};

/** A payment method's colour is fixed (a design token), so it never moves between ranges. */
const METHOD_COLORS: Record<PaymentMethod, string> = {
  card: '--chart_color_1',
  upi: '--chart_color_2',
  netbanking: '--chart_color_5',
  wallet: '--chart_color_3',
};

export function methodLabel(method: string): string {
  return METHOD_LABELS[method as PaymentMethod] ?? humanize(method);
}

export function methodColor(method: string): string {
  return METHOD_COLORS[method as PaymentMethod] ?? '--color_neutral';
}

/** Up / down / flat, where anything within `threshold` of zero counts as flat. */
function directionOf(change: number, threshold: number): KpiDelta['dir'] {
  if (Math.abs(change) < threshold) {
    return 'flat';
  }
  return change > 0 ? 'up' : 'down';
}

/** Whether a move is good or bad; `upIsGood === null` carries no judgement. */
function toneOf(dir: KpiDelta['dir'], upIsGood: boolean | null): KpiDelta['tone'] {
  if (dir === 'flat' || upIsGood === null) {
    return 'neutral';
  }
  return (dir === 'up') === upIsGood ? 'good' : 'bad';
}

/**
 * Count change vs the previous period: 'X%' (one decimal under 10%), 'Flat' under 0.5%,
 * 'new' when the previous value was 0. Null when the previous period is not known.
 */
export function countDelta(
  current: number,
  previous: number | null,
  upIsGood: boolean | null,
  previousLabel: string,
): KpiDelta | null {
  if (previous === null) {
    return null;
  }
  const title = `vs ${previousLabel}: ${count(previous)}`;
  if (!previous) {
    return current ? { text: 'new', dir: 'up', tone: 'neutral', title } : null;
  }
  const change = ((current - previous) / previous) * 100;
  const dir = directionOf(change, 0.5);
  const magnitude = Math.abs(change);
  return {
    text: `${magnitude.toFixed(magnitude < 10 ? 1 : 0)}%`,
    dir,
    tone: toneOf(dir, upIsGood),
    title,
  };
}

/** Success-rate change in percentage points ('Flat' under 0.1 pts). Rates are 0-1 ratios. */
export function rateDelta(
  current: number,
  previous: number,
  previousTotal: number | null,
  previousLabel: string,
): KpiDelta | null {
  if (!previousTotal) {
    return null;
  }
  const points = (current - previous) * 100;
  const dir = directionOf(points, 0.1);
  return {
    text: `${Math.abs(points).toFixed(1)} pts`,
    dir,
    tone: toneOf(dir, true),
    title: `vs ${previousLabel}: ${(previous * 100).toFixed(1)}%`,
  };
}

/** 'Flat' or the delta text (export cells). */
export function deltaLabel(delta: KpiDelta | null): string {
  if (!delta) {
    return '';
  }
  return delta.dir === 'flat' ? 'Flat' : delta.text;
}

/**
 * '15 Dec, until 14:30' / '9 Dec – 15 Dec, until 14:30' / '30 Nov – 6 Dec'. `to` is exclusive,
 * so a whole-day period ends on the day before it.
 */
export function previousPeriodLabel(from: string, to: string, partial: boolean): string {
  const fromMs = Date.parse(from);
  const lastMs = partial ? Date.parse(to) : Date.parse(to) - 1;
  const first = istShortDate(fromMs);
  const last = istShortDate(lastMs);
  const days = istDayKey(fromMs) === istDayKey(lastMs) ? first : `${first} – ${last}`;
  return partial ? `${days}, until ${istTime(to)}` : days;
}

/** Words for the comparison in insight sentences. */
export function comparisonPhrase(from: string, to: string, partial: boolean): string {
  if (!partial) {
    return 'the previous period';
  }
  const oneDay = istDayKey(from) === istDayKey(to);
  return oneDay
    ? `the same time yesterday (until ${istTime(to)})`
    : `the same point in the previous period (${previousPeriodLabel(from, to, partial)})`;
}
