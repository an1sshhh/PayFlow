import { NgTemplateOutlet } from '@angular/common';
import {
  Component,
  ElementRef,
  HostListener,
  computed,
  contentChild,
  contentChildren,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { RouterLink } from '@angular/router';

import { PAGE_SIZE_OPTIONS, PageChangeEvent, Pagination } from '../../../models/common.model';
import {
  formatDateTime,
  formatRelativeTime,
  DEFAULT_DATE_FORMAT,
  DEFAULT_DATE_TIME_FORMAT,
  PRECISE_DATE_TIME_FORMAT,
} from '../../../utils/date.util';
import { formatMoney, formatNumber, formatPercent } from '../../../utils/money.util';
import { getByPath } from '../../../utils/object.util';
import { PfPaginationComponent } from '../../navigation-components/pf-pagination/pf-pagination.component';
import { PfBadgeComponent } from '../../ui-components/pf-badge/pf-badge.component';
import { BadgeTone } from '../../ui-components/pf-badge/pf-badge.mapping';
import { PfCopyButtonComponent } from '../../ui-components/pf-copy-button/pf-copy-button.component';
import { PfEmptyStateComponent } from '../../ui-components/pf-empty-state/pf-empty-state.component';
import { PfIconComponent, IconName } from '../../ui-components/pf-icon/pf-icon.component';
import { PfSpinnerComponent } from '../../ui-components/pf-spinner/pf-spinner.component';
import { PfTableCellDirective, PfTableExpandDirective } from './pf-table.directives';
import { PfTableAction, PfTableActionEvent, PfTableColumn } from './pf-table.model';

const SKELETON_ROWS = [1, 2, 3, 4, 5];

/**
 * Data table of every list page.
 *
 *   <pf-table
 *     [columns]="columns" [data]="payments()" [actions]="actions" [loading]="loading()"
 *     [pagination]="pagination()" [sort]="query().sort" [rowClickable]="true"
 *     emptyMessage="No payments match these filters"
 *     (actionClicked)="onAction($event)" (rowSelected)="open($event)"
 *     (pageChange)="onPage($event)" (sortChange)="onSort($event)">
 *   </pf-table>
 *
 * Column types: text, badge, date, money, number, percent, code, action (pf-table.model.ts).
 * Custom cells: `<ng-template pfTableCell="key">`; expandable rows: `[expandable]="true"` +
 * `<ng-template pfTableExpand>`. While `loading` the table shows skeleton rows (first load)
 * or a spinner over the current rows (reload).
 */
@Component({
  selector: 'pf-table',
  standalone: true,
  imports: [
    NgTemplateOutlet,
    RouterLink,
    PfBadgeComponent,
    PfCopyButtonComponent,
    PfEmptyStateComponent,
    PfIconComponent,
    PfPaginationComponent,
    PfSpinnerComponent,
  ],
  templateUrl: './pf-table.component.html',
  styleUrls: ['./pf-table.component.scss'],
})
export class PfTableComponent<T extends object> {
  readonly columns = input.required<readonly PfTableColumn<T>[]>();
  readonly data = input<readonly T[] | null>([]);
  readonly actions = input<readonly PfTableAction<T>[]>([]);
  readonly loading = input<boolean>(false);
  /** Path of the unique row key (default `id`). */
  readonly rowKey = input<string>('id');
  readonly emptyMessage = input<string>('No records found');
  readonly emptyDescription = input<string>('');
  readonly emptyIcon = input<IconName>('inbox');
  /** Rows are clickable and emit `rowSelected` (also on Enter). */
  readonly rowClickable = input<boolean>(false);
  /** Key of the row to highlight (e.g. the one open in a drawer). */
  readonly activeRowKey = input<string | number | null>(null);
  readonly expandable = input<boolean>(false);
  /** Current sort (`-createdAt`); drives the header indicators. */
  readonly sort = input<string | null | undefined>(null);
  readonly pagination = input<Pagination | null | undefined>(null);
  readonly pageSizeOptions = input<readonly number[]>(PAGE_SIZE_OPTIONS);
  /** Up to this many visible actions are shown as inline buttons; more become a menu. */
  readonly inlineActionLimit = input<number>(2);
  readonly dense = input<boolean>(false);
  /** Accessible name of the table. */
  readonly caption = input<string>('');

  readonly actionClicked = output<PfTableActionEvent<T>>();
  readonly rowSelected = output<T>();
  readonly pageChange = output<PageChangeEvent>();
  readonly sortChange = output<string>();

  private readonly cellTemplates = contentChildren(PfTableCellDirective);
  protected readonly expandTemplate = contentChild(PfTableExpandDirective);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  protected readonly skeletonRows = SKELETON_ROWS;
  protected readonly rows = computed<readonly T[]>(() => this.data() ?? []);
  protected readonly templates = computed(() => {
    const map = new Map<string, PfTableCellDirective>();
    for (const directive of this.cellTemplates()) {
      map.set(directive.key(), directive);
    }
    return map;
  });
  protected readonly hasActionColumn = computed(() =>
    this.columns().some((column) => column.type === 'action'),
  );
  protected readonly appendActions = computed(
    () => this.actions().length > 0 && !this.hasActionColumn(),
  );
  protected readonly columnCount = computed(
    () => this.columns().length + (this.expandable() ? 1 : 0) + (this.appendActions() ? 1 : 0),
  );
  protected readonly skeletonCells = computed(() =>
    Array.from({ length: this.columnCount() }, (_, index) => index),
  );
  protected readonly sortField = computed(() => (this.sort() ?? '').replace(/^-/, ''));
  protected readonly sortDescending = computed(() => (this.sort() ?? '').startsWith('-'));

  private readonly expanded = signal<ReadonlySet<string>>(new Set());
  protected readonly openMenu = signal<string | null>(null);

  protected keyOf(row: T, index: number): string {
    const key = getByPath(row, this.rowKey());
    return key === undefined || key === null ? `row-${index}` : String(key);
  }

  protected value(row: T, column: PfTableColumn<T>): unknown {
    return getByPath(row, column.key);
  }

  protected text(row: T, column: PfTableColumn<T>): string {
    if (column.format) {
      return column.format(row);
    }
    const value = this.value(row, column);
    const empty = column.emptyText ?? '-';
    if (value === null || value === undefined || value === '') {
      return empty;
    }
    switch (column.type) {
      case 'money': {
        const currency =
          (getByPath(row, column.currencyKey ?? 'currency') as string | undefined) ??
          column.currency ??
          'INR';
        return typeof value === 'number' ? formatMoney(value, currency, empty) : empty;
      }
      case 'number':
        return typeof value === 'number' ? formatNumber(value, empty) : String(value);
      case 'percent':
        return typeof value === 'number' ? formatPercent(value, 1, empty) : String(value);
      case 'date':
        return this.formatDate(value, column.dateFormat ?? 'datetime', empty);
      default:
        return Array.isArray(value) ? value.join(', ') : String(value);
    }
  }

  protected subText(row: T, column: PfTableColumn<T>): string {
    if (!column.subKey) {
      return '';
    }
    const value = getByPath(row, column.subKey);
    return value === null || value === undefined ? '' : String(value);
  }

  protected linkOf(row: T, column: PfTableColumn<T>): string | readonly (string | number)[] | null {
    return column.link ? column.link(row) : null;
  }

  protected badgeStatus(row: T, column: PfTableColumn<T>): string | null {
    const value = this.value(row, column);
    return value === null || value === undefined ? null : String(value);
  }

  protected badgeTone(row: T, column: PfTableColumn<T>): BadgeTone | null {
    const status = this.badgeStatus(row, column);
    return status !== null ? (column.badgeMapping?.[status] ?? null) : null;
  }

  protected copyValue(row: T, column: PfTableColumn<T>): string | null {
    const value = this.value(row, column);
    return value === null || value === undefined ? null : String(value);
  }

  protected isMono(column: PfTableColumn<T>): boolean {
    return column.mono ?? column.type === 'code';
  }

  protected alignOf(column: PfTableColumn<T>): string {
    if (column.align) {
      return column.align;
    }
    return column.type === 'money' || column.type === 'number' || column.type === 'percent'
      ? 'right'
      : 'left';
  }

  protected visibleActions(row: T): PfTableAction<T>[] {
    return this.actions().filter((action) => !action.hidden?.(row));
  }

  protected isActionDisabled(action: PfTableAction<T>, row: T): boolean {
    return action.disabled?.(row) ?? false;
  }

  protected runAction(event: Event, action: PfTableAction<T>, row: T): void {
    event.stopPropagation();
    this.openMenu.set(null);
    if (!this.isActionDisabled(action, row)) {
      this.actionClicked.emit({ action: action.id, row });
    }
  }

  protected toggleMenu(event: Event, key: string): void {
    event.stopPropagation();
    this.openMenu.update((current) => (current === key ? null : key));
  }

  protected isExpanded(key: string): boolean {
    return this.expanded().has(key);
  }

  protected toggleExpanded(event: Event, key: string): void {
    event.stopPropagation();
    const next = new Set(this.expanded());
    if (next.has(key)) {
      next.delete(key);
    } else {
      next.add(key);
    }
    this.expanded.set(next);
  }

  protected selectRow(row: T): void {
    if (this.rowClickable()) {
      this.rowSelected.emit(row);
    }
  }

  protected onRowKeydown(event: KeyboardEvent, row: T): void {
    if (this.rowClickable() && event.key === 'Enter' && event.target === event.currentTarget) {
      event.preventDefault();
      this.rowSelected.emit(row);
    }
  }

  protected toggleSort(column: PfTableColumn<T>): void {
    if (!column.sortable) {
      return;
    }
    const field = column.sortKey ?? column.key;
    const next = this.sortField() === field && this.sortDescending() ? field : `-${field}`;
    this.sortChange.emit(next);
  }

  protected sortState(column: PfTableColumn<T>): 'ascending' | 'descending' | 'none' {
    const field = column.sortKey ?? column.key;
    if (!column.sortable || this.sortField() !== field) {
      return 'none';
    }
    return this.sortDescending() ? 'descending' : 'ascending';
  }

  @HostListener('document:click', ['$event'])
  protected closeMenuOnOutsideClick(event: MouseEvent): void {
    if (this.openMenu() !== null && !this.host.nativeElement.contains(event.target as Node)) {
      this.openMenu.set(null);
    }
  }

  @HostListener('keydown.escape')
  protected closeMenu(): void {
    this.openMenu.set(null);
  }

  private formatDate(value: unknown, format: string, empty: string): string {
    if (typeof value !== 'string' && typeof value !== 'number' && !(value instanceof Date)) {
      return empty;
    }
    switch (format) {
      case 'relative':
        return formatRelativeTime(value, new Date(), empty);
      case 'date':
        return formatDateTime(value, DEFAULT_DATE_FORMAT, empty);
      case 'precise':
        return formatDateTime(value, PRECISE_DATE_TIME_FORMAT, empty);
      case 'datetime':
        return formatDateTime(value, DEFAULT_DATE_TIME_FORMAT, empty);
      default:
        return formatDateTime(value, format, empty);
    }
  }
}
