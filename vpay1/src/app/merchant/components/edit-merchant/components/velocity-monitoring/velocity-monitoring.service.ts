import { formatDate } from '@angular/common';
import { Injectable, inject } from '@angular/core';
import {
  AbstractControl,
  FormControl,
  FormGroup,
  ValidationErrors,
  ValidatorFn,
  Validators,
} from '@angular/forms';
import { Observable, map, switchMap, throwError } from 'rxjs';

import {
  ApiValidationIssue,
  Currency,
  MerchantMonitoringRules,
  MerchantMonitoringRulesData,
  MerchantVelocityLimitsData,
  MonitoringRuleList,
  ReplaceVelocityLimitsRequest,
  VELOCITY_METHODS,
  VELOCITY_PERIODS,
  VelocityMethod,
  VelocityPeriod,
  VelocityThresholdLimit,
  WhitelistIpEntry,
} from '../../../../../shared/models';
import { ApiError, ApiService, toData } from '../../../../../shared/services';
import {
  MAX_AMOUNT_MINOR,
  amountValidator,
  applyServerIssues,
  formatMoney,
  fromMinorUnits,
  toMinorUnits,
} from '../../../../../shared/utils';
import { EMAIL_PATTERN } from '../../../../merchant.utils';
import {
  LimitPairForm,
  MAX_RULE_ENTRIES,
  PERIOD_ROWS,
  RuleField,
  RuleForm,
  RuleIssue,
  RuleRow,
  UsageView,
  VELOCITY_MESSAGES,
  VelocityForm,
} from './velocity-monitoring.models';

const rulesEndpoint = (merchantId: string): string =>
  `merchants/${encodeURIComponent(merchantId)}/monitoring-rules`;
const limitsEndpoint = (merchantId: string): string =>
  `merchants/${encodeURIComponent(merchantId)}/velocity-limits`;
/** The tab renders every error itself (banners and field messages). */
const QUIET = { skipMerchantScope: true, skipErrorToast: true } as const;

/** Code of a change the panel refuses before calling the API (duplicates, a stale entry). */
export const RULE_REFUSED = 'RULE_REFUSED';

const IPV4_PATTERN = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const HOST_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const VPA_PATTERN = /^[a-z0-9][a-z0-9._-]{0,99}@[a-z][a-z0-9.-]{1,63}$/;
const PHONE_CHARACTERS = /^\+?[\d\s\-().]+$/;
const PHONE_MIN_DIGITS = 7;
const PHONE_MAX_DIGITS = 15;
const WINDOW_DATE_FORMAT = 'dd MMM yyyy';
/** The API's velocity windows are India time (UTC+05:30, no daylight saving). */
const WINDOW_TIMEZONE = '+0530';

const VALUE_MESSAGES: Record<Exclude<MonitoringRuleList, 'allowedCurrencies'>, string> = {
  whitelistIps: 'Enter an IPv4 address such as 203.0.113.10.',
  blockedEmails: 'Enter a valid email address.',
  blockedPhones: `Enter a phone number of ${PHONE_MIN_DIGITS}-${PHONE_MAX_DIGITS} digits (spaces and + - ( ) . allowed).`,
  blockedVpas: 'Enter a UPI ID such as name@bank.',
  blockedDomains: 'Enter a domain such as example.com.',
};

/** A new list for the API, and the positions of the entries this change wrote. */
export interface RuleChange {
  rules: MerchantMonitoringRules;
  indexes: number[];
}

// ── Normalisation (the API's rules, so duplicates are caught before saving) ─

/** Canonical dotted IPv4, or null. */
export function normalizeIpv4(value: string): string | null {
  const match = IPV4_PATTERN.exec(value.trim());
  if (!match) {
    return null;
  }
  const parts = match.slice(1).map(Number);
  return parts.some((part) => part > 255) ? null : parts.join('.');
}

function ipv4ToNumber(value: string): number {
  return value.split('.').reduce((total, part) => total * 256 + Number(part), 0);
}

/** Digits of a phone number, or null. */
export function normalizePhone(value: string): string | null {
  const text = value.trim();
  if (!PHONE_CHARACTERS.test(text)) {
    return null;
  }
  const digits = text.replace(/\D/g, '');
  return digits.length < PHONE_MIN_DIGITS || digits.length > PHONE_MAX_DIGITS ? null : digits;
}

