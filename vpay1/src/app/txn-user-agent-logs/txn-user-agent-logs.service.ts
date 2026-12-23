import { Injectable, inject } from '@angular/core';
import { Observable, map } from 'rxjs';

import { PfTableColumn } from '../shared/components';
import { ApiResponse, Pagination, SelectOption } from '../shared/models';
import { ApiService } from '../shared/services/api.service';
import { downloadFile, formatDateTime, presetRangeValues, toCsv } from '../shared/utils';
import { downloadPdfTable } from './txn-user-agent-logs-export.util';
import {
  TxnUaAdvancedChip,
  TxnUaAdvancedFilters,
  TxnUaAdvancedKey,
  TxnUaApplied,
  TxnUaDatePreset,
  TxnUaDeleteData,
  TxnUaDeleteMatchingBody,
  TxnUaExportBody,
  TxnUaExportData,
  TxnUaExportResult,
  TxnUaFilterBody,
  TxnUaListBody,
  TxnUaListData,
  TxnUaLog,
  TxnUaOptions,
  TxnUaRow,
  TxnUaSelectKey,
} from './txn-user-agent-logs.models';

const API = 'txn-user-agent-logs';

/** Planned endpoints: the page renders its own errors. */
const QUIET = { skipErrorToast: true } as const;

/** Title of the PDF export. */
export const PAGE_LABEL = 'User-Agent Logs';
/** Page title (sentence case). */
export const PAGE_TITLE = 'User-agent logs';
export const UA_PAGE_SIZE = 10;
const DATE_FORMAT = 'yyyy-MM-dd HH:mm:ss';

const TYPE_LABELS: Record<string, string> = {
  intent: 'Intent',
  refund: 'Refund',
  status_check: 'Status check',
};

export const ADVANCED_LABELS: Record<TxnUaAdvancedKey, string> = {
  trans_id: 'Transaction ID',
  merchant_order_token: 'Merchant order token',
  ip_address: 'IP address',
  x_client_ip_address: 'X-Client IP',
  client_name: 'Client',
  client_version: 'Client version',
};

export const ADVANCED_PLACEHOLDERS: Record<TxnUaAdvancedKey, string> = {
  trans_id: 'Enter transaction ID',
  merchant_order_token: 'Enter order token',
  ip_address: 'Enter IP address',
  x_client_ip_address: 'Enter X-Client IP address',
  client_name: 'e.g. axios, Java',
  client_version: 'e.g. 1.20.0',
};

export const ADVANCED_KEYS = Object.keys(ADVANCED_LABELS) as TxnUaAdvancedKey[];

export const DATE_PRESET_CHIPS: { key: TxnUaDatePreset; label: string }[] = [
  { key: 'all', label: 'All time' },
  { key: 'today', label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: 'weekly', label: 'Weekly' },
  { key: 'thisMonth', label: 'This month' },
  { key: 'lastMonth', label: 'Last month' },
  { key: 'custom', label: 'Custom' },
];

/** Export columns in order: header + value. Shared by CSV and PDF. */
const EXPORT_COLUMNS: { label: string; value: (row: TxnUaLog) => string }[] = [
  { label: 'Transaction ID', value: (r) => r.trans_id ?? '' },
  { label: 'Type', value: (r) => typeLabel(r.type, '') },
  { label: 'Merchant', value: (r) => r.merchant_name ?? '' },
  { label: 'MID', value: (r) => r.mid ?? '' },
  { label: 'Merchant Order Token', value: (r) => r.merchant_order_token ?? '' },
  { label: 'IP Address', value: (r) => r.ip_address ?? '' },
  { label: 'X-Client IP', value: (r) => r.x_client_ip_address ?? '' },
  { label: 'Created At', value: (r) => formatDateTime(r.created_at, DATE_FORMAT, '') },
  { label: 'Client', value: (r) => r.client_name ?? '' },
  { label: 'Client Version', value: (r) => r.client_version ?? '' },
  { label: 'Client Type', value: (r) => r.client_type ?? '' },
  { label: 'Device Type', value: (r) => r.device_type ?? '' },
];

