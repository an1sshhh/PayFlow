import { Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subscription, finalize } from 'rxjs';

import {
  PfApiPendingBannerComponent,
  PfButtonComponent,
  PfPageHeaderComponent,
  PfTableComponent,
} from '../shared/components';
import { PageChangeEvent, Pagination } from '../shared/models';
import { ToasterService } from '../shared/services/toaster.service';
import { apiErrorMessage, isApiPending } from '../shared/utils';
import { SchedulerRunRow } from './scheduler-config.models';
import {
  SCHEDULER_COLUMNS,
  SCHEDULER_PAGE_SIZE,
  SCHEDULER_PAGE_SIZE_OPTIONS,
  SchedulerConfigService,
  buildFilterBody,
  toSchedulerRow,
} from './scheduler-config.service';

/** Configurations > Scheduler Configuration: the scheduler's runs, newest first, paged. */
@Component({
  selector: 'app-scheduler-config',
  standalone: true,
  imports: [
    PfApiPendingBannerComponent,
    PfButtonComponent,
    PfPageHeaderComponent,
    PfTableComponent,
  ],
  templateUrl: './scheduler-config.component.html',
  styleUrls: ['./scheduler-config.component.scss'],
})
export class SchedulerConfigComponent implements OnInit {
  private readonly service = inject(SchedulerConfigService);
  private readonly toaster = inject(ToasterService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly columns = SCHEDULER_COLUMNS;
  protected readonly pageSizeOptions = SCHEDULER_PAGE_SIZE_OPTIONS;

  protected readonly loading = signal(false);
  protected readonly apiPending = signal(false);
  protected readonly rows = signal<SchedulerRunRow[]>([]);
  protected readonly total = signal(0);
  protected readonly page = signal(1);
  protected readonly limit = signal(SCHEDULER_PAGE_SIZE);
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

  /** A newer load (refresh, paging) cancels the one in flight, so only the latest answer shows. */
  protected load(): void {
    this.listSubscription?.unsubscribe();
    this.loading.set(true);
    this.listSubscription = this.service
      .list(buildFilterBody(this.page(), this.limit()))
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (page) => {
          this.apiPending.set(false);
          this.rows.set(page.items.map(toSchedulerRow));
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

  protected onPage(event: PageChangeEvent): void {
    this.page.set(event.page);
    this.limit.set(event.limit);
    this.load();
  }
}
