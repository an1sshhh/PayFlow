import { BreakpointObserver } from '@angular/cdk/layout';
import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { badgeText, badgeTone } from './badge-tone';
import { PfTableComponent } from './table.component';
import { ActionOption, TableColumn, TableRow } from './table.types';

const COLUMNS: TableColumn[] = [
  { key: 'status', label: 'Status', type: 'badge', badgeMapping: { colors: { CAPTURED: 'green', FAILED: 'red' } } },
  { key: 'order', label: 'Order', descp_key: 'customer.email' },
  { key: 'amount', label: 'Amount', type: 'number' },
  { key: 'at', label: 'Date', type: 'date' },
];
const rows = (): TableRow[] => [
  { id: 'a', status: 'CAPTURED', order: 'ORD-1', amount: 0, at: '2027-01-01T10:00:00', customer: { email: 'one@example.com' } },
  { id: 'b', status: 'FAILED', order: 'ORD-2', amount: null, at: 'not a date' },
];

describe('PfTableComponent', () => {
  let fixture: ComponentFixture<PfTableComponent>;
  let table: PfTableComponent;
  let phone: BehaviorSubject<{ matches: boolean }>;
  const navigate = vi.fn();
  const host = (): HTMLElement => fixture.nativeElement;
  const all = <T extends HTMLElement>(css: string): T[] => [...host().querySelectorAll<T>(css)];
  const set = async (inputs: Record<string, unknown>): Promise<void> => {
    Object.entries(inputs).forEach(([k, v]) => fixture.componentRef.setInput(k, v));
    await fixture.whenStable();
    fixture.detectChanges();
  };

  beforeEach(async () => {
    navigate.mockReset();
    phone = new BehaviorSubject<{ matches: boolean }>({ matches: false });
    TestBed.configureTestingModule({
      providers: [
        { provide: Router, useValue: { navigate } },
        { provide: BreakpointObserver, useValue: { observe: () => phone } },
      ],
    });
    fixture = TestBed.createComponent(PfTableComponent);
    table = fixture.componentInstance;
    await set({ columns: COLUMNS, data: rows() });
  });

  it('shows values, descriptions, zero, blanks and dates', () => {
    const cells = all('tbody tr').map(tr => [...tr.querySelectorAll('td')].map(td => td.textContent!.trim().replace(/\s+/g, ' ')));
    // 1 January must not fall into the previous week-year, and a bad date must not break the page.
    expect(cells).toEqual([['Captured', 'ORD-1one@example.com', '0', '01 Jan, 2027'], ['Failed', 'ORD-2', '–', 'not a date']]);
    expect(all('.badge').map(b => b.dataset['tone'])).toEqual(['success', 'danger']);
  });

  it('shows the message when empty and skeletons while loading', async () => {
    await set({ data: [], emptyMessage: 'No transactions found' });
    expect(host().querySelector('.empty')!.textContent).toContain('No transactions found');
    await set({ loading: true });
    expect(host().querySelector('.empty')).toBeNull();
    expect(host().querySelector('[role=status]')!.textContent).toBe('Loading');
  });

  it('selects rows, reports a partial selection and lets the page clear it', async () => {
    await set({ showCheckboxes: true });
    const one = vi.fn(), every = vi.fn();
    table.rowSelected.subscribe(one);
    table.allRowsSelected.subscribe(every);
    const [header, first] = all<HTMLInputElement>('.box');

    first.click();
    fixture.detectChanges();
    expect(one).toHaveBeenCalledWith({ row: expect.objectContaining({ id: 'a' }), selected: true });
    expect(header.indeterminate).toBe(true);

    header.click();
    fixture.detectChanges();
    expect(every).toHaveBeenLastCalledWith({ selected: true });
    expect([...table.selectedRows]).toEqual(['a', 'b']);

    table.selectedRows.clear(); // what pages do after a bulk action
    fixture.detectChanges();
    expect(all<HTMLInputElement>('.box').some(b => b.checked || b.indeterminate)).toBe(false);
  });

  it('emits an action, or navigates when it has a route', async () => {
    const clicked = vi.fn();
    table.actionClicked.subscribe(clicked);
    const options: ActionOption[] = [{ label: 'View', icon: 'view' }, { label: 'Edit', icon: 'edit', route: '/merchant-route/edit/:id/:missing', binding: ['id', 'missing'] }];
    await set({ options });
    const [view, edit] = all('.action');
    view.click();
    expect(clicked).toHaveBeenCalledWith({ option: options[0], row: expect.objectContaining({ id: 'a' }) });
    edit.click();
    expect(navigate).toHaveBeenCalledWith(['merchant-route', 'edit', 'a', 'missing']);
    expect(clicked).toHaveBeenCalledTimes(1);
  });

  it('disables an action per row and survives a check that throws', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await set({ options: [{ label: 'Delete', icon: 'delete', disabled: (row: TableRow) => row.id === 'a' }, { label: 'Edit', disabled: () => { throw new Error('x'); } }] });
    expect(all<HTMLButtonElement>('.action').map(b => b.disabled)).toEqual([true, false, false, false]);
  });

  it('moves three or more actions into a menu that works by keyboard', async () => {
    const clicked = vi.fn();
    table.actionClicked.subscribe(clicked);
    await set({ options: ['View', 'Edit', 'Delete'].map(label => ({ label })) });
    expect(all('.action').length).toBe(2);
    all('.action')[0].click();
    fixture.detectChanges();
    const items = [...document.querySelectorAll<HTMLElement>('.menu__item')];
    expect(items.map(i => i.textContent!.trim())).toEqual(['View', 'Edit', 'Delete']);
    items[2].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
    expect(clicked).toHaveBeenCalledWith({ option: { label: 'Delete' }, row: expect.objectContaining({ id: 'a' }) });
  });

  it('expands a row by button or row click, only when there is something to show', async () => {
    const data = rows();
    data[0].expandedList = [{ step: 'Capture', count: 0 }];
    await set({ data, expandable: true, expandedType: 'event', expanded_columns: [{ key: 'step', label: 'Step', type: 'img' }, { key: 'count', label: 'Count' }] });
    expect(all('.chevron').length).toBe(1);
    all('.chevron')[0].click();
    fixture.detectChanges();
    expect(all('.sub td').map(td => td.textContent!.trim())).toEqual(['Capture', '0']);
    expect(all('.chevron')[0].getAttribute('aria-expanded')).toBe('true');
    all('.row')[0].click();
    fixture.detectChanges();
    expect(host().querySelector('.sub')).toBeNull();
  });

  it('opens the row route by click and keyboard, but not from a control inside the row', async () => {
    await set({ onRowClickRoute: { route: '/orders/:id', binding: ['id'] }, showCheckboxes: true });
    const [row] = all('.row');
    row.querySelector<HTMLElement>('.box')!.click();
    expect(navigate).not.toHaveBeenCalled();
    row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    row.click();
    expect(navigate.mock.calls).toEqual([[['orders', 'a']], [['orders', 'a']]]);
  });

  it('pins declared sticky columns after the control cells', async () => {
    const columns = [{ key: 'status', label: 'S', width: '110px', sticky: true }, { key: 'order', label: 'O', sticky: true }, { key: 'amount', label: 'A' }];
    await set({ columns, showCheckboxes: true });
    expect(all('thead th').map(th => th.style.left)).toEqual(['0px', '40px', '150px', '']);
    await set({ options: [{ label: 'View' }], actionsPosition: 'start', stickyActions: true });
    expect(all('thead th').map(th => th.style.left)).toEqual(['0px', '40px', '96px', '206px', '']);
  });

  const goPhone = (): void => {
    phone.next({ matches: true });
    fixture.detectChanges();
  };
  const words = (e: Element): string => e.textContent!.trim().replace(/\s+/g, ' ');

  it('shows a phone item on two lines and the rest behind a chevron', async () => {
    const extra = Array.from({ length: 3 }, (_, i) => ({ key: `f${i}`, label: `Field ${i}` }));
    await set({ columns: [...COLUMNS, ...extra] });
    goPhone();
    expect(host().querySelector('table')).toBeNull();
    const [item] = all('.item');
    expect(words(item.querySelector('.item__title')!)).toBe('ORD-1');
    expect(item.querySelector('.badge')!.textContent).toContain('Captured');
    // A bare number keeps its label, for sighted readers too.
    expect(words(item.querySelector('.item__support')!)).toContain('Amount 0');
    expect(words(item.querySelector('.item__support')!)).toContain('01 Jan, 2027');
    expect(item.querySelector('dt')).toBeNull();

    const more = item.querySelector<HTMLElement>('.item__more')!;
    more.click();
    fixture.detectChanges();
    expect(more.getAttribute('aria-expanded')).toBe('true');
    expect([...item.querySelectorAll('dt')].map(words)).toEqual(['Field 0', 'Field 1', 'Field 2']);
  });

  it('follows the page on what a phone item shows', async () => {
    const [status, order, amount, at] = COLUMNS;
    await set({ columns: [status, { ...order, card: 'summary' }, { ...amount, card: 'title' }, { ...at, card: 'detail' }] });
    goPhone();
    const [item, second] = all('.item');
    expect(words(item.querySelector('.item__title')!)).toBe('0');
    expect(words(second.querySelector('.item__title')!)).toBe('–'); // never the row's internal id
    expect(words(item.querySelector('.item__support')!)).toBe('Order ORD-1');
    item.querySelector<HTMLElement>('.item__more')!.click();
    fixture.detectChanges();
    expect([...item.querySelectorAll('dt')].map(words)).toEqual(['Order', 'Date']); // the order has a second line of its own
  });

  it('keeps a crowded second line to three values and loses none', async () => {
    const many = Array.from({ length: 5 }, (_, i) => ({ key: `f${i}`, label: `Field ${i}`, card: 'summary' as const }));
    await set({ columns: [COLUMNS[1], ...many], data: [{ id: 'a', order: 'ORD-1', f0: 'v0', f1: 'v1', f2: 'v2', f3: 'v3', f4: 'v4' }] });
    goPhone();
    expect(all('.item__support > span').length).toBe(3);
    all('.item__more')[0].click();
    fixture.detectChanges();
    expect(all('dt').map(words)).toEqual(['Field 3', 'Field 4']);
  });

  it('runs the row option from the row and from a phone item, and drops its duplicate button there', async () => {
    const clicked = vi.fn();
    table.actionClicked.subscribe(clicked);
    const view: ActionOption = { label: 'View', icon: 'view' };
    await set({ options: [view], rowOption: view });
    all('.row')[1].click();
    expect(clicked).toHaveBeenLastCalledWith({ option: view, row: expect.objectContaining({ id: 'b' }) });
    all('.row')[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(clicked).toHaveBeenCalledTimes(2);
    all('.action')[0].click(); // the button does not also count as a row click
    expect(clicked).toHaveBeenCalledTimes(3);
    goPhone();
    expect(all('.action:not(.item__more)').length).toBe(0);
    all('.item__open')[0].click();
    expect(clicked).toHaveBeenCalledTimes(4);
  });

  it('opens the details of a phone item with the same chevron', async () => {
    const data = rows();
    data[0].expandedList = [{ step: 'Capture' }];
    await set({ data, expandable: true, expandedType: 'event', expanded_columns: [{ key: 'step', label: 'Step' }], columns: COLUMNS.slice(0, 3) });
    goPhone();
    const [more] = all('.item__more');
    more.click();
    fixture.detectChanges();
    expect(all('.facts--nested')[0].textContent).toContain('Capture');
    expect(table.isRowExpanded('a')).toBe(true);
    more.click();
    fixture.detectChanges();
    expect(host().querySelector('.item__details')).toBeNull();
  });

  it('shows a column total and a change tag', async () => {
    await set({ columns: [{ key: 'n', label: 'Failed', total: '128', change_key: 'd', change_good: 'down' }], data: [{ id: 1, n: 36, d: -3.1 }, { id: 2, n: 4 }] });
    expect(words(all('th')[0])).toBe('Failed (128)');
    expect(all('pf-change').map(c => [words(c), c.dataset['tone']])).toEqual([['−3.1%', 'good'], ['', 'neutral']]);
  });

  it('falls back to a placeholder when an image fails', async () => {
    await set({ columns: [{ key: 'logo', label: 'Logo', type: 'img' }], data: [{ id: 1, logo: 'x.png' }] });
    host().querySelector('img')!.dispatchEvent(new Event('error'));
    fixture.detectChanges();
    expect(host().querySelector('img')).toBeNull();
    expect(host().querySelector('.image--missing')).not.toBeNull();
  });
});

