import { Component, OnInit, computed, inject, input, output, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { finalize, map, startWith } from 'rxjs/operators';

import {
  PfButtonComponent,
  PfFieldGroupComponent,
  PfInputComponent,
  PfMultiSelectComponent,
  PfNotificationBannerComponent,
  PfSelectComponent,
  PfTextAreaComponent,
} from '../../../shared/components';
import {
  CARD_NETWORK_OPTIONS,
  CURRENCY_OPTIONS,
  PAYMENT_METHOD_OPTIONS,
  CardNetwork,
  Currency,
  PaymentMethod,
  RoutingRule,
  SelectOption,
} from '../../../shared/models';
import { ApiService, ToasterService } from '../../../shared/services';
import {
  amountValidator,
  applyServerIssues,
  gatewayLabel,
  revealErrors,
} from '../../../shared/utils';
import {
  RULE_ENABLED_OPTIONS,
  RoutingRuleFormValue,
  RoutingRulesService,
} from '../../routing-rules.service';

/**
 * Body of the "Add New Smart Routing Rule" / "Edit Smart Routing Rule" modal: rule name,
 * status, priority, the rule conditions (all must hold) and the acquirers the rule forces,
 * blocks or prefers (routing is manual; there is no strategy to pick). Created each time the
 * modal opens, so Add always starts empty and a cancelled edit does not carry over.
 */
@Component({
  selector: 'app-edit-routing-rule',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfButtonComponent,
    PfFieldGroupComponent,
    PfInputComponent,
    PfMultiSelectComponent,
    PfNotificationBannerComponent,
    PfSelectComponent,
    PfTextAreaComponent,
  ],
  templateUrl: './edit-routing-rule.component.html',
  styleUrls: ['./edit-routing-rule.component.scss'],
})
export class EditRoutingRuleComponent implements OnInit {
  private readonly service = inject(RoutingRulesService);
  private readonly toaster = inject(ToasterService);

  /** `null` = add a new rule. */
  readonly rule = input<RoutingRule | null>(null);
  readonly readOnly = input<boolean>(false);
  readonly nextPriority = input<number>(10);
  readonly gatewayOptions = input<SelectOption[]>([]);
  /** Loaded rules, for the "Rule Name must be unique within its scope" check. */
  readonly existingRules = input<readonly RoutingRule[]>([]);
  /** Scope of a new rule: the selected merchant, or null (global) when none is selected. */
  readonly newRuleMerchantId = input<string | null>(null);

  readonly saved = output<RoutingRule>();
  readonly cancelled = output<void>();
  /** True while the request runs, so the modal cannot be closed. */
  readonly busy = output<boolean>();

  protected readonly formId = 'routing-rule-form';
  protected readonly statusOptions = RULE_ENABLED_OPTIONS;
  protected readonly methodOptions = PAYMENT_METHOD_OPTIONS;
  protected readonly currencyOptions = CURRENCY_OPTIONS;
  protected readonly networkOptions = CARD_NETWORK_OPTIONS;
  protected readonly saving = signal(false);
  protected readonly formError = signal<string | null>(null);
  /** Order of the preferred acquirers (the multi-select only knows membership). */
  protected readonly preferredOrder = signal<string[]>([]);

  protected readonly form = new FormGroup({
    name: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(80)],
    }),
    description: new FormControl('', {
      nonNullable: true,
      validators: [Validators.maxLength(500)],
    }),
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
    preferredGateways: new FormControl<string[]>([], { nonNullable: true }),
    forcedGateways: new FormControl<string[]>([], { nonNullable: true }),
    blockedGateways: new FormControl<string[]>([], { nonNullable: true }),
  });

  private readonly value = toSignal(
    this.form.valueChanges.pipe(
      startWith(null),
      map(() => this.form.getRawValue()),
    ),
    { initialValue: this.form.getRawValue() },
  );

  protected readonly showCardNetworks = computed(() => {
    const methods = this.value().conditions.methods;
    return methods.length === 0 || methods.includes('card');
  });
  protected readonly isGlobal = computed(() => {
    const rule = this.rule();
    return rule ? rule.merchantId === null : this.newRuleMerchantId() === null;
  });

  ngOnInit(): void {
    const rule = this.rule();
    const value = rule ? this.service.toForm(rule) : this.service.emptyForm(this.nextPriority());
    this.form.reset(value);
    this.preferredOrder.set([...value.preferredGateways]);
    if (this.readOnly()) {
      this.form.disable();
    }
  }

  protected gatewayName(code: string): string {
    return (
      this.gatewayOptions().find((option) => option.value === code)?.label ?? gatewayLabel(code)
    );
  }

  /** Keeps the chosen order and appends newly picked acquirers at the end. */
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

  protected cancel(): void {
    if (!this.saving()) {
      this.cancelled.emit();
    }
  }

  protected submit(): void {
    if (this.readOnly() || this.saving()) {
      return;
    }
    const value: RoutingRuleFormValue = {
      ...this.form.getRawValue(),
      preferredGateways: this.preferredOrder(),
    };
    const rule = this.rule();
    const issues = this.service.validate(value);
    const scope = rule ? rule.merchantId : this.newRuleMerchantId();
    if (this.service.nameTaken(value.name, scope, this.existingRules(), rule?.id ?? null)) {
      issues['name'] = this.service.nameTakenMessage(value.name);
    }
    const issueList = Object.entries(issues).map(([path, message]) => ({ path, message }));
    applyServerIssues(this.form, issueList);
    if (this.form.invalid || issueList.length) {
      revealErrors(this.form);
      return;
    }
    const body = this.service.buildInput(value);
    this.setSaving(true);
    this.formError.set(null);
    const request = rule ? this.service.update(rule.id, body) : this.service.create(body);
    request.pipe(finalize(() => this.setSaving(false))).subscribe({
      next: (response) => {
        this.toaster.success('Rule saved.');
        this.saved.emit(response.data);
      },
      error: (error: unknown) => {
        const apiError = ApiService.toApiError(error);
        const unmatched = applyServerIssues(this.form, apiError.issues);
        if (!apiError.isValidation || unmatched.length) {
          const details = unmatched.map((issue) => issue.message).join(' ');
          this.formError.set(details || apiError.message);
        }
        this.toaster.error(
          apiError.isValidation
            ? 'Failed to save rule.'
            : apiError.message || 'Failed to save rule.',
        );
      },
    });
  }

  private setSaving(saving: boolean): void {
    this.saving.set(saving);
    this.busy.emit(saving);
  }
}
