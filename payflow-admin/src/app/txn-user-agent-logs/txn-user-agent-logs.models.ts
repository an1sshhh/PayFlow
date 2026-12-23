/**
 * Masters > User-Agent Logs: IP address and client details captured on each intent, refund and
 * status check API call.
 *
 * Planned endpoints (not served by the PayFlow API yet):
 *   GET  txn-user-agent-logs/options        -> { types, client_types, device_types, merchants: [{ mid, name }] }
 *   POST txn-user-agent-logs/list           { filters, search, sortby: 'created_at', sortdirection: -1, page, pagesize }
 *                                           -> { items, pagination: { page, pageSize, totalItems, totalPages }, asOf }
 *   POST txn-user-agent-logs/export         { filters, search, sortby, sortdirection } -> { items, totalItems, truncated, limit }
 *   POST txn-user-agent-logs/delete         { ids }                                   -> message "<n> logs deleted"
 *   POST txn-user-agent-logs/delete-matching { filters, search, as_of }               -> message "<n> logs deleted"
 *
 * `filters`: type / mid / client_type / device_type (arrays), trans_id, merchant_order_token,
 * ip_address, x_client_ip_address, client_name, client_version (contains), from_date / to_date
 * ('YYYY-MM-DD'). Delete-all never touches logs newer than `as_of` (the list's `asOf`).
 */

export interface TxnUaLog {
  _id: string;
  type?: string;
  mid?: string;
  merchant_name?: string;
  trans_id?: string;
  merchant_order_token?: string;
  ip_address?: string;
  x_client_ip_address?: string;
  client_name?: string;
  client_version?: string;
  client_type?: string;
  device_type?: string;
  created_at?: string | null;
}

export interface TxnUaOptions {
  types?: string[];
  client_types?: string[];
  device_types?: string[];
  merchants?: { mid: string; name?: string }[];
}

export interface TxnUaListData {
  items?: TxnUaLog[];
  pagination?: { page?: number; pageSize?: number; totalItems?: number; totalPages?: number };
  asOf?: string | null;
}

export interface TxnUaExportData {
  items?: TxnUaLog[];
  totalItems?: number;
  truncated?: boolean;
  limit?: number;
}

export interface TxnUaDeleteData {
  deletedCount?: number;
}

/** Multi-select filters. */
export type TxnUaSelectKey = 'type' | 'mid' | 'client_type' | 'device_type';

/** Text fields of the Advanced Search popup (keys are the server's filter keys). */
export interface TxnUaAdvancedFilters {
  trans_id: string;
  merchant_order_token: string;
  ip_address: string;
  x_client_ip_address: string;
  client_name: string;
  client_version: string;
}

export type TxnUaAdvancedKey = keyof TxnUaAdvancedFilters;

/** Body `filters` as sent to list / export / delete-matching. */
export type TxnUaFilterBody = Partial<Record<TxnUaSelectKey, string[]>> &
  Partial<TxnUaAdvancedFilters> & { from_date?: string; to_date?: string };

/** The filters last applied: paging, exports and delete-all reuse them. */
export interface TxnUaApplied {
  filters: TxnUaFilterBody;
  search: string;
}

export interface TxnUaListBody extends TxnUaApplied {
  sortby: 'created_at';
  sortdirection: -1;
  page: number;
  pagesize: number;
}

export interface TxnUaExportBody extends TxnUaApplied {
  sortby: 'created_at';
  sortdirection: -1;
}

export interface TxnUaDeleteMatchingBody extends TxnUaApplied {
  as_of: string;
}

/** Date range chips (the shared presets plus "All time"). */
export type TxnUaDatePreset = 'all' | 'today' | 'yesterday' | 'weekly' | 'thisMonth' | 'lastMonth' | 'custom';

/** Table row. */
export interface TxnUaRow {
  id: string;
  trans_id: string;
  type_label: string;
  merchant_display: string;
  mid_display: string;
  merchant_order_token: string;
  ip_address: string;
  x_client_ip_address: string;
  created_at: string | null;
  client_display: string;
  client_type: string;
  device_type: string;
}

export interface TxnUaAdvancedChip {
  key: TxnUaAdvancedKey;
  label: string;
  value: string;
}

export interface TxnUaExportResult {
  rows: TxnUaLog[];
  truncated: boolean;
  limit: number;
  totalItems: number;
}
