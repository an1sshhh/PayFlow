import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { Subscription, finalize } from 'rxjs';

import { MENU_PERMISSIONS } from '../../../app.permissions';
import {
  BreadcrumbItem,
  PfBadgeComponent,
  PfButtonComponent,
  PfCardComponent,
  PfEmptyStateComponent,
  PfListViewComponent,
  PfMultiSelectComponent,
  PfNotificationBannerComponent,
  PfPageHeaderComponent,
  PfStatsWidgetComponent,
  PfTab,
  PfTableAction,
  PfTableActionEvent,
  PfTableCellDirective,
  PfTableColumn,
  PfTableComponent,
  PfTableExpandDirective,
  PfTabsComponent,
} from '../../../shared/components';
import {
  DEFAULT_PAGE_SIZE,
  PageChangeEvent,
  Pagination,
  SelectOption,
} from '../../../shared/models/common.model';
import {
  Discrepancy,
  DiscrepancyListQuery,
  DiscrepancySeverity,
  DiscrepancyStatus,
  DiscrepancyType,
  ReconGatewaySummary,
  ReconciliationReport,
} from '../../../shared/models/reconciliation.model';
import { DatePipe } from '../../../shared/pipes';
import { ApiService } from '../../../shared/services/api.service';
import { SimpleAccessService } from '../../../shared/services/simple-access.service';
import { DiscrepancyResolveComponent } from '../discrepancy-resolve/discrepancy-resolve.component';
import {
  DISCREPANCY_TYPE_INFO,
  DiscrepancyComparisonRow,
  RECON_DISPLAY_CURRENCY,
  ReconMatch,
  ReconciliationService,
} from '../../reconciliation.service';

const ALL_TYPES = 'ALL';

/** One reconciliation report: totals, per-gateway figures and discrepancies grouped by type. */
@Component({
  selector: 'app-reconciliation-report',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    RouterLink,
    DatePipe,
    PfBadgeComponent,
    PfButtonComponent,
    PfCardComponent,
    PfEmptyStateComponent,
    PfListViewComponent,
    PfMultiSelectComponent,
    PfNotificationBannerComponent,
    PfPageHeaderComponent,
    PfStatsWidgetComponent,
    PfTableCellDirective,
    PfTableComponent,
    PfTableExpandDirective,
    PfTabsComponent,
    DiscrepancyResolveComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './reconciliation-report.component.html',
  styleUrls: ['./reconciliation-report.component.scss'],
})
export class ReconciliationReportComponent implements OnInit {
  protected readonly service = inject(ReconciliationService);
  private readonly simpleAccess = inject(SimpleAccessService);
  private readonly route = inject(ActivatedRoute);
  private readonly destroyRef = inject(DestroyRef);
  private readonly fb = inject(FormBuilder);

  protected readonly reportId = this.route.snapshot.paramMap.get('reportId') ?? '';
  protected readonly canWrite = computed(() =>
    this.simpleAccess.can(MENU_PERMISSIONS.reconciliation, 'Edit'),
  );
  protected readonly acquirers = signal<SelectOption[]>([]);
  protected readonly currency = RECON_DISPLAY_CURRENCY;

  // Report
  protected readonly loading = signal(true);
  protected readonly report = signal<ReconciliationReport | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly notFound = signal(false);
  private watch: Subscription | null = null;
  private discrepancyRequest: Subscription | null = null;

  protected readonly isActive = computed(() => {
    const report = this.report();
    return report !== null && this.service.isActive(report.status);
  });
  protected readonly totals = computed(() => this.report()?.summary?.totals ?? null);
  protected readonly ledger = computed(() => this.report()?.summary?.ledger ?? null);
  /** The acquirer sync that ran before the comparison (null for a run with sync turned off). */
  protected readonly syncLines = computed(() => {
    const sync = this.report()?.summary?.sync;
    return sync ? this.service.syncLines(sync) : null;
  });
  protected readonly byGateway = computed<ReconGatewaySummary[]>(
    () => this.report()?.summary?.byGateway ?? [],
  );
  protected readonly reportItems = computed(() => {
    const report = this.report();
    return report ? this.service.reportItems(report) : [];
  });
  protected readonly breadcrumbs: BreadcrumbItem[] = [
    { label: 'Reconciliation', link: '/reconcillation' },
    { label: this.reportId },
  ];

