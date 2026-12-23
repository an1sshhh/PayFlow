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
} from '@angular/forms';
import { finalize } from 'rxjs';

import {
  PfButtonComponent,
  PfInputComponent,
  PfListItem,
  PfListViewComponent,
  PfModalComponent,
  PfNotificationBannerComponent,
  PfSelectComponent,
} from '../../../shared/components';
import { CapturePaymentRequest, Payment, SelectOption } from '../../../shared/models';
import { ApiService, ToasterService } from '../../../shared/services';
import {
  applyServerIssues,
  formatMoney,
  gatewayLabel,
  newIdempotencyKey,
  revealErrors,
  toMinorUnits,
} from '../../../shared/utils';
import { TransactionsService } from '../../transactions.service';

type CaptureMode = 'full' | 'partial';

/**
 * Capture form (modal) of the transaction view, for a manually captured (AUTHORIZED) payment. A partial capture releases the
 * rest of the authorization; one capture per payment.
 */
@Component({
  selector: 'app-capture-payment',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfButtonComponent,
    PfInputComponent,
    PfListViewComponent,
    PfModalComponent,
    PfNotificationBannerComponent,
    PfSelectComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './capture-payment.component.html',
  styleUrls: ['./capture-payment.component.scss'],
})
export class CapturePaymentComponent {
  private readonly service = inject(TransactionsService);
  private readonly toaster = inject(ToasterService);
  private readonly fb = inject(FormBuilder);

  readonly payment = input<Payment | null>(null);
  readonly open = model<boolean>(false);
  readonly captured = output<Payment>();

  protected readonly saving = signal(false);
  protected readonly formError = signal<string | null>(null);
  protected readonly mode = signal<CaptureMode>('full');
  private idempotencyKey = newIdempotencyKey();

  protected readonly authorized = computed(() => this.payment()?.amountAuthorized ?? 0);
  protected readonly currency = computed(() => this.payment()?.currency ?? 'INR');
  protected readonly authorizedLabel = computed(() =>
    formatMoney(this.authorized(), this.currency()),
  );

  protected readonly summary = computed<PfListItem[]>(() => {
    const payment = this.payment();
    if (!payment) {
      return [];
    }
    return [
      {
        label: 'Authorized',
        value: payment.amountAuthorized,
        type: 'money',
        currency: payment.currency,
      },
      { label: 'Acquirer', value: gatewayLabel(payment.gatewayCode) },
      { label: 'Method', value: this.service.methodLabel(payment) },
    ];
  });

  protected readonly modeOptions: SelectOption[] = [
    { value: 'full', label: 'Capture the full authorized amount' },
    { value: 'partial', label: 'Partial capture (releases the rest)' },
  ];

  protected readonly form = this.fb.nonNullable.group({
    mode: this.fb.nonNullable.control<CaptureMode>('full'),
    amount: [''],
  });

  constructor() {
    this.form.controls.amount.addValidators((control) => this.validateAmount(control));
    this.form.controls.mode.valueChanges.subscribe((mode) => {
      this.mode.set(mode);
      this.form.controls.amount.updateValueAndValidity();
    });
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
    const body: CapturePaymentRequest = {};
    if (value.mode === 'partial') {
      body.amount = toMinorUnits(value.amount) ?? undefined;
    }
    this.saving.set(true);
    this.formError.set(null);
    this.service
      .capture(payment.id, body, this.idempotencyKey)
      .pipe(finalize(() => this.saving.set(false)))
      .subscribe({
        next: (response) => {
          this.toaster.success(response.message || 'Payment captured', {
            detail: formatMoney(response.data.amountCaptured, response.data.currency),
          });
          this.open.set(false);
          this.captured.emit(response.data);
        },
        error: (error: unknown) => {
          const apiError = ApiService.toApiError(error);
          const unmatched = applyServerIssues(this.form, apiError.issues);
          if (apiError.code === 'GATEWAY_ERROR') {
            this.formError.set(
              'The acquirer did not confirm the capture. The payment is still authorized; you can try again.',
            );
          } else if (!apiError.isValidation || unmatched.length) {
            const reference =
              apiError.status >= 500 && apiError.requestId
                ? ` Request id ${apiError.requestId}.`
                : '';
            this.formError.set(`${apiError.message}${reference}`);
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
    this.form.reset({ mode: 'full', amount: this.service.toAmountInput(this.authorized()) });
    this.mode.set('full');
  }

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
    if (minor < 1 || minor > this.authorized()) {
      return { range: `Enter an amount between 0.01 and ${this.authorizedLabel()}.` };
    }
    return null;
  }
}
