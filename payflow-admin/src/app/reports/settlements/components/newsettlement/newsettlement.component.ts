import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  OnInit,
  computed,
  inject,
  input,
  model,
  output,
  signal,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule } from '@angular/forms';
import { finalize, forkJoin } from 'rxjs';

import {
  PfButtonComponent,
  PfDatePickerComponent,
  PfNotificationBannerComponent,
  PfSelectComponent,
  PfSpinnerComponent,
  PfTableColumn,
  PfTableComponent,
} from '../../../../shared/components';
import {
  Currency,
  DEFAULT_CURRENCY,
  PageChangeEvent,
  Pagination,
  SelectOption,
} from '../../../../shared/models/common.model';
import { GatewayTransaction } from '../../../../shared/models/gateway.model';
import { PendingSettlement, Settlement } from '../../../../shared/models/settlement.model';
import { MoneyPipe } from '../../../../shared/pipes';
import { ApiService } from '../../../../shared/services/api.service';
import { ToasterService } from '../../../../shared/services/toaster.service';
import { humanize, istTodayValue, validateDateRange } from '../../../../shared/utils';
import {
  NewSettlementPrefill,
  SETTLEMENT_PAGE_SIZE,
  SettlementTotals,
  SettlementsService,
} from '../../settlements.service';

/**
 * Content of the 'New Settlement' modal: search an acquirer's unsettled transactions for a date
 * range, review the totals, then approve. Approving settles every unsettled transaction of the
 * acquirer and currency up to the end of the To Date (PayFlow has no per-row selection).
 */
@Component({
  selector: 'app-newsettlement',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    MoneyPipe,
    PfButtonComponent,
    PfDatePickerComponent,
    PfNotificationBannerComponent,
    PfSelectComponent,
    PfSpinnerComponent,
    PfTableComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './newsettlement.component.html',
  styleUrls: ['./newsettlement.component.scss'],
})
export class NewsettlementComponent implements OnInit {
  private readonly service = inject(SettlementsService);
  private readonly toaster = inject(ToasterService);
  private readonly fb = inject(FormBuilder);
  private readonly destroyRef = inject(DestroyRef);

  readonly prefill = input<NewSettlementPrefill | null>(null);
  readonly acquirers = input<SelectOption[]>([]);
  /** Shows 'Approve' (Edit access). */
  readonly canApprove = input<boolean>(false);
  /** True while the settlement is being saved (the host blocks closing the modal). */
  readonly busy = model<boolean>(false);
  readonly saved = output<Settlement>();
  readonly cancelled = output<void>();

  protected readonly today = istTodayValue();
  protected readonly currencyOptions = this.service.currencyOptions();

  protected readonly form = this.fb.nonNullable.group({
    from: [this.today],
    to: [this.today],
    gatewayCode: this.fb.control<string | number | boolean | null>(null),
    currency: this.fb.nonNullable.control<string | number | boolean | null>(DEFAULT_CURRENCY),
  });
  private readonly formValue = toSignal(this.form.valueChanges, {
    initialValue: this.form.getRawValue(),
  });

