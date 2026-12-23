import { Injectable, inject } from '@angular/core';
import { Observable, throwError } from 'rxjs';
import { catchError, map, switchMap } from 'rxjs/operators';

import { BadgeTone, PfTableColumn } from '../shared/components';
import { ApiResponse, CARD_NETWORK_OPTIONS, Pagination, SelectOption } from '../shared/models';
import { ApiError, ApiService } from '../shared/services/api.service';
import { CsvColumn, isApiPending, toCsv } from '../shared/utils';
import {
  BinConfigFilters,
  BinRange,
  BinRuleFormValue,
  BinRuleListData,
  BinRuleListFilters,
  BinRuleListRequest,
  BinRuleRecord,
  BinRuleRow,
  BinRuleSaveRequest,
  BinStatusFilter,
  BinStatusKey,
  BinStatusLabel,
  BinStoredStatus,
  BulkBinResult,
  BulkBinRow,
  MerchantMonitoring,
  MerchantVelocityData,
  ParsedBinCsv,
} from './bin-config.models';
import { binSpansOverlap } from './bin-span.util';

const LIST_ENDPOINT = 'bin-config/list-monitoring';
const MONITORING_ENDPOINT = 'merchant/velocity/byid';
const SAVE_ENDPOINT = 'base/create';
const BULK_ENDPOINT = 'bin-config/bulk-create';

/** Planned endpoints: the page renders its own errors. */
const QUIET = { skipErrorToast: true } as const;

export const BIN_PAGE_SIZE = 10;
export const BIN_MIN_LENGTH = 6;
export const BIN_MAX_LENGTH = 12;
/** Largest CSV accepted by the bulk upload (5 MB). */
export const BULK_MAX_FILE_BYTES = 5 * 1024 * 1024;
/** Error messages of the bulk upload shown under the status (the rest are counted). */
export const BULK_ERROR_PREVIEW = 5;

export const BIN_OVERLAP_RANGE_ERROR =
  'BIN already exists. Please enter a BIN that is not already configured in an existing BIN Range.';
export const BIN_OVERLAP_SINGLE_ERROR =
  'BIN already exists. Please enter a BIN that is not already configured in the System.';
export const BIN_DUPLICATE_FROM_ERROR = "A rule with this BIN 'From' value already exists.";
export const MERCHANT_FETCH_ERROR = 'Error fetching merchant data';

// ── Options ────────────────────────────────────────────────────────────────

export const BIN_STATUS_FILTER_OPTIONS: SelectOption<BinStatusLabel>[] = [
  { value: 'Allow', label: 'Allow' },
  { value: 'Block', label: 'Block' },
  { value: 'Inactive', label: 'Inactive' },
];

export const BIN_STATUS_OPTIONS: SelectOption<BinStatusKey>[] = [
  { value: 'allow', label: 'Allow' },
  { value: 'block', label: 'Block' },
  { value: 'inactive', label: 'Inactive' },
];

export const BIN_CARD_TYPE_OPTIONS: SelectOption[] = [
  { value: 'POINT', label: 'POINT' },
  { value: 'CASH', label: 'CASH' },
];

export const BIN_TYPE_OPTIONS: SelectOption[] = [
  { value: 'Credit', label: 'Credit' },
  { value: 'Debit', label: 'Debit' },
];

/** Card schemes: the stored value is the scheme's display name. */
export const BIN_SCHEME_OPTIONS: SelectOption[] = CARD_NETWORK_OPTIONS.map((option) => ({
  value: option.label,
  label: option.label,
}));

const STATUS_FILTER: Record<BinStatusLabel, BinStatusFilter> = {
  Allow: 'active',
  Block: 'blocked',
  Inactive: 'inactive',
};

export const BIN_STATUS_TONES: Partial<Record<string, BadgeTone>> = {
  Allow: 'success',
  Block: 'navy',
  Inactive: 'warning',
};

export const BIN_COLUMNS: PfTableColumn<BinRuleRow>[] = [
  { key: 'merchantName', label: 'Merchant' },
  { key: 'from', label: 'From', mono: true },
  { key: 'to', label: 'To', mono: true },
  { key: 'cardType', label: 'Card type', hideOn: 'mobile' },
  { key: 'scheme', label: 'Scheme', hideOn: 'tablet' },
  { key: 'type', label: 'Type', hideOn: 'tablet' },
  { key: 'status', label: 'Status', type: 'badge', badgeMapping: BIN_STATUS_TONES },
  { key: 'description', label: 'Description', hideOn: 'tablet' },
];

