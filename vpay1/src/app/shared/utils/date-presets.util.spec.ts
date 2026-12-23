import {
  DATE_PRESETS,
  istToday,
  istTodayValue,
  presetRange,
  presetRangeValues,
  rangeDays,
  toApiRange,
  validateDateRange,
} from './date-presets.util';

// 20:00 UTC on 15 March is 01:30 IST on 16 March.
const NOW = new Date('2026-03-15T20:00:00.000Z');

describe('date presets', () => {
  it('lists the reference presets in order', () => {
    expect(DATE_PRESETS.map((preset) => preset.label)).toEqual([
      'Today',
      'Yesterday',
      'Weekly',
      'This month',
      'Last month',
      'Custom',
    ]);
  });

  it('uses the IST calendar day', () => {
    expect(istTodayValue(NOW)).toBe('2026-03-16');
    const today = istToday(NOW);
    expect([today.getFullYear(), today.getMonth(), today.getDate()]).toEqual([2026, 2, 16]);
    expect(today.getHours()).toBe(0);
  });

  it('computes every preset range', () => {
    expect(presetRangeValues('today', NOW)).toEqual({ from: '2026-03-16', to: '2026-03-16' });
    expect(presetRangeValues('yesterday', NOW)).toEqual({ from: '2026-03-15', to: '2026-03-15' });
    expect(presetRangeValues('weekly', NOW)).toEqual({ from: '2026-03-10', to: '2026-03-16' });
    expect(presetRangeValues('thisMonth', NOW)).toEqual({ from: '2026-03-01', to: '2026-03-16' });
    expect(presetRangeValues('lastMonth', NOW)).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(presetRangeValues('custom', NOW)).toEqual({ from: '2026-03-16', to: '2026-03-16' });
  });

  it('handles January for last month', () => {
    const january = new Date('2026-01-10T06:00:00.000Z');
    expect(presetRangeValues('lastMonth', january)).toEqual({
      from: '2025-12-01',
      to: '2025-12-31',
    });
  });

  it('returns local-midnight Dates for presetRange', () => {
    const { from, to } = presetRange('weekly', NOW);
    expect([from.getFullYear(), from.getMonth(), from.getDate(), from.getHours()]).toEqual([
      2026, 2, 10, 0,
    ]);
    expect([to.getFullYear(), to.getMonth(), to.getDate()]).toEqual([2026, 2, 16]);
  });

  it('converts a picker range to the API range in IST', () => {
    expect(toApiRange('2026-03-01', '2026-03-10', NOW)).toEqual({
      from: '2026-02-28T18:30:00.000Z',
      to: '2026-03-10T18:30:00.000Z',
    });
    expect(toApiRange(new Date(2026, 2, 1), new Date(2026, 2, 10), NOW)).toEqual({
      from: '2026-02-28T18:30:00.000Z',
      to: '2026-03-10T18:30:00.000Z',
    });
  });

  it('caps the end of the API range at now', () => {
    expect(toApiRange('2026-03-16', '2026-03-16', NOW)).toEqual({
      from: '2026-03-15T18:30:00.000Z',
      to: NOW.toISOString(),
    });
  });

  it('returns null for an incomplete range', () => {
    expect(toApiRange('', '2026-03-10', NOW)).toBeNull();
    expect(toApiRange('2026-03-10', null, NOW)).toBeNull();
  });

  it('validates a range', () => {
    expect(validateDateRange('', '2026-03-10')).toBe('Please select both a From and a To date.');
    expect(validateDateRange('2026-03-11', '2026-03-10')).toBe(
      'From date cannot be after To date.',
    );
    expect(validateDateRange('2026-03-10', '2026-03-10')).toBeNull();
    expect(rangeDays('2026-01-01', '2026-03-31')).toBe(90);
  });
});
