import { ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PfFiltersComponent } from './filters.component';
import { FilterList } from './filters.types';

const list = (): FilterList[] => [
  { label: 'Status', key: 'status', config: { type: 'select', isMulti: false }, data: [{ id: 1, itemName: 'Active' }, { id: 2, itemName: 'Suspended' }] },
  { label: 'Tags', key: 'tags', config: { isMulti: true, enableSearch: true }, data: [{ Id: 'x', name: 'Travel' }, { Id: 'y', name: 'Retail' }] as any },
  { label: 'Date', key: 'date', config: { type: 'date', maxDate: new Date(2026, 11, 26) }, data: [] },
];

describe('PfFiltersComponent', () => {
  let fixture: ComponentFixture<PfFiltersComponent>;
  const emitted = vi.fn();
  // Popovers and the panel live in the overlay container, outside the fixture.
  const $ = <T extends HTMLElement>(css: string): T[] => [...document.querySelectorAll<T>(css)];
  const click = (element: HTMLElement): void => {
    element.click();
    fixture.detectChanges();
  };
  const byText = (css: string, text: string): HTMLElement => {
    const found = $(css).find(e => e.textContent!.trim().startsWith(text));
    if (!found) throw new Error(`no ${css} "${text}"`);
    return found;
  };
  const pill = (label: string): void => click(byText('pf-filter-pill .main', label));
  const pillText = (label: string): string => byText('pf-filter-pill .main', label).textContent!.trim();
  const clear = (label: string): void => click($(`[aria-label="Clear ${label}"]`)[0]);
  const more = (): void => {
    fixture.componentRef.setInput('filterList', [...list(), { label: 'Region', key: 'region', data: [{ id: 5, itemName: 'North' }] }]);
    fixture.detectChanges();
  };
  const option = (text: string): void => click(byText('.option', text).querySelector('input')!);
  const last = (): unknown => emitted.mock.lastCall![0];

  beforeEach(() => {
    emitted.mockReset();
    fixture = TestBed.createComponent(PfFiltersComponent);
    document.body.append(fixture.nativeElement);
    fixture.componentInstance.emitFilter.subscribe(emitted);
    fixture.componentRef.setInput('filterList', list());
    fixture.detectChanges();
  });
  afterEach(() => fixture.destroy());

  it('applies a dropdown choice only on Apply, and emits every filter', () => {
    pill('Status');
    option('Suspended');
    expect(emitted).not.toHaveBeenCalled();
    click(byText('.foot button', 'Apply'));
    expect(last()).toEqual({ status: { id: 2, itemName: 'Suspended' }, tags: [], date: null });
    expect($('.foot').length).toBe(0);
    expect(pillText('Status')).toBe('Status: Suspended');
  });

  it('forgets a choice that was not applied', () => {
    pill('Status');
    option('Active');
    byText('.title', 'Filter by status').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    fixture.detectChanges();
    expect($('.foot').length).toBe(0);
    pill('Status');
    expect($<HTMLInputElement>('.option input').some(i => i.checked)).toBe(false);
  });

  it('normalises options, searches, and keeps the order of ticking', () => {
    pill('Tags');
    option('Retail');
    const search = $<HTMLInputElement>('input[type=search]')[0];
    search.value = 'TRA';
    search.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect($('.option').map(o => o.textContent!.trim())).toEqual(['Travel']);
    option('Travel');
    click(byText('.foot button', 'Apply'));
    expect(last()).toMatchObject({ tags: [{ id: 'y', itemName: 'Retail' }, { id: 'x', itemName: 'Travel' }] });
    expect(pillText('Tags')).toBe('Tags: Retail, Travel');
    clear('Tags');
    expect(last()).toMatchObject({ tags: [] });
  });

  it('stages several filters in the panel and drops them on Cancel', () => {
    more();
    click(byText('.all', 'More filters'));
    option('Active');
    option('Travel');
    click(byText('.panel__foot .button', 'Cancel'));
    expect(emitted).not.toHaveBeenCalled();
    click(byText('.all', 'More filters'));
    option('Active');
    option('Select all');
    click(byText('.panel__foot .button', 'Apply'));
    expect(emitted).toHaveBeenCalledTimes(1);
    expect(last()).toMatchObject({ status: { id: 1 }, tags: [{ id: 'x' }, { id: 'y' }] });
    expect(() => pillText('Region')).toThrow(); // joins the row only once it is set
    click(byText('.all', 'More filters'));
    option('North');
    click(byText('.panel__foot .button', 'Apply'));
    expect(pillText('Region')).toBe('Region: North');
  });

  it('passes a date range through as DD/MM/YYYY text, shown in the pill', async () => {
    pill('Date');
    await fixture.whenStable();
    click(byText('pf-date-filter button, pf-date-filter label', 'Yesterday'));
    expect(emitted).not.toHaveBeenCalled();
    click(byText('.foot button', 'Apply'));
    const { start, end } = (last() as { date: { start: string; end: string } }).date;
    expect(start).toMatch(/^\d\d\/\d\d\/\d{4}$/);
    expect(end).toBe(start);
    expect(pillText('Date')).toBe(`Date: ${start}`);
    clear('Date');
    expect(last()).toEqual({ status: null, tags: [], date: null });
  });

  it('resets on request with one emission, and silently when the list is replaced', () => {
    pill('Status');
    option('Active');
    click(byText('.foot button', 'Apply'));
    fixture.componentInstance.resetFilters();
    expect(emitted).toHaveBeenCalledTimes(2);
    expect(last()).toEqual({ status: null, tags: [], date: null });

    pill('Status');
    option('Active');
    click(byText('.foot button', 'Apply'));
    fixture.componentRef.setInput('filterList', list());
    fixture.detectChanges();
    expect($('.pill--set').length).toBe(0);
    expect(emitted).toHaveBeenCalledTimes(3);
  });

  it('sees options that a page fills in after passing the list', () => {
    const filters = list();
    filters[0].data = [];
    fixture.componentRef.setInput('filterList', filters);
    fixture.detectChanges();
    filters[0].data = [{ id: 9, itemName: 'Late' }];
    pill('Status');
    expect($('.option').map(o => o.textContent!.trim())).toEqual(['Late']);
  });
});
