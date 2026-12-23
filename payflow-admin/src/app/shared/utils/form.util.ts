import { AbstractControl, FormGroup, ValidationErrors } from '@angular/forms';

import { ApiValidationIssue } from '../models/common.model';

/** Messages for the built-in validators plus the PayFlow specific keys. */
const DEFAULT_MESSAGES: Record<string, (label: string, error: unknown) => string> = {
  required: (label) => `${label} is required.`,
  requiredTrue: (label) => `${label} must be accepted.`,
  email: () => 'Enter a valid email address.',
  minlength: (label, error) =>
    `${label} must be at least ${readNumber(error, 'requiredLength')} characters.`,
  maxlength: (label, error) =>
    `${label} must be at most ${readNumber(error, 'requiredLength')} characters.`,
  min: (label, error) => `${label} must be at least ${readNumber(error, 'min')}.`,
  max: (label, error) => `${label} must be at most ${readNumber(error, 'max')}.`,
  pattern: (label) => `${label} is not in the expected format.`,
  amount: () => 'Enter a valid amount with at most 2 decimals.',
  mismatch: () => 'The values do not match.',
  url: () => 'Enter a valid URL starting with http:// or https://.',
};

/**
 * First validation message of a control's errors.
 * A `server` error (set by applyServerIssues) or any error whose value is a string is shown as is.
 */
export function validationMessage(
  errors: ValidationErrors | null | undefined,
  label = 'This field',
  overrides: Record<string, string> = {},
): string {
  if (!errors) {
    return '';
  }
  const key = Object.keys(errors)[0];
  if (!key) {
    return '';
  }
  if (overrides[key]) {
    return overrides[key];
  }
  const error: unknown = errors[key];
  if (typeof error === 'string') {
    return error;
  }
  const build = DEFAULT_MESSAGES[key];
  return build ? build(label, error) : `${label} is invalid.`;
}

/**
 * Puts the API's validation issues (`error.details.issues`) on the matching form controls so
 * that each pf- control shows the message under its field. `path` is the control path, dotted
 * for nested groups. Returns the issues that did not match any control.
 */
export function applyServerIssues(
  form: FormGroup,
  issues: ApiValidationIssue[] | null | undefined,
): ApiValidationIssue[] {
  const unmatched: ApiValidationIssue[] = [];
  for (const issue of issues ?? []) {
    const control: AbstractControl | null = form.get(issue.path);
    if (control) {
      control.setErrors({ ...(control.errors ?? {}), server: issue.message });
      control.markAsTouched();
    } else {
      unmatched.push(issue);
    }
  }
  return unmatched;
}

/** Marks every control touched so that the pf- controls reveal their validation messages. */
export function revealErrors(form: FormGroup): void {
  form.markAllAsTouched();
}

/**
 * Idempotency key for create payment / capture / cancel / refund. Generate one when the
 * form opens and reuse it when the same submission is retried.
 */
export function newIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const random = () => Math.random().toString(36).slice(2, 10);
  return `${Date.now().toString(36)}-${random()}-${random()}`;
}

function readNumber(error: unknown, key: string): number | string {
  if (error && typeof error === 'object' && key in error) {
    const value = (error as Record<string, unknown>)[key];
    if (typeof value === 'number' || typeof value === 'string') {
      return value;
    }
  }
  return '';
}
