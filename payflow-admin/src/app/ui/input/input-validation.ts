/** Letters, digits, whitespace and everyday punctuation. Leaves out < > { } [ ] and the rest. */
const ALLOWED = /^[a-zA-Z0-9\s.,!?'"/@#$%&*()\-_+=:;]*$/;
const MAX_LENGTH = 400;

/** What can still be harmful inside the allowed characters. */
const SCRIPT_LIKE = [
  /on\w+\s*=\s*[^\s>]*/i,
  /javascript:/i,
  /data:text\/html/i,
  /style\s*=\s*["'][^"']*expression\s*\(/i,
  /expression\(/i,
  /eval\(/i,
  /@import/i,
  /base64,[^\s]*script/i,
];

/** Null when the text is accepted, otherwise why it is not. */
export function rejectedText(text: string, blockedPatterns: string[]): string | null {
  if (text.length > MAX_LENGTH) return `Input exceeds maximum length of ${MAX_LENGTH} characters.`;
  if (!ALLOWED.test(text)) return 'Input contains invalid characters. Please remove special characters like < > { } [ ].';
  if (SCRIPT_LIKE.some(pattern => pattern.test(text))) return 'Scripts and event handlers are not allowed.';
  if (blockedPatterns.some(pattern => matches(pattern, text))) return 'Input contains forbidden characters or patterns.';
  return null;
}

function matches(pattern: string, text: string): boolean {
  try {
    return new RegExp(pattern, 'i').test(text);
  } catch (error) {
    console.error('Invalid custom validation pattern:', pattern, error);
    return false;
  }
}
