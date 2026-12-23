import { SelectOption } from '../shared/models';

/** Field a rule tests: the transaction amount or the transaction time of day. */
export type EmailAlertRuleField = 'amount' | 'time';
export type EmailAlertRuleOperator = '>' | '<' | '>=' | '<=' | '=' | '!=' | 'between';
export type EmailAlertRuleCondition = 'AND' | 'OR';

/** Template every email alert is sent with. */
export const EMAIL_ALERT_TEMPLATE_ID = 'Email-Alert';

/**
 * One alert rule as the API stores it. `value` is the amount in minor units (amount rules) or
 * `HH:MM` (time rules); `between` time rules use `startTime` / `endTime` instead.
 */
export interface EmailAlertRule {
  field: EmailAlertRuleField;
  operator: EmailAlertRuleOperator;
  value?: number | string | null;
  startTime?: string;
  endTime?: string;
}

/** An email alert configuration as returned by `email-alert/list` and `email-alert/filter`. */
export interface EmailAlertConfig {
  _id: string;
  emailids?: string[] | string;
  merchant_ids?: string[] | string;
  merchant_names?: string[] | string;
  statuses?: string[] | string;
  template_id?: string;
  is_active?: boolean;
  rules?: EmailAlertRule[];
  ruleCondition?: EmailAlertRuleCondition;
  createdAt?: string;
  updatedAt?: string;
}

/** Body of `email-alert/save` and `email-alert/update/:id`. */
export interface EmailAlertPayload {
  emailids: string[];
  merchant_ids: string[];
  statuses: string[];
  template_id: string;
  is_active: boolean;
  rules: EmailAlertRule[];
  ruleCondition: EmailAlertRuleCondition;
}

/** Body of `email-alert/filter`. */
export interface EmailAlertFilter {
  merchant_id?: string;
  email_id?: string;
}

/** A configuration as a table row: lists kept as arrays and joined for display. */
export interface EmailAlertRow {
  id: string;
  emails: string[];
  merchantIds: string[];
  merchantNames: string[];
  statuses: string[];
  emailsText: string;
  merchantIdsText: string;
  merchantNamesText: string;
  statusesText: string;
  isActive: boolean;
  /** `ACTIVE` / `INACTIVE` for the status badge. */
  activeStatus: 'ACTIVE' | 'INACTIVE';
  rules: EmailAlertRule[];
  ruleCondition: EmailAlertRuleCondition;
  createdAt: string | null;
  updatedAt: string | null;
}

/** `base/list` records used by the merchant and transaction status pickers. */
export interface MerchantListItem {
  mid?: string;
  name?: string;
}

export interface StatusCodeItem {
  abbreviation?: string;
  desc?: string;
}

export interface BaseListPayload<T> {
  items?: T[];
}

/** Rule row of the add / edit form (raw form value). */
export interface EmailAlertRuleFormValue {
  field: EmailAlertRuleField | null;
  operator: EmailAlertRuleOperator | null;
  /** Amount in major units, or `HH:MM`. */
  value: string;
  startTime: string;
  endTime: string;
}

/** Add / edit form value. */
export interface EmailAlertFormValue {
  merchants: string[];
  statuses: string[];
  isActive: boolean;
  ruleCondition: EmailAlertRuleCondition;
  rules: EmailAlertRuleFormValue[];
}

export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** 24-hour `HH:MM`. */
export const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
/** Debounce of the MID / email search boxes (ms). */
export const EMAIL_ALERT_SEARCH_DEBOUNCE_MS = 300;
export const EMAIL_ALERT_PAGE_SIZE = 10;

export const ACTIVE_OPTIONS: SelectOption<boolean>[] = [
  { value: true, label: 'Active' },
  { value: false, label: 'Inactive' },
];

export const RULE_FIELD_OPTIONS: SelectOption<EmailAlertRuleField>[] = [
  { value: 'amount', label: 'Amount' },
  { value: 'time', label: 'Time' },
];

export const RULE_CONDITION_OPTIONS: SelectOption<EmailAlertRuleCondition>[] = [
  { value: 'AND', label: 'All rules (AND)' },
  { value: 'OR', label: 'Any rule (OR)' },
];

const COMPARISON_OPERATORS: SelectOption<EmailAlertRuleOperator>[] = [
  { value: '>', label: '>' },
  { value: '<', label: '<' },
  { value: '>=', label: '>=' },
  { value: '<=', label: '<=' },
  { value: '=', label: '=' },
  { value: '!=', label: '!=' },
];

/** Operators offered for each rule field (time rules also accept `between`). */
export const RULE_OPERATOR_OPTIONS: Record<EmailAlertRuleField, SelectOption<EmailAlertRuleOperator>[]> = {
  amount: COMPARISON_OPERATORS,
  time: [...COMPARISON_OPERATORS, { value: 'between', label: 'Between' }],
};

export function isRuleField(value: unknown): value is EmailAlertRuleField {
  return value === 'amount' || value === 'time';
}

export function isRuleCondition(value: unknown): value is EmailAlertRuleCondition {
  return value === 'AND' || value === 'OR';
}
