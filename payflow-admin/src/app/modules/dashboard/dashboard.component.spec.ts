import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NEVER, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiService } from '../../shared/services/api.service';
import { DashboardComponent } from './dashboard.component';

const SUMMARY = {
  kpi: { total: 10, captured: 7, failed: 2, successRate: 70 },
  previousKpi: { total: 5, captured: 3, successRate: 60, fromDate: '2026-12-25T00:00:00+05:30', toDate: '2026-12-25T23:59:59+05:30' },
  byStatus: [
    { status: 'CAPTURED', currency: 'INR', count: 7 },
    { status: 'FAIL', currency: 'INR', count: 2 },
    { status: 'PENDING', currency: 'INR', count: 1 },
  ],
  byCurrency: [{ currency: 'INR', count: 10, amount: 100000, capturedCount: 7, capturedAmount: 70000, statusCounts: { CAPTURED: 7, FAIL: 2, PENDING: 1 } }],
  byMerchant: [{ merchantId: 'm1', name: 'Sample Shop', currency: 'INR', count: 10, capturedCount: 7, capturedAmount: 70000 }],
  byFailureReason: [{ message: 'Declined', currency: 'INR', count: 2, amount: 2000 }],
  trend: { granularity: 'day', points: [{ bucket: '2026-12-26', count: 10, capturedCount: 7, failedCount: 2 }] },
};

