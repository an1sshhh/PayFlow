import { Component, computed, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { finalize, map, startWith } from 'rxjs/operators';

import { amountValidator } from '../../gateway-config/gateway-config.service';
import {
  PfButtonComponent,
  PfDrawerComponent,
  PfFieldGroupComponent,
  PfInputComponent,
  PfMultiSelectComponent,
  PfNotificationBannerComponent,
  PfSelectComponent,
  PfSwitchComponent,
  PfTextAreaComponent,
} from '../../shared/components';
import {
  CARD_NETWORK_OPTIONS,
  CURRENCY_OPTIONS,
  CardNetwork,
  Currency,
  PAYMENT_METHOD_OPTIONS,
  PaymentMethod,
  RoutingRule,
  RoutingStrategy,
  RoutingStrategyInfo,
  RoutingWeights,
  SelectOption,
} from '../../shared/models';
import { ApiService, ToasterService } from '../../shared/services';
import { applyServerIssues, gatewayLabel, revealErrors } from '../../shared/utils';
import {
  RoutingRuleFormValue,
  RoutingRulesService,
  WEIGHT_KEYS,
  WEIGHT_LABELS,
} from '../routing-rules.service';

const weight = () =>
  new FormControl<number>(0, {
    nonNullable: true,
    validators: [Validators.required, Validators.min(0), Validators.max(100)],
  });

/** Create / edit drawer of a routing rule (conditions + action). */
@Component({
  selector: 'app-rule-form',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfButtonComponent,
    PfDrawerComponent,
    PfFieldGroupComponent,
    PfInputComponent,
    PfMultiSelectComponent,
    PfNotificationBannerComponent,
    PfSelectComponent,
    PfSwitchComponent,
    PfTextAreaComponent,
  ],
  templateUrl: './rule-form.component.html',
  styleUrls: ['./rule-form.component.scss'],
})
export class RuleFormComponent {
  private readonly service = inject(RoutingRulesService);
  private readonly toaster = inject(ToasterService);

  readonly open = model<boolean>(false);
  /** `null` = create a new rule. */
  readonly rule = input<RoutingRule | null>(null);
  readonly readOnly = input<boolean>(false);
  readonly nextPriority = input<number>(10);
  readonly gatewayOptions = input<SelectOption[]>([]);
  readonly strategies = input<RoutingStrategyInfo[]>([]);
  readonly defaultWeights = input.required<RoutingWeights>();
  readonly saved = output<RoutingRule>();

  protected readonly formId = 'routing-rule-form';
  protected readonly methodOptions = PAYMENT_METHOD_OPTIONS;
  protected readonly currencyOptions = CURRENCY_OPTIONS;
  protected readonly networkOptions = CARD_NETWORK_OPTIONS;
  protected readonly weightKeys = WEIGHT_KEYS;
  protected readonly weightLabels = WEIGHT_LABELS;
  protected readonly saving = signal(false);
  protected readonly formError = signal<string | null>(null);
  /** Order of the preferred gateways (the multi-select only knows membership). */
  protected readonly preferredOrder = signal<string[]>([]);