/** MID and client type show as a second line to keep the table narrow. */
export const UA_COLUMNS: PfTableColumn<TxnUaRow>[] = [
  { key: 'select', label: '', width: '44px' },
  { key: 'trans_id', label: 'Transaction ID', mono: true, copyable: true },
  {
    key: 'type_label',
    label: 'Type',
    type: 'badge',
    badgeMapping: { Intent: 'primary', Refund: 'warning', 'Status check': 'neutral' },
  },
  { key: 'merchant_display', label: 'Merchant', subKey: 'mid_display', subMono: true },
  { key: 'merchant_order_token', label: 'Order token', mono: true, hideOn: 'tablet' },
  { key: 'ip_address', label: 'IP address', mono: true, hideOn: 'mobile' },
  { key: 'x_client_ip_address', label: 'X-Client IP', mono: true, hideOn: 'tablet' },
  { key: 'created_at', label: 'Created at', type: 'date', dateFormat: 'precise', emptyText: 'NA' },
  { key: 'client_display', label: 'Client', subKey: 'client_type', hideOn: 'mobile' },
  { key: 'device_type', label: 'Device', hideOn: 'tablet' },
];

export const emptyAdvanced = (): TxnUaAdvancedFilters => ({
  trans_id: '',
  merchant_order_token: '',
  ip_address: '',
  x_client_ip_address: '',
  client_name: '',
  client_version: '',
});

export const emptySelected = (): Record<TxnUaSelectKey, string[]> => ({
  type: [],
  mid: [],
  client_type: [],
  device_type: [],
});

export interface TxnUaFilterOptions {
  type: SelectOption[];
  mid: SelectOption[];
  client_type: SelectOption[];
  device_type: SelectOption[];
}

export interface TxnUaDraft {
  from: string;
  to: string;
  selected: Record<TxnUaSelectKey, string[]>;
  search: string;
  advanced: TxnUaAdvancedFilters;
}

@Injectable({ providedIn: 'root' })
export class TxnUserAgentLogsService {
  private readonly api = inject(ApiService);

  // ── Data ────────────────────────────────────────────────────────────────

  options(): Observable<TxnUaFilterOptions> {
    return this.api.get<TxnUaOptions>(`${API}/options`, undefined, QUIET).pipe(
      map((response) => {
        const data = response.data ?? {};
        const plain = (values: string[] | undefined, label = (v: string) => v): SelectOption[] =>
          (values ?? []).filter(Boolean).map((value) => ({ value, label: label(value) }));
        return {
          type: plain(data.types, (v) => typeLabel(v, v)),
          client_type: plain(data.client_types),
          device_type: plain(data.device_types),
          mid: (data.merchants ?? []).map((m) => ({
            value: m.mid,
            label: m.name ? `${m.name} (${m.mid})` : m.mid,
          })),
        };
      }),
    );
  }

  list(
    applied: TxnUaApplied,
    page: number,
    limit: number,
  ): Observable<{ rows: TxnUaRow[]; pagination: Pagination | null; asOf: string | null }> {
    const body: TxnUaListBody = {
      ...applied,
      sortby: 'created_at',
      sortdirection: -1,
      page,
      pagesize: limit,
    };
    return this.api.post<TxnUaListData>(`${API}/list`, body, QUIET).pipe(
      map((response) => ({
        rows: (response.data?.items ?? []).map((item) => this.toRow(item)),
        pagination: listPagination(response, page, limit),
        asOf: response.data?.asOf ?? null,
      })),
    );
  }

