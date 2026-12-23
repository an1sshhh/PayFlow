import { AbstractControl, ValidationErrors, ValidatorFn } from '@angular/forms';

/** Message of the Confirm password field when it differs from the new password. */
export const PASSWORD_MISMATCH_MESSAGE = 'Passwords do not match.';

/**
 * Confirm password: `{ mismatch }` when the value differs from the sibling control `otherName`.
 * The sibling must re-run this control's validity when it changes (see ProfileComponent).
 */
export function matchesField(otherName: string): ValidatorFn {
  return (control: AbstractControl): ValidationErrors | null => {
    const value = control.value as string | null;
    if (!value) {
      return null;
    }
    const other = control.parent?.get(otherName)?.value as string | null | undefined;
    return value === other ? null : { mismatch: true };
  };
}

/** Required that also refuses a value made only of spaces. */
export function notBlank(control: AbstractControl): ValidationErrors | null {
  const value = control.value as string | null;
  return typeof value === 'string' && value.length > 0 && value.trim() === ''
    ? { required: true }
    : null;
}
