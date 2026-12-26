import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ReportSectionsComponent, SectionItem } from './report-sections.component';
import { ReportSectionsData, bandLabel, buildInsights, fillTrendGaps, formatMoney, rateTone } from './report-sections.util';

const row = (over: Record<string, unknown> = {}) => ({
  count: 30, amount: 300000, capturedCount: 12, capturedAmount: 120000, failedCount: 8, failedAmount: 80000,
  pendingCount: 4, inProgressCount: 3, refundedCount: 3, refundedValue: 5000, refundedAmount: 30000,
  statusCounts: { CAPTURED: 12, FAIL: 8, INPROGRESS: 3, PENDING: 4, REFUNDED: 3 }, successRate: 40, ...over,
});

const DATA: ReportSectionsData = {
  sections: [],
  generatedAt: '2026-10-15T10:00:00Z',
  filters: { fromDate: '2026-10-14T18:30:00.000Z', toDate: '2026-10-15T18:29:59.999Z', granularity: 'hour' },
  kpi: { total: 60, captured: 24, failed: 16, successRate: 40 },
  previousKpi: { total: 40, captured: 10, failed: 12, successRate: 25, fromDate: '2026-10-13T18:30:00.000Z', toDate: '2026-10-14T10:00:00.000Z', partial: true },
  counts: { noBinData: 7, cardBins: 2 },
  byStatus: [
    { status: 'CAPTURED', currency: 'AED', count: 24, amount: 1 }, { status: 'FAIL', currency: 'AED', count: 16, amount: 1 },
    { status: 'INPROGRESS', currency: 'AED', count: 6, amount: 1 }, { status: 'PENDING', currency: 'AED', count: 8, amount: 1 },
    { status: 'REFUNDED', currency: 'AED', count: 6, amount: 1 },
  ],
  byCurrency: [row({ currency: 'AED' }), row({ currency: 'SAR', count: 10, capturedCount: 0, successRate: 0 })] as never,
  byAcquirer: [row({ label: 'NGENIUS', name: 'NGENIUS SL', code: 'NGENIUS', currency: 'AED', count: 40, successRate: 55 }), row({ label: 'N/A', name: 'N/A', code: 'N/A', currency: 'AED', count: 25, successRate: 10 })] as never,
  byPaymentType: [row({ type: 'CARD', currency: 'AED' }), row({ type: 'EMI', currency: 'AED', count: 6, capturedCount: 0 }), row({ type: 'Points', currency: 'AED' })] as never,
  byFailureReason: [
    { message: 'Declined by issuer', code: '51', source: 'ACQUIRER', step: 'PAYMENT', currency: 'AED', count: 9, amount: 90000 },
    { message: 'Timed out', code: null, source: null, step: null, currency: 'AED', count: 2, amount: 2000 },
  ],
  failedWithoutReason: [{ currency: 'AED', count: 5, amount: 5000 }],
  previousFailureReasons: [{ message: 'Declined by issuer', count: 3 }],
  previousByCurrency: [{ currency: 'AED', count: 30, capturedCount: 25, capturedAmount: 60000 }],
  byCardScheme: [row({ scheme: 'Visa', cardType: 'Credit' }), row({ scheme: 'Visa', cardType: 'Debit' })] as never,
  byCardBin: [row({ bin: '457269', scheme: 'Visa', cardType: 'Credit', type: 'POINT', description: 'Go4it Gold', currency: 'AED' })] as never,
  customers: { customers: 18, transactions: 60, repeat: 10, payingCustomers: 11, withFailure: 4, failedThenPaid: 2, onlyFailed: 2, maxPerCustomer: 12, band1: 8, band2to3: 5, band4to9: 4, band10plus: 1, withoutEmail: 3 },
  trend: {
    granularity: 'hour',
    points: [
      { bucket: '2026-10-15 09:00', count: 20, capturedCount: 7, failedCount: 5, statusCounts: { CAPTURED: 7, FAIL: 5, CREATED: 8 } },
      { bucket: '2026-10-15 10:00', count: 13, capturedCount: 6, failedCount: 2, statusCounts: { CAPTURED: 6, FAIL: 2, PENDING: 5 } },
    ],
  },
  heatmap: [
    { dow: 5, hour: 9, count: 20, capturedCount: 7, failedCount: 5 },
    { dow: 5, hour: 10, count: 13, capturedCount: 6, failedCount: 2 },
    { dow: 5, hour: 14, count: 12, capturedCount: 12, failedCount: 0 },
  ],
  journey: {
    total: 60, started: 40, sent: 30,
    outcomes: [
      { status: 'CAPTURED', group: 'captured', count: 24, started: 24, sent: 24 },
      { status: 'FAIL', group: 'failed', count: 16, started: 10, sent: 3 },
      { status: 'INPROGRESS', group: 'inProgress', count: 6, started: 0, sent: 0 },
    ],
  },
  ticketBands: [
    { currency: 'AED', band: 3, count: 9, capturedCount: 5, failedCount: 2, amount: 9000, capturedAmount: 5000, maxAmount: 1500 },
    { currency: 'AED', band: 6, count: 20, capturedCount: 4, failedCount: 12, amount: 90000, capturedAmount: 40000, maxAmount: 19000 },
    { currency: 'SAR', band: 1, count: 3, capturedCount: 0, failedCount: 3, amount: 900, capturedAmount: 0, maxAmount: 400 },
  ],
  terminalSettlement: [
    { terminal: 'Car Rental', currency: 'AED', method: 'CARD', attempted: 13, captured: 6, capturedAmount: 1530800 },
    { terminal: 'Unassigned', currency: 'AED', method: 'CARD', attempted: 12, captured: 5, capturedAmount: 136500 },
    { terminal: 'Unassigned', currency: 'AED', method: 'Points', attempted: 8, captured: 5, capturedAmount: 143000 },
    { terminal: 'Hotels', currency: 'SAR', method: 'Points + CARD', attempted: 2, captured: 1, capturedAmount: 7000 },
  ],
};

