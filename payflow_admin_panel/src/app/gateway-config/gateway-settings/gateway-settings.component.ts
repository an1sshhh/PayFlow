import { Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import {
  AbstractControl,
  FormControl,
  FormGroup,
  ReactiveFormsModule,
  ValidationErrors,
  Validators,
} from '@angular/forms';
import { finalize } from 'rxjs/operators';

import {
  PfButtonComponent,
  PfFieldGroupComponent,
  PfInputComponent,
  PfListItem,
  PfListViewComponent,
  PfNotificationBannerComponent,
  PfSwitchComponent,
} from '../../shared/components';
import { Gateway, PAYMENT_METHODS, PaymentMethod } from '../../shared/models';
import { ApiService, DialogService, ToasterService } from '../../shared/services';
import { applyServerIssues, revealErrors } from '../../shared/utils';
import {
  GatewayConfigService,
  amountValidator,
  integerValidator,
  methodLabel,
  percentValidator,
} from '../gateway-config.service';

type FeeGroup = FormGroup<{
  offered: FormControl<boolean>;
  percent: FormControl<string>;
  fixed: FormControl<string>;
}>;

function feeGroup(): FeeGroup {
  return new FormGroup({
    offered: new FormControl(false, { nonNullable: true }),
    percent: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, percentValidator],
    }),
    fixed: new FormControl('0.00', {
      nonNullable: true,
      validators: [Validators.required, amountValidator],
    }),
  });
}

/** Form-level checks: at least one method offered, min amount <= max amount. */
function settingsValidator(control: AbstractControl): ValidationErrors | null {
  const fees = control.get('fees')?.value as Record<string, { offered?: boolean }> | undefined;
  const errors: ValidationErrors = {};
  if (fees && !Object.values(fees).some((fee) => fee?.offered)) {
    errors['noMethod'] = true;
  }
  const min = Number(String(control.get('minAmount')?.value ?? '').replace(/,/g, ''));
  const max = Number(String(control.get('maxAmount')?.value ?? '').replace(/,/g, ''));
  if (Number.isFinite(min) && Number.isFinite(max) && min > max) {
    errors['limits'] = true;
  }
  return Object.keys(errors).length ? errors : null;
}

/** "Fees and limits" tab: fee model per method, amount limits and routing priority. */
@Component({
  selector: 'app-gateway-settings',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfButtonComponent,
    PfFieldGroupComponent,
    PfInputComponent,
    PfListViewComponent,
    PfNotificationBannerComponent,
    PfSwitchComponent,
  ],
  templateUrl: './gateway-settings.component.html',
  styleUrls: ['./gateway-settings.component.scss'],
})
export class GatewaySettingsComponent {
  private readonly service = inject(GatewayConfigService);
  private readonly dialog = inject(DialogService);
  private readonly toaster = inject(ToasterService);

  readonly gateway = input.required<Gateway>();
  readonly canWrite = input<boolean>(false);
  readonly saved = output<Gateway>();

  protected readonly methods = PAYMENT_METHODS;
  protected readonly methodLabel = methodLabel;
  protected readonly saving = signal(false);
  protected readonly formError = signal<string | null>(null);

  protected readonly form = new FormGroup(
    {
      priority: new FormControl<number | null>(null, [
        Validators.required,
        Validators.min(1),
        integerValidator,
      ]),
      minAmount: new FormControl('', {
        nonNullable: true,
        validators: [Validators.required, amountValidator],
      }),
      maxAmount: new FormControl('', {
        nonNullable: true,
        validators: [Validators.required, amountValidator],
      }),
      fees: new FormGroup({
        card: feeGroup(),
        upi: feeGroup(),
        netbanking: feeGroup(),
        wallet: feeGroup(),
      }),
    },
    { validators: settingsValidator },
  );

  protected readonly readOnlyItems = computed<PfListItem[]>(() => {
    const gateway = this.gateway();
    return [
      { label: 'Priority', value: gateway.priority, type: 'number', hint: '1 = most preferred' },
      { label: 'Currencies', value: gateway.supportedCurrencies.join(', ') },
      { label: 'Minimum amount', value: gateway.limits.minAmount, type: 'money' },
      { label: 'Maximum amount', value: gateway.limits.maxAmount, type: 'money' },
      ...PAYMENT_METHODS.map(
        (method): PfListItem => ({
          label: `${methodLabel(method)} fee`,
          value: this.service.feeText(gateway.fees?.[method]),
        }),
      ),
    ];
  });

  private loadedCode: string | null = null;

  constructor() {
    // Keep the form in step with the gateway unless the admin is editing it.
    effect(() => {
      const gateway = this.gateway();
      untracked(() => {
        if (gateway.code !== this.loadedCode || this.form.pristine) {
          this.reset(gateway);
        }
      });
    });
  }

  protected feeGroup(method: PaymentMethod): FeeGroup {
    return this.form.controls.fees.controls[method];
  }

  protected setOffered(method: PaymentMethod, offered: boolean): void {
    const group = this.feeGroup(method);
    if (offered) {
      group.controls.percent.enable();
      group.controls.fixed.enable();
    } else {
      group.controls.percent.disable();
      group.controls.fixed.disable();
    }
  }

  protected reset(gateway: Gateway = this.gateway()): void {
    const value = this.service.toSettingsForm(gateway);
    this.form.reset(value);
    for (const method of PAYMENT_METHODS) {
      this.setOffered(method, value.fees[method].offered);
    }
    this.form.markAsPristine();
    this.formError.set(null);
    this.loadedCode = gateway.code;
  }

  protected async save(): Promise<void> {
    if (this.form.invalid) {
      revealErrors(this.form);
      return;
    }
    const gateway = this.gateway();
    const confirmed = await this.dialog.confirm({
      title: `Save ${gateway.name} configuration`,
      message:
        'New fees, limits and priority apply to the next routing decision. Existing payments keep their fees.',
      confirmLabel: 'Save changes',
    });
    if (!confirmed) {
      return;
    }
    const body = this.service.buildGatewayUpdate(this.form.getRawValue());
    this.saving.set(true);
    this.formError.set(null);
    this.service
      .update(gateway.code, body)
      .pipe(finalize(() => this.saving.set(false)))
      .subscribe({
        next: (response) => {
          this.toaster.success(response.message || `${gateway.name} updated`);
          this.form.markAsPristine();
          this.saved.emit(response.data);
          this.reset(response.data);
        },
        error: (error: unknown) => {
          const apiError = ApiService.toApiError(error);
          const unmatched = applyServerIssues(this.form, apiError.issues);
          if (!apiError.isValidation || unmatched.length) {
            this.formError.set(
              unmatched.length
                ? unmatched.map((issue) => `${issue.path}: ${issue.message}`).join(' ')
                : apiError.message,
            );
          }
        },
      });
  }
}
