import {
  comparisonPhrase,
  compactCount,
  countDelta,
  emptyHint,
  emptyTitle,
  failureReason,
  istDateTime,
  pct,
  previousPeriodLabel,
  rangeLabel,
  rangeSlug,
  rateBadgeTone,
  rateDelta,
  slugify,
} from './dashboard-format.util';

describe('dashboard format helpers', () => {
  it('formats ranges, slugs and IST times', () => {
    expect(rangeLabel('2026-12-16', '2026-12-16')).toBe('16 Dec 2026');
    expect(rangeLabel('2026-12-01', '2026-12-16')).toBe('1 Dec 2026 – 16 Dec 2026');
    expect(rangeSlug('2026-12-01', '2026-12-16')).toBe('20261201-20261216');
    expect(slugify('Card BINs & Currency summary')).toBe('card-bins-currency-summary');
    expect(istDateTime('2026-12-16T10:00:05.000Z')).toBe('16 Dec 2026 15:30:05');
  });

  it('formats rates and compact counts', () => {
    expect(pct(0.8312)).toBe('83%');
    expect(pct(null)).toBe('0%');
    expect(compactCount(1284)).toBe('1,284');
    expect(compactCount(129_400)).toBe('129.4K');
    expect(compactCount(42_000_000)).toBe('42M');
    expect(rateBadgeTone(0.7)).toBe('success');
    expect(rateBadgeTone(0.5)).toBe('primary');
    expect(rateBadgeTone(0.2)).toBe('warning');
    expect(rateBadgeTone(0, 0)).toBe('neutral');
    expect(rateBadgeTone(0, 4)).toBe('warning');
  });

  it('computes count and rate deltas like the reference dashboard', () => {
    expect(countDelta(110, 100, null, 'P')).toEqual({
      text: '10%',
      dir: 'up',
      tone: 'neutral',
      title: 'vs P: 100',
    });
    expect(countDelta(95, 100, true, 'P')).toMatchObject({
      text: '5.0%',
      dir: 'down',
      tone: 'bad',
    });
    expect(countDelta(1002, 1000, true, 'P')?.dir).toBe('flat');
    expect(countDelta(5, 0, true, 'P')).toMatchObject({ text: 'new', tone: 'neutral' });
    expect(countDelta(0, 0, true, 'P')).toBeNull();
    expect(countDelta(5, null, true, 'P')).toBeNull();
    expect(rateDelta(0.8, 0.85, 10, 'P')).toMatchObject({
      text: '5.0 pts',
      dir: 'down',
      tone: 'bad',
      title: 'vs P: 85.0%',
    });
    expect(rateDelta(0.8, 0.8005, 10, 'P')?.dir).toBe('flat');
    expect(rateDelta(0.8, 0.5, 0, 'P')).toBeNull();
  });

  it('describes the previous period', () => {
    expect(previousPeriodLabel('2026-12-14T18:30:00.000Z', '2026-12-15T10:00:00.000Z', true)).toBe(
      '15 Dec, until 15:30',
    );
    expect(previousPeriodLabel('2026-11-30T18:30:00.000Z', '2026-12-07T18:30:00.000Z', false)).toBe(
      '1 Dec – 7 Dec',
    );
    expect(comparisonPhrase('2026-11-30T18:30:00.000Z', '2026-12-07T18:30:00.000Z', false)).toBe(
      'the previous period',
    );
    expect(comparisonPhrase('2026-12-08T18:30:00.000Z', '2026-12-15T10:00:00.000Z', true)).toBe(
      'the same point in the previous period (9 Dec – 15 Dec, until 15:30)',
    );
  });

  it('humanizes failure codes', () => {
    expect(failureReason('CARD_DECLINED')).toBe('Card declined');
    expect(failureReason('UNKNOWN')).toBe('No reason recorded');
    expect(failureReason('')).toBe('No reason recorded');
  });

  it('words a table empty state for an empty range and for a search with no match', () => {
    expect(emptyTitle('', 'currency')).toBe('No data for these filters');
    expect(emptyTitle('  ', 'reason', 'No failed transactions')).toBe('No failed transactions');
    expect(emptyTitle(' AED ', 'currency')).toBe('No currency matches "AED"');
    expect(emptyHint('')).toBe('Try a wider date range or clear a filter.');
    expect(emptyHint(' ', 'Nothing failed in this range.')).toBe('Nothing failed in this range.');
    expect(emptyHint('AED')).toBe('Clear the search to see every row.');
    expect(emptyHint('AED', 'Nothing failed in this range.')).toBe(
      'Clear the search to see every row.',
    );
  });
});