  protected readonly gatewayColumns: PfTableColumn<ReconGatewaySummary>[] = [
    {
      key: 'gatewayCode',
      label: 'Acquirer',
      format: (row) =>
        this.service.acquirerNames({ gatewayCodes: [row.gatewayCode] }, this.acquirers()),
    },
    {
      key: 'gatewayTransactions',
      label: 'Acquirer records',
      type: 'number',
      align: 'right',
      hideOn: 'mobile',
    },
    { key: 'matched', label: 'Matched', type: 'number', align: 'right' },
    { key: 'discrepancies', label: 'Discrepancies', type: 'number', align: 'right' },
    {
      key: 'gatewayAmount',
      label: 'Acquirer amount',
      type: 'money',
      currency: RECON_DISPLAY_CURRENCY,
      align: 'right',
      hideOn: 'tablet',
    },
    {
      key: 'internalAmount',
      label: 'PayFlow amount',
      type: 'money',
      currency: RECON_DISPLAY_CURRENCY,
      align: 'right',
      hideOn: 'tablet',
    },
    {
      key: 'differenceAmount',
      label: 'Difference',
      type: 'money',
      currency: RECON_DISPLAY_CURRENCY,
      align: 'right',
    },
  ];

  // Discrepancies
  protected readonly typeTab = signal<string>(ALL_TYPES);
  protected readonly discrepancies = signal<Discrepancy[]>([]);
  protected readonly discrepanciesLoading = signal(false);
  protected readonly discrepanciesPagination = signal<Pagination | null>(null);
  protected readonly discrepanciesError = signal<string | null>(null);
  protected readonly discrepancyQuery = signal<DiscrepancyListQuery>({
    page: 1,
    limit: DEFAULT_PAGE_SIZE,
    sort: '-differenceAmount',
  });
  protected readonly statusOptions = this.service.discrepancyStatusOptions();
  protected readonly severityOptions = this.service.severityOptions();
  protected readonly filters = this.fb.nonNullable.group({
    status: this.fb.nonNullable.control<(string | number)[]>([]),
    severity: this.fb.nonNullable.control<(string | number)[]>([]),
  });

  protected readonly typeTabs = computed<PfTab[]>(() => {
    const byType = this.report()?.summary?.byType;
    const total = this.totals()?.discrepancies ?? null;
    return [
      { id: ALL_TYPES, label: 'All', count: total },
      ...DISCREPANCY_TYPE_INFO.map((info) => ({
        id: info.type,
        label: info.tabLabel ?? info.label,
        count: byType ? (byType[info.type] ?? 0) : null,
        disabled: byType ? (byType[info.type] ?? 0) === 0 : false,
      })),
    ];
  });
  protected readonly activeTypeInfo = computed(() =>
    this.typeTab() === ALL_TYPES ? null : this.service.typeInfo(this.typeTab() as DiscrepancyType),
  );

  protected readonly discrepancyColumns = computed<PfTableColumn<Discrepancy>[]>(() => [
    { key: 'reference', label: 'Record' },
    ...(this.typeTab() === ALL_TYPES
      ? [
          {
            key: 'type',
            label: 'Type',
            format: (row: Discrepancy) => this.service.typeLabel(row.type),
          } satisfies PfTableColumn<Discrepancy>,
        ]
      : []),
    {
      key: 'severity',
      label: 'Severity',
      type: 'badge',
      badgeDomain: 'severity',
      hideOn: 'mobile',
    },
    { key: 'internal', label: 'PayFlow details', hideOn: 'tablet' },
    { key: 'gateway', label: 'Acquirer details', hideOn: 'tablet' },
    { key: 'recon', label: 'Recon status', hideOn: 'mobile' },
    {
      key: 'differenceAmount',
      label: 'Difference',
      type: 'money',
      currency: RECON_DISPLAY_CURRENCY,
      align: 'right',
      sortable: true,
    },
    { key: 'status', label: 'Status', type: 'badge', badgeDomain: 'discrepancy' },
  ]);

  protected readonly discrepancyActions: PfTableAction<Discrepancy>[] = [
    {
      id: 'RESOLVED',
      label: 'Resolve',
      icon: 'check',
      hidden: (row) => !this.canWrite() || row.status === 'RESOLVED',
    },
    {
      id: 'IGNORED',
      label: 'Ignore',
      icon: 'eye-off',
      hidden: (row) => !this.canWrite() || row.status === 'IGNORED',
    },
    {
      id: 'OPEN',
      label: 'Reopen',
      icon: 'refresh',
      hidden: (row) => !this.canWrite() || row.status === 'OPEN',
    },
  ];

