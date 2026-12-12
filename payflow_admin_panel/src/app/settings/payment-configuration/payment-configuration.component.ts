import { Component, OnInit, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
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
  GatewayConfigService,
  amountValidator,
  percentValidator,
} from '../../gateway-config/gateway-config.service';
import { RoutingRulesService, WEIGHT_KEYS, WEIGHT_LABELS } from '../../routing-rules/routing-rules.service';
import {
  PfButtonComponent,
  PfCardComponent,
  PfFieldGroupComponent,
  PfInputComponent,
  PfMultiSelectComponent,
  PfNotificationBannerComponent,
  PfSelectComponent,
  PfSwitchComponent,
} from '../../shared/components';
import {
  CURRENCY_OPTIONS,
  CaptureMode,
  Currency,
  MerchantSettings,
  ROUTING_STRATEGIES,
  RoutingStrategy,
  SelectOption,
} from '../../shared/models';
import { ApiService, ToasterService } from '../../shared/services';
import { applyServerIssues, revealErrors, toMinorUnits } from '../../shared/utils';
import { CAPTURE_MODE_OPTIONS, MAX_ATTEMPT_OPTIONS, SettingsService } from '../settings.service';

const weight = () =>
  new FormControl<number>(0, {
    nonNullable: true,
    validators: [Validators.required, Validators.min(0), Validators.max(100)],
  });

function configValidator(control: AbstractControl): ValidationErrors | null {
  const errors: ValidationErrors = {};
  const weights = control.get('routing.weights')?.value as Record<string, number> | undefined;
  if (weights && Object.values(weights).reduce((sum, value) => sum + (Number(value) || 0), 0) <= 0) {
    errors['weights'] = true;
  }
  const min = toMinorUnits(String(control.get('limits.minAmount')?.value ?? ''));
  const max = toMinorUnits(String(control.get('limits.maxAmount')?.value ?? ''));
  if (min !== null && max !== null && min > max) {
    errors['limits'] = true;
  }
  return Object.keys(errors).length ? errors : null;
}

/** Payment configuration: routing defaults, enabled gateways, capture mode, limits, pricing. */
@Component({
  selector: 'app-payment-configuration',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfButtonComponent,
    PfCardComponent,
    PfFieldGroupComponent,
    PfInputComponent,
    PfMultiSelectComponent,
    PfNotificationBannerComponent,
    PfSelectComponent,
    PfSwitchComponent,
  ],
  templateUrl: './payment-configuration.component.html',
  styleUrls: ['./payment-configuration.component.scss'],
})
export class PaymentConfigurationComponent implements OnInit {
  private readonly service = inject(SettingsService);
  private readonly gatewayService = inject(GatewayConfigService);
  private readonly rulesService = inject(RoutingRulesService);
  private readonly toaster = inject(ToasterService);

  readonly merchantId = input.required<string>();
  readonly settings = input<MerchantSettings | null>(null);
  readonly loading = input<boolean>(false);
  readonly canWrite = input<boolean>(false);
  readonly canEditPricing = input<boolean>(false);
  readonly saved = output<MerchantSettings>();

  protected readonly currencyOptions = CURRENCY_OPTIONS;
  protected readonly captureOptions = CAPTURE_MODE_OPTIONS;
  protected readonly attemptOptions = MAX_ATTEMPT_OPTIONS;
  protected readonly weightKeys = WEIGHT_KEYS;
  protected readonly weightLabels = WEIGHT_LABELS;
  protected readonly strategyOptions: SelectOption<RoutingStrategy>[] = ROUTING_STRATEGIES.map(
    (strategy) => ({ value: strategy, label: this.rulesService.strategyLabel(strategy) }),
  );
  protected readonly gatewayOptions = signal<SelectOption[]>([]);
  protected readonly saving = signal(false);
  protected readonly formError = signal<string | null>(null);

  protected readonly form = new FormGroup(
    {
      defaultCurrency: new FormControl<Currency>('INR', { nonNullable: true }),
      captureMode: new FormControl<CaptureMode>('auto', { nonNullable: true }),
      routing: new FormGroup({
        defaultStrategy: new FormControl<RoutingStrategy>('SUCCESS_RATE', { nonNullable: true }),
        weights: new FormGroup({
          successRate: weight(),
          cost: weight(),
          latency: weight(),
          priority: weight(),
        }),
        enabledGateways: new FormControl<string[]>([], { nonNullable: true }),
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
  protected readonly strategy = computed(() => this.value().routing.defaultStrategy);
  protected readonly fallbackEnabled = computed(() => this.value().routing.fallbackEnabled);

  constructor() {
    effect(() => {
      const settings = this.settings();
      const canWrite = this.canWrite();
      const canEditPricing = this.canEditPricing();
      untracked(() => {
        if (settings) {
          this.reset(settings);
        }
        if (canWrite) {
          this.form.enable();
        } else {
          this.form.disable();
        }
        if (!canWrite || !canEditPricing) {
          this.form.controls.pricing.disable();
        }
      });
    });
  }

  ngOnInit(): void {
    this.gatewayService.listGatewayOptions().subscribe({
      next: (options) => this.gatewayOptions.set(this.gatewayService.optionSelectItems(options)),
      error: () => this.gatewayOptions.set([]),
    });
  }

  protected reset(settings: MerchantSettings | null = this.settings()): void {
    if (settings) {
      this.form.reset(this.service.toPaymentForm(settings));
    }
    this.formError.set(null);
  }

  protected save(): void {
    if (!this.canWrite()) {
      return;
    }
    if (this.form.invalid) {
      revealErrors(this.form);
      return;
    }
    const body = this.service.buildSettingsUpdate(
      this.form.getRawValue(),
      this.canEditPricing() && this.form.controls.pricing.dirty,
    );
    this.saving.set(true);
    this.formError.set(null);
    this.service
      .updateSettings(this.merchantId(), body)
      .pipe(finalize(() => this.saving.set(false)))
      .subscribe({
        next: (response) => {
          this.toaster.success(response.message || 'Payment configuration saved');
          this.saved.emit(response.data);
        },
        error: (error: unknown) => {
          const apiError = ApiService.toApiError(error);
          const issues = apiError.issues.map((issue) => ({
            ...issue,
            path:
              issue.path === 'pricing.platformFeeBps' ? 'pricing.platformFeePercent' : issue.path,
          }));
          const unmatched = applyServerIssues(this.form, issues);
          if (!apiError.isValidation || unmatched.length) {
            this.formError.set(
              unmatched.length
                ? unmatched.map((issue) => issue.message).join(' ')
                : apiError.message,
            );
          }
        },
      });
  }
}
