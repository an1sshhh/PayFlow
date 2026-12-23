/**
 * Masters > Acquirer Status Responses: the acquirer's raw answer to each transaction status check.
 *
 * Planned endpoints (not served by the PayFlow API yet):
 *   GET  acquirer-status-responses/options          -> { merchants: [{ mid, name }], acquirers: [{ id, name }] }
 *   POST acquirer-status-responses/list             { filters, search, sortdirection: -1, page, pagesize }
 *                                                   -> { items (no raw_response), pagination, asOf }
 *   POST acquirer-status-responses/get              { id } -> one record with raw_response in full
 *   POST acquirer-status-responses/export           { filters, search, sortdirection: -1 } -> { items, totalItems, truncated, limit }
 *   POST acquirer-status-responses/delete           { ids }
 *   POST acquirer-status-responses/delete-matching  { filters, search, as_of }
 *
 * `filters`: mid / acquirer_id (arrays), trans_id, merchant_order_token (contains),
 * from_date / to_date (ISO start / end of the picked local day, inclusive).
 */

export interface StatusResponse {
  _id: string;
  created_at?: string | null;
  trans_id?: string;
  merchant_order_token?: string;
  mid?: string;
  merchant_name?: string;
  acquirer_id?: string;
  acquirer_name?: string;
  acquirer_code?: string;
  /** JSON text; empty in the list (the View popup loads it through `get`). */
  raw_response?: string;
}

export interface StatusResponseOptions {
  merchants?: { mid: string; name?: string }[];
  acquirers?: { id: string; name?: string }[];
}

export interface StatusResponseListData {
  items?: StatusResponse[];
  pagination?: { page?: number; pageSize?: number; totalItems?: number; totalPages?: number };
  asOf?: string | null;
}

export interface StatusResponseExportData {
  items?: StatusResponse[];
  totalItems?: number;
  truncated?: boolean;
  limit?: number;
}

export interface StatusResponseDeleteData {
  deletedCount?: number;
}

export type StatusSelectKey = 'mid' | 'acquirer_id';

/** Text fields of the Advanced Search popup (keys are the server's filter keys). */
export interface StatusAdvancedFilters {
  trans_id: string;
  merchant_order_token: string;
}

export type StatusAdvancedKey = keyof StatusAdvancedFilters;

export type StatusFilterBody = Partial<Record<StatusSelectKey, string[]>> &
  Partial<StatusAdvancedFilters> & { from_date?: string; to_date?: string };

export interface StatusApplied {
  filters: StatusFilterBody;
  search: string;
}

export interface StatusListBody extends StatusApplied {
  sortdirection: -1;
  page: number;
  pagesize: number;
}

export interface StatusExportBody extends StatusApplied {
  sortdirection: -1;
}

export interface StatusDeleteMatchingBody extends StatusApplied {
  as_of: string;
}

export type StatusDatePreset =
  | 'all'
  | 'today'
  | 'yesterday'
  | 'weekly'
  | 'thisMonth'
  | 'lastMonth'
  | 'custom';

/** Table row. */
export interface StatusResponseRow {
  id: string;
  created_at: string | null;
  trans_id: string;
  merchant_order_token: string;
  merchant_display: string;
  mid_display: string;
  acquirer_display: string;
  acquirer_code: string;
}

/** View popup record. */
export interface StatusResponseView {
  record: StatusResponse;
  createdAt: string;
  merchant: string;
  acquirer: string;
  /** Indented JSON (or the text as stored when it is not JSON). */
  rawResponse: string;
}

export interface StatusAdvancedChip {
  key: StatusAdvancedKey;
  label: string;
  value: string;
}

export interface StatusExportResult {
  rows: StatusResponse[];
  truncated: boolean;
  limit: number;
  totalItems: number;
}