/** The bare host of a domain or URL (no scheme, `@`, `www.`, path or port), or null. */
export function normalizeDomain(value: string): string | null {
  let host = value.trim().toLowerCase();
  host = host.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  host = host.replace(/^@/, '');
  host = host.split(/[/?#]/)[0];
  host = host.replace(/:\d+$/, '');
  host = host.replace(/\.$/, '');
  host = host.replace(/^www\./, '');
  if (!host || host.length > 253) {
    return null;
  }
  const labels = host.split('.');
  return labels.length >= 2 && labels.every((label) => HOST_LABEL.test(label)) ? host : null;
}

/** A typed value as the API stores it, or null when the API would refuse it. */
export function normalizeRuleValue(
  list: Exclude<MonitoringRuleList, 'allowedCurrencies'>,
  value: string,
): string | null {
  const text = value.trim();
  switch (list) {
    case 'whitelistIps':
      return normalizeIpv4(text);
    case 'blockedEmails':
      return EMAIL_PATTERN.test(text) ? text.toLowerCase() : null;
    case 'blockedPhones':
      return normalizePhone(text);
    case 'blockedVpas':
      return VPA_PATTERN.test(text.toLowerCase()) ? text.toLowerCase() : null;
    case 'blockedDomains':
      return normalizeDomain(text);
  }
}

function ipKey(entry: WhitelistIpEntry): string {
  return `${entry.value}-${entry.rangeEnd ?? entry.value}`;
}

/** Duplicate key of an entry (whitelist: value and range; `active` does not count). */
function entryKey(list: MonitoringRuleList, rules: MerchantMonitoringRules, index: number): string {
  return list === 'whitelistIps' ? ipKey(rules.whitelistIps[index]) : String(rules[list][index]);
}

function listLength(rules: MerchantMonitoringRules, list: MonitoringRuleList): number {
  return rules[list].length;
}

function refused(message: string): ApiError {
  return new ApiError(message, 400, RULE_REFUSED, 'validation', null, null);
}

/** Threshold must not exceed the limit while both are set (the API's rule). */
const thresholdWithinLimit: ValidatorFn = (group: AbstractControl): ValidationErrors | null => {
  const threshold = toMinorUnits(String(group.get('threshold')?.value ?? '')) ?? 0;
  const limit = toMinorUnits(String(group.get('limit')?.value ?? '')) ?? 0;
  return threshold > 0 && limit > 0 && threshold > limit ? { order: true } : null;
};

/** Typed major units up to the API's largest amount; empty = 0 (none). */
const withinMaxAmount: ValidatorFn = (control: AbstractControl): ValidationErrors | null => {
  const minor = toMinorUnits(String(control.value ?? ''));
  return minor !== null && minor > MAX_AMOUNT_MINOR
    ? { max: { max: fromMinorUnits(MAX_AMOUNT_MINOR) } }
    : null;
};

/**
 * VELOCITY & MONITORING (staff): the merchant's monitoring rules
 * (`GET` / `PUT /merchants/:id/monitoring-rules`) and velocity limits
 * (`GET` / `PUT /merchants/:id/velocity-limits`), both Pay-In only and enforced by the API when
 * a payment is created. Each PUT replaces its whole object.
 */
@Injectable({ providedIn: 'root' })
export class VelocityMonitoringService {
  private readonly api = inject(ApiService);

  // ── API ───────────────────────────────────────────────────────────────────

  loadRules(merchantId: string): Observable<MerchantMonitoringRulesData> {
    return this.api
      .get<MerchantMonitoringRulesData>(rulesEndpoint(merchantId), null, QUIET)
      .pipe(toData());
  }

  saveRules(
    merchantId: string,
    rules: MerchantMonitoringRules,
  ): Observable<MerchantMonitoringRulesData> {
    return this.api
      .put<MerchantMonitoringRulesData>(
        rulesEndpoint(merchantId),
        { monitoringRules: rules },
        QUIET,
      )
      .pipe(toData());
  }

  /**
   * Reads the current rules, applies `change` (a new list and the positions it wrote, or a
   * message when the change is refused) and saves the whole object, so that a change made by
   * someone else since the tab loaded is kept. `written` receives the positions for issue mapping.
   */
  updateRules(
    merchantId: string,
    change: (rules: MerchantMonitoringRules) => RuleChange | string,
    written?: (indexes: number[]) => void,
  ): Observable<MerchantMonitoringRulesData> {
    return this.loadRules(merchantId).pipe(
      switchMap((data) => {
        const result = change(data.monitoringRules);
        if (typeof result === 'string') {
          return throwError(() => refused(result));
        }
        written?.(result.indexes);
        return this.saveRules(merchantId, result.rules);
      }),
    );
  }

  loadLimits(merchantId: string): Observable<MerchantVelocityLimitsData> {
    return this.api
      .get<MerchantVelocityLimitsData>(limitsEndpoint(merchantId), null, QUIET)
      .pipe(toData());
  }

  saveLimits(
    merchantId: string,
    body: ReplaceVelocityLimitsRequest,
  ): Observable<MerchantVelocityLimitsData> {
    return this.api
      .put<MerchantVelocityLimitsData>(limitsEndpoint(merchantId), body, QUIET)
      .pipe(toData());
  }

  // ── Monitoring rules: display ───────────────────────────────────────────

  /** Card subtitles: "Active 2 · Inactive 1" for the whitelist, else "3 entries". */
  counts(rules: MerchantMonitoringRules): Record<MonitoringRuleList, string> {
    const active = rules.whitelistIps.filter((entry) => entry.active).length;
    const entries = (count: number): string => (count === 1 ? '1 entry' : `${count} entries`);
    return {
      whitelistIps: `Active ${active} · Inactive ${rules.whitelistIps.length - active}`,
      blockedEmails: entries(rules.blockedEmails.length),
      blockedPhones: entries(rules.blockedPhones.length),
      blockedVpas: entries(rules.blockedVpas.length),
      blockedDomains: entries(rules.blockedDomains.length),
      allowedCurrencies: rules.allowedCurrencies.length
        ? rules.allowedCurrencies.join(', ')
        : 'Every currency',
    };
  }

  rowsOf(rules: MerchantMonitoringRules, list: MonitoringRuleList): RuleRow[] {
    if (list === 'whitelistIps') {
      return rules.whitelistIps.map((entry, index) => ({
        id: `rule-${index}`,
        index,
        value: entry.value,
        rangeEnd: entry.rangeEnd ?? '-',
        status: entry.active ? 'Active' : 'Inactive',
      }));
    }
    return rules[list].map((value, index) => ({
      id: `rule-${index}`,
      index,
      value: String(value),
      rangeEnd: '-',
      status: '-',
    }));
  }

  // ── Monitoring rules: add, edit, delete ─────────────────────────────────

  /** The add / edit form; an edit starts from the entry of `edit`. */
  createRuleForm(
    list: MonitoringRuleList,
    rules: MerchantMonitoringRules,
    edit: RuleRow | null,
  ): RuleForm {
    const entry = edit && list === 'whitelistIps' ? rules.whitelistIps[edit.index] : null;
    const valueValidators: ValidatorFn[] = [];
    if (list !== 'allowedCurrencies') {
      valueValidators.push(Validators.required, this.valueValidator(list));
    }
    const form: RuleForm = new FormGroup(
      {
        value: new FormControl(
          edit && list !== 'whitelistIps' ? edit.value : (entry?.value ?? ''),
          {
            nonNullable: true,
            validators: valueValidators,
          },
        ),
        rangeEnd: new FormControl(entry?.rangeEnd ?? '', {
          nonNullable: true,
          validators: list === 'whitelistIps' ? [this.valueValidator(list)] : [],
        }),
        active: new FormControl(entry?.active ?? true, { nonNullable: true }),
        currencies: new FormControl<Currency[]>([], {
          nonNullable: true,
          validators: list === 'allowedCurrencies' ? [Validators.required] : [],
        }),
      },
      { validators: list === 'whitelistIps' ? [this.rangeOrder] : [] },
    );
    return form;
  }

  /** What is wrong with the range as a whole ('' when nothing). */
  rangeProblem(form: RuleForm): string {
    return form.hasError('rangeOrder') && form.controls.rangeEnd.touched
      ? 'Range end must not be lower than the IP address.'
      : '';
  }

  /**
   * Adds the form's entry (or entries, for currencies) to `rules`, or replaces the entry `edit`
   * pointed at when the tab loaded (found again by its value, so a list changed meanwhile is
   * handled). Returns a message instead when the change would repeat an entry, overflow the list
   * or the entry is gone.
   */
  applyRule(
    rules: MerchantMonitoringRules,
    list: MonitoringRuleList,
    form: RuleForm,
    edit: RuleRow | null,
    original: MerchantMonitoringRules,
  ): RuleChange | string {
    const next = this.copy(rules);
    const value = form.getRawValue();
    let at = -1;
    if (edit) {
      at = this.findEntry(next, list, original, edit.index);
      if (at < 0) {
        return 'This entry was changed or removed meanwhile. Close the list and try again.';
      }
    }

    if (list === 'allowedCurrencies') {
      const codes = value.currencies.filter((code) => !next.allowedCurrencies.includes(code));
      if (!codes.length) {
        return 'These currencies are already allowed.';
      }
      next.allowedCurrencies = [...next.allowedCurrencies, ...codes];
      const start = next.allowedCurrencies.length - codes.length;
      return this.checked(
        next,
        list,
        codes.map((_, offset) => start + offset),
      );
    }

    if (list === 'whitelistIps') {
      const start = normalizeIpv4(value.value) ?? value.value.trim();
      const end = value.rangeEnd.trim()
        ? (normalizeIpv4(value.rangeEnd) ?? value.rangeEnd.trim())
        : null;
      const entry: WhitelistIpEntry = {
        value: start,
        rangeEnd: end && end !== start ? end : null,
        active: value.active,
      };
      const duplicate = next.whitelistIps.some(
        (other, index) => index !== at && ipKey(other) === ipKey(entry),
      );
      if (duplicate) {
        return 'This IP address or range is already listed.';
      }
      return this.put(next, list, at, entry);
    }

    const saved = normalizeRuleValue(list, value.value) ?? value.value.trim();
    const values = next[list];
    if (values.some((other, index) => index !== at && other === saved)) {
      return 'This value is already listed.';
    }
    return this.put(next, list, at, saved);
  }

  /** `rules` without the entry the table showed at `row` (found again by its value). */
  removeRule(
    rules: MerchantMonitoringRules,
    list: MonitoringRuleList,
    row: RuleRow,
    original: MerchantMonitoringRules,
  ): RuleChange | string {
    const at = this.findEntry(rules, list, original, row.index);
    if (at < 0) {
      return 'This entry was already removed.';
    }
    const next = this.copy(rules);
    if (list === 'whitelistIps') {
      next.whitelistIps.splice(at, 1);
    } else if (list === 'allowedCurrencies') {
      next.allowedCurrencies.splice(at, 1);
    } else {
      next[list].splice(at, 1);
    }
    return { rules: next, indexes: [] };
  }

  /**
   * The issues of a refused save, as the rule form's fields: an issue on an entry this change
   * wrote goes to its field (`value`, `rangeEnd`, `active`; currencies to `currencies`), any
   * other to the banner (`field: null`).
   */
  ruleIssues(error: ApiError, list: MonitoringRuleList, written: readonly number[]): RuleIssue[] {
    if (!error.isValidation || !error.issues.length) {
      return [{ field: null, message: error.message || 'The rules could not be saved.' }];
    }
    return error.issues.map((issue) => ({
      field: this.issueField(issue, list, written),
      message: issue.message,
    }));
  }

  /** Puts the issues on their controls; returns the banner text ('' when every issue has a field). */
  applyRuleIssues(form: RuleForm, issues: readonly RuleIssue[]): string {
    const banner: string[] = [];
    for (const issue of issues) {
      if (issue.field) {
        const control = form.controls[issue.field];
        control.setErrors({ ...(control.errors ?? {}), server: issue.message });
        control.markAsTouched();
      } else {
        banner.push(issue.message);
      }
    }
    return banner.join(' ');
  }

  // ── Velocity limits ─────────────────────────────────────────────────────

  createVelocityForm(): VelocityForm {
    const pair = (): LimitPairForm =>
      new FormGroup(
        {
          threshold: new FormControl('', {
            nonNullable: true,
            validators: [amountValidator, withinMaxAmount],
          }),
          limit: new FormControl('', {
            nonNullable: true,
            validators: [amountValidator, withinMaxAmount],
          }),
        },
        { validators: thresholdWithinLimit },
      );
    const group = <K extends string>(keys: readonly K[]): FormGroup<Record<K, LimitPairForm>> => {
      const controls = {} as Record<K, LimitPairForm>;
      for (const key of keys) {
        controls[key] = pair();
      }
      return new FormGroup(controls);
    };
    return new FormGroup({
      velocityLimits: new FormGroup({
        active: new FormControl(false, { nonNullable: true }),
        periods: group<VelocityPeriod>(VELOCITY_PERIODS),
        perTransaction: group<VelocityMethod>(VELOCITY_METHODS),
      }),
    });
  }

  /** Saved limits into the form, in major units ('' for 0 = none). */
  fillVelocityForm(form: VelocityForm, data: MerchantVelocityLimitsData): void {
    const limits = data.velocityLimits;
    const typed = (entry: VelocityThresholdLimit | undefined) => ({
      threshold: entry?.threshold ? fromMinorUnits(entry.threshold) : '',
      limit: entry?.limit ? fromMinorUnits(entry.limit) : '',
    });
    const periods = {} as Record<VelocityPeriod, { threshold: string; limit: string }>;
    for (const key of VELOCITY_PERIODS) {
      periods[key] = typed(limits.periods[key]);
    }
    const perTransaction = {} as Record<VelocityMethod, { threshold: string; limit: string }>;
    for (const key of VELOCITY_METHODS) {
      perTransaction[key] = typed(limits.perTransaction[key]);
    }
    form.reset({ velocityLimits: { active: limits.active, periods, perTransaction } });
  }

  /** The PUT body: every period and method in minor units (empty = 0); never `currency`. */
  buildVelocityBody(form: VelocityForm): ReplaceVelocityLimitsRequest {
    const value = form.getRawValue().velocityLimits;
    const minor = (pair: { threshold: string; limit: string }): VelocityThresholdLimit => ({
      threshold: toMinorUnits(pair.threshold) ?? 0,
      limit: toMinorUnits(pair.limit) ?? 0,
    });
    const periods = {} as Record<VelocityPeriod, VelocityThresholdLimit>;
    for (const key of VELOCITY_PERIODS) {
      periods[key] = minor(value.periods[key]);
    }
    const perTransaction = {} as Record<VelocityMethod, VelocityThresholdLimit>;
    for (const key of VELOCITY_METHODS) {
      perTransaction[key] = minor(value.perTransaction[key]);
    }
    return { velocityLimits: { active: value.active, periods, perTransaction } };
  }

  /** Message of a pair's own rule (threshold above limit), once a field of it was touched. */
  pairProblem(pair: LimitPairForm): string {
    const touched = pair.controls.threshold.touched || pair.controls.limit.touched;
    return touched && pair.hasError('order') ? 'Threshold must not exceed the limit.' : '';
  }

  /**
   * Banner text of a refused save; validation issues are put on their controls first (the form's
   * control paths are the API's issue paths).
   */
  velocityErrorMessage(form: VelocityForm, error: ApiError): string {
    if (error.code === 'RESOURCE_LOCKED') {
      return VELOCITY_MESSAGES.locked;
    }
    if (error.isValidation) {
      const onControls = error.issues.filter(
        (issue) => form.get(issue.path) instanceof FormControl,
      );
      const others = error.issues.filter((issue) => !onControls.includes(issue));
      applyServerIssues(form, onControls);
      if (others.length) {
        return others.map((issue) => issue.message).join(' ');
      }
      return error.issues.length ? VELOCITY_MESSAGES.checkFields : error.message;
    }
    return error.message || 'The velocity limits could not be saved.';
  }

  /** The current window of every period, in the limits' currency. */
  usageViews(data: MerchantVelocityLimitsData): UsageView[] {
    const currency = data.velocityLimits.currency;
    return PERIOD_ROWS.map((row) => {
      const usage = data.usage[row.key];
      const limit = usage?.limit ?? 0;
      const used = usage?.used ?? 0;
      const threshold = usage?.threshold ?? 0;
      return {
        key: row.key,
        label: row.label,
        window: usage ? this.windowLabel(usage.windowStart, usage.windowEnd) : '-',
        used: formatMoney(used, currency),
        limit: limit > 0 ? formatMoney(limit, currency) : 'No limit',
        percent: limit > 0 ? Math.min(100, Math.round((used * 100) / limit)) : null,
        thresholdReached: threshold > 0 && used >= threshold,
      };
    });
  }

  /**
   * The warning shown when the merchant's default currency changed after the limits were saved:
   * they stay in the old currency until the next save. '' when there is nothing to say.
   */
  currencyNotice(data: MerchantVelocityLimitsData, defaultCurrency: Currency | undefined): string {
    const saved = data.velocityLimits.currency;
    if (!data.updatedAt || !defaultCurrency || saved === defaultCurrency) {
      return '';
    }
    return `These limits apply to ${saved} payments only. The merchant's default currency is now ${defaultCurrency}: saving moves the limits to ${defaultCurrency} without converting the amounts.`;
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  /** "19 Dec 2026", or "14 Dec 2026 - 20 Dec 2026" (India time; the end is exclusive). */
  windowLabel(startIso: string, endIso: string): string {
    const start = new Date(startIso);
    const end = new Date(new Date(endIso).getTime() - 1);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
      return '-';
    }
    const from = formatDate(start, WINDOW_DATE_FORMAT, 'en-US', WINDOW_TIMEZONE);
    const to = formatDate(end, WINDOW_DATE_FORMAT, 'en-US', WINDOW_TIMEZONE);
    return from === to ? from : `${from} - ${to}`;
  }

  private valueValidator(list: MonitoringRuleList): ValidatorFn {
    return (control: AbstractControl): ValidationErrors | null => {
      const text = String(control.value ?? '').trim();
      if (!text || list === 'allowedCurrencies') {
        return null;
      }
      return normalizeRuleValue(list, text) === null
        ? { invalidValue: VALUE_MESSAGES[list] }
        : null;
    };
  }

  private readonly rangeOrder: ValidatorFn = (group: AbstractControl): ValidationErrors | null => {
    const start = normalizeIpv4(String(group.get('value')?.value ?? ''));
    const end = normalizeIpv4(String(group.get('rangeEnd')?.value ?? ''));
    return start && end && ipv4ToNumber(end) < ipv4ToNumber(start) ? { rangeOrder: true } : null;
  };

  private issueField(
    issue: ApiValidationIssue,
    list: MonitoringRuleList,
    written: readonly number[],
  ): RuleField | null {
    const prefix = `monitoringRules.${list}.`;
    if (!issue.path.startsWith(prefix)) {
      return null;
    }
    const [index, field] = issue.path.slice(prefix.length).split('.');
    if (!written.includes(Number(index))) {
      return null;
    }
    if (list === 'allowedCurrencies') {
      return 'currencies';
    }
    if (field === 'rangeEnd' || field === 'active') {
      return field;
    }
    return field === undefined || field === 'value' ? 'value' : null;
  }

  /** Position in `rules` of the entry that sat at `index` of `original` (matched by its key). */
  private findEntry(
    rules: MerchantMonitoringRules,
    list: MonitoringRuleList,
    original: MerchantMonitoringRules,
    index: number,
  ): number {
    if (index < 0 || index >= listLength(original, list)) {
      return -1;
    }
    const key = entryKey(list, original, index);
    for (let at = 0; at < listLength(rules, list); at += 1) {
      if (entryKey(list, rules, at) === key) {
        return at;
      }
    }
    return -1;
  }

  private put(
    rules: MerchantMonitoringRules,
    list: Exclude<MonitoringRuleList, 'allowedCurrencies'>,
    at: number,
    entry: WhitelistIpEntry | string,
  ): RuleChange | string {
    if (list === 'whitelistIps') {
      const ip = entry as WhitelistIpEntry;
      if (at >= 0) {
        rules.whitelistIps[at] = ip;
      } else {
        rules.whitelistIps.push(ip);
      }
    } else {
      const text = entry as string;
      if (at >= 0) {
        rules[list][at] = text;
      } else {
        rules[list].push(text);
      }
    }
    const index = at >= 0 ? at : listLength(rules, list) - 1;
    return this.checked(rules, list, [index]);
  }

  private checked(
    rules: MerchantMonitoringRules,
    list: MonitoringRuleList,
    indexes: number[],
  ): RuleChange | string {
    return listLength(rules, list) > MAX_RULE_ENTRIES
      ? `A list holds at most ${MAX_RULE_ENTRIES} entries.`
      : { rules, indexes };
  }

  private copy(rules: MerchantMonitoringRules): MerchantMonitoringRules {
    return {
      whitelistIps: rules.whitelistIps.map((entry) => ({ ...entry })),
      blockedEmails: [...rules.blockedEmails],
      blockedPhones: [...rules.blockedPhones],
      blockedVpas: [...rules.blockedVpas],
      blockedDomains: [...rules.blockedDomains],
      allowedCurrencies: [...rules.allowedCurrencies],
    };
  }
}
