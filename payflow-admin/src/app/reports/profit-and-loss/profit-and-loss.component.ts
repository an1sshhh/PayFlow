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
import { Subscription, finalize, merge } from 'rxjs';

import {
  PfBadgeComponent,
  PfButtonComponent,
  PfCardComponent,
  PfChartComponent,
  PfDatePickerComponent,
  PfNotificationBannerComponent,
  PfPageHeaderComponent,
  PfSelectComponent,
  PfStatsWidgetComponent,
  PfTableCellDirective,
  PfTableColumn,
  PfTableComponent,
} from '../../shared/components';
import {
  Currency,
  CURRENCIES,
  DEFAULT_CURRENCY,
  PageChangeEvent,
  Pagination,
  SelectOption,
} from '../../shared/models/common.model';
import { Payment } from '../../shared/models/payment.model';
import { MoneyPipe } from '../../shared/pipes';
import { SimpleAccessService } from '../../shared/services/simple-access.service';
import { ToasterService } from '../../shared/services/toaster.service';
import { UserService } from '../../shared/services/user.service';
import {
  DatePresetKey,
  downloadFile,
  istTodayValue,
  paginateRows,
  presetRangeValues,
  toApiRange,
  validateDateRange,
} from '../../shared/utils';
import { MENU_PERMISSIONS } from '../../app.permissions';
import { ProfitAndLossSummaryComponent } from './components/profit-and-loss-summary/profit-and-loss-summary.component';
import {
  PNL_MAX_SUMMARY_DAYS,
  PNL_PAGE_SIZE,
  PnlGroupRow,
  PnlOutcome,
  PnlRow,
  PnlSummary,
  ProfitAndLossService,
} from './profit-and-loss.service';

const DEFAULT_PRESET: DatePresetKey = 'thisMonth';

/**
 * Reports > Profit and Loss: per payment, what the merchant was charged against what the acquirer
 * charged, the period totals and a pie of acquirer fee against profit. Staff only, read-only.
 */
@Component({
  selector: 'app-profit-and-loss',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    MoneyPipe,
    PfBadgeComponent,
    PfButtonComponent,
    PfCardComponent,
    PfChartComponent,
    PfDatePickerComponent,
    PfNotificationBannerComponent,
    PfPageHeaderComponent,
    PfSelectComponent,
    PfStatsWidgetComponent,
    PfTableCellDirective,
    PfTableComponent,
    ProfitAndLossSummaryComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './profit-and-loss.component.html',
  styleUrls: ['./profit-and-loss.component.scss'],
})
export class ProfitAndLossComponent implements OnInit {
  private readonly service = inject(ProfitAndLossService);
  private readonly userService = inject(UserService);
  private readonly simpleAccess = inject(SimpleAccessService);
  private readonly toaster = inject(ToasterService);
  private readonly fb = inject(FormBuilder);
  private readonly destroyRef = inject(DestroyRef);

  /** 'Export' access: the Export button. */
  protected readonly canExport = computed(() =>
    this.simpleAccess.can(MENU_PERMISSIONS.profitAndLoss, 'Export'),
  );
  /** 'Edit' access: Set Proration. */
  protected readonly canEdit = computed(() =>
    this.simpleAccess.can(MENU_PERMISSIONS.profitAndLoss, 'Edit'),
  );
  protected readonly exporting = signal(false);
  protected readonly prorationOpen = signal(false);

  protected readonly today = istTodayValue();
  protected readonly maxSummaryDays = PNL_MAX_SUMMARY_DAYS;
  protected readonly presetOptions = this.service.presetOptions();
  protected readonly currencyOptions: SelectOption<Currency>[] = CURRENCIES.map((currency) => ({
    value: currency,
    label: currency,
  }));
  protected readonly merchantOptions = this.userService.merchantOptions;
  private readonly acquirers = signal<SelectOption[]>([]);
  private readonly merchantNames = computed(
    () => new Map(this.userService.merchants().map((merchant) => [merchant.id, merchant.name])),
  );

