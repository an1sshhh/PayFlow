import { Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';
import { finalize } from 'rxjs/operators';

import {
  BadgeTone,
  PfBadgeComponent,
  PfButtonComponent,
  PfChipComponent,
  PfDatePickerComponent,
  PfPageHeaderComponent,
  PfSearchBarComponent,
  PfSelectComponent,
  PfTableAction,
  PfTableActionEvent,
  PfTableCellDirective,
  PfTableColumn,
  PfTableComponent,
} from '../shared/components';
import { ActivityLog, PageChangeEvent, Pagination, SelectOption, UserRole } from '../shared/models';
import { ToasterService, UserService } from '../shared/services';
import { istTodayValue, validateDateRange } from '../shared/utils';
import {
  ACTIVITY_PAGE_SIZE,
  ACTIVITY_PAGE_SIZE_OPTIONS,
  ActivityFilters,
  ActivityListService,
  ActivityStatus,
  EMPTY_ACTIVITY_FILTERS,
  FilterableCategory,
  actionLabel,
  activityCategory,
  activityStatus,
  actorName,
  actorRole,
  buildActivityQuery,
  filterByActorRole,
  merchantLabel,
  resourceLabel,
} from './activity-list.service';
import { categoryTone, statusTone } from './activity-list.tones';
import { ActivityDetailsComponent } from './components/activity-details/activity-details.component';

/** Masters > Activity Logs: read-only audit trail with a field-level "View Details" modal. */
@Component({
  selector: 'app-activity-list',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    ActivityDetailsComponent,
    PfBadgeComponent,
    PfButtonComponent,
    PfChipComponent,
    PfDatePickerComponent,
    PfPageHeaderComponent,
    PfSearchBarComponent,
    PfSelectComponent,
    PfTableCellDirective,
    PfTableComponent,
  ],
  templateUrl: './activity-list.component.html',
  styleUrls: ['./activity-list.component.scss'],
})
export class ActivityListComponent implements OnInit {
  private readonly service = inject(ActivityListService);
  private readonly userService = inject(UserService);
  private readonly toaster = inject(ToasterService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly today = istTodayValue();
  protected readonly pageSizeOptions = ACTIVITY_PAGE_SIZE_OPTIONS;
  protected readonly loading = signal(false);
  protected readonly entries = signal<ActivityLog[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  protected readonly page = signal(1);
  protected readonly limit = signal(ACTIVITY_PAGE_SIZE);
  protected readonly sort = signal('-createdAt');
  /** Set by "Show all activity for this resource" in the details modal. */
  protected readonly resourceId = signal<string | null>(null);

  protected readonly filters = new FormGroup({
    from: new FormControl('', { nonNullable: true }),
    to: new FormControl('', { nonNullable: true }),
    status: new FormControl<ActivityStatus | null>(null),
    category: new FormControl<FilterableCategory | null>(null),
    merchantId: new FormControl<string | null>(null),
    resourceType: new FormControl<string | null>(null),
    actorId: new FormControl<string | null>(null),
    actorRole: new FormControl<UserRole | null>(null),
    q: new FormControl('', { nonNullable: true }),
  });

  protected readonly statusOptions = this.service.statusOptions();
  protected readonly activityTypeOptions = this.service.activityTypeOptions();
  protected readonly moduleOptions = this.service.moduleOptions();
  protected readonly roleOptions = this.service.roleOptions();
  /** Role of the last loaded query (the rows are narrowed to it). */
  protected readonly appliedRole = signal<UserRole | null>(null);
  protected readonly visibleEntries = computed(() =>
    filterByActorRole(this.entries(), this.appliedRole()),
  );
  protected readonly merchantOptions = this.userService.merchantOptions;
  protected readonly creatorOptions = signal<SelectOption[]>([]);

  protected readonly detailsOpen = signal(false);
  protected readonly selected = signal<ActivityLog | null>(null);

  protected readonly columns = computed<PfTableColumn<ActivityLog>[]>(() => {
    const merchants = this.userService.merchants();
    return [
      { key: 'actor.email', label: 'User' },
      { key: 'actor.role', label: 'Role', format: (row) => actorRole(row), hideOn: 'tablet' },
      {
        key: 'merchantId',
        label: 'Merchant',
        format: (row) => merchantLabel(row.merchantId, merchants),
        hideOn: 'tablet',
      },
      {
        key: 'resourceType',
        label: 'Module',
        format: (row) => resourceLabel(row.resourceType),
        hideOn: 'mobile',
      },
      { key: 'action', label: 'Activity type' },
      { key: 'status', label: 'Status', hideOn: 'mobile' },
      {
        key: 'createdAt',
        label: 'Updated on',
        type: 'date',
        sortable: true,
        width: '170px',
      },
      { key: 'actions', label: '', type: 'action', align: 'right' },
    ];
  });

  protected readonly actions: PfTableAction<ActivityLog>[] = [
    { id: 'view', label: 'View changes', icon: 'eye' },
  ];

  protected readonly actorName = actorName;
  protected readonly actionLabel = actionLabel;

  private listSubscription: Subscription | null = null;

  ngOnInit(): void {
    if (!this.userService.merchants().length && !this.userService.merchantsLoading()) {
      this.userService.loadMerchants().pipe(takeUntilDestroyed(this.destroyRef)).subscribe();
    }
    this.service
      .creatorOptions()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((options) => this.creatorOptions.set(options));
    this.load();
  }

  protected load(): void {
    this.listSubscription?.unsubscribe();
    const query = buildActivityQuery(this.currentFilters(), this.page(), this.limit(), this.sort());
    if (!query) {
      // e.g. Status "Failure" with Activity Type "Create": nothing can match.
      this.entries.set([]);
      this.pagination.set(null);
      this.loading.set(false);
      return;
    }
    this.appliedRole.set(this.filters.controls.actorRole.value);
    this.loading.set(true);
    this.listSubscription = this.service
      .list(query)
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (response) => {
          this.entries.set(response.data ?? []);
          this.pagination.set(response.pagination ?? null);
        },
        error: () => {
          this.entries.set([]);
          this.pagination.set(null);
        },
      });
  }

