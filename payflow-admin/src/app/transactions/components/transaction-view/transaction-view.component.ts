import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { Subscription, finalize, switchMap, takeWhile, timer } from 'rxjs';

import { MENU_PERMISSIONS, PAGE_PERMISSIONS } from '../../../app.permissions';
import {
  PfBadgeComponent,
  PfButtonComponent,
  PfCardComponent,
  PfConfirmationDialogComponent,
  PfCopyButtonComponent,
  PfEmptyStateComponent,
  PfNotificationBannerComponent,
  PfSpinnerComponent,
  PfTab,
  PfTableCellDirective,
  PfTableColumn,
  PfTableComponent,
  PfTableExpandDirective,
  PfTabsComponent,
  PfTimelineComponent,
} from '../../../shared/components';
import {
  GatewayOption,
  LedgerLine,
  LedgerTransaction,
  PaymentDetail,
  WebhookDelivery,
} from '../../../shared/models';
import { MoneyPipe } from '../../../shared/pipes';
import {
  ApiService,
  SimpleAccessService,
  ToasterService,
  UserService,
} from '../../../shared/services';
import { formatDisplayDateTimeSeconds, humanize, newIdempotencyKey } from '../../../shared/utils';
import { environment } from '../../../../environments/environment';
import { AuditRow, RefundRow, TransactionsService, WebhookRow } from '../../transactions.service';
import { AttemptChainComponent } from '../attempt-chain/attempt-chain.component';
import { CapturePaymentComponent } from '../capture-payment/capture-payment.component';
import { RefundAmountComponent } from '../refund-amount/refund-amount.component';
import { RoutingDecisionComponent } from '../routing-decision/routing-decision.component';
import { StatusChangeComponent } from '../status-change/status-change.component';
import { TransactionChargebackComponent } from '../transaction-chargeback/transaction-chargeback.component';

export type TransactionViewTab = 'overview' | 'audit' | 'chargeback' | 'routing' | 'ledger';

/**
 * One transaction: Overview (details, customer, merchant, order journey), Transaction Audit
 * (audit trail, sync / capture / void, refunds, webhooks), Routing and Ledger entries.
 * Used inside the list's 'View transaction' modal and on /transactions/pageview/:paymentId.
 * Emits `changed` after anything that changes the payment, so the host can reload its list.
 */
