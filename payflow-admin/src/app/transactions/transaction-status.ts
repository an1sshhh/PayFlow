import { badgeText, badgeTone } from '../ui/data';

/** Colour name per order status, shared by the list and the detail view. */
export const STATUS_COLORS: Record<string, string> = {
  CREATED: 'grey',
  Created: 'grey',
  CAPTURED: 'green',
  Captured: 'green',
  FAILED: 'red',
  Fail: 'red',
  FAIL: 'red',
  INPROGRESS: 'purple',
  Inprogress: 'purple',
  REFUNDED: 'blue',
  Refunded: 'blue',
  CANCELLED: 'darkred',
  Cancelled: 'darkred',
  PENDING: 'purple',
  Pending: 'purple',
  REFUND_PENDING: 'purple',
  Refund_Pending: 'purple',
  PARTIAL_REFUNDED: 'purple',
  Partial_Refunded: 'purple',
};

/** The pf-badge look that matches what the table shows for the same status. */
export function statusBadge(status: unknown): { type: 'success' | 'danger' | 'info' | 'secondary'; variant: 'filled' | 'outlined' } {
  switch (badgeTone(status, STATUS_COLORS)) {
    case 'success': return { type: 'success', variant: 'filled' };
    case 'danger': return { type: 'danger', variant: 'filled' };
    case 'warning': return { type: 'danger', variant: 'outlined' };
    case 'info': return { type: 'info', variant: 'filled' };
    case 'pending': return { type: 'secondary', variant: 'outlined' };
    default: return { type: 'secondary', variant: 'filled' };
  }
}

export function statusText(status: unknown): string {
  return badgeText(status);
}

/** The status behind a filter option, whose id joins every stored spelling with '|'. */
export function statusKey(option: { id: unknown }): string {
  return String(option.id).split('|')[0].trim().toUpperCase();
}

/** The known spellings of a status, joined like an option's id. */
export function statusSpellings(key: string): string {
  return Object.keys(STATUS_COLORS).filter(name => name.toUpperCase() === key).join('|') || key;
}

/** How a currency stands before an amount on screen: ₹ for rupees, the code for the others. */
export function currencyLabel(code: unknown): string {
  const text = String(code ?? '').trim();
  return text.toUpperCase() === 'INR' ? '₹' : text;
}
