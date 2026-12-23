import { Injectable, inject } from '@angular/core';
import { Observable, catchError, map, of } from 'rxjs';

import { ApiResponse, PAYMENT_STATUSES, SelectOption } from '../shared/models';
import { ApiService, UserService } from '../shared/services';
import { fromMinorUnits, toMinorUnits } from '../shared/utils';
import {
  BaseListPayload,
  EMAIL_ALERT_TEMPLATE_ID,
  EMAIL_PATTERN,
  EmailAlertConfig,
  EmailAlertFilter,
  EmailAlertFormValue,
  EmailAlertPayload,
  EmailAlertRow,
  EmailAlertRule,
  EmailAlertRuleFormValue,
  MerchantListItem,
  StatusCodeItem,
  isRuleCondition,
  isRuleField,
} from './email-alert.models';

const QUIET = { skipErrorToast: true } as const;

/** Configurations > Email Alert Configuration: alert recipients, scope and rules (planned API). */
@Injectable({ providedIn: 'root' })
export class EmailAlertService {
  private readonly api = inject(ApiService);
  private readonly userService = inject(UserService);

  // ── API ─────────────────────────────────────────────────────────────────

  /** `GET email-alert/list` - every configuration, newest first. */
  list(): Observable<EmailAlertRow[]> {
    return this.api
      .get<EmailAlertConfig[]>('email-alert/list', null, QUIET)
      .pipe(map((response) => this.toRows(response.data)));
  }

  /** `POST email-alert/filter` - configurations matching a MID and / or an email (partial match). */
  filter(filter: EmailAlertFilter): Observable<EmailAlertRow[]> {
    return this.api
      .post<EmailAlertConfig[]>('email-alert/filter', filter, QUIET)
      .pipe(map((response) => this.toRows(response.data)));
  }

  /** `POST email-alert/save`. */
  create(payload: EmailAlertPayload): Observable<ApiResponse<EmailAlertConfig>> {
    return this.api.post<EmailAlertConfig>('email-alert/save', payload, QUIET);
  }

  /** `POST email-alert/update/:id`. */
  update(id: string, payload: EmailAlertPayload): Observable<ApiResponse<EmailAlertConfig>> {
    return this.api.post<EmailAlertConfig>(
      `email-alert/update/${encodeURIComponent(id)}`,
      payload,
      QUIET,
    );
  }

  /** `DELETE email-alert/delete/:id`. */
  remove(id: string): Observable<ApiResponse<unknown>> {
    return this.api.delete<unknown>(`email-alert/delete/${encodeURIComponent(id)}`, null, QUIET);
  }

  /**
   * Merchant picker (value = MID) from `base/list`; the signed-in staff user's merchant list
   * while that endpoint is not served.
   */
  merchantOptions(): Observable<SelectOption[]> {
    return this.api
      .post<BaseListPayload<MerchantListItem>>(
        'base/list',
        { model: 'merchant', fields: ['mid', 'name'] },
        QUIET,
      )
      .pipe(
        map((response) =>
          (response.data?.items ?? [])
            .filter((item) => !!item.mid)
            .map((item) => ({ value: item.mid ?? '', label: item.name || item.mid || '' })),
        ),
        catchError(() => of(this.fallbackMerchantOptions())),
      );
  }

  /**
   * Transaction status picker from the status code master (`base/list`); PayFlow's payment
   * statuses while that endpoint is not served.
   */
  statusOptions(): Observable<SelectOption[]> {
    return this.api
      .post<BaseListPayload<StatusCodeItem>>(
        'base/list',
        { model: 'status_codes', fields: ['abbreviation', 'desc'] },
        QUIET,
      )
      .pipe(
        map((response) =>
          (response.data?.items ?? [])
            .filter((item) => !!item.abbreviation)
            .map((item) => ({ value: item.abbreviation ?? '', label: item.abbreviation ?? '' })),
        ),
        map((options) => (options.length ? options : fallbackStatusOptions())),
        catchError(() => of(fallbackStatusOptions())),
      );
  }

  // ── Mapping ─────────────────────────────────────────────────────────────

  toRows(records: readonly EmailAlertConfig[] | null | undefined): EmailAlertRow[] {
    return Array.isArray(records) ? records.map((record) => this.toRow(record)) : [];
  }