export const BIN_ACTIONS_COLUMN: PfTableColumn<BinRuleRow> = { key: 'actions', label: '', type: 'action', align: 'right' };

// ── Bulk CSV format ────────────────────────────────────────────────────────

export const BULK_CSV_HEADERS = ['From Card', 'To Card', 'Status', 'Card Type', 'Scheme', 'Type', 'Description'] as const;
const BULK_REQUIRED_HEADERS = ['From Card', 'To Card', 'Status'];
const BULK_SAMPLE_ROW = ['123456', '123500', 'Allow', 'POINT', BIN_SCHEME_OPTIONS[0]?.value ?? '', 'Credit', 'Sample BIN range'];

/** Format reference shown under the bulk upload: header, accepted values and an example. */
export const BULK_FORMAT_REFERENCE: { header: string; required: boolean; format: string; example: string }[] = [
  { header: 'From Card', required: true, format: '6 to 12 digits', example: '123456' },
  { header: 'To Card', required: true, format: '6 to 12 digits', example: '123500' },
  { header: 'Status', required: true, format: 'Allow, Block, Inactive', example: 'Allow' },
  { header: 'Card Type', required: false, format: BIN_CARD_TYPE_OPTIONS.map((o) => o.label).join(', '), example: 'POINT' },
  { header: 'Scheme', required: false, format: `${BIN_SCHEME_OPTIONS.map((o) => o.label).join(', ')}, etc`, example: BULK_SAMPLE_ROW[4] },
  { header: 'Type', required: false, format: 'Credit, Debit, etc', example: 'Credit' },
  { header: 'Description', required: false, format: 'Any text (optional)', example: 'Allowed BIN' },
];

// ── Pure helpers ───────────────────────────────────────────────────────────

/** Display status of a stored rule (true / 'active' / 'Allow' = Allow, 'inactive' = Inactive, else Block). */
export function statusLabel(status: unknown): BinStatusLabel {
  if (status === 'inactive' || status === 'Inactive') return 'Inactive';
  if (status === true || status === 'active' || status === 'Allow') return 'Allow';
  return 'Block';
}

export function statusKey(status: unknown): BinStatusKey {
  const label = statusLabel(status);
  return label === 'Allow' ? 'allow' : label === 'Inactive' ? 'inactive' : 'block';
}

export function storedStatus(key: BinStatusKey): BinStoredStatus {
  return key === 'inactive' ? 'inactive' : key === 'allow';
}

/** Message for a From / To Card value, '' when valid. */
export function binFieldError(value: string | null | undefined, label: string): string {
  const text = String(value ?? '').trim();
  if (!text) return `${label} is required`;
  if (!/^\d+$/.test(text)) return `${label} must contain only numbers`;
  if (text.length < BIN_MIN_LENGTH || text.length > BIN_MAX_LENGTH) return `BIN must be ${BIN_MIN_LENGTH} to ${BIN_MAX_LENGTH} digits`;
  if (text.startsWith('0')) return `${label} cannot start with 0`;
  return '';
}

/**
 * First conflict of the span `from`-`to` with the BINs already configured for the merchant, or ''.
 * A rule being edited (matched by its original 'from') never conflicts with itself.
 */
export function findBinOverlapError(
  from: string,
  to: string,
  existing: readonly BinRange[],
  originalFrom: string | null,
): string {
  const start = Number(from);
  const end = Number(to);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return '';
  for (const item of existing) {
    if (originalFrom !== null && String(item.from) === originalFrom) continue;
    const itemFrom = Number(item.from);
    const itemTo = Number(item.to);
    if (!Number.isFinite(itemFrom) || !Number.isFinite(itemTo)) continue;
    if (binSpansOverlap(start, end, itemFrom, itemTo)) {
      return itemFrom === itemTo ? BIN_OVERLAP_SINGLE_ERROR : BIN_OVERLAP_RANGE_ERROR;
    }
  }
  return '';
}

/** Client-side BIN search on the rows of the current page (From or To contains the term). */
export function searchRows(rows: readonly BinRuleRow[], term: string): BinRuleRow[] {
  const needle = term.trim().toLowerCase();
  if (!needle) return [...rows];
  return rows.filter((row) => row.from.toLowerCase().includes(needle) || row.to.toLowerCase().includes(needle));
}

