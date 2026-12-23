import { Component, DestroyRef, OnInit, computed, effect, inject, signal, untracked } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { Subscription } from 'rxjs';
import { finalize, map, startWith } from 'rxjs/operators';

import {
  PfBadgeComponent,
  PfButtonComponent,
  PfCardComponent,
  PfChipComponent,
  PfEmptyStateComponent,
  PfFieldGroupComponent,
  PfIconComponent,
  PfInputComponent,
  PfMultiSelectComponent,
  PfNotificationBannerComponent,
  PfPageHeaderComponent,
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
  SelectOption,
} from '../shared/models';
import { DatePipe } from '../shared/pipes';
import { ApiService, UserService } from '../shared/services';
import { amountValidator, revealErrors } from '../shared/utils';
import {
  DecisionView,
  RoutingSimulatorService,
  SIMULATION_PRESETS,
  SimulationPreset,
} from './routing-simulator.service';

/**
 * Routing simulator: a dry run of routing for a payment that is never created. Shows whether a
 * rule matched, the acquirers in the order they would be tried (the rule's preferred acquirers,
 * then the merchant's acquirer priority) with their figures, the rejected acquirers and the
 * fallback order.
 */
@Component({
  selector: 'app-routing-simulator',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    DatePipe,
    PfBadgeComponent,
    PfButtonComponent,
    PfCardComponent,
    PfChipComponent,
    PfEmptyStateComponent,
    PfFieldGroupComponent,
    PfIconComponent,
    PfInputComponent,
    PfMultiSelectComponent,
    PfNotificationBannerComponent,
    PfPageHeaderComponent,
    PfSelectComponent,
    PfSpinnerComponent,
  ],
  templateUrl: './routing-simulator.component.html',
  styleUrls: ['./routing-simulator.component.scss'],
})
export class RoutingSimulatorComponent implements OnInit {
  private readonly service = inject(RoutingSimulatorService);
  private readonly destroyRef = inject(DestroyRef);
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
    cardNetwork: new FormControl<CardNetwork | null>('visa', { nonNullable: true }),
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

  /** The simulation in flight; a new run (preset, submit) replaces it. */
  private request: Subscription | null = null;

  constructor() {
    // A result belongs to the merchant it was run for: switching merchant in the top bar
    // drops it and, when a merchant is selected, runs the same payment again.
    let previous = this.userService.activeMerchantId();
    effect(() => {
      const merchant = this.userService.activeMerchantId();
      if (merchant === previous) {
        return;
      }
      previous = merchant;
      untracked(() => {
        this.request?.unsubscribe();
        this.running.set(false);
        this.view.set(null);
        this.runError.set(null);
        if (!this.needsMerchant()) {
          this.run();
        }
      });
    });
    this.destroyRef.onDestroy(() => this.request?.unsubscribe());
  }

  ngOnInit(): void {
    this.service
      .acquirerOptions()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((options) => this.gatewayOptions.set(options));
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
    this.request?.unsubscribe();
    this.running.set(true);
    this.runError.set(null);
    this.request = this.service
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
    this.request?.unsubscribe();
    this.running.set(false);
    this.form.reset();
    this.view.set(null);
    this.runError.set(null);
  }

  protected openRules(): void {
    void this.router.navigate(['/routing-rules']);
  }
}