  protected readonly searching = signal(false);
  protected readonly hasSearched = signal(false);
  protected readonly searchError = signal<string | null>(null);
  protected readonly rows = signal<GatewayTransaction[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  protected readonly pendingRow = signal<PendingSettlement | null>(null);
  private readonly page = signal(1);
  private readonly limit = signal(SETTLEMENT_PAGE_SIZE);

  protected readonly canSearch = computed(() => {
    const value = this.formValue();
    return !!value.from && !!value.to && !!value.gatewayCode && !!value.currency;
  });
  protected readonly totals = computed<SettlementTotals | null>(() => {
    const pending = this.pendingRow();
    return pending ? this.service.totals(pending) : null;
  });
  protected readonly searchedCurrency = signal<Currency>(DEFAULT_CURRENCY);
  /** The totals cover everything the acquirer holds now; a To Date before today settles less. */
  protected readonly toBeforeToday = signal(false);
  protected readonly canApproveNow = computed(
    () => this.hasSearched() && !this.searching() && this.service.hasPending(this.pendingRow()),
  );

  protected readonly columns: PfTableColumn<GatewayTransaction>[] = [
    {
      key: 'gatewayRef',
      label: 'Order ID',
      type: 'code',
      subKey: 'gatewayRefundRef',
      subMono: true,
    },
    {
      key: 'paymentId',
      label: 'Transaction ID',
      type: 'code',
      link: (row) => ['/transactions', 'pageview', row.paymentId],
    },
    { key: 'amount', label: 'Amount', type: 'money', align: 'right' },
    { key: 'fee', label: 'TDR', type: 'money', align: 'right', hideOn: 'mobile' },
    { key: 'kind', label: 'Kind', format: (row) => humanize(row.kind), hideOn: 'mobile' },
    {
      key: 'status',
      label: 'Status',
      type: 'badge',
      badgeMapping: { CAPTURED: 'success', PROCESSED: 'success' },
      hideOn: 'mobile',
    },
    { key: 'createdAt', label: 'Date', type: 'date', hideOn: 'tablet' },
  ];

  ngOnInit(): void {
    const prefill = this.prefill();
    if (prefill) {
      this.form.reset({
        from: prefill.from || this.today,
        to: prefill.to || this.today,
        gatewayCode: prefill.gatewayCode,
        currency: prefill.currency,
      });
    }
    // Results belong to the criteria they were searched with: a change asks for a new search.
    this.form.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      this.hasSearched.set(false);
      this.searchError.set(null);
    });
    if (prefill?.gatewayCode) {
      this.search();
    }
  }

  protected search(): void {
    const value = this.criteria();
    if (!value.gatewayCode) {
      this.searchError.set('Select an acquirer to search its unsettled transactions.');
      return;
    }
    const rangeError = validateDateRange(value.from, value.to);
    if (rangeError) {
      this.searchError.set(rangeError);
      return;
    }
    this.searchError.set(null);
    this.page.set(1);
    this.searching.set(true);
    forkJoin({
      transactions: this.service.unsettledTransactions(
        value.gatewayCode,
        this.service.unsettledQuery(value, 1, this.limit()),
      ),
      pending: this.service.pending(value.currency),
    })
      .pipe(finalize(() => this.searching.set(false)))
      .subscribe({
        next: ({ transactions, pending }) => {
          this.rows.set(transactions.data);
          this.pagination.set(transactions.pagination ?? null);
          this.pendingRow.set(pending.find((row) => row.gatewayCode === value.gatewayCode) ?? null);
          this.searchedCurrency.set(value.currency);
          this.toBeforeToday.set(value.to < this.today);
          this.hasSearched.set(true);
        },
        error: () => {
          this.rows.set([]);
          this.pendingRow.set(null);
          this.hasSearched.set(true);
        },
      });
  }

  protected onPage(event: PageChangeEvent): void {
    const value = this.criteria();
    if (!value.gatewayCode) {
      return;
    }
    this.page.set(event.page);
    this.limit.set(event.limit);
    this.searching.set(true);
    this.service
      .unsettledTransactions(
        value.gatewayCode,
        this.service.unsettledQuery(value, event.page, event.limit),
      )
      .pipe(finalize(() => this.searching.set(false)))
      .subscribe({
        next: (response) => {
          this.rows.set(response.data);
          this.pagination.set(response.pagination ?? null);
        },
        error: () => this.rows.set([]),
      });
  }

  protected approve(): void {
    const body = this.service.generateRequest(this.criteria());
    if (!body || !this.canApproveNow() || this.busy()) {
      return;
    }
    this.busy.set(true);
    this.service
      .generate(body, { skipErrorToast: true })
      .pipe(finalize(() => this.busy.set(false)))
      .subscribe({
        next: (response) => {
          this.toaster.success('Settlement saved successfully', { detail: response.message });
          this.saved.emit(response.data);
        },
        error: (error: unknown) => {
          this.toaster.error('Failed to save the settlement', {
            detail: ApiService.toApiError(error).message,
          });
        },
      });
  }

  private criteria(): NewSettlementPrefill {
    const value = this.form.getRawValue();
    return {
      from: value.from,
      to: value.to,
      gatewayCode:
        typeof value.gatewayCode === 'string' && value.gatewayCode ? value.gatewayCode : null,
      currency: (typeof value.currency === 'string' && value.currency
        ? value.currency
        : DEFAULT_CURRENCY) as Currency,
    };
  }
}
