import { NgTemplateOutlet } from '@angular/common';
import {
  Component,
  ElementRef,
  HostListener,
  Injector,
  afterNextRender,
  computed,
  contentChild,
  contentChildren,
  inject,
  input,
  output,
  signal,
  viewChild,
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
import { PfIconComponent, IconName } from '../../ui-components/pf-icon/pf-icon.component';
import { PfSpinnerComponent } from '../../ui-components/pf-spinner/pf-spinner.component';
import { PfTableCellDirective, PfTableExpandDirective } from './pf-table.directives';
import { PfTableAction, PfTableActionEvent, PfTableColumn } from './pf-table.model';

const SKELETON_ROWS = [1, 2, 3, 4, 5];

/** Height of one row-action menu item plus the menu padding (keep in sync with the scss). */
const MENU_ITEM_HEIGHT = 36;
const MENU_PADDING = 10;

let nextTableId = 0;

/** Where the open row-action menu sits, relative to the table container. */
interface MenuPosition {
  top: number | null;
  bottom: number | null;
  right: number;
}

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
 * The table keeps a 640px minimum width and scrolls sideways inside its own frame; small tables
 * that should fit a 390px screen lower it with `[minWidth]="0"` (or `--pf-table-min-width`).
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
  /**
   * Minimum table width before it scrolls sideways inside its frame (number = px). Default
   * 640px; pass 0 for 2-3 column tables that should fit a phone. Same as setting the
   * `--pf-table-min-width` custom property on pf-table or an ancestor.
   */
  readonly minWidth = input<number | string | null>(null);

  readonly actionClicked = output<PfTableActionEvent<T>>();
  readonly rowSelected = output<T>();
  readonly pageChange = output<PageChangeEvent>();
  readonly sortChange = output<string>();

  private readonly cellTemplates = contentChildren(PfTableCellDirective);
  protected readonly expandTemplate = contentChild(PfTableExpandDirective);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly container = viewChild<ElementRef<HTMLElement>>('container');
  private menuTrigger: HTMLElement | null = null;

  /** Prefix of the ids that tie each row-action trigger to its menu. */
  protected readonly menuId = `pf-table-menu-${nextTableId++}`;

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
  /** Left offset of each pinned column (sum of the widths of the pinned columns before it). */
  protected readonly stickyOffsets = computed(() => {
    const offsets = new Map<string, string>();
    let left = 0;
    for (const column of this.columns()) {
      if (column.sticky) {
        offsets.set(column.key, `${left}px`);
        left += Number.parseFloat(column.width ?? '') || 0;
      }
    }
    return offsets;
  });
  /** The last pinned column draws the divider against the scrolling part. */
  protected readonly stickyEdgeKey = computed(
    () => [...this.columns()].reverse().find((column) => column.sticky)?.key ?? null,
  );
  protected readonly skeletonCells = computed(() =>
    Array.from({ length: this.columnCount() }, (_, index) => index),
  );
  protected readonly minWidthStyle = computed(() => {
    const value = this.minWidth();
    if (value === null || value === '') {
      return null;
    }
    return typeof value === 'number' ? `${value}px` : value;
  });
  protected readonly sortField = computed(() => (this.sort() ?? '').replace(/^-/, ''));
  protected readonly sortDescending = computed(() => (this.sort() ?? '').startsWith('-'));

  private readonly expanded = signal<ReadonlySet<string>>(new Set());
  protected readonly openMenu = signal<string | null>(null);
  /** Row of the open action menu (the menu is drawn outside the scrolling area). */
  protected readonly menuRow = signal<T | null>(null);
  protected readonly menuPosition = signal<MenuPosition | null>(null);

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

  protected stickyLeft(column: PfTableColumn<T>): string | null {
    return this.stickyOffsets().get(column.key) ?? null;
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

  protected isActionLoading(action: PfTableAction<T>, row: T): boolean {
    return action.loading?.(row) ?? false;
  }

  protected runAction(event: Event, action: PfTableAction<T>, row: T): void {
    event.stopPropagation();
    this.closeMenu(false);
    if (!this.isActionDisabled(action, row) && !this.isActionLoading(action, row)) {
      this.actionClicked.emit({ action: action.id, row });
    }
  }

  protected toggleMenu(event: Event, key: string, row: T): void {
    event.stopPropagation();
    if (this.openMenu() === key) {
      this.closeMenu(false);
      return;
    }
    const trigger = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    this.menuTrigger = trigger;
    this.menuPosition.set(this.positionMenu(trigger, this.visibleActions(row).length));
    this.menuRow.set(row);
    this.openMenu.set(key);
    // Keyboard users land on the first item; a pointer click keeps focus on the trigger.
    if (event instanceof MouseEvent && event.detail > 0) {
      return;
    }
    afterNextRender(() => this.focusMenuItem(0), { injector: this.injector });
  }

  /** Arrow keys, Home and End move between the items of the open row-action menu. */
  protected onMenuKeydown(event: KeyboardEvent): void {
    const items = this.menuItems();
    if (items.length === 0) {
      return;
    }
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    let next: number | null = null;
    switch (event.key) {
      case 'ArrowDown':
        next = (current + 1) % items.length;
        break;
      case 'ArrowUp':
        next = (current - 1 + items.length) % items.length;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = items.length - 1;
        break;
      case 'Tab':
        this.closeMenu(false);
        return;
    }
    if (next !== null) {
      event.preventDefault();
      items[next].focus();
    }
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
      this.closeMenu(false);
    }
  }

  /** Escape closes only the row menu (not the drawer or modal around the table). */
  @HostListener('keydown.escape', ['$event'])
  protected closeMenuOnEscape(event: Event): void {
    if (this.openMenu() !== null) {
      event.stopPropagation();
      this.closeMenu(true);
    }
  }

  /** The menu is placed against its trigger: scrolling the table sideways closes it. */
  protected onTableScroll(): void {
    if (this.openMenu() !== null) {
      this.closeMenu(false);
    }
  }

  /** A resize (including mobile toolbars showing or hiding) re-anchors the open menu. */
  @HostListener('window:resize')
  protected onResize(): void {
    const row = this.menuRow();
    if (row !== null && this.menuTrigger?.isConnected) {
      this.menuPosition.set(this.positionMenu(this.menuTrigger, this.visibleActions(row).length));
    }
  }

  protected closeMenu(restoreFocus: boolean): void {
    this.openMenu.set(null);
    this.menuRow.set(null);
    this.menuPosition.set(null);
    if (restoreFocus) {
      this.menuTrigger?.focus();
    }
    this.menuTrigger = null;
  }

  /** Opens below the trigger, or above it when the viewport has no room below. */
  private positionMenu(trigger: HTMLElement | null, itemCount: number): MenuPosition {
    const container = this.container()?.nativeElement;
    if (!trigger || !container) {
      return { top: 0, bottom: null, right: 0 };
    }
    const box = container.getBoundingClientRect();
    const anchor = trigger.getBoundingClientRect();
    const height = itemCount * MENU_ITEM_HEIGHT + MENU_PADDING;
    const right = Math.max(0, box.right - anchor.right);
    const roomBelow = window.innerHeight - anchor.bottom;
    if (roomBelow < height + 8 && anchor.top > roomBelow) {
      return { top: null, bottom: box.bottom - anchor.top + 4, right };
    }
    return { top: anchor.bottom - box.top + 4, bottom: null, right };
  }

  private menuItems(): HTMLButtonElement[] {
    return Array.from(
      this.host.nativeElement.querySelectorAll<HTMLButtonElement>(
        '.pf-table__menu-item:not(:disabled)',
      ),
    );
  }

  private focusMenuItem(index: number): void {
    this.menuItems()[index]?.focus();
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
