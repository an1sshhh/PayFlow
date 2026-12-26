/**
 * Instant feedback for the password form fields.
 *
 * Mirrors the pattern rules in server/utils/passwordPolicy.js, which is the
 * real check: it also scores the password and rejects the user's own name or
 * email. Change both files together.
 */

const DISALLOWED_PATTERNS = ['admin', 'password', 'qwerty', 'letmein', 'welcome', 'monkey', 'abc123', '123456'];

const SEQUENCE_RE = /(123456|234567|345678|456789|567890|abcdef|qwerty|asdfgh|zxcvbn|qazwsx|1qaz|2wsx)/i;

const PREDICTABLE_WORDS = [
  'vernost', 'vepay', 'clubclass',
  'summer', 'winter', 'spring', 'autumn', 'monsoon',
  'january', 'february', 'march', 'april', 'june', 'july', 'august',
  'september', 'october', 'november', 'december',
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
  'mumbai', 'dubai', 'india', 'merchant', 'login', 'secret', 'test', 'user', 'pass',
];

const MIN_OTHER_LETTERS = 4;

const LEET: Record<string, string> = { '@': 'a', '4': 'a', '3': 'e', '1': 'i', '!': 'i', '0': 'o', '$': 's', '5': 's' };

function isMostlyPredictable(text: string): boolean {
  const words = PREDICTABLE_WORDS.filter(w => text.includes(w));
  if (!words.length) return false;
  const rest = words.reduce((left, w) => left.split(w).join(' '), text);
  return rest.replace(/[^\p{L}]/gu, '').length < MIN_OTHER_LETTERS;
}

/**
 * One word padded with digits or symbols ("Cricket@2026", "Ch4ngeme#2026"),
 * whatever the word is. This is the shape dictionary attacks try first.
 */
function isSinglePaddedWord(password: string): boolean {
  const unswapped = password.replace(/(?<=\p{L})[@4310$5](?=\p{L})/gu, c => LEET[c]);
  return [password, unswapped].some(p => /^[^\p{L}]*\p{L}\p{Ll}+[^\p{L}]*$/u.test(p));
}

/** Why the password is too easy to guess, or null if no pattern rule matches. */
export function guessablePasswordReason(password: string): string | null {
  const lower = password.toLowerCase();
  const forms = [lower, lower.replace(/[@431!0$5]/g, c => LEET[c])];

  if (DISALLOWED_PATTERNS.some(p => forms.some(f => f.includes(p)))) {
    return 'Too common: avoid words like "admin", "password" or "123456"';
  }
  if (SEQUENCE_RE.test(password)) {
    return 'Avoid sequences and keyboard patterns';
  }
  if (isSinglePaddedWord(password)) {
    return 'Single word with numbers: use two or more unrelated words';
  }
  if (forms.some(isMostlyPredictable)) {
    return 'Too easy to guess: add more unrelated words';
  }
  return null;
}
