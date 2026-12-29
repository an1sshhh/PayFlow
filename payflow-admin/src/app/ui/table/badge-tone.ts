export type BadgeTone = 'success' | 'danger' | 'warning' | 'info' | 'pending' | 'neutral';

/** Colour names used in page badge mappings, and the statuses recognised without a mapping. */
const TONES: Record<string, BadgeTone> = {
  green: 'success', success: 'success', active: 'success', approved: 'success', captured: 'success', completed: 'success',
  red: 'danger', darkred: 'danger', danger: 'danger', error: 'danger',
  rejected: 'danger', suspended: 'danger', unapproved: 'danger', fail: 'danger', failed: 'danger', declined: 'danger', failure: 'danger', cancelled: 'danger',
  orange: 'warning', warning: 'warning', yellow: 'warning',
  blue: 'info', info: 'info', refunded: 'info', primary: 'info', premium: 'info',
  purple: 'pending', pending: 'pending',
  inactive: 'neutral',
};

/** The tone for a value: the page's mapping first, then well-known statuses, then neutral. */
export function badgeTone(value: unknown, colors?: Record<string, string>): BadgeTone {
  const text = String(value ?? '');
  const mapped = colors && Object.hasOwn(colors, text) ? colors[text] : undefined;
  return TONES[(mapped ?? text).toLowerCase()] ?? 'neutral';
}

/** Codes that do not read as words on their own. */
const WORDS: Record<string, string> = { INPROGRESS: 'In progress', FAIL: 'Failed', DROPED: 'Dropped' };

/** PARTIAL_REFUNDED reads as "Partial refunded". Short codes such as UPI and mixed case stay as sent. */
export function badgeText(value: unknown): string {
  const text = String(value ?? '');
  const word = WORDS[text.trim().toUpperCase()];
  if (word) return word;
  const words = text.length > 3 && /^[A-Z]+([_ ][A-Z]+)*$/.test(text) ? text.replace(/_/g, ' ').toLowerCase() : text;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Payment types that read badly as one word. */
const PAYMENT_WORDS: Record<string, string> = {
  NETBANKING: 'Net banking', APPLEPAY: 'Apple Pay', GOOGLEPAY: 'Google Pay', SAMSUNGPAY: 'Samsung Pay',
};

/** Payment types, also combined ones: "POINTS + CARD" reads as "Points + Card". */
export function paymentTypeText(value: unknown): string {
  return String(value ?? '').split(' + ').map(type => PAYMENT_WORDS[type.trim().toUpperCase()] ?? badgeText(type)).join(' + ');
}
