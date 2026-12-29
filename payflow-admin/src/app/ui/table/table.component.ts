import { BreakpointObserver } from '@angular/cdk/layout';
import { CdkMenu, CdkMenuItem, CdkMenuTrigger } from '@angular/cdk/menu';
import { DatePipe, NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy, ChangeDetectorRef, Component, DestroyRef, DoCheck, ElementRef, LOCALE_ID, Injector, afterNextRender, afterRenderEffect,
  booleanAttribute, computed, inject, input, output, signal, viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { PfChangeComponent } from '../change/change.component';
import { PfIconComponent } from '../icon/icon.component';
import { badgeText, badgeTone } from './badge-tone';
import { ActionOption, ReactiveSet, TableColumn, TableRow } from './table.types';

const PHONE = '(max-width: 767.98px)';
/** Width of the checkbox, expand and leading actions cells. Matches --control-cell in the stylesheet. */
const CONTROL_CELL = 40;
const DEFAULT_COLUMN_WIDTH = 120;
/** Values on the second line of a phone item, unless the page chooses. */
const SUPPORT = 2;
/** The most a page can put there; further columns wait behind the chevron. */
const SUPPORT_MAX = 3;
/** Longer values wrap to a second line instead of stretching the column. */
const LONG_VALUE = 44;
/** More row actions than this go into a menu. */
const INLINE_ACTIONS = 2;

const BLANK = '–';

/**
 * Data table. Under 768 px every row becomes a compact two-line item; set `card` on a column to
 * choose what it shows.
 *
 *   <pf-table [columns]="columns" [data]="rows" [options]="actions" [loading]="loading"
 *     emptyMessage="No merchants found" (actionClicked)="onAction($event)" />
 */
@Component({
  selector: 'pf-table',
  standalone: true,
  imports: [NgTemplateOutlet, PfChangeComponent, PfIconComponent, CdkMenu, CdkMenuItem, CdkMenuTrigger],
  templateUrl: './table.component.html',
  styleUrl: './table.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PfTableComponent implements DoCheck {
  private readonly changes = inject(ChangeDetectorRef);
  private readonly router = inject(Router);
  private readonly dates = new DatePipe(inject(LOCALE_ID));

  readonly columns = input<TableColumn[]>([]);
  readonly expanded_columns = input<TableColumn[]>([]);
  readonly data = input<TableRow[]>([]);
  readonly expandable = input(false);
  /** 'default' lists `row.expandedData`, 'event' shows `row.expandedList` as a small table. */
  readonly expandedType = input<'default' | 'event'>('default');
  readonly onRowClickRoute = input<{ route: string; binding: string[] } | null>(null);
  /** An action that a click anywhere on the row runs, normally the one that opens the detail. */
  readonly rowOption = input<ActionOption | null>(null);
  readonly options = input<ActionOption[]>([]);
  readonly actionsPosition = input<'start' | 'end'>('end');
  /** Pins leading actions. Trailing actions are always pinned. */
  readonly stickyActions = input(false);
  readonly loading = input(false);
  readonly emptyMessage = input('No data available');
  /** One line under the empty message. */
  readonly emptyHint = input('When there are records, they will appear here.');
  readonly showCheckboxes = input(false);
  /** Row key that holds a boolean; adds a switch column. */
  readonly toggleKey = input('');
  readonly toggleLabel = input('Enabled');
  /** Names the table for screen readers. */
  readonly label = input('');
  /** Removes the outline, for a table inside a bordered surface. */
  readonly flush = input(false, { transform: booleanAttribute });

  /** On a phone, puts the first supporting value at the left and the rest at the right, as in "Shop ... 18:42". */
  readonly splitItems = input(false);

  readonly rowSelected = output<{ row: TableRow; selected: boolean }>();
  readonly allRowsSelected = output<{ selected: boolean }>();
  readonly actionClicked = output<any>();
  readonly emitAttribute = output<any>();
  readonly toggleChanged = output<{ row: TableRow; value: boolean }>();

  readonly expandedRows: Set<string | number> = new ReactiveSet();
  /** Ids of the ticked rows. Pages clear this after a bulk action. */
  readonly selectedRows: Set<any> = new ReactiveSet();
  /** Phone items showing the rest of their fields. */
  protected readonly openItems = new ReactiveSet<string | number>();
  private readonly brokenImages = new ReactiveSet<string>();

  /** Phone layout. */
  protected readonly compact = signal(false);
  protected readonly scrollsBefore = signal(false);
  protected readonly scrollsAfter = signal(false);
  private readonly scroller = viewChild<ElementRef<HTMLElement>>('scroller');

  protected readonly blank = BLANK;
  protected readonly badgeTone = badgeTone;
  protected readonly badgeText = badgeText;

  protected readonly hasActions = computed(() => this.options().length > 0);
  protected readonly actionsFirst = computed(() => this.hasActions() && this.actionsPosition() === 'start');
  protected readonly actionsLast = computed(() => this.hasActions() && this.actionsPosition() === 'end');
  protected readonly actionsInMenu = computed(() => this.options().length > INLINE_ACTIONS);
  /** Declared sticky columns need fixed widths, or the pinned cells would not line up. */
  protected readonly fixedLayout = computed(() => !!this.columns()[0]?.sticky);

  protected readonly columnCount = computed(() =>
    this.columns().length + +this.showCheckboxes() + +this.expandable() + +!!this.toggleKey() + +this.hasActions());

  /**
   * Left edge of every pinned cell. When the page pins nothing, the first column is pinned
   * so that a row keeps its name while it scrolls.
   */
  protected readonly pinned = computed(() => {
    const at: Record<string, number> = {};
    let left = 0;
    if (this.showCheckboxes()) { at['#select'] = left; left += CONTROL_CELL; }
    if (this.expandable()) { at['#expand'] = left; left += CONTROL_CELL; }
    if (this.actionsFirst()) {
      if (this.stickyActions()) at['#actions'] = left;
      else return at; // an unpinned cell in between, so nothing after it can stay
      left += this.actionsWidth();
    }
    this.columns().every((column, i) => {
      if (!column.sticky && (i > 0)) return false;
      at[column.key] = left;
      left += parseFloat(column.width ?? '') || DEFAULT_COLUMN_WIDTH;
      return !!column.sticky;
    });
    return at;
  });
  protected readonly lastPinned = computed(() => Object.keys(this.pinned()).pop() ?? null);

  protected readonly opensRow = computed(() => !!this.onRowClickRoute() || !!this.rowOption());
  /** On a phone the item itself runs the row's action, so a lone button for the same thing goes. */
  protected readonly itemHasActions = computed(() => {
    const options = this.options();
    return options.length > 1 || (options.length === 1 && options[0].label !== this.rowOption()?.label);
  });

  /** Room for one or two buttons, or the menu button. */
  protected readonly actionsWidth = computed(() => (this.options().length === 2 ? 88 : 56));

  protected readonly allSelected = computed(() => this.data().length > 0 && this.data().every(r => this.selectedRows.has(r.id)));
  protected readonly someSelected = computed(() => !this.allSelected() && this.data().some(r => this.selectedRows.has(r.id)));
  protected readonly selectedCount = computed(() => this.data().filter(r => this.selectedRows.has(r.id)).length);

  /** As many skeleton rows as there were rows, so the page does not jump on reload. */
  protected readonly skeletonRows = computed(() => Array.from({ length: Math.min(10, this.data().length || 6) }, (_, i) => i));
  protected readonly skeletonColumns = computed(() => (this.columns().length ? this.columns().map(c => c.label) : ['', '', '', '']));

  /** What a phone item shows: title and status, a line of support, and the rest behind a chevron. */
  protected readonly itemLayout = computed(() => {
    const columns = this.columns();
    const plain = (c: TableColumn): boolean => !c.type || c.type === 'text';
    const title = columns.find(c => c.card === 'title') ?? columns.find(plain) ?? columns.find(c => c.type === 'number') ?? columns[0];
    const image = columns.find(c => c.type === 'img' && c !== title);
    const badge = columns.find(c => c.type === 'badge' && !c.card && c !== title);
    const rest = columns.filter(c => c !== title && c !== image && c !== badge);
    let support = rest.filter(c => c.card === 'summary').slice(0, SUPPORT_MAX);
    // Without a status, a figure takes the end of the first line.
    const figure = badge ? undefined : rest.find(c => c.type === 'number' && !c.card);
    if (!support.length) {
      const free = rest.filter(c => c !== figure && !c.card && c.type !== 'badge' && c.type !== 'img');
      const first = [free.find(c => c.type === 'number'), free.find(c => c.type === 'date')];
      const picked = [...new Set([...first, ...free])].filter(c => !!c).slice(0, SUPPORT);
      support = free.filter(c => picked.includes(c));
    }
    // A column with a second line or a change tag is repeated in full, or that part would be lost.
    const details = rest.filter(c => c.descp_key || c.change_key || (c !== figure && !support.includes(c)));
    return { title, image, badge, figure, support, details };
  });

  constructor() {
    const injector = inject(Injector);
    const destroyRef = inject(DestroyRef);
    const breakpoints = inject(BreakpointObserver);

    // After the first render, so that server and browser agree on the initial markup.
    afterNextRender(() => {
      breakpoints.observe(PHONE).pipe(takeUntilDestroyed(destroyRef)).subscribe(s => this.compact.set(s.matches));
    });

    afterRenderEffect({
      read: onCleanup => {
        const element = this.scroller()?.nativeElement;
        this.columns();
        this.data();
        if (!element) return;
        this.measureScroll();
        if (typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(() => this.measureScroll());
        observer.observe(element);
        if (element.firstElementChild) observer.observe(element.firstElementChild);
        onCleanup(() => observer.disconnect());
      },
    }, { injector });
  }

  /** Pages put a switch back by editing the row in place when saving fails; without this it would stay wrong. */
  ngDoCheck(): void {
    const key = this.toggleKey();
    if (!key) return;
    const state = this.data().map(row => +!!row[key]).join('');
    if (state !== this.switchState) this.changes.markForCheck();
    this.switchState = state;
  }
  private switchState = '';

  protected measureScroll(): void {
    const element = this.scroller()?.nativeElement;
    if (!element) return;
    this.scrollsBefore.set(element.scrollLeft > 1);
    this.scrollsAfter.set(element.scrollLeft + element.clientWidth < element.scrollWidth - 1);
  }

  // ---- Values ---------------------------------------------------------------

  /** What a cell shows, or '' when there is nothing to show. */
  protected text(source: Record<string, unknown>, column: TableColumn): string {
    const value = source[column.key];
    if (value === null || value === undefined || value === '') return '';
    return column.type === 'date' ? this.formatDate(value, column.filterFormat) : String(value);
  }

  protected description(row: TableRow, column: TableColumn): string {
    if (!column.descp_key || (column.descp_type && !['text', 'number', 'date'].includes(column.descp_type))) return '';
    const value = this.path(row, column.descp_key);
    if (value === null || value === undefined || value === '') return '';
    return column.descp_type === 'date' ? this.formatDate(value, column.descp_filterFormat) : String(value);
  }

  /** The second line of a phone item. A bare number says nothing by itself, so it keeps its label. */
  protected support(row: TableRow): { label: string; text: string; labelled: boolean }[] {
    const { title, support } = this.itemLayout();
    const note = title ? this.description(row, title) : '';
    const parts = support.map(c => ({ label: c.label, text: this.text(row, c) }));
    return [{ label: title?.label ?? '', text: note }, ...parts].filter(p => p.text).map(p => ({ ...p, labelled: /^[\d.,\s]+%?$/.test(p.text) }));
  }

  protected change(row: TableRow, column: TableColumn): number | string | null {
    return column.change_key ? ((this.path(row, column.change_key) as number | string | undefined) ?? null) : null;
  }

  protected isLong(text: string): boolean {
    return text.length > LONG_VALUE;
  }

  /** Dates arrive from many endpoints; one that cannot be read is shown as it came. */
  private formatDate(value: unknown, format?: string): string {
    try {
      return this.dates.transform(value as string | number | Date, format || 'dd MMM, yyyy') ?? '';
    } catch {
      return String(value);
    }
  }

  private path(row: TableRow, key: string): unknown {
    return key.split('.').reduce<unknown>((at, part) => (at && typeof at === 'object' ? (at as Record<string, unknown>)[part] : undefined), row);
  }

  protected showsImage(url: unknown): url is string {
    return typeof url === 'string' && !!url && !this.brokenImages.has(url);
  }

  protected imageFailed(url: string): void {
    this.brokenImages.add(url);
  }

  /** Names a row in button and checkbox labels. */
  protected rowName(row: TableRow): string {
    const title = this.itemLayout().title;
    return (title && this.text(row, title)) || String(row.id ?? '');
  }

  // ---- Selection ------------------------------------------------------------

  isAllRowsSelected(): boolean {
    return this.allSelected();
  }

  isRowSelected(rowId: string | number): boolean {
    return this.selectedRows.has(rowId);
  }

  onHeaderCheckboxChange(checked: boolean): void {
    if (checked) this.data().forEach(row => this.selectedRows.add(row.id));
    else this.selectedRows.clear();
    this.allRowsSelected.emit({ selected: checked });
  }

  onRowCheckboxChange(row: TableRow, checked: boolean): void {
    if (checked) this.selectedRows.add(row.id);
    else this.selectedRows.delete(row.id);
    this.rowSelected.emit({ row, selected: checked });
  }

  protected tickAll(box: HTMLInputElement): void {
    this.onHeaderCheckboxChange(box.checked);
    box.checked = this.allSelected(); // the page may have changed the selection while handling this
  }

  protected tickRow(row: TableRow, box: HTMLInputElement): void {
    this.onRowCheckboxChange(row, box.checked);
    box.checked = this.isRowSelected(row.id);
  }

  /** The row is updated before the output fires, and pages put it back if saving fails. */
  protected switchRow(row: TableRow, box: HTMLInputElement): void {
    this.onToggleChange(row, box.checked);
    box.checked = !!row[this.toggleKey()];
  }

  onToggleChange(row: TableRow, value: boolean): void {
    if (this.toggleKey()) row[this.toggleKey()] = value;
    this.toggleChanged.emit({ row, value });
  }

  // ---- Rows -----------------------------------------------------------------

  toggleRow(rowId: string | number): void {
    if (!this.expandable()) return;
    if (!this.expandedRows.delete(rowId)) this.expandedRows.add(rowId);
  }

  isRowExpanded(rowId: string | number): boolean {
    return this.expandedRows.has(rowId);
  }

  protected hasDetails(row: TableRow): boolean {
    return this.expandable() && !!(this.expandedType() === 'event' ? row.expandedList : row.expandedData);
  }

  protected isItemOpen(row: TableRow): boolean {
    return this.openItems.has(row.id) || (this.hasDetails(row) && this.isRowExpanded(row.id));
  }

  /** One chevron opens the remaining fields and the row's details together. */
  protected toggleItem(row: TableRow): void {
    const open = this.isItemOpen(row);
    if (open) this.openItems.delete(row.id);
    else this.openItems.add(row.id);
    if (this.hasDetails(row) && this.isRowExpanded(row.id) === open) this.toggleRow(row.id);
  }

  /** Clicks on a control inside the row belong to that control. */
  protected activateRow(event: Event, row: TableRow): void {
    const target = event.target as HTMLElement;
    if (target.closest('button, a, input, label')) return;
    if (event.type === 'keydown') {
      if (target !== event.currentTarget) return;
      event.preventDefault(); // Space would scroll
    } else if (globalThis.getSelection?.()?.type === 'Range') {
      return; // selecting text to copy an ID is not a click
    }
    if (this.opensRow()) this.openRow(row);
    else if (this.hasDetails(row)) this.toggleRow(row.id);
  }

  protected openRow(row: TableRow): void {
    const route = this.onRowClickRoute();
    const option = this.rowOption();
    if (route) this.navigate(route.route, route.binding, row);
    else if (option) this.navigateWithOption(option, row);
  }

  // ---- Actions --------------------------------------------------------------

  protected isDeleteAction(option: ActionOption): boolean {
    return /delete|trash|remove/i.test(option.icon ?? option.label);
  }

  isOptionDisabled(option: ActionOption, row: TableRow): boolean {
    if (typeof option?.disabled !== 'function') return !!option?.disabled;
    try {
      return !!option.disabled(row);
    } catch (e) {
      console.error('Error evaluating disabled function for action option:', e);
      return false;
    }
  }

  navigateWithOption(option: ActionOption, row: TableRow): void {
    if (this.isOptionDisabled(option, row)) return;
    if (option.route) this.navigate(option.route, option.binding, row);
    else this.actionClicked.emit({ option, row });
  }

  addAttribute(row: TableRow): void {
    this.emitAttribute.emit(row);
  }

  /** Replaces each `:key` in the route with the row's value, or with the key when there is none. */
  private navigate(route: string, binding: string[] | undefined, row: TableRow): void {
    const url = (binding ?? []).reduce((at, key) => at.replace(`:${key}`, () => String(this.path(row, key) ?? key)), route);
    this.router.navigate(url.split('/').filter(Boolean));
  }
}
