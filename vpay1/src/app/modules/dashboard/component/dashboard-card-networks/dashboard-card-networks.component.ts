import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';

import {
  PfBadgeComponent,
  PfButtonComponent,
  PfCardComponent,
  PfIconComponent,
  PfProgressBarComponent,
  PfTableCellDirective,
  PfTableColumn,
  PfTableComponent,
} from '../../../../shared/components';
import { DashboardSummaryService } from '../../dashboard-summary.service';
import { humanize } from '../../../../shared/utils';
import { count, countOf, emptyHint, pct, rateBadgeTone } from '../../dashboard-format.util';
import { CardTableRow, CardView } from '../../dashboard.models';

/**
 * Card networks & types: a one-line summary (card transactions, success, card-type split, those
 * without card details), then one row per network that expands to its card types, with the
 * 'All networks' total last. Counts only (networks span currencies).
 */
@Component({
  selector: 'app-dashboard-card-networks',
  standalone: true,
  imports: [
    PfBadgeComponent,
    PfButtonComponent,
    PfCardComponent,
    PfIconComponent,
    PfProgressBarComponent,
    PfTableCellDirective,
    PfTableComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './dashboard-card-networks.component.html',
  styleUrls: ['./dashboard-card-networks.component.scss'],
})
export class DashboardCardNetworksComponent {
  private readonly service = inject(DashboardSummaryService);

  readonly view = input<CardView | null>(null);
  readonly statuses = input<string[]>([]);
  readonly loading = input<boolean>(false);
  /** Transactions without card details (shown in the empty state). */
  readonly noBin = input<number>(0);

  protected readonly count = count;
  protected readonly countOf = countOf;
  protected readonly emptyHint = emptyHint;
  protected readonly pct = pct;
  protected readonly rateBadgeTone = rateBadgeTone;
  protected readonly skeletonRows = [1, 2, 3];
  protected readonly expanded = signal<ReadonlySet<string>>(new Set());

  protected readonly rows = computed<CardTableRow[]>(() => {
    const view = this.view();
    return view ? this.service.cardTableRows(view, this.expanded()) : [];
  });
  protected readonly allExpanded = computed(() => {
    const schemes = this.view()?.schemes ?? [];
    const open = this.expanded();
    return schemes.length > 0 && schemes.every((scheme) => open.has(scheme.name));
  });

  protected readonly columns = computed<PfTableColumn<CardTableRow>[]>(() => [
    { key: 'label', label: 'Network / card type' },
    { key: 'count', label: 'Transactions', type: 'number' },
    { key: 'share', label: 'Share of card transactions' },
    ...this.statuses().map((status): PfTableColumn<CardTableRow> => ({
      key: `statusCounts.${status}`,
      label: humanize(status),
      align: 'right',
      hideOn: 'mobile',
      format: (row) => count(row.statusCounts[status] ?? 0),
    })),
    { key: 'successRate', label: 'Success', align: 'right' },
  ]);

  constructor() {
    effect(() => {
      this.view();
      untracked(() => this.expanded.set(new Set()));
    });
  }

  protected onRow(row: CardTableRow): void {
    if (row.kind !== 'scheme') {
      return;
    }
    const next = new Set(this.expanded());
    if (next.has(row.scheme)) {
      next.delete(row.scheme);
    } else {
      next.add(row.scheme);
    }
    this.expanded.set(next);
  }

  protected toggleAll(): void {
    this.expanded.set(
      this.allExpanded()
        ? new Set()
        : new Set((this.view()?.schemes ?? []).map((scheme) => scheme.name)),
    );
  }
}
