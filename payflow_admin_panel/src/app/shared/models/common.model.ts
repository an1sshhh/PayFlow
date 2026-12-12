/**
 * Shared API types: the response envelope, pagination and the string unions used by
 * several resources. Shapes follow docs/CONTRACT.md sections 4.1, 4.5 and 7.1.
 */

export interface Pagination {
  currentPage: number;
  limit: number;
  totalPages: number;
  totalItems: number;
}

export interface ApiValidationIssue {
  /** Field name, dotted for nested fields (`customer.email`). */
  path: string;
  message: string;
}

export interface ApiErrorDetails {
  issues?: ApiValidationIssue[];
  resource?: string;
  id?: string;
  [key: string]: unknown;
}

export interface ApiErrorBody {
  /** Specific reason, e.g. `VALIDATION_ERROR`, `INVALID_PAYMENT_STATE`. */
  code: string;
  /** Category derived from the HTTP status, e.g. `BAD_REQUEST`, `CONFLICT`. */
  type: string;
  details: ApiErrorDetails | null;
}

/** The JSON envelope of every PayFlow API response. */
export interface ApiResponse<T> {
  status: boolean;
  message: string;
  data: T;
  error: ApiErrorBody | null;
  /** Present on list endpoints only. */
  pagination?: Pagination;
}

/** Query parameters accepted by every list endpoint. */
export interface ListQuery {
  page?: number;
  limit?: number;
  /** One whitelisted field, `-` prefix = descending (`-createdAt`). */
  sort?: string;
  /** ISO-8601, inclusive. */
  from?: string;
  /** ISO-8601, exclusive. */
  to?: string;
  q?: string;
}

export type QueryParamValue =
  string | number | boolean | null | undefined | ReadonlyArray<string | number>;
export type QueryParams = Record<string, QueryParamValue>;

/** Emitted by pf-table and pf-pagination. */
export interface PageChangeEvent {
  page: number;
  limit: number;
}

/** Option of pf-select / pf-multi-select. */
export interface SelectOption<T = string> {
  value: T;
  label: string;
  disabled?: boolean;
  description?: string;
}

export interface IdOnly {
  id: string;
}

export type Currency = 'INR' | 'USD' | 'AED';
export type PaymentMethod = 'card' | 'upi' | 'netbanking' | 'wallet';
export type CardNetwork = 'visa' | 'mastercard' | 'rupay' | 'amex';
export type CaptureMode = 'auto' | 'manual';
/**
 * Codes of the acquirers the API registers (CONTRACT 12.1). Today one: `razorpay`, in test mode.
 * Acquirers are onboarded in the API's code (docs/ACQUIRERS.md); add the new code here too so
 * that it appears in the list filters. Gateway pickers load the live list from `GET /gateways`.
 */
export type GatewayCode = 'razorpay';
export type ActorType = 'user' | 'api_key' | 'system' | 'gateway';

export interface ActorRef {
  type: ActorType;
  id: string;
}

/** Flat string map accepted as `metadata` on payments and refunds. */
export type Metadata = Record<string, string>;

/** Free-form JSON stored by the API (`mixed` fields). */
export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

export const CURRENCIES: readonly Currency[] = ['INR', 'USD', 'AED'];
export const PAYMENT_METHODS: readonly PaymentMethod[] = ['card', 'upi', 'netbanking', 'wallet'];
export const CARD_NETWORKS: readonly CardNetwork[] = ['visa', 'mastercard', 'rupay', 'amex'];
export const GATEWAY_CODES: readonly GatewayCode[] = ['razorpay'];
export const DEFAULT_CURRENCY: Currency = 'INR';
export const DEFAULT_PAGE_SIZE = 20;
export const PAGE_SIZE_OPTIONS: readonly number[] = [10, 20, 50, 100];

export const CURRENCY_OPTIONS: SelectOption<Currency>[] = [
  { value: 'INR', label: 'INR - Indian Rupee' },
  { value: 'USD', label: 'USD - US Dollar' },
  { value: 'AED', label: 'AED - UAE Dirham' },
];

export const PAYMENT_METHOD_OPTIONS: SelectOption<PaymentMethod>[] = [
  { value: 'card', label: 'Card' },
  { value: 'upi', label: 'UPI' },
  { value: 'netbanking', label: 'Net banking' },
  { value: 'wallet', label: 'Wallet' },
];

export const CARD_NETWORK_OPTIONS: SelectOption<CardNetwork>[] = [
  { value: 'visa', label: 'Visa' },
  { value: 'mastercard', label: 'Mastercard' },
  { value: 'rupay', label: 'RuPay' },
  { value: 'amex', label: 'Amex' },
];
