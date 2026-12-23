import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  OnInit,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  AbstractControl,
  FormBuilder,
  ReactiveFormsModule,
  ValidationErrors,
  Validators,
} from '@angular/forms';
import { Router } from '@angular/router';
import { finalize } from 'rxjs';

import { MENU_PERMISSIONS } from '../../../app.permissions';
import {
  BreadcrumbItem,
  PfBadgeComponent,
  PfButtonComponent,
  PfCardComponent,
  PfEmptyStateComponent,
  PfFieldGroupComponent,
  PfIconComponent,
  PfInputComponent,
  PfListItem,
  PfListViewComponent,
  PfMultiSelectComponent,
  PfMultiSelectValue,
  PfNotificationBannerComponent,
  PfPageHeaderComponent,
  PfSelectComponent,
  PfTextAreaComponent,
} from '../../../shared/components';
import {
  CARD_NETWORK_OPTIONS,
  CURRENCY_OPTIONS,
  CardNetwork,
  Currency,
  GatewayOption,
  Payment,
  PaymentDetail,
  PaymentMethod,
  SelectOption,
} from '../../../shared/models';
import { DatePipe } from '../../../shared/pipes';
import { ApiService, SimpleAccessService, UserService } from '../../../shared/services';
import {
  MAX_AMOUNT_MINOR,
  applyServerIssues,
  gatewayLabel,
  newIdempotencyKey,
  revealErrors,
  toMinorUnits,
} from '../../../shared/utils';
import { AttemptChainComponent } from '../attempt-chain/attempt-chain.component';
import { RoutingDecisionComponent } from '../routing-decision/routing-decision.component';
import {
  METHOD_OPTIONS,
  TestPaymentFormValue,
  TransactionsService,
} from '../../transactions.service';

/** Amount in major units: required, at most 2 decimals, 0.01 .. the API maximum. */
function amountValidator(control: AbstractControl<string>): ValidationErrors | null {
  const text = (control.value ?? '').trim();
  if (!text) {
    return null;
  }
  const minor = toMinorUnits(text);
  if (minor === null) {
    return { amount: true };
  }
  if (minor < 1 || minor > MAX_AMOUNT_MINOR) {
    return { range: 'Enter an amount between 0.01 and 1,000,000,000.00.' };
  }
  return null;
}

/** Optional return URL: an absolute http(s) URL of at most 2048 characters. */
function returnUrlValidator(control: AbstractControl<string>): ValidationErrors | null {
  const text = (control.value ?? '').trim();
  if (!text) {
    return null;
  }
  if (text.length > 2048) {
    return { returnUrl: 'Use at most 2048 characters.' };
  }
  try {
    const url = new URL(text);
    return url.protocol === 'https:' || url.protocol === 'http:'
      ? null
      : { returnUrl: 'Enter an http or https URL.' };
  } catch {
    return { returnUrl: 'Enter a full URL, e.g. https://shop.example/orders/1001.' };
  }
}

@Component({
  selector: 'app-new-test-payment',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    AttemptChainComponent,
    PfBadgeComponent,
    PfButtonComponent,
    PfCardComponent,
    PfEmptyStateComponent,
    PfFieldGroupComponent,
    PfIconComponent,
    PfInputComponent,
    PfListViewComponent,
    PfMultiSelectComponent,
    PfNotificationBannerComponent,
    PfPageHeaderComponent,
    PfSelectComponent,
    PfTextAreaComponent,
    RoutingDecisionComponent,
    DatePipe,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './new-test-payment.component.html',
  styleUrls: ['./new-test-payment.component.scss'],
})
export class NewTestPaymentComponent implements OnInit {
  private readonly service = inject(TransactionsService);
  private readonly router = inject(Router);
  private readonly fb = inject(FormBuilder);
  private readonly destroyRef = inject(DestroyRef);
  private readonly document = inject(DOCUMENT);
  protected readonly userService = inject(UserService);
  private readonly simpleAccess = inject(SimpleAccessService);

