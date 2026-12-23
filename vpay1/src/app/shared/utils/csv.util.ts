/**
 * CSV export helpers (client-side exports of list pages).
 *
 *   const csv = toCsv(rows, [
 *     { key: 'id', label: 'Transaction ID' },
 *     { key: 'amount', label: 'Amount', format: (row) => fromMinorUnits(row.amount) },
 *   ]);
 *   downloadFile('transactions_2026-12-16.csv', csv);
 */

export interface CsvColumn<T> {
  /** Property read from the row when there is no `format`. */
  key: string;
  /** Header text. */
  label: string;
  /** Cell value for the row (overrides `key`). */
  format?: (row: T) => unknown;
}

const NEEDS_QUOTES = /[",\r\n]/;
/** Cells starting with these characters are run as formulas by spreadsheet programs. */
const FORMULA_START = /^[=+\-@\t\r]/;
const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;

/** One CSV cell: formula-safe and quoted per RFC 4180 when needed. */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  let text: string;
  if (value instanceof Date) {
    text = Number.isNaN(value.getTime()) ? '' : value.toISOString();
  } else if (typeof value === 'object') {
    text = JSON.stringify(value);
  } else {
    text = String(value);
  }
  if (typeof value !== 'number' && FORMULA_START.test(text) && !PLAIN_NUMBER.test(text)) {
    text = `'${text}`;
  }
  return NEEDS_QUOTES.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Rows -> CSV text (header line first, CRLF line breaks). */
export function toCsv<T extends object>(
  rows: readonly T[],
  columns: readonly CsvColumn<T>[],
): string {
  const header = columns.map((column) => csvCell(column.label)).join(',');
  const lines = rows.map((row) =>
    columns
      .map((column) =>
        csvCell(column.format ? column.format(row) : (row as Record<string, unknown>)[column.key]),
      )
      .join(','),
  );
  return [header, ...lines].join('\r\n');
}

/**
 * Saves text as a file in the browser. CSV gets a UTF-8 byte order mark so spreadsheet
 * programs read non-ASCII characters (currency symbols, names) correctly.
 */
export function downloadFile(
  filename: string,
  content: string,
  mime = 'text/csv;charset=utf-8',
): void {
  const body = mime.startsWith('text/csv') ? `﻿${content}` : content;
  const blob = new Blob([body], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
