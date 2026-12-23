import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';

import {
  PfBadgeComponent,
  PfButtonComponent,
  PfCardComponent,
  PfModalComponent,
  PfSearchBarComponent,
  PfTableCellDirective,
  PfTableColumn,
  PfTableComponent,
} from '../../../../shared/components';
import { humanize } from '../../../../shared/utils';
import { count, emptyHint, emptyTitle, pct, rateBadgeTone } from '../../dashboard-format.util';
import { BinRow } from '../../dashboard.models';
import { TablePager } from '../../table-pager';

/**
 * Card BINs: one row per BIN, network, card type and currency, most transactions first. Top rows
 * inline, searchable (BIN, issuer, network, type, currency), "View all" in a popup.
 */
@Component({
  selector: 'app-dashboard-card-bins',
  standalone: true,
  imports: [
    NgTemplateOutlet,
    PfBadgeComponent,
    PfButtonComponent,
    PfCardComponent,
    PfModalComponent,
    PfSearchBarComponent,
    PfTableCellDirective,
    PfTableComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './dashboard-card-bins.component.html',
  styleUrls: ['./dashboard-card-bins.component.scss'],
})
export class DashboardCardBinsComponent {
  readonly rows = input<BinRow[]>([]);
  readonly statuses = input<string[]>([]);
  readonly loading = input<boolean>(false);
  /** The popup's Export button is enabled (same rule as the section's Export). */
  readonly canExport = input<boolean>(false);
  /** This section's PDF is being generated (spinner on the popup's Export button). */
  readonly exporting = input<boolean>(false);

  /** Export of the popup: the parent downloads the section's PDF. */
  readonly exportSection = output<void>();

  protected readonly count = count;
  protected readonly emptyTitle = emptyTitle;
  protected readonly emptyHint = emptyHint;
  protected readonly pct = pct;
  protected readonly rateBadgeTone = rateBadgeTone;
  protected readonly skeletonRows = [1, 2, 3];
  protected readonly popupOpen = signal(false);

  protected readonly pager = new TablePager<BinRow>((row, query) =>
    [row.bin, row.issuer, row.scheme, row.cardType, row.currency].some((value) =>
      value.toUpperCase().includes(query),
    ),
  );

  protected readonly columns = computed<PfTableColumn<BinRow>[]>(() => [
    { key: 'bin', label: 'BIN', type: 'code' },
    { key: 'issuer', label: 'Issuer / product', emptyText: '—', hideOn: 'mobile' },
    {
      key: 'scheme',
      label: 'Network · type',
      format: (row) => [row.scheme || '—', row.cardType].filter(Boolean).join(' · '),
      hideOn: 'mobile',
    },
    { key: 'currency', label: 'Currency', mono: true },
    { key: 'count', label: 'Transactions', type: 'number' },
    ...this.statuses().map((status): PfTableColumn<BinRow> => ({
      key: `statusCounts.${status}`,
      label: humanize(status),
      align: 'right',
      hideOn: 'tablet',
      format: (row) => count(row.statusCounts[status] ?? 0),
    })),
    { key: 'successRate', label: 'Success', align: 'right' },
    { key: 'amountText', label: 'Amount', align: 'right' },
  ]);

  constructor() {
    effect(() => {
      const rows = this.rows();
      untracked(() => this.pager.set(rows));
    });
  }
}
