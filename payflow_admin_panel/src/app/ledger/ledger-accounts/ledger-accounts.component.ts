import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { FormBuilder, ReactiveFormsModule } from '@angular/forms';
import { finalize } from 'rxjs';

import {
  PfButtonComponent,
  PfDrawerComponent,
  PfListItem,
  PfListViewComponent,
  PfNotificationBannerComponent,
  PfSelectComponent,
  PfTableColumn,
  PfTableComponent,
} from '../../shared/components';
import {
  CURRENCY_OPTIONS,
  Currency,
  DEFAULT_PAGE_SIZE,
  PageChangeEvent,
  Pagination,
} from '../../shared/models/common.model';
import {
  LedgerAccount,
  LedgerAccountKind,
  LedgerAccountListQuery,
  LedgerEntry,
  LedgerEntryListQuery,
  LedgerOwnerType,
} from '../../shared/models/ledger.model';
import { formatMoney, humanize } from '../../shared/utils';
import { LedgerService } from '../ledger.service';

/** Ledger accounts with their running totals; a row opens the account's entries. */
@Component({
  selector: 'app-ledger-accounts',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfButtonComponent,
    PfDrawerComponent,
    PfListViewComponent,
    PfNotificationBannerComponent,
    PfSelectComponent,
    PfTableComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './ledger-accounts.component.html',
  styleUrls: ['./ledger-accounts.component.scss'],
})
export class LedgerAccountsComponent implements OnInit {
  private readonly service = inject(LedgerService);
  private readonly fb = inject(FormBuilder);

  protected readonly loading = signal(false);
  protected readonly rows = signal<LedgerAccount[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly query = signal<LedgerAccountListQuery>({
    page: 1,
    limit: DEFAULT_PAGE_SIZE,
    sort: 'code',
  });

  protected readonly kindOptions = this.service.accountKindOptions();
  protected readonly ownerTypeOptions = this.service.ownerTypeOptions();
  protected readonly currencyOptions = CURRENCY_OPTIONS;

  protected readonly filters = this.fb.group({
    kind: this.fb.control<string | number | boolean | null>(null),
    ownerType: this.fb.control<string | number | boolean | null>(null),
    currency: this.fb.control<string | number | boolean | null>(null),
  });

  protected readonly columns: PfTableColumn<LedgerAccount>[] = [
    { key: 'code', label: 'Account', mono: true, subKey: 'name', sortable: true },
    { key: 'kind', label: 'Kind', format: (row) => humanize(row.kind), hideOn: 'mobile' },
    {
      key: 'type',
      label: 'Type',
      format: (row) => `${humanize(row.type)} (${humanize(row.normalSide).toLowerCase()})`,
      hideOn: 'tablet',
    },
    { key: 'debitTotal', label: 'Debits', type: 'money', align: 'right', hideOn: 'mobile' },
    { key: 'creditTotal', label: 'Credits', type: 'money', align: 'right', hideOn: 'mobile' },
    { key: 'balance', label: 'Balance', type: 'money', align: 'right', sortable: true },
    { key: 'entryCount', label: 'Entries', type: 'number', align: 'right', hideOn: 'tablet' },
    { key: 'lastPostedAt', label: 'Last posting', type: 'date', sortable: true, hideOn: 'tablet' },
  ];

  // Entries drawer
  protected readonly drawerOpen = signal(false);
  protected readonly selected = signal<LedgerAccount | null>(null);
  protected readonly entries = signal<LedgerEntry[]>([]);
  protected readonly entriesLoading = signal(false);
  protected readonly entriesPagination = signal<Pagination | null>(null);
  protected readonly entriesQuery = signal<LedgerEntryListQuery>({
    page: 1,
    limit: DEFAULT_PAGE_SIZE,
  });

  protected readonly selectedItems = computed<PfListItem[]>(() => {
    const account = this.selected();
    if (!account) {
      return [];
    }
    return [
      { label: 'Code', value: account.code, type: 'code', copyable: true, fullWidth: true },
      {
        label: 'Type',
        value: `${humanize(account.type)}, normal side ${humanize(account.normalSide).toLowerCase()}`,
      },
      {
        label: 'Owner',
        value: account.ownerId ?? 'Platform',
        type: account.ownerId ? 'code' : 'text',
      },
      { label: 'Debits', value: account.debitTotal, type: 'money', currency: account.currency },
      { label: 'Credits', value: account.creditTotal, type: 'money', currency: account.currency },
      { label: 'Balance', value: account.balance, type: 'money', currency: account.currency },
      { label: 'Entries', value: account.entryCount, type: 'number' },
    ];
  });

  protected readonly entryColumns: PfTableColumn<LedgerEntry>[] = [
    { key: 'postedAt', label: 'Posted', type: 'date' },
    { key: 'type', label: 'Type', format: (row) => humanize(row.type), subKey: 'transactionId' },
    { key: 'direction', label: 'Side', format: (row) => humanize(row.direction), hideOn: 'mobile' },
    {
      key: 'amount',
      label: 'Amount',
      type: 'money',
      align: 'right',
      format: (row) =>
        `${row.direction === 'DEBIT' ? 'DR' : 'CR'} ${formatMoney(row.amount, row.currency)}`,
    },
    {
      key: 'paymentId',
      label: 'Payment',
      type: 'code',
      link: (row) => (row.paymentId ? ['/transactions', row.paymentId] : null),
      hideOn: 'mobile',
    },
  ];

  ngOnInit(): void {
    this.apply();
  }

  protected apply(): void {
    const value = this.filters.getRawValue();
    this.query.set({
      page: 1,
      limit: this.query().limit,
      sort: this.query().sort,
      kind:
        typeof value.kind === 'string' && value.kind
          ? (value.kind as LedgerAccountKind)
          : undefined,
      ownerType:
        typeof value.ownerType === 'string' && value.ownerType
          ? (value.ownerType as LedgerOwnerType)
          : undefined,
      currency:
        typeof value.currency === 'string' && value.currency
          ? (value.currency as Currency)
          : undefined,
    });
    this.load();
  }

  protected reset(): void {
    this.filters.reset({ kind: null, ownerType: null, currency: null });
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
      .listAccounts(this.query())
      .pipe(finalize(() => this.loading.set(false)))
      .subscribe({
        next: (response) => {
          this.rows.set(response.data);
          this.pagination.set(response.pagination ?? null);
        },
        error: (error: unknown) => {
          this.rows.set([]);
          this.loadError.set(
            error instanceof Error ? error.message : 'Could not load the accounts',
          );
        },
      });
  }

  protected openAccount(account: LedgerAccount): void {
    this.selected.set(account);
    this.entries.set([]);
    this.entriesPagination.set(null);
    this.entriesQuery.set({ page: 1, limit: DEFAULT_PAGE_SIZE });
    this.drawerOpen.set(true);
    this.loadEntries();
  }

  protected onEntriesPage(event: PageChangeEvent): void {
    this.entriesQuery.update((query) => ({ ...query, ...event }));
    this.loadEntries();
  }

  protected loadEntries(): void {
    const account = this.selected();
    if (!account) {
      return;
    }
    this.entriesLoading.set(true);
    this.service
      .listAccountEntries(account.id, this.entriesQuery())
      .pipe(finalize(() => this.entriesLoading.set(false)))
      .subscribe({
        next: (response) => {
          this.entries.set(response.data);
          this.entriesPagination.set(response.pagination ?? null);
        },
        error: () => this.entries.set([]),
      });
  }
}
