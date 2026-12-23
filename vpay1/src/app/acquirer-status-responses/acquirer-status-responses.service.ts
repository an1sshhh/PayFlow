import { Injectable, inject } from '@angular/core';
import { Observable, map } from 'rxjs';

import { PfListItem, PfTableAction, PfTableColumn } from '../shared/components';
import { ApiResponse, Pagination, SelectOption } from '../shared/models';
import { ApiService } from '../shared/services/api.service';
import {
  downloadFile,
  formatDateTime,
  formatDisplayDateTimeSeconds,
  presetRangeValues,
  toCsv,
} from '../shared/utils';
import { downloadPdfTable } from './acquirer-status-responses-export.util';
import {
  StatusAdvancedChip,
  StatusAdvancedFilters,
  StatusAdvancedKey,
  StatusApplied,
  StatusDatePreset,
  StatusDeleteMatchingBody,
  StatusExportBody,
  StatusExportResult,
  StatusFilterBody,
  StatusListBody,
  StatusResponse,
  StatusResponseDeleteData,
  StatusResponseExportData,
  StatusResponseListData,
  StatusResponseOptions,
  StatusResponseRow,
  StatusResponseView,
  StatusSelectKey,
} from './acquirer-status-responses.models';

const API = 'acquirer-status-responses';

/** Planned endpoints: the page renders its own errors. */
const QUIET = { skipErrorToast: true } as const;

/** Title of the PDF export. */
export const PAGE_LABEL = 'Acquirer Status Responses';
/** Page title (sentence case). */
export const PAGE_TITLE = 'Acquirer status responses';
export const STATUS_PAGE_SIZE = 10;
const DATE_FORMAT = 'yyyy-MM-dd HH:mm:ss';
const DATE_FORMAT_MS = 'yyyy-MM-dd HH:mm:ss.SSS';

export const ADVANCED_LABELS: Record<StatusAdvancedKey, string> = {
  trans_id: 'Transaction ID',
  merchant_order_token: 'Merchant order token',
};

export const ADVANCED_PLACEHOLDERS: Record<StatusAdvancedKey, string> = {
  trans_id: 'Enter transaction ID',
  merchant_order_token: 'Enter order token',
};

export const ADVANCED_KEYS = Object.keys(ADVANCED_LABELS) as StatusAdvancedKey[];

export const DATE_PRESET_CHIPS: { key: StatusDatePreset; label: string }[] = [
  { key: 'all', label: 'All time' },
  { key: 'today', label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: 'weekly', label: 'Weekly' },
  { key: 'thisMonth', label: 'This month' },
  { key: 'lastMonth', label: 'Last month' },
  { key: 'custom', label: 'Custom' },
];

interface ExportColumn {
  label: string;
  value: (row: StatusResponse) => string;
  /** Left out of the PDF (the raw response is in the CSV only). */
  csvOnly?: boolean;
}

const EXPORT_COLUMNS: ExportColumn[] = [
  { label: 'Created At', value: (r) => formatDateTime(r.created_at, DATE_FORMAT_MS, '') },
  { label: 'Transaction ID', value: (r) => r.trans_id ?? '' },
  { label: 'Merchant Order Token', value: (r) => r.merchant_order_token ?? '' },
  { label: 'Merchant', value: (r) => r.merchant_name ?? '' },
  { label: 'MID', value: (r) => r.mid ?? '' },
  { label: 'Acquirer', value: (r) => r.acquirer_name ?? '' },
  { label: 'Acquirer Code', value: (r) => r.acquirer_code ?? '' },
  { label: 'Raw Response', value: (r) => r.raw_response ?? '', csvOnly: true },
];

/** MID and acquirer code show as a second line; the raw response only in the View popup. */
export const STATUS_COLUMNS: PfTableColumn<StatusResponseRow>[] = [
  { key: 'select', label: '', width: '44px' },
  { key: 'created_at', label: 'Created at', type: 'date', dateFormat: 'precise', emptyText: 'NA' },
  { key: 'trans_id', label: 'Transaction ID', mono: true, copyable: true },
  { key: 'merchant_order_token', label: 'Merchant order token', mono: true, hideOn: 'tablet' },
  { key: 'merchant_display', label: 'Merchant', subKey: 'mid_display', subMono: true, hideOn: 'mobile' },
  { key: 'acquirer_display', label: 'Acquirer', subKey: 'acquirer_code' },
];

export const STATUS_ROW_ACTIONS: PfTableAction<StatusResponseRow>[] = [
  { id: 'view', label: 'View', icon: 'eye' },
];

export const emptyAdvanced = (): StatusAdvancedFilters => ({ trans_id: '', merchant_order_token: '' });