  protected readonly submitting = signal(false);
  protected readonly formError = signal<string | null>(null);
  protected readonly created = signal<Payment | null>(null);
  protected readonly createdMessage = signal('');
  protected readonly result = signal<PaymentDetail | null>(null);
  protected readonly resultLoading = signal(false);
  protected readonly gateways = signal<GatewayOption[]>([]);
  protected readonly gatewaysLoaded = signal(false);
  protected readonly method = signal<PaymentMethod>('card');
  /** Set when the API answered 503 GATEWAY_NOT_CONFIGURED: "<gateway>: not configured" lines. */
  protected readonly notConfigured = signal<string[] | null>(null);
  protected readonly checkoutOpened = signal(false);
  protected readonly lastChecked = signal<Date | null>(null);

  /** Staff on 'All merchants': the form stays disabled until a merchant is picked in the top bar. */
  protected readonly needsMerchant = this.userService.isAllMerchants;
  protected readonly breadcrumbs: BreadcrumbItem[] = [
    { label: 'Transactions', link: '/transactions' },
    { label: 'New test payment' },
  ];

  protected readonly currencyOptions: SelectOption[] = CURRENCY_OPTIONS.map((option) => ({
    value: option.value,
    label: option.label,
  }));
  protected readonly methodOptions = METHOD_OPTIONS;
  protected readonly cardNetworkOptions: SelectOption[] = CARD_NETWORK_OPTIONS.map((option) => ({
    value: option.value,
    label: option.label,
  }));
  protected readonly captureOptions: SelectOption[] = [
    { value: 'auto', label: 'Automatic (authorize and capture)' },
    { value: 'manual', label: 'Manual (authorize only)' },
  ];
  protected readonly gatewayOptions = computed(() =>
    this.service.gatewayPickerOptions(this.gateways()),
  );
  /** Gateways were loaded and none of them can take a payment (disabled or no credentials). */
  protected readonly noUsableGateway = computed(
    () =>
      this.gatewaysLoaded() &&
      this.gateways().length > 0 &&
      this.service.usableGateways(this.gateways()).length === 0,
  );
  protected readonly multipleGateways = computed(() => this.gateways().length > 1);

  private idempotencyKey = newIdempotencyKey();
  private lastAttemptBody: string | null = null;

  protected readonly form = this.fb.group({
    amount: this.fb.nonNullable.control('1000.00', [Validators.required, amountValidator]),
    currency: this.fb.nonNullable.control<Currency>('INR'),
    method: this.fb.nonNullable.control<PaymentMethod>('card'),
    cardNetwork: this.fb.control<CardNetwork | null>('visa'),
    cardLast4: this.fb.nonNullable.control('4242', [Validators.pattern(/^\d{4}$/)]),
    upiVpa: this.fb.nonNullable.control('', [Validators.maxLength(100)]),
    bankCode: this.fb.nonNullable.control('', [Validators.maxLength(20)]),
    walletProvider: this.fb.nonNullable.control('', [Validators.maxLength(40)]),
    captureMode: this.fb.nonNullable.control<'auto' | 'manual'>('auto'),
    orderId: this.fb.nonNullable.control('', [Validators.maxLength(80)]),
    customerName: this.fb.nonNullable.control('', [Validators.maxLength(120)]),
    customerEmail: this.fb.nonNullable.control('', [Validators.email]),
    description: this.fb.nonNullable.control('', [Validators.maxLength(500)]),
    preferredGateway: this.fb.control<string | null>(null),
    excludeGateways: this.fb.nonNullable.control<PfMultiSelectValue[]>([]),
    returnUrl: this.fb.nonNullable.control('', [returnUrlValidator]),
  });

