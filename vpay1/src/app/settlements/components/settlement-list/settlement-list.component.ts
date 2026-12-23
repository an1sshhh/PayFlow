import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  OnInit,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule } from '@angular/forms';
import { Subscription, finalize } from 'rxjs';

import {
  PfButtonComponent,
  PfDatePickerComponent,
  PfModalComponent,
  PfPageHeaderComponent,
  PfSelectComponent,
  PfTab,
  PfTableAction,
  PfTableActionEvent,
  PfTableColumn,
  PfTableComponent,
  PfTabsComponent,
} from '../../../shared/components';
import { RoutePermission } from '../../../shared/models/auth.model';
import {
  Currency,
  DEFAULT_CURRENCY,
  PageChangeEvent,
  Pagination,
  SelectOption,
} from '../../../shared/models/common.model';
import { GatewayTransaction } from '../../../shared/models/gateway.model';
import { PendingSettlement, Settlement } from '../../../shared/models/settlement.model';
import { SimpleAccessService } from '../../../shared/services/simple-access.service';
import { humanize, istTodayValue } from '../../../shared/utils';
import {
  NewSettlementPrefill,
  SETTLEMENT_PAGE_SIZE,
  SettlementFilterValue,
  SettlementTab,
  SettlementsService,
} from '../../settlements.service';
import { EditSettlementComponent } from '../edit-settlement/edit-settlement.component';
import { NewsettlementComponent } from '../newsettlement/newsettlement.component';
import { ViewSettlementComponent } from '../view-settlement/view-settlement.component';

/** Wording that differs between Payments > Settlements and Reports > Settlements. */
export type SettlementListVariant = 'payments' | 'report';

/**
 * The settlements list shared by Payments > Settlements and Reports > Settlements: the
 * 'Unsettled Transactions' / 'Settled Transactions' tabs, the filter row, and the 'New Settlement'
 * and 'View Settlement Details' modals.
 */
@Component({
  selector: 'app-settlement-list',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfButtonComponent,
    PfDatePickerComponent,
    PfModalComponent,
    PfPageHeaderComponent,
    PfSelectComponent,
    PfTableComponent,
    PfTabsComponent,
    EditSettlementComponent,
    NewsettlementComponent,
    ViewSettlementComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './settlement-list.component.html',
  styleUrls: ['./settlement-list.component.scss'],
})
export class SettlementListComponent implements OnInit {
  private readonly service = inject(SettlementsService);
  private readonly simpleAccess = inject(SimpleAccessService);
  private readonly fb = inject(FormBuilder);
  private readonly destroyRef = inject(DestroyRef);

  readonly heading = input<string>('Settlements');
  /** One-line page subtitle under the heading. */
  readonly subtitle = input<string>('');
  readonly variant = input<SettlementListVariant>('payments');
  /** Menu entry whose 'Edit' access shows Settle, Edit and the Approve buttons. */
  readonly permission = input.required<RoutePermission>();

  protected readonly canEdit = computed(() => this.simpleAccess.can(this.permission(), 'Edit'));
  protected readonly isReport = computed(() => this.variant() === 'report');
  protected readonly today = istTodayValue();
  protected readonly currencyOptions = this.service.currencyOptions();
  protected readonly acquirers = signal<SelectOption[]>([]);

  protected readonly tabs: PfTab[] = [
    { id: 'unsettled', label: 'Unsettled transactions', icon: 'clock' },
    { id: 'settled', label: 'Settled transactions', icon: 'check-circle' },
  ];
  protected readonly tab = signal<SettlementTab>('unsettled');

  protected readonly filters = this.fb.nonNullable.group({
    from: [this.today],
    to: [this.today],
    gatewayCode: this.fb.control<string | number | boolean | null>(null),
    currency: this.fb.nonNullable.control<string | number | boolean | null>(DEFAULT_CURRENCY),
  });
  /** Filters of the rows on screen (set on each load). */
  protected readonly applied = signal<SettlementFilterValue>(this.filterValue());