const ALL: SectionItem[] = [
  ['insights', 'Key insights'], ['trend', 'Transaction trend'], ['heatmap', 'When payments happen'], ['currency', 'Currency summary'],
  ['terminal', 'Terminal settlement'], ['acquirer', 'Acquirer summary'], ['payment', 'Payment type'], ['failure', 'Failure Funnel'],
  ['journey', 'From order to payment'], ['ticket', 'Ticket sizes'], ['scheme', 'Card networks & types'], ['bin', 'Card BINs'],
  ['customers', 'Customer behaviour'],
].map(([section, name]) => ({ code: section, name, section }) as SectionItem);

describe('ReportSectionsComponent', () => {
  let fixture: ComponentFixture<ReportSectionsComponent>;

  beforeAll(() => {
    // The trend chart observes its width; jsdom has no ResizeObserver.
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
  });

  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [ReportSectionsComponent] }).compileComponents();
    fixture = TestBed.createComponent(ReportSectionsComponent);
  });

  const render = async (items: SectionItem[], data: ReportSectionsData | null = DATA, extra: Record<string, unknown> = {}) => {
    fixture.componentRef.setInput('items', items);
    fixture.componentRef.setInput('data', data);
    for (const [k, v] of Object.entries(extra)) fixture.componentRef.setInput(k, v);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  };

  it('renders all thirteen sections without errors', async () => {
    const el = await render(ALL);
    const titles = [...el.querySelectorAll('.rs-title')].map(t => t.textContent?.trim());
    expect(titles).toEqual(ALL.map(i => i.name));
  });

  it('renders only the sections that were selected', async () => {
    const el = await render(ALL.filter(i => i.section === 'currency' || i.section === 'failure'));
    expect([...el.querySelectorAll('.rs-title')].map(t => t.textContent?.trim())).toEqual(['Currency summary', 'Failure Funnel']);
  });

  it('shows key insights built from the numbers', async () => {
    const el = await render(ALL.filter(i => i.section === 'insights'));
    const text = el.textContent ?? '';
    expect(text).toContain('Success rate up 15.0 pts');
    expect(text).toContain('Most common failure');
    expect(text).toContain('No EMI payment was captured');
    expect(text).toContain('2 customers only ever had a FAIL');
  });

  it('shows a loading skeleton, then an error banner, then the empty state', async () => {
    let el = await render(ALL, null, { loading: true });
    expect(el.querySelector('.rs-skeleton')).not.toBeNull();
    el = await render(ALL, null, { loading: false, failed: true });
    expect(el.querySelector('.rs-banner--error')).not.toBeNull();
    el = await render(ALL, { ...DATA, kpi: { total: 0, captured: 0, failed: 0, successRate: 0 } }, { failed: false });
    expect(el.textContent).toContain('No transactions match the selected filters.');
  });

  it('lists the failure with no recorded reason and its delta against the previous period', async () => {
    const el = await render(ALL.filter(i => i.section === 'failure'));
    const text = el.textContent ?? '';
    expect(text).toContain('No reason recorded');
    expect(text).toContain('Declined by issuer');
    expect(text).toContain('+200%');
  });

  it('switches the terminal settlement currency', async () => {
    const component = fixture.componentInstance;
    const el = await render(ALL.filter(i => i.section === 'terminal'));
    expect(el.textContent).toContain('Car Rental');
    component.pickTerminalCurrency('SAR');
    fixture.detectChanges();
    expect(el.textContent).toContain('Hotels');
    expect(el.textContent).not.toContain('Car Rental');
  });

  it('keeps every table to ten rows until Show all is pressed', async () => {
    const bins = Array.from({ length: 14 }, (_, i) => row({ bin: String(400000 + i), scheme: 'Visa', cardType: 'Credit', type: 'X', description: 'D', currency: 'AED' }));
    await render(ALL.filter(i => i.section === 'bin'), { ...DATA, byCardBin: bins as never });
    expect(fixture.componentInstance.binTable().rows.length).toBe(10);
    fixture.componentInstance.toggleExpanded('bin');
    expect(fixture.componentInstance.binTable().rows.length).toBe(14);
  });

  it('never adds amounts across currencies', async () => {
    await render(ALL.filter(i => i.section === 'payment'));
    const rows = fixture.componentInstance.paymentTable().rows;
    const total = rows[rows.length - 1];
    expect(total['type']).toBe('All payment types');
    expect(total['capturedAmount']).toBe('-');
  });
});

