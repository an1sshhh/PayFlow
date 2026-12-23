/** Masters > BIN Configuration: BIN range rules stored per merchant (`monitoring.restrictbinrange`). */

/** Status as stored on a rule: true = Allow, false = Block, 'inactive' = Inactive. */
export type BinStoredStatus = boolean | 'inactive';

/** Status shown in the table and the filter. */
export type BinStatusLabel = 'Allow' | 'Block' | 'Inactive';

/** Status picked in the form (pf-select values). */
export type BinStatusKey = 'allow' | 'block' | 'inactive';

/** Status sent in the list filter. */
export type BinStatusFilter = 'active' | 'blocked' | 'inactive';

/** One BIN range of a merchant, as stored. */
export interface BinRange {
  from: string;
  to: string;
  /** Older rules may carry 'active' / 'blocked' strings. */
  status?: BinStoredStatus | string | null;
  cardType?: string | null;
  scheme?: string | null;
  type?: string | null;
  description?: string | null;
  dynamic_descriptor_support_bin?: boolean;
}

/** A rule of the list endpoint: the range plus its merchant. */
export interface BinRuleRecord extends BinRange {
  merchant_id: string;
  merchant_name?: string | null;
  merchant_mid?: string | null;
}

export interface BinRuleListFilters {
  merchant_id?: string;
  status?: BinStatusFilter;
  card_type?: string;
}

/** `POST bin-config/list-monitoring` body. */
export interface BinRuleListRequest {
  page: number;
  pagesize: number;
  sortby: string;
  sortdirection: 1 | -1;
  filters: BinRuleListFilters;
}

export interface BinRuleListPagination {
  totalItems?: number;
  totalPages?: number;
  page?: number;
  pagesize?: number;
}

/** `POST bin-config/list-monitoring` data. */
export interface BinRuleListData {
  items?: BinRuleRecord[];
  pagination?: BinRuleListPagination;
}

/** Filters of the page (selects). */
export interface BinConfigFilters {
  merchantId: string | null;
  status: BinStatusLabel | null;
  cardType: string | null;
}

/** Table row. */
export interface BinRuleRow {
  /** Unique within the page: merchant + from + to. */
  id: string;
  merchantId: string;
  merchantName: string;
  from: string;
  to: string;
  cardType: string;
  scheme: string;
  type: string;
  status: BinStatusLabel;
  description: string;
}

/** The merchant's monitoring settings; only `restrictbinrange` is changed by this page. */
export interface MerchantMonitoring {
  restrictbinrange?: BinRange[];
  [key: string]: unknown;
}

/** `GET merchant/velocity/byid/:id` data. */
export interface MerchantVelocityData {
  _id?: string;
  monitoring?: MerchantMonitoring | null;
  /** When true, a BIN may not overlap any BIN or range already configured for the merchant. */
  use_new_bin_config?: boolean;
}

export interface BinDeleteData {
  digits: string;
  digitsTo: string;
}

/** `POST base/create` body used to save or delete a rule. */
export interface BinRuleSaveRequest {
  model: 'merchant';
  data: {
    _id: string;
    monitoring: MerchantMonitoring;
    updatedata?: BinRange;
  };
  deleteBinData?: BinDeleteData;
}

/** Value of the Add / Edit form. */
export interface BinRuleFormValue {
  merchantId: string | null;
  from: string;
  to: string;
  cardType: string | null;
  scheme: string | null;
  type: string | null;
  status: BinStatusKey;
  description: string;
}

// ── Bulk upload ────────────────────────────────────────────────────────────

/** One CSV row ready to send. */
export interface BulkBinRow {
  from: string;
  to: string;
  status: BinStoredStatus;
  cardType: string | null;
  scheme: string | null;
  type: string | null;
  description: string;
}

/** `POST bin-config/bulk-create` body. */
export interface BulkBinRequest {
  merchant_id: string;
  bins: BulkBinRow[];
}

export interface BulkBinResultDetail {
  inserted?: boolean;
  error?: string;
}

/** `POST bin-config/bulk-create` data. */
export interface BulkBinResult {
  insertedCount?: number;
  skippedCount?: number;
  errors?: string[];
  resultDetails?: BulkBinResultDetail[];
}

/** Rows of a parsed CSV: the valid rows to upload and the messages of the rejected ones. */
export interface ParsedBinCsv {
  bins: BulkBinRow[];
  errors: string[];
}

export type BulkUploadStatus = 'idle' | 'uploading' | 'success' | 'error';

/** Emitted by the bulk upload once a file was accepted. */
export interface BulkUploadComplete {
  insertedCount: number;
  message: string;
}