describe('PfTableComponent switch', () => {
  @Component({
    imports: [PfTableComponent],
    template: `<pf-table [columns]="columns" [data]="data" toggleKey="on" (toggleChanged)="changed($event)" />`,
  })
  class Page {
    columns = [{ key: 'name', label: 'Name' }];
    data: TableRow[] = [{ id: 1, name: 'Job', on: false }];
    changed = vi.fn();
  }

  it('updates the row before emitting, and follows a page that puts it back in place', () => {
    TestBed.configureTestingModule({ providers: [{ provide: Router, useValue: {} }] });
    const fixture = TestBed.createComponent(Page);
    const page = fixture.componentInstance;
    fixture.detectChanges();
    const box = (): HTMLInputElement => fixture.nativeElement.querySelector('[role=switch]');
    let seen: unknown;
    page.changed.mockImplementation(e => (seen = e.row.on));
    box().click();
    fixture.detectChanges();
    expect(seen).toBe(true);
    expect(page.changed).toHaveBeenCalledWith({ row: page.data[0], value: true });
    page.data[0]['on'] = false; // the save failed
    fixture.detectChanges();
    expect(box().checked).toBe(false);
  });
});

describe('badges', () => {
  it('maps colour names and known statuses to tones', () => {
    expect(badgeTone('Fail', { Fail: 'darkred' })).toBe('danger');
    expect(badgeTone('Skipped', { Skipped: 'orange' })).toBe('warning');
    expect(badgeTone('Active')).toBe('success');
    expect(badgeTone(true, { true: 'success' })).toBe('success');
    expect(badgeTone('Active', { Active: '' })).toBe('neutral');
    expect(badgeTone(null)).toBe('neutral');
    expect(['FAIL', 'Fail', 'DECLINED'].map(v => badgeTone(v))).toEqual(['danger', 'danger', 'danger']);
  });

  it('reads shouted statuses as words and leaves codes alone', () => {
    expect(['PARTIAL_REFUNDED', 'success', 'UPI', 'N-Genius', 'E101', 'INPROGRESS', 'FAIL', 'Fail', 'DROPED'].map(badgeText)).toEqual(['Partial refunded', 'Success', 'UPI', 'N-Genius', 'E101', 'In progress', 'Failed', 'Failed', 'Dropped']);
  });
});