export function rangeFromForm(value: BinRuleFormValue): BinRange {
  return {
    from: value.from.trim(),
    to: value.to.trim(),
    status: storedStatus(value.status),
    cardType: value.cardType || null,
    scheme: value.scheme || null,
    type: value.type || null,
    description: value.description.trim(),
  };
}

/** Thrown when the rule conflicts with a BIN already configured; the message is shown in the form. */
export class BinRuleConflictError extends Error {}

/** Text cell of a CSV line, honouring quotes and doubled quotes. */
export function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"') {
      if (quoted && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        quoted = !quoted;
      }
    } else if (char === ',' && !quoted) {
      cells.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }
  cells.push(current.trim());
  return cells;
}

function validateCsvRow(row: Record<string, string>): string {
  const from = (row['From Card'] ?? '').trim();
  const to = (row['To Card'] ?? '').trim();
  const status = (row['Status'] ?? '').trim().toLowerCase();
  if (!from) return 'From Card is required';
  if (!to) return 'To Card is required';
  if (!status) return 'Status is required';
  const statuses = ['allow', 'block', 'inactive'];
  if (!statuses.includes(status)) return `Status must be one of: ${statuses.join(', ')}`;
  if (!/^\d+$/.test(from)) return 'From Card must contain only numbers';
  if (!/^\d+$/.test(to)) return 'To Card must contain only numbers';
  if (from.startsWith('0') || to.startsWith('0')) return 'From and To Card cannot start with 0';
  if (from.length < BIN_MIN_LENGTH || from.length > BIN_MAX_LENGTH || from.length !== to.length) {
    return `From and To Card must be ${BIN_MIN_LENGTH} to ${BIN_MAX_LENGTH} digits each`;
  }
  if (Number(from) > Number(to)) return 'From Card must be less than or equal to To Card';
  return '';
}

function csvRowToBin(row: Record<string, string>): BulkBinRow {
  const status = (row['Status'] ?? '').trim().toLowerCase();
  return {
    from: (row['From Card'] ?? '').trim(),
    to: (row['To Card'] ?? '').trim(),
    status: status === 'inactive' ? 'inactive' : status === 'allow',
    cardType: (row['Card Type'] ?? '').trim() || null,
    scheme: (row['Scheme'] ?? '').trim() || null,
    type: (row['Type'] ?? '').trim() || null,
    description: (row['Description'] ?? '').trim(),
  };
}

/**
 * Parses the bulk CSV. Throws an Error with the message to show when the file cannot be used
 * (no data, missing headers, no valid row); otherwise returns the valid rows and the messages of
 * the rejected ones (`Row N: ...`, N counting the header as row 1).
 */
export function parseBinCsv(text: string): ParsedBinCsv {
  const lines = text
    .replace(/^﻿/, '')
    .split(/\r?\n/)
    .filter((line) => line.trim());
  if (lines.length < 2) {
    throw new Error('CSV file must contain header and at least one data row');
  }
  const headers = parseCsvLine(lines[0]);
  const missing = BULK_REQUIRED_HEADERS.filter((header) => !headers.includes(header));
  if (missing.length) {
    throw new Error(`Missing required headers: ${missing.join(', ')}`);
  }
  const bins: BulkBinRow[] = [];
  const errors: string[] = [];
  for (let i = 1; i < lines.length; i++) {
    const values = parseCsvLine(lines[i]);
    const row: Record<string, string> = {};
    headers.forEach((header, index) => (row[header] = values[index] ?? ''));
    const error = validateCsvRow(row);
    if (error) {
      errors.push(`Row ${i + 1}: ${error}`);
    } else {
      bins.push(csvRowToBin(row));
    }
  }
  if (!bins.length) {
    throw new Error(`No valid rows found in CSV. Errors: ${errors.join('; ')}`);
  }
  return { bins, errors };
}

export function bulkTemplateCsv(): string {
  return toCsv([BULK_SAMPLE_ROW], BULK_CSV_HEADERS.map((label, index) => ({ key: String(index), label, format: (row: string[]) => row[index] })));
}

