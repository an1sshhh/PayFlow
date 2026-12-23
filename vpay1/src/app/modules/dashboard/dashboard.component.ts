import { DOCUMENT, NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  NgZone,
  afterNextRender,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { Subject, Subscription, catchError, map, merge, of, switchMap } from 'rxjs';

import {
  PfBadgeComponent,
  PfButtonComponent,
  PfCardComponent,
  PfChipComponent,
  PfDatePickerComponent,
  PfEmptyStateComponent,
  PfIconComponent,
  PfApiPendingBannerComponent,
  PfModalComponent,
  PfMultiSelectComponent,
  PfNotificationBannerComponent,
  PfPageHeaderComponent,
  PfProgressBarComponent,
  PfSearchBarComponent,
  PfSelectComponent,
  PfTableCellDirective,
  PfTableColumn,
  PfTableComponent,
  PfValidationMessageComponent,
} from '../../shared/components';
import { Currency, SelectOption } from '../../shared/models';
import { DatePipe } from '../../shared/pipes';
import {
  ApiService,
  GatewayOptionsService,
  ToasterService,
  UserService,
} from '../../shared/services';
import {
  DATE_PRESETS,
  isApiPending,
  DatePresetKey,
  humanize,
  istTodayValue,
  presetRangeValues,
  rangeDays,
} from '../../shared/utils';
import { DashboardCardBinsComponent } from './component/dashboard-card-bins/dashboard-card-bins.component';
import { DashboardCardNetworksComponent } from './component/dashboard-card-networks/dashboard-card-networks.component';
import { DashboardCustomersComponent } from './component/dashboard-customers/dashboard-customers.component';
import {
  DashboardEntitySummaryComponent,
  EntityFilterEvent,
} from './component/dashboard-entity-summary/dashboard-entity-summary.component';
import { DashboardInfoTipComponent } from './component/dashboard-info-tip/dashboard-info-tip.component';
import { DashboardTrendComponent } from './component/dashboard-trend/dashboard-trend.component';
import {
  EXPORT_ALL_TITLE,
  EXPORT_ORDER,
  ExportTable,
  allFileName,
  buildExportTables,
  downloadPdf,
  exportPreamble,
  sectionFileName,
} from './dashboard-export.util';
import {
  count,
  countOf,
  emptyHint,
  emptyTitle,
  pct,
  rangeLabel,
  rateBadgeTone,
} from './dashboard-format.util';
import {
  DashboardSummaryService,
  EMPTY_SUMMARY_FILTERS,
  SUMMARY_EXPORT_ORDER,
  SUMMARY_HELP,
  SUMMARY_TITLES,
} from './dashboard-summary.service';
import {
  AcquirerCurrencyRow,
  AcquirerRow,
  AnySectionId,
  DashboardFilterOptions,
  DashboardSummaryFilters,
  SummarySectionId,
  SummaryState,
  SummaryView,
  AcquirerTableRow,
  CurrencyRow,
  DashboardData,
  DashboardGroupId,
  DashboardRequest,
  DashboardSectionId,
  DashboardView,
  FailureRow,
  Insight,
  PaymentTypeRow,
} from './dashboard.models';
import {
  AcquirerCurrenciesState,
  DASHBOARD_CURRENCY_OPTIONS,
  DashboardService,
  SECTION_HELP,
} from './dashboard.service';
import { TablePager } from './table-pager';

type PopupId = 'currency' | 'acquirer' | 'payment' | 'failure';

const POPUP_TITLES: Record<PopupId, string> = {
  currency: 'Currency summary',
  acquirer: 'Acquirer summary',
  failure: 'Failure funnel',
  payment: 'Payment type',
};

const POPUP_SECTIONS: Record<PopupId, DashboardSectionId> = {
  currency: 'sec-currency',
  acquirer: 'sec-acquirer',
  failure: 'sec-failure',
  payment: 'sec-payment',
};

interface DashboardGroup {
  id: DashboardGroupId;
  label: string;
  sections: readonly AnySectionId[];
}

/** The nav tabs address groups; every section keeps its own id for exports and insights. */
const GROUPS: readonly DashboardGroup[] = [
  { id: 'grp-overview', label: 'Overview', sections: ['sec-insights', 'sec-glance', 'sec-trend'] },
  { id: 'grp-currencies', label: 'Currencies', sections: ['sec-currency'] },
  {
    id: 'grp-acquirers',
    label: 'Merchants & acquirers',
    sections: ['sec-merchant', 'sec-acquirer'],
  },
  { id: 'grp-methods', label: 'Terminals & methods', sections: ['sec-terminal', 'sec-payment'] },
  { id: 'grp-failures', label: 'Failure funnel', sections: ['sec-failure'] },
  { id: 'grp-cards', label: 'Cards', sections: ['sec-scheme', 'sec-bin'] },
  { id: 'grp-customers', label: 'Customers', sections: ['sec-customers'] },
];

const STOP_SCROLL_EVENTS = ['wheel', 'touchstart', 'keydown', 'mousedown'] as const;

interface DashboardFilterForm {
  from: FormControl<string>;
  to: FormControl<string>;
  merchantId: FormControl<string | null>;
  currency: FormControl<Currency>;
  // Narrow the breakdown sections (Merchants, Terminals, Cards, Customers).
  acquirerCodes: FormControl<(string | number)[]>;
  statuses: FormControl<(string | number)[]>;
  paymentTypes: FormControl<(string | number)[]>;
  terminals: FormControl<(string | number)[]>;
}

const NO_FILTER_OPTIONS: DashboardFilterOptions = { terminals: [] };

/**
 * Payin dashboard. Nothing is requested until "Show dashboard"; then the filters (IST date
 * presets, staff merchant, currency) drive every section. Only the latest load lands
 * (switchMap); a reload keeps the previous figures on screen, dimmed.
 */
@Component({
  selector: 'app-dashboard',
  standalone: true,
  imports: [
    DatePipe,
    DashboardCardBinsComponent,
    DashboardCardNetworksComponent,
    DashboardCustomersComponent,
    DashboardEntitySummaryComponent,
    DashboardInfoTipComponent,
    DashboardTrendComponent,
    NgTemplateOutlet,
    PfApiPendingBannerComponent,
    PfBadgeComponent,
    PfButtonComponent,
    PfCardComponent,
    PfChipComponent,
    PfDatePickerComponent,
    PfEmptyStateComponent,
    PfIconComponent,
    PfModalComponent,
    PfMultiSelectComponent,
    PfNotificationBannerComponent,
    PfPageHeaderComponent,
    PfProgressBarComponent,
    PfSearchBarComponent,
    PfSelectComponent,
    PfTableCellDirective,
    PfTableComponent,
    PfValidationMessageComponent,
    ReactiveFormsModule,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './dashboard.component.html',
  styleUrls: ['./dashboard.component.scss'],
})
export class DashboardComponent {
  private readonly service = inject(DashboardService);
  private readonly summaryService = inject(DashboardSummaryService);
  private readonly gatewayOptions = inject(GatewayOptionsService);
  private readonly userService = inject(UserService);
  private readonly toaster = inject(ToasterService);
  private readonly router = inject(Router);
  private readonly zone = inject(NgZone);
  private readonly injector = inject(Injector);
  private readonly document = inject(DOCUMENT);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly presets = DATE_PRESETS;
  protected readonly groups = GROUPS;
  protected readonly help = SECTION_HELP;
  protected readonly summaryHelp = SUMMARY_HELP;
  protected readonly summaryTitles = SUMMARY_TITLES;
  protected readonly statusOptions = this.summaryService.statusOptions();
  protected readonly paymentTypeOptions = this.summaryService.paymentTypeOptions();
  protected readonly acquirerOptions = signal<SelectOption[]>([]);
  private readonly filterOptions = signal<DashboardFilterOptions>(NO_FILTER_OPTIONS);
  protected readonly terminalOptions = computed(() =>
    this.summaryService.terminalOptions(
      this.filterOptions(),
      this.appliedSummaryFilters().terminals,
    ),
  );
  protected readonly currencyOptions = DASHBOARD_CURRENCY_OPTIONS;
  protected readonly skeletonRows = [1, 2, 3];
  protected readonly skeletonTiles = [1, 2, 3, 4, 5, 6, 7];
  protected readonly isStaff = this.userService.isStaff;
  protected readonly merchantOptions = this.userService.merchantOptions;
  protected readonly count = count;
  protected readonly countOf = countOf;
  protected readonly emptyTitle = emptyTitle;
  protected readonly emptyHint = emptyHint;
  protected readonly humanize = humanize;
  protected readonly pct = pct;
  protected readonly rateBadgeTone = rateBadgeTone;

  // ── Filters ─────────────────────────────────────────────────────────────

  protected readonly filters = new FormGroup<DashboardFilterForm>({
    from: new FormControl(presetRangeValues('today').from, { nonNullable: true }),
    to: new FormControl(presetRangeValues('today').to, { nonNullable: true }),
    merchantId: new FormControl<string | null>(
      this.userService.isStaff() ? this.userService.selectedMerchantId() : null,
    ),
    currency: new FormControl<Currency>('INR', { nonNullable: true }),
    acquirerCodes: new FormControl<(string | number)[]>([], { nonNullable: true }),
    statuses: new FormControl<(string | number)[]>([], { nonNullable: true }),
    paymentTypes: new FormControl<(string | number)[]>([], { nonNullable: true }),
    terminals: new FormControl<(string | number)[]>([], { nonNullable: true }),
  });
  protected readonly preset = signal<DatePresetKey>('today');
  protected readonly maxDate = signal(istTodayValue());
  protected readonly rangeError = signal<string | null>(null);

  // ── Load state ──────────────────────────────────────────────────────────

  /** Set by "Show dashboard"; until then the page makes no API call at all. */
  protected readonly started = signal(false);
  protected readonly hasLoaded = signal(false);
  /** First load: skeletons. */
  protected readonly loading = signal(false);
  /** Reload with figures on screen: dimmed, progress bar in the sticky bar. */
  protected readonly refreshing = signal(false);
  protected readonly hasError = signal(false);
  protected readonly view = signal<DashboardView | null>(null);
  /** What the figures on screen were loaded for (range chip, exports, deep links). */
  protected readonly applied = signal<DashboardRequest | null>(null);
  private readonly requested = signal<DashboardRequest | null>(null);
  protected readonly lastUpdated = signal<Date | null>(null);
  /** Which export is running: 'all', or the section id. Drives the spinner on the clicked button. */
  protected readonly exportingId = signal<'all' | DashboardSectionId | SummarySectionId | null>(
    null,
  );
  /** Any export running: one PDF at a time, every export button is disabled meanwhile. */
  protected readonly exporting = computed(() => this.exportingId() !== null);
  private readonly requests = new Subject<DashboardRequest>();

  // ── Breakdown sections (planned summary endpoint) ───────────────────────

  protected readonly summaryState = signal<SummaryState>('idle');
  protected readonly summaryView = signal<SummaryView | null>(null);
  protected readonly summaryError = signal<string | null>(null);
  protected readonly summaryLoading = computed(() => this.summaryState() === 'loading');
  protected readonly summaryPending = computed(() => this.summaryState() === 'pending');
  protected readonly appliedSummaryFilters = signal<DashboardSummaryFilters>(EMPTY_SUMMARY_FILTERS);
  protected readonly activeSummaryFilters = computed(() =>
    this.summaryService.activeFilterCount(this.appliedSummaryFilters()),
  );
  private readonly summaryRequests = new Subject<{
    request: DashboardRequest;
    filters: DashboardSummaryFilters;
  }>();
  private filterOptionsRange: string | null = null;
  private filterOptionsSubscription: Subscription | null = null;
  private readonly summaryExportTables = computed(() => {
    const view = this.summaryView();
    return view ? this.summaryService.exportTables(view) : null;
  });

  // ── Tables ──────────────────────────────────────────────────────────────

  protected readonly currencyPager = new TablePager<CurrencyRow>((row, query) =>
    row.currency.includes(query),
  );
  protected readonly acquirerPager = new TablePager<AcquirerRow>(
    (row, query) =>
      row.name.toUpperCase().includes(query) || row.code.toUpperCase().includes(query),
  );
  protected readonly paymentPager = new TablePager<PaymentTypeRow>((row, query) =>
    row.label.toUpperCase().includes(query),
  );
  protected readonly failurePager = new TablePager<FailureRow>(
    (row, query) =>
      row.reason.toUpperCase().includes(query) || row.code.toUpperCase().includes(query),
  );

  protected readonly expandedAcquirers = signal<ReadonlySet<string>>(new Set());
  private readonly acquirerCurrencies = signal<Map<string, AcquirerCurrencyRow[]> | null>(null);
  private readonly acquirerCurrenciesState = signal<AcquirerCurrenciesState>('idle');
  private acquirerCurrenciesSubscription: Subscription | null = null;

  protected readonly acquirerRowsInline = computed(() =>
    this.service.acquirerTableRows(
      this.acquirerPager.visible(),
      this.expandedAcquirers(),
      this.acquirerCurrencies(),
      this.acquirerCurrenciesState(),
    ),
  );
  protected readonly acquirerRowsFull = computed(() =>
    this.service.acquirerTableRows(
      this.acquirerPager.filtered(),
      this.expandedAcquirers(),
      this.acquirerCurrencies(),
      this.acquirerCurrenciesState(),
    ),
  );
  protected readonly allAcquirersExpanded = computed(() => {
    const rows = this.acquirerPager.filtered();
    const expanded = this.expandedAcquirers();
    return rows.length > 0 && rows.every((row) => expanded.has(row.code));
  });

  protected readonly paymentRowsInline = computed<PaymentTypeRow[]>(() => {
    const footer = this.view()?.payment?.footer;
    return footer ? [...this.paymentPager.visible(), footer] : [];
  });
  protected readonly paymentRowsFull = computed<PaymentTypeRow[]>(() => {
    const footer = this.view()?.payment?.footer;
    return footer ? [...this.paymentPager.filtered(), footer] : [];
  });

  protected readonly currencyColumns: PfTableColumn<CurrencyRow>[] = [
    { key: 'currency', label: 'Currency', mono: true },
    { key: 'total', label: 'Transactions', type: 'number' },
    { key: 'captured', label: 'Captured', type: 'number' },
    { key: 'authorized', label: 'Authorized', type: 'number' },
    { key: 'pending', label: 'Pending', type: 'number' },
    { key: 'failed', label: 'Failed', type: 'number' },
    { key: 'cancelled', label: 'Cancelled', type: 'number' },
    { key: 'successRate', label: 'Success', align: 'right' },
    { key: 'capturedAmount', label: 'Captured amount', type: 'money' },
    { key: 'refundedAmount', label: 'Refund value', type: 'money' },
    { key: 'averageTicket', label: 'Avg ticket', type: 'money' },
    { key: 'netAmount', label: 'Net amount', type: 'money' },
    { key: 'fees', label: 'Fees', type: 'money' },
  ];

  protected readonly acquirerColumns: PfTableColumn<AcquirerTableRow>[] = [
    { key: 'label', label: 'Acquirer / currency' },
    { key: 'payments', label: 'Transactions', type: 'number', emptyText: '' },
    { key: 'share', label: 'Share of all transactions' },
    { key: 'captured', label: 'Captured', type: 'number', emptyText: '' },
    { key: 'failed', label: 'Failed', type: 'number', emptyText: '' },
    { key: 'successRate', label: 'Success', align: 'right' },
    { key: 'capturedAmount', label: 'Captured amount', type: 'money', emptyText: '' },
    { key: 'healthStatus', label: 'Health' },
    { key: 'circuitState', label: 'Circuit' },
    {
      key: 'avgLatencyMs',
      label: 'Avg latency',
      align: 'right',
      format: (row) => (row.avgLatencyMs === null ? '' : `${count(row.avgLatencyMs)} ms`),
    },
    { key: 'open', label: '', align: 'right' },
  ];

  protected readonly paymentColumns: PfTableColumn<PaymentTypeRow>[] = [
    { key: 'label', label: 'Payment type' },
    { key: 'payments', label: 'Transactions', type: 'number' },
    { key: 'share', label: 'Share of all transactions' },
    { key: 'captured', label: 'Captured', type: 'number' },
    { key: 'successRate', label: 'Success', align: 'right' },
    { key: 'capturedAmount', label: 'Captured amount', type: 'money', emptyText: '' },
  ];

  protected readonly failureColumns: PfTableColumn<FailureRow>[] = [
    { key: 'reason', label: 'Reason' },
    { key: 'code', label: 'Code', type: 'code' },
    {
      key: 'currency',
      label: 'Currency',
      mono: true,
      hideOn: 'mobile',
      format: () => this.applied()?.currency ?? '',
    },
    { key: 'count', label: 'Transactions', type: 'number' },
    { key: 'share', label: 'Share of failures' },
  ];

  // ── Popups, focus, navigation ───────────────────────────────────────────

  protected readonly popup = signal<PopupId | null>(null);
  protected readonly popupTitle = computed(() => {
    const id = this.popup();
    return id ? POPUP_TITLES[id] : '';
  });
  protected readonly popupSection = computed<DashboardSectionId | null>(() => {
    const id = this.popup();
    return id ? POPUP_SECTIONS[id] : null;
  });
  protected readonly trendFocus = signal<{ key: string } | null>(null);
  protected readonly activeGroup = signal<DashboardGroupId | null>(null);
  private readonly contextBar = viewChild<ElementRef<HTMLElement>>('contextBar');

  private scrollHost: HTMLElement | null = null;
  private spyFrame = 0;
  private scrollFrame = 0;
  private stopScrollTracking: (() => void) | null = null;
  /** While a tab-click scroll runs, the clicked tab stays active (extended by its scroll events). */
  private navLockUntil = 0;
  private navLockMax = 0;
  private readonly onScroll = (): void => {
    if (Date.now() < this.navLockUntil) {
      this.navLockUntil = Math.min(Date.now() + 200, this.navLockMax);
    }
    if (this.spyFrame) {
      return;
    }
    this.spyFrame = requestAnimationFrame(() => {
      this.spyFrame = 0;
      this.updateActiveGroup();
    });
  };

  // ── Derived ─────────────────────────────────────────────────────────────

  protected readonly isEmpty = computed(
    () => !!this.view()?.empty && !this.loading() && !this.hasError(),
  );
  protected readonly canExport = computed(
    () =>
      !this.loading() &&
      !this.refreshing() &&
      !this.hasError() &&
      !this.exporting() &&
      !!this.view() &&
      !this.isEmpty(),
  );
  private readonly exportTables = computed(() => {
    const view = this.view();
    const request = this.applied();
    if (!view || !request) {
      return null;
    }
    return buildExportTables({
      view,
      request,
      trendNote: this.service.trendNote(view.trend),
      acquirerCurrencies:
        this.acquirerCurrenciesState() === 'ready' ? this.acquirerCurrencies() : null,
    });
  });
  protected readonly rangeText = computed(() => {
    const request = this.applied() ?? this.requested();
    return request ? rangeLabel(request.fromDay, request.toDay) : '';
  });
  protected readonly trendHint = computed(() => {
    const request = this.applied() ?? this.requested();
    if (!request) {
      return '';
    }
    const hourly = rangeDays(request.fromDay, request.toDay) === 1;
    return `${hourly ? 'per hour (IST)' : 'per day (IST)'} · ${request.currency}`;
  });

  constructor() {
    this.requests
      .pipe(
        switchMap((request) => this.service.load(request).pipe(map((data) => ({ request, data })))),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe(({ request, data }) => this.onLoaded(request, data));

    // Breakdown sections: only the latest request lands; a planned endpoint shows its banner.
    this.summaryRequests
      .pipe(
        switchMap(({ request, filters }) =>
          this.summaryService.load(request, filters).pipe(
            map((summary) => ({ summary, error: null as unknown })),
            catchError((error: unknown) => of({ summary: null, error })),
          ),
        ),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe(({ summary, error }) => {
        if (summary) {
          this.summaryView.set(this.summaryService.buildView(summary));
          this.summaryState.set('ready');
          return;
        }
        this.summaryView.set(null);
        if (isApiPending(error)) {
          this.summaryState.set('pending');
          return;
        }
        this.summaryError.set(ApiService.toApiError(error).message);
        this.summaryState.set('error');
      });

    // Editing a date switches the preset to Custom (it then needs Apply).
    merge(this.filters.controls.from.valueChanges, this.filters.controls.to.valueChanges)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.preset.set('custom'));

    this.destroyRef.onDestroy(() => this.teardownScroll());
  }

  // ── Actions ─────────────────────────────────────────────────────────────

  protected showDashboard(): void {
    if (this.started()) {
      return;
    }
    this.started.set(true);
    // Acquirer picker of the breakdown filters (configured acquirers, every role).
    this.gatewayOptions
      .listOrEmpty()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((options) =>
        this.acquirerOptions.set(
          options.map((option) => ({ value: option.code, label: option.name || option.code })),
        ),
      );
    this.load();
  }

  /** A preset chip sets both dates (IST) and, once started, reloads at once. */
  protected setPreset(key: DatePresetKey): void {
    this.preset.set(key);
    this.maxDate.set(istTodayValue());
    if (key === 'custom') {
      return;
    }
    const range = presetRangeValues(key);
    this.filters.patchValue({ from: range.from, to: range.to }, { emitEvent: false });
    if (this.started()) {
      this.load();
    }
  }

  protected apply(): void {
    this.load();
  }

  protected reset(): void {
    this.filters.patchValue(
      {
        merchantId: null,
        currency: 'INR',
        acquirerCodes: [],
        statuses: [],
        paymentTypes: [],
        terminals: [],
      },
      { emitEvent: false },
    );
    this.setPreset('today');
  }

  /** Filter button of a Merchant / Terminal row: the whole dashboard narrows to that merchant. */
  protected onFilterEntity(event: EntityFilterEvent): void {
    if (!this.isStaff()) {
      return;
    }
    this.filters.patchValue({ merchantId: event.merchantId }, { emitEvent: false });
    this.load();
    this.goToSection('grp-overview');
  }

  protected retry(): void {
    this.load();
  }

  private load(): void {
    const value = this.filters.getRawValue();
    const error = this.service.validate(value.from, value.to);
    this.rangeError.set(error);
    if (error) {
      return;
    }
    const merchantId = this.isStaff() ? value.merchantId || null : null;
    const request = this.service.buildRequest({
      fromDay: value.from,
      toDay: value.to,
      currency: value.currency,
      merchantId,
      merchantName: merchantId
        ? (this.merchantOptions().find((option) => option.value === merchantId)?.label ?? null)
        : null,
    });
    if (!request) {
      return;
    }
    const hasData = this.view() !== null;
    this.requested.set(request);
    this.hasError.set(false);
    this.loading.set(!hasData);
    this.refreshing.set(hasData);
    this.requests.next(request);
    this.loadSummary(request, this.summaryService.filtersOf(value));
  }

  private loadSummary(request: DashboardRequest, filters: DashboardSummaryFilters): void {
    this.appliedSummaryFilters.set(filters);
    this.summaryError.set(null);
    this.summaryState.set('loading');
    this.summaryRequests.next({ request, filters });
    // Terminal options belong to a date range: read again when the range moves.
    const range = `${request.fromDay}|${request.toDay}`;
    if (range !== this.filterOptionsRange) {
      this.filterOptionsRange = range;
      this.filterOptionsSubscription?.unsubscribe();
      this.filterOptionsSubscription = this.summaryService
        .filterOptions(request)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (options) => this.filterOptions.set(options),
          error: () => this.filterOptions.set(NO_FILTER_OPTIONS),
        });
    }
  }

  private onLoaded(request: DashboardRequest, data: DashboardData): void {
    const view = this.service.buildView(data, request);
    this.loading.set(false);
    this.refreshing.set(false);
    this.hasLoaded.set(true);
    this.resetAcquirerCurrencies();
    if (view.allFailed) {
      this.view.set(null);
      this.hasError.set(true);
      return;
    }
    this.applied.set(request);
    this.view.set(view);
    this.lastUpdated.set(new Date());
    this.currencyPager.set(view.currencyRows);
    this.acquirerPager.set(view.acquirers);
    this.paymentPager.set(view.payment?.types ?? []);
    this.failurePager.set(view.failures);
    this.trendFocus.set(null);
    afterNextRender(() => this.armScrollSpy(), { injector: this.injector });
  }

  // ── Acquirer rows ───────────────────────────────────────────────────────

  protected onAcquirerRow(row: AcquirerTableRow): void {
    if (row.kind === 'acquirer') {
      this.toggleAcquirer(row.code);
    }
  }

  protected toggleAcquirer(code: string): void {
    const next = new Set(this.expandedAcquirers());
    if (next.has(code)) {
      next.delete(code);
    } else {
      next.add(code);
    }
    this.expandedAcquirers.set(next);
    if (next.size) {
      this.loadAcquirerCurrencies();
    }
  }

  protected toggleAllAcquirers(): void {
    if (this.allAcquirersExpanded()) {
      this.expandedAcquirers.set(new Set());
      return;
    }
    this.expandedAcquirers.set(new Set(this.acquirerPager.filtered().map((row) => row.code)));
    this.loadAcquirerCurrencies();
  }

  /**
   * Filter button of an acquirer row: sets the Acquirer filter to that acquirer and reloads.
   * The filter narrows the breakdown sections only, so the page moves to the first of them.
   */
  protected filterByAcquirer(row: AcquirerTableRow, event: MouseEvent): void {
    event.stopPropagation();
    this.closePopup();
    // While the breakdown endpoint is not served, the merchant section is only a placeholder:
    // show the filter bar instead, where the Acquirer field and the narrowing note changed.
    const summaryLive = !this.summaryPending();
    this.filters.patchValue({ acquirerCodes: [row.code] }, { emitEvent: false });
    this.load();
    if (summaryLive) {
      this.goToSection('sec-merchant');
    } else {
      this.revealFilters();
    }
  }

  private revealFilters(): void {
    const win = this.document.defaultView;
    const reduced = win?.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    this.cancelScroll();
    this.document
      .getElementById('dash-filters')
      ?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
  }

  protected viewAcquirerTransactions(row: AcquirerTableRow, event: MouseEvent): void {
    event.stopPropagation();
    this.openTransactions({ gatewayCode: row.code });
  }

  /** Currency sub-rows: loaded on the first expand of the current result. */
  private loadAcquirerCurrencies(): void {
    const state = this.acquirerCurrenciesState();
    const request = this.applied();
    if (state === 'loading' || state === 'ready' || !request) {
      return;
    }
    this.acquirerCurrenciesState.set('loading');
    this.acquirerCurrenciesSubscription = this.service
      .loadAcquirerCurrencies(request)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (currencies) => {
          this.acquirerCurrencies.set(currencies);
          this.acquirerCurrenciesState.set('ready');
        },
        error: () => this.acquirerCurrenciesState.set('error'),
      });
  }

  private resetAcquirerCurrencies(): void {
    this.acquirerCurrenciesSubscription?.unsubscribe();
    this.acquirerCurrenciesSubscription = null;
    this.expandedAcquirers.set(new Set());
    this.acquirerCurrencies.set(null);
    this.acquirerCurrenciesState.set('idle');
  }

  // ── Drill-down links ────────────────────────────────────────────────────

  protected onPaymentRow(row: PaymentTypeRow): void {
    if (!row.total && row.method) {
      this.openTransactions({ method: row.method });
    }
  }

  protected onFailureRow(): void {
    this.openTransactions({ status: 'FAILED' });
  }

  private openTransactions(params: Record<string, string>): void {
    const request = this.applied();
    void this.router.navigate(['/transactions'], {
      queryParams: { ...params, ...(request ? { from: request.fromDay, to: request.toDay } : {}) },
    });
  }

  // ── Popups ──────────────────────────────────────────────────────────────

  protected openPopup(id: PopupId): void {
    this.popup.set(id);
  }

  protected closePopup(): void {
    this.popup.set(null);
  }

  protected onPopupOpenChange(open: boolean): void {
    if (!open) {
      this.closePopup();
    }
  }

  // ── Export ──────────────────────────────────────────────────────────────

  protected canExportSection(id: DashboardSectionId | null): boolean {
    if (!id || !this.canExport()) {
      return false;
    }
    return (this.exportTables()?.[id].rows.length ?? 0) > 0;
  }

  protected exportSection(id: DashboardSectionId | null): void {
    const tables = this.exportTables();
    const request = this.applied();
    if (!id || !tables || !request || !this.canExportSection(id)) {
      return;
    }
    const table = tables[id];
    void this.runExport(id, table.title, [table], sectionFileName(table, request), request);
  }

  protected exportAll(): void {
    const tables = this.exportTables();
    const request = this.applied();
    if (!tables || !request || !this.canExport()) {
      return;
    }
    const summaryTables = this.summaryExportTables();
    const blocks = [
      ...EXPORT_ORDER.map((id) => tables[id]),
      ...(summaryTables ? SUMMARY_EXPORT_ORDER.map((id) => summaryTables[id]) : []),
    ].filter((table) => table.rows.length > 0);
    void this.runExport('all', EXPORT_ALL_TITLE, blocks, allFileName(request), request);
  }

  protected canExportSummary(id: SummarySectionId): boolean {
    return (
      this.canExport() &&
      this.summaryState() === 'ready' &&
      (this.summaryExportTables()?.[id].rows.length ?? 0) > 0
    );
  }

  protected exportSummarySection(id: SummarySectionId): void {
    const tables = this.summaryExportTables();
    const request = this.applied();
    if (!tables || !request || !this.canExportSummary(id)) {
      return;
    }
    const table = tables[id];
    void this.runExport(id, table.title, [table], sectionFileName(table, request), request);
  }

  private async runExport(
    id: 'all' | DashboardSectionId | SummarySectionId,
    title: string,
    tables: readonly ExportTable[],
    fileName: string,
    request: DashboardRequest,
  ): Promise<void> {
    this.exportingId.set(id);
    try {
      await downloadPdf(title, tables, exportPreamble(request), fileName);
    } catch {
      this.toaster.error('The PDF could not be created. Please try again.');
    } finally {
      this.exportingId.set(null);
    }
  }

  // ── Insights and section navigation ─────────────────────────────────────

  protected openInsight(insight: Insight): void {
    this.goToSection(insight.section, insight.search, insight.focus);
  }

  protected onInsightKey(event: Event, insight: Insight): void {
    event.preventDefault();
    this.openInsight(insight);
  }

  protected goToSection(
    id: AnySectionId | DashboardGroupId,
    search?: string,
    focus?: string,
  ): void {
    if (!this.document.getElementById(id)) {
      return;
    }
    // An insight naming a row narrows the list to it; other jumps clear a leftover search.
    if (id === 'sec-failure') {
      this.failurePager.setSearch(search ?? '');
    }
    if (id === 'sec-trend') {
      this.trendFocus.set(focus ? { key: focus } : null);
    }
    this.activeGroup.set(this.groupOf(id));
    this.navLockUntil = Date.now() + 300;
    this.navLockMax = Date.now() + 3000;
    this.scrollTo(id);
  }

  private groupOf(id: AnySectionId | DashboardGroupId): DashboardGroupId {
    const group = GROUPS.find(
      (item) => item.id === id || (item.sections as readonly string[]).includes(id),
    );
    return group?.id ?? 'grp-overview';
  }

  /** Scroll-spy on the nearest scrolling ancestor, with the window as a permanent fallback. */
  private armScrollSpy(): void {
    const win = this.document.defaultView;
    if (!win) {
      return;
    }
    const host = this.findScrollHost(this.document.getElementById('dash-top'));
    if (host !== this.scrollHost) {
      this.scrollHost?.removeEventListener('scroll', this.onScroll);
      this.scrollHost = host;
      this.zone.runOutsideAngular(() =>
        host?.addEventListener('scroll', this.onScroll, { passive: true }),
      );
    }
    this.zone.runOutsideAngular(() =>
      win.addEventListener('scroll', this.onScroll, { passive: true }),
    );
    this.updateActiveGroup();
  }

  private findScrollHost(element: HTMLElement | null): HTMLElement | null {
    const win = this.document.defaultView;
    let node = element?.parentElement ?? null;
    while (node && win) {
      const overflow = win.getComputedStyle(node).overflowY;
      if (overflow === 'auto' || overflow === 'scroll') {
        return node;
      }
      node = node.parentElement;
    }
    return null;
  }

  /** Bottom edge of the sticky bar: the line sections scroll up to. */
  private stickyLine(): number {
    return (this.contextBar()?.nativeElement.getBoundingClientRect().bottom ?? 0) + 12;
  }

  /**
   * The active tab is the last group whose top has reached the sticky bar; at the very
   * bottom of the page the last group wins (it may never reach the line).
   */
  private updateActiveGroup(): void {
    const win = this.document.defaultView;
    if (!win || Date.now() < this.navLockUntil) {
      return;
    }
    const present = GROUPS.map((group) => this.document.getElementById(group.id)).filter(
      (element): element is HTMLElement => !!element,
    );
    if (!present.length) {
      return;
    }
    const line = this.stickyLine() + 2;
    let active = present[0].id;
    for (const element of present) {
      if (element.getBoundingClientRect().top <= line) {
        active = element.id;
      } else {
        break;
      }
    }
    const host = this.scrollHost;
    const atBottom = host
      ? host.scrollTop + host.clientHeight >= host.scrollHeight - 4
      : win.innerHeight + win.scrollY >= this.document.documentElement.scrollHeight - 4;
    if (atBottom) {
      active = present[present.length - 1].id;
    }
    if (active !== this.activeGroup()) {
      this.zone.run(() => this.activeGroup.set(active as DashboardGroupId));
    }
  }

  /**
   * Glides to a section, aiming at where it is on every frame (tables above it may still
   * change height), and lands just below the sticky bar. Any wheel / touch / key / mouse
   * input hands control back to the user.
   */
  private scrollTo(id: string): void {
    const win = this.document.defaultView;
    const element = this.document.getElementById(id);
    if (!win || !element) {
      return;
    }
    const host = this.scrollHost ?? this.findScrollHost(element);
    const getY = (): number => (host ? host.scrollTop : win.scrollY);
    const setY = (y: number): void => {
      if (host) {
        host.scrollTop = y;
      } else {
        win.scrollTo(0, y);
      }
    };
    const targetY = (): number =>
      Math.max(getY() + element.getBoundingClientRect().top - this.stickyLine(), 0);

    this.cancelScroll();
    const start = getY();
    const reduced = win.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    const duration = reduced ? 0 : Math.min(450, 180 + Math.abs(targetY() - start) / 8);
    const startedAt = performance.now();
    const deadline = startedAt + duration + 1500;
    let settled = 0;
    let interrupted = false;
    const stop = (): void => {
      interrupted = true;
    };
    STOP_SCROLL_EVENTS.forEach((name) => win.addEventListener(name, stop, { passive: true }));
    this.stopScrollTracking = () =>
      STOP_SCROLL_EVENTS.forEach((name) => win.removeEventListener(name, stop));
    this.navLockMax = Date.now() + duration + 2000;

    const frame = (now: number): void => {
      if (interrupted) {
        this.cancelScroll();
        return;
      }
      const target = targetY();
      const progress = duration ? Math.min((now - startedAt) / duration, 1) : 1;
      const eased = 1 - Math.pow(1 - progress, 3);
      setY(start + (target - start) * eased);
      this.navLockUntil = Math.min(Date.now() + 200, this.navLockMax);
      if (progress >= 1) {
        // Hold on the target until it has stayed put for a few frames.
        settled = Math.abs(target - getY()) <= 1 ? settled + 1 : 0;
        if (settled >= 6 || now > deadline) {
          this.cancelScroll();
          return;
        }
      }
      this.scrollFrame = requestAnimationFrame(frame);
    };
    this.zone.runOutsideAngular(() => {
      this.scrollFrame = requestAnimationFrame(frame);
    });
  }

  private cancelScroll(): void {
    if (this.scrollFrame) {
      cancelAnimationFrame(this.scrollFrame);
      this.scrollFrame = 0;
    }
    this.stopScrollTracking?.();
    this.stopScrollTracking = null;
  }

  private teardownScroll(): void {
    this.cancelScroll();
    if (this.spyFrame) {
      cancelAnimationFrame(this.spyFrame);
      this.spyFrame = 0;
    }
    this.scrollHost?.removeEventListener('scroll', this.onScroll);
    this.document.defaultView?.removeEventListener('scroll', this.onScroll);
  }
}
