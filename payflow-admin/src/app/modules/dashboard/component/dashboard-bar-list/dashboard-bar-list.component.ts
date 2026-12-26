import { ChangeDetectionStrategy, Component, HostListener, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { CommonModule, DOCUMENT } from '@angular/common';

export interface DashboardBarRow {
  /** Primary label — merchant/acquirer/terminal name, status, failure message, BIN, etc. */
  name: string;
  /** Small secondary text next to the name (e.g. currency, or "VISA · CREDIT"). */
  meta?: string;
  /** The one line of inline stats, already formatted: "83% success · 12 captured · 3 failed of 15 · AED 4,200" */
  statLine: string;
  /** 0-100, how full the bar renders. */
  fillPct: number;
  /** Bar/swatch color — semantic (captured=green, failed=red, etc.), passed in by the parent. */
  color: string;
  /** Drill-down key (merchant id, acquirer code); rows without one aren't clickable. */
  id?: string;
}

/**
 * Shared "row + single proportion bar" pattern used by every breakdown
 * section on the dashboard. With production volumes these lists can run to
 * dozens of rows, so only the top `limit` rows render inline; "View all" opens
 * the full, searchable list in a popup rather than growing the page — the same
 * behavior for every section, no per-section special cases.
 */
@Component({
  selector: 'app-dashboard-bar-list',
  standalone: true,
  imports: [CommonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './dashboard-bar-list.component.html',
  styleUrl: './dashboard-bar-list.component.scss',
})
export class DashboardBarListComponent {
  readonly rows = input<DashboardBarRow[]>([]);
  readonly loading = input<boolean>(false);
  readonly emptyMessage = input<string>('No data available for the selected filters.');
  readonly limit = input<number>(6);
  /** Placeholder for the search box, shown once a list outgrows `limit`. */
  readonly searchLabel = input<string>('Search');
  /** Tooltip for clickable rows, e.g. "Filter dashboard by this merchant". */
  readonly drillLabel = input<string>('');

  readonly rowClick = output<DashboardBarRow>();

  readonly search = linkedSignal({ source: this.rows, computation: () => '' });
  /** Rows shown inline before "View all". The full list opens in a popup so a
   * section with dozens of rows never stretches the page. */
  readonly popupTitle = input<string>('All rows');
  readonly popupOpen = signal(false);

  readonly filteredRows = computed(() => {
    const q = this.search().trim().toLowerCase();
    return q
      ? this.rows().filter(r => r.name.toLowerCase().includes(q) || (r.meta ?? '').toLowerCase().includes(q))
      : this.rows();
  });

  readonly searching = computed(() => !!this.search().trim());

  readonly visibleRows = computed(() => this.filteredRows().slice(0, this.limit()));
  readonly hiddenCount = computed(() => Math.max(this.filteredRows().length - this.limit(), 0));

  private readonly doc = inject(DOCUMENT);

  openPopup(): void {
    this.popupOpen.set(true);
    this.doc.body.style.overflow = 'hidden';
  }

  @HostListener('document:keydown.escape')
  closePopup(): void {
    if (!this.popupOpen()) return;
    this.popupOpen.set(false);
    this.doc.body.style.overflow = '';
  }

  onSearch(value: string): void {
    this.search.set(value);
  }

  onRowClick(row: DashboardBarRow): void {
    if (row.id) this.rowClick.emit(row);
  }

}
