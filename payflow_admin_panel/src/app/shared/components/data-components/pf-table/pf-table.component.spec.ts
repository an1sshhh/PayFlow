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
    expect(element.querySelector('pf-empty-state')?.textContent).toContain('Nothing matches');
  });
});
