import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { finalize, map, startWith } from 'rxjs/operators';

import { GatewayConfigService, amountValidator } from '../gateway-config/gateway-config.service';
import { RoutingRulesService } from '../routing-rules/routing-rules.service';
import {
  PfBadgeComponent,
  PfButtonComponent,
  PfCardComponent,
  PfChartComponent,
  PfChipComponent,
  PfEmptyStateComponent,
  PfFieldGroupComponent,
  PfIconComponent,
  PfInputComponent,
  PfMultiSelectComponent,
  PfNotificationBannerComponent,
  PfPageHeaderComponent,
  PfProgressBarComponent,
  PfSelectComponent,
  PfSpinnerComponent,
} from '../shared/components';
import {
  CARD_NETWORK_OPTIONS,
  CURRENCY_OPTIONS,
  CardNetwork,
  Currency,
  PAYMENT_METHOD_OPTIONS,
  PaymentMethod,
  ROUTING_STRATEGIES,
  RoutingStrategy,
  SelectOption,
} from '../shared/models';
import { DatePipe, MoneyPipe } from '../shared/pipes';
import { ApiService, UserService } from '../shared/services';
import { revealErrors } from '../shared/utils';
import {
  DecisionView,
  RoutingSimulatorService,
  SIMULATION_PRESETS,
  SimulationPreset,
} from './routing-simulator.service';

/**
 * Routing simulator: a dry run of smart routing for a payment that is never created. Shows the
 * strategy that applies and why, the ranked candidates with their score breakdown, the
 * rejected gateways and the fallback order.
 */
@Component({
  selector: 'app-routing-simulator',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    DatePipe,
    MoneyPipe,
    PfBadgeComponent,
    PfButtonComponent,
    PfCardComponent,
    PfChartComponent,
    PfChipComponent,
    PfEmptyStateComponent,
    PfFieldGroupComponent,
    PfIconComponent,
    PfInputComponent,
    PfMultiSelectComponent,
    PfNotificationBannerComponent,
    PfPageHeaderComponent,
    PfProgressBarComponent,
    PfSelectComponent,
    PfSpinnerComponent,
  ],
  templateUrl: './routing-simulator.component.html',
  styleUrls: ['./routing-simulator.component.scss'],
})
export class RoutingSimulatorComponent implements OnInit {
  private readonly service = inject(RoutingSimulatorService);
  private readonly rulesService = inject(RoutingRulesService);
  private readonly gatewayService = inject(GatewayConfigService);
  private readonly userService = inject(UserService);
  private readonly router = inject(Router);

  protected readonly needsMerchant = this.userService.isAllMerchants;
  protected readonly running = signal(false);
  protected readonly runError = signal<string | null>(null);
  protected readonly view = signal<DecisionView | null>(null);
  protected readonly gatewayOptions = signal<SelectOption[]>([]);

  protected readonly presets = SIMULATION_PRESETS;
  protected readonly currencyOptions = CURRENCY_OPTIONS;
  protected readonly methodOptions = PAYMENT_METHOD_OPTIONS;
  protected readonly networkOptions = CARD_NETWORK_OPTIONS;
  protected readonly strategyOptions: SelectOption<RoutingStrategy>[] = ROUTING_STRATEGIES.map(
    (strategy) => ({ value: strategy, label: this.rulesService.strategyLabel(strategy) }),
  );

  protected readonly form = new FormGroup({
    amount: new FormControl('5000', {
      nonNullable: true,
      validators: [Validators.required, amountValidator],
    }),
    currency: new FormControl<Currency>('INR', { nonNullable: true }),
    method: new FormControl<PaymentMethod>('card', {
      nonNullable: true,
      validators: [Validators.required],
    }),
    cardNetwork: new FormControl<CardNetwork | null>('visa'),
    strategy: new FormControl<RoutingStrategy | null>(null),
    preferredGateway: new FormControl<string | null>(null),
    excludeGateways: new FormControl<string[]>([], { nonNullable: true }),
  });

  private readonly method = toSignal(
    this.form.controls.method.valueChanges.pipe(
      startWith(this.form.controls.method.value),
      map((method) => method),
    ),
    { initialValue: this.form.controls.method.value },
  );
  protected readonly isCard = computed(() => this.method() === 'card');

  ngOnInit(): void {
    this.gatewayService.list(true).subscribe({
      next: (gateways) => this.gatewayOptions.set(this.gatewayService.gatewayOptions(gateways)),
      error: () => this.gatewayOptions.set([]),
    });
    if (!this.needsMerchant()) {
      this.run();
    }
  }

  protected applyPreset(preset: SimulationPreset): void {
    this.form.patchValue(preset.value);
    this.run();
  }

  protected run(): void {
    if (this.form.invalid) {
      revealErrors(this.form);
      return;
    }
    if (this.needsMerchant()) {
      this.runError.set(null);
      return;
    }
    const value = this.form.getRawValue();
    const request = this.service.buildRequest(value);
    if (request.amount <= 0) {
      this.form.controls.amount.setErrors({ server: 'Enter an amount greater than 0.' });
      revealErrors(this.form);
      return;
    }
    this.running.set(true);
    this.runError.set(null);
    this.service
      .simulate(request)
      .pipe(finalize(() => this.running.set(false)))
      .subscribe({
        next: (response) => this.view.set(this.service.explain(response.data, request)),
        error: (error: unknown) => {
          const apiError = ApiService.toApiError(error);
          this.runError.set(
            apiError.issues.length
              ? apiError.issues.map((issue) => `${issue.path}: ${issue.message}`).join(' ')
              : apiError.message,
          );
        },
      });
  }

  protected reset(): void {
    this.form.reset();
    this.view.set(null);
    this.runError.set(null);
  }

  protected openRules(): void {
    void this.router.navigate(['/routing-rules']);
  }

  protected scorePercent(score: number): number {
    return Math.round(score * 1000) / 10;
  }
}
