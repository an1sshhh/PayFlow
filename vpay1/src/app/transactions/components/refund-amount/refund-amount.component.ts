import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  model,
  output,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  AbstractControl,
  FormBuilder,
  ReactiveFormsModule,
  ValidationErrors,
  Validators,
} from '@angular/forms';
import { finalize } from 'rxjs';

import { PfButtonComponent, PfInputComponent, PfModalComponent } from '../../../shared/components';
import { CreateRefundRequest, Payment } from '../../../shared/models';
import { ApiService } from '../../../shared/services';
import { formatMoney, newIdempotencyKey, revealErrors, toMinorUnits } from '../../../shared/utils';
import {
  REFUND_AMOUNT_KEYSTROKE,
  REFUND_REASON_BLOCKED,
  REFUND_REASON_MAX,
  RefundResult,
  TransactionsService,
} from '../../transactions.service';
import { RefundSmsComponent } from '../refund-sms/refund-sms.component';

/**
 * 'Refund Amount' form (modal) of the transaction view. Amount (up to what is still refundable:
 * captured - refunded - pending refunds) and Reason are required. Every outcome opens the refund
 * result popup; its 'Close' closes both dialogs and emits `completed`. One idempotency key per
 * opening, reused when the same submission is retried.
 */
@Component({
  selector: 'app-refund-amount',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfButtonComponent,
    PfInputComponent,
    PfModalComponent,
    RefundSmsComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './refund-amount.component.html',
  styleUrls: ['./refund-amount.component.scss'],
})
export class RefundAmountComponent {
  private readonly service = inject(TransactionsService);
  private readonly fb = inject(FormBuilder);
  private readonly destroyRef = inject(DestroyRef);

  readonly payment = input<Payment | null>(null);
  readonly open = model<boolean>(false);
  /** The result popup was closed: the host reloads the transaction and its list. */
  readonly completed = output<void>();

  protected readonly saving = signal(false);
  protected readonly resultOpen = signal(false);
  protected readonly result = signal<RefundResult | null>(null);
  private idempotencyKey = newIdempotencyKey();
  private lastValidAmount = '';

  protected readonly refundable = computed(() => {
    const payment = this.payment();
    return payment ? this.service.refundableAmount(payment) : 0;
  });
  protected readonly currency = computed(() => this.payment()?.currency ?? 'INR');
  protected readonly refundableLabel = computed(() =>
    formatMoney(this.refundable(), this.currency()),
  );
  protected readonly reasonMax = REFUND_REASON_MAX;

  protected readonly amountErrors = {
    required: 'Amount is required.',
    exceeds: 'Amount is greater than the refundable amount.',
  };
  protected readonly reasonErrors = {
    required: 'Reason is required.',
    maxlength: `Reason can be at most ${REFUND_REASON_MAX} characters.`,
  };

  protected readonly form = this.fb.nonNullable.group({
    amount: ['', [(control: AbstractControl<string>) => this.validateAmount(control)]],
    reason: [
      '',
      [
        (control: AbstractControl<string>) =>
          (control.value ?? '').trim() ? null : { required: true },
        Validators.maxLength(REFUND_REASON_MAX),
      ],
    ],
  });

  constructor() {
    // Live keystroke rule: an invalid character is dropped straight away.
    this.form.controls.amount.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((value) => {
        if (REFUND_AMOUNT_KEYSTROKE.test(value)) {
          this.lastValidAmount = value;
          return;
        }
        const trimmed = value.slice(0, -1);
        const next = REFUND_AMOUNT_KEYSTROKE.test(trimmed) ? trimmed : this.lastValidAmount;
        this.lastValidAmount = next;
        this.form.controls.amount.setValue(next, { emitEvent: false });
      });
    // { } [ ] are not accepted in the reason.
    this.form.controls.reason.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((value) => {
        const clean = value.replace(REFUND_REASON_BLOCKED, '');
        if (clean !== value) {
          this.form.controls.reason.setValue(clean, { emitEvent: false });
        }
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
    const amount = this.toMinor(value.amount);
    const body: CreateRefundRequest = { amount: amount ?? undefined, reason: value.reason.trim() };
    const refundableBefore = this.refundable();

    this.saving.set(true);
    this.service
      .refund(payment.id, body, this.idempotencyKey)
      .pipe(finalize(() => this.saving.set(false)))
      .subscribe({
        next: (response) =>
          this.showResult(this.service.refundResultFromRefund(response.data, refundableBefore)),
        error: (error: unknown) =>
          this.showResult(
            this.service.refundResultFromError(ApiService.toApiError(error), {
              paymentId: payment.id,
              amount,
              currency: payment.currency,
            }),
          ),
      });
  }

  protected close(): void {
    this.open.set(false);
  }

  /** 'Close' in the result popup: close both dialogs and let the host reload. */
  protected onResultClosed(): void {
    this.resultOpen.set(false);
    this.result.set(null);
    this.open.set(false);
    this.completed.emit();
  }

  private showResult(result: RefundResult): void {
    this.result.set(result);
    this.resultOpen.set(true);
  }

  private resetForm(): void {
    this.idempotencyKey = newIdempotencyKey();
    this.lastValidAmount = '';
    this.result.set(null);
    this.resultOpen.set(false);
    this.form.reset({ amount: '', reason: '' });
  }

  /** "250", "250.5", "250." -> minor units; null when not a number. */
  private toMinor(text: string): number | null {
    return toMinorUnits(text.trim().replace(/\.$/, ''));
  }

  private validateAmount(control: AbstractControl<string>): ValidationErrors | null {
    const minor = this.toMinor(control.value ?? '');
    if (minor === null || minor < 1) {
      return { required: true };
    }
    return minor > this.refundable() ? { exceeds: true } : null;
  }
}