  protected readonly resultItems = computed<PfListItem[]>(() => {
    const payment = this.result() ?? this.created();
    if (!payment) {
      return [];
    }
    return [
      {
        label: 'Payment ID',
        value: payment.id,
        type: 'code',
        copyable: true,
        link: ['/transactions', 'pageview', payment.id],
      },
      { label: 'Amount', value: payment.amount, type: 'money', currency: payment.currency },
      { label: 'Acquirer', value: payment.gatewayCode ? gatewayLabel(payment.gatewayCode) : null },
      { label: 'Attempts', value: payment.attemptCount, type: 'number' },
      {
        label: 'Captured',
        value: payment.amountCaptured,
        type: 'money',
        currency: payment.currency,
      },
      {
        label: 'Fees',
        value: payment.fees?.totalFee ?? 0,
        type: 'money',
        currency: payment.currency,
      },
    ];
  });
  /** The hosted checkout link while the payment waits for the customer. */
  protected readonly checkout = computed(() => {
    const payment = this.result() ?? this.created();
    return payment ? this.service.checkoutLink(payment) : null;
  });
  protected readonly resultSummary = computed(() => {
    const payment = this.result() ?? this.created();
    return payment ? this.service.outcomeSummary(payment) : '';
  });
  protected readonly routingView = computed(() => {
    const payment = this.result();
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
  protected readonly attemptSteps = computed(() => {
    const payment = this.result();
    return payment ? this.service.attemptSteps(payment.attempts, payment) : [];
  });

  constructor() {
    // Follows the top bar: picking (or clearing) a merchant enables (or disables) the form.
    effect(() => {
      if (this.needsMerchant()) {
        this.form.disable({ emitEvent: false });
      } else {
        this.form.enable({ emitEvent: false });
      }
    });
  }

  ngOnInit(): void {
    this.form.controls.method.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((method) => this.method.set(method));
    this.service
      .gateways()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((gateways) => {
        this.gateways.set(gateways);
        this.gatewaysLoaded.set(true);
      });
  }

  protected submit(): void {
    if (this.submitting() || this.needsMerchant()) {
      return;
    }
    const value = this.formValue();
    if (value.preferredGateway && value.excludeGateways.includes(value.preferredGateway)) {
      this.form.controls.preferredGateway.setErrors({
        conflict: 'The preferred acquirer cannot also be excluded.',
      });
      this.form.controls.preferredGateway.markAsTouched();
    }
    if (this.form.invalid) {
      revealErrors(this.form);
      return;
    }
    const body = this.service.buildCreatePaymentRequest(value);
    if (!body) {
      this.form.controls.amount.setErrors({ amount: true });
      revealErrors(this.form);
      return;
    }
    // Same body as the last failed try = a retry: keep the key so the API never double-charges.
    const serialized = JSON.stringify(body);
    if (this.lastAttemptBody !== null && this.lastAttemptBody !== serialized) {
      this.idempotencyKey = newIdempotencyKey();
    }
    this.lastAttemptBody = serialized;

    this.submitting.set(true);
    this.formError.set(null);
    this.notConfigured.set(null);
    this.created.set(null);
    this.result.set(null);
    this.checkoutOpened.set(false);
    this.lastChecked.set(null);
    this.service
      .create(body, this.idempotencyKey)
      .pipe(finalize(() => this.submitting.set(false)))
      .subscribe({
        next: (response) => {
          this.created.set(response.data);
          this.createdMessage.set(response.message);
          // The submission is complete: the next one is a new payment.
          this.idempotencyKey = newIdempotencyKey();
          this.lastAttemptBody = null;
          this.loadResult(response.data.id);
        },
        error: (error: unknown) => {
          const apiError = ApiService.toApiError(error);
          if (this.service.isNotConfiguredError(apiError)) {
            // Nothing was stored: the same body may be sent again once keys are set.
            this.notConfigured.set(this.service.notConfiguredGateways(apiError.details));
            return;
          }
          const unmatched = applyServerIssues(this.form, this.mapIssues(apiError.issues));
          if (!apiError.isValidation || unmatched.length) {
            const details: string[] = [apiError.message];
            const min = apiError.details?.['minAmount'];
            const max = apiError.details?.['maxAmount'];
            if (
              apiError.code === 'AMOUNT_OUT_OF_RANGE' &&
              typeof min === 'number' &&
              typeof max === 'number'
            ) {
              details.push(
                `Allowed: ${this.service.toAmountInput(min)} to ${this.service.toAmountInput(max)}.`,
              );
            }
            if (unmatched.length) {
              details.push(unmatched.map((issue) => `${issue.path}: ${issue.message}`).join('; '));
            }
            if (apiError.status >= 500 && apiError.requestId) {
              details.push(`Request id ${apiError.requestId}.`);
            }
            this.formError.set(details.join(' '));
          }
        },
      });
  }

  protected loadResult(paymentId: string): void {
    this.resultLoading.set(true);
    this.service
      .detail(paymentId, { skipErrorToast: true })
      .pipe(finalize(() => this.resultLoading.set(false)))
      .subscribe({
        next: (detail) => {
          this.result.set(detail);
          this.lastChecked.set(new Date());
        },
        error: () => this.result.set(null),
      });
  }

  /** Opens the PayFlow-hosted checkout page in a new tab (the customer's view of the payment). */
  protected openCheckout(): void {
    const link = this.checkout();
    if (!link || link.expired) {
      return;
    }
    this.document.defaultView?.open(link.url, '_blank', 'noopener,noreferrer');
    this.checkoutOpened.set(true);
  }

  /** Reads the payment again (after the customer finished or closed the checkout page). */
  protected refreshStatus(): void {
    const payment = this.created();
    if (payment && !this.resultLoading()) {
      this.loadResult(payment.id);
    }
  }

  protected openGatewayConfig(): void {
    void this.router.navigate(['/acquirer-config']);
  }

  /** Edit page of the active merchant on its ACQUIRERS tab (staff with Merchant List access). */
  protected readonly merchantCredentialsLink = computed<string | null>(() => {
    const merchantId = this.userService.activeMerchantId();
    return merchantId && this.simpleAccess.can(MENU_PERMISSIONS.merchants, 'Edit')
      ? merchantId
      : null;
  });

  protected openMerchantCredentials(merchantId: string): void {
    void this.router.navigate(['/merchant-route', 'edit', merchantId], {
      queryParams: { tab: 'acquirers' },
    });
  }

  protected openPayment(): void {
    const payment = this.created();
    if (payment) {
      void this.router.navigate(['/transactions', 'pageview', payment.id]);
    }
  }

  protected newPayment(): void {
    this.created.set(null);
    this.result.set(null);
    this.formError.set(null);
    this.notConfigured.set(null);
    this.checkoutOpened.set(false);
    this.lastChecked.set(null);
    this.idempotencyKey = newIdempotencyKey();
    this.lastAttemptBody = null;
  }

  private formValue(): TestPaymentFormValue {
    const raw = this.form.getRawValue();
    return {
      ...raw,
      excludeGateways: raw.excludeGateways.map(String),
    };
  }

  /** API issue paths (`methodDetails.cardLast4`, `customer.email`) -> form control names. */
  private mapIssues(
    issues: { path: string; message: string }[],
  ): { path: string; message: string }[] {
    const paths: Record<string, string> = {
      'methodDetails.cardNetwork': 'cardNetwork',
      'methodDetails.cardLast4': 'cardLast4',
      'methodDetails.upiVpa': 'upiVpa',
      'methodDetails.bankCode': 'bankCode',
      'methodDetails.walletProvider': 'walletProvider',
      'customer.name': 'customerName',
      'customer.email': 'customerEmail',
      'routing.preferredGateway': 'preferredGateway',
      'routing.excludeGateways': 'excludeGateways',
    };
    return issues.map((issue) => ({ ...issue, path: paths[issue.path] ?? issue.path }));
  }
}
