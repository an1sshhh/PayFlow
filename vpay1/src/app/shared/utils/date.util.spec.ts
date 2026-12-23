import { DatePipe } from '../pipes/date.pipe';
import {
  formatDisplayDate,
  formatDisplayDateTime,
  formatDisplayDateTimeSeconds,
} from './date.util';

describe('display date formatters', () => {
  // Local time, so the expectations hold in any time zone.
  const value = new Date(2026, 0, 31, 15, 4, 7);

  it('formats date and time as dd MMM yyyy, HH:mm (24h)', () => {
    expect(formatDisplayDateTime(value)).toBe('31 Jan 2026, 15:04');
    expect(formatDisplayDateTime(new Date(2026, 11, 2, 9, 5))).toBe('02 Dec 2026, 09:05');
  });

  it('adds seconds only in the seconds variant', () => {
    expect(formatDisplayDateTimeSeconds(value)).toBe('31 Jan 2026, 15:04:07');
    expect(formatDisplayDate(value)).toBe('31 Jan 2026');
  });

  it('returns the fallback for empty or invalid input', () => {
    expect(formatDisplayDateTime(null)).toBe('-');
    expect(formatDisplayDateTime('', 'Never')).toBe('Never');
    expect(formatDisplayDateTimeSeconds('not a date')).toBe('-');
  });

  it('matches the pfDate pipe', () => {
    const pipe = new DatePipe();
    expect(pipe.transform(value)).toBe(formatDisplayDateTime(value));
    expect(pipe.transform(value, 'seconds')).toBe(formatDisplayDateTimeSeconds(value));
    expect(pipe.transform(value, 'precise')).toBe(formatDisplayDateTimeSeconds(value));
  });
});
