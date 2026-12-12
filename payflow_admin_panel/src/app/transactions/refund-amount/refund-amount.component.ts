import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  model,
  output,
  signal,
  untracked,
} from '@angular/core';
import {
  AbstractControl,
  FormBuilder,
  ReactiveFormsModule,
  ValidationErrors,
  Validators,
} from '@angular/forms';
import { finalize } from 'rxjs';

import {
  PfButtonComponent,
  PfDrawerComponent,
  PfInputComponent,
  PfListItem,
  PfListViewComponent,
  PfNotificationBannerComponent,
  PfSelectComponent,
  PfTextAreaComponent,
} from '../../shared/components';
import { CreateRefundRequest, Payment, Refund, SelectOption } from '../../shared/models';
import { ApiService, ToasterService } from '../../shared/services';
import {
  applyServerIssues,
  formatMoney,
  newIdempotencyKey,
  revealErrors,
  toMinorUnits,
} from '../../shared/utils';
import { TransactionsService } from '../transactions.service';

type RefundMode = 'full' | 'partial';

/**
 * Refund drawer of the payment page: full or partial refund of what is still refundable
 * (captured - refunded - pending refunds), with an optional reason. One idempotency key per
 * opening, reused when the same submission is retried.
 */
@Component({
  selector: 'app-refund-amount',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfButtonComponent,
    PfDrawerComponent,
    PfInputComponent,
    PfListViewComponent,
    PfNotificationBannerComponent,
    PfSelectComponent,
    PfTextAreaComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './refund-amount.component.html',
  styleUrls: ['./refund-amount.component.scss'],
})
export class RefundAmountComponent {
  private readonly service = inject(TransactionsService);
  private readonly toaster = inject(ToasterService);
  private readonly fb = inject(FormBuilder);

  readonly payment = input<Payment | null>(null);
  readonly open = model<boolean>(false);
  /** Emits the refund created (any status: processed, pending or failed). */
  readonly refunded = output<Refund>();

  protected readonly saving = signal(false);
  protected readonly formError = signal<string | null>(null);
  private idempotencyKey = newIdempotencyKey();

  protected readonly refundable = computed(() => {
    const payment = this.payment();
    return payment ? this.service.refundableAmount(payment) : 0;
  });
  protected readonly currency = computed(() => this.payment()?.currency ?? 'INR');
  protected readonly refundableLabel = computed(() =>
    formatMoney(this.refundable(), this.currency()),
  );

  protected readonly summary = computed<PfListItem[]>(() => {
    const payment = this.payment();
    if (!payment) {
      return [];
    }
    const currency = payment.currency;
    return [
      { label: 'Captured', value: payment.amountCaptured, type: 'money', currency },
      { label: 'Already refunded', value: payment.amountRefunded, type: 'money', currency },
      { label: 'Refund pending', value: payment.amountRefundPending, type: 'money', currency },
      { label: 'Refundable now', value: this.refundable(), type: 'money', currency },
    ];
  });

  protected readonly modeOptions: SelectOption[] = [
    { value: 'full', label: 'Full refund of the refundable amount' },
    { value: 'partial', label: 'Partial refund' },
  ];

  protected readonly form = this.fb.group({
    mode: this.fb.nonNullable.control<RefundMode>('full'),
    amount: this.fb.nonNullable.control(''),
    reason: this.fb.nonNullable.control('', [Validators.maxLength(200)]),
  });

  protected readonly mode = signal<RefundMode>('full');

  constructor() {
    this.form.controls.amount.addValidators((control) => this.validateAmount(control));
    this.form.controls.mode.valueChanges.subscribe((mode) => {
      this.mode.set(mode);
      this.form.controls.amount.updateValueAndValidity();
    });
    // Every opening starts a fresh form and a new idempotency key.
    effect(() => {
      if (this.open()) {
        untracked(() => this.resetForm());
      }
    });
  }

  protected submit(): void {
    const payment = this.payment();
    if (!payment || this.saving()) {
      return;
    }
    this.form.controls.amount.updateValueAndValidity();
    if (this.form.invalid) {
      revealErrors(this.form);
      return;
    }
    const value = this.form.getRawValue();
    const body: CreateRefundRequest = {};
    if (value.mode === 'partial') {
      body.amount = toMinorUnits(value.amount) ?? undefined;
    }
    if (value.reason.trim()) {
      body.reason = value.reason.trim();
    }

    this.saving.set(true);
    this.formError.set(null);
    this.service
      .refund(payment.id, body, this.idempotencyKey)
      .pipe(finalize(() => this.saving.set(false)))
      .subscribe({
        next: (response) => {
          const refund = response.data;
          const amount = formatMoney(refund.amount, refund.currency);
          if (refund.status === 'FAILED') {
            this.toaster.warning(`Refund of ${amount} failed at the gateway`, {
              detail: refund.failure?.message ?? response.message,
            });
          } else if (refund.status === 'PENDING') {
            this.toaster.info(`Refund of ${amount} is pending at the gateway`, {
              detail: 'The payment page updates when the gateway confirms it.',
            });
          } else {
            this.toaster.success(response.message || `Refund of ${amount} processed`);
          }
          this.open.set(false);
          this.refunded.emit(refund);
        },
        error: (error: unknown) => {
          const apiError = ApiService.toApiError(error);
          const unmatched = applyServerIssues(this.form, apiError.issues);
          if (!apiError.isValidation || unmatched.length) {
            const parts = [apiError.message.replace(/\.?$/, '.')];
            const available = apiError.details?.['available'];
            if (typeof available === 'number') {
              parts.push(`Refundable now: ${formatMoney(available, this.currency())}.`);
            }
            if (apiError.status >= 500 && apiError.requestId) {
              parts.push(`Request id ${apiError.requestId}.`);
            }
            this.formError.set(parts.join(' '));
          }
        },
      });
  }

  protected close(): void {
    this.open.set(false);
  }

  private resetForm(): void {
    this.idempotencyKey = newIdempotencyKey();
    this.formError.set(null);
    this.form.reset({
      mode: 'full',
      amount: this.service.toAmountInput(this.refundable()),
      reason: '',
    });
    this.mode.set('full');
  }

  /** Partial refunds: a valid amount between 0.01 and what is still refundable. */
  private validateAmount(control: AbstractControl<string>): ValidationErrors | null {
    if (this.form.controls.mode.value !== 'partial') {
      return null;
    }
    const text = (control.value ?? '').trim();
    if (!text) {
      return { required: true };
    }
    const minor = toMinorUnits(text);
    if (minor === null) {
      return { amount: true };
    }
    if (minor < 1) {
      return { exceeds: 'Enter an amount greater than zero.' };
    }
    if (minor > this.refundable()) {
      return { exceeds: `At most ${this.refundableLabel()} can be refunded.` };
    }
    return null;
  }
}
