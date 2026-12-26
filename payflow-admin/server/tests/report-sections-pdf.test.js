/**
 * Report sections in the Payment Transaction Report PDF.
 *
 *  - reportSectionsPdf.service renders each section from getSections data (pure HTML).
 *  - transactionsReportExport.resolvePdfTemplates keeps section templates for the PDF only.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';

const sectionsPdf = require('../services/reportSectionsPdf.service');

const FROM = new Date('2026-10-12T18:30:00.000Z'); // 13 Oct 2026 00:00 IST (a Tuesday)
const TO = new Date('2026-10-19T18:29:59.999Z');   // 19 Oct 2026 23:59 IST

/** A week of data shaped like reportSections.service#getSections. Amounts in minor units. */
function sampleData(overrides = {}) {
  return {
    sections: [],
    generatedAt: new Date(),
    filters: { fromDate: FROM, toDate: TO, granularity: 'day' },
    kpi: { total: 200, captured: 120, failed: 60, successRate: 60 },
    previousKpi: { total: 100, captured: 80, failed: 15, successRate: 80, fromDate: new Date('2026-10-05T18:30:00Z'), toDate: new Date('2026-10-12T18:29:59Z'), partial: false },
    byStatus: [
      { status: 'CAPTURED', currency: 'INR', count: 120, amount: 1200000 },
      { status: 'FAIL', currency: 'INR', count: 60, amount: 300000 },
      { status: 'PENDING', currency: 'INR', count: 20, amount: 100000 },
    ],
    byCurrency: [{
      currency: 'INR', count: 200, amount: 1600000, capturedCount: 120, capturedAmount: 1200000, failedCount: 60,
      failedAmount: 300000, successRate: 60, statusCounts: { CAPTURED: 120, FAIL: 60, PENDING: 20 },
    }],
    byAcquirer: [{
      label: 'HDFC', name: 'HDFC Bank', code: 'HDFC', currency: 'INR', count: 200, amount: 1600000,
      capturedCount: 120, capturedAmount: 1200000, failedCount: 60, successRate: 60, statusCounts: { CAPTURED: 120, FAIL: 60, PENDING: 20 },
    }],
    byPaymentType: [{
      type: 'CARD', currency: 'INR', count: 200, amount: 1600000, capturedCount: 120, capturedAmount: 1200000,
      failedCount: 60, successRate: 60, statusCounts: { CAPTURED: 120, FAIL: 60, PENDING: 20 },
    }],
    byFailureReason: [{ message: 'Insufficient funds', code: '51', source: 'bank', step: 'auth', currency: 'INR', count: 50, amount: 250000 }],
    failedWithoutReason: [{ currency: 'INR', count: 10, amount: 50000 }],
    previousFailureReasons: [{ message: 'Insufficient funds', count: 10 }],
    trend: {
      granularity: 'day',
      points: [
        { bucket: '2026-10-13', count: 150, capturedCount: 90, failedCount: 45 },
        { bucket: '2026-10-15', count: 50, capturedCount: 30, failedCount: 15 },
      ],
    },
    heatmap: [
      { dow: 3, hour: 10, count: 150, capturedCount: 90, failedCount: 45 }, // Tuesday 10:00
      { dow: 5, hour: 14, count: 50, capturedCount: 30, failedCount: 15 },  // Thursday 14:00
    ],
    customers: { customers: 80, transactions: 200, repeat: 30, payingCustomers: 60, withFailure: 30, failedThenPaid: 20, onlyFailed: 10, band1: 50, band2to3: 20, band4to9: 8, band10plus: 2 },
    ...overrides,
  };
}

const render = (section, data = sampleData(), name = 'My section') =>
  sectionsPdf.renderSectionsHtml(data, [{ name, section }]);