export interface StatusFilterOptions {
  mid: SelectOption[];
  acquirer_id: SelectOption[];
}

export interface StatusDraft {
  from: string;
  to: string;
  selected: Record<StatusSelectKey, string[]>;
  search: string;
  advanced: StatusAdvancedFilters;
}

@Injectable({ providedIn: 'root' })
export class AcquirerStatusResponsesService {
  private readonly api = inject(ApiService);

  // ── Data ────────────────────────────────────────────────────────────────

  options(): Observable<StatusFilterOptions> {
    return this.api.get<StatusResponseOptions>(`${API}/options`, undefined, QUIET).pipe(
      map((response) => ({
        mid: (response.data?.merchants ?? []).map((m) => ({
          value: m.mid,
          label: m.name ? `${m.name} (${m.mid})` : m.mid,
        })),
        acquirer_id: (response.data?.acquirers ?? []).map((a) => ({
          value: a.id,
          label: a.name || a.id,
        })),
      })),
    );
  }

  list(
    applied: StatusApplied,
    page: number,
    limit: number,
  ): Observable<{ rows: StatusResponseRow[]; pagination: Pagination | null; asOf: string | null }> {
    const body: StatusListBody = { ...applied, sortdirection: -1, page, pagesize: limit };
    return this.api.post<StatusResponseListData>(`${API}/list`, body, QUIET).pipe(
      map((response) => ({
        rows: (response.data?.items ?? []).map((item) => this.toRow(item)),
        pagination: listPagination(response, page, limit),
        asOf: response.data?.asOf ?? null,
      })),
    );
  }

  /** One record with the raw response in full, ready for the View popup. */
  get(id: string): Observable<StatusResponseView | null> {
    return this.api.post<StatusResponse | null>(`${API}/get`, { id }, QUIET).pipe(
      map((response) => {
        const record = response.data;
        if (!record || !record._id) {
          return null;
        }
        return {
          record,
          createdAt: formatDisplayDateTimeSeconds(record.created_at, 'NA'),
          merchant:
            `${record.merchant_name || 'NA'}${record.mid ? ` (${record.mid})` : ''}`,
          acquirer:
            `${record.acquirer_name || record.acquirer_id || 'NA'}` +
            (record.acquirer_code ? ` (${record.acquirer_code})` : ''),
          rawResponse: prettyJson(record.raw_response ?? ''),
        };
      }),
    );
  }

  viewItems(view: StatusResponseView): PfListItem[] {
    const record = view.record;
    return [
      { label: 'Created at', value: view.createdAt },
      { label: 'Transaction ID', value: record.trans_id || 'NA', type: 'code', copyable: !!record.trans_id },
      {
        label: 'Merchant order token',
        value: record.merchant_order_token || 'NA',
        type: 'code',
        copyable: !!record.merchant_order_token,
        fullWidth: true,
      },
      { label: 'Merchant', value: view.merchant },
      { label: 'Acquirer', value: view.acquirer },
    ];
  }

  exportRows(applied: StatusApplied): Observable<StatusExportResult> {
    const body: StatusExportBody = { ...applied, sortdirection: -1 };
    return this.api.post<StatusResponseExportData>(`${API}/export`, body, QUIET).pipe(
      map((response) => {
        const rows = response.data?.items ?? [];
        return {
          rows,
          truncated: response.data?.truncated === true,
          limit: response.data?.limit ?? rows.length,
          totalItems: response.data?.totalItems ?? rows.length,
        };
      }),
    );
  }

  deleteIds(ids: readonly string[]): Observable<ApiResponse<StatusResponseDeleteData>> {
    return this.api.post<StatusResponseDeleteData>(`${API}/delete`, { ids }, QUIET);
  }

  /** Every record matching the applied filters (all pages), never newer than `asOf`. */
  deleteMatching(
    applied: StatusApplied,
    asOf: string,
  ): Observable<ApiResponse<StatusResponseDeleteData>> {
    const body: StatusDeleteMatchingBody = { ...applied, as_of: asOf };
    return this.api.post<StatusResponseDeleteData>(`${API}/delete-matching`, body, QUIET);
  }

  toRow(r: StatusResponse): StatusResponseRow {
    return {
      id: r._id,
      created_at: r.created_at ?? null,
      trans_id: r.trans_id || 'NA',
      merchant_order_token: r.merchant_order_token || 'NA',
      merchant_display: r.merchant_name || r.mid || 'NA',
      mid_display: r.merchant_name ? (r.mid ?? '') : '',
      acquirer_display: r.acquirer_name || r.acquirer_id || 'NA',
      acquirer_code: r.acquirer_code ?? '',
    };
  }

