import { vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { Subject, of } from 'rxjs';

import { TransactionsComponent } from './transactions.component';
import { ApiService } from '../shared/services/api.service';
import { PfFilterPillComponent } from '../ui/data';

type Call = { url: string; body: any };

/** Fake ApiService: records every request; `holdMerchants` makes the merchant dropdown never answer. */
function makeApi(opts: { holdMerchants?: boolean; terminals?: any[] } = {}) {
  const calls: Call[] = [];
  const held = new Subject<any>();
  return {
    calls,
    post: (url: string, body: any) => {
      calls.push({ url, body: JSON.parse(JSON.stringify(body ?? {})) });
      if (opts.holdMerchants && url.endsWith('/base/list') && body?.model === 'merchant') return held;
      if (url.endsWith('/base/list')) return of({ data: { items: [] } });
      if (url.endsWith('/base/filter')) return of({ data: { items: [], totalCount: 0 } });
      if (url.endsWith('/filter/terminal/options')) return of(opts.terminals ?? []);
      return of({ data: [] });
    },
    get: () => of({ data: {} }),
    http: {
      post: (url: string, body: any) => {
        calls.push({ url, body: JSON.parse(JSON.stringify(body ?? {})) });
        return of(new Blob(['x']));
      },
    },
  };
}

const searches = (api: any): Call[] =>
  api.calls.filter((c: Call) => c.url.endsWith('/base/filter') && c.body.model === 'order_model');
const lastSearch = (api: any): Call => searches(api).at(-1)!;

async function setup(api: any = makeApi()) {
  await TestBed.configureTestingModule({
    imports: [TransactionsComponent],
    providers: [{ provide: ApiService, useValue: api }],
  }).compileComponents();
  const fixture = TestBed.createComponent(TransactionsComponent);
  fixture.detectChanges();
  const comp: any = fixture.componentInstance;
  return { api, fixture, comp };
}

describe('TransactionsComponent', () => {
  it('should create', async () => {
    const { fixture, comp } = await setup();
    expect(comp).toBeTruthy();
    fixture.destroy();
  });

  describe('initial load', () => {
    it('searches immediately, without waiting for the dropdown calls', async () => {
      const { api, fixture } = await setup(makeApi({ holdMerchants: true }));
      expect(searches(api).length).toBe(1);
      fixture.destroy();
    });
  });

  describe('amount filter', () => {
    it('sends an exact integer in minor units (19.99 -> 1999, not 1998.9999999999998)', async () => {
      const { api, fixture, comp } = await setup();
      comp.filters.amount = '19.99';
      comp.onSearchFilters();
      expect(lastSearch(api).body.filters.amount).toBe(1999);
      fixture.destroy();
    });

    const accepted: [string, number][] = [['1,000', 100000], ['₹50', 5000], ['.5', 50], ['5.', 500], ['  50.00 ', 5000]];
    for (const [typed, minor] of accepted) {
      it(`accepts ${JSON.stringify(typed)}`, async () => {
        const { api, fixture, comp } = await setup();
        comp.filters.amount = typed;
        comp.onSearchFilters();
        expect(lastSearch(api).body.filters.amount).toBe(minor);
        fixture.destroy();
      });
    }

    for (const typed of ['abc', '10.999', '1e5', '12-3']) {
      it(`rejects ${JSON.stringify(typed)} instead of silently searching everything`, async () => {
        const { api, fixture, comp } = await setup();
        const before = searches(api).length;
        comp.filters.amount = typed;
        comp.onSearchFilters();
        expect(searches(api).length).toBe(before);
        fixture.destroy();
      });
    }
  });

  describe('dates', () => {
    it('refuses to search when a date picker was cleared', async () => {
      const { api, fixture, comp } = await setup();
      const before = searches(api).length;
      comp.onFromDateChange('');
      expect(() => comp.onSearchFilters()).not.toThrow();
      comp.onToDateChange(null);
      comp.onSearchFilters();
      expect(searches(api).length).toBe(before);
      fixture.destroy();
    });

    it('refuses an inverted range (From after To)', async () => {
      const { api, fixture, comp } = await setup();
      const before = searches(api).length;
      comp.onFromDateChange(new Date(2026, 9, 20));
      comp.onToDateChange(new Date(2026, 9, 10));
      comp.onSearchFilters();
      expect(searches(api).length).toBe(before);
      fixture.destroy();
    });

    it('sends whole IST days whatever the browser timezone is', async () => {
      const { api, fixture, comp } = await setup();
      comp.onFromDateChange(new Date(2026, 9, 15));
      comp.onToDateChange(new Date(2026, 9, 15));
      comp.onSearchFilters();
      const range = lastSearch(api).body.filters.createdAt;
      expect(range.$gte).toBe('2026-10-14T18:30:00.000Z'); // 15 Oct 00:00 IST
      expect(range.$lte).toBe('2026-10-15T18:29:59.999Z'); // 15 Oct 23:59:59.999 IST
      fixture.destroy();
    });
  });

  describe('text filters', () => {
    it('trims pasted whitespace', async () => {
      const { api, fixture, comp } = await setup();
      comp.filters.trans_id = '  TXN123  ';
      comp.onSearchFilters();
      expect(lastSearch(api).body.filters.trans_id).toBe('TXN123');
      fixture.destroy();
    });

    it('sends input starting with "/" as a literal pattern, not a user-supplied regex', async () => {
      const { api, fixture, comp } = await setup();
      comp.filters.order_id = '/(a+)+$/';
      comp.onSearchFilters();
      expect(lastSearch(api).body.filters.merchant_order_token).toBe('/^\\/\\(a\\+\\)\\+\\$\\/$/');
      fixture.destroy();
    });
  });

  describe('Advanced Search popup', () => {
    it('discards values typed into the popup when it is closed without Search', async () => {
      const { api, fixture, comp } = await setup();
      comp.openSearchPopup();
      comp.filters.trans_id = 'ABANDONED-123';
      comp.closeSearchPopup();
      comp.onSearchFilters();
      expect(lastSearch(api).body.filters.trans_id).toBeUndefined();
      fixture.destroy();
    });

    it('keeps the popup open and does not search when its amount is invalid', async () => {
      const { api, fixture, comp } = await setup();
      const before = searches(api).length;
      comp.openSearchPopup();
      comp.filters.amount = 'abc';
      comp.onSearchFromPopup(comp.filters);
      expect(searches(api).length).toBe(before);
      expect(comp.isSearchPopupOpen).toBe(true);
      fixture.destroy();
    });

    it('lists applied text filters and removes one without touching unapplied edits', async () => {
      const { api, fixture, comp } = await setup();
      comp.openSearchPopup();
      comp.filters.trans_id = 'T1';
      comp.filters.phone = '999';
      comp.onSearchFromPopup(comp.filters);
      expect(comp.advancedFilterChips.map((c: any) => c.key)).toEqual(['trans_id', 'phone']);

      comp.onMerchantChange([{ id: 'x', itemName: 'Pending merchant' }]); // not searched yet
      comp.removeAdvancedFilter('trans_id');
      const sent = lastSearch(api).body.filters;
      expect(sent.trans_id).toBeUndefined();
      expect(sent.customer_mobile).toBe('999');
      expect(sent['merchant.name']).toBeUndefined();
      fixture.destroy();
    });
  });

  describe('Filter panel and pills', () => {
    const fail = { id: 'FAIL|Fail', itemName: 'Fail' };

    it('drops period and dropdown edits when the panel closes without searching', async () => {
      const { api, fixture, comp } = await setup();
      const before = searches(api).length;
      comp.openSearchPopup();
      comp.onStatusChange([fail]);
      comp.onFromDateChange(new Date(2020, 0, 1));
      comp.closeSearchPopup();
      expect(searches(api).length).toBe(before);
      expect(comp.selectedStatuses).toEqual([]);
      expect(comp.from_date).toEqual(comp.to_date);
      expect(comp.appliedPreset).toBe('today');

      comp.exportToExcel(); // nothing is left unapplied, so the export is allowed
      expect(api.calls.at(-1).url.endsWith('/export-excel')).toBe(true);
      fixture.destroy();
    });

    it('searches at once when a period is clicked, keeping the applied filters', async () => {
      const { api, fixture, comp } = await setup();
      comp.onStatusChange([fail]);
      comp.onSearchFilters();
      comp.applyPreset('yesterday');
      const sent = lastSearch(api).body.filters;
      expect(sent.status).toEqual({ $in: ['FAIL', 'Fail'] });
      expect(new Date(sent.createdAt.$lte).getTime()).toBeLessThan(Date.now());
      expect(comp.appliedPreset).toBe('yesterday');
      fixture.destroy();
    });

    it('drops one of several choices through its pill and leaves the others', async () => {
      const { api, fixture, comp } = await setup();
      comp.onMerchantChange([{ id: 'A', itemName: 'A' }, { id: 'B', itemName: 'B' }]);
      comp.onSearchFilters();
      comp.onPillOpened('merchants', 'merchants');
      comp.onPillPicked('merchants', [{ id: 'B', itemName: 'B' }]);
      comp.onSearchFilters();
      comp.onPillClosed();
      expect(lastSearch(api).body.filters['merchant.name']).toEqual({ $in: ['B'] });
      expect(comp.selectedMerchants).toEqual([{ id: 'B', itemName: 'B' }]);
      fixture.destroy();
    });

    it('sums up a long selection in its pill, and clears it as a whole', async () => {
      const { api, fixture, comp } = await setup();
      const pill = () => comp.filterPills.find((p: any) => p.key === 'merchants');
      comp.onMerchantChange(['A', 'B', 'C', 'D'].map(n => ({ id: n, itemName: n })));
      comp.onSearchFilters();
      expect(pill().value).toBe('A, B +2');
      comp.clearFilter(pill());
      expect(lastSearch(api).body.filters['merchant.name']).toBeUndefined();
      expect(pill().value).toBe('');
      fixture.destroy();
    });

    it('drops what was picked in a pill that is closed without applying', async () => {
      const { api, fixture, comp } = await setup();
      const before = searches(api).length;
      comp.onPillOpened('statuses', 'statuses');
      comp.onPillPicked('statuses', [fail]);
      comp.onPillClosed();
      expect(searches(api).length).toBe(before);
      expect(comp.selectedStatuses).toEqual([]);
      fixture.destroy();
    });

    it('keeps a pill open, unsearched, while its amount is not a number, and searches once it is', async () => {
      const { api, fixture, comp } = await setup();
      const before = searches(api).length;
      fixture.detectChanges();
      const pill: PfFilterPillComponent = fixture.debugElement.queryAll(By.directive(PfFilterPillComponent))
        .map((d: any) => d.componentInstance).find((p: PfFilterPillComponent) => p.label() === 'Amount');
      pill.open();
      comp.filters.amount = 'abc';
      pill.apply();
      expect(comp.openPill).toBe('amount');
      expect(searches(api).length).toBe(before);
      comp.filters.amount = '15';
      pill.apply();
      expect(comp.openPill).toBeNull();
      expect(searches(api).length).toBe(before + 1);
      expect(comp.applied.filters.amount).toBe('15');
      fixture.destroy();
    });

    it('searches the custom dates of the date pill', async () => {
      const { api, fixture, comp } = await setup();
      const before = searches(api).length;
      fixture.detectChanges();
      const pill: PfFilterPillComponent = fixture.debugElement.queryAll(By.directive(PfFilterPillComponent))
        .map((d: any) => d.componentInstance).find((p: PfFilterPillComponent) => p.label() === 'Date');
      pill.open();
      comp.onFromDateChange(new Date(2026, 0, 1));
      pill.apply();
      expect(searches(api).length).toBe(before + 1);
      expect(comp.applied.fromDate).not.toBeNull();
      expect(comp.from_date).toEqual(comp.applied.fromDate);
      fixture.destroy();
    });

    it('offers a filter from the panel as a pill once it is set', async () => {
      const { fixture, comp } = await setup();
      const keys = () => comp.filterPills.map((p: any) => p.key);
      expect(keys()).not.toContain('email');
      comp.filters.email = 'a@example.com';
      comp.onSearchFilters();
      expect(keys()).toContain('email');
      fixture.destroy();
    });
  });

  describe('Status tabs', () => {
    const options = [{ id: 'FAIL|Fail', itemName: 'Failed' }, { id: 'CAPTURED', itemName: 'Captured' }, { id: 'REFUNDED', itemName: 'Refunded' }, { id: 'PARTIAL_REFUNDED', itemName: 'Partial refunded' }];
    const tab = (comp: any, label: string) => comp.statusTabs.findIndex((t: any) => t.label === label);

    it('set the status filter, with every stored spelling, and search at once', async () => {
      const { api, fixture, comp } = await setup();
      comp.statusOptions = options;
      comp.onStatusTab(tab(comp, 'Failed'));
      expect(lastSearch(api).body.filters.status).toEqual({ $in: ['FAIL', 'Fail'] });
      expect(comp.statusTab).toBe(tab(comp, 'Failed'));
      comp.onStatusTab(tab(comp, 'All'));
      expect(lastSearch(api).body.filters.status).toBeUndefined();
      fixture.destroy();
    });

    it('work before the status list has loaded', async () => {
      const { api, fixture, comp } = await setup();
      comp.onStatusTab(tab(comp, 'Captured'));
      expect(lastSearch(api).body.filters.status.$in).toContain('CAPTURED');
      comp.statusOptions = options;
      expect(comp.statusTab).toBe(tab(comp, 'Captured'));
      fixture.destroy();
    });

    it('claim nothing when the status filter is some other choice', async () => {
      const { fixture, comp } = await setup();
      comp.statusOptions = options;
      comp.onStatusChange([options[2]]); // refunded in full only
      comp.onSearchFilters();
      expect(comp.statusTab).toBe(-1);
      comp.onStatusChange([options[2], options[3]]);
      comp.onSearchFilters();
      expect(comp.statusTab).toBe(tab(comp, 'Refunded'));
      fixture.destroy();
    });
  });

  describe('Main columns', () => {
    afterEach(() => localStorage.clear());
    const row = (createdAt: string, more = {}) => ({ trans_id: 'T1', amount: 92313, curr_code: 'INR', status: 'CAPTURED', createdAt, ...more });
    const show = (comp: { handleFilterResponse(res: unknown, reset: boolean): void }, items: unknown[]) => comp.handleFilterResponse({ data: { items, totalCount: 1182 } }, true);

    it('show the time alone while every row is from the chosen day, and the date with it otherwise', async () => {
      const { fixture, comp } = await setup();
      comp.applied = { ...comp.applied, fromDate: new Date(2025, 11, 26), toDate: new Date(2025, 11, 26), preset: 'custom' };
      show(comp, [row('2025-12-26T18:41:53.000Z')]);
      expect(comp.items[0].time).toBe('18:41:53');
      show(comp, [row('2025-12-26T18:41:53.000Z'), row('2025-12-27T00:10:00.000Z')]);
      expect(comp.items[0].time).toContain('26 Dec');
      fixture.destroy();
    });

    it('write rupees with their sign and other currencies with their code', async () => {
      const { fixture, comp } = await setup();
      expect(comp.mapItem(row('2025-12-26T18:41:53.000Z')).amountWithCurrency).toBe('₹ 923.13');
      expect(comp.mapItem(row('2025-12-26T18:41:53.000Z', { curr_code: 'AED' })).amountWithCurrency).toBe('AED 923.13');
      fixture.destroy();
    });

    it('give way to every column on request, also on the next visit', async () => {
      const { fixture, comp } = await setup();
      expect(comp.showAllColumns()).toBe(false);
      comp.toggleAllColumns();
      expect(comp.showAllColumns()).toBe(true);
      expect(localStorage.getItem('payflow-transactions-all-columns')).toBe('1');
      fixture.destroy();
    });

    it('are summed up under the title, and a failed search is not called zero payments', async () => {
      const { fixture, comp } = await setup();
      show(comp, [row('2025-12-26T18:41:53.000Z')]);
      expect(comp.listSummary).toBe('1,182 payments today');
      comp.loadFailed = true;
      expect(comp.listSummary).toBe('Payments could not be loaded');
      fixture.destroy();
    });
  });

  describe('Export', () => {
    beforeEach(() => {
      (window.URL as any).createObjectURL = () => 'blob:x';
      (window.URL as any).revokeObjectURL = () => {};
    });

    const exports = (api: any) => api.calls.filter((c: Call) => c.url.endsWith('/export-excel'));

    it('exports the same filters as the table (never an unfiltered export, even on a slow dropdown)', async () => {
      const { api, fixture, comp } = await setup(makeApi({ holdMerchants: true }));
      comp.exportToExcel();
      expect(exports(api)[0].body.filters.createdAt).toBeDefined();
      fixture.destroy();
    });

    it('asks for Search first when filter edits are unapplied', async () => {
      const { api, fixture, comp } = await setup();
      comp.onStatusChange([{ id: 'FAIL', itemName: 'Fail' }]);
      comp.exportToExcel();
      expect(exports(api).length).toBe(0);
      fixture.destroy();
    });

    it('ignores a second click while an export is already running', async () => {
      const { api, fixture, comp } = await setup();
      comp.isExporting = true;
      comp.exportToExcel();
      expect(exports(api).length).toBe(0);
      fixture.destroy();
    });

    describe('CSV and PDF (Payment Transaction Report)', () => {
      const reportExports = (api: any) => api.calls.filter((c: Call) => c.url.endsWith('/reports/templates/export'));

      it('asks the server for the format with the searched filters; with nothing selected the server uses the Default template', async () => {
        const { api, fixture, comp } = await setup();
        comp.exportReport('pdf');
        const [call] = reportExports(api);
        expect(call.body.format).toBe('pdf');
        expect(call.body.filters.createdAt).toBeDefined();
        expect(call.body.templateCodes).toBeUndefined();
        expect(call.body.columnKeys).toBeUndefined();
        fixture.destroy();
      });

      it('sends the selected column sets instead of the default columns, ignoring report sections', async () => {
        const { api, fixture, comp } = await setup();
        comp.templates = [
          { code: 'ops', kind: 'columns' },
          { code: 'money', kind: 'columns' },
          { code: 'key-insights', kind: 'section' },
        ];
        comp.selectedTemplates = [{ id: 'key-insights' }, { id: 'money' }, { id: 'ops' }];
        comp.exportReport('pdf');
        const [call] = reportExports(api);
        expect(call.body.format).toBe('pdf');
        expect(call.body.templateCodes).toEqual(['ops', 'money']);
        expect(call.body.columnKeys).toBeUndefined();
        fixture.destroy();
      });

      it('asks for Search first when filter edits are unapplied, and ignores a click while exporting', async () => {
        const { api, fixture, comp } = await setup();
        comp.onStatusChange([{ id: 'FAIL', itemName: 'Fail' }]);
        comp.exportReport('pdf');
        expect(reportExports(api).length).toBe(0);
        comp.hasPendingFilterChanges = false;
        comp.isExporting = true;
        comp.exportReport('pdf');
        expect(reportExports(api).length).toBe(0);
        fixture.destroy();
      });
    });

    it('names the file with the IST date, not the UTC date', async () => {
      const { fixture, comp } = await setup();
      const names: string[] = [];
      const create = document.createElement.bind(document);
      vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
        const el: any = create(tag);
        if (tag === 'a') { el.click = () => names.push(el.download); }
        return el;
      });
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-10-15T20:30:00Z')); // 16 Oct 02:00 IST
      comp.exportToExcel();
      vi.useRealTimers();
      vi.restoreAllMocks();
      expect(names[0]).toBe('transactions_2026-10-16.xlsx');
      fixture.destroy();
    });
  });

  describe('Acquirer Order ID column', () => {
    const niOf = (comp: any, item: any) => comp.mapItem({ trans_id: 'T1', ...item }).niOrderId;

    it('shows ul_acquirer_transaction_id when it has a value', async () => {
      const { fixture, comp } = await setup();
      expect(niOf(comp, { ul_acquirer_transaction_id: 'UL-1', acquirer_transaction_id: 'NI-1' })).toBe('UL-1');
      fixture.destroy();
    });

    it('falls back to the existing acquirer order id when it is empty, blank, null or missing', async () => {
      const { fixture, comp } = await setup();
      for (const empty of ['', '   ', null, undefined]) {
        expect(niOf(comp, { ul_acquirer_transaction_id: empty, acquirer_transaction_id: 'NI-1' })).toBe('NI-1');
      }
      expect(niOf(comp, { ni_order_id: 'NI-OLD' })).toBe('NI-OLD');
      expect(niOf(comp, {})).toBe('-');
      fixture.destroy();
    });
  });

  describe('BIN columns', () => {
    it('shows "-" for an empty or blank BIN value, not an empty cell', async () => {
      const { fixture, comp } = await setup();
      const row = comp.mapItem({ trans_id: 'T1', mrt_card_bin: { scheme: 'Visa', type: 'Credit', description: '', status: '  ', from: 0 } });
      expect(row.binDescription).toBe('-');
      expect(row.binStatus).toBe('-');
      expect(row.binTo).toBe('-');        // missing
      expect(row.scheme).toBe('Visa');
      expect(row.binFrom).toBe(0);        // a real 0 is kept
      fixture.destroy();
    });
  });

  describe('column widths', () => {
    const widthOf = (comp: any, key: string) => parseFloat(comp.column.find((c: any) => c.key === key).width);

    it('widens a column to fit its longest value so nothing is cut off', async () => {
      const { fixture, comp } = await setup();
      const declared = widthOf(comp, 'niOrderId');
      comp.items = [{ niOrderId: '3f2b8c1e-9a4d-4e7b-8f61-2c5d7a9b0e14' }];
      comp.fitColumnWidths();
      expect(widthOf(comp, 'niOrderId')).toBeGreaterThan(declared);
      expect(widthOf(comp, 'niOrderId')).toBeGreaterThanOrEqual(36 * 7); // 36 chars at >= 7px each
      fixture.destroy();
    });

    it('shrinks back when the next page has shorter values, but never below the declared width', async () => {
      const { fixture, comp } = await setup();
      comp.items = [{ niOrderId: 'x'.repeat(60) }];
      comp.fitColumnWidths();
      const wide = widthOf(comp, 'niOrderId');
      comp.items = [{ niOrderId: 'ab' }];
      comp.fitColumnWidths();
      expect(widthOf(comp, 'niOrderId')).toBeLessThan(wide);
      expect(widthOf(comp, 'niOrderId')).toBeGreaterThanOrEqual(140);
      fixture.destroy();
    });
  });

  describe('Terminal dropdown', () => {
    it('does not offer terminals that have no api_key (selecting one would match nothing)', async () => {
      const { comp, fixture } = await setup(makeApi({
        terminals: [{ name: 'Main', api_key: 'k1' }, { name: 'Main', api_key: 'k2' }, { name: 'Orphan' }],
      }));
      expect(comp.terminalOptions).toEqual([{ id: 'k1|k2', itemName: 'Main' }]);
      fixture.destroy();
    });
  });
});