describe('reportSectionsPdf.renderSectionsHtml', () => {
  it('renders one titled block per section, in the order given', () => {
    const html = sectionsPdf.renderSectionsHtml(sampleData(), [
      { name: 'When payments happen', section: 'heatmap' },
      { name: 'Key insights', section: 'insights' },
    ]);
    expect(html.indexOf('data-section="heatmap"')).toBeGreaterThan(-1);
    expect(html.indexOf('data-section="heatmap"')).toBeLessThan(html.indexOf('data-section="insights"'));
    expect(html).toContain('<h2>When payments happen</h2>');
    expect(html).toContain('<h2>Key insights</h2>');
  });

  it('skips unknown section ids', () => {
    expect(render('not-a-section')).toBe('');
  });

  it('escapes template names and data text', () => {
    const data = sampleData({ byFailureReason: [{ message: '<script>x</script>', currency: 'INR', count: 5, amount: 1 }] });
    const html = render('failure', data, 'A & <B>');
    expect(html).toContain('A &amp; &lt;B&gt;');
    expect(html).not.toContain('<script>');
  });

  it('says so when the data could not be loaded or there are no transactions', () => {
    expect(render('insights', null)).toContain('could not be loaded');
    expect(render('heatmap', sampleData({ kpi: { total: 0, captured: 0, failed: 0, successRate: 0 } })))
      .toContain('No transactions match the selected filters.');
  });

  it('Key insights: the same rules and wording as the report page', () => {
    const html = render('insights');
    expect(html).toContain('Success rate down 20.0 pts');
    expect(html).toContain('60% now vs 80% at the previous period.');
    expect(html).toContain('Volume up 100%');
    expect(html).toContain('Most common failure');
    expect(html).toContain('10 failures have no reason recorded');
    expect(html).toContain('Lowest-performing acquirer');
    expect(html).toContain('Busiest day: 13 Oct');
    expect(html).toContain('A failure reason is growing');
    expect(html).toContain('10 customers only ever had a FAIL');
  });

  it('When payments happen: a weekday x hour grid with counts and callouts', () => {
    const html = render('heatmap');
    // A full week is covered, so all seven days show, Monday first.
    const days = [...html.matchAll(/<th class="rs-heat__day">(\w+)<\/th>/g)].map((m) => m[1]);
    expect(days).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    expect(html).toContain('data-step="5">150</td>'); // busiest cell, darkest
    expect(html).toContain('data-step="2">50</td>');
    expect(html).toContain('Busiest hour');
    expect(html).toContain('Tuesday 10:00–11:00 · 150 transactions');
    expect(html).toContain('Quiet hours');
  });

  it('Transaction trend: every day in the range, gaps filled with zeros', () => {
    const html = render('trend');
    expect(html).toContain('Tue, 13 Oct 2026');
    expect(html).toContain('Wed, 14 Oct 2026'); // no transactions that day, still listed
    expect(html).toContain('Mon, 19 Oct 2026');
    expect(html).toMatch(/<tr class="rs-total"><td>Total<\/td><td class="num">200<\/td>/);
  });

  it('Currency summary: one column per status present, amounts from minor units', () => {
    const html = render('currency');
    expect(html).toContain('<th class="num">CAPTURED</th><th class="num">FAIL</th>');
    expect(html).toContain('₹ 12,000'); // captured amount
    expect(html).toContain('₹ 100'); // avg ticket = 12,000 / 120
  });

  it('prints AED as a code (the new dirham sign has no font glyph on the server)', () => {
    const data = sampleData({ byCurrency: [{ ...sampleData().byCurrency[0], currency: 'AED' }] });
    expect(render('currency', data)).toContain('AED 12,000');
  });

  it('cuts long tables at SECTION_ROW_LIMIT with a note', () => {
    const many = Array.from({ length: sectionsPdf.SECTION_ROW_LIMIT + 5 }, (_, i) => ({
      bin: String(400000 + i), currency: 'INR', count: 1, amount: 100, capturedCount: 1, successRate: 100, statusCounts: { CAPTURED: 1 },
    }));
    const html = render('bin', sampleData({ byCardBin: many }));
    expect(html).toContain(`Showing the first ${sectionsPdf.SECTION_ROW_LIMIT} of ${sectionsPdf.SECTION_ROW_LIMIT + 5} rows.`);
    expect(html).not.toContain(`>${400000 + sectionsPdf.SECTION_ROW_LIMIT}<`);
  });

  it('renders every catalog section without throwing', () => {
    const { SECTIONS } = require('../services/reportSectionCatalog');
    const data = sampleData({
      journey: { total: 200, started: 180, sent: 170, outcomes: [{ status: 'CAPTURED', group: 'captured', count: 120, started: 120, sent: 120 }, { status: 'FAIL', group: 'failed', count: 80, started: 60, sent: 50 }] },
      ticketBands: [{ currency: 'INR', band: 7, count: 200, capturedCount: 120, failedCount: 60, amount: 1600000, capturedAmount: 1200000, maxAmount: 90000 }],
      terminalSettlement: [{ terminal: 'Web', currency: 'INR', method: 'CARD', attempted: 200, captured: 120, capturedAmount: 1200000 }],
      byCardScheme: [{ scheme: 'visa', cardType: 'CREDIT', count: 100, capturedCount: 70, successRate: 70, statusCounts: { CAPTURED: 70 } }],
      byCardBin: [{ bin: '411111', scheme: 'VISA', cardType: 'CREDIT', currency: 'INR', count: 10, amount: 100, capturedCount: 8, successRate: 80, statusCounts: { CAPTURED: 8 } }],
    });
    for (const s of SECTIONS) {
      const html = render(s.id, data, s.label);
      expect(html, s.id).toContain(`data-section="${s.id}"`);
      expect(html, s.id).not.toContain('undefined');
      expect(html, s.id).not.toContain('NaN');
    }
  });
});

