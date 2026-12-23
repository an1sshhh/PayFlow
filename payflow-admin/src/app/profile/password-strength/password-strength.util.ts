/** Strength meter of the Change Password form: four bars, from Poor to Good. */

export type PasswordStrengthLevel = 0 | 1 | 2 | 3 | 4;

export interface PasswordStrength {
  /** 0 = empty, 1 = Poor, 2 = Not good, 3 = Average, 4 = Good. */
  level: PasswordStrengthLevel;
  label: '' | 'Poor' | 'Not good' | 'Average' | 'Good';
}

/** Shortest password the API accepts. */
export const PASSWORD_MIN_LENGTH = 8;

const LABELS: Record<PasswordStrengthLevel, PasswordStrength['label']> = {
  0: '',
  1: 'Poor',
  2: 'Not good',
  3: 'Average',
  4: 'Good',
};

/**
 * Scores a password on its length and its character classes (lowercase, uppercase, digit,
 * symbol). Under the minimum length it is always Poor; otherwise each class adds one level,
 * so Good means exactly what the API's password rule asks for.
 */
export function scorePassword(password: string | null | undefined): PasswordStrength {
  const value = password ?? '';
  if (!value) {
    return { level: 0, label: LABELS[0] };
  }
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((rule) =>
    rule.test(value),
  ).length;
  const level = (
    value.length < PASSWORD_MIN_LENGTH ? 1 : Math.max(1, classes)
  ) as PasswordStrengthLevel;
  return { level, label: LABELS[level] };
}

/** True when the password reaches the highest level (Good). */
export function isStrongPassword(password: string | null | undefined): boolean {
  return scorePassword(password).level === 4;
}
