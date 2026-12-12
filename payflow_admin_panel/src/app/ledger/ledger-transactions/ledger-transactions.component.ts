import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { FormBuilder, ReactiveFormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { finalize } from 'rxjs';

import {
  PfBadgeComponent,
  PfButtonComponent,
  PfCopyButtonComponent,
  PfDatePickerComponent,
  PfMultiSelectComponent,
  PfNotificationBannerComponent,
  PfSearchBarComponent,
  PfSelectComponent,
  PfTableCellDirective,
  PfTableColumn,
  PfTableComponent,
  PfTableExpandDirective,
} from '../../shared/components';
import {
  CURRENCY_OPTIONS,
  Currency,
  DEFAULT_PAGE_SIZE,
  PageChangeEvent,
  Pagination,
} from '../../shared/models/common.model';
import {
  LedgerTransaction,
  LedgerTransactionListQuery,
  LedgerTxnType,
} from '../../shared/models/ledger.model';
import { MoneyPipe } from '../../shared/pipes';
import { UserService } from '../../shared/services/user.service';
import {
  gatewayLabel,
  humanize,
  toIsoEndOfDayExclusive,
  toIsoStartOfDay,
} from '../../shared/utils';
import { LedgerJournalRow, LedgerService } from '../ledger.service';

/** Journal entries with filters; each row expands to its debit / credit lines. */
@Component({
  selector: 'app-ledger-transactions',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    RouterLink,
    MoneyPipe,
    PfBadgeComponent,
    PfButtonComponent,
    PfCopyButtonComponent,
    PfDatePickerComponent,
    PfMultiSelectComponent,
    PfNotificationBannerComponent,
    PfSearchBarComponent,
    PfSelectComponent,
    PfTableCellDirective,
    PfTableComponent,
    PfTableExpandDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './ledger-transactions.component.html',
  styleUrls: ['./ledger-transactions.component.scss'],
})
export class LedgerTransactionsComponent implements OnInit {
  private readonly service = inject(LedgerService);
  protected readonly userService = inject(UserService);
  private readonly fb = inject(FormBuilder);

  protected readonly loading = signal(false);
  protected readonly rows = signal<LedgerTransaction[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly searchHint = signal<string | null>(null);
  protected readonly query = signal<LedgerTransactionListQuery>({
    page: 1,
    limit: DEFAULT_PAGE_SIZE,
    sort: '-postedAt',
  });

  protected readonly typeOptions = this.service.transactionTypeOptions();
  protected readonly gatewayOptions = this.service.gatewayOptions();
  protected readonly currencyOptions = CURRENCY_OPTIONS;

  protected readonly filters = this.fb.nonNullable.group({
    q: [''],
    type: this.fb.nonNullable.control<(string | number)[]>([]),
    gatewayCode: this.fb.control<string | number | boolean | null>(null),
    currency: this.fb.control<string | number | boolean | null>(null),
    from: [''],
    to: [''],
  });

  protected readonly columns = computed<PfTableColumn<LedgerTransaction>[]>(() => [
    { key: 'postedAt', label: 'Posted', type: 'date', sortable: true },
    { key: 'type', label: 'Type', format: (row) => humanize(row.type), subKey: 'id', mono: false },
    { key: 'description', label: 'Description', hideOn: 'mobile' },
    ...(this.userService.isAllMerchants()
      ? [
          {
            key: 'merchantId',
            label: 'Merchant',
            type: 'code',
            hideOn: 'tablet',
          } satisfies PfTableColumn<LedgerTransaction>,
        ]
      : []),
    {
      key: 'gatewayCode',
      label: 'Gateway',
      format: (row) => gatewayLabel(row.gatewayCode),
      hideOn: 'tablet',
    },
    { key: 'reference', label: 'Reference', hideOn: 'mobile' },
    { key: 'totalAmount', label: 'Amount', type: 'money', align: 'right', sortable: true },
  ]);

  ngOnInit(): void {
    this.apply();
  }

  protected apply(): void {
    const value = this.filters.getRawValue();
    const search = value.q.trim();
    const reference = this.service.referenceFilter(search);
    this.searchHint.set(
      search && Object.keys(reference).length === 0
        ? 'Search by a payment (pay_...), refund (ref_...) or settlement (stl_...) id.'
        : null,
    );
    this.query.set({
      page: 1,
      limit: this.query().limit,
      sort: this.query().sort,
      type: value.type.map(String) as LedgerTxnType[],
      gatewayCode:
        typeof value.gatewayCode === 'string' && value.gatewayCode ? value.gatewayCode : undefined,
      currency:
        typeof value.currency === 'string' && value.currency
          ? (value.currency as Currency)
          : undefined,
      from: toIsoStartOfDay(value.from),
      to: toIsoEndOfDayExclusive(value.to),
      ...reference,
    });
    this.load();
  }

  protected reset(): void {
    this.filters.reset({ q: '', type: [], gatewayCode: null, currency: null, from: '', to: '' });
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

  protected load(): void {
    this.loading.set(true);
    this.loadError.set(null);
    this.service
      .listTransactions(this.query())
      .pipe(finalize(() => this.loading.set(false)))
      .subscribe({
        next: (response) => {
          this.rows.set(response.data);
          this.pagination.set(response.pagination ?? null);
        },
        error: (error: unknown) => {
          this.rows.set([]);
          this.loadError.set(
            error instanceof Error ? error.message : 'Could not load the journal entries',
          );
        },
      });
  }

  protected lines(transaction: LedgerTransaction): LedgerJournalRow[] {
    return this.service.journalLines(transaction);
  }

  protected totals(transaction: LedgerTransaction): {
    debits: number;
    credits: number;
    balanced: boolean;
  } {
    return this.service.journalTotals(transaction);
  }
}
