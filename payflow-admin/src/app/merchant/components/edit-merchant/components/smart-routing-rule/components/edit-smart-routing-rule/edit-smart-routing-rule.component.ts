import { Component, OnInit, computed, inject, input, output, signal } from '@angular/core';
import { outputFromObservable, toObservable } from '@angular/core/rxjs-interop';
import {
  AbstractControl,
  FormArray,
  FormControl,
  FormGroup,
  ReactiveFormsModule,
  ValidationErrors,
  Validators,
} from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { Observable, forkJoin, of } from 'rxjs';
import { finalize } from 'rxjs/operators';

import { MENU_PERMISSIONS } from '../../../../../../../app.permissions';
import {
  BreadcrumbItem,
  PfButtonComponent,
  PfInputComponent,
  PfMultiSelectComponent,
  PfNotificationBannerComponent,
  PfPageHeaderComponent,
  PfSelectComponent,
  PfSpinnerComponent,
} from '../../../../../../../shared/components';
import {
  CARD_NETWORK_OPTIONS,
  CURRENCY_OPTIONS,
  GatewayOption,
  PAYMENT_METHOD_OPTIONS,
  RoutingRule,
  SelectOption,
} from '../../../../../../../shared/models';
import {
  ApiService,
  SimpleAccessService,
  ToasterService,
} from '../../../../../../../shared/services';
import { applyServerIssues, revealErrors } from '../../../../../../../shared/utils';
import {
  RuleConditionField,
  RuleConditionRow,
  RuleFormValue,
} from '../../../../../../merchant.models';
import {
  MAX_RULE_PRIORITY,
  MerchantService,
  RULE_CONDITION_OPTIONS,
} from '../../../../../../merchant.service';

type ConditionGroup = FormGroup<{
  field: FormControl<RuleConditionField>;
  amount: FormControl<string>;
  values: FormControl<string[]>;
}>;

/**
 * Smart routing rule editor of one merchant: name, status, priority, AND-ed conditions and the
 * target gateway. Used inside the SMART ROUTING RULE tab's dialog (`embedded`) and on the routes
 * /merchant-route/smart-routing-rule/create|edit/:id?merchantId=...
 */
