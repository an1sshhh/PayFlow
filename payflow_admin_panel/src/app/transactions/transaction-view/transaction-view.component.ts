import { DOCUMENT } from '@angular/common';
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
import { ActivatedRoute, Router } from '@angular/router';
import { Subscription, finalize, switchMap, takeWhile, timer } from 'rxjs';

import { PAGE_PERMISSIONS } from '../../app.permissions';
import {
  BreadcrumbItem,
  PfBadgeComponent,
  PfButtonComponent,
  PfCardComponent,
  PfConfirmationDialogComponent,
  PfEmptyStateComponent,
  PfJsonViewerComponent,
  PfListViewComponent,
  PfNotificationBannerComponent,
  PfPageHeaderComponent,
  PfStatsWidgetComponent,
  PfTab,
  PfTableCellDirective,
  PfTableColumn,
  PfTableComponent,
  PfTableExpandDirective,
  PfTabsComponent,
  PfTimelineComponent,
} from '../../shared/components';
import { GatewayOption, LedgerLine, LedgerTransaction, PaymentDetail, Refund } from '../../shared/models';
import { DatePipe, MoneyPipe } from '../../shared/pipes';
import { ApiService, ToasterService, UserService } from '../../shared/services';
import { formatMoney, gatewayLabel, humanize, newIdempotencyKey } from '../../shared/utils';
import { environment } from '../../../environments/environment';
import { AttemptChainComponent } from '../attempt-chain/attempt-chain.component';
import { CapturePaymentComponent } from '../capture-payment/capture-payment.component';
import { RefundAmountComponent } from '../refund-amount/refund-amount.component';
import { RoutingDecisionComponent } from '../routing-decision/routing-decision.component';
import { TransactionsService } from '../transactions.service';

type DetailTab = 'refunds' | 'ledger' | 'json';

