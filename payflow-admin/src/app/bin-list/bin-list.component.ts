import { Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { Subscription, finalize } from 'rxjs';

import {
  PfApiPendingBannerComponent,
  PfButtonComponent,
  PfInputComponent,
  PfPageHeaderComponent,
  PfTableComponent,
} from '../shared/components';
import { PageChangeEvent, Pagination } from '../shared/models';
import { ToasterService } from '../shared/services/toaster.service';
import { apiErrorMessage, isApiPending } from '../shared/utils';
import { BinListFilters, BinRow } from './bin-list.models';
import {
  BIN_LIST_COLUMNS,
  BIN_LIST_DEFAULT_SORT,
  BIN_LIST_PAGE_SIZE,
  BIN_LIST_PAGE_SIZE_OPTIONS,
  BinListService,
  EMPTY_BIN_FILTERS,
  buildFilterBody,
} from './bin-list.service';

/**
 * Masters > Bin List: card BINs with their type, brand and bank. Filter by digits, type and
 * brand ("Search" applies them), sort by any column, paginate. Read-only.
 */
@Component({
  selector: 'app-bin-list',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfApiPendingBannerComponent,
    PfButtonComponent,
    PfInputComponent,
    PfPageHeaderComponent,
    PfTableComponent,
  ],
  templateUrl: './bin-list.component.html',
  styleUrls: ['./bin-list.component.scss'],
})
export class BinListComponent implements OnInit {
  private readonly service = inject(BinListService);
  private readonly toaster = inject(ToasterService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly columns = BIN_LIST_COLUMNS;
  protected readonly pageSizeOptions = BIN_LIST_PAGE_SIZE_OPTIONS;

  protected readonly filters = new FormGroup({
    digits: new FormControl(EMPTY_BIN_FILTERS.digits, { nonNullable: true }),
    type: new FormControl(EMPTY_BIN_FILTERS.type, { nonNullable: true }),
    brand: new FormControl(EMPTY_BIN_FILTERS.brand, { nonNullable: true }),
  });

  /** Filters last applied by Search or Reset; paging and sorting reuse them. */
  private readonly applied = signal<BinListFilters>({ ...EMPTY_BIN_FILTERS });

  protected readonly loading = signal(false);
  protected readonly apiPending = signal(false);
  protected readonly rows = signal<BinRow[]>([]);
  protected readonly total = signal(0);
  protected readonly page = signal(1);
  protected readonly limit = signal(BIN_LIST_PAGE_SIZE);
  protected readonly sort = signal(BIN_LIST_DEFAULT_SORT);
  protected readonly pagination = computed<Pagination | null>(() =>
    this.rows().length
      ? {
          currentPage: this.page(),
          limit: this.limit(),
          totalItems: this.total(),
          totalPages: Math.max(1, Math.ceil(this.total() / this.limit())),
        }
      : null,
  );

  private listSubscription: Subscription | null = null;

  ngOnInit(): void {
    this.load();
  }

  protected search(): void {
    this.applied.set(this.filters.getRawValue());
    this.page.set(1);
    this.load();
  }

  protected reset(): void {
    this.filters.reset({ ...EMPTY_BIN_FILTERS });
    this.applied.set({ ...EMPTY_BIN_FILTERS });
    this.page.set(1);
    this.load();
  }

  protected onPage(event: PageChangeEvent): void {
    this.page.set(event.page);
    this.limit.set(event.limit);
    this.load();
  }

  protected onSort(sort: string): void {
    this.sort.set(sort || BIN_LIST_DEFAULT_SORT);
    this.page.set(1);
    this.load();
  }

  private load(): void {
    this.listSubscription?.unsubscribe();
    this.loading.set(true);
    this.listSubscription = this.service
      .list(buildFilterBody(this.applied(), this.page(), this.limit(), this.sort()))
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (page) => {
          this.apiPending.set(false);
          this.rows.set(page.rows);
          this.total.set(page.total);
        },
        error: (error: unknown) => {
          this.rows.set([]);
          this.total.set(0);
          if (isApiPending(error)) {
            this.apiPending.set(true);
            return;
          }
          this.toaster.error(apiErrorMessage(error));
        },
      });
  }
}
