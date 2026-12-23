import { Currency, DEFAULT_CURRENCY } from '../models/common.model';

/**
 * Money helpers. The API speaks integer minor units (paise) only: format for display with
 * formatMoney(), convert a typed amount with toMinorUnits() and never do arithmetic on
 * formatted values.
 */

const CURRENCY_LOCALES: Record<string, string> = { INR: 'en-IN', USD: 'en-US', AED: 'en-AE' };
const MINOR_UNITS_PER_MAJOR = 100;

export const MAX_AMOUNT_MINOR = 100_000_000_000;

/** 500000 -> "₹5,000.00". Returns the fallback for null / undefined / non-numeric input. */
export function formatMoney(
  minorUnits: number | null | undefined,
  currency: Currency | string | null = DEFAULT_CURRENCY,
  fallback = '-',
): string {
  if (minorUnits === null || minorUnits === undefined || !Number.isFinite(minorUnits)) {
    return fallback;
  }
  const code = currency || DEFAULT_CURRENCY;
  try {
    return new Intl.NumberFormat(CURRENCY_LOCALES[code] ?? 'en-IN', {
      style: 'currency',
      currency: code,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(minorUnits / MINOR_UNITS_PER_MAJOR);
  } catch {
    return `${code} ${(minorUnits / MINOR_UNITS_PER_MAJOR).toFixed(2)}`;
  }
}

/** Compact form for stat tiles and chart axes: 612340000 -> "₹61.2L" (en-IN) / "$6.1M". */
export function formatMoneyCompact(
  minorUnits: number | null | undefined,
  currency: Currency | string | null = DEFAULT_CURRENCY,
  fallback = '-',
): string {
  if (minorUnits === null || minorUnits === undefined || !Number.isFinite(minorUnits)) {
    return fallback;
  }
  const code = currency || DEFAULT_CURRENCY;
  try {
    return new Intl.NumberFormat(CURRENCY_LOCALES[code] ?? 'en-IN', {
      style: 'currency',
      currency: code,
      notation: 'compact',
      maximumFractionDigits: 1,
    }).format(minorUnits / MINOR_UNITS_PER_MAJOR);
  } catch {
    return formatMoney(minorUnits, code, fallback);
  }
}

/**
 * "5000", "5,000.50" or 5000.5 (major units, as typed by a user) -> 500050 minor units.
 * Works on the decimal string, so no floating point multiplication is involved.
 * Returns null when the input is empty, negative, malformed or has more than 2 decimals.
 */
export function toMinorUnits(major: string | number | null | undefined): number | null {
  if (major === null || major === undefined) {
    return null;
  }
  const text = String(major).replace(/,/g, '').trim();
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) {
    return null;
  }
  const whole = Number(match[1]);
  const fraction = Number((match[2] ?? '').padEnd(2, '0'));
  const minor = whole * MINOR_UNITS_PER_MAJOR + fraction;
  return Number.isSafeInteger(minor) ? minor : null;
}

/** 500050 -> "5000.50" (for pre-filling an amount field). */
export function fromMinorUnits(minorUnits: number | null | undefined): string {
  if (minorUnits === null || minorUnits === undefined || !Number.isFinite(minorUnits)) {
    return '';
  }
  const sign = minorUnits < 0 ? '-' : '';
  const absolute = Math.abs(Math.trunc(minorUnits));
  const whole = Math.floor(absolute / MINOR_UNITS_PER_MAJOR);
  const fraction = String(absolute % MINOR_UNITS_PER_MAJOR).padStart(2, '0');
  return `${sign}${whole}.${fraction}`;
}

/** Basis points -> "2.00%". */
export function formatBps(bps: number | null | undefined, fallback = '-'): string {
  if (bps === null || bps === undefined || !Number.isFinite(bps)) {
    return fallback;
  }
  return `${(bps / 100).toFixed(2)}%`;
}

/** Ratio 0-1 -> "94.1%". */
export function formatPercent(
  ratio: number | null | undefined,
  digits = 1,
  fallback = '-',
): string {
  if (ratio === null || ratio === undefined || !Number.isFinite(ratio)) {
    return fallback;
  }
  return `${(ratio * 100).toFixed(digits)}%`;
}

/** 1240 -> "1,240" (Indian digit grouping). */
export function formatNumber(value: number | null | undefined, fallback = '-'): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return fallback;
  }
  return new Intl.NumberFormat('en-IN').format(value);
}