  // ── Filters ─────────────────────────────────────────────────────────────

  presetDates(preset: StatusDatePreset): { from: string; to: string } | null {
    if (preset === 'custom') {
      return null;
    }
    if (preset === 'all') {
      return { from: '', to: '' };
    }
    return presetRangeValues(preset);
  }

  validateRange(from: string, to: string): string | null {
    return from && to && from > to ? 'The from date must be on or before the to date.' : null;
  }

  /**
   * The date range is the start / end of the picked days in the user's own time zone, so it
   * matches the Created At times the table shows.
   */
  buildApplied(draft: StatusDraft): StatusApplied {
    const filters: StatusFilterBody = {};
    for (const key of Object.keys(draft.selected) as StatusSelectKey[]) {
      const ids = draft.selected[key].map(String).filter(Boolean);
      if (ids.length) {
        filters[key] = ids;
      }
    }
    for (const key of ADVANCED_KEYS) {
      const value = draft.advanced[key].trim();
      if (value) {
        filters[key] = value;
      }
    }
    const from = dayBound(draft.from, false);
    const to = dayBound(draft.to, true);
    if (from) {
      filters.from_date = from;
    }
    if (to) {
      filters.to_date = to;
    }
    return { filters, search: draft.search.trim() };
  }

  withoutAdvanced(applied: StatusApplied, key: StatusAdvancedKey): StatusApplied {
    const filters: StatusFilterBody = { ...applied.filters };
    delete filters[key];
    return { ...applied, filters };
  }

  isFiltered(applied: StatusApplied): boolean {
    return Object.keys(applied.filters).length > 0 || !!applied.search;
  }

  advancedChips(applied: StatusAdvancedFilters): StatusAdvancedChip[] {
    return ADVANCED_KEYS.map((key) => ({
      key,
      label: ADVANCED_LABELS[key],
      value: applied[key].trim(),
    })).filter((chip) => chip.value);
  }

  // ── Export ──────────────────────────────────────────────────────────────

  downloadCsv(rows: readonly StatusResponse[]): void {
    const csv = toCsv(
      rows,
      EXPORT_COLUMNS.map((column, index) => ({
        key: String(index),
        label: column.label,
        format: column.value,
      })),
    );
    downloadFile(fileName('csv'), csv);
  }

  async downloadPdf(rows: readonly StatusResponse[], applied: StatusApplied): Promise<void> {
    const columns = EXPORT_COLUMNS.filter((column) => !column.csvOnly);
    const preamble: string[] = [];
    const { from_date, to_date } = applied.filters;
    if (from_date || to_date) {
      const day = (iso?: string): string => (iso ? formatDateTime(iso, 'yyyy-MM-dd') : '*');
      preamble.push(`Date Range: ${day(from_date)} - ${day(to_date)}`);
    }
    preamble.push(`Generated: ${formatDateTime(new Date(), DATE_FORMAT)}`);
    preamble.push(`Total Records: ${rows.length} (Raw Response is in the CSV export)`);
    await downloadPdfTable({
      title: PAGE_LABEL,
      preamble,
      headers: columns.map((column) => column.label),
      rows: rows.map((row) => columns.map((column) => column.value(row))),
      fileName: fileName('pdf'),
      format: 'a4',
      fontSize: 7,
    });
  }
}

// ── Helpers ────────────────────────────────────────────────────────────────

/** Start / end of a 'YYYY-MM-DD' day in the browser's time zone as ISO, or ''. */
function dayBound(value: string, endOfDay: boolean): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) {
    return '';
  }
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (endOfDay) {
    date.setHours(23, 59, 59, 999);
  }
  return date.toISOString();
}

/** Indents JSON text for reading; anything that is not JSON is shown as it is. */
function prettyJson(text: string): string {
  if (!text) {
    return '';
  }
  try {
    return JSON.stringify(JSON.parse(text) as unknown, null, 2);
  } catch {
    return text;
  }
}

function fileName(extension: string): string {
  return `acquirer_status_responses_${formatDateTime(new Date(), 'yyyyMMdd_HHmmss')}.${extension}`;
}

function listPagination(
  response: ApiResponse<StatusResponseListData>,
  page: number,
  limit: number,
): Pagination | null {
  if (response.pagination) {
    return response.pagination;
  }
  const total = response.data?.pagination?.totalItems;
  if (typeof total !== 'number') {
    return null;
  }
  return {
    currentPage: page,
    limit,
    totalItems: total,
    totalPages: Math.max(1, Math.ceil(total / limit)),
  };
}
