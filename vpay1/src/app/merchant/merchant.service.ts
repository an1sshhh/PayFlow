import { Injectable, inject } from '@angular/core';
import { FormGroup, ValidationErrors } from '@angular/forms';
import { Observable } from 'rxjs';

import {
  PASSWORD_HINT,
  WEBHOOK_ALL_EVENTS,
  ApiResponse,
  CardNetwork,
  CreateMerchantRequest,
  CreateMerchantResult,
  CreateWebhookEndpointRequest,
  Currency,
  GatewayOption,
  Merchant,
  MerchantAcquirer,
  MerchantAcquirers,
  MerchantCredentials,
  MerchantListQuery,
  MerchantSettings,
  MerchantStatus,
  PaymentMethod,
  RegeneratedCredentials,
  RoutingRule,
  RoutingRuleConditions,
  RoutingRuleInput,
  SelectOption,
  UpdateMerchantRequest,
  UpdateMerchantSettingsRequest,
  UpdateMerchantStatusRequest,
  UpdateWebhookEndpointRequest,
  WebhookEndpoint,
  WebhookEndpointWithSecret,
  WebhookEventTypeInfo,
} from '../shared/models';
import { ApiRequestOptions, ApiService, GatewayOptionsService, toData } from '../shared/services';
import { fromMinorUnits, generatePassword, toMinorUnits } from '../shared/utils';
import {
  BasicMerchantFormValue,
  CreateMerchantFormValue,
  RuleConditionField,
  RuleConditionRow,
  RuleFormValue,
} from './merchant.models';

/** Page size of the Merchant List. */
export const MERCHANT_PAGE_SIZE = 10;
/** Upper bound of the per-merchant lists shown in the edit tabs (rules, webhooks). */
const TAB_LIST_LIMIT = 100;
/** Highest priority a routing rule may have. */
export const MAX_RULE_PRIORITY = 1000;

