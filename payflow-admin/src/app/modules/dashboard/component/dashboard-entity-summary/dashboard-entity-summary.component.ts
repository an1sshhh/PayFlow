import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';

import {
  PfBadgeComponent,
  PfButtonComponent,
  PfCardComponent,
  PfIconComponent,
  PfModalComponent,
  PfProgressBarComponent,
  PfSearchBarComponent,
  PfTableCellDirective,
  PfTableColumn,
  PfTableComponent,
} from '../../../../shared/components';
import { DashboardSummaryService } from '../../dashboard-summary.service';
import { humanize } from '../../../../shared/utils';
import { count, emptyHint, emptyTitle, pct, rateBadgeTone } from '../../dashboard-format.util';
import { EntityKind, EntityRow, EntityTableRow, EntityTotals } from '../../dashboard.models';
import { TablePager } from '../../table-pager';

/** What the filter button of a row narrows the dashboard to. */
export interface EntityFilterEvent {
  merchantId: string;
  name: string;
}

/**
 * Merchant summary / Terminal settlement breakdown: entities ranked by transactions with a
 * column per status, success and captured amount. A row expands to its currencies (merchant) or
 * terminals (terminal); the filter button narrows the whole dashboard to that merchant. Top rows
 * inline, search, and "View all" in a popup.
 */
@Component({
  selector: 'app-dashboard-entity-summary',
  standalone: true,
  imports: [
    NgTemplateOutlet,
    PfBadgeComponent,
    PfButtonComponent,
    PfCardComponent,
    PfIconComponent,
    PfModalComponent,
    PfProgressBarComponent,
    PfSearchBarComponent,
    PfTableCellDirective,
    PfTableComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './dashboard-entity-summary.component.html',
  styleUrls: ['./dashboard-entity-summary.component.scss'],
})
export class DashboardEntitySummaryComponent {
  private readonly service = inject(DashboardSummaryService);

  readonly kind = input.required<EntityKind>();
  readonly rows = input<EntityRow[]>([]);
  readonly statuses = input<string[]>([]);
  readonly loading = input<boolean>(false);
  /** Popup title ('Merchant summary'). */
  readonly title = input<string>('');
  /** Staff only: the filter button (the dashboard's Merchant filter is staff only). */
  readonly canFilter = input<boolean>(true);
  /** Totals of the whole table (merchants, transactions, captured, overall success). */
  readonly totals = input<EntityTotals | null>(null);
  /** The popup's Export button is enabled (same rule as the section's Export). */
  readonly canExport = input<boolean>(false);
  /** This section's PDF is being generated (spinner on the popup's Export button). */
  readonly exporting = input<boolean>(false);

  readonly filterEntity = output<EntityFilterEvent>();
  /** Export of the popup: the parent downloads the section's PDF. */
  readonly exportSection = output<void>();

  protected readonly count = count;
  protected readonly emptyTitle = emptyTitle;
  protected readonly emptyHint = emptyHint;
  protected readonly pct = pct;
  protected readonly rateBadgeTone = rateBadgeTone;
  protected readonly skeletonRows = [1, 2, 3];

  protected readonly pager = new TablePager<EntityRow>(
    (row, query) =>
      row.name.toUpperCase().includes(query) ||
      row.subRows.some((sub) => sub.label.toUpperCase().includes(query)),
  );
  protected readonly expanded = signal<ReadonlySet<string>>(new Set());
  protected readonly popupOpen = signal(false);

  protected readonly summary = computed<EntityTotals>(() => {
    const totals = this.totals();
    if (totals) {
      return totals;
    }
    const rows = this.pager.rows();
    const total = rows.reduce((sum, row) => sum + row.count, 0);
    const captured = rows.reduce((sum, row) => sum + row.captured, 0);
    return { entities: rows.length, total, captured, successRate: total ? captured / total : 0 };
  });
  protected readonly firstLabel = computed(() =>
    this.kind() === 'terminal' ? 'Merchant / terminal' : 'Merchant / currency',
  );
  protected readonly inlineRows = computed<EntityTableRow[]>(() =>
    this.service.entityTableRows(this.pager.visible(), this.expanded()),
  );
  protected readonly fullRows = computed<EntityTableRow[]>(() =>
    this.service.entityTableRows(this.pager.filtered(), this.expanded()),
  );
  protected readonly allExpanded = computed(() => {
    const rows = this.pager.filtered();
    const open = this.expanded();
    return rows.length > 0 && rows.every((row) => open.has(row.key));
  });

  protected readonly columns = computed<PfTableColumn<EntityTableRow>[]>(() => [
    { key: 'label', label: this.firstLabel() },
    { key: 'count', label: 'Transactions', type: 'number' },
    { key: 'share', label: 'Share of all transactions' },
    ...this.statuses().map((status): PfTableColumn<EntityTableRow> => ({
      key: `statusCounts.${status}`,
      label: humanize(status),
      align: 'right',
      hideOn: 'mobile',
      format: (row) => count(row.statusCounts[status] ?? 0),
    })),
    { key: 'successRate', label: 'Success', align: 'right' },
    { key: 'amountText', label: 'Captured amount', align: 'right' },
    { key: 'filter', label: '', align: 'right' },
  ]);

  constructor() {
    // New data: search, paging and expanded rows start over.
    effect(() => {
      const rows = this.rows();
      untracked(() => {
        this.pager.set(rows);
        this.expanded.set(new Set());
      });
    });
  }

  protected subCountLabel(row: EntityTableRow): string {
    return this.service.subCountLabel(this.kind(), row.subCount);
  }

  protected onRow(row: EntityTableRow): void {
    if (row.kind === 'entity') {
      this.toggle(row.entityKey);
    }
  }

  protected toggle(key: string): void {
    const next = new Set(this.expanded());
    if (next.has(key)) {
      next.delete(key);
    } else {
      next.add(key);
    }
    this.expanded.set(next);
  }

  protected toggleAll(): void {
    this.expanded.set(
      this.allExpanded() ? new Set() : new Set(this.pager.filtered().map((row) => row.key)),
    );
  }

  protected filterBy(row: EntityTableRow, event: MouseEvent): void {
    event.stopPropagation();
    if (row.merchantId) {
      this.popupOpen.set(false);
      this.filterEntity.emit({ merchantId: row.merchantId, name: row.label });
    }
  }
}