describe('transactionsReportExport.resolvePdfTemplates', () => {
  const reportTemplateService = require('../services/reportTemplate.service');
  const exportService = require('../services/transactionsReportExport.service');

  const insights = { code: 'ins', name: 'Key insights', kind: 'section', section: 'insights', columns: [] };
  const heat = { code: 'heat', name: 'When payments happen', kind: 'section', section: 'heatmap', columns: [] };
  const columns = { code: 'cols', name: 'Ops view', kind: 'columns', columns: [{ key: 'trans_id' }] };
  const fallback = { code: 'default', name: 'Default', kind: 'columns', columns: [{ key: 'trans_id' }] };

  afterEach(() => vi.restoreAllMocks());

  it('keeps section templates for the PDF, alongside the column sets', async () => {
    vi.spyOn(reportTemplateService, 'findActiveByCodes').mockResolvedValue([insights, columns, heat]);
    const out = await exportService.resolvePdfTemplates({ templateCodes: ['ins', 'cols', 'heat'] });
    expect(out.templates).toEqual([columns]);
    expect(out.sections).toEqual([
      { code: 'ins', name: 'Key insights', section: 'insights' },
      { code: 'heat', name: 'When payments happen', section: 'heatmap' },
    ]);
  });

  it('only sections picked: no transaction table, no Default template', async () => {
    vi.spyOn(reportTemplateService, 'findActiveByCodes').mockResolvedValue([insights]);
    const findDefault = vi.spyOn(reportTemplateService, 'findDefault').mockResolvedValue(fallback);
    const out = await exportService.resolvePdfTemplates({ templateCodes: ['ins'] });
    expect(out.templates).toEqual([]);
    expect(out.sections).toHaveLength(1);
    expect(findDefault).not.toHaveBeenCalled();
  });

  it('nothing picked: the Default template, as before', async () => {
    vi.spyOn(reportTemplateService, 'findDefault').mockResolvedValue(fallback);
    const out = await exportService.resolvePdfTemplates({ templateCodes: [] });
    expect(out.sections).toEqual([]);
    expect(out.templates).toEqual([{ ...fallback, name: 'Payment Transaction Report' }]);
  });

  it('CSV / Excel resolution still drops section templates', async () => {
    vi.spyOn(reportTemplateService, 'findActiveByCodes').mockResolvedValue([insights, columns]);
    expect(await exportService.resolveTemplates({ templateCodes: ['ins', 'cols'] })).toEqual([columns]);
  });
});
