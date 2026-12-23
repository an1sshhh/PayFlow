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
import { Subscription, finalize } from 'rxjs';

import { MENU_PERMISSIONS } from '../../app.permissions';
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
} from '../../shared/components';
import {
  Currency,
  DEFAULT_CURRENCY,
  PageChangeEvent,
  Pagination,
  SelectOption,
} from '../../shared/models/common.model';
import { GatewayTransaction } from '../../shared/models/gateway.model';
import { PendingSettlement } from '../../shared/models/settlement.model';
import { SimpleAccessService } from '../../shared/services/simple-access.service';
import { humanize, istTodayValue } from '../../shared/utils';
import {
  NewSettlementPrefill,
  SETTLEMENT_PAGE_SIZE,
  SettlementFilterValue,
  SettlementTab,
} from '../../settlements/settlements.service';
import { SettlementSearchComponent } from './components/settlement-search/settlement-search.component';
import { SettlementViewComponent } from './components/settlement-view/settlement-view.component';
import { ReportSettlementRow, SettlementViewTarget } from './report-settlements.models';
import { ReportSettlementsService } from './report-settlements.service';

/**
 * Reports > Settlements: 'Unsettled Transactions' / 'Settled Transactions' tabs, the Date Range /
 * Acquirer / Settlement Currency filters, Reset, New Settlement ('Search Settlements' modal),
 * 'Settlements Data' with the record count, and Settlement Details (View, and Edit to record
 * how a settlement was paid out).
 */
@Component({
  selector: 'app-report-settlements',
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
    SettlementSearchComponent,
    SettlementViewComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './report-settlements.component.html',
  styleUrls: ['./report-settlements.component.scss'],
})
export class ReportSettlementsComponent implements OnInit {
  private readonly service = inject(ReportSettlementsService);
  private readonly simpleAccess = inject(SimpleAccessService);
  private readonly fb = inject(FormBuilder);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly permission = MENU_PERMISSIONS.reportSettlements;
  protected readonly canEdit = computed(() => this.simpleAccess.can(this.permission, 'Edit'));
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
  protected readonly applied = signal<SettlementFilterValue>(this.filterValue());

  protected readonly loading = signal(false);
  protected readonly pendingRows = signal<PendingSettlement[]>([]);
  protected readonly transactionRows = signal<GatewayTransaction[]>([]);
  protected readonly settledRows = signal<ReportSettlementRow[]>([]);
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
    this.shownCount()
      ? this.service.recordsLabel(
          this.shownCount(),
          this.showPending() ? null : (this.pagination()?.totalItems ?? null),
        )
      : '',
  );
  protected readonly emptyMessage = computed(() => this.service.emptyMessage(this.tab()));

  // Modals
  protected readonly searchOpen = signal(false);
  protected readonly searchBusy = signal(false);
  protected readonly searchPrefill = signal<NewSettlementPrefill | null>(null);
  protected readonly viewOpen = signal(false);
  protected readonly viewTarget = signal<SettlementViewTarget | null>(null);
  protected readonly viewBusy = signal(false);
  protected readonly viewTitle = computed(() => {
    const target = this.viewTarget();
    return target ? `Settlement details - ${target.acquirerName}` : 'Settlement details';
  });

  protected readonly pendingColumns: PfTableColumn<PendingSettlement>[] = [
    { key: 'gatewayCode', label: 'Acquirer', format: (row) => this.acquirerName(row.gatewayCode) },
    { key: 'currency', label: 'Currency', hideOn: 'mobile' },
    { key: 'paymentCount', label: 'Payments', type: 'number', align: 'right', hideOn: 'mobile' },
    { key: 'refundCount', label: 'Refunds', type: 'number', align: 'right', hideOn: 'mobile' },
    { key: 'grossAmount', label: 'Gross amount', type: 'money', align: 'right', hideOn: 'tablet' },
    { key: 'feeAmount', label: 'Fees', type: 'money', align: 'right', hideOn: 'tablet' },
    { key: 'netAmount', label: 'Net amount', type: 'money', align: 'right' },
  ];
  protected readonly pendingActions: PfTableAction<PendingSettlement>[] = [
    {
      id: 'edit',
      label: 'Settle',
      icon: 'settlement',
      hidden: () => !this.canEdit(),
      disabled: (row) => !this.service.hasPending(row),
    },
    { id: 'view', label: 'View transactions', icon: 'eye' },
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

  protected readonly settledColumns: PfTableColumn<ReportSettlementRow>[] = [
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
    { key: 'utrId', label: 'UTR ID', mono: true, emptyText: '-', hideOn: 'tablet' },
  ];
  protected readonly settledActions: PfTableAction<ReportSettlementRow>[] = [
    {
      id: 'edit',
      label: 'Edit',
      icon: 'edit',
      hidden: (row) => !this.canEdit() || !this.service.canEditSettlement(row),
    },
    { id: 'view', label: 'View', icon: 'eye' },
  ];

  ngOnInit(): void {
    this.service
      .acquirerOptions()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((options) => this.acquirers.set(options));
    // Every filter change reloads from page 1 (no Apply button, like the reference filters).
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
      { from: this.today, to: this.today, gatewayCode: null, currency: DEFAULT_CURRENCY },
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
    if (event.action === 'edit') {
      this.openSearch(event.row.gatewayCode, event.row.currency);
    } else if (event.action === 'view') {
      this.filters.patchValue({ gatewayCode: event.row.gatewayCode });
    }
  }

  protected onSettledAction(event: PfTableActionEvent<ReportSettlementRow>): void {
    const action = event.action === 'edit' ? 'edit' : 'view';
    this.viewTarget.set(this.service.viewTarget(event.row, action, this.acquirers()));
    this.viewOpen.set(true);
  }

  /** New Settlement: the 'Search Settlements' modal, prefilled with the filters. */
  protected openSearch(gatewayCode: string | null = null, currency: Currency | null = null): void {
    const value = this.filterValue();
    this.searchPrefill.set({
      from: value.from,
      to: value.to,
      gatewayCode: gatewayCode ?? value.gatewayCode,
      currency: currency ?? value.currency,
    });
    this.searchOpen.set(true);
  }

  protected closeSearch(): void {
    this.searchOpen.set(false);
  }

  protected onSettlementCreated(): void {
    this.searchOpen.set(false);
    this.tab.set('settled');
    this.reload();
  }

  protected closeView(): void {
    this.viewOpen.set(false);
  }

  protected onSettlementUpdated(): void {
    this.viewOpen.set(false);
    this.load();
  }

  /** Closing a modal any way (Escape, backdrop, close button) reloads the list. */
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
        .settled(value, this.page(), this.limit())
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
        .unsettledTransactions(value.gatewayCode, value, this.page(), this.limit())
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
          this.pendingRows.set(rows);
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
