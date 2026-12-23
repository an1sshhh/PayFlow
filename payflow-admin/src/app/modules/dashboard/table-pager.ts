import { computed, signal } from '@angular/core';

/** Rows shown inline before "View all", and the step of "show more". */
export const TABLE_LIMIT = 6;
export const TABLE_PAGE = 6;

/**
 * Search plus "top N, then more" state of one dashboard table. Signal based, so the
 * inline table and the "View all" popup read the same state.
 *
 *   readonly failures = new TablePager<FailureRow>((row, q) => row.reason.toUpperCase().includes(q));
 *   failures.set(rows);            // new data: search and paging reset
 *   failures.visible()             // top rows (inline)
 *   failures.filtered()            // every row matching the search (popup)
 */
export class TablePager<T> {
  private readonly source = signal<readonly T[]>([]);
  private readonly shown = signal(TABLE_LIMIT);
  readonly search = signal('');

  /** Every row, unfiltered. */
  readonly rows = this.source.asReadonly();

  readonly filtered = computed<readonly T[]>(() => {
    const query = this.search().trim().toUpperCase();
    const rows = this.source();
    return query ? rows.filter((row) => this.match(row, query)) : rows;
  });

  /** Searching shows at least a full page of matches straight away. */
  private readonly visibleCount = computed(() =>
    this.search().trim() ? Math.max(this.shown(), this.page) : this.shown(),
  );

  readonly visible = computed<readonly T[]>(() => this.filtered().slice(0, this.visibleCount()));
  readonly hidden = computed(() => Math.max(this.filtered().length - this.visibleCount(), 0));
  readonly expanded = computed(() => this.shown() > this.limit);
  /** The search box is offered once there are more rows than the inline limit. */
  readonly searchable = computed(() => this.source().length > this.limit);

  constructor(
    /** `query` is trimmed and upper-cased. */
    private readonly match: (row: T, query: string) => boolean,
    readonly limit = TABLE_LIMIT,
    readonly page = TABLE_PAGE,
  ) {
    this.shown.set(limit);
  }

  /** New data: reset search and paging. */
  set(rows: readonly T[]): void {
    this.source.set(rows);
    this.search.set('');
    this.shown.set(this.limit);
  }

  setSearch(value: string): void {
    this.search.set(value ?? '');
  }

  more(): void {
    this.shown.set(this.visibleCount() + this.page);
  }

  all(): void {
    this.shown.set(this.filtered().length);
  }

  collapse(): void {
    this.shown.set(this.limit);
  }
}