  /** Search button, selects and the debounced description search. */
  protected search(): void {
    this.page.set(1);
    this.load();
  }

  /** The date range applies at once when both ends are set (or both cleared). */
  protected onDateChange(): void {
    const { from, to } = this.filters.getRawValue();
    if (!from && !to) {
      this.search();
      return;
    }
    if (!from || !to) {
      return;
    }
    const error = validateDateRange(from, to);
    if (error) {
      this.toaster.warning(error);
      return;
    }
    this.search();
  }

  protected resetFilters(): void {
    this.filters.reset(
      {
        from: '',
        to: '',
        status: null,
        category: null,
        merchantId: null,
        resourceType: null,
        actorId: null,
        actorRole: null,
        q: '',
      },
      { emitEvent: false },
    );
    this.resourceId.set(null);
    this.sort.set('-createdAt');
    this.limit.set(ACTIVITY_PAGE_SIZE);
    this.search();
  }

  protected clearResource(): void {
    this.resourceId.set(null);
    this.search();
  }

  protected onPage(event: PageChangeEvent): void {
    this.page.set(event.page);
    this.limit.set(event.limit);
    this.load();
  }

  protected onSort(sort: string): void {
    this.sort.set(sort.replace(/^-/, '') === 'createdAt' ? sort : '-createdAt');
    this.search();
  }

  protected onAction(event: PfTableActionEvent<ActivityLog>): void {
    if (event.action === 'view') {
      this.selected.set(event.row);
      this.detailsOpen.set(true);
    }
  }

  /** "Show all activity for this resource": narrow the list to that resource. */
  protected showResource(entry: ActivityLog): void {
    if (!entry.resourceId) {
      return;
    }
    this.filters.controls.resourceType.setValue(entry.resourceType, { emitEvent: false });
    this.resourceId.set(entry.resourceId);
    this.search();
  }

  protected categoryOf(entry: ActivityLog): string {
    return activityCategory(entry.action);
  }

  protected categoryToneOf(entry: ActivityLog): BadgeTone {
    return categoryTone(activityCategory(entry.action));
  }

  protected statusOf(entry: ActivityLog): ActivityStatus {
    return activityStatus(entry.action);
  }

  protected statusToneOf(entry: ActivityLog): BadgeTone {
    return statusTone(activityStatus(entry.action));
  }

  private currentFilters(): ActivityFilters {
    const value = this.filters.getRawValue();
    return {
      ...EMPTY_ACTIVITY_FILTERS,
      ...value,
      resourceId: this.resourceId(),
    };
  }
}
