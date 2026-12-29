import { ChangeDetectionStrategy, Component, computed, input, linkedSignal, output } from '@angular/core';
import { PfIconComponent } from '../icon/icon.component';

const PAGE_SIZES = [10, 25, 50, 100];
const GAP = -1;

/**
 * Page and page-size picker. It moves to the chosen page itself, then emits it, so a page
 * only has to pass `currentPage` when it changes the page on its own.
 *
 *   <pf-pagination [currentPage]="page" [pageSize]="size" [total_records]="total" (onPageClick)="load($event)" />
 */
@Component({
  selector: 'pf-pagination',
  standalone: true,
  imports: [PfIconComponent],
  templateUrl: './pagination.component.html',
  styleUrl: './pagination.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PfPaginationComponent {
  readonly pageSize = input(10);
  readonly total_records = input(0);
  readonly currentPage = input(1);
  readonly onPageClick = output<{ page: number; pageSize: number }>();

  /** Working copies: they follow the inputs, and the user's clicks in between. */
  protected readonly page = linkedSignal(() => this.currentPage());
  protected readonly size = linkedSignal(() => this.pageSize());

  protected readonly totalPages = computed(() => {
    const pages = Math.ceil(this.total_records() / this.size());
    return Number.isFinite(pages) ? Math.max(0, pages) : 0;
  });
  protected readonly first = computed(() => (this.page() - 1) * this.size() + 1);
  protected readonly last = computed(() => Math.min(this.page() * this.size(), this.total_records()));

  /** The usual sizes, plus the page's own when it is a different one. */
  protected readonly sizes = computed(() => [...new Set([...PAGE_SIZES, this.pageSize(), this.size()])].filter(n => n > 0).sort((a, b) => a - b));

  /** Up to five pages in full, otherwise two either side of the current one and both ends. */
  protected readonly pages = computed(() => {
    const total = this.totalPages();
    const near = (n: number): boolean => total <= 5 || n === 1 || n === total || Math.abs(n - this.page()) <= 2;
    const from = Math.max(2, Math.min(this.page(), total) - 2);
    const to = Math.min(total - 1, this.page() + 2);
    const middle = total <= 5 ? [2, 3, 4] : Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
    const shown = [...new Set([1, ...middle, total])].filter(n => n >= 1 && n <= total && near(n));
    // Negative keys mark the gaps; they must differ for the template to track them.
    return shown.flatMap((n, i) => (i && n - shown[i - 1] > 1 ? [GAP * n, n] : [n]));
  });

  protected goToPage(page: number): void {
    if (page < 1 || page > this.totalPages() || page === this.page()) return;
    this.page.set(page);
    this.onPageClick.emit({ page, pageSize: this.size() });
  }

  /** A new page size starts again from the first page. */
  protected setSize(value: string): void {
    const size = Number.parseInt(value, 10);
    if (size === this.size()) return;
    this.size.set(size);
    this.page.set(1);
    this.onPageClick.emit({ page: 1, pageSize: size });
  }

  protected format(n: number): string {
    return n.toLocaleString('en-US');
  }
}