  protected readonly loading = signal(false);
  protected readonly pendingRows = signal<PendingSettlement[]>([]);
  protected readonly transactionRows = signal<GatewayTransaction[]>([]);
  protected readonly settledRows = signal<Settlement[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  private readonly page = signal(1);
  private readonly limit = signal(SETTLEMENT_PAGE_SIZE);
  private request: Subscription | null = null;

  /** Unsettled tab: one row per acquirer until an acquirer is chosen. */
  protected readonly showPending = computed(
    () => this.tab() === 'unsettled' && !this.applied().gatewayCode,
  );
  protected readonly shownCount = computed(() => {
    if (this.tab() === 'settled') {
      return this.settledRows().length;
    }
    return this.showPending() ? this.pendingRows().length : this.transactionRows().length;
  });
  protected readonly recordsLabel = computed(() =>
    this.service.recordsLabel(
      this.shownCount(),
      this.showPending() ? null : (this.pagination()?.totalItems ?? null),
    ),
  );
  protected readonly emptyMessage = computed(() => {
    if (!this.isReport()) {
      return 'No transactions for these filters';
    }
    return this.tab() === 'settled'
      ? 'No settled transactions for these filters'
      : 'No unsettled transactions for these filters';
  });

  // Modals
  protected readonly newOpen = signal(false);
  protected readonly newBusy = signal(false);
  protected readonly newPrefill = signal<NewSettlementPrefill | null>(null);
  protected readonly viewOpen = signal(false);
  protected readonly viewId = signal<string | null>(null);
  protected readonly editOpen = signal(false);
  protected readonly editRow = signal<Settlement | null>(null);
  protected readonly editBusy = signal(false);

  protected readonly pendingColumns: PfTableColumn<PendingSettlement>[] = [
    {
      key: 'gatewayCode',
      label: 'Acquirer',
      format: (row) => this.acquirerName(row.gatewayCode),
    },
    { key: 'currency', label: 'Currency', hideOn: 'mobile' },
    { key: 'paymentCount', label: 'Payments', type: 'number', align: 'right', hideOn: 'mobile' },
    { key: 'refundCount', label: 'Refunds', type: 'number', align: 'right', hideOn: 'mobile' },
    {
      key: 'grossAmount',
      label: 'Gross amount',
      type: 'money',
      align: 'right',
      hideOn: 'tablet',
    },
    { key: 'feeAmount', label: 'Fees', type: 'money', align: 'right', hideOn: 'tablet' },
    { key: 'netAmount', label: 'Net amount', type: 'money', align: 'right' },
  ];
  protected readonly pendingActions: PfTableAction<PendingSettlement>[] = [
    {
      id: 'settle',
      label: 'Settle',
      icon: 'settlement',
      hidden: () => !this.canEdit(),
      disabled: (row) => !this.service.hasPending(row),
    },
  ];

  protected readonly transactionColumns: PfTableColumn<GatewayTransaction>[] = [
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
      hideOn: 'tablet',
    },
    { key: 'createdAt', label: 'Date', type: 'date', hideOn: 'mobile' },
  ];

  protected readonly settledColumns: PfTableColumn<Settlement>[] = [
    { key: 'reference', label: 'Settlement ID', mono: true, subKey: 'id', subMono: true },
    { key: 'periodStart', label: 'From date', type: 'date', dateFormat: 'date', hideOn: 'tablet' },
    { key: 'periodEnd', label: 'To date', type: 'date', dateFormat: 'date', hideOn: 'tablet' },
    { key: 'currency', label: 'Currency', hideOn: 'mobile' },
    { key: 'netAmount', label: 'Net amount', type: 'money', align: 'right' },
    {
      key: 'gatewayCode',
      label: 'Acquirer',
      format: (row) => this.acquirerName(row.gatewayCode),
      hideOn: 'mobile',
    },
    { key: 'status', label: 'Status', type: 'badge', badgeDomain: 'settlement' },
  ];
  protected readonly settledActions: PfTableAction<Settlement>[] = [
    // 'Edit' records how the settlement was paid out (Payments > Settlements only).
    {
      id: 'edit',
      label: 'Edit',
      icon: 'edit',
      hidden: () => !this.canEdit() || this.isReport(),
    },
    { id: 'view', label: 'View', icon: 'eye' },
  ];

