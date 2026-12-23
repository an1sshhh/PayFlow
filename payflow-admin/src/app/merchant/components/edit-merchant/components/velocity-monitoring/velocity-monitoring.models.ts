import { FormControl, FormGroup } from '@angular/forms';

import {
  Currency,
  MerchantMonitoringRules,
  MonitoringRuleList,
  VelocityMethod,
  VelocityPeriod,
} from '../../../../../shared/models';

/** One card of the Monitoring Rules block: a list of `monitoringRules`. */
export interface RuleCard {
  list: MonitoringRuleList;
  title: string;
  /** Title of the add dialog, e.g. "Block an email address". */
  addTitle: string;
  /** What the card does, shown under its title. */
  description: string;
  /** Label of the value field in the add / edit form. */
  valueLabel: string;
  placeholder: string;
}

/** Row of the View Rules table. `index` is the entry's position in its list. */
export interface RuleRow {
  id: string;
  index: number;
  value: string;
  rangeEnd: string;
  status: string;
}

/** The add / edit form of one rule; control names follow the API's entry fields. */
export type RuleForm = FormGroup<{
  value: FormControl<string>;
  rangeEnd: FormControl<string>;
  active: FormControl<boolean>;
  currencies: FormControl<Currency[]>;
}>;

/** Which control of the rule form an API issue belongs to; null = the form's banner. */
export type RuleField = 'value' | 'rangeEnd' | 'active' | 'currencies';

export interface RuleIssue {
  field: RuleField | null;
  message: string;
}

/** One threshold / limit pair, typed in major units. */
export type LimitPairForm = FormGroup<{
  threshold: FormControl<string>;
  limit: FormControl<string>;
}>;

/**
 * The velocity form, wrapped in `velocityLimits` so that the API's issue paths
 * (`velocityLimits.periods.daily.limit`) are its control paths.
 */
export type VelocityForm = FormGroup<{
  velocityLimits: FormGroup<{
    active: FormControl<boolean>;
    periods: FormGroup<Record<VelocityPeriod, LimitPairForm>>;
    perTransaction: FormGroup<Record<VelocityMethod, LimitPairForm>>;
  }>;
}>;

export interface VelocityRow<K extends string> {
  key: K;
  label: string;
}

/** Current window of one period, ready to show. */
export interface UsageView {
  key: VelocityPeriod;
  label: string;
  /** "19 Dec 2026" or "14 Dec 2026 - 20 Dec 2026" (India time). */
  window: string;
  used: string;
  /** "No limit" or the formatted limit. */
  limit: string;
  /** 0-100 of the limit; null without a limit. */
  percent: number | null;
  thresholdReached: boolean;
}

/** Most entries one monitoring rule list may hold (the API's limit). */
export const MAX_RULE_ENTRIES = 500;

export const RULE_CARDS: readonly RuleCard[] = [
  {
    list: 'whitelistIps',
    title: 'Whitelist IP address',
    addTitle: 'Add a whitelisted IP address',
    description:
      'While an entry is active, only these addresses may create payments with the API key. Panel payments are not checked.',
    valueLabel: 'IP address',
    placeholder: '203.0.113.10',
  },
  {
    list: 'blockedEmails',
    title: 'Block email address',
    addTitle: 'Block an email address',
    description: 'Refuses payments whose customer email is listed.',
    valueLabel: 'Email address',
    placeholder: 'name@example.com',
  },
  {
    list: 'blockedPhones',
    title: 'Block mobile number',
    addTitle: 'Block a mobile number',
    description:
      'Refuses payments whose customer phone is listed. Numbers of 10 digits or more match on their last 10 digits.',
    valueLabel: 'Mobile number',
    placeholder: '+91 98765 43210',
  },
  {
    list: 'blockedVpas',
    title: 'Block UPI / VPA',
    addTitle: 'Block a UPI ID / VPA',
    description:
      'Refuses payments that send a listed UPI ID. A UPI ID typed on the checkout page cannot be checked.',
    valueLabel: 'UPI ID / VPA',
    placeholder: 'name@bank',
  },
  {
    list: 'blockedDomains',
    title: 'Block domains',
    addTitle: 'Block a domain',
    description:
      'Refuses payments whose customer email is at this domain or one of its subdomains.',
    valueLabel: 'Domain / URL',
    placeholder: 'example.com',
  },
  {
    list: 'allowedCurrencies',
    title: 'Allowed currencies',
    addTitle: 'Add allowed currencies',
    description: 'When set, payments in any other currency are refused. Empty: every currency.',
    valueLabel: 'Currencies',
    placeholder: 'Select currencies',
  },
];

export function ruleCardOf(list: MonitoringRuleList): RuleCard {
  return RULE_CARDS.find((card) => card.list === list) ?? RULE_CARDS[0];
}

export const EMPTY_MONITORING_RULES: MerchantMonitoringRules = {
  whitelistIps: [],
  blockedEmails: [],
  blockedPhones: [],
  blockedVpas: [],
  blockedDomains: [],
  allowedCurrencies: [],
};

export const PERIOD_ROWS: readonly VelocityRow<VelocityPeriod>[] = [
  { key: 'daily', label: 'Daily' },
  { key: 'weekly', label: 'Weekly' },
  { key: 'monthly', label: 'Monthly' },
  { key: 'quarterly', label: 'Quarterly' },
  { key: 'halfYearly', label: 'Half-yearly' },
  { key: 'yearly', label: 'Yearly' },
];

export const METHOD_ROWS: readonly VelocityRow<VelocityMethod>[] = [
  { key: 'card', label: 'Card' },
  { key: 'upi', label: 'UPI' },
  { key: 'wallet', label: 'Wallet' },
  { key: 'netbanking', label: 'Net banking' },
];

export const VELOCITY_MESSAGES = {
  rulesSaved: 'Monitoring rules saved',
  limitsSaved: 'Velocity limits saved',
  checkFields: 'Check the highlighted fields. Nothing was saved.',
  fixBeforeSave: 'Fix the highlighted fields before saving.',
  locked: 'Someone else is saving these settings. Try again in a moment.',
  limitsNotLoaded: 'Velocity limits not loaded',
  rulesNotLoaded: 'Monitoring rules not loaded',
} as const;
