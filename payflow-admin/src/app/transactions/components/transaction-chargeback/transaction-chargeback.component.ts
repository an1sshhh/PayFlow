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
import {
  AbstractControl,
  FormBuilder,
  ReactiveFormsModule,
  ValidationErrors,
  Validators,
} from '@angular/forms';
import { finalize } from 'rxjs';

import {
  BadgeTone,
  PfBadgeComponent,
  PfButtonComponent,
  PfCardComponent,
  PfEmptyStateComponent,
  PfInputComponent,
  PfSelectComponent,
  PfSpinnerComponent,
  PfTextAreaComponent,
} from '../../../shared/components';
import { Chargeback, ChargebackOutcome, ChargebackStatus, Payment } from '../../../shared/models';
import { ToasterService } from '../../../shared/services';
import {
  apiErrorMessage,
  formatDisplayDateTimeSeconds,
  formatMoney,
  humanize,
  revealErrors,
} from '../../../shared/utils';
import { CHARGEBACK_NOTE_MAX } from '../../transactions.models';
import { TransactionsService } from '../../transactions.service';

const STATUS_TONES: Record<ChargebackStatus, BadgeTone> = {
  OPEN: 'warning',
  WON: 'success',
  LOST: 'navy',
};

/**
 * 'Chargeback' tab of the transaction view (docs/CONTRACT.md 8.11): case tracking of a dispute,
 * one per payment, OPEN -> WON | LOST. Staff with the Transactions 'Edit' access raise and resolve
 * it; nothing is posted to the ledger and the payment keeps its status.
 */
@Component({
  selector: 'app-transaction-chargeback',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfBadgeComponent,
    PfButtonComponent,
    PfCardComponent,
    PfEmptyStateComponent,
    PfInputComponent,
    PfSelectComponent,
    PfSpinnerComponent,
    PfTextAreaComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './transaction-chargeback.component.html',
  styleUrls: ['./transaction-chargeback.component.scss'],
})
export class TransactionChargebackComponent {
  private readonly service = inject(TransactionsService);
  private readonly toaster = inject(ToasterService);
  private readonly fb = inject(FormBuilder);
  private readonly destroyRef = inject(DestroyRef);

  readonly payment = input.required<Payment>();
  /** Staff with the Transactions 'Edit' access: shows the raise and resolve forms. */
  readonly canEdit = input<boolean>(false);
  /** A chargeback was raised or resolved (the payment's timeline has a new entry). */
  readonly changed = output<void>();

  protected readonly noteMax = CHARGEBACK_NOTE_MAX;
  protected readonly loading = signal(false);
  protected readonly loadError = signal<string | null>(null);
  protected readonly saving = signal(false);
  protected readonly chargeback = signal<Chargeback | null>(null);
  protected readonly outcomeOptions = this.service.chargebackOutcomeOptions();

  protected readonly eligible = computed(() => this.service.isChargebackEligible(this.payment()));
  protected readonly available = computed(() => this.service.chargebackAvailable(this.payment()));
  protected readonly availableText = computed(() =>
    formatMoney(this.available(), this.payment().currency),
  );
  protected readonly view = computed(() => {
    const chargeback = this.chargeback();
    if (!chargeback) {
      return null;
    }
    return {
      ...chargeback,
      amountText: formatMoney(chargeback.amount, chargeback.currency),
      tone: STATUS_TONES[chargeback.status] ?? 'neutral',
      statusLabel: humanize(chargeback.status),
      createdAtText: formatDisplayDateTimeSeconds(chargeback.createdAt),
      resolvedAtText: formatDisplayDateTimeSeconds(chargeback.resolvedAt),
    };
  });