  toRow(record: EmailAlertConfig): EmailAlertRow {
    const emails = toList(record.emailids);
    const merchantIds = toList(record.merchant_ids);
    const merchantNames = toList(record.merchant_names);
    const statuses = toList(record.statuses);
    const isActive = record.is_active !== false;
    return {
      id: record._id,
      emails,
      merchantIds,
      merchantNames,
      statuses,
      emailsText: emails.join(', '),
      merchantIdsText: merchantIds.join(', '),
      merchantNamesText: merchantNames.join(', '),
      statusesText: statuses.join(', '),
      isActive,
      activeStatus: isActive ? 'ACTIVE' : 'INACTIVE',
      rules: Array.isArray(record.rules) ? record.rules : [],
      ruleCondition: isRuleCondition(record.ruleCondition) ? record.ruleCondition : 'AND',
      createdAt: record.createdAt ?? null,
      updatedAt: record.updatedAt ?? null,
    };
  }

  /** `{ merchant_id, email_id }` with empty terms left out; null when both are empty. */
  buildFilter(mid: string, email: string): EmailAlertFilter | null {
    const merchantId = mid.trim();
    const emailId = email.trim();
    if (!merchantId && !emailId) {
      return null;
    }
    return {
      ...(merchantId ? { merchant_id: merchantId } : {}),
      ...(emailId ? { email_id: emailId } : {}),
    };
  }

  /** Save / update body from the form and the recipient list. */
  buildPayload(emails: readonly string[], value: EmailAlertFormValue): EmailAlertPayload {
    return {
      emailids: [...emails],
      merchant_ids: [...value.merchants],
      statuses: [...value.statuses],
      template_id: EMAIL_ALERT_TEMPLATE_ID,
      is_active: value.isActive,
      rules: value.rules
        .map((rule) => toRule(rule))
        .filter((rule): rule is EmailAlertRule => rule !== null),
      ruleCondition: value.ruleCondition,
    };
  }

  /** Rule form rows of a stored configuration (amounts shown in major units). */
  ruleFormValues(rules: readonly EmailAlertRule[]): EmailAlertRuleFormValue[] {
    return rules
      .filter((rule) => isRuleField(rule.field))
      .map((rule) => ({
        field: rule.field,
        operator: rule.operator ?? null,
        value:
          rule.field === 'amount'
            ? typeof rule.value === 'number'
              ? fromMinorUnits(rule.value)
              : String(rule.value ?? '')
            : String(rule.value ?? ''),
        startTime: rule.startTime ?? '',
        endTime: rule.endTime ?? '',
      }));
  }

  /** Text of the rules for the view dialog: `1. amount > 500.00 | 2. time between 09:00 - 18:00`. */
  describeRules(rules: readonly EmailAlertRule[]): string {
    if (!rules.length) {
      return 'No rules';
    }
    return rules
      .map((rule, index) => {
        const head = `${index + 1}. ${rule.field} ${rule.operator}`;
        if (rule.field === 'time' && rule.operator === 'between') {
          return `${head} ${rule.startTime ?? ''} - ${rule.endTime ?? ''}`;
        }
        if (rule.field === 'amount' && typeof rule.value === 'number') {
          return `${head} ${fromMinorUnits(rule.value)}`;
        }
        return `${head} ${rule.value ?? ''}`;
      })
      .join(' | ');
  }

  /**
   * Splits typed or pasted text on commas, semicolons and whitespace and returns the valid
   * addresses not yet in `existing`, plus whatever was not a valid address.
   */
  parseEmails(text: string, existing: readonly string[]): { added: string[]; invalid: string[] } {
    const added: string[] = [];
    const invalid: string[] = [];
    for (const part of text.split(/[,;\s]+/)) {
      const email = part.trim();
      if (!email) {
        continue;
      }
      if (!EMAIL_PATTERN.test(email)) {
        invalid.push(email);
      } else if (!existing.includes(email) && !added.includes(email)) {
        added.push(email);
      }
    }
    return { added, invalid };
  }

  private fallbackMerchantOptions(): SelectOption[] {
    return this.userService.merchants().map((merchant) => ({ value: merchant.id, label: merchant.name }));
  }
}

function fallbackStatusOptions(): SelectOption[] {
  return PAYMENT_STATUSES.map((status) => ({ value: status, label: status }));
}

/** Stored lists arrive as arrays (or, from older records, comma separated text). */
function toList(value: string[] | string | null | undefined): string[] {
  if (Array.isArray(value)) {
    return value.map((item) => String(item).trim()).filter((item) => item.length > 0);
  }
  if (typeof value === 'string') {
    return value
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }
  return [];
}

/** A stored rule from a form row; rows without a field or operator are dropped. */
function toRule(row: EmailAlertRuleFormValue): EmailAlertRule | null {
  if (!row.field || !row.operator) {
    return null;
  }
  if (row.field === 'time' && row.operator === 'between') {
    return { field: 'time', operator: 'between', startTime: row.startTime, endTime: row.endTime };
  }
  if (row.field === 'amount') {
    return { field: 'amount', operator: row.operator, value: toMinorUnits(row.value) };
  }
  return { field: 'time', operator: row.operator, value: row.value };
}