  ngOnInit(): void {
    this.service
      .acquirerOptions()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((options) => this.acquirers.set(options));
    // Every filter change reloads at once from page 1 (no Apply button).
    this.filters.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.reload());
    this.destroyRef.onDestroy(() => this.request?.unsubscribe());
    this.load();
  }

  protected selectTab(tabId: string): void {
    this.tab.set(tabId === 'settled' ? 'settled' : 'unsettled');
    this.reload();
  }

  protected reset(): void {
    this.filters.reset(
      {
        from: this.today,
        to: this.today,
        gatewayCode: null,
        currency: this.filterValue().currency,
      },
      { emitEvent: false },
    );
    this.reload();
  }

  protected onPage(event: PageChangeEvent): void {
    this.page.set(event.page);
    this.limit.set(event.limit);
    this.load();
  }

  protected onPendingAction(event: PfTableActionEvent<PendingSettlement>): void {
    if (event.action === 'settle') {
      this.openNew(event.row.gatewayCode, event.row.currency);
    }
  }

  protected onSettledAction(event: PfTableActionEvent<Settlement>): void {
    if (event.action === 'view') {
      this.viewId.set(event.row.id);
      this.viewOpen.set(true);
    } else if (event.action === 'edit') {
      this.editRow.set(event.row);
      this.editOpen.set(true);
    }
  }

  protected closeEdit(): void {
    this.editOpen.set(false);
    this.load();
  }

  protected openNew(gatewayCode: string | null = null, currency: Currency | null = null): void {
    const value = this.filterValue();
    this.newPrefill.set({
      from: value.from,
      to: value.to,
      gatewayCode: gatewayCode ?? value.gatewayCode,
      currency: currency ?? value.currency,
    });
    this.newOpen.set(true);
  }

  protected closeNew(): void {
    this.newOpen.set(false);
    this.load();
  }

  protected onSaved(): void {
    this.newOpen.set(false);
    this.tab.set('settled');
    this.reload();
  }

  protected closeView(): void {
    this.viewOpen.set(false);
    this.load();
  }

  /** Closing a modal (Escape, backdrop, close button) reloads the list. */
  protected onModalClosed(): void {
    this.load();
  }

  protected load(): void {
    this.request?.unsubscribe();
    const value = this.filterValue();
    this.applied.set(value);
    this.loading.set(true);

    if (this.tab() === 'settled') {
      this.request = this.service
        .list(this.service.settledQuery(value, this.page(), this.limit()))
        .pipe(finalize(() => this.loading.set(false)))
        .subscribe({
          next: (response) => {
            this.settledRows.set(response.data);
            this.pagination.set(response.pagination ?? null);
          },
          error: () => this.clear(),
        });
      return;
    }
    if (value.gatewayCode) {
      this.request = this.service
        .unsettledTransactions(
          value.gatewayCode,
          this.service.unsettledQuery(value, this.page(), this.limit()),
        )
        .pipe(finalize(() => this.loading.set(false)))
        .subscribe({
          next: (response) => {
            this.transactionRows.set(response.data);
            this.pagination.set(response.pagination ?? null);
          },
          error: () => this.clear(),
        });
      return;
    }
    this.request = this.service
      .pending(value.currency)
      .pipe(finalize(() => this.loading.set(false)))
      .subscribe({
        next: (rows) => {
          this.pendingRows.set(this.service.sortPending(rows));
          this.pagination.set(null);
        },
        error: () => this.clear(),
      });
  }

  private reload(): void {
    this.page.set(1);
    this.load();
  }

  private clear(): void {
    this.pendingRows.set([]);
    this.transactionRows.set([]);
    this.settledRows.set([]);
    this.pagination.set(null);
  }

  private acquirerName(code: string): string {
    return this.service.acquirerName(code, this.acquirers());
  }

  private filterValue(): SettlementFilterValue {
    const value = this.filters.getRawValue();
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
