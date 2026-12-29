/** What the header and the overview read of a merchant. */
export interface MerchantBasics {
  _id?: string;
  name?: string;
  mid?: string;
  status?: string | boolean;
  allow_payin?: boolean;
  basecurrency?: string;
  timezone?: string;
}

/** The first letters of the first two words. */
export const initials = (name?: string | null): string =>
  (name ?? '').split(/\s+/).filter(Boolean).slice(0, 2).map(word => [...word][0].toUpperCase()).join('');

/** The same words as in the list of merchants. */
export function statusOf(status: unknown): { text: string; type: 'success' | 'warning' | 'secondary' } {
  switch (status) {
    case 'A': return { text: 'Approved', type: 'success' };
    case 'S': return { text: 'Suspended', type: 'warning' };
    case 'R': return { text: 'Registered', type: 'secondary' };
    case true: return { text: 'Active', type: 'success' };
    case false: return { text: 'Inactive', type: 'warning' };
    default: return { text: 'Unknown', type: 'secondary' };
  }
}

/** "Indian Rupee", or the code when the browser does not know it. */
export function currencyWords(code?: string): string {
  try {
    return code ? new Intl.DisplayNames('en', { type: 'currency' }).of(code) ?? code : '';
  } catch {
    return code ?? '';
  }
}

/** "India Standard Time", or nothing when what is stored is not a time zone. */
export function timeZoneWords(zone?: string): string {
  if (!zone) return '';
  try {
    const parts = new Intl.DateTimeFormat('en', { timeZone: zone, timeZoneName: 'longGeneric' }).formatToParts();
    return parts.find(part => part.type === 'timeZoneName')?.value ?? '';
  } catch {
    return '';
  }
}

/** The server answers with this error, not with an empty record, when a merchant never had limits. */
export const hasNoLimits = (error: unknown): boolean => /transaction limit not found/i.test((error as Error | undefined)?.message ?? '');

/** Fees and limits are stored in whole currency units, such as rupees. Lakh grouping is only right for INR. */
export function money(amount: unknown, currency?: string): string {
  const value = Number(amount) || 0;
  try {
    const style = currency ? ({ style: 'currency', currency, currencyDisplay: 'narrowSymbol' } as const) : {};
    return value.toLocaleString(currency === 'INR' ? 'en-IN' : 'en-US', { ...style, minimumFractionDigits: 0, maximumFractionDigits: 2 });
  } catch {
    return `${currency} ${value.toLocaleString('en-US')}`;
  }
}

/** "a, b and c" */
export const listed = (words: string[]): string => new Intl.ListFormat('en-GB', { type: 'conjunction' }).format(words);