  protected readonly filters = this.fb.nonNullable.group({
    preset: this.fb.nonNullable.control<string | number | boolean | null>(DEFAULT_PRESET),
    from: [presetRangeValues(DEFAULT_PRESET).from],
    to: [presetRangeValues(DEFAULT_PRESET).to],
    merchantId: this.fb.control<string | number | boolean | null>(
      this.userService.activeMerchantId(),
    ),
    currency: this.fb.nonNullable.control<string | number | boolean | null>(DEFAULT_CURRENCY),
  });
  private readonly preset = signal<string>(DEFAULT_PRESET);
  protected readonly isCustom = computed(() => this.preset() === 'custom');

  protected readonly rangeError = signal<string | null>(null);
  protected readonly loading = signal(false);
  private readonly payments = signal<Payment[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  private readonly page = signal(1);
  private readonly limit = signal(PNL_PAGE_SIZE);
  protected readonly rows = computed<PnlRow[]>(() =>
    this.service.toRows(this.payments(), this.merchantNames(), this.acquirers()),
  );
  protected readonly merchantRows = computed<PnlGroupRow[]>(() =>
    this.service.byMerchant(this.rows()),
  );
  protected readonly acquirerRows = computed<PnlGroupRow[]>(() =>
    this.service.byAcquirer(this.rows()),
  );
  /** Side tables page by 10 (reference panel). */
  private readonly merchantPage = signal(1);
  private readonly acquirerPage = signal(1);
  protected readonly merchantPaged = computed(() =>
    paginateRows(this.merchantRows(), this.merchantPage(), PNL_PAGE_SIZE),
  );
  protected readonly acquirerPaged = computed(() =>
    paginateRows(this.acquirerRows(), this.acquirerPage(), PNL_PAGE_SIZE),
  );
  protected readonly merchantTotal = computed(() => this.service.total(this.merchantRows()));
  protected readonly acquirerTotal = computed(() => this.service.total(this.acquirerRows()));

  protected readonly summaryLoading = signal(false);
  protected readonly summary = signal<PnlSummary | null>(null);
  protected readonly summaryTooLong = signal(false);
  protected readonly slices = computed(() => {
    const summary = this.summary();
    return summary ? this.service.slices(summary) : [];
  });
  protected readonly currency = signal<Currency>(DEFAULT_CURRENCY);

  protected readonly columns: PfTableColumn<PnlRow>[] = [
    // The acquirer's payment id sits under ours, and the order source under the order id, so the
    // P&L column stays on screen at 1440.
    {
      key: 'id',
      label: 'Transaction ID',
      type: 'code',
      subKey: 'gatewayRef',
      subMono: true,
      link: (row) => ['/transactions', 'pageview', row.id],
    },
    // Rendered by a pfTableCell template: the id in mono, the source in plain text below it.
    { key: 'orderId', label: 'Order ID', hideOn: 'tablet' },
    { key: 'merchantName', label: 'Merchant', hideOn: 'mobile' },
    { key: 'acquirer', label: 'Acquirer', hideOn: 'tablet' },
    { key: 'amount', label: 'Amount', type: 'money', align: 'right' },
    { key: 'merchantFee', label: 'Merchant fee', type: 'money', align: 'right', hideOn: 'mobile' },
    { key: 'acquirerFee', label: 'Acquirer fee', type: 'money', align: 'right', hideOn: 'mobile' },
    { key: 'pnl', label: 'P&L', align: 'right' },
  ];
  protected readonly merchantColumns: PfTableColumn<PnlGroupRow>[] = [
    { key: 'name', label: 'Name' },
    { key: 'transaction', label: 'Amount', type: 'money', align: 'right' },
    { key: 'fee', label: 'Charges', type: 'money', align: 'right' },
  ];
  protected readonly acquirerColumns: PfTableColumn<PnlGroupRow>[] = [
    { key: 'name', label: 'Name' },
    { key: 'transaction', label: 'Amount', type: 'money', align: 'right' },
    { key: 'fee', label: 'To be paid', type: 'money', align: 'right' },
  ];

  private listRequest: Subscription | null = null;
  private summaryRequest: Subscription | null = null;

  ngOnInit(): void {
    this.service
      .acquirerOptions()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((options) => this.acquirers.set(options));
    this.destroyRef.onDestroy(() => {
      this.listRequest?.unsubscribe();
      this.summaryRequest?.unsubscribe();
    });

    const { preset, from, to, merchantId, currency } = this.filters.controls;
    preset.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((value) => {
      this.preset.set(String(value ?? DEFAULT_PRESET));
      if (typeof value === 'string' && value !== 'custom') {
        this.filters.patchValue(presetRangeValues(value as DatePresetKey), { emitEvent: false });
        this.apply();
      }
    });
    merge(from.valueChanges, to.valueChanges, merchantId.valueChanges, currency.valueChanges)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.apply());
    this.apply();
  }