@Component({
  selector: 'app-transaction-view',
  standalone: true,
  imports: [
    DatePipe,
    MoneyPipe,
    AttemptChainComponent,
    CapturePaymentComponent,
    PfBadgeComponent,
    PfButtonComponent,
    PfCardComponent,
    PfConfirmationDialogComponent,
    PfEmptyStateComponent,
    PfJsonViewerComponent,
    PfListViewComponent,
    PfNotificationBannerComponent,
    PfPageHeaderComponent,
    PfStatsWidgetComponent,
    PfTableCellDirective,
    PfTableComponent,
    PfTableExpandDirective,
    PfTabsComponent,
    PfTimelineComponent,
    RefundAmountComponent,
    RoutingDecisionComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './transaction-view.component.html',
  styleUrls: ['./transaction-view.component.scss'],
})
export class TransactionViewComponent implements OnInit {
  private readonly service = inject(TransactionsService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly toaster = inject(ToasterService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly document = inject(DOCUMENT);
  protected readonly userService = inject(UserService);

  protected readonly paymentId = signal('');
  protected readonly detail = signal<PaymentDetail | null>(null);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly notFound = signal(false);
  protected readonly gateways = signal<GatewayOption[]>([]);

  protected readonly ledger = signal<LedgerTransaction[]>([]);
  protected readonly ledgerLoading = signal(false);
  protected readonly ledgerError = signal<string | null>(null);

  protected readonly activeTab = signal<DetailTab>('refunds');
  protected readonly refundOpen = signal(false);
  protected readonly captureOpen = signal(false);
  protected readonly voidOpen = signal(false);
  protected readonly voiding = signal(false);
  protected readonly syncing = signal(false);
  private voidKey = newIdempotencyKey();
  private pollSubscription: Subscription | null = null;

  protected readonly canWrite = this.userService.canWritePage(PAGE_PERMISSIONS.transactions);
  protected readonly canViewLedger = this.userService.canViewPage(
    PAGE_PERMISSIONS.ledgerTransactions,
  );
  protected readonly pollSeconds = Math.round(environment.pollIntervalMs / 1000);

  protected readonly breadcrumbs = computed<BreadcrumbItem[]>(() => [
    { label: 'Transactions', link: '/transactions' },
    { label: this.paymentId() },
  ]);
  protected readonly title = computed(() => {
    const payment = this.detail();
    return payment ? formatMoney(payment.amount, payment.currency) : 'Payment';
  });
  protected readonly isPending = computed(() => this.detail()?.status === 'PENDING');
  protected readonly refundable = computed(() => {
    const payment = this.detail();
    return payment ? this.service.refundableAmount(payment) : 0;
  });
  protected readonly actionsAvailable = computed(() => {
    const payment = this.detail();
    return {
      capture: !!payment && this.canWrite && this.service.canCapture(payment),
      void: !!payment && this.canWrite && this.service.canVoid(payment),
      refund: !!payment && this.canWrite && this.service.canRefund(payment),
      sync: !!payment && this.canWrite && this.service.canSync(payment),
    };
  });

  protected readonly detailItems = computed(() => {
    const payment = this.detail();
    return payment ? this.service.detailItems(payment, this.userService.isStaff()) : [];
  });
  protected readonly amountItems = computed(() => {
    const payment = this.detail();
    return payment ? this.service.amountItems(payment) : [];
  });
  protected readonly timeline = computed(() =>
    this.service.timelineItems(this.detail()?.events ?? []),
  );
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
  /** Hosted checkout link while the payment waits for the customer (nextAction redirect). */
  protected readonly checkout = computed(() => {
    const payment = this.detail();
    return payment ? this.service.checkoutLink(payment) : null;
  });
  protected readonly pendingMessage = computed(() => {
    const gateway = gatewayLabel(this.detail()?.gatewayCode);
    const refresh = `This page refreshes every ${this.pollSeconds} seconds until the status is final.`;
    const checkout = this.checkout();
    if (checkout && !checkout.expired) {
      return `${gateway} is waiting for the customer to pay on the hosted checkout page. ${refresh}`;
    }
    if (checkout?.expired) {
      return `The hosted checkout link has expired; ${gateway} is asked for the final status. ${refresh}`;
    }
    return `${gateway} holds this payment as pending. ${refresh}`;
  });
  protected readonly refunds = computed<Refund[]>(() => this.detail()?.refunds ?? []);
  protected readonly failureTitle = computed(() => {
    const failure = this.detail()?.failure;
    return failure ? `Payment failed: ${humanize(failure.code)}` : '';
  });
  protected readonly failureMessage = computed(() => {
    const failure = this.detail()?.failure;
    if (!failure) {
      return '';
    }
    const parts = [failure.message];
    if (failure.gatewayCode) {
      parts.push(`Last gateway: ${gatewayLabel(failure.gatewayCode)}.`);
    }
    parts.push(
      failure.retryable
        ? 'The customer may retry the payment.'
        : 'This was a decline; it was not retried on another gateway.',
    );
    return parts.filter(Boolean).join(' ');
  });

  protected readonly tabs = computed<PfTab[]>(() => {
    const tabs: PfTab[] = [
      { id: 'refunds', label: 'Refunds', icon: 'refund', count: this.refunds().length },
    ];
    if (this.canViewLedger) {
      tabs.push({
        id: 'ledger',
        label: 'Ledger entries',
        icon: 'ledger',
        count: this.ledger().length || null,
      });
    }
    tabs.push({ id: 'json', label: 'Raw JSON', icon: 'code' });
    return tabs;
  });

  protected readonly refundColumns: PfTableColumn<Refund>[] = [
    { key: 'id', label: 'Refund', type: 'code', copyable: true },
    { key: 'amount', label: 'Amount', type: 'money', align: 'right' },
    { key: 'status', label: 'Status', type: 'badge', badgeDomain: 'refund' },
    { key: 'reason', label: 'Reason', hideOn: 'mobile' },
    { key: 'gatewayRefundRef', label: 'Gateway reference', type: 'code', hideOn: 'tablet' },
    { key: 'createdAt', label: 'Created', type: 'date' },
  ];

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

  ngOnInit(): void {
    this.route.paramMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((params) => {
      const id = params.get('paymentId') ?? '';
      this.stopPolling();
      this.paymentId.set(id);
      this.detail.set(null);
      this.ledger.set([]);
      this.load();
    });
    this.service
      .gateways()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((gateways) => this.gateways.set(gateways));
  }

  protected load(): void {
    const id = this.paymentId();
    if (!id) {
      return;
    }
    this.loading.set(true);
    this.error.set(null);
    this.notFound.set(false);
    this.service
      .detail(id, { skipErrorToast: true })
      .pipe(finalize(() => this.loading.set(false)))
      .subscribe({
        next: (detail) => this.applyDetail(detail),
        error: (error: unknown) => {
          const apiError = ApiService.toApiError(error);
          if (apiError.status === 404) {
            this.notFound.set(true);
          } else {
            const reference = apiError.requestId ? ` Request id ${apiError.requestId}.` : '';
            this.error.set(`${apiError.message}${reference}`);
          }
        },
      });
    this.loadLedger();
  }

  protected loadLedger(): void {
    if (!this.canViewLedger || !this.paymentId()) {
      return;
    }
    this.ledgerLoading.set(true);
    this.ledgerError.set(null);
    this.service
      .ledgerTransactions(this.paymentId())
      .pipe(finalize(() => this.ledgerLoading.set(false)))
      .subscribe({
        next: (transactions) => this.ledger.set(transactions),
        error: (error: unknown) => {
          this.ledger.set([]);
          this.ledgerError.set(ApiService.toApiError(error).message);
        },
      });
  }

  protected openRefund(): void {
    this.refundOpen.set(true);
  }

  protected openCapture(): void {
    this.captureOpen.set(true);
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
          this.load();
        },
        error: () => {
          // The interceptor showed the reason; keep the dialog open so the user can retry.
        },
      });
  }

  /** Opens the PayFlow-hosted checkout page of this payment in a new tab. */
  protected openCheckout(): void {
    const link = this.checkout();
    if (link && !link.expired) {
      this.document.defaultView?.open(link.url, '_blank', 'noopener,noreferrer');
    }
  }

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
              : 'The gateway still reports the payment as pending',
          );
          this.load();
        },
        error: () => undefined,
      });
  }

  protected backToList(): void {
    void this.router.navigate(['/transactions']);
  }

  protected onChanged(): void {
    this.load();
  }

  protected onTabChange(tab: string): void {
    this.activeTab.set(tab as DetailTab);
  }

  private applyDetail(detail: PaymentDetail): void {
    this.detail.set(detail);
    if (this.service.isPending(detail)) {
      this.startPolling();
    } else {
      this.stopPolling();
    }
  }

  /** While the gateway holds the payment, re-read it until the status is final. */
  private startPolling(): void {
    if (this.pollSubscription && !this.pollSubscription.closed) {
      return;
    }
    const id = this.paymentId();
    this.pollSubscription = timer(environment.pollIntervalMs, environment.pollIntervalMs)
      .pipe(
        switchMap(() => this.service.detail(id, { skipErrorToast: true })),
        takeWhile((detail) => this.service.isPending(detail), true),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (detail) => {
          if (detail.id !== this.paymentId()) {
            return;
          }
          this.detail.set(detail);
          if (!this.service.isPending(detail)) {
            this.toaster.info(`Payment ${humanize(detail.status).toLowerCase()}`, {
              detail: 'The gateway resolved the pending payment.',
            });
            this.loadLedger();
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
