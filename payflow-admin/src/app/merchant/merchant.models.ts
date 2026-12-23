import { Signal } from '@angular/core';
import { Observable } from 'rxjs';

import { Currency, Merchant, MerchantStatus } from '../shared/models';

/** Types of the Merchant Management pages (edit page contracts and form values). */

/** Status filter chips of the Merchant List. */
export type MerchantStatusFilter = 'ALL' | MerchantStatus;

/** Values of the Create Merchant form (PROFILE + CONTACT PERSON DETAILS). */
export interface CreateMerchantFormValue {
  name: string;
  contactEmail: string;
  legalName: string;
  website: string;
  businessType: string;
  contactName: string;
  contactEmailId: string;
  contactPassword: string;
}

/** Values of the BASIC tab. */
export interface BasicMerchantFormValue {
  name: string;
  contactEmail: string;
  legalName: string;
  website: string;
  businessType: string;
  defaultCurrency: Currency;
  status: MerchantStatus;
  reason: string;
}

/** A tab of the edit page that is saved by the shared footer. */
export interface MerchantTabSave {
  /** True while the tab's form cannot be saved (the footer disables Save). */
  readonly invalid: Signal<boolean>;
  /**
   * Saves the tab and emits the refreshed merchant (with settings), or `null` when nothing was
   * saved (invalid form, nothing changed, or an error the tab already showed). Never errors.
   */
  save(): Observable<Merchant | null>;
}

/** One row of the rule editor's AND list. */
export type RuleConditionField =
  'amountMin' | 'amountMax' | 'methods' | 'currencies' | 'cardNetworks';

/** Raw value of one condition row of the rule editor. */
export interface RuleConditionRow {
  field: RuleConditionField;
  /** Major units, for the amount rows. */
  amount: string;
  /** Selected values, for the list rows. */
  values: string[];
}

/** Raw value of the rule editor form. */
export interface RuleFormValue {
  name: string;
  enabled: boolean;
  priority: number | null;
  conditions: RuleConditionRow[];
  gateway: string | null;
}

/** One-time secret shown by the secret reveal dialog. */
export interface SecretRevealRow {
  label: string;
  value: string;
  /** Used by the copy button's toast ("MID copied"). */
  subject: string;
}
