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
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { Subject, Subscription, catchError, finalize, interval, map, of, switchMap } from 'rxjs';

import { MENU_PERMISSIONS, PAGE_PERMISSIONS } from '../app.permissions';
import {
  PfApiPendingBannerComponent,
  PfButtonComponent,
  PfChipComponent,
  PfDatePickerComponent,
  PfInputComponent,
  PfModalComponent,
  PfMultiSelectComponent,
  PfMultiSelectValue,
  PfPageHeaderComponent,
  PfTableAction,
  PfTableActionEvent,
  PfTableCellDirective,
  PfTableColumn,
  PfTableComponent,
} from '../shared/components';
import {
  ApiResponse,
  GatewayOption,
  PageChangeEvent,
  Pagination,
  Payment,
  PaymentDetail,
  SelectOption,
} from '../shared/models';
import { SimpleAccessService, ToasterService, UserService } from '../shared/services';
import {
  DATE_PRESETS,
  DatePresetKey,
  downloadFile,
  istTodayValue,
  presetRangeValues,
  apiErrorMessage,
  isApiPending,
} from '../shared/utils';
import { TransactionViewComponent } from './components/transaction-view/transaction-view.component';
import {
  EMPTY_EXTENDED_SEARCH,
  EMPTY_EXTRA_FILTERS,
  ExtendedSearch,
  ExtraTransactionFilters,
  SearchChip,
} from './transactions.models';
import {
  AdvancedChip,
  AdvancedSearch,
  AdvancedSearchKey,
  EMPTY_ADVANCED_SEARCH,
  ListPaging,
  METHOD_OPTIONS,
  PAYMENT_STATUS_OPTIONS,
  TRANSACTIONS_PAGE_SIZE,
  TRANSACTIONS_POLL_MS,
  TRANSACTIONS_SORT,
  TransactionFilters,
  TransactionRow,
  TransactionsService,
  UNAPPLIED_EXPORT_WARNING,
} from './transactions.service';

interface LoadRequest {
  filters: TransactionFilters;
  search: AdvancedSearch;
  extra: ExtraTransactionFilters;
  extended: ExtendedSearch;
  paging: ListPaging;
  silent: boolean;
}

interface LoadResult {
  request: LoadRequest;
  response: ApiResponse<Payment[]> | null;
  /** The planned search endpoint (extra criteria) is not served yet. */
  pending: boolean;
}

/** Text columns cut with an ellipsis; the full value is the cell tooltip. */
const CLIPPED_COLUMNS: readonly string[] = [
  'transactionId',
  'orderId',
  'merchantId',
  'merchantName',
  'email',
  'customerName',
  'acquirerName',
  'acquirerOrderId',
  'failureReason',
  'firstName',
  'lastName',
  'terminalName',
];

/** Clipped columns that hold an ID: shown in the monospace ID style. */
const ID_COLUMNS: ReadonlySet<string> = new Set(['transactionId', 'merchantId', 'acquirerOrderId']);

/**
 * Payments > Transactions. Filters never call the API until 'Search'; the list re-runs silently
 * every 13 s on page 1; 'View' opens the transaction in the 'View transaction' modal.
 */
