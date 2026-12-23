import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { PageChangeEvent, Pagination } from '../../../models/common.model';
import { PfTableComponent } from './pf-table.component';
import { PfTableCellDirective } from './pf-table.directives';
import { PfTableAction, PfTableActionEvent, PfTableColumn } from './pf-table.model';

interface Row {
  id: string;
  amount: number;
  currency: string;
  status: string;
  customer: { email: string | null };
}

@Component({
  standalone: true,
  imports: [PfTableComponent, PfTableCellDirective],
  template: `
    <pf-table
      [columns]="columns"
      [data]="rows()"
      [actions]="actions()"
      [loading]="loading()"
      [pagination]="pagination()"
      [sort]="sort()"
      [rowClickable]="true"
      emptyMessage="Nothing matches"
      (actionClicked)="actionEvents.push($event)"
      (rowSelected)="selected.push($event)"
      (pageChange)="pages.push($event)"
      (sortChange)="sorts.push($event)"
    >
      <ng-template pfTableCell="customer.email" [pfTableCellOf]="rows()" let-row>
        <span class="custom">{{ row.customer.email ?? 'guest' }}</span>
      </ng-template>
    </pf-table>
  `,
})
class HostComponent {
  readonly columns: PfTableColumn<Row>[] = [
    { key: 'id', label: 'Payment', type: 'code' },
    { key: 'amount', label: 'Amount', type: 'money', sortable: true },
    { key: 'status', label: 'Status', type: 'badge', badgeDomain: 'payment' },
    { key: 'customer.email', label: 'Customer' },
  ];
  readonly rows = signal<Row[]>([
    {
      id: 'pay_1',
      amount: 500000,
      currency: 'INR',
      status: 'CAPTURED',
      customer: { email: 'a@x.test' },
    },
    { id: 'pay_2', amount: 1999, currency: 'USD', status: 'FAILED', customer: { email: null } },
  ]);
  readonly actions = signal<PfTableAction<Row>[]>([
    { id: 'view', label: 'View', icon: 'eye' },
    { id: 'refund', label: 'Refund', icon: 'refund', hidden: (row) => row.status !== 'CAPTURED' },
  ]);
  readonly loading = signal(false);
  readonly pagination = signal<Pagination | null>({
    currentPage: 2,
    limit: 20,
    totalPages: 9,
    totalItems: 171,
  });
  readonly sort = signal('-amount');
  readonly actionEvents: PfTableActionEvent<Row>[] = [];
  readonly selected: Row[] = [];
  readonly pages: PageChangeEvent[] = [];
  readonly sorts: string[] = [];
}

describe('PfTableComponent', () => {
  let fixture: ComponentFixture<HostComponent>;
  let host: HostComponent;
  let element: HTMLElement;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideRouter([])] });
    fixture = TestBed.createComponent(HostComponent);
    host = fixture.componentInstance;
    element = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
  });

  const bodyRows = () => element.querySelectorAll<HTMLTableRowElement>('tbody tr.pf-table__row');

  it('formats money per row currency, renders badges and custom cells', () => {
    const rows = bodyRows();
    expect(rows.length).toBe(2);
    const first = rows[0].textContent ?? '';
    expect(first).toContain('pay_1');
    expect(first).toContain('₹5,000.00');
    expect(first).toContain('Captured');
    expect(rows[1].textContent).toContain('$19.99');
    expect(rows[1].querySelector('.custom')?.textContent).toBe('guest');
    expect(rows[1].querySelector('pf-badge .pf-badge--navy')).not.toBeNull();
  });

  it('emits row actions and hides actions per row', () => {
    const firstActions = bodyRows()[0].querySelectorAll<HTMLButtonElement>('.pf-table__action');
    const secondActions = bodyRows()[1].querySelectorAll<HTMLButtonElement>('.pf-table__action');
    expect(firstActions.length).toBe(2);
    expect(secondActions.length).toBe(1);
    firstActions[1].click();
    expect(host.actionEvents).toEqual([{ action: 'refund', row: host.rows()[0] }]);
    expect(host.selected.length).toBe(0);
  });

  it('switches to a menu above the inline limit', () => {
    host.actions.set([
      { id: 'a', label: 'A' },
      { id: 'b', label: 'B' },
      { id: 'c', label: 'C', disabled: () => true },
    ]);
    fixture.detectChanges();
    const toggle = bodyRows()[0].querySelector<HTMLButtonElement>('[aria-label="Row actions"]')!;
    toggle.click();
    fixture.detectChanges();
    const items = element.querySelectorAll<HTMLButtonElement>('[role="menuitem"]');
    expect(items.length).toBe(3);
    expect(items[2].disabled).toBe(true);
    items[0].click();
    fixture.detectChanges();
    expect(host.actionEvents.at(-1)?.action).toBe('a');
    expect(element.querySelector('[role="menu"]')).toBeNull();
  });

  it('emits rowSelected on click and Enter', () => {
    bodyRows()[1].click();
    bodyRows()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(host.selected.map((row) => row.id)).toEqual(['pay_2', 'pay_1']);
  });

  it('toggles sort direction from the header', () => {
    const header = element.querySelector<HTMLButtonElement>('th .pf-table__sort')!;
    expect(header.closest('th')?.getAttribute('aria-sort')).toBe('descending');
    header.click();
    expect(host.sorts).toEqual(['amount']);
    host.sort.set('amount');
    fixture.detectChanges();
    header.click();
    expect(host.sorts).toEqual(['amount', '-amount']);
  });

  it('renders pagination and emits page changes', () => {
    expect(element.querySelector('.pf-pagination__summary')?.textContent).toContain('21-40 of 171');
    element.querySelector<HTMLButtonElement>('[aria-label="Next page"]')!.click();
    expect(host.pages).toEqual([{ page: 3, limit: 20 }]);
  });

  it('shows skeleton rows on first load and the empty state without data', () => {
    host.rows.set([]);
    host.loading.set(true);
    fixture.detectChanges();
    expect(element.querySelectorAll('.pf-table__skeleton-row').length).toBe(5);
    host.loading.set(false);
    fixture.detectChanges();
    expect(element.querySelector('.pf-table__empty')?.textContent).toContain('Nothing matches');
  });
});