describe('DashboardComponent', () => {
  let fixture: ComponentFixture<DashboardComponent>;
  let component: DashboardComponent;
  let summaryBodies: any[];
  let summary: any;

  const create = () => {
    fixture = TestBed.createComponent(DashboardComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  };
  const text = () => (fixture.nativeElement as HTMLElement).textContent ?? '';

  beforeEach(() => {
    summaryBodies = [];
    summary = SUMMARY;
    vi.stubGlobal('ResizeObserver', class { observe = vi.fn(); disconnect = vi.fn(); });
    vi.stubGlobal('IntersectionObserver', class { observe = vi.fn(); disconnect = vi.fn(); });
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined }));
    const post = (url: string, body: any) => {
      if (!url.endsWith('/dashboard/summary')) return NEVER;
      summaryBodies.push(body);
      return summary ? of({ data: summary }) : throwError(() => new Error('down'));
    };
    TestBed.configureTestingModule({ imports: [DashboardComponent], providers: [{ provide: ApiService, useValue: { post } }] });
  });

  afterEach(() => vi.unstubAllGlobals());

  const cells = () => [...fixture.nativeElement.querySelectorAll('pf-figure-cell')].map((c: any) => [...c.querySelectorAll('.value, .label, .change')].map((e: any) => e.textContent.trim()).join(' | '));

  it('leads with six figures and names the period in the title', () => {
    create();
    expect(fixture.nativeElement.querySelector('h1').textContent).toBe('Payments today');
    expect(cells().length).toBe(6);
    expect(cells()[0]).toBe('10 | Payments started | 5 more than the day before');
    expect(cells()[1]).toBe('70.0% | Captured | 10.0 points up');
    expect(cells()[3]).toContain('2 | Failed payments, by reason | 2 more than');
    expect(cells()[5]).toContain('700.00 | Captured in rupees, 70%');
  });

  it('claims no change when there is no previous period', () => {
    summary = { ...SUMMARY, previousKpi: undefined };
    create();
    expect(fixture.nativeElement.querySelector('.change')).toBeNull();
    expect(component.comparisonLabel).toBe('');
  });

  it('shows at most four attention cards and lists the rest, without what the figures already say', () => {
    summary = {
      ...SUMMARY, kpi: { total: 100, captured: 50, failed: 40, successRate: 50 },
      byMerchant: [{ merchantId: 'm1', name: 'Sample Shop', currency: 'INR', count: 100, capturedCount: 50, failedCount: 40, successRate: 50 }],
      byAcquirer: [{ label: 'ACQ', name: 'Sample Bank', currency: 'INR', count: 100, capturedCount: 50, failedCount: 40, successRate: 50 }],
      failedWithoutReason: [{ currency: 'INR', count: 1, amount: 1 }], customers: { customers: 60, onlyFailed: 20, withFailure: 30, transactions: 100 },
    };
    create();
    expect([...fixture.nativeElement.querySelectorAll('pf-attention-card .value')].map((v: any) => v.textContent)).toEqual(['2 payments', '50% captured', '20 customers', '1 failure']);
    expect(component.notable.map(i => i.title)).toEqual(['Lowest-performing merchant']);
    expect(component.insights.some(i => i.title.startsWith('Success rate down'))).toBe(true);
  });

  it('loads a period from the list at once and keeps it when the popover closes', () => {
    create();
    fixture.nativeElement.querySelector('.period button').click();
    fixture.detectChanges();
    const yesterday = [...document.querySelectorAll<HTMLButtonElement>('.preset')].find(b => b.textContent!.includes('Yesterday'))!;
    yesterday.click();
    fixture.detectChanges();
    expect(summaryBodies.length).toBe(2);
    expect(component.selectedPreset).toBe('yesterday');
    expect(fixture.nativeElement.querySelector('h1').textContent).toBe('Payments yesterday');
    expect(document.querySelector('.preset')).toBeNull();
  });

  it('puts a pick back when a filter pill closes without Apply, and loads once when applied', () => {
    create();
    component.pillOpened();
    component.onPillPick('merchant', [{ id: 'm1', itemName: 'Sample Shop' }]);
    component.pillClosed();
    expect(component.selectedMerchants).toEqual([]);
    expect(summaryBodies.length).toBe(1);

    component.pillOpened('statuses');
    component.onPillPick('statuses', [{ id: 'FAIL', itemName: 'FAIL' }]);
    component.pillApplied();
    component.pillClosed();
    expect(summaryBodies.length).toBe(2);
    expect(summaryBodies[1].statuses).toEqual(['FAIL']);
    expect(component.filterPills.find(f => f.key === 'statuses')?.value).toBe('FAIL');
  });

  it('shows column totals counted from every row', () => {
    create();
    const heads = [...fixture.nativeElement.querySelectorAll('#sec-currency thead th')].map((th: any) => th.textContent.trim());
    expect(heads).toContain('Payments (10)');
    expect(heads).toContain('Success (70%)');
    expect(heads).toContain('Captured (7)');
  });

  it('compares only captured with the previous period in the status list', () => {
    create();
    expect(component.statusRows.map(s => [s.label, s.count, !!s.delta])).toEqual([['Captured', 7, true], ['Failed', 2, false], ['Pending', 1, false]]);
  });

  it('sends a blank value as it is stored, though the checklist needs a filled id', () => {
    create();
    component.acquirerOptions = [{ id: '', itemName: '(blank)' }, { id: 'NI', itemName: 'N-Genius (NI)' }];
    component.pillOpened('acquirer');
    component.onPillPick('acquirer', [component.pillField!.data[0]]);
    expect(component.selectedAcquirers).toEqual([{ id: '', itemName: '(blank)' }]);
  });

  it('puts staged filters back when the panel is cancelled', () => {
    create();
    const from = component.fromDate;
    component.openFilters();
    component.setPreset('custom');
    component.onFromDateChange(new Date(2020, 0, 1));
    component.onMerchantChange([{ id: 'm1', itemName: 'Sample Shop' }]);
    component.closeFilters();
    expect(component.selectedPreset).toBe('today');
    expect(component.fromDate).toBe(from);
    expect(component.selectedMerchants).toEqual([]);
    expect(summaryBodies.length).toBe(1);
  });

  it('applies filters, shows a chip, and loads without the filter once it is removed', () => {
    create();
    component.openFilters();
    component.onMerchantChange([{ id: 'm1', itemName: 'Sample Shop' }]);
    component.applyFilters();
    expect(summaryBodies[1].merchantIds).toEqual(['m1']);
    expect(component.filterChips.map(c => c.text)).toEqual(['Sample Shop']);
    component.removeFilter('merchant');
    expect(summaryBodies[2].merchantIds).toEqual([]);
    expect(component.filterChips).toEqual([]);
  });

  it('goes from the busiest day to that day in the full chart', () => {
    summary = { ...SUMMARY, trend: { granularity: 'day', points: [{ bucket: '2026-12-25', count: 3, capturedCount: 2, failedCount: 0 }, { bucket: '2026-12-26', count: 7, capturedCount: 5, failedCount: 2 }] } };
    create();
    fixture.nativeElement.querySelector('.all-buckets button').click();
    expect(component.trendFocus).toEqual({ bucket: '2026-12-26' });
  });

  it('offers to try again when loading fails, and shows no figures', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    summary = null;
    create();
    expect(text()).toContain('Unable to load dashboard data');
    expect(cells()).toEqual([]);
    summary = SUMMARY;
    component.retry();
    expect(cells().length).toBe(6);
  });

  it('offers a way out when nothing matches', () => {
    summary = { kpi: { total: 0 } };
    create();
    expect(text()).toContain('No payments in this period');
    expect(fixture.nativeElement.querySelector('table.table')).toBeNull();
  });
});
