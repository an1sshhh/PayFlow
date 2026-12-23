import { AbstractControl, ValidationErrors, ValidatorFn } from '@angular/forms';

import { toMinorUnits } from './money.util';

/**
 * Amount typed in major units ("5000", "5,000.50"): valid when it converts to minor units
 * (at most 2 decimals). Empty values pass: combine with `Validators.required`.
 * Error key `amount` (message from validationMessage's defaults).
 */
export const amountValidator: ValidatorFn = (control: AbstractControl): ValidationErrors | null => {
  const value: unknown = control.value;
  if (value === null || value === undefined || String(value).trim() === '') {
    return null;
  }
  return toMinorUnits(String(value)) === null ? { amount: true } : null;
};

/**
 * Percentage with at most 2 decimals between 0 and 100 (the API stores basis points).
 * Empty values pass: combine with `Validators.required`.
 */
export const percentValidator: ValidatorFn = (
  control: AbstractControl,
): ValidationErrors | null => {
  const value: unknown = control.value;
  if (value === null || value === undefined || String(value).trim() === '') {
    return null;
  }
  const bps = toMinorUnits(String(value));
  return bps === null || bps > 10_000
    ? { percent: 'Enter a percentage between 0 and 100 with at most 2 decimals.' }
    : null;
};