/** Results file of a bulk upload: every uploaded row with Inserted and Remark. */
export function bulkResultsCsv(bins: readonly BulkBinRow[], result: BulkBinResult | null | undefined): string {
  const rows = bins.map((bin, index) => {
    const detail = result?.resultDetails?.[index];
    const inserted = detail?.inserted !== false;
    return { ...bin, inserted: inserted ? 'Successful' : 'Unsuccessful', remark: inserted ? '' : detail?.error ?? '' };
  });
  type ResultRow = (typeof rows)[number];
  const columns: CsvColumn<ResultRow>[] = [
    { key: 'from', label: 'From Card' },
    { key: 'to', label: 'To Card' },
    { key: 'status', label: 'Status', format: (row) => statusLabel(row.status) },
    { key: 'cardType', label: 'Card Type' },
    { key: 'scheme', label: 'Scheme' },
    { key: 'type', label: 'Type' },
    { key: 'description', label: 'Description' },
    { key: 'inserted', label: 'Inserted' },
    { key: 'remark', label: 'Remark' },
  ];
  return toCsv(rows, columns);
}

export function bulkResultsFileName(now = new Date()): string {
  return `bulk-bin-upload-results-${now.toISOString().replace(/[:.]/g, '-').slice(0, -5)}.csv`;
}

const BULK_UPLOAD_ERROR = 'Failed to upload BINs';

/** Bulk upload refused by the API, with the issues it listed per row (may be empty). */
export class BulkUploadError extends Error {
  constructor(
    message: string,
    readonly details: string[],
  ) {
    super(message);
    this.name = 'BulkUploadError';
  }
}

/** Issue list of an API answer: strings kept, objects shown by their message (or as JSON). */
function toStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item: unknown) => {
    if (typeof item === 'string') return item;
    if (typeof item === 'object' && item !== null && 'message' in item && typeof item.message === 'string') {
      return item.message;
    }
    return JSON.stringify(item);
  });
}

/** Fails the stream when the API answered `status: false`. */
function ensureOk<T>(response: ApiResponse<T>, fallback: string): ApiResponse<T> {
  if (response.status === false) {
    throw new Error(response.message || fallback);
  }
  return response;
}

@Injectable({ providedIn: 'root' })
export class BinConfigService {
  private readonly api = inject(ApiService);

  // ── List ────────────────────────────────────────────────────────────────

  listBody(filters: BinConfigFilters, page: number, limit: number): BinRuleListRequest {
    const query: BinRuleListFilters = {};
    if (filters.merchantId) query.merchant_id = filters.merchantId;
    if (filters.status) query.status = STATUS_FILTER[filters.status];
    if (filters.cardType) query.card_type = filters.cardType;
    return { page, pagesize: limit, sortby: 'createdAt', sortdirection: -1, filters: query };
  }

  list(
    filters: BinConfigFilters,
    page: number,
    limit: number,
  ): Observable<{ rows: BinRuleRow[]; pagination: Pagination | null }> {
    return this.api.post<BinRuleListData>(LIST_ENDPOINT, this.listBody(filters, page, limit), QUIET).pipe(
      map((response) => {
        const items = response.data?.items ?? [];
        const block = response.data?.pagination;
        const totalItems = block?.totalItems ?? response.pagination?.totalItems ?? items.length;
        const pagination: Pagination | null = totalItems
          ? {
              currentPage: block?.page ?? page,
              limit: block?.pagesize ?? limit,
              totalItems,
              totalPages: block?.totalPages ?? Math.max(1, Math.ceil(totalItems / limit)),
            }
          : null;
        return { rows: items.map((record, index) => this.toRow(record, index)), pagination };
      }),
    );
  }

  toRow(record: BinRuleRecord, index: number): BinRuleRow {
    const name = record.merchant_name
      ? record.merchant_mid
        ? `${record.merchant_name} (${record.merchant_mid})`
        : record.merchant_name
      : 'N/A';
    const from = String(record.from ?? '');
    const to = String(record.to ?? '');
    return {
      id: `${record.merchant_id}-${from}-${to}-${index}`,
      merchantId: String(record.merchant_id ?? ''),
      merchantName: name,
      from,
      to,
      cardType: record.cardType || '',
      scheme: record.scheme || '',
      type: record.type || '',
      status: statusLabel(record.status),
      description: record.description || '',
    };
  }

  // ── Add / edit / delete (read the merchant's ranges, change them, save) ─

  monitoring(merchantId: string): Observable<MerchantVelocityData> {
    return this.api
      .get<MerchantVelocityData>(`${MONITORING_ENDPOINT}/${encodeURIComponent(merchantId)}`, undefined, QUIET)
      .pipe(
        map((response) => response.data ?? {}),
        // A pending endpoint stays recognisable; any other failure reads as the reference message.
        catchError((error: unknown) =>
          throwError(() => (isApiPending(error) ? error : new Error(MERCHANT_FETCH_ERROR))),
        ),
      );
  }