describe('report-sections util', () => {
  it('uses the dashboard success-rate tones', () => {
    expect([rateTone(70), rateTone(69.9), rateTone(40), rateTone(39.9)]).toEqual(['good', 'mid', 'mid', 'bad']);
  });

  it('labels ticket-size bands from the 1-2-5 edges', () => {
    expect(bandLabel(0, 'AED')).toBe('under AED 2');
    expect(bandLabel(6, 'AED')).toBe('AED 100 – 200');
    expect(bandLabel(8, 'AED')).toBe('AED 500 – 1K');
    expect(bandLabel(24, 'AED')).toBe('AED 100M+');
  });

  it('formats minor units per currency', () => {
    expect(formatMoney(12345, 'USD')).toContain('123.45');
    expect(formatMoney(10000000, 'INR')).toContain('1,00,000');
    expect(formatMoney(100, 'CHF')).toContain('CHF');
  });

  it('fills quiet hours with zero buckets and stops at the range end', () => {
    const filled = fillTrendGaps(
      [{ bucket: '2026-09-01 02:00', count: 3, capturedCount: 1, failedCount: 1 }],
      'hour', '2026-08-31T18:30:00.000Z', '2026-09-01T04:29:59.999Z',
    );
    expect(filled.length).toBe(10);
    expect(filled.find(p => p.bucket === '2026-09-01 02:00')?.count).toBe(3);
    expect(filled.filter(p => p.count === 0).length).toBe(9);
  });

  it('says nothing when there are no transactions', () => {
    expect(buildInsights({ ...DATA, kpi: { total: 0, captured: 0, failed: 0, successRate: 0 } })).toEqual([]);
  });
});
