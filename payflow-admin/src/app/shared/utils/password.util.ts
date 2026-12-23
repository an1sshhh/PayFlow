import { AbstractControl, ValidationErrors, ValidatorFn } from '@angular/forms';

/**
 * Password rules of the user forms and a strong password generator. The API's own rule is
 * PASSWORD_PATTERN (shared/models/auth.model.ts); the checklists below are stricter, as on the
 * reference panel's user screens.
 */

/** The API's password length cap (bytes; for ASCII passwords, characters). */
export const PASSWORD_MAX_LENGTH = 72;

export interface PasswordRule {
  key: string;
  label: string;
  test: (value: string) => boolean;
}

export interface PasswordCheck {
  label: string;
  met: boolean;
}

const COMMON_WORDS = [
  'admin',
  'password',
  'qwerty',
  'letmein',
  'welcome',
  'monkey',
  'abc123',
  '123456',
];
const KEYBOARD_ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
const RUN_LENGTH = 6;

function charClass(char: string): 'letter' | 'digit' | 'other' {
  if (/[a-z]/.test(char)) {
    return 'letter';
  }
  return /[0-9]/.test(char) ? 'digit' : 'other';
}

/** True when the value holds six consecutive ascending digits or letters (123456, abcdef). */
export function hasSequentialRun(value: string): boolean {
  const text = value.toLowerCase();
  let run = 1;
  for (let index = 1; index < text.length; index += 1) {
    const kind = charClass(text[index]);
    const follows =
      kind !== 'other' &&
      kind === charClass(text[index - 1]) &&
      text.charCodeAt(index) === text.charCodeAt(index - 1) + 1;
    run = follows ? run + 1 : 1;
    if (run >= RUN_LENGTH) {
      return true;
    }
  }
  return false;
}

/** True when the value holds six neighbouring keys of one keyboard row (qwerty, asdfgh, zxcvbn). */
export function hasKeyboardRun(value: string): boolean {
  const text = value.toLowerCase();
  return KEYBOARD_ROWS.some((row) => {
    for (let start = 0; start + RUN_LENGTH <= row.length; start += 1) {
      if (text.includes(row.slice(start, start + RUN_LENGTH))) {
        return true;
      }
    }
    return false;
  });
}

/** Live checklist of the staff user form. */
export const STAFF_PASSWORD_RULES: readonly PasswordRule[] = [
  { key: 'length', label: 'At least 12 characters', test: (v) => v.length >= 12 },
  { key: 'upper', label: 'One uppercase letter', test: (v) => /[A-Z]/.test(v) },
  { key: 'lower', label: 'One lowercase letter', test: (v) => /[a-z]/.test(v) },
  { key: 'digit', label: 'One number', test: (v) => /[0-9]/.test(v) },
  { key: 'special', label: 'One special character (@$!%*?&)', test: (v) => /[@$!%*?&]/.test(v) },
  {
    key: 'common',
    label: 'No common patterns (admin, password, qwerty, etc.)',
    test: (v) => !COMMON_WORDS.some((word) => v.toLowerCase().includes(word)),
  },
  {
    key: 'sequential',
    label: 'No sequential characters (123456, abcdef)',
    test: (v) => !hasSequentialRun(v),
  },
  {
    key: 'keyboard',
    label: 'No keyboard patterns (qwerty, asdfgh)',
    test: (v) => !hasKeyboardRun(v),
  },
];

/** Live checklist of the merchant user form. */
export const MERCHANT_PASSWORD_RULES: readonly PasswordRule[] = [
  { key: 'length', label: 'At least 12 characters long', test: (v) => v.length >= 12 },
  { key: 'upper', label: 'At least one uppercase letter (A-Z)', test: (v) => /[A-Z]/.test(v) },
  { key: 'lower', label: 'At least one lowercase letter (a-z)', test: (v) => /[a-z]/.test(v) },
  { key: 'digit', label: 'At least one number (0-9)', test: (v) => /[0-9]/.test(v) },
  {
    key: 'special',
    label: 'At least one special character (!@#$%^&*)',
    test: (v) => /[^A-Za-z0-9\s]/.test(v),
  },
  { key: 'spaces', label: 'No spaces allowed', test: (v) => v.length > 0 && !/\s/.test(v) },
];

export function checkPassword(value: string, rules: readonly PasswordRule[]): PasswordCheck[] {
  return rules.map((rule) => ({ label: rule.label, met: rule.test(value) }));
}

/** Fails with `{ passwordRules: message }` while a rule is unmet (an empty value is left to `required`). */
export function passwordRulesValidator(rules: readonly PasswordRule[]): ValidatorFn {
  return (control: AbstractControl): ValidationErrors | null => {
    const value = typeof control.value === 'string' ? control.value : '';
    if (!value) {
      return null;
    }
    return rules.every((rule) => rule.test(value))
      ? null
      : { passwordRules: 'Password does not meet the requirements listed below.' };
  };
}

/** Specials the generator uses: accepted by the API and by the staff checklist. */
const GENERATOR_SETS = [
  'ABCDEFGHJKLMNPQRSTUVWXYZ',
  'abcdefghijkmnopqrstuvwxyz',
  '23456789',
  '@$!%*?&',
];

function randomIndex(max: number): number {
  const buffer = new Uint32Array(1);
  crypto.getRandomValues(buffer);
  return buffer[0] % max;
}

function randomPassword(length: number): string {
  const all = GENERATOR_SETS.join('');
  const chars = GENERATOR_SETS.map((set) => set[randomIndex(set.length)]);
  while (chars.length < length) {
    chars.push(all[randomIndex(all.length)]);
  }
  for (let index = chars.length - 1; index > 0; index -= 1) {
    const swap = randomIndex(index + 1);
    [chars[index], chars[swap]] = [chars[swap], chars[index]];
  }
  return chars.join('');
}

/**
 * Strong password from the browser's CSPRNG (12-72 characters, upper, lower, digit and one of
 * @$!%*?&). It always satisfies the API rule; with `rules` it retries until every rule passes
 * (e.g. STAFF_PASSWORD_RULES: no runs, no common words).
 */
export function generatePassword(length = 16, rules: readonly PasswordRule[] = []): string {
  const size = Math.max(12, Math.min(length, PASSWORD_MAX_LENGTH));
  let candidate = randomPassword(size);
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (rules.every((rule) => rule.test(candidate))) {
      break;
    }
    candidate = randomPassword(size);
  }
  return candidate;
}