  /** Adds a rule. Fails with BinRuleConflictError when the BIN is already configured for the merchant. */
  addRule(value: BinRuleFormValue): Observable<string> {
    const merchantId = value.merchantId ?? '';
    const range = rangeFromForm(value);
    return this.monitoring(merchantId).pipe(
      switchMap((data) => {
        const monitoring: MerchantMonitoring = { ...(data.monitoring ?? {}) };
        const ranges = [...(monitoring.restrictbinrange ?? [])];
        const conflict =
          data.use_new_bin_config === true
            ? findBinOverlapError(range.from, range.to, ranges, null)
            : ranges.some((item) => String(item.from) === range.from)
              ? BIN_DUPLICATE_FROM_ERROR
              : '';
        if (conflict) {
          return throwError(() => new BinRuleConflictError(conflict));
        }
        monitoring.restrictbinrange = [...ranges, range];
        return this.save({ model: 'merchant', data: { _id: merchantId, monitoring, updatedata: range } }, 'Error adding BIN rule');
      }),
      map((message) => message || 'BIN rule added successfully'),
    );
  }

  /** Replaces the rule whose 'from' was `originalFrom` (appends it when it is gone). */
  updateRule(merchantId: string, originalFrom: string, value: BinRuleFormValue): Observable<string> {
    const range = rangeFromForm(value);
    return this.monitoring(merchantId).pipe(
      switchMap((data) => {
        const monitoring: MerchantMonitoring = { ...(data.monitoring ?? {}) };
        const ranges = [...(monitoring.restrictbinrange ?? [])];
        if (data.use_new_bin_config === true) {
          const conflict = findBinOverlapError(range.from, range.to, ranges, originalFrom);
          if (conflict) {
            return throwError(() => new BinRuleConflictError(conflict));
          }
        }
        const index = ranges.findIndex((item) => String(item.from) === originalFrom);
        if (index >= 0) {
          ranges[index] = range;
        } else {
          ranges.push(range);
        }
        monitoring.restrictbinrange = ranges;
        return this.save({ model: 'merchant', data: { _id: merchantId, monitoring, updatedata: range } }, 'Error updating BIN rule');
      }),
      map((message) => message || 'BIN rule updated successfully'),
    );
  }

  /** Removes the rule matching the row's From and To. */
  deleteRule(row: BinRuleRow): Observable<string> {
    return this.monitoring(row.merchantId).pipe(
      switchMap((data) => {
        const monitoring: MerchantMonitoring = { ...(data.monitoring ?? {}) };
        monitoring.restrictbinrange = (monitoring.restrictbinrange ?? []).filter(
          (item) => !(String(item.from) === row.from && String(item.to) === row.to),
        );
        return this.save(
          { model: 'merchant', data: { _id: row.merchantId, monitoring }, deleteBinData: { digits: row.from, digitsTo: row.to } },
          'Error deleting BIN rule',
        );
      }),
      map((message) => message || 'BIN rule deleted successfully'),
    );
  }

  private save(body: BinRuleSaveRequest, fallback: string): Observable<string> {
    return this.api.post<unknown>(SAVE_ENDPOINT, body, QUIET).pipe(
      map((response) => {
        ensureOk(response, fallback);
        return '';
      }),
    );
  }

  // ── Bulk upload ─────────────────────────────────────────────────────────

  /**
   * Fails with BulkUploadError (message plus the per-row issues the API listed) when the API
   * answers `status: false` or an error carrying `errors`; a pending endpoint stays an ApiError.
   */
  bulkCreate(merchantId: string, bins: BulkBinRow[]): Observable<BulkBinResult> {
    return this.api.post<BulkBinResult>(BULK_ENDPOINT, { merchant_id: merchantId, bins }, QUIET).pipe(
      map((response) => {
        if (response.status === false) {
          throw new BulkUploadError(response.message || BULK_UPLOAD_ERROR, toStringList(response.data?.errors));
        }
        return response.data ?? {};
      }),
      catchError((error: unknown) => {
        if (error instanceof ApiError && !isApiPending(error)) {
          return throwError(() => new BulkUploadError(error.message || BULK_UPLOAD_ERROR, toStringList(error.details?.['errors'])));
        }
        return throwError(() => error);
      }),
    );
  }
}
