import { computed, signal } from '@angular/core';
import moment from 'moment-timezone';
import { TableColumn, TableRow } from '../../ui/data';
import { ReportFieldMask, ReportFieldSpec, ReportSummaryResult, ReportTemplate } from './report-template.service';

/**
 * Turns a Report Config template into pf-table columns and rows.
 *
 * resolveCell picks the same value as resolveFieldValue in server/services/reportColumnCatalog.js (which
 * writes the Excel export). Both must give the same time and amount for the same order.
 * Fields the server catalog flags with `mask` (mobile / name) are masked here like the Transactions grid.
 */

type RawOrder = Record<string, unknown>;

const STATUS_BADGE_COLORS: Record<string, string> = {
  CREATED: 'grey', Created: 'grey',
  CAPTURED: 'green', Captured: 'green',
  FAILED: 'red', Fail: 'red', FAIL: 'red',
  INPROGRESS: 'purple', Inprogress: 'purple',
  REFUNDED: 'blue', Refunded: 'blue',
  CANCELLED: 'darkred', Cancelled: 'darkred',
  PENDING: 'purple', Pending: 'purple',
  REFUND_PENDING: 'purple', Refund_Pending: 'purple',
  PARTIAL_REFUNDED: 'purple', Partial_Refunded: 'purple',
};

const RECON_BADGE_COLORS: Record<string, string> = {
  PENDING: 'purple',
  MATCHED: 'green',
  MISMATCHED: 'red',
};

/**
 * How the report's default view is laid out. The page around the report (view.component) sets the room and
 * reads the width; the table itself is drawn by the Transactions page. Only what is on screen depends on this:
 * the exports are built by the server from the filters and the template codes.
 */
export const defaultReportView = {
  /** Pixels for the columns. Infinity shows all of them. */
  room: signal(Number.POSITIVE_INFINITY),
  /** Pixels that all columns of the default view need; 0 while another template is shown. */
  width: signal(0),
};

export interface TemplateTable {
  code: string;
  name: string;
  /** The columns on screen. `rows` always holds the values of every column. */
  readonly columns: TableColumn[];
  rows: TableRow[];
}

const isBlank = (v: unknown): boolean => v === null || v === undefined || (typeof v === 'string' && v.trim() === '');

function getPath(obj: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>(
    (acc, key) => (acc === null || acc === undefined ? undefined : (acc as Record<string, unknown>)[key]),
    obj,
  );
}

function maskValue(mask: ReportFieldMask, text: string): string {
  switch (mask) {
    case 'email': {
      const [user, domain] = text.split('@');
      return domain ? `${user.substring(0, 1)}***@${domain}` : text;
    }
    case 'mobile':
      return text.length <= 4 ? text : `${text.substring(0, 2)}${'*'.repeat(text.length - 4)}${text.substring(text.length - 2)}`;
    case 'name':
      return `${text.substring(0, 1)}***`;
    default:
      return text;
  }
}

function asText(value: unknown): string {
  // A list of plain values (e.g. several IPs) reads as "a, b" rather than JSON (same as the server).
  if (Array.isArray(value) && value.every(v => v === null || typeof v !== 'object')) {
    return value.filter(v => !isBlank(v)).join(', ');
  }
  if (typeof value === 'object' && value !== null && !('_bsontype' in value)) return JSON.stringify(value);
  return String(value);
}