describe('PfTableComponent pinned columns', () => {
  it('offsets each pinned column by the widths before it and marks the last one', () => {
    TestBed.configureTestingModule({ providers: [provideRouter([])] });
    const fixture = TestBed.createComponent(PfTableComponent<Row>);
    fixture.componentRef.setInput('columns', [
      { key: 'status', label: 'Status', sticky: true, width: '150px' },
      { key: 'id', label: 'ID', sticky: true, width: '220px' },
      { key: 'currency', label: 'Currency' },
    ] satisfies PfTableColumn<Row>[]);
    fixture.componentRef.setInput('data', [
      { id: 'pay_1', amount: 100, currency: 'INR', status: 'CAPTURED', customer: { email: null } },
    ]);
    fixture.detectChanges();

    const headers = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>('thead th'),
    );
    expect(headers.map((th) => th.style.getPropertyValue('--pf-sticky-left'))).toEqual([
      '0px',
      '150px',
      '',
    ]);
    expect(headers.map((th) => th.classList.contains('pf-table__sticky--edge'))).toEqual([
      false,
      true,
      false,
    ]);
    const cells = (fixture.nativeElement as HTMLElement).querySelectorAll(
      'tbody td.pf-table__sticky',
    );
    expect(cells.length).toBe(2);
  });
});

describe('PfTableComponent round 2 options', () => {
  const row: Row = {
    id: 'pay_1',
    amount: 100,
    currency: 'INR',
    status: 'CAPTURED',
    customer: { email: 'a@x.test' },
  };

  function create(columns: PfTableColumn<Row>[]): ComponentFixture<PfTableComponent<Row>> {
    TestBed.configureTestingModule({ providers: [provideRouter([])] });
    const fixture = TestBed.createComponent(PfTableComponent<Row>);
    fixture.componentRef.setInput('columns', columns);
    fixture.componentRef.setInput('data', [row]);
    fixture.detectChanges();
    return fixture;
  }

  it('puts mono on the value only; the sub line stays in the body font unless subMono', () => {
    const fixture = create([
      { key: 'id', label: 'Payment', mono: true, subKey: 'customer.email' },
      { key: 'currency', label: 'Ref', mono: true, subKey: 'status', subMono: true },
    ]);
    const cells = (fixture.nativeElement as HTMLElement).querySelectorAll('tbody td');
    expect(cells[0].querySelector('.pf-table__value--mono')?.textContent).toContain('pay_1');
    expect(cells[0].querySelector('.mono')).toBeNull();
    const plainSub = cells[0].querySelector('.pf-table__sub')!;
    expect(plainSub.textContent).toContain('a@x.test');
    expect(plainSub.classList.contains('pf-table__sub--mono')).toBe(false);
    expect(cells[1].querySelector('.pf-table__sub')!.classList).toContain('pf-table__sub--mono');
  });

  it('sets the minimum table width from [minWidth] (number = px)', () => {
    const fixture = create([{ key: 'id', label: 'Payment' }]);
    const frame = () =>
      (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>('.pf-table')!;
    expect(frame().style.getPropertyValue('--pf-table-min-width')).toBe('');
    fixture.componentRef.setInput('minWidth', 0);
    fixture.detectChanges();
    expect(frame().style.getPropertyValue('--pf-table-min-width')).toBe('0px');
    fixture.componentRef.setInput('minWidth', '28rem');
    fixture.detectChanges();
    expect(frame().style.getPropertyValue('--pf-table-min-width')).toBe('28rem');
  });

  it('shows a per-row loading action that does not emit while loading', () => {
    const fixture = create([{ key: 'id', label: 'Payment' }]);
    const loadingIds = new Set<string>(['pay_1']);
    fixture.componentRef.setInput('actions', [
      { id: 'view', label: 'View', icon: 'eye', loading: (r: Row) => loadingIds.has(r.id) },
    ] satisfies PfTableAction<Row>[]);
    const events: PfTableActionEvent<Row>[] = [];
    fixture.componentInstance.actionClicked.subscribe((event) => events.push(event));
    fixture.detectChanges();

    const button = () =>
      (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('.pf-table__action')!;
    expect(button().getAttribute('aria-busy')).toBe('true');
    expect(button().querySelector('pf-spinner')).not.toBeNull();
    button().click();
    expect(events.length).toBe(0);

    loadingIds.clear();
    fixture.componentRef.setInput('actions', [
      { id: 'view', label: 'View', icon: 'eye', loading: (r: Row) => loadingIds.has(r.id) },
    ] satisfies PfTableAction<Row>[]);
    fixture.detectChanges();
    expect(button().getAttribute('aria-busy')).toBeNull();
    expect(button().querySelector('pf-spinner')).toBeNull();
    button().click();
    expect(events).toEqual([{ action: 'view', row }]);
  });
});
