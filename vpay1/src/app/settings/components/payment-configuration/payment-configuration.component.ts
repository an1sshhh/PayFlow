import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import {
  AbstractControl,
  FormControl,
  FormGroup,
  ReactiveFormsModule,
  ValidationErrors,
  Validators,
} from '@angular/forms';
import { finalize, map, startWith } from 'rxjs/operators';

import {
  PfButtonComponent,
  PfCardComponent,
  PfFieldGroupComponent,
  PfInputComponent,
  PfNotificationBannerComponent,
  PfSelectComponent,
  PfSwitchComponent,
} from '../../../shared/components';
import {
  CURRENCY_OPTIONS,
  CaptureMode,
  Currency,
  MerchantSettings,
} from '../../../shared/models';
import { ApiService, ToasterService } from '../../../shared/services';
import {
  amountValidator,
  applyServerIssues,
  percentValidator,
  revealErrors,
  toMinorUnits,
} from '../../../shared/utils';
import {
  CAPTURE_MODE_OPTIONS,
  MAX_ATTEMPT_OPTIONS,
  SETTINGS_MESSAGES,
  SettingsService,
} from '../../settings.service';

/** The minimum amount must not exceed the maximum. */
function configValidator(control: AbstractControl): ValidationErrors | null {
  const errors: ValidationErrors = {};
  const min = toMinorUnits(String(control.get('limits.minAmount')?.value ?? ''));
  const max = toMinorUnits(String(control.get('limits.maxAmount')?.value ?? ''));
  if (min !== null && max !== null && min > max) {
    errors['limits'] = true;
  }
  return Object.keys(errors).length ? errors : null;
}

/**
 * 'Payment Configuration' tab: routing fallback, payments, amount limits and platform
 * pricing (staff). PATCH /merchants/:id/settings.
 */
@Component({
  selector: 'app-payment-configuration',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfButtonComponent,
    PfCardComponent,
    PfFieldGroupComponent,
    PfInputComponent,
    PfNotificationBannerComponent,
    PfSelectComponent,
    PfSwitchComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './payment-configuration.component.html',
  styleUrls: ['./payment-configuration.component.scss'],
})
export class PaymentConfigurationComponent {
  private readonly service = inject(SettingsService);
  private readonly toaster = inject(ToasterService);

  readonly merchantId = input.required<string>();
  readonly settings = input<MerchantSettings | null>(null);
  /** Edit access on Configurations / Merchant Configuration. */
  readonly canEdit = input<boolean>(false);
  /** Platform pricing is a staff concern (the API refuses it from merchant users). */
  readonly showPricing = input<boolean>(false);
  readonly saved = output<MerchantSettings>();

  protected readonly currencyOptions = CURRENCY_OPTIONS;
  protected readonly captureOptions = CAPTURE_MODE_OPTIONS;
  protected readonly attemptOptions = MAX_ATTEMPT_OPTIONS;
  protected readonly saving = signal(false);
  /** Server issues that match no field (shown above the form). */
  protected readonly formError = signal<string | null>(null);

  protected readonly form = new FormGroup(
    {
      defaultCurrency: new FormControl<Currency>('INR', { nonNullable: true }),
      captureMode: new FormControl<CaptureMode>('auto', { nonNullable: true }),
      routing: new FormGroup({
        fallbackEnabled: new FormControl(true, { nonNullable: true }),
        maxAttempts: new FormControl<number>(3, { nonNullable: true }),
      }),
      limits: new FormGroup({
        minAmount: new FormControl('', {
          nonNullable: true,
          validators: [Validators.required, amountValidator],
        }),
        maxAmount: new FormControl('', {
          nonNullable: true,
          validators: [Validators.required, amountValidator],
        }),
      }),
      pricing: new FormGroup({
        platformFeePercent: new FormControl('', {
          nonNullable: true,
          validators: [Validators.required, percentValidator],
        }),
        platformFeeFixed: new FormControl('', {
          nonNullable: true,
          validators: [Validators.required, amountValidator],
        }),
      }),
    },
    { validators: configValidator },
  );

  private readonly value = toSignal(
    this.form.valueChanges.pipe(
      startWith(null),
      map(() => this.form.getRawValue()),
    ),
    { initialValue: this.form.getRawValue() },
  );
  protected readonly fallbackEnabled = computed(() => this.value().routing.fallbackEnabled);

  constructor() {
    effect(() => {
      const settings = this.settings();
      const canEdit = this.canEdit();
      const showPricing = this.showPricing();
      untracked(() => {
        if (settings) {
          this.form.reset(this.service.toPaymentForm(settings));
        }
        this.formError.set(null);
        if (canEdit) {
          this.form.enable();
        } else {
          this.form.disable();
        }
        if (!canEdit || !showPricing) {
          this.form.controls.pricing.disable();
        }
      });
    });
  }

  protected discard(): void {
    const settings = this.settings();
    if (settings) {
      this.form.reset(this.service.toPaymentForm(settings));
    }
    this.formError.set(null);
  }

  protected save(): void {
    if (!this.canEdit() || this.saving()) {
      return;
    }
    if (this.form.invalid) {
      revealErrors(this.form);
      return;
    }
    const body = this.service.buildSettingsUpdate(
      this.form.getRawValue(),
      this.showPricing() && this.form.controls.pricing.dirty,
    );
    this.saving.set(true);
    this.formError.set(null);
    this.service
      .updateSettings(this.merchantId(), body)
      .pipe(finalize(() => this.saving.set(false)))
      .subscribe({
        next: (response) => {
          this.toaster.success(SETTINGS_MESSAGES.saved);
          this.saved.emit(response.data);
        },
        error: (error: unknown) => {
          const apiError = ApiService.toApiError(error);
          const unmatched = applyServerIssues(
            this.form,
            this.service.mapSettingsIssues(apiError.issues),
          );
          if (unmatched.length) {
            this.formError.set(unmatched.map((issue) => issue.message).join(' '));
          }
          this.toaster.error(this.service.saveErrorMessage(apiError));
        },
      });
  }
}