@Component({
  selector: 'app-transaction-view',
  standalone: true,
  imports: [
    MoneyPipe,
    AttemptChainComponent,
    CapturePaymentComponent,
    PfBadgeComponent,
    PfButtonComponent,
    PfCardComponent,
    PfConfirmationDialogComponent,
    PfCopyButtonComponent,
    PfEmptyStateComponent,
    PfNotificationBannerComponent,
    PfSpinnerComponent,
    PfTableCellDirective,
    PfTableComponent,
    PfTableExpandDirective,
    PfTabsComponent,
    PfTimelineComponent,
    RefundAmountComponent,
    RoutingDecisionComponent,
    StatusChangeComponent,
    TransactionChargebackComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './transaction-view.component.html',
  styleUrls: ['./transaction-view.component.scss'],
})
export class TransactionViewComponent {
  private readonly service = inject(TransactionsService);
  private readonly router = inject(Router);
  private readonly toaster = inject(ToasterService);
  private readonly simpleAccess = inject(SimpleAccessService);
  private readonly userService = inject(UserService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly document = inject(DOCUMENT);

  /** The transaction to show (`GET /payments/:id`); null shows the 'No transaction selected' card. */
  readonly payment = input<PaymentDetail | null>(null);
  /** The payment changed (refund, capture, void, sync, pending resolved). */
  readonly changed = output<void>();

  protected readonly detail = signal<PaymentDetail | null>(null);
  protected readonly reloading = signal(false);
  protected readonly activeTab = signal<TransactionViewTab>('overview');
  protected readonly gateways = signal<GatewayOption[]>([]);

  protected readonly ledger = signal<LedgerTransaction[]>([]);
  protected readonly ledgerLoading = signal(false);
  protected readonly ledgerError = signal<string | null>(null);
  private ledgerLoadedFor: string | null = null;

  protected readonly deliveries = signal<WebhookDelivery[]>([]);
  protected readonly deliveriesLoading = signal(false);
  private deliveriesLoadedFor: string | null = null;
  protected readonly resending = signal(false);

  protected readonly refundOpen = signal(false);
  protected readonly captureOpen = signal(false);
  protected readonly voidOpen = signal(false);
  protected readonly voiding = signal(false);
  protected readonly syncing = signal(false);
  private voidKey = newIdempotencyKey();
  private pollSubscription: Subscription | null = null;

  protected readonly canEdit = computed(() =>
    this.simpleAccess.can(MENU_PERMISSIONS.transactions, 'Edit'),
  );
  /** Role Management: 'View' + 'Order Journey' on Payments > Transactions. */
  protected readonly canViewOrderJourney = computed(
    () =>
      this.simpleAccess.can(MENU_PERMISSIONS.transactions, 'View') &&
      this.simpleAccess.can(MENU_PERMISSIONS.transactions, 'Order Journey'),
  );
  protected readonly statusChangeOpen = signal(false);
  /** Staff only: the API refuses manual status changes and chargeback writes for merchant users. */
  protected readonly isStaff = computed(() => this.userService.isStaff());
  protected readonly showChargebackTab = computed(() =>
    this.service.showsChargebackTab(this.detail()),
  );
  protected readonly canViewLedger = computed(() =>
    this.userService.canViewPage(PAGE_PERMISSIONS.ledgerTransactions),
  );
  protected readonly canViewWebhooks = computed(() =>
    this.userService.canViewPage(PAGE_PERMISSIONS.webhookDeliveries),
  );
  protected readonly canResendWebhook = computed(() =>
    this.userService.canWritePage(PAGE_PERMISSIONS.webhookDeliveries),
  );
  protected readonly pollSeconds = Math.round(environment.pollIntervalMs / 1000);

  protected readonly tabs = computed<PfTab[]>(() => {
    const tabs: PfTab[] = [
      { id: 'overview', label: 'Overview', icon: 'file-text' },
      { id: 'audit', label: 'Transaction audit', icon: 'activity' },
    ];
    if (this.showChargebackTab()) {
      tabs.push({ id: 'chargeback', label: 'Chargeback', icon: 'alert-triangle' });
    }
    tabs.push({ id: 'routing', label: 'Routing', icon: 'routing' });
    if (this.canViewLedger()) {
      tabs.push({ id: 'ledger', label: 'Ledger entries', icon: 'ledger' });
    }
    return tabs;
  });

  // ── Overview ──────────────────────────────────────────────────────────────

  protected readonly amountText = computed(() => this.service.formatMajor(this.detail()?.amount));
  protected readonly orderSource = computed(() => {
    const payment = this.detail();
    return payment ? this.service.orderSourceLabel(payment) : '-';
  });
  protected readonly declaredMethod = computed(() => {
    const payment = this.detail();
    return payment ? this.service.methodLabel(payment) : '-';
  });
  protected readonly paidWith = computed(() =>
    this.service.paidMethodLabel(this.detail()?.paidMethod),
  );
  protected readonly initiatedOn = computed(() =>
    formatDisplayDateTimeSeconds(this.detail()?.createdAt),
  );
  protected readonly acquirer = computed(() =>
    this.service.acquirerName(this.detail()?.gatewayCode, this.gateways()),
  );
  protected readonly merchantName = computed(() => {
    const payment = this.detail();
    if (!payment) {
      return '-';
    }
    const own = this.userService.merchant();
    if (own && own.id === payment.merchantId) {
      return own.name;
    }
    return (
      this.userService.merchants().find((merchant) => merchant.id === payment.merchantId)?.name ??
      payment.merchantId
    );
  });
  protected readonly journey = computed(() =>
    this.service.journeyItems(this.detail()?.events ?? [], this.gateways()),
  );
  protected readonly isPending = computed(() => this.detail()?.status === 'PENDING');
  /** Hosted checkout link while the payment waits for the customer (nextAction redirect). */
  protected readonly checkout = computed(() => {
    const payment = this.detail();
    return payment ? this.service.checkoutLink(payment) : null;
  });
  protected readonly pendingMessage = computed(() => {
    const acquirer = this.acquirer();
    const refresh = `This view refreshes every ${this.pollSeconds} seconds until the status is final.`;
    const checkout = this.checkout();
    if (checkout && !checkout.expired) {
      return `${acquirer} is waiting for the customer to pay on the hosted checkout page. ${refresh}`;
    }
    if (checkout?.expired) {
      return `The hosted checkout link has expired; ${acquirer} is asked for the final status. ${refresh}`;
    }
    return `${acquirer} holds this payment as pending. ${refresh}`;
  });

  // ── Transaction Audit ─────────────────────────────────────────────────────

  protected readonly auditRows = computed(() =>
    this.service.auditRows(this.detail()?.events ?? []),
  );
  protected readonly refundable = computed(() => {
    const payment = this.detail();
    return payment ? this.service.refundableAmount(payment) : 0;
  });
  protected readonly showRefunds = computed(() => {
    const payment = this.detail();
    return (
      !!payment &&
      this.userService.canViewPage(PAGE_PERMISSIONS.refunds) &&
      this.service.showsRefundPanel(payment)
    );
  });
  protected readonly refundRows = computed(() => {
    const payment = this.detail();
    return payment ? this.service.refundRows(payment, payment.refunds) : [];
  });
  protected readonly webhookRows = computed(() => this.service.webhookRows(this.deliveries()));
  protected readonly replayTarget = computed(() =>
    this.service.latestReplayableDelivery(this.deliveries()),
  );
  protected readonly actions = computed(() => {
    const payment = this.detail();
    const edit = this.canEdit();
    return {
      sync: !!payment && edit && this.service.canSync(payment),
      capture: !!payment && edit && this.service.canCapture(payment),
      void: !!payment && edit && this.service.canVoid(payment),
      changeStatus: !!payment && edit && this.isStaff() && this.service.canChangeStatus(payment),
      refund:
        !!payment &&
        edit &&
        this.userService.canWritePage(PAGE_PERMISSIONS.refunds) &&
        this.refundable() > 0,
    };
  });

  protected readonly auditColumns: PfTableColumn<AuditRow>[] = [
    { key: 'executedAt', label: 'Executed at', type: 'date', dateFormat: 'precise' },
    { key: 'message', label: 'Message' },
    { key: 'prevStatus', label: 'Previous status' },
    { key: 'status', label: 'Status' },
    { key: 'executedBy', label: 'Executed by', hideOn: 'mobile' },
  ];

  protected readonly refundColumns: PfTableColumn<RefundRow>[] = [
    { key: 'createdAt', label: 'Created at', type: 'date', dateFormat: 'precise' },
    {
      key: 'amount',
      label: 'Amount',
      align: 'right',
      format: (row) => this.service.formatMajor(row.amount),
    },
    {
      key: 'totalAmount',
      label: 'Total amount',
      align: 'right',
      format: (row) => this.service.formatMajor(row.totalAmount),
    },
    {
      key: 'remainingAmount',
      label: 'Remaining amount',
      align: 'right',
      format: (row) => this.service.formatMajor(row.remainingAmount),
    },
    { key: 'reason', label: 'Reason', hideOn: 'mobile' },
    { key: 'status', label: 'Status', type: 'badge', badgeDomain: 'refund' },
  ];

  protected readonly webhookColumns: PfTableColumn<WebhookRow>[] = [
    { key: 'createdAt', label: 'Created at', type: 'date', dateFormat: 'precise' },
    { key: 'event', label: 'Event', type: 'code' },
    { key: 'endpoint', label: 'Endpoint', hideOn: 'tablet' },
    { key: 'response', label: 'Response' },
    { key: 'attempts', label: 'Attempts', align: 'right', hideOn: 'mobile' },
    { key: 'status', label: 'Status', type: 'badge', badgeDomain: 'webhook-delivery' },
  ];

  // ── Routing / Ledger ──────────────────────────────────────────────────────

  protected readonly attemptSteps = computed(() => {
    const payment = this.detail();
    return payment ? this.service.attemptSteps(payment.attempts, payment) : [];
  });
  protected readonly routingView = computed(() => {
    const payment = this.detail();
    if (!payment) {
      return null;
    }
    return this.service.routingView(payment.routing, {
      amount: payment.amount,
      currency: payment.currency,
      gateways: this.gateways(),
      attempts: payment.attempts,
      finalGateway: payment.gatewayCode,
    });
  });

  protected readonly ledgerColumns: PfTableColumn<LedgerTransaction>[] = [
    { key: 'type', label: 'Type', format: (row) => humanize(row.type) },
    { key: 'description', label: 'Description', hideOn: 'mobile' },
    { key: 'totalAmount', label: 'Amount', type: 'money', align: 'right' },
    { key: 'postedAt', label: 'Posted', type: 'date', dateFormat: 'precise' },
  ];

  protected readonly lineColumns: PfTableColumn<LedgerLine>[] = [
    { key: 'accountCode', label: 'Account', type: 'code' },
    { key: 'direction', label: 'Side' },
    { key: 'amount', label: 'Amount', type: 'money', align: 'right' },
  ];

  constructor() {
    effect(() => {
      const payment = this.payment();
      untracked(() => this.show(payment));
    });
    this.service
      .gateways()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((gateways) => this.gateways.set(gateways));
    this.destroyRef.onDestroy(() => this.stopPolling());
  }

  protected onTabChange(tab: string): void {
    this.activeTab.set(tab as TransactionViewTab);
    this.loadTabData();
  }

  /** Reads the payment again (after an action, or the Reload button). */
  protected reload(): void {
    const id = this.detail()?.id;
    if (!id || this.reloading()) {
      return;
    }
    this.reloading.set(true);
    this.service
      .detail(id)
      .pipe(finalize(() => this.reloading.set(false)))
      .subscribe({
        next: (detail) => {
          if (detail.id !== this.detail()?.id) {
            return;
          }
          this.detail.set(detail);
          this.syncPolling();
          this.refreshLoadedTabs();
        },
        error: () => undefined,
      });
  }

  // ── Actions ───────────────────────────────────────────────────────────────

  protected sync(): void {
    const payment = this.detail();
    if (!payment || this.syncing()) {
      return;
    }
    this.syncing.set(true);
    this.service
      .sync(payment.id)
      .pipe(finalize(() => this.syncing.set(false)))
      .subscribe({
        next: (response) => {
          const changed = response.data.status !== payment.status;
          this.toaster.info(
            changed
              ? `Status updated: ${humanize(response.data.status)}`
              : 'The acquirer still reports the payment as pending',
          );
          this.afterChange();
        },
        error: () => undefined,
      });
  }

  protected openStatusChange(): void {
    this.statusChangeOpen.set(true);
  }

  protected openCapture(): void {
    this.captureOpen.set(true);
  }

  protected openRefund(): void {
    this.refundOpen.set(true);
  }

  protected openVoid(): void {
    this.voidKey = newIdempotencyKey();
    this.voidOpen.set(true);
  }

  protected confirmVoid(): void {
    const payment = this.detail();
    if (!payment || this.voiding()) {
      return;
    }
    this.voiding.set(true);
    this.service
      .cancel(payment.id, { reason: 'Voided from the panel' }, this.voidKey)
      .pipe(finalize(() => this.voiding.set(false)))
      .subscribe({
        next: (response) => {
          this.toaster.success(response.message || 'Payment cancelled');
          this.voidOpen.set(false);
          this.afterChange();
        },
        error: () => {
          // The interceptor showed the reason; keep the dialog open so the user can retry.
        },
      });
  }

  /** Capture or refund finished (the refund result popup was closed). */
  protected afterChange(): void {
    this.reload();
    this.changed.emit();
  }

  /** Opens the PayFlow-hosted checkout page of this payment in a new tab. */
  protected openCheckout(): void {
    const link = this.checkout();
    if (link && !link.expired) {
      this.document.defaultView?.open(link.url, '_blank', 'noopener,noreferrer');
    }
  }

  /** Replays the newest delivery that can be replayed. */
  protected resendWebhook(): void {
    const target = this.replayTarget();
    if (!target || this.resending()) {
      return;
    }
    this.resending.set(true);
    this.service
      .replayDelivery(target.id)
      .pipe(finalize(() => this.resending.set(false)))
      .subscribe({
        next: (response) => {
          this.toaster.success(response.message || 'Webhook resent');
          this.loadDeliveries(true);
        },
        error: () => undefined,
      });
  }

  protected openDelivery(row: WebhookRow): void {
    void this.router.navigate(['/webhooks', 'deliveries', row.id]);
  }

  protected loadLedger(force = false): void {
    const id = this.detail()?.id;
    if (!id || !this.canViewLedger() || (!force && this.ledgerLoadedFor === id)) {
      return;
    }
    this.ledgerLoadedFor = id;
    this.ledgerLoading.set(true);
    this.ledgerError.set(null);
    this.service
      .ledgerTransactions(id)
      .pipe(finalize(() => this.ledgerLoading.set(false)))
      .subscribe({
        next: (transactions) => {
          if (id === this.detail()?.id) {
            this.ledger.set(transactions);
          }
        },
        error: (error: unknown) => {
          this.ledger.set([]);
          this.ledgerError.set(ApiService.toApiError(error).message);
        },
      });
  }

  // ── Internals ─────────────────────────────────────────────────────────────

  /** A new payment was passed in: start again on Overview. */
  private show(payment: PaymentDetail | null): void {
    const sameId = !!payment && payment.id === this.detail()?.id;
    this.detail.set(payment);
    if (!sameId) {
      this.stopPolling();
      this.activeTab.set('overview');
      this.ledger.set([]);
      this.ledgerError.set(null);
      this.ledgerLoadedFor = null;
      this.deliveries.set([]);
      this.deliveriesLoadedFor = null;
      this.refundOpen.set(false);
      this.captureOpen.set(false);
      this.voidOpen.set(false);
      this.statusChangeOpen.set(false);
    }
    if (this.activeTab() === 'chargeback' && !this.service.showsChargebackTab(payment)) {
      this.activeTab.set('overview');
    }
    this.syncPolling();
  }

  private loadTabData(): void {
    if (this.activeTab() === 'audit') {
      this.loadDeliveries();
    } else if (this.activeTab() === 'ledger') {
      this.loadLedger();
    }
  }

  private refreshLoadedTabs(): void {
    if (this.ledgerLoadedFor) {
      this.loadLedger(true);
    }
    if (this.deliveriesLoadedFor) {
      this.loadDeliveries(true);
    }
  }

  private loadDeliveries(force = false): void {
    const id = this.detail()?.id;
    if (!id || !this.canViewWebhooks() || (!force && this.deliveriesLoadedFor === id)) {
      return;
    }
    this.deliveriesLoadedFor = id;
    this.deliveriesLoading.set(true);
    this.service
      .webhookDeliveries(id)
      .pipe(finalize(() => this.deliveriesLoading.set(false)))
      .subscribe({
        next: (deliveries) => {
          if (id === this.detail()?.id) {
            this.deliveries.set(deliveries);
          }
        },
        error: () => this.deliveries.set([]),
      });
  }

  private syncPolling(): void {
    const payment = this.detail();
    if (payment && this.service.isPending(payment)) {
      this.startPolling(payment.id);
    } else {
      this.stopPolling();
    }
  }

  /** While the acquirer holds the payment, re-read it until the status is final. */
  private startPolling(id: string): void {
    if (this.pollSubscription && !this.pollSubscription.closed) {
      return;
    }
    this.pollSubscription = timer(environment.pollIntervalMs, environment.pollIntervalMs)
      .pipe(
        switchMap(() => this.service.detail(id, { skipErrorToast: true })),
        takeWhile((detail) => this.service.isPending(detail), true),
      )
      .subscribe({
        next: (detail) => {
          if (detail.id !== this.detail()?.id) {
            return;
          }
          this.detail.set(detail);
          if (!this.service.isPending(detail)) {
            this.toaster.info(`Payment ${humanize(detail.status).toLowerCase()}`, {
              detail: 'The acquirer resolved the pending payment.',
            });
            this.refreshLoadedTabs();
            this.changed.emit();
          }
        },
        error: () => this.stopPolling(),
      });
  }

  private stopPolling(): void {
    this.pollSubscription?.unsubscribe();
    this.pollSubscription = null;
  }
}
