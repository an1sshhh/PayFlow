import { PaymentListQuery, PaymentStatus } from '../shared/models';

// ── List: filters and searches without a PayFlow API yet ─────────────────────

/**
 * Filter-bar selections of the reference panel that `GET /payments` does not take (Terminal,
 * Merchant). While any is set the list goes to the planned search endpoint.
 */
export interface ExtraTransactionFilters {
  terminal: string[];
  merchantId: string[];
}

/** 'Advanced Search' fields that `GET /payments` does not take (text as typed). */
export interface ExtendedSearch {
  upi: string;
  phone: string;
  name: string;
  paymentMethod: string;
  xClientIp: string;
}

export type ExtendedSearchKey = keyof ExtendedSearch;

export const EMPTY_EXTRA_FILTERS: ExtraTransactionFilters = {
  terminal: [],
  merchantId: [],
};

export const EMPTY_EXTENDED_SEARCH: ExtendedSearch = {
  upi: '',
  phone: '',
  name: '',
  paymentMethod: '',
  xClientIp: '',
};

export const EXTENDED_SEARCH_LABELS: Record<ExtendedSearchKey, string> = {
  upi: 'UPI',
  phone: 'Phone number',
  name: 'Customer name',
  paymentMethod: 'Payment type',
  xClientIp: 'X-Client IP',
};

/** One removable chip of the 'Advanced search:' row, from either search group. */
export interface SearchChip {
  group: 'advanced' | 'extended';
  key: string;
  label: string;
  value: string;
}

/**
 * Body of the planned transaction search (`POST base/filter`, model `payments`): the
 * `GET /payments` query plus the reference panel's extra criteria.
 */
export interface TransactionSearchRequest extends PaymentListQuery {
  model: 'payments';
  terminal?: string[];
  merchantId?: string[];
  upi?: string;
  phone?: string;
  customerName?: string;
  paymentMethod?: string;
  xClientIp?: string;
}

// ── Transaction view: chargeback, manual status change ──────────────────────

/** Chargeback reason and resolution note (API: 1-1000 characters). */
export const CHARGEBACK_NOTE_MAX = 1000;
/** Note of a manual status change (API: 1-500 characters). */
export const STATUS_NOTE_MAX = 500;
