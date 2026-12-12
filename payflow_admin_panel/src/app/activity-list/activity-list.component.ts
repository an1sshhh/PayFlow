import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { finalize } from 'rxjs/operators';

import {
  PfButtonComponent,
  PfChipComponent,
  PfDatePickerComponent,
  PfInputComponent,
  PfJsonViewerComponent,
  PfListViewComponent,
  PfMultiSelectComponent,
  PfNotificationBannerComponent,
  PfPageHeaderComponent,
  PfSearchBarComponent,
  PfSelectComponent,
  PfTableCellDirective,
  PfTableColumn,
  PfTableComponent,
  PfTableExpandDirective,
} from '../shared/components';
import {
  ActivityLog,
  ActivityLogListQuery,
  DEFAULT_PAGE_SIZE,
  PageChangeEvent,
  Pagination,
} from '../shared/models';
import { ApiService, UserService } from '../shared/services';
import { toIsoEndOfDayExclusive, toIsoStartOfDay } from '../shared/utils';
import { ActivityListService, actionLabel } from './activity-list.service';

/** Activity log: filterable record of every change made through the panel and the API. */
@Component({
  selector: 'app-activity-list',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    RouterLink,
    PfButtonComponent,
    PfChipComponent,
    PfDatePickerComponent,
    PfInputComponent,
    PfJsonViewerComponent,
    PfListViewComponent,
    PfMultiSelectComponent,
    PfNotificationBannerComponent,
    PfPageHeaderComponent,
    PfSearchBarComponent,
    PfSelectComponent,
    PfTableCellDirective,
    PfTableComponent,
    PfTableExpandDirective,
  ],
  templateUrl: './activity-list.component.html',
  styleUrls: ['./activity-list.component.scss'],
})
export class ActivityListComponent implements OnInit {
  protected readonly service = inject(ActivityListService);
  private readonly userService = inject(UserService);

  protected readonly allMerchants = this.userService.isAllMerchants;
  protected readonly actionLabel = actionLabel;

  protected readonly loading = signal(false);
  protected readonly loadError = signal<string | null>(null);
  protected readonly entries = signal<ActivityLog[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  protected readonly query = signal<ActivityLogListQuery>({
    page: 1,
    limit: DEFAULT_PAGE_SIZE,
    sort: '-createdAt',
  });
  protected readonly activeFilterCount = computed(() => {
    const query = this.query();
    return [
      query.q,
      query.action?.length ? 'x' : '',
      query.resourceType,
      query.resourceId,
      query.from,
      query.to,
    ].filter(Boolean).length;
  });

  protected readonly actionOptions = this.service.actionOptions();
  protected readonly resourceOptions = this.service.resourceTypeOptions();

  protected readonly filters = new FormGroup({
    q: new FormControl('', { nonNullable: true }),
    action: new FormControl<string[]>([], { nonNullable: true }),
    resourceType: new FormControl<string | null>(null),
    resourceId: new FormControl('', { nonNullable: true }),
    from: new FormControl('', { nonNullable: true }),
    to: new FormControl('', { nonNullable: true }),
  });

  protected readonly columns = computed<PfTableColumn<ActivityLog>[]>(() => [
    { key: 'createdAt', label: 'When', type: 'date', dateFormat: 'precise', sortable: true, width: '170px' },
    { key: 'action', label: 'Action' },
    { key: 'description', label: 'Description', hideOn: 'mobile' },
    { key: 'actor', label: 'By', hideOn: 'mobile' },
    { key: 'resourceType', label: 'Resource', hideOn: 'tablet' },
    ...(this.allMerchants()
      ? [
          {
            key: 'merchantId',
            label: 'Merchant',
            type: 'code',
            emptyText: 'Platform',
            hideOn: 'tablet',
          } as PfTableColumn<ActivityLog>,
        ]
      : []),
  ]);

  ngOnInit(): void {
    this.load();
  }

  protected load(): void {
    this.loading.set(true);
    this.loadError.set(null);
    this.service
      .list(this.query())
      .pipe(finalize(() => this.loading.set(false)))
      .subscribe({
        next: (response) => {
          this.entries.set(response.data);
          this.pagination.set(response.pagination ?? null);
        },
        error: (error: unknown) => {
          this.entries.set([]);
          this.loadError.set(ApiService.toApiError(error).message);
        },
      });
  }

  protected apply(): void {
    const value = this.filters.getRawValue();
    this.query.update((query) => ({
      page: 1,
      limit: query.limit,
      sort: query.sort,
      q: value.q.trim() || undefined,
      action: value.action.length ? value.action : undefined,
      resourceType: value.resourceType ?? undefined,
      resourceId: value.resourceId.trim() || undefined,
      from: toIsoStartOfDay(value.from),
      to: toIsoEndOfDayExclusive(value.to),
    }));
    this.load();
  }

  protected reset(): void {
    this.filters.reset({ q: '', action: [], resourceType: null, resourceId: '', from: '', to: '' });
    this.apply();
  }

  /** Narrow the log to one resource (from the expanded row). */
  protected filterResource(entry: ActivityLog): void {
    if (!entry.resourceId) {
      return;
    }
    this.filters.patchValue({ resourceType: entry.resourceType, resourceId: entry.resourceId });
    this.apply();
  }

  protected onPage(event: PageChangeEvent): void {
    this.query.update((query) => ({ ...query, ...event }));
    this.load();
  }

  protected onSort(sort: string): void {
    this.query.update((query) => ({ ...query, sort, page: 1 }));
    this.load();
  }
}