  // Update discrepancy modal
  protected readonly resolveOpen = signal(false);
  protected readonly resolving = signal<Discrepancy | null>(null);
  protected readonly resolveStatus = signal<DiscrepancyStatus | null>(null);

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.watch?.unsubscribe();
      this.discrepancyRequest?.unsubscribe();
    });
  }

  ngOnInit(): void {
    this.service
      .acquirerOptions()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((options) => this.acquirers.set(options));
    this.load();
  }

  /** Loads the report and keeps polling while it is queued or running. */
  protected load(): void {
    this.watch?.unsubscribe();
    this.loading.set(true);
    this.loadError.set(null);
    let wasActive = this.isActive();
    let first = true;
    this.watch = this.service
      .watchReport(this.reportId)
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        finalize(() => this.loading.set(false)),
      )
      .subscribe({
        next: (report) => {
          this.report.set(report);
          this.notFound.set(false);
          this.loading.set(false);
          const active = this.service.isActive(report.status);
          // Discrepancies exist once the run completed: load on first view and on completion.
          if (!active && (first || wasActive)) {
            this.loadDiscrepancies();
          }
          wasActive = active;
          first = false;
        },
        error: (error: unknown) => {
          const apiError = ApiService.toApiError(error);
          if (apiError.status === 404) {
            this.notFound.set(true);
            return;
          }
          this.loadError.set(
            apiError.requestId
              ? `${apiError.message} (request ${apiError.requestId})`
              : apiError.message,
          );
        },
      });
  }

  protected selectType(tabId: string): void {
    this.typeTab.set(tabId);
    this.discrepancyQuery.update((query) => ({
      ...query,
      page: 1,
      type: tabId === ALL_TYPES ? undefined : [tabId as DiscrepancyType],
    }));
    this.loadDiscrepancies();
  }

  protected applyFilters(): void {
    const value = this.filters.getRawValue();
    this.discrepancyQuery.update((query) => ({
      ...query,
      page: 1,
      status: value.status.map(String) as DiscrepancyStatus[],
      severity: value.severity.map(String) as DiscrepancySeverity[],
    }));
    this.loadDiscrepancies();
  }

  protected resetFilters(): void {
    this.filters.reset({ status: [], severity: [] });
    this.applyFilters();
  }

  protected onDiscrepancyPage(event: PageChangeEvent): void {
    this.discrepancyQuery.update((query) => ({ ...query, ...event }));
    this.loadDiscrepancies();
  }

  protected onDiscrepancySort(sort: string): void {
    this.discrepancyQuery.update((query) => ({ ...query, sort, page: 1 }));
    this.loadDiscrepancies();
  }

  protected loadDiscrepancies(): void {
    // A newer tab, filter or page replaces the request in flight (no out-of-order rows).
    this.discrepancyRequest?.unsubscribe();
    this.discrepanciesLoading.set(true);
    this.discrepanciesError.set(null);
    this.discrepancyRequest = this.service
      // The page shows a failure in its own banner (with Try again): no toast as well.
      .listDiscrepancies(this.reportId, this.discrepancyQuery(), { skipErrorToast: true })
      .pipe(finalize(() => this.discrepanciesLoading.set(false)))
      .subscribe({
        next: (response) => {
          this.discrepancies.set(response.data);
          this.discrepanciesPagination.set(response.pagination ?? null);
        },
        error: (error: unknown) => {
          this.discrepancies.set([]);
          this.discrepanciesError.set(
            ApiService.toApiError(error).message || 'Could not load the discrepancies',
          );
        },
      });
  }

  protected onDiscrepancyAction(event: PfTableActionEvent<Discrepancy>): void {
    this.resolving.set(event.row);
    this.resolveStatus.set(event.action as DiscrepancyStatus);
    this.resolveOpen.set(true);
  }

  protected onDiscrepancyUpdated(updated: Discrepancy): void {
    this.discrepancies.update((rows) => rows.map((row) => (row.id === updated.id ? updated : row)));
  }

  protected comparison(discrepancy: Discrepancy): DiscrepancyComparisonRow[] {
    return this.service.comparison(discrepancy);
  }

  /** TRUE / FALSE / '-' per field for the 'Recon status' column. */
  protected matches(discrepancy: Discrepancy): { label: string; value: ReconMatch }[] {
    const flags = this.service.matchFlags(discrepancy);
    return [
      { label: 'Amount', value: flags.amount },
      { label: 'Fee', value: flags.fee },
      { label: 'Status', value: flags.status },
    ];
  }

  /** Sentence-case label of a match flag ('TRUE' / 'FALSE' / '-' in the data). */
  protected matchLabel(value: ReconMatch): string {
    return value === 'TRUE' ? 'Match' : value === 'FALSE' ? 'Mismatch' : 'n/a';
  }

  protected matchTone(value: ReconMatch): 'success' | 'warning' | 'neutral' {
    return value === 'TRUE' ? 'success' : value === 'FALSE' ? 'warning' : 'neutral';
  }
}