  protected readonly raiseForm = this.fb.nonNullable.group({
    amount: ['', [(control: AbstractControl<string>) => this.validateAmount(control)]],
    reason: ['', [Validators.required, Validators.maxLength(CHARGEBACK_NOTE_MAX)]],
  });
  protected readonly resolveForm = this.fb.nonNullable.group({
    status: this.fb.control<string | number | boolean | null>(null, Validators.required),
    resolutionNote: ['', [Validators.required, Validators.maxLength(CHARGEBACK_NOTE_MAX)]],
  });
  protected readonly amountErrors = computed(() => ({
    amount: 'Enter an amount with up to 2 decimals.',
    range: `Enter an amount between 0.01 and ${this.availableText()}.`,
  }));
  protected readonly noteErrors = {
    required: 'Please enter a note',
    maxlength: `The note can be at most ${CHARGEBACK_NOTE_MAX} characters.`,
  };
  protected readonly outcomeErrors = { required: 'Please select the outcome' };

  /** The payment's id: a refreshed detail of the same payment does not reload the chargeback. */
  private readonly paymentId = computed(() => this.payment().id);

  constructor() {
    effect(() => {
      const id = this.paymentId();
      untracked(() => this.load(id));
    });
  }

  protected reload(): void {
    this.load(this.payment().id);
  }

  protected raise(): void {
    if (this.saving()) {
      return;
    }
    const reason = this.trimmed(this.raiseForm.controls.reason);
    this.raiseForm.controls.amount.updateValueAndValidity();
    if (this.raiseForm.invalid || !reason) {
      revealErrors(this.raiseForm);
      return;
    }
    const amountText = this.raiseForm.controls.amount.value.trim();
    const amount = amountText ? this.service.parseAmountMinor(amountText) : null;
    this.saving.set(true);
    this.service
      .raiseChargeback(this.payment().id, amount === null ? { reason } : { reason, amount })
      .pipe(finalize(() => this.saving.set(false)))
      .subscribe({
        next: (chargeback) => {
          this.chargeback.set(chargeback);
          this.raiseForm.reset({ amount: '', reason: '' });
          this.toaster.success('Chargeback raised');
          this.changed.emit();
        },
        error: (error: unknown) =>
          this.toaster.error(apiErrorMessage(error, 'The chargeback could not be raised.')),
      });
  }

  protected resolve(): void {
    if (this.saving()) {
      return;
    }
    const resolutionNote = this.trimmed(this.resolveForm.controls.resolutionNote);
    if (this.resolveForm.invalid || !resolutionNote) {
      revealErrors(this.resolveForm);
      return;
    }
    const status = String(this.resolveForm.controls.status.value) as ChargebackOutcome;
    this.saving.set(true);
    this.service
      .resolveChargeback(this.payment().id, { status, resolutionNote })
      .pipe(finalize(() => this.saving.set(false)))
      .subscribe({
        next: (chargeback) => {
          this.chargeback.set(chargeback);
          this.resolveForm.reset({ status: null, resolutionNote: '' });
          this.toaster.success(
            `Chargeback marked as ${chargeback.status === 'WON' ? 'won' : 'lost'}`,
          );
          this.changed.emit();
        },
        error: (error: unknown) =>
          this.toaster.error(apiErrorMessage(error, 'The chargeback could not be resolved.')),
      });
  }

  private load(paymentId: string): void {
    this.loading.set(true);
    this.loadError.set(null);
    this.service
      .chargeback(paymentId)
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (chargeback) => this.chargeback.set(chargeback),
        error: (error: unknown) => {
          this.chargeback.set(null);
          this.loadError.set(apiErrorMessage(error, 'The chargeback could not be loaded.'));
        },
      });
  }

  /** Trims the control's value in place and returns it. */
  private trimmed(control: AbstractControl<string>): string {
    const value = (control.value ?? '').trim();
    if (value !== control.value) {
      control.setValue(value);
    }
    return value;
  }

  /** Optional amount (empty = everything still captured); otherwise 0.01 .. available. */
  private validateAmount(control: AbstractControl<string>): ValidationErrors | null {
    const text = (control.value ?? '').trim();
    if (!text) {
      return null;
    }
    const minor = this.service.parseAmountMinor(text);
    if (minor === null) {
      return { amount: true };
    }
    return minor < 1 || minor > this.available() ? { range: true } : null;
  }
}