/** The text shown in a cell of `order` for `field`. */
export function resolveCell(field: ReportFieldSpec, order: RawOrder): string {
  let value: unknown;
  for (const path of field.sources) {
    const candidate = getPath(order, path);
    if (!isBlank(candidate)) { value = candidate; break; }
  }
  if (value !== undefined && field.dashZero && (value === 0 || value === false)) value = undefined;
  if (value === undefined) return field.fallback;

  if (field.type === 'amount') {
    const n = Number(value);
    if (!Number.isFinite(n)) return String(value);
    return (n / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  if (field.type === 'datetime') {
    // In the browser's timezone, which for users in India is also the workbook's. The Transactions
    // list shows the stored time instead, which can be hours apart.
    const at = moment(new Date(value as string | number | Date));
    return at.isValid() ? at.format('DD MMM YYYY, HH:mm:ss') : String(value);
  }
  const text = asText(value);
  return field.mask ? maskValue(field.mask, text) : text;
}

/** What a row shows on a phone before it is opened; a template without these falls back to its first columns. */
const PHONE_FIELDS: Record<string, TableColumn['card']> = {
  trans_id: 'title', amount: 'summary', merchant_name: 'summary', created_at: 'summary',
};

function toTableColumn(col: ReportTemplate['columns'][number], index: number): TableColumn {
  const column: TableColumn = {
    key: col.key,
    label: col.label,
    width: `${col.width}px`,
    // Keep the first column in view while scrolling a wide template sideways.
    sticky: index === 0,
    ...(PHONE_FIELDS[col.key] ? { card: PHONE_FIELDS[col.key] } : {}),
  };
  if (col.field.type === 'number' || col.field.type === 'amount') column.type = 'number';
  if (col.field.type === 'badge') {
    column.type = 'badge';
    column.badgeMapping = { colors: col.key === 'recon_status' ? RECON_BADGE_COLORS : STATUS_BADGE_COLORS };
  }
  return column;
}

/**
 * The columns shown by the Payment Transaction Report when no template is selected, in order.
 * Keys must exist in the server column catalog (server/services/reportColumnCatalog.js); any that
 * aren't carried by the loaded templates are skipped, so the default degrades gracefully.
 */
export const DEFAULT_REPORT_COLUMN_KEYS: readonly string[] = [
  'status', 'trans_id', 'merchant_order_token', 'created_at', 'merchant_name', 'mid',
  'customer_email', 'customer_mobile', 'amount', 'curr_code', 'payment_type', 'acquirer_name',
];

export const DEFAULT_REPORT_TEMPLATE_CODE = '__default__';
export const DEFAULT_REPORT_TEMPLATE_NAME = 'Payment Transaction Report';

/**
 * Fallback only: used when the server's Default template isn't available (the seeded "Default" template
 * is what normally drives the default view). A synthetic template built from the field specs the loaded templates already carry,
 * so the on-screen default view uses the same catalog columns, masking and formatting as the
 * templated views and the Excel export. Returns null when none of the default keys are available.
 */
export function buildDefaultTemplate(templates: ReportTemplate[], catalogFields: ReportFieldSpec[] = []): ReportTemplate | null {
  const fieldByKey = new Map<string, ReportTemplate['columns'][number]['field']>(catalogFields.map(f => [f.key, f]));
  for (const template of templates) {
    for (const col of template.columns) {
      if (!fieldByKey.has(col.key)) fieldByKey.set(col.key, col.field);
    }
  }

  const columns = DEFAULT_REPORT_COLUMN_KEYS
    .map(key => fieldByKey.get(key))
    .filter((field): field is ReportTemplate['columns'][number]['field'] => !!field)
    .map(field => ({
      key: field.key,
      label: field.label,
      width: field.width,
      customLabel: '',
      customWidth: null,
      field,
    }));

  if (columns.length === 0) return null;

  return {
    _id: DEFAULT_REPORT_TEMPLATE_CODE,
    reportType: templates[0]?.reportType ?? 'payment-transactions',
    code: DEFAULT_REPORT_TEMPLATE_CODE,
    name: DEFAULT_REPORT_TEMPLATE_NAME,
    description: '',
    kind: 'columns',
    section: '',
    isDefault: true,
    status: 'active',
    sort_order: 0,
    columns,
    summary: { groupBy: [], measures: [] },
  };
}

/** What a reader looks for first, most important first. */
const MAIN_FIELDS: readonly string[] = ['status', 'trans_id', 'amount', 'curr_code', 'merchant_name', 'created_at', 'payment_type'];

/** Where a value goes when its own column does not fit: on the second line of the column it describes. */
const NOTES: Record<string, string> = { trans_id: 'created_at', mid: 'merchant_name' };

/**
 * The columns that fit in `room` without scrolling sideways, in the template's own order: the main ones
 * first, then the others as the template lists them. All of them when they fit.
 */
export function columnsThatFit(columns: TableColumn[], room: number): TableColumn[] {
  const rank = (column: TableColumn) => (MAIN_FIELDS.includes(column.key) ? MAIN_FIELDS.indexOf(column.key) : MAIN_FIELDS.length);
  const kept = new Set<TableColumn>();
  let left = room;
  for (const column of [...columns].sort((a, b) => rank(a) - rank(b))) {
    const width = columnWidth(column);
    if (width > left) continue;
    kept.add(column);
    left -= width;
  }
  // Too narrow for even one column: the table scrolls.
  if (kept.size === 0) return columns;
  const missing = new Set(columns.filter(column => !kept.has(column)).map(column => column.key));
  return columns.filter(column => kept.has(column)).map((column, index) => ({
    ...column,
    sticky: index === 0,
    ...(missing.has(NOTES[column.key]) ? { descp_key: NOTES[column.key] } : {}),
  }));
}

const columnWidth = (column: TableColumn): number => parseFloat(column.width ?? '') || 0;

/** The view without a template picked, which the page names after the report. */
const isDefaultView = (template: ReportTemplate): boolean => template.isDefault && template.name === DEFAULT_REPORT_TEMPLATE_NAME;

/** One table per template, all over the same orders. A template that was picked shows all its columns. */
export function buildTemplateTables(templates: ReportTemplate[], orders: RawOrder[]): TemplateTable[] {
  const defaultView = templates.find(isDefaultView);
  defaultReportView.width.set(defaultView ? defaultView.columns.reduce((sum, col) => sum + col.width, 0) : 0);

  return templates.map(template => {
    const all = template.columns.map(toTableColumn);
    // Read by the page's template, so the table follows the room without being built again.
    const onScreen = computed(() => (template === defaultView ? columnsThatFit(all, defaultReportView.room()) : all));
    return {
      code: template.code,
      name: template.name,
      get columns() { return onScreen(); },
      rows: orders.map(order => {
        const row: TableRow = { id: String(order['id'] ?? order['_id'] ?? order['trans_id'] ?? '') };
        for (const col of template.columns) row[col.key] = resolveCell(col.field, order);
        return row;
      }),
    };
  });
}

/** Rows per page a summary starts with (the pager offers more). */
export const SUMMARY_PAGE_SIZE = 10;

/**
 * A summary (group-by) block: the table plus a note when the groups were capped. `rows` holds every
 * group the server returned; `visibleRows` is the current page of them.
 */
export interface SummaryTable extends TemplateTable {
  note: string;
  page: number;
  pageSize: number;
  visibleRows: TableRow[];
}

/** Moves a summary table to `page` (1-based) with `pageSize` rows, clamped to the pages that exist. */
export function setSummaryPage(table: SummaryTable, page: number, pageSize: number = table.pageSize): void {
  const size = Math.max(1, pageSize);
  const lastPage = Math.max(1, Math.ceil(table.rows.length / size));
  table.pageSize = size;
  table.page = Math.min(Math.max(1, page), lastPage);
  const start = (table.page - 1) * size;
  table.visibleRows = table.rows.slice(start, start + size);
}

/**
 * Status-like group-by fields render as the same coloured badges as the Status column of the default
 * table. Covers raw statuses (Status) and the folded buckets (Status Group).
 */
const SUMMARY_BADGE_COLORS: Record<string, string> = {
  ...STATUS_BADGE_COLORS,
  DROPED: 'grey', DROPPED: 'grey', Dropped: 'grey',
  UNKNOWN: 'grey', Other: 'grey',
  Failed: 'red',
  'In progress': 'purple',
};
const SUMMARY_BADGE_KEYS: readonly string[] = ['status', 'status_group'];

function summaryCell(type: string, value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  if (type === 'amount') return Number(value).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (type === 'percent') return `${Number(value).toFixed(1)}%`;
  if (type === 'count') return Number(value).toLocaleString();
  if (type === 'number') return Number(value).toLocaleString(undefined, { maximumFractionDigits: 2 });
  return String(value);
}

function summaryColumnType(col: ReportSummaryResult['columns'][number]): Partial<TableColumn> {
  if (col.type === 'datetime') return {};
  if (col.type !== 'text') return { type: 'number' };
  if (SUMMARY_BADGE_KEYS.includes(col.key)) return { type: 'badge', badgeMapping: { colors: SUMMARY_BADGE_COLORS } };
  return {};
}

/** One table per summary result: group-by labels as text, totals right-aligned as numbers. */
export function buildSummaryTables(results: ReportSummaryResult[]): SummaryTable[] {
  return results.map(result => {
    const table: SummaryTable = {
      code: result.code,
      name: result.name,
      note: result.truncated
        ? `Showing the first ${result.rowLimit.toLocaleString()} groups. Narrow the filters or export for the rest.`
        : '',
      columns: result.columns.map((col, index): TableColumn => ({
        key: col.key,
        label: col.label,
        width: `${col.width}px`,
        sticky: index === 0,
        ...summaryColumnType(col),
      })),
      rows: result.rows.map((row, index): TableRow => {
        const cells: TableRow = { id: String(index) };
        for (const col of result.columns) cells[col.key] = summaryCell(col.type, row[col.key]);
        return cells;
      }),
      page: 1,
      pageSize: SUMMARY_PAGE_SIZE,
      visibleRows: [],
    };
    setSummaryPage(table, 1);
    return table;
  });
}
