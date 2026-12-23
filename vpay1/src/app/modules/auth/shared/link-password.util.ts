import { AbstractControl, ValidationErrors, ValidatorFn } from '@angular/forms';

import { PasswordRule } from '../../../shared/utils/password.util';
import { LINK_PASSWORD_PATTERN } from '../services/auth-flow.service';

/** Live checklist of the reset-password link (12-16 characters, upper, lower, digit, special). */
export const LINK_PASSWORD_RULES: readonly PasswordRule[] = [
  { key: 'length', label: '12 to 16 characters', test: (v) => v.length >= 12 && v.length <= 16 },
  { key: 'upper', label: 'One uppercase letter (A-Z)', test: (v) => /[A-Z]/.test(v) },
  { key: 'lower', label: 'One lowercase letter (a-z)', test: (v) => /[a-z]/.test(v) },
  { key: 'digit', label: 'One number (0-9)', test: (v) => /\d/.test(v) },
  {
    key: 'special',
    label: 'One special character (@$!%*?&#)',
    test: (v) => /[@$!%*?&#]/.test(v),
  },
  {
    key: 'allowed',
    label: 'Only letters, numbers and @$!%*?&#',
    test: (v) => v.length > 0 && /^[A-Za-z\d@$!%*?&#]+$/.test(v),
  },
];

/** `{ invalidPassword: true }` unless the value matches LINK_PASSWORD_PATTERN (empty is left to required). */
export const linkPasswordValidator: ValidatorFn = (
  control: AbstractControl,
): ValidationErrors | null => {
  const value = typeof control.value === 'string' ? control.value : '';
  if (!value) {
    return null;
  }
  return LINK_PASSWORD_PATTERN.test(value) ? null : { invalidPassword: true };
};

/** Group validator: sets `mismatch` on the confirm control while the two values differ. */
export function passwordMatchValidator(passwordKey: string, confirmKey: string): ValidatorFn {
  return (group: AbstractControl): ValidationErrors | null => {
    const password = group.get(passwordKey);
    const confirm = group.get(confirmKey);
    if (!password || !confirm) {
      return null;
    }
    if (password.value && confirm.value && password.value !== confirm.value) {
      if (!confirm.hasError('mismatch')) {
        confirm.setErrors({ ...(confirm.errors ?? {}), mismatch: true });
      }
    } else if (confirm.hasError('mismatch')) {
      const { mismatch: _mismatch, ...rest } = confirm.errors ?? {};
      confirm.setErrors(Object.keys(rest).length ? rest : null);
    }
    return null;
  };
}