/** `http(s)://host...` - the API decides whether the host itself is acceptable. */
export const WEBSITE_PATTERN = /^https?:\/\/[^\s/$.?#][^\s]*$/i;

export type CreateMerchantTab = 'profile' | 'contact';

/** First failing field of the Create Merchant form. */
export interface CreateValidationFailure {
  control: keyof CreateMerchantFormValue;
  tab: CreateMerchantTab;
  message: string;
}

/** Fields of the Create Merchant form in the order they are checked, with their labels. */
const CREATE_FIELDS: readonly {
  control: keyof CreateMerchantFormValue;
  label: string;
  tab: CreateMerchantTab;
}[] = [
  { control: 'name', label: 'Name', tab: 'profile' },
  { control: 'contactEmail', label: 'Email', tab: 'profile' },
  { control: 'legalName', label: 'Company name', tab: 'profile' },
  { control: 'website', label: 'Website', tab: 'profile' },
  { control: 'businessType', label: 'Business type', tab: 'profile' },
  { control: 'contactName', label: 'Contact name', tab: 'contact' },
  { control: 'contactEmailId', label: 'Contact email', tab: 'contact' },
  { control: 'contactPassword', label: 'Contact password', tab: 'contact' },
];

/** API error paths of POST /merchants -> Create Merchant form controls. */
const CREATE_ERROR_PATHS: Record<string, keyof CreateMerchantFormValue> = {
  name: 'name',
  contactEmail: 'contactEmail',
  legalName: 'legalName',
  website: 'website',
  businessType: 'businessType',
  'firstUser.name': 'contactName',
  'firstUser.email': 'contactEmailId',
  'firstUser.password': 'contactPassword',
};

/** Labels of the rule condition fields (the "Add condition" select). */
export const RULE_CONDITION_OPTIONS: SelectOption<RuleConditionField>[] = [
  { value: 'amountMin', label: 'Transaction amount (>=)' },
  { value: 'amountMax', label: 'Transaction amount (<=)' },
  { value: 'methods', label: 'Payment method' },
  { value: 'currencies', label: 'Currency code' },
  { value: 'cardNetworks', label: 'Card network' },
];

/** Merchant Management: the list, create, and every tab of the edit page. */
@Injectable({ providedIn: 'root' })
export class MerchantService {
  private readonly api = inject(ApiService);
  private readonly gatewayDirectory = inject(GatewayOptionsService);

  // ── Merchants ─────────────────────────────────────────────────────────────

  /** Every merchant, whatever merchant the admin has selected in the top bar. */
  list(query: MerchantListQuery): Observable<ApiResponse<Merchant[]>> {
    return this.api.get<Merchant[]>('merchants', query, { skipMerchantScope: true });
  }

  /** One merchant with its settings. `quiet`: the caller renders a missing merchant itself. */
  get(id: string, quiet = false): Observable<Merchant> {
    return this.api
      .get<Merchant>(`merchants/${encodeURIComponent(id)}`, null, {
        skipMerchantScope: true,
        skipErrorToast: quiet,
      })
      .pipe(toData());
  }

  /** Creates the merchant with its first user; the response carries the one-time secret. */
  create(value: CreateMerchantFormValue): Observable<CreateMerchantResult> {
    return this.api
      .post<CreateMerchantResult>('merchants', this.buildCreateRequest(value), {
        skipMerchantScope: true,
        skipErrorToast: true,
      })
      .pipe(toData());
  }

  update(id: string, body: UpdateMerchantRequest): Observable<Merchant> {
    return this.api
      .patch<Merchant>(`merchants/${id}`, body, { skipMerchantScope: true, skipErrorToast: true })
      .pipe(toData());
  }

  setStatus(id: string, status: MerchantStatus, reason?: string): Observable<Merchant> {
    const body: UpdateMerchantStatusRequest = { status, ...(reason ? { reason } : {}) };
    return this.api
      .patch<Merchant>(`merchants/${id}/status`, body, {
        skipMerchantScope: true,
        skipErrorToast: true,
      })
      .pipe(toData());
  }

  updateSettings(id: string, body: UpdateMerchantSettingsRequest): Observable<MerchantSettings> {
    return this.api
      .patch<MerchantSettings>(`merchants/${id}/settings`, body, {
        skipMerchantScope: true,
        skipErrorToast: true,
      })
      .pipe(toData());
  }

  /** MID, secret prefix and last four; never the secret. */
  getCredentials(id: string): Observable<MerchantCredentials> {
    return this.api
      .get<MerchantCredentials>(`merchants/${id}/credentials`, null, { skipMerchantScope: true })
      .pipe(toData());
  }

  /** Issues a new secret; the old one stops working at once. The secret is returned once. */
  regenerateCredentials(id: string): Observable<RegeneratedCredentials> {
    return this.api
      .post<RegeneratedCredentials>(`merchants/${id}/credentials/regenerate`, null, {
        skipMerchantScope: true,
      })
      .pipe(toData());
  }

  /** Acquirers registered on the platform (names and whether they are enabled). */
  gatewayOptions(): Observable<GatewayOption[]> {
    return this.gatewayDirectory.list();
  }

  // ── Smart routing rules (scoped to the merchant with X-Merchant-Id) ───────

  listRules(merchantId: string): Observable<RoutingRule[]> {
    return this.api
      .get<RoutingRule[]>(
        'routing/rules',
        { scope: 'merchant', sort: 'priority', limit: TAB_LIST_LIMIT },
        // Quiet: the Smart routing tab and the rule editor render the load error themselves.
        this.scoped(merchantId, true),
      )
      .pipe(toData());
  }

  getRule(merchantId: string, ruleId: string): Observable<RoutingRule> {
    return this.api
      .get<RoutingRule>(`routing/rules/${ruleId}`, null, this.scoped(merchantId, true))
      .pipe(toData());
  }

  createRule(merchantId: string, body: RoutingRuleInput): Observable<RoutingRule> {
    return this.api
      .post<RoutingRule>('routing/rules', body, this.scoped(merchantId, true))
      .pipe(toData());
  }

  updateRule(
    merchantId: string,
    ruleId: string,
    body: Partial<RoutingRuleInput>,
  ): Observable<RoutingRule> {
    return this.api
      .patch<RoutingRule>(`routing/rules/${ruleId}`, body, this.scoped(merchantId, true))
      .pipe(toData());
  }

  deleteRule(merchantId: string, ruleId: string): Observable<ApiResponse<unknown>> {
    return this.api.delete<unknown>(`routing/rules/${ruleId}`, null, this.scoped(merchantId, true));
  }

  /** `GET /merchants/:id/acquirers`: the merchant's acquirer entries (the default priority). */
  acquirers(merchantId: string): Observable<MerchantAcquirers> {
    return this.api
      .get<MerchantAcquirers>(`merchants/${encodeURIComponent(merchantId)}/acquirers`, null, {
        skipMerchantScope: true,
        skipErrorToast: true,
      })
      .pipe(toData());
  }

  /**
   * The order routing uses when no rule matches: the entries it can use (ACTIVE with verified
   * credentials), by priority. PAY-IN off = none.
   */
  defaultPriorityOrder(data: MerchantAcquirers): MerchantAcquirer[] {
    if (!data.allowPayin) {
      return [];
    }
    return data.acquirers
      .filter((entry) => entry.active && !!entry.verifiedAt)
      .sort((a, b) => a.priority - b.priority || a.gatewayCode.localeCompare(b.gatewayCode));
  }

  // ── Webhooks (scoped to the merchant with X-Merchant-Id) ──────────────────

  listWebhooks(merchantId: string): Observable<WebhookEndpoint[]> {
    return this.api
      .get<WebhookEndpoint[]>(
        'webhooks/endpoints',
        { limit: TAB_LIST_LIMIT, sort: '-createdAt' },
        this.scoped(merchantId),
      )
      .pipe(toData());
  }

  eventTypes(): Observable<WebhookEventTypeInfo[]> {
    return this.api
      .get<WebhookEventTypeInfo[]>('webhooks/event-types', null, { skipMerchantScope: true })
      .pipe(toData());
  }

  createWebhook(
    merchantId: string,
    body: CreateWebhookEndpointRequest,
  ): Observable<WebhookEndpointWithSecret> {
    return this.api
      .post<WebhookEndpointWithSecret>('webhooks/endpoints', body, this.scoped(merchantId, true))
      .pipe(toData());
  }

  updateWebhook(
    merchantId: string,
    id: string,
    body: UpdateWebhookEndpointRequest,
  ): Observable<WebhookEndpoint> {
    return this.api
      .patch<WebhookEndpoint>(`webhooks/endpoints/${id}`, body, this.scoped(merchantId, true))
      .pipe(toData());
  }

  deleteWebhook(merchantId: string, id: string): Observable<ApiResponse<unknown>> {
    return this.api.delete<unknown>(
      `webhooks/endpoints/${id}`,
      null,
      this.scoped(merchantId, true),
    );
  }

  rotateWebhookSecret(merchantId: string, id: string): Observable<WebhookEndpointWithSecret> {
    return this.api
      .post<WebhookEndpointWithSecret>(
        `webhooks/endpoints/${id}/rotate-secret`,
        null,
        this.scoped(merchantId),
      )
      .pipe(toData());
  }

  sendWebhookTest(merchantId: string, id: string): Observable<ApiResponse<unknown>> {
    return this.api.post<unknown>(`webhooks/endpoints/${id}/test`, null, this.scoped(merchantId));
  }

  // ── Create Merchant ───────────────────────────────────────────────────────

  buildCreateRequest(value: CreateMerchantFormValue): CreateMerchantRequest {
    const request: CreateMerchantRequest = {
      name: value.name.trim(),
      contactEmail: value.contactEmail.trim(),
      firstUser: {
        name: value.contactName.trim(),
        email: value.contactEmailId.trim(),
        password: value.contactPassword,
      },
    };
    const legalName = value.legalName.trim();
    const website = value.website.trim();
    const businessType = value.businessType.trim();
    return {
      ...request,
      ...(legalName ? { legalName } : {}),
      ...(website ? { website } : {}),
      ...(businessType ? { businessType } : {}),
    };
  }

  /** The first invalid field, tab by tab, with the message of the validation dialog. */
  firstCreateFailure(form: FormGroup): CreateValidationFailure | null {
    for (const field of CREATE_FIELDS) {
      const errors = form.get(field.control)?.errors;
      if (errors) {
        return {
          control: field.control,
          tab: field.tab,
          message: this.failureMessage(field.label, errors),
        };
      }
    }
    return null;
  }

  /** Maps a create API error path (`firstUser.email`) onto the form control. */
  createControlOf(path: string): keyof CreateMerchantFormValue | null {
    return CREATE_ERROR_PATHS[path] ?? null;
  }

  tabOfControl(control: keyof CreateMerchantFormValue): CreateMerchantTab {
    return CREATE_FIELDS.find((field) => field.control === control)?.tab ?? 'profile';
  }

  /**
   * Strong temporary password that satisfies the API rule (8-72 characters, upper, lower,
   * digit, symbol), generated with the browser's CSPRNG.
   */
  generatePassword(length = 16): string {
    return generatePassword(length);
  }

  // ── BASIC tab ─────────────────────────────────────────────────────────────

  toBasicForm(merchant: Merchant): BasicMerchantFormValue {
    return {
      name: merchant.name,
      contactEmail: merchant.contactEmail,
      legalName: merchant.legalName ?? '',
      website: merchant.website ?? '',
      businessType: merchant.businessType ?? '',
      defaultCurrency: merchant.settings?.defaultCurrency ?? 'INR',
      status: merchant.status,
      reason: '',
    };
  }

  /** Only the profile fields that changed; an emptied optional text is cleared with null. */
  buildProfilePatch(merchant: Merchant, value: BasicMerchantFormValue): UpdateMerchantRequest {
    const patch: UpdateMerchantRequest = {};
    const name = value.name.trim();
    const contactEmail = value.contactEmail.trim();
    if (name !== merchant.name) {
      patch.name = name;
    }
    if (contactEmail !== merchant.contactEmail) {
      patch.contactEmail = contactEmail;
    }
    const optional: ('legalName' | 'website' | 'businessType')[] = [
      'legalName',
      'website',
      'businessType',
    ];
    for (const key of optional) {
      const next = value[key].trim() || null;
      if (next !== (merchant[key] ?? null)) {
        patch[key] = next;
      }
    }
    return patch;
  }

  // ── SMART ROUTING RULE tab ────────────────────────────────────────────────

  /** The priority after the highest one in use (1 without rules), else the lowest free one. */
  nextFreePriority(rules: RoutingRule[]): number {
    const highest = rules.reduce((max, rule) => Math.max(max, rule.priority), 0);
    if (highest < MAX_RULE_PRIORITY) {
      return highest + 1;
    }
    const used = new Set(rules.map((rule) => rule.priority));
    for (let priority = 1; priority <= MAX_RULE_PRIORITY; priority += 1) {
      if (!used.has(priority)) {
        return priority;
      }
    }
    return MAX_RULE_PRIORITY;
  }

  /** The editor rows of stored conditions. */
  rowsFromConditions(conditions: RoutingRuleConditions | null | undefined): RuleConditionRow[] {
    if (!conditions) {
      return [];
    }
    const rows: RuleConditionRow[] = [];
    if (conditions.amountMin !== null && conditions.amountMin !== undefined) {
      rows.push({ field: 'amountMin', amount: fromMinorUnits(conditions.amountMin), values: [] });
    }
    if (conditions.amountMax !== null && conditions.amountMax !== undefined) {
      rows.push({ field: 'amountMax', amount: fromMinorUnits(conditions.amountMax), values: [] });
    }
    if (conditions.methods?.length) {
      rows.push({ field: 'methods', amount: '', values: [...conditions.methods] });
    }
    if (conditions.currencies?.length) {
      rows.push({ field: 'currencies', amount: '', values: [...conditions.currencies] });
    }
    if (conditions.cardNetworks?.length) {
      rows.push({ field: 'cardNetworks', amount: '', values: [...conditions.cardNetworks] });
    }
    return rows;
  }

  /** The API conditions of the editor rows (rows are AND-ed). */
  conditionsFromRows(rows: RuleConditionRow[]): RoutingRuleConditions {
    const conditions: RoutingRuleConditions = {
      amountMin: null,
      amountMax: null,
      methods: [],
      currencies: [],
      cardNetworks: [],
    };
    for (const row of rows) {
      switch (row.field) {
        case 'amountMin':
          conditions.amountMin = toMinorUnits(row.amount);
          break;
        case 'amountMax':
          conditions.amountMax = toMinorUnits(row.amount);
          break;
        case 'methods':
          conditions.methods = this.merge(conditions.methods, row.values as PaymentMethod[]);
          break;
        case 'currencies':
          conditions.currencies = this.merge(conditions.currencies, row.values as Currency[]);
          break;
        case 'cardNetworks':
          conditions.cardNetworks = this.merge(
            conditions.cardNetworks,
            row.values as CardNetwork[],
          );
          break;
      }
    }
    return conditions;
  }

  /** Message of the first problem of the condition rows, or null. */
  conditionsProblem(rows: RuleConditionRow[]): string | null {
    if (!rows.length) {
      return 'Please add at least one rule condition before saving.';
    }
    const fields = rows.map((row) => row.field);
    if (new Set(fields).size !== fields.length) {
      return 'Each condition can be added only once.';
    }
    for (const row of rows) {
      const isAmount = row.field === 'amountMin' || row.field === 'amountMax';
      const incomplete = isAmount ? !toMinorUnits(row.amount) : !row.values.length;
      if (incomplete) {
        return 'Please complete every rule condition before saving.';
      }
    }
    const conditions = this.conditionsFromRows(rows);
    if (
      conditions.amountMin !== null &&
      conditions.amountMax !== null &&
      conditions.amountMin > conditions.amountMax
    ) {
      return 'The minimum amount must not be greater than the maximum amount.';
    }
    return null;
  }

  /** Another rule of the merchant with exactly these conditions, if any. */
  sameConditionsRule(
    conditions: RoutingRuleConditions,
    rules: RoutingRule[],
    excludeId: string | null,
  ): RoutingRule | null {
    const key = this.conditionsKey(conditions);
    return (
      rules.find((rule) => rule.id !== excludeId && this.conditionsKey(rule.conditions) === key) ??
      null
    );
  }

  /** Another rule of the merchant with this name (case-insensitive), if any. */
  sameNameRule(name: string, rules: RoutingRule[], excludeId: string | null): RoutingRule | null {
    const wanted = name.trim().toLowerCase();
    if (!wanted) {
      return null;
    }
    return (
      rules.find((rule) => rule.id !== excludeId && rule.name.trim().toLowerCase() === wanted) ??
      null
    );
  }

  /** The editor's single target gateway of a stored rule. */
  targetGatewayOf(rule: RoutingRule): string | null {
    return rule.forcedGateways[0] ?? rule.preferredGateways[0] ?? null;
  }

  /** Body of POST / PATCH: the target gateway is forced and ranked by priority. */
  buildRuleInput(value: RuleFormValue): RoutingRuleInput {
    return {
      name: value.name.trim(),
      enabled: value.enabled,
      priority: value.priority ?? 1,
      conditions: this.conditionsFromRows(value.conditions),
      forcedGateways: value.gateway ? [value.gateway] : [],
      preferredGateways: [],
      blockedGateways: [],
    };
  }

  // ── WEBHOOKS tab ──────────────────────────────────────────────────────────

  /** `['*']` wins over any explicit event type. */
  normalizeEvents(events: string[]): string[] {
    return events.includes(WEBHOOK_ALL_EVENTS) ? [WEBHOOK_ALL_EVENTS] : events;
  }

  eventsLabel(events: string[]): string {
    return events.includes(WEBHOOK_ALL_EVENTS) ? 'All events' : events.join(', ');
  }

  // ── helpers ───────────────────────────────────────────────────────────────

  private scoped(merchantId: string, quiet = false): ApiRequestOptions {
    return { headers: { 'X-Merchant-Id': merchantId }, skipErrorToast: quiet };
  }

  private merge<T extends string>(current: T[], added: T[]): T[] {
    return [...new Set([...current, ...added])];
  }

  private conditionsKey(conditions: RoutingRuleConditions): string {
    const sorted = (items: readonly string[] | undefined): string[] => [...(items ?? [])].sort();
    return JSON.stringify([
      conditions.amountMin ?? null,
      conditions.amountMax ?? null,
      sorted(conditions.methods),
      sorted(conditions.currencies),
      sorted(conditions.cardNetworks),
    ]);
  }

  private failureMessage(label: string, errors: ValidationErrors): string {
    const base = `Validation failed for field: ${label}`;
    if (errors['required'] || errors['minlength']) {
      return base;
    }
    if (errors['email']) {
      return `${base} (invalid format)`;
    }
    if (errors['pattern']) {
      if (label === 'Website') {
        return `${base} (invalid URL format)`;
      }
      if (label === 'Contact password') {
        return `${base} (${PASSWORD_HINT})`;
      }
      return `${base} (invalid format)`;
    }
    if (errors['maxlength']) {
      const max = (errors['maxlength'] as { requiredLength?: number }).requiredLength;
      return `${base} (at most ${max} characters)`;
    }
    if (typeof errors['server'] === 'string') {
      return `${base} (${errors['server']})`;
    }
    return base;
  }
}
