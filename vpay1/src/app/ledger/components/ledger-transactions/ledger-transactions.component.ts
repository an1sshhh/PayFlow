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
import { RouterLink } from '@angular/router';
import { Subscription, finalize, merge } from 'rxjs';

import {
  PfBadgeComponent,
  PfButtonComponent,
  PfCopyButtonComponent,
  PfDatePickerComponent,
  PfListViewComponent,
  PfModalComponent,
  PfMultiSelectComponent,
  PfSearchBarComponent,
  PfSelectComponent,
  PfTableAction,
  PfTableActionEvent,
  PfTableCellDirective,
  PfTableColumn,
  PfTableComponent,
  PfTableExpandDirective,
} from '../../../shared/components';
import {
  CURRENCY_OPTIONS,
  Currency,
  DEFAULT_PAGE_SIZE,
  PageChangeEvent,
  Pagination,
} from '../../../shared/models/common.model';
import {
  LedgerTransaction,
  LedgerTransactionListQuery,
  LedgerTxnType,
} from '../../../shared/models/ledger.model';
import { MoneyPipe } from '../../../shared/pipes';
import { UserService } from '../../../shared/services/user.service';
import { humanize, istTodayValue, toApiRange } from '../../../shared/utils';
import { LedgerJournalRow, LedgerService } from '../../ledger.service';

/** An ID inside a journal message ('pay_8fK2mQ0vXc1LrT5yB9nHaZ', 'ref_...', 'ltx_...'). */
const MESSAGE_ID = /\b[a-z]{2,6}_[A-Za-z0-9]{10,}\b/g;

/** A journal message split into prose and ID parts, so the IDs render in mono. */
export interface MessagePart {
  text: string;
  id: boolean;
}

export function messageParts(message: string): MessagePart[] {
  const parts: MessagePart[] = [];
  let last = 0;
  for (const match of message.matchAll(MESSAGE_ID)) {
    const start = match.index ?? 0;
    if (start > last) {
      parts.push({ text: message.slice(last, start), id: false });
    }
    parts.push({ text: match[0], id: true });
    last = start + match[0].length;
  }
  if (last < message.length) {
    parts.push({ text: message.slice(last), id: false });
  }
  return parts;
}

/**
 * Journal entries, laid out like the reference panel's merchant ledger: a 'Search by
 * transaction ID...' bar, filters, Reset, and a 'View' action opening the entry. Each row also expands to its debit /
 * credit lines.
 */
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
    PfListViewComponent,
    PfModalComponent,
    PfMultiSelectComponent,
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
  private readonly destroyRef = inject(DestroyRef);

  protected readonly today = istTodayValue();
  protected readonly loading = signal(false);
  protected readonly rows = signal<LedgerTransaction[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  protected readonly searchHint = signal<string | null>(null);
  protected readonly query = signal<LedgerTransactionListQuery>({
    page: 1,
    limit: DEFAULT_PAGE_SIZE,
    sort: '-postedAt',
  });

  private request: Subscription | null = null;

  protected readonly typeOptions = this.service.transactionTypeOptions();
  protected readonly currencyOptions = CURRENCY_OPTIONS;

  protected readonly filters = this.fb.nonNullable.group({
    q: [''],
    type: this.fb.nonNullable.control<(string | number)[]>([]),
    currency: this.fb.control<string | number | boolean | null>(null),
    from: [''],
    to: [''],
  });

  // 'View Ledger Entry'
  protected readonly viewOpen = signal(false);
  protected readonly viewing = signal<LedgerTransaction | null>(null);
  protected readonly viewItems = computed(() => {
    const entry = this.viewing();
    return entry ? this.service.entryItems(entry, this.merchantName(entry.merchantId)) : [];
  });

  protected readonly columns = computed<PfTableColumn<LedgerTransaction>[]>(() => [
    { key: 'postedAt', label: 'Date', type: 'date', sortable: true },
    {
      key: 'type',
      label: 'Type',
      format: (row) => humanize(row.type),
      subKey: 'id',
      subMono: true,
    },
    { key: 'description', label: 'Message', hideOn: 'mobile' },
    ...(this.userService.isAllMerchants()
      ? [
          {
            key: 'merchantId',
            label: 'Merchant',
            format: (row: LedgerTransaction) => this.merchantName(row.merchantId) ?? 'Platform',
            hideOn: 'tablet',
          } satisfies PfTableColumn<LedgerTransaction>,
        ]
      : []),
    { key: 'reference', label: 'Transaction ID', hideOn: 'mobile' },
    { key: 'totalAmount', label: 'Amount', type: 'money', align: 'right', sortable: true },
  ]);
  protected readonly actions: PfTableAction<LedgerTransaction>[] = [
    { id: 'view', label: 'View', icon: 'eye' },
  ];

  ngOnInit(): void {
    // Filter changes apply at once; the search box applies through its own (debounced) event.
    const { type, currency, from, to } = this.filters.controls;
    merge(type.valueChanges, currency.valueChanges, from.valueChanges, to.valueChanges)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.apply());
    this.destroyRef.onDestroy(() => this.request?.unsubscribe());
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
    const range = toApiRange(value.from, value.to);
    this.query.set({
      page: 1,
      limit: this.query().limit,
      sort: this.query().sort,
      type: value.type.map(String) as LedgerTxnType[],
      currency:
        typeof value.currency === 'string' && value.currency
          ? (value.currency as Currency)
          : undefined,
      ...(range ? { from: range.from, to: range.to } : {}),
      ...reference,
    });
    this.load();
  }

  protected reset(): void {
    this.filters.reset({ q: '', type: [], currency: null, from: '', to: '' }, { emitEvent: false });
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

  /** Reloads the current page (the page header's refresh). */
  refresh(): void {
    this.load();
  }

  protected onAction(event: PfTableActionEvent<LedgerTransaction>): void {
    if (event.action === 'view') {
      this.viewing.set(event.row);
      this.viewOpen.set(true);
    }
  }

  protected load(): void {
    // A newer filter or page wins over a response still in flight.
    this.request?.unsubscribe();
    this.loading.set(true);
    this.request = this.service
      .listTransactions(this.query())
      .pipe(finalize(() => this.loading.set(false)))
      .subscribe({
        next: (response) => {
          this.rows.set(response.data);
          this.pagination.set(response.pagination ?? null);
        },
        error: () => {
          this.rows.set([]);
          this.pagination.set(null);
        },
      });
  }

  protected readonly messageParts = messageParts;

  /** Credit or debit to the merchant, shown under the amount. */
  protected paymentType(transaction: LedgerTransaction): string | null {
    return this.service.paymentType(transaction);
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

  private merchantName(merchantId: string | null): string | null {
    if (!merchantId) {
      return null;
    }
    return (
      this.userService.merchants().find((merchant) => merchant.id === merchantId)?.name ??
      merchantId
    );
  }
}