  exportRows(applied: TxnUaApplied): Observable<TxnUaExportResult> {
    const body: TxnUaExportBody = { ...applied, sortby: 'created_at', sortdirection: -1 };
    return this.api.post<TxnUaExportData>(`${API}/export`, body, QUIET).pipe(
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

  deleteIds(ids: readonly string[]): Observable<ApiResponse<TxnUaDeleteData>> {
    return this.api.post<TxnUaDeleteData>(`${API}/delete`, { ids }, QUIET);
  }

  /** Every log matching the applied filters (all pages), never newer than `asOf`. */
  deleteMatching(applied: TxnUaApplied, asOf: string): Observable<ApiResponse<TxnUaDeleteData>> {
    const body: TxnUaDeleteMatchingBody = { ...applied, as_of: asOf };
    return this.api.post<TxnUaDeleteData>(`${API}/delete-matching`, body, QUIET);
  }

  toRow(r: TxnUaLog): TxnUaRow {
    return {
      id: r._id,
      trans_id: r.trans_id || 'NA',
      type_label: typeLabel(r.type, 'NA'),
      merchant_display: r.merchant_name || r.mid || 'NA',
      mid_display: r.merchant_name ? (r.mid ?? '') : '',
      merchant_order_token: r.merchant_order_token || 'NA',
      ip_address: r.ip_address || 'NA',
      x_client_ip_address: r.x_client_ip_address || 'NA',
      created_at: r.created_at ?? null,
      client_display: [r.client_name, r.client_version].filter(Boolean).join(' ') || 'NA',
      client_type: r.client_type ?? '',
      device_type: r.device_type || 'NA',
    };
  }

  // ── Filters ─────────────────────────────────────────────────────────────

  /** Picker values of a preset ('all' clears the range, 'custom' keeps it). */
  presetDates(preset: TxnUaDatePreset): { from: string; to: string } | null {
    if (preset === 'custom') {
      return null;
    }
    if (preset === 'all') {
      return { from: '', to: '' };
    }
    return presetRangeValues(preset);
  }

  /** Message when From is after To, else null. */
  validateRange(from: string, to: string): string | null {
    return from && to && from > to ? 'The from date must be on or before the to date.' : null;
  }

  buildApplied(draft: TxnUaDraft): TxnUaApplied {
    const filters: TxnUaFilterBody = {};
    for (const key of Object.keys(draft.selected) as TxnUaSelectKey[]) {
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
    if (draft.from) {
      filters.from_date = draft.from;
    }
    if (draft.to) {
      filters.to_date = draft.to;
    }
    return { filters, search: draft.search.trim() };
  }

  /** The applied filters without one advanced field (chip removed). */
  withoutAdvanced(applied: TxnUaApplied, key: TxnUaAdvancedKey): TxnUaApplied {
    const filters: TxnUaFilterBody = { ...applied.filters };
    delete filters[key];
    return { ...applied, filters };
  }

  isFiltered(applied: TxnUaApplied): boolean {
    return Object.keys(applied.filters).length > 0 || !!applied.search;
  }

  advancedChips(applied: TxnUaAdvancedFilters): TxnUaAdvancedChip[] {
    return ADVANCED_KEYS.map((key) => ({
      key,
      label: ADVANCED_LABELS[key],
      value: applied[key].trim(),
    })).filter((chip) => chip.value);
  }

  // ── Export ──────────────────────────────────────────────────────────────

  downloadCsv(rows: readonly TxnUaLog[]): void {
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

  async downloadPdf(rows: readonly TxnUaLog[], applied: TxnUaApplied): Promise<void> {
    const preamble: string[] = [];
    const { from_date, to_date } = applied.filters;
    if (from_date || to_date) {
      preamble.push(`Date Range: ${from_date || '*'} - ${to_date || '*'}`);
    }
    preamble.push(`Generated: ${formatDateTime(new Date(), DATE_FORMAT)}`);
    preamble.push(`Total Records: ${rows.length}`);
    await downloadPdfTable({
      title: PAGE_LABEL,
      preamble,
      headers: EXPORT_COLUMNS.map((column) => column.label),
      rows: rows.map((row) => EXPORT_COLUMNS.map((column) => column.value(row))),
      fileName: fileName('pdf'),
      format: 'a3',
      fontSize: 7.5,
    });
  }
}

// ── Helpers ────────────────────────────────────────────────────────────────

function typeLabel(type: string | undefined, fallback: string): string {
  if (!type) {
    return fallback;
  }
  return TYPE_LABELS[type] ?? type;
}

function fileName(extension: string): string {
  return `user_agent_logs_${formatDateTime(new Date(), 'yyyyMMdd_HHmmss')}.${extension}`;
}

function listPagination(
  response: ApiResponse<TxnUaListData>,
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