@Component({
  selector: 'app-edit-smart-routing-rule',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfButtonComponent,
    PfInputComponent,
    PfMultiSelectComponent,
    PfNotificationBannerComponent,
    PfPageHeaderComponent,
    PfSelectComponent,
    PfSpinnerComponent,
  ],
  templateUrl: './edit-smart-routing-rule.component.html',
  styleUrls: ['./edit-smart-routing-rule.component.scss'],
})
export class EditSmartRoutingRuleComponent implements OnInit {
  private readonly service = inject(MerchantService);
  private readonly simpleAccess = inject(SimpleAccessService);
  private readonly toaster = inject(ToasterService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  /** Merchant the rule belongs to; on the routes it comes from `?merchantId=`. */
  readonly merchantId = input<string | null>(null);
  /** Rule to edit; on the routes it comes from `:id`. Null = a new rule. */
  readonly ruleId = input<string | null>(null);
  /** The merchant's rules when the caller already has them (name and condition checks). */
  readonly rules = input<RoutingRule[] | null>(null);
  readonly readOnly = input<boolean>(false);
  /** Inside a dialog: no page header, and Save / Cancel only emit. */
  readonly embedded = input<boolean>(false);

  readonly saved = output<RoutingRule>();
  readonly cancelled = output<void>();

  protected readonly conditionOptions = RULE_CONDITION_OPTIONS;
  protected readonly statusOptions: SelectOption<boolean>[] = [
    { value: true, label: 'Active' },
    { value: false, label: 'Suspended' },
  ];
  protected readonly maxPriority = MAX_RULE_PRIORITY;

  protected readonly resolvedMerchantId = signal<string | null>(null);
  protected readonly resolvedRuleId = signal<string | null>(null);
  protected readonly loading = signal(false);
  protected readonly saving = signal(false);
  /** True while a save is on its way; the host passes it to pf-modal [busy] so the dialog stays open. */
  readonly busy = outputFromObservable(toObservable(this.saving));
  protected readonly loadError = signal<string | null>(null);
  protected readonly formError = signal<string | null>(null);
  protected readonly conditionsError = signal<string | null>(null);
  protected readonly gateways = signal<GatewayOption[]>([]);
  private readonly merchantRules = signal<RoutingRule[]>([]);
  private readonly rule = signal<RoutingRule | null>(null);

  private readonly canEdit = computed(() =>
    this.simpleAccess.can(MENU_PERMISSIONS.merchants, 'Edit'),
  );
  protected readonly isReadOnly = computed(() => this.readOnly() || !this.canEdit());
  protected readonly title = computed(() => {
    if (!this.resolvedRuleId()) {
      return 'New routing rule';
    }
    return this.isReadOnly() ? 'View routing rule' : 'Edit routing rule';
  });
  // The back arrow and the crumb open the merchant on its Smart routing tab, where the rule lives.
  protected readonly breadcrumbs = computed<BreadcrumbItem[]>(() => {
    const merchantId = this.resolvedMerchantId();
    return [
      { label: 'Merchant list', link: '/merchant-route' },
      ...(merchantId
        ? [
            {
              label: 'Smart routing',
              link: `/merchant-route/edit/${merchantId}`,
              queryParams: { tab: 'routing' },
            },
          ]
        : []),
      { label: this.title() },
    ];
  });

  /** Back arrow of the standalone page: the merchant's Smart routing tab, or the list without one. */
  protected readonly backLink = computed(() => {
    const merchantId = this.resolvedMerchantId();
    return merchantId ? `/merchant-route/edit/${merchantId}` : '/merchant-route';
  });
  protected readonly backQueryParams = computed(() =>
    this.resolvedMerchantId() ? { tab: 'routing' } : null,
  );
  protected readonly backLabel = computed(() =>
    this.resolvedMerchantId() ? 'Smart routing' : 'Merchant list',
  );

  protected readonly gatewayOptions = computed<SelectOption<string>[]>(() => {
    const current = this.rule() ? this.service.targetGatewayOf(this.rule()!) : null;
    return this.gateways()
      .filter((gateway) => gateway.enabled || gateway.code === current)
      .map((gateway) => ({ value: gateway.code, label: gateway.name }));
  });

  protected readonly form = new FormGroup({
    name: new FormControl('', {
      nonNullable: true,
      validators: [
        Validators.required,
        Validators.maxLength(80),
        (control) => this.uniqueName(control),
      ],
    }),
    enabled: new FormControl(true, { nonNullable: true }),
    priority: new FormControl<number | null>(1, [
      Validators.required,
      Validators.min(1),
      Validators.max(MAX_RULE_PRIORITY),
    ]),
    conditions: new FormArray<ConditionGroup>([]),
    gateway: new FormControl<string | null>(null, Validators.required),
  });

  ngOnInit(): void {
    const params = this.route.snapshot;
    const merchantId = this.merchantId() ?? params.queryParamMap.get('merchantId');
    const ruleId = this.ruleId() ?? (this.embedded() ? null : params.paramMap.get('id'));
    this.resolvedMerchantId.set(merchantId);
    this.resolvedRuleId.set(ruleId);
    if (!merchantId) {
      this.loadError.set('Open this page from a merchant: the merchant is missing.');
      return;
    }
    this.load(merchantId, ruleId);
  }

  protected get conditionRows(): ConditionGroup[] {
    return this.form.controls.conditions.controls;
  }

  protected valueOptions(field: RuleConditionField): ReadonlyArray<SelectOption<string>> {
    switch (field) {
      case 'methods':
        return PAYMENT_METHOD_OPTIONS;
      case 'currencies':
        return CURRENCY_OPTIONS;
      case 'cardNetworks':
        return CARD_NETWORK_OPTIONS;
      default:
        return [];
    }
  }

  protected isAmount(field: RuleConditionField): boolean {
    return field === 'amountMin' || field === 'amountMax';
  }

  /** "Add condition": the first condition field not used yet. */
  protected addCondition(): void {
    const used = new Set(this.conditionRows.map((row) => row.controls.field.value));
    const field =
      this.conditionOptions.find((option) => !used.has(option.value))?.value ?? 'amountMin';
    this.form.controls.conditions.push(this.conditionGroup({ field, amount: '', values: [] }));
    this.conditionsError.set(null);
  }

  protected removeCondition(index: number): void {
    this.form.controls.conditions.removeAt(index);
    this.conditionsError.set(null);
  }

  /** A new field clears the row's previous value. */
  protected onFieldChange(row: ConditionGroup): void {
    row.patchValue({ amount: '', values: [] });
    this.conditionsError.set(null);
  }

  protected save(): void {
    const merchantId = this.resolvedMerchantId();
    if (!merchantId || this.isReadOnly() || this.saving()) {
      return;
    }
    this.formError.set(null);
    this.form.controls.name.updateValueAndValidity();
    const value: RuleFormValue = this.form.getRawValue();
    const problem = this.conditionsProblem(value.conditions);
    this.conditionsError.set(problem);
    if (this.form.invalid || problem) {
      revealErrors(this.form);
      return;
    }
    const ruleId = this.resolvedRuleId();
    const body = this.service.buildRuleInput(value);
    const request$: Observable<RoutingRule> = ruleId
      ? this.service.updateRule(merchantId, ruleId, body)
      : this.service.createRule(merchantId, body);
    this.saving.set(true);
    request$.pipe(finalize(() => this.saving.set(false))).subscribe({
      next: (rule) => {
        this.toaster.success('Rule saved successfully.');
        this.saved.emit(rule);
        if (!this.embedded()) {
          this.back();
        }
      },
      error: (error: unknown) => {
        const apiError = ApiService.toApiError(error);
        const unmatched = applyServerIssues(this.form, apiError.issues);
        this.formError.set(
          unmatched.length ? unmatched.map((issue) => issue.message).join(' ') : apiError.message,
        );
        this.toaster.error('Failed to save rule.');
      },
    });
  }

  protected cancel(): void {
    this.cancelled.emit();
    if (!this.embedded()) {
      this.back();
    }
  }

  private back(): void {
    const merchantId = this.resolvedMerchantId();
    void this.router.navigate(
      merchantId ? ['/merchant-route', 'edit', merchantId] : ['/merchant-route'],
      merchantId ? { queryParams: { tab: 'routing' } } : {},
    );
  }

  private load(merchantId: string, ruleId: string | null): void {
    this.loading.set(true);
    this.loadError.set(null);
    const known = this.rules();
    forkJoin({
      gateways: this.service.gatewayOptions(),
      rules: known ? of(known) : this.service.listRules(merchantId),
    })
      .pipe(finalize(() => this.loading.set(false)))
      .subscribe({
        next: ({ gateways, rules }) => {
          this.gateways.set(gateways);
          this.merchantRules.set(rules);
          if (!ruleId) {
            this.fill(null, rules);
            return;
          }
          const found = rules.find((rule) => rule.id === ruleId);
          if (found) {
            this.fill(found, rules);
            return;
          }
          this.loading.set(true);
          this.service
            .getRule(merchantId, ruleId)
            .pipe(finalize(() => this.loading.set(false)))
            .subscribe({
              next: (rule) => this.fill(rule, rules),
              error: (error: unknown) => this.loadError.set(ApiService.toApiError(error).message),
            });
        },
        error: (error: unknown) => this.loadError.set(ApiService.toApiError(error).message),
      });
  }

  private fill(rule: RoutingRule | null, rules: RoutingRule[]): void {
    this.rule.set(rule);
    const conditions = this.form.controls.conditions;
    conditions.clear();
    for (const row of this.service.rowsFromConditions(rule?.conditions)) {
      conditions.push(this.conditionGroup(row));
    }
    this.form.patchValue({
      name: rule?.name ?? '',
      enabled: rule?.enabled ?? true,
      priority: rule?.priority ?? this.service.nextFreePriority(rules),
      gateway: rule ? this.service.targetGatewayOf(rule) : null,
    });
    this.form.markAsPristine();
    if (this.isReadOnly()) {
      this.form.disable();
    }
  }

  private conditionGroup(row: RuleConditionRow): ConditionGroup {
    return new FormGroup({
      field: new FormControl<RuleConditionField>(row.field, { nonNullable: true }),
      amount: new FormControl(row.amount, { nonNullable: true }),
      values: new FormControl<string[]>(row.values, { nonNullable: true }),
    });
  }

  private conditionsProblem(rows: RuleConditionRow[]): string | null {
    const problem = this.service.conditionsProblem(rows);
    if (problem) {
      return problem;
    }
    const same = this.service.sameConditionsRule(
      this.service.conditionsFromRows(rows),
      this.merchantRules(),
      this.resolvedRuleId(),
    );
    return same
      ? `A rule with the same conditions already exists ("${same.name}"). Please change the conditions.`
      : null;
  }

  private uniqueName(control: AbstractControl<string>): ValidationErrors | null {
    const same = this.service.sameNameRule(
      control.value ?? '',
      this.merchantRules(),
      this.resolvedRuleId(),
    );
    return same
      ? {
          duplicate: `A rule named "${same.name}" already exists. Please use a different rule name.`,
        }
      : null;
  }
}