  protected readonly form = new FormGroup({
    name: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(80)],
    }),
    description: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(500)] }),
    enabled: new FormControl(true, { nonNullable: true }),
    priority: new FormControl<number | null>(10, [
      Validators.required,
      Validators.min(1),
      Validators.max(1000),
    ]),
    conditions: new FormGroup({
      amountMin: new FormControl('', { nonNullable: true, validators: [amountValidator] }),
      amountMax: new FormControl('', { nonNullable: true, validators: [amountValidator] }),
      methods: new FormControl<PaymentMethod[]>([], { nonNullable: true }),
      currencies: new FormControl<Currency[]>([], { nonNullable: true }),
      cardNetworks: new FormControl<CardNetwork[]>([], { nonNullable: true }),
    }),
    strategy: new FormControl<RoutingStrategy>('SUCCESS_RATE', { nonNullable: true }),
    preferredGateways: new FormControl<string[]>([], { nonNullable: true }),
    forcedGateways: new FormControl<string[]>([], { nonNullable: true }),
    blockedGateways: new FormControl<string[]>([], { nonNullable: true }),
    weights: new FormGroup({
      successRate: weight(),
      cost: weight(),
      latency: weight(),
      priority: weight(),
    }),
  });

  private readonly value = toSignal(
    this.form.valueChanges.pipe(
      startWith(null),
      map(() => this.form.getRawValue()),
    ),
    { initialValue: this.form.getRawValue() },
  );

  protected readonly strategy = computed(() => this.value().strategy);
  protected readonly strategyOptions = computed<SelectOption<RoutingStrategy>[]>(() =>
    this.strategies().map((info) => ({
      value: info.strategy,
      label: info.label,
      description: info.description,
    })),
  );
  protected readonly strategyDescription = computed(
    () => this.strategies().find((info) => info.strategy === this.strategy())?.description ?? '',
  );
  protected readonly showCardNetworks = computed(() => {
    const methods = this.value().conditions.methods;
    return methods.length === 0 || methods.includes('card');
  });
  protected readonly weightTotal = computed(() =>
    WEIGHT_KEYS.reduce((total, key) => total + (Number(this.value().weights[key]) || 0), 0),
  );
  protected readonly weightShares = computed(() => {
    const total = this.weightTotal();
    return WEIGHT_KEYS.map((key) => ({
      key,
      label: WEIGHT_LABELS[key],
      share: total > 0 ? Math.round(((Number(this.value().weights[key]) || 0) / total) * 100) : 0,
    }));
  });
  protected readonly title = computed(() => {
    const rule = this.rule();
    if (!rule) {
      return 'New routing rule';
    }
    return this.readOnly() ? rule.name : 'Edit routing rule';
  });

  constructor() {
    // Fill the form every time the drawer opens.
    effect(() => {
      if (this.open()) {
        untracked(() => this.fill());
      }
    });
  }

  protected gatewayName(code: string): string {
    return (
      this.gatewayOptions().find((option) => option.value === code)?.label ?? gatewayLabel(code)
    );
  }

  /** Keeps the chosen order and appends newly picked gateways at the end. */
  protected onPreferredChange(value: (string | number)[]): void {
    const picked = value.map(String);
    this.preferredOrder.update((order) => [
      ...order.filter((code) => picked.includes(code)),
      ...picked.filter((code) => !order.includes(code)),
    ]);
  }

  protected movePreferred(index: number, direction: -1 | 1): void {
    this.preferredOrder.update((order) => {
      const next = [...order];
      const target = index + direction;
      if (target < 0 || target >= next.length) {
        return order;
      }
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
    this.form.markAsDirty();
  }

  protected close(): void {
    this.open.set(false);
  }

  protected submit(): void {
    if (this.readOnly()) {
      return;
    }
    const value: RoutingRuleFormValue = {
      ...this.form.getRawValue(),
      preferredGateways: this.preferredOrder(),
    };
    const issues = this.service.validate(value);
    const issueList = Object.entries(issues).map(([path, message]) => ({ path, message }));
    applyServerIssues(this.form, issueList);
    if (this.form.invalid || issueList.length) {
      revealErrors(this.form);
      return;
    }
    const body = this.service.buildInput(value);
    const rule = this.rule();
    this.saving.set(true);
    this.formError.set(null);
    const request = rule ? this.service.update(rule.id, body) : this.service.create(body);
    request.pipe(finalize(() => this.saving.set(false))).subscribe({
      next: (response) => {
        this.toaster.success(response.message || (rule ? 'Rule updated' : 'Rule created'));
        this.saved.emit(response.data);
        this.open.set(false);
      },
      error: (error: unknown) => {
        const apiError = ApiService.toApiError(error);
        const unmatched = applyServerIssues(this.form, apiError.issues);
        if (!apiError.isValidation || unmatched.length) {
          const details = unmatched.map((issue) => issue.message).join(' ');
          this.formError.set(details || apiError.message);
        }
      },
    });
  }

  private fill(): void {
    const rule = this.rule();
    const value = rule
      ? this.service.toForm(rule, this.defaultWeights())
      : this.service.emptyForm(this.nextPriority(), this.defaultWeights());
    this.form.reset(value);
    this.preferredOrder.set([...value.preferredGateways]);
    this.formError.set(null);
    if (this.readOnly()) {
      this.form.disable();
    } else {
      this.form.enable();
    }
  }
}
