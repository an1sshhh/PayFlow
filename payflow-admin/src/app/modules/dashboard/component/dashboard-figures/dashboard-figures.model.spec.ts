import { describe, expect, it } from 'vitest';
import { FiguresInput, buildFigures } from './dashboard-figures.model';

const input = (more: Partial<FiguresInput> = {}): FiguresInput => ({
  kpi: { total: 1000, captured: 700, failed: 200, successRate: 70 },
  previous: { total: 1005, failed: 194, successRate: 69.3 },
  before: 'yesterday',
  points: [{ bucket: '2026-12-26 11:00', count: 3, capturedCount: 1, failedCount: 1 }, { bucket: '2026-12-26 12:00', count: 9, capturedCount: 8, failedCount: 1 }],
  granularity: 'hour',
  reasons: [{ reason: 'Declined', count: 3 }, { reason: 'Expired', count: 4 }, { reason: 'Declined', count: 2 }],
  methods: [{ type: 'UPI', count: 40 }, { type: 'CARD', count: 60 }],
  currencies: [{ currency: 'INR', captured: '₹ 76.00', attempted: '₹ 100.00', rate: 76 }],
  ...more,
});

describe('buildFigures', () => {
  it('says each change in words, and judges only what is good or bad', () => {
    const f = buildFigures(input());
    expect(f.started.change).toEqual({ text: '5 fewer than yesterday', tone: 'neutral' });
    expect(f.rate.change).toEqual({ text: '0.7 points up', tone: 'good' });
    expect(f.failed.change).toEqual({ text: '6 more than yesterday', tone: 'bad' });
    expect(f.rate.parts.map(p => p.value)).toEqual([700, 200, 100]);
  });

  it('has no rate change when nothing was started before, and none at all without a previous period', () => {
    expect(buildFigures(input({ previous: { total: 0, successRate: 0 } })).rate.change).toBeUndefined();
    expect(buildFigures(input({ previous: undefined })).started.change).toBeUndefined();
  });

  it('adds up one reason over its currencies, and explains more reasons than failures', () => {
    const f = buildFigures(input());
    expect(f.failed.reasons.map(r => [r.name, r.count])).toEqual([['Declined', '5'], ['Expired', '4']]);
    expect(f.failed.note).toBe('');
    expect(buildFigures(input({ kpi: { total: 10, captured: 6, failed: 2 } })).failed.note).toContain('9 payments');
  });

  it('names the busiest hour or day', () => {
    expect(buildFigures(input()).peak).toMatchObject({ value: '9', label: 'Payments in the busiest hour, 12:00' });
    expect(buildFigures(input({ granularity: 'day', points: [{ bucket: '2026-12-03', count: 1, capturedCount: 1, failedCount: 0 }] })).peak?.label)
      .toBe('Payments on the busiest day, 3 Dec');
    expect(buildFigures(input({ points: [] })).peak).toBeNull();
  });

  it('keeps six ways to pay, the last standing for the rest', () => {
    const m = buildFigures(input({ methods: Array.from({ length: 8 }, (_, i) => ({ type: `M${i}`, count: 8 - i })) })).methods!;
    expect(m.value).toBe('22%');
    expect([...m.big, ...m.small].map(t => [t.name, t.count])).toEqual([['M0', '8'], ['M1', '7'], ['M2', '6'], ['M3', '5'], ['M4', '4'], ['3 others', '6']]);
  });

  it('never adds currencies, and shows what was attempted when there is one', () => {
    expect(buildFigures(input()).money).toMatchObject({ value: '₹ 76.00', label: 'Captured in rupees, 76% of what was attempted', rows: [{ name: 'Of ₹ 100.00 attempted', rate: '76%' }] });
    const many = ['INR', 'AED', 'CHF', 'USD', 'EUR', 'GBP', 'SAR'].map(currency => ({ currency, captured: `${currency} 1.00`, attempted: `${currency} 2.00`, rate: 50 }));
    const m = buildFigures(input({ currencies: many })).money!;
    expect(m.rows.map(r => r.name).slice(0, 2)).toEqual(['AED 1.00 in dirhams', 'CHF 1.00 in CHF']);
    expect([m.rows.length, m.more]).toEqual([4, 2]);
    expect(buildFigures(input({ currencies: [] })).money).toBeNull();
  });
});