@Component({
  selector: 'app-transactions',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfApiPendingBannerComponent,
    PfButtonComponent,
    PfChipComponent,
    PfDatePickerComponent,
    PfInputComponent,
    PfModalComponent,
    PfMultiSelectComponent,
    PfPageHeaderComponent,
    PfTableCellDirective,
    PfTableComponent,
    TransactionViewComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './transactions.component.html',
  styleUrls: ['./transactions.component.scss'],
})
export class TransactionsComponent implements OnInit {
  private readonly service = inject(TransactionsService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly fb = inject(FormBuilder);
  private readonly toaster = inject(ToasterService);
  private readonly simpleAccess = inject(SimpleAccessService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly userService = inject(UserService);

  protected readonly presets = DATE_PRESETS;
  protected readonly statusOptions = PAYMENT_STATUS_OPTIONS;
  protected readonly methodOptions = METHOD_OPTIONS;
  protected readonly clippedColumns = CLIPPED_COLUMNS;
  protected readonly maxDate = signal(istTodayValue());

  protected readonly loading = signal(false);
  protected readonly payments = signal<Payment[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  protected readonly paging = signal<ListPaging>({
    page: 1,
    limit: TRANSACTIONS_PAGE_SIZE,
    sort: TRANSACTIONS_SORT,
  });
  protected readonly gateways = signal<GatewayOption[]>([]);
  protected readonly exporting = signal(false);

  /** Preset chip of the filter bar (a chip only fills the dates). */
  protected readonly preset = signal<DatePresetKey>('today');
  /** Filters as of the last Search / Reset: every request is built from these. */
  private readonly applied = signal<TransactionFilters>(this.service.todayFilters());
  protected readonly appliedSearch = signal<AdvancedSearch>({ ...EMPTY_ADVANCED_SEARCH });
  /** Terminal / Merchant as of the last Search (no PayFlow API yet). */
  protected readonly appliedExtra = signal<ExtraTransactionFilters>({ ...EMPTY_EXTRA_FILTERS });
  /** UPI / Phone / Customer Name / Payment Type / X-Client IP (no PayFlow API yet). */
  protected readonly appliedExtended = signal<ExtendedSearch>({ ...EMPTY_EXTENDED_SEARCH });
  /** The planned search endpoint for the extra criteria is not served yet. */
  protected readonly searchPending = signal(false);
  protected readonly terminalOptions = signal<SelectOption[]>([]);
  /** The planned Terminal option endpoint is not served yet. */
  protected readonly optionsPending = signal(false);
  /** A filter changed but Search was not clicked yet. */
  protected readonly hasPendingFilterChanges = signal(false);

  protected readonly searchOpen = signal(false);
  protected readonly viewOpen = signal(false);
  protected readonly viewLoadingId = signal<string | null>(null);
  protected readonly selected = signal<PaymentDetail | null>(null);

  protected readonly canTestPayment = computed(() =>
    this.userService.canWritePage(PAGE_PERMISSIONS.testPayment),
  );
  protected readonly canExport = computed(() =>
    this.simpleAccess.can(MENU_PERMISSIONS.transactions, 'Export'),
  );
  protected readonly isStaff = this.userService.isStaff;
  protected readonly merchantOptions = this.userService.merchantOptions;

  protected readonly gatewayOptions = computed<SelectOption[]>(() =>
    this.gateways().map((gateway) => ({ value: gateway.code, label: gateway.name })),
  );
  protected readonly chips = computed<AdvancedChip[]>(() =>
    this.service.advancedChips(this.appliedSearch()),
  );
  /** Every applied 'Advanced Search' field, PayFlow-served ones first. */
  protected readonly allChips = computed<SearchChip[]>(() => [
    ...this.chips().map((chip) => ({ group: 'advanced' as const, ...chip })),
    ...this.service.extendedChips(this.appliedExtended()),
  ]);

  protected readonly rows = computed<TransactionRow[]>(() => {
    const gateways = this.gateways();
    return this.payments().map((payment) =>
      this.service.toRow(payment, this.merchantName(payment.merchantId), gateways),
    );
  });

  protected readonly columns = computed<PfTableColumn<TransactionRow>[]>(() => {
    const columns: PfTableColumn<TransactionRow>[] = [
      // Status, Transaction ID and Order ID stay visible while the table scrolls sideways.
      {
        key: 'status',
        label: 'Status',
        type: 'badge',
        badgeDomain: 'payment',
        sticky: true,
        width: '150px',
      },
      { key: 'transactionId', label: 'Transaction ID', sticky: true, width: '240px' },
      { key: 'orderId', label: 'Order ID', sticky: true, width: '180px' },
    ];
    if (this.isStaff()) {
      columns.push(
        { key: 'merchantId', label: 'MID' },
        { key: 'merchantName', label: 'Merchant name' },
      );
    }
    columns.push(
      { key: 'email', label: 'Email ID' },
      { key: 'mobile', label: 'Mobile number' },
      { key: 'customerName', label: 'Customer name' },
      { key: 'amount', label: 'Amount', align: 'right' },
      { key: 'acquirerName', label: 'Acquirer name' },
      { key: 'acquirerOrderId', label: 'Acquirer order ID' },
      { key: 'paymentType', label: 'Payment type' },
      { key: 'orderSource', label: 'Order source' },
      { key: 'cardBrand', label: 'Card brand' },
      { key: 'currency', label: 'Currency' },
      { key: 'startDate', label: 'Transaction start date', type: 'date', format: (row) => row.startDate },
      { key: 'failureReason', label: 'Failure reason' },
      { key: 'failureCode', label: 'Failure code' },
      { key: 'failureSource', label: 'Failure source' },
      { key: 'firstName', label: 'First name' },
      { key: 'lastName', label: 'Last name' },
      { key: 'upi', label: 'UPI' },
      { key: 'cardLast4', label: 'Card number' },
      { key: 'terminalName', label: 'Terminal name' },
      { key: 'xClientIp', label: 'X-Client IP' },
    );
    return columns;
  });

  protected readonly actions: PfTableAction<TransactionRow>[] = [
    {
      id: 'view',
      label: 'View',
      icon: 'eye',
      // Spinner on the row whose detail is loading; View on another row switches to that one.
      loading: (row) => this.viewLoadingId() === row.id,
    },
  ];

  protected readonly filters = this.fb.nonNullable.group({
    from: [''],
    to: [''],
    status: this.fb.nonNullable.control<PfMultiSelectValue[]>([]),
    gatewayCode: this.fb.nonNullable.control<PfMultiSelectValue[]>([]),
    method: this.fb.nonNullable.control<PfMultiSelectValue[]>([]),
    terminal: this.fb.nonNullable.control<PfMultiSelectValue[]>([]),
    merchantId: this.fb.nonNullable.control<PfMultiSelectValue[]>([]),
  });

  /** Draft of the 'Advanced Search' modal (starts from the applied search on every opening). */
  protected readonly advanced = this.fb.nonNullable.group({
    transactionId: [''],
    orderId: [''],
    email: [''],
    amount: [''],
    upi: ['', [Validators.maxLength(100)]],
    phone: ['', [Validators.maxLength(20), Validators.pattern(/^[+\d\s-]*$/)]],
    name: ['', [Validators.maxLength(100)]],
    paymentMethod: ['', [Validators.maxLength(50)]],
    xClientIp: ['', [Validators.maxLength(45), Validators.pattern(/^[0-9a-fA-F.:]*$/)]],
  });
  protected readonly phoneErrors = { pattern: 'Digits, spaces, + and - only' };
  protected readonly ipErrors = { pattern: 'Enter an IPv4 or IPv6 address' };

  private readonly loads = new Subject<LoadRequest>();
  private poll: Subscription | null = null;
  private viewRequest: Subscription | null = null;
  private pollRestart: ReturnType<typeof setTimeout> | null = null;
  /** True while the form is patched by code (preset chips, reset), not by the user. */
  private patching = false;

  constructor() {
    // Only the latest request may update the table: switchMap drops the previous one.
    this.loads
      .pipe(
        switchMap((request) => {
          if (!request.silent) {
            this.loading.set(true);
          }
          const query = this.service.buildListQuery(
            request.filters,
            request.search,
            request.paging,
          );
          if (this.service.hasExtendedCriteria(request.extra, request.extended)) {
            // Terminal / Merchant and the extra search fields: planned endpoint.
            const body = this.service.buildSearchRequest(query, request.extra, request.extended);
            return this.service.search(body).pipe(
              map((response): LoadResult => ({ request, response, pending: false })),
              catchError((error: unknown) => {
                const pending = isApiPending(error);
                if (!pending && !request.silent) {
                  this.toaster.error(apiErrorMessage(error));
                }
                return of<LoadResult>({ request, response: null, pending });
              }),
              finalize(() => this.loading.set(false)),
            );
          }
          return this.service.list(query, { skipErrorToast: request.silent }).pipe(
            map((response): LoadResult => ({ request, response, pending: false })),
            catchError(() => of<LoadResult>({ request, response: null, pending: false })),
            finalize(() => this.loading.set(false)),
          );
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((result) => this.onLoaded(result));

    for (const control of [this.filters.controls.from, this.filters.controls.to]) {
      control.valueChanges
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe(() => this.onDateEdited());
    }
    for (const control of [
      this.filters.controls.status,
      this.filters.controls.gatewayCode,
      this.filters.controls.method,
      this.filters.controls.terminal,
      this.filters.controls.merchantId,
    ]) {
      control.valueChanges
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe(() => this.markPending());
    }

    this.destroyRef.onDestroy(() => {
      this.viewRequest?.unsubscribe();
      this.stopPolling();
      this.clearPollRestart();
    });
  }

  ngOnInit(): void {
    this.writeFilters(this.service.filtersFromParams(this.route.snapshot.queryParamMap));
    this.commit();
    this.load(false);
    this.startPolling();

    this.service
      .gateways()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((gateways) => this.gateways.set(gateways));
    this.loadFilterOptions();
  }

  // ── Filter bar ────────────────────────────────────────────────────────────

  /** Preset chips only fill From / To; 'Search' runs the search. */
  protected setPreset(key: DatePresetKey): void {
    this.preset.set(key);
    if (key !== 'custom') {
      this.patching = true;
      this.filters.patchValue(presetRangeValues(key));
      this.patching = false;
    }
    this.hasPendingFilterChanges.set(true);
  }

  protected onSearch(): void {
    const problem = this.service.validateSearch(this.filters.getRawValue(), this.appliedSearch());
    if (problem) {
      this.toaster.error(problem);
      return;
    }
    this.stopPolling();
    this.commit();
    this.resetToFirstPage();
    this.load(false);
    this.schedulePollingRestart(1000);
  }

  protected onReset(): void {
    this.stopPolling();
    this.writeFilters(this.service.todayFilters());
    this.advanced.reset({ ...EMPTY_ADVANCED_SEARCH, ...EMPTY_EXTENDED_SEARCH });
    this.appliedSearch.set({ ...EMPTY_ADVANCED_SEARCH });
    this.appliedExtended.set({ ...EMPTY_EXTENDED_SEARCH });
    this.commit();
    this.resetToFirstPage();
    this.load(false);
    this.schedulePollingRestart(1000);
  }

  /** Enter inside a filter field never runs a search; only the Search buttons do. */
  protected blockEnter(event: Event): void {
    const target = event.target as HTMLElement | null;
    if (target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA') {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  // ── Advanced search ───────────────────────────────────────────────────────

  protected openSearchPopup(): void {
    this.stopPolling();
    this.clearPollRestart();
    this.advanced.reset({ ...this.appliedSearch(), ...this.appliedExtended() });
    this.searchOpen.set(true);
  }

  /** Closing without searching discards the draft. */
  protected closeSearchPopup(): void {
    this.searchOpen.set(false);
    this.advanced.reset({ ...this.appliedSearch(), ...this.appliedExtended() });
    this.startPolling();
  }

  protected onSearchFromPopup(): void {
    if (this.advanced.invalid) {
      this.advanced.markAllAsTouched();
      return;
    }
    const raw = this.advanced.getRawValue();
    const { search, warning } = this.service.resolveAdvancedSearch(raw);
    const problem = this.service.validateSearch(this.filters.getRawValue(), search);
    if (problem) {
      this.toaster.error(problem);
      return;
    }
    if (warning) {
      this.toaster.info(warning);
    }
    this.appliedSearch.set(search);
    this.appliedExtended.set(this.service.resolveExtendedSearch(raw));
    this.commit();
    this.resetToFirstPage();
    this.load(false);
    this.closeSearchPopup();
  }

  /** Drops one advanced filter; unapplied filter-bar edits stay unapplied. */
  protected removeChip(chip: SearchChip): void {
    this.stopPolling();
    if (chip.group === 'extended') {
      this.appliedExtended.update((search) => ({ ...search, [chip.key]: '' }));
    } else {
      this.appliedSearch.update((search) => ({ ...search, [chip.key as AdvancedSearchKey]: '' }));
    }
    this.resetToFirstPage();
    this.load(false);
    this.schedulePollingRestart(1000);
  }

  // ── Table ─────────────────────────────────────────────────────────────────

  protected onPage(event: PageChangeEvent): void {
    this.stopPolling();
    this.paging.update((paging) => ({ ...paging, page: event.page, limit: event.limit }));
    this.load(false);
    this.schedulePollingRestart(2000);
  }

  protected onAction(event: PfTableActionEvent<TransactionRow>): void {
    if (event.action === 'view') {
      this.openView(event.row.id);
    }
  }

  protected openView(paymentId: string): void {
    if (this.viewLoadingId() === paymentId) {
      return;
    }
    // Only the latest View may open the modal: a slower earlier detail request is dropped.
    this.viewRequest?.unsubscribe();
    this.viewLoadingId.set(paymentId);
    this.viewRequest = this.service
      .detail(paymentId)
      .pipe(
        finalize(() => {
          if (this.viewLoadingId() === paymentId) {
            this.viewLoadingId.set(null);
          }
        }),
      )
      .subscribe({
        next: (detail) => {
          this.selected.set(detail);
          this.viewOpen.set(true);
        },
        error: () => undefined,
      });
  }

  protected onViewClosed(): void {
    this.selected.set(null);
  }

  /** A refund, capture, void or sync inside the view: reload the list (page 1). */
  protected onViewChanged(): void {
    this.resetToFirstPage();
    this.load(false);
  }

  protected isIdColumn(key: string): boolean {
    return ID_COLUMNS.has(key);
  }

  protected newTestPayment(): void {
    void this.router.navigate(['/transactions', 'new']);
  }

  // ── Export ────────────────────────────────────────────────────────────────

  protected onExport(): void {
    if (this.exporting()) {
      return;
    }
    if (this.hasPendingFilterChanges()) {
      this.toaster.warning(UNAPPLIED_EXPORT_WARNING);
      return;
    }
    const query = this.service.buildListQuery(this.applied(), this.appliedSearch(), this.paging());
    const includeMerchant = this.isStaff();
    const extended = this.service.hasExtendedCriteria(this.appliedExtra(), this.appliedExtended());
    const source$ = extended
      ? this.service.exportSearch(
          this.service.buildSearchRequest(query, this.appliedExtra(), this.appliedExtended()),
        )
      : this.service.exportPayments(query);
    this.exporting.set(true);
    source$.pipe(finalize(() => this.exporting.set(false))).subscribe({
      next: (payments) => {
        if (payments.length === 0) {
          this.toaster.info('No transactions found for the selected filters');
          return;
        }
        const gateways = this.gateways();
        const rows = payments.map((payment) =>
          this.service.toRow(payment, this.merchantName(payment.merchantId), gateways),
        );
        downloadFile(
          `transactions_${istTodayValue()}.csv`,
          this.service.toCsv(rows, includeMerchant),
        );
        this.toaster.success('Transactions exported');
      },
      error: (error: unknown) => {
        if (isApiPending(error)) {
          this.searchPending.set(true);
          this.toaster.info('Export with these filters is not connected yet');
          return;
        }
        this.toaster.error('Failed to export transactions. Please try again.');
      },
    });
  }

  // ── Internals ─────────────────────────────────────────────────────────────

  private load(silent: boolean): void {
    this.loads.next({
      filters: this.applied(),
      search: this.appliedSearch(),
      extra: this.appliedExtra(),
      extended: this.appliedExtended(),
      paging: this.paging(),
      silent,
    });
  }

  private onLoaded({ request, response, pending }: LoadResult): void {
    if (!request.silent || pending) {
      this.searchPending.set(pending);
    }
    if (!response) {
      this.payments.set([]);
      this.pagination.set(null);
      return;
    }
    const rows = response.data ?? [];
    if (rows.length === 0 && request.paging.page > 1) {
      // The results shrank below this page: fall back to the first page.
      this.resetToFirstPage();
      this.load(request.silent);
      return;
    }
    this.payments.set(rows);
    this.pagination.set(response.pagination ?? null);
  }

  private commit(): void {
    const raw = this.filters.getRawValue();
    this.applied.set({
      preset: this.preset(),
      from: raw.from,
      to: raw.to,
      status: raw.status.map(String),
      gatewayCode: raw.gatewayCode.map(String),
      method: raw.method.map(String),
    });
    this.appliedExtra.set({
      terminal: raw.terminal.map(String),
      merchantId: raw.merchantId.map(String),
    });
    this.hasPendingFilterChanges.set(false);
  }

  private writeFilters(filters: TransactionFilters): void {
    this.patching = true;
    this.preset.set(filters.preset);
    this.filters.setValue({
      from: filters.from,
      to: filters.to,
      status: filters.status,
      gatewayCode: filters.gatewayCode,
      method: filters.method,
      terminal: [],
      merchantId: [],
    });
    this.patching = false;
    this.maxDate.set(istTodayValue());
  }

  private onDateEdited(): void {
    if (this.patching) {
      return;
    }
    this.preset.set('custom');
    this.hasPendingFilterChanges.set(true);
  }

  private markPending(): void {
    if (!this.patching) {
      this.hasPendingFilterChanges.set(true);
    }
  }

  /** Terminal options (planned endpoint; empty until the API serves it). */
  private loadFilterOptions(): void {
    const onError = (error: unknown): void => {
      if (isApiPending(error)) {
        this.optionsPending.set(true);
      }
    };
    this.service
      .terminalOptions()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({ next: (options) => this.terminalOptions.set(options), error: onError });
  }

  private resetToFirstPage(): void {
    this.paging.update((paging) => ({ ...paging, page: 1 }));
  }

  private merchantName(merchantId: string): string | null {
    const own = this.userService.merchant();
    if (own && own.id === merchantId) {
      return own.name;
    }
    return (
      this.userService.merchants().find((merchant) => merchant.id === merchantId)?.name ?? null
    );
  }

  private startPolling(): void {
    this.stopPolling();
    this.poll = interval(TRANSACTIONS_POLL_MS).subscribe(() => {
      if (this.paging().page === 1 && !this.loading() && !this.hasPendingFilterChanges()) {
        this.rollOverToday();
        this.load(true);
      }
    });
  }

  private stopPolling(): void {
    this.poll?.unsubscribe();
    this.poll = null;
  }

  private schedulePollingRestart(delayMs: number): void {
    this.clearPollRestart();
    this.pollRestart = setTimeout(() => {
      this.pollRestart = null;
      if (!this.searchOpen()) {
        this.startPolling();
      }
    }, delayMs);
  }

  private clearPollRestart(): void {
    if (this.pollRestart !== null) {
      clearTimeout(this.pollRestart);
      this.pollRestart = null;
    }
  }

  /** A tab left on 'Today' past midnight (IST) moves to the new day. */
  private rollOverToday(): void {
    const today = istTodayValue();
    this.maxDate.set(today);
    const applied = this.applied();
    if (applied.preset !== 'today' || applied.to === today) {
      return;
    }
    this.applied.set({ ...applied, from: today, to: today });
    if (this.preset() === 'today') {
      this.patching = true;
      this.filters.patchValue({ from: today, to: today });
      this.patching = false;
    }
  }
}
