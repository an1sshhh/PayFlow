import { PfFlowPart, paymentTypeText } from '../../../../ui/data';
import { TrendPoint, trendBucketLabel } from '../dashboard-trend/dashboard-trend.component';

export interface FigureChange { text: string; tone: 'neutral' | 'good' | 'bad' }
export interface MethodTile { name: string; count: string; grow: number }
export interface CurrencyFigure { currency: string; captured: string; attempted: string; rate: number }

/** What the six cells show, ready to print. */
export interface DashboardFigures {
  started: { value: string; change?: FigureChange };
  rate: { value: string; change?: FigureChange; parts: PfFlowPart[] };
  peak: { value: string; label: string; bucket: string } | null;
  failed: { value: string; change?: FigureChange; reasons: { name: string; count: string; width: number }[]; more: number; note: string };
  methods: { value: string; label: string; big: MethodTile[]; small: MethodTile[] } | null;
  money: { value: string; label: string; rows: { name: string; rate: string; width: number }[]; more: number } | null;
}

export interface FiguresInput {
  kpi: { total?: number; captured?: number; failed?: number; successRate?: number };
  previous?: { total?: number; failed?: number; successRate?: number };
  /** "yesterday", "the 7 days before" */
  before: string;
  points: TrendPoint[];
  granularity: 'hour' | 'day';
  reasons: { reason: string; count: number }[];
  methods: { type: string; count: number }[];
  /** Largest first. */
  currencies: CurrencyFigure[];
}

const REASONS = 4;
const METHODS = 6;
const CURRENCIES = 4;
const CURRENCY_WORDS: Record<string, string> = { INR: 'rupees', AED: 'dirhams', USD: 'US dollars', EUR: 'euros', GBP: 'pounds' };

export const countText = (value: number): string => value.toLocaleString('en-IN');
const whole = (value: number): string => `${value.toFixed(0)}%`;
const inWords = (currency: string): string => CURRENCY_WORDS[currency] ?? currency;

function countChange(now: number, before: number, words: string, fewerIsGood: boolean): FigureChange {
  const diff = now - before;
  if (!diff) return { text: `Same as ${words}`, tone: 'neutral' };
  return {
    text: `${countText(Math.abs(diff))} ${diff > 0 ? 'more' : 'fewer'} than ${words}`,
    tone: !fewerIsGood ? 'neutral' : diff > 0 ? 'bad' : 'good',
  };
}

function rateChange(now: number, before: number): FigureChange {
  const points = Math.abs(now - before).toFixed(1);
  if (points === '0.0') return { text: 'No change', tone: 'neutral' };
  return { text: `${points} points ${now > before ? 'up' : 'down'}`, tone: now > before ? 'good' : 'bad' };
}

function peakOf(points: TrendPoint[], granularity: 'hour' | 'day'): DashboardFigures['peak'] {
  if (!points.length) return null;
  const peak = points.reduce((best, p) => (p.count > best.count ? p : best), points[0]);
  const where = trendBucketLabel(peak.bucket, granularity);
  return { value: countText(peak.count), bucket: peak.bucket, label: `Payments ${granularity === 'hour' ? 'in the busiest hour' : 'on the busiest day'}, ${where}` };
}

function failedOf(input: FiguresInput, failed: number): Pick<DashboardFigures['failed'], 'reasons' | 'more' | 'note'> {
  const byReason = new Map<string, number>();
  for (const r of input.reasons) byReason.set(r.reason, (byReason.get(r.reason) ?? 0) + r.count);
  const sorted = [...byReason.entries()].sort((a, b) => b[1] - a[1]);
  const total = sorted.reduce((sum, [, count]) => sum + count, 0);
  const top = sorted[0]?.[1] || 1;
  return {
    reasons: sorted.slice(0, REASONS).map(([name, count]) => ({ name, count: countText(count), width: (count / top) * 100 })),
    more: Math.max(0, sorted.length - REASONS),
    // A payment can carry a reason from an earlier attempt and still end in another status.
    note: total > failed ? `Reasons stand on ${countText(total)} payments, and some of those did not end as failed.` : '',
  };
}

function methodsOf(list: FiguresInput['methods']): DashboardFigures['methods'] {
  const total = list.reduce((sum, m) => sum + m.count, 0);
  if (!total) return null;
  const sorted = [...list].sort((a, b) => b.count - a.count);
  const kept = sorted.length > METHODS ? sorted.slice(0, METHODS - 1) : sorted;
  const rest = sorted.slice(kept.length);
  const tiles = kept.map(m => ({ name: paymentTypeText(m.type), count: countText(m.count), grow: m.count }));
  if (rest.length) {
    const count = rest.reduce((sum, m) => sum + m.count, 0);
    tiles.push({ name: `${rest.length} others`, count: countText(count), grow: count });
  }
  return {
    value: whole((sorted[0].count / total) * 100),
    label: sorted.length === 1 ? `${tiles[0].name}, the only way to pay used` : `${tiles[0].name}, the most used way to pay`,
    big: tiles.slice(0, 2),
    small: tiles.slice(2),
  };
}

/** Amounts are never added across currencies: the largest leads, the others follow with their own share. */
function moneyOf(currencies: CurrencyFigure[]): DashboardFigures['money'] {
  const [first, ...others] = currencies;
  if (!first) return null;
  return {
    value: first.captured,
    label: `Captured in ${inWords(first.currency)}, ${whole(first.rate)} of what was attempted`,
    rows: others.length
      ? others.slice(0, CURRENCIES).map(c => ({ name: `${c.captured} in ${inWords(c.currency)}`, rate: whole(c.rate), width: c.rate }))
      : [{ name: `Of ${first.attempted} attempted`, rate: whole(first.rate), width: first.rate }],
    more: Math.max(0, others.length - CURRENCIES),
  };
}

export function buildFigures(input: FiguresInput): DashboardFigures {
  const { kpi, previous: p, before } = input;
  const total = kpi.total ?? 0;
  const captured = kpi.captured ?? 0;
  const failed = kpi.failed ?? 0;
  const rate = kpi.successRate ?? 0;
  return {
    started: { value: countText(total), change: p && countChange(total, p.total ?? 0, before, false) },
    rate: {
      value: `${rate.toFixed(1)}%`,
      // Without earlier payments there was no rate, which is not the same as 0%.
      change: p?.total ? rateChange(rate, p.successRate ?? 0) : undefined,
      parts: [
        { label: 'captured', value: captured, tone: 'main' },
        { label: 'failed', value: failed, tone: 'failed' },
        { label: 'other', value: Math.max(0, total - captured - failed), tone: 'other' },
      ],
    },
    peak: peakOf(input.points, input.granularity),
    failed: { value: countText(failed), change: p && countChange(failed, p.failed ?? 0, before, true), ...failedOf(input, failed) },
    methods: methodsOf(input.methods),
    money: moneyOf(input.currencies),
  };
}