  protected reset(): void {
    this.filters.reset(
      {
        preset: DEFAULT_PRESET,
        ...presetRangeValues(DEFAULT_PRESET),
        merchantId: null,
        currency: DEFAULT_CURRENCY,
      },
      { emitEvent: false },
    );
    this.preset.set(DEFAULT_PRESET);
    this.apply();
  }

  protected onMerchantPage(event: PageChangeEvent): void {
    this.merchantPage.set(event.page);
  }

  protected onAcquirerPage(event: PageChangeEvent): void {
    this.acquirerPage.set(event.page);
  }

  protected openProration(): void {
    this.prorationOpen.set(true);
  }

  /** CSV of every fee-bearing payment of the filters (not just the page on screen). */
  protected exportReport(): void {
    const value = this.filters.getRawValue();
    const range = toApiRange(value.from, value.to);
    if (!range || this.exporting()) {
      return;
    }
    this.exporting.set(true);
    this.service
      .allPayments(range, this.currencyValue(), this.merchantValue())
      .pipe(
        finalize(() => this.exporting.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (payments) => {
          const rows = this.service.toRows(payments, this.merchantNames(), this.acquirers());
          if (!rows.length) {
            this.toaster.info('There is nothing to export for these filters.');
            return;
          }
          downloadFile(
            this.service.exportFileName(value.from, value.to),
            this.service.exportCsv(rows),
          );
        },
      });
  }

  protected onPage(event: PageChangeEvent): void {
    this.page.set(event.page);
    this.limit.set(event.limit);
    this.loadList();
  }

  protected outcomeTone(outcome: PnlOutcome): 'success' | 'warning' | 'neutral' {
    return outcome === 'Profit' ? 'success' : outcome === 'Loss' ? 'warning' : 'neutral';
  }

  /** Re-reads the list (page 1) and the summary with the current filters. */
  protected apply(): void {
    const value = this.filters.getRawValue();
    const message = validateDateRange(value.from, value.to);
    this.rangeError.set(message);
    if (message) {
      return;
    }
    this.currency.set(this.currencyValue());
    this.page.set(1);
    this.loadList();
    this.loadSummary();
  }

  private loadList(): void {
    const value = this.filters.getRawValue();
    const range = toApiRange(value.from, value.to);
    if (!range) {
      return;
    }
    this.listRequest?.unsubscribe();
    this.loading.set(true);
    this.listRequest = this.service
      .payments(
        this.service.paymentQuery(range, this.currencyValue(), this.page(), this.limit()),
        this.merchantValue(),
      )
      .pipe(finalize(() => this.loading.set(false)))
      .subscribe({
        next: (response) => {
          this.payments.set(response.data);
          this.pagination.set(response.pagination ?? null);
          this.merchantPage.set(1);
          this.acquirerPage.set(1);
        },
        error: () => {
          this.payments.set([]);
          this.pagination.set(null);
        },
      });
  }

  private loadSummary(): void {
    const value = this.filters.getRawValue();
    const range = toApiRange(value.from, value.to);
    this.summaryRequest?.unsubscribe();
    const tooLong = !this.service.summaryAllowed(value.from, value.to);
    this.summaryTooLong.set(tooLong);
    if (!range || tooLong) {
      this.summary.set(null);
      return;
    }
    this.summaryLoading.set(true);
    this.summaryRequest = this.service
      .overview(range, this.currencyValue(), this.merchantValue())
      .pipe(finalize(() => this.summaryLoading.set(false)))
      .subscribe({
        next: (overview) => this.summary.set(this.service.summary(overview)),
        error: () => this.summary.set(null),
      });
  }

  private merchantValue(): string | null {
    const value = this.filters.controls.merchantId.value;
    return typeof value === 'string' && value ? value : null;
  }

  private currencyValue(): Currency {
    const value = this.filters.controls.currency.value;
    return (typeof value === 'string' && value ? value : DEFAULT_CURRENCY) as Currency;
  }
}
