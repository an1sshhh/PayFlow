import { ChangeDetectionStrategy, Component, computed, input, linkedSignal } from '@angular/core';
import { CommonModule } from '@angular/common';

export interface StatusCurrencyCell {
  currency: string;
  count: number;
  /** Share of this currency's own transactions that ended in this status, 0-100. */
  pctOfCurrency: number;
  /** Already formatted amount in this currency ("AED 12,400"). */
  amountText: string;
}

export interface StatusRow {
  status: string;
  color: string;
  count: number;
  /** Share of all transactions in the range, 0-100 (counts are safe to total across currencies). */
  pct: number;
  /** Currencies that have this status, most transactions first. */
  currencies: StatusCurrencyCell[];
}

/**
 * Transaction status, status-first. The Currency summary table already gives
 * the per-currency view (one row per currency), so this section answers the
 * other question: for each status, how big is it overall and which currencies
 * does it hit hardest. Statuses are a small fixed set; each row previews its
 * top currencies and expands to the full per-currency breakdown.
 */
@Component({
  selector: 'app-dashboard-status-mix',
  standalone: true,
  imports: [CommonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './dashboard-status-mix.component.html',
  styleUrl: './dashboard-status-mix.component.scss',
})
export class DashboardStatusMixComponent {
  readonly rows = input<StatusRow[]>([]);
  readonly loading = input<boolean>(false);
  /** How many currencies each status previews before "+N more". */
  readonly preview = input<number>(3);
  /** Statuses shown before "Show all". */
  readonly limit = input<number>(6);
  /** Currencies shown in an opened status before "Show more". */
  readonly detailLimit = 10;
  readonly detailPage = 25;

  // Reset view state whenever a new data set arrives (filters changed).
  readonly openStatus = linkedSignal<StatusRow[], string | null>({ source: this.rows, computation: () => null });
  readonly search = linkedSignal({ source: this.rows, computation: () => '' });
  readonly shown = linkedSignal({ source: this.rows, computation: () => this.limit() });
  readonly detailShown = linkedSignal({ source: this.openStatus, computation: () => this.detailLimit });

  readonly searching = computed(() => !!this.search().trim());

  /** Search matches a status name ("FAIL") or a currency code ("AED"). A
   * status-name hit keeps the whole row; a currency hit keeps the status but
   * narrows its currencies to the matches. */
  readonly filteredRows = computed<StatusRow[]>(() => {
    const q = this.search().trim().toUpperCase();
    if (!q) return this.rows();
    return this.rows()
      .map(r => r.status.toUpperCase().includes(q)
        ? r
        : { ...r, currencies: r.currencies.filter(c => c.currency.toUpperCase().includes(q)) })
      .filter(r => r.status.toUpperCase().includes(q) || r.currencies.length > 0);
  });

  readonly visibleRows = computed(() =>
    this.searching() ? this.filteredRows() : this.filteredRows().slice(0, this.shown()),
  );
  readonly hiddenCount = computed(() => Math.max(this.filteredRows().length - this.visibleRows().length, 0));

  readonly maxPct = computed(() => Math.max(0, ...this.rows().map(r => r.pct)) || 1);

  toggle(status: string): void {
    this.openStatus.update(cur => (cur === status ? null : status));
  }

  onSearch(value: string): void {
    this.search.set(value);
  }

  showAll(): void {
    this.shown.set(this.filteredRows().length);
  }

  collapse(): void {
    this.shown.set(this.limit());
  }

  detailRows(row: StatusRow): StatusRow['currencies'] {
    return row.currencies.slice(0, this.detailShown());
  }

  showMoreDetail(): void {
    this.detailShown.update(n => n + this.detailPage);
  }

  showAllDetail(row: StatusRow): void {
    this.detailShown.set(row.currencies.length);
  }

  pct(value: number): string {
    return value > 0 && value < 1 ? '<1%' : `${Math.round(value ?? 0)}%`;
  }
}
