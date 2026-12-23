/**
 * Dashboard PDF export: every section can be downloaded on its own, or all of them in one
 * file. Each table carries exactly what its section shows. jspdf and jspdf-autotable are
 * loaded on demand (dynamic import), so they never weigh on the dashboard bundle.
 */
import { formatPercent, humanize } from '../../shared/utils';
import {
  count,
  deltaLabel,
  istDateTime,
  pct,
  rangeLabel,
  rangeSlug,
  slugify,
} from './dashboard-format.util';
import {
  AcquirerCurrencyRow,
  DashboardRequest,
  DashboardSectionId,
  DashboardView,
} from './dashboard.models';

export type ExportCell = string | number;

export interface ExportTable {
  title: string;
  header: string[];
  rows: ExportCell[][];
  /** Summary line printed above the rows (italic). */
  note?: string;
}

/** Sections in page order (the order of "Export all"). */
export const EXPORT_ORDER: readonly DashboardSectionId[] = [
  'sec-insights',
  'sec-glance',
  'sec-trend',
  'sec-currency',
  'sec-acquirer',
  'sec-payment',
  'sec-failure',
];

export const EXPORT_ALL_TITLE = 'Dashboard export — all sections';

/**
 * PDF colours. A PDF cannot read the CSS custom properties, so these mirror the theme tokens:
 * --color_primary (header fill), --color_primary_navy (text), --color_neutral_background (zebra).
 */
const PDF_PRIMARY: [number, number, number] = [26, 95, 190];
const PDF_NAVY: [number, number, number] = [13, 27, 42];
const PDF_ZEBRA: [number, number, number] = [245, 247, 250];

const MAJOR_LOCALES: Record<string, string> = { INR: 'en-IN', USD: 'en-US', AED: 'en-AE' };

/**
 * Minor units -> 'INR 5,000.00'. The built-in PDF font has no rupee or dirham glyph, so the
 * ISO code is written instead of the symbol.
 */
export function pdfMoney(minorUnits: number | null | undefined, currency: string): string {
  if (minorUnits === null || minorUnits === undefined || !Number.isFinite(minorUnits)) {
    return '';
  }
  try {
    return new Intl.NumberFormat(MAJOR_LOCALES[currency] ?? 'en-IN', {
      style: 'currency',
      currency,
      currencyDisplay: 'code',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(minorUnits / 100);
  } catch {
    return `${currency} ${minorUnits / 100}`;
  }
}

export interface ExportContext {
  view: DashboardView;
  request: DashboardRequest;
  trendNote: string;
  /** Acquirer currencies, when they were loaded (expanded rows). */
  acquirerCurrencies: ReadonlyMap<string, AcquirerCurrencyRow[]> | null;
}

/** One table per section, keyed by section id. */
export function buildExportTables(context: ExportContext): Record<DashboardSectionId, ExportTable> {
  const { view } = context;
  const totals = view.acquirerTotals;
  const payment = view.payment;
  return {
    'sec-glance': {
      title: 'At a glance',
      header: ['Metric', 'Value', 'Change vs previous period'],
      rows: [
        ...view.glance.map((tile) => [humanize(tile.label), tile.full, deltaLabel(tile.delta)]),
        ...view.coverage.map((item) => [item.label, item.value, '']),
      ],
    },
    'sec-insights': {
      title: 'Key insights',
      header: ['Insight', 'Detail'],
      rows: view.insights.map((insight) => [insight.title, insight.detail]),
    },
    'sec-trend': {
      title: `Transaction trend (per ${view.trend?.granularity ?? 'day'}, IST)`,
      note: context.trendNote || undefined,
      header: [
        view.trend?.granularity === 'hour' ? 'Hour' : 'Date',
        'Total',
        'Captured',
        'Failed',
        'Other',
        'Success',
      ],
      rows: (view.trend?.points ?? []).map((point) => [
        point.fullLabel,
        count(point.count),
        count(point.captured),
        count(point.failed),
        count(point.other),
        pct(point.count ? point.captured / point.count : 0),
      ]),
    },
    'sec-currency': {
      title: 'Currency summary',
      header: [
        'Currency',
        'Transactions',
        'Captured',
        'Authorized',
        'Pending',
        'Failed',
        'Cancelled',
        'Success',
        'Captured amount',
        'Refund value',
        'Avg ticket',
        'Net amount',
        'Fees',
      ],
      rows: view.currencyRows.map((row) => [
        row.currency,
        count(row.total),
        count(row.captured),
        count(row.authorized),
        count(row.pending),
        count(row.failed),
        count(row.cancelled),
        pct(row.successRate),
        pdfMoney(row.capturedAmount, row.currency),
        pdfMoney(row.refundedAmount, row.currency),
        pdfMoney(row.averageTicket, row.currency),
        pdfMoney(row.netAmount, row.currency),
        pdfMoney(row.fees, row.currency),
      ]),
    },
    'sec-acquirer': {
      title: 'Acquirer summary',
      note: `${count(totals.entities)} acquirer${totals.entities === 1 ? '' : 's'} · ${count(totals.total)} transactions · ${count(totals.captured)} captured · ${pct(totals.successRate)} overall success`,
      header: [
        'Acquirer / currency',
        'Transactions',
        'Share of all transactions',
        'Captured',
        'Failed',
        'Success',
        'Captured amount',
        'Health',
        'Circuit',
        'Avg latency',
      ],
      rows: view.acquirers.flatMap((row) => [
        [
          row.name,
          count(row.payments),
          pct(row.share),
          count(row.captured),
          count(row.failed),
          pct(row.successRate),
          pdfMoney(row.capturedAmount, row.currency),
          row.healthStatus,
          row.circuitState,
          `${count(row.avgLatencyMs)} ms`,
        ],
        ...(context.acquirerCurrencies?.get(row.code) ?? []).map((sub) => [
          `   ${sub.currency}`,
          count(sub.payments),
          `${pct(sub.share)} of ${row.name}`,
          count(sub.captured),
          count(sub.failed),
          pct(sub.successRate),
          pdfMoney(sub.capturedAmount, sub.currency),
          '',
          '',
          '',
        ]),
      ]),
    },
    'sec-payment': {
      title: 'Payment type',
      note: payment
        ? `${count(payment.total)} transactions across ${payment.types.length} payment ${payment.types.length === 1 ? 'type' : 'types'} · ${payment.successRate === null ? '-' : pct(payment.successRate)} success · ${count(payment.captured)} captured` +
          (payment.capturedMix.length
            ? ` · Captured payments came from: ${payment.capturedMix.map((item) => `${item.label} ${count(item.captured)} (${pct(item.share)})`).join(', ')}`
            : '')
        : undefined,
      header: [
        'Payment type',
        'Transactions',
        'Share of all transactions',
        'Captured',
        'Success',
        'Captured amount',
      ],
      rows: payment
        ? [...payment.types, payment.footer].map((row) => [
            row.label,
            count(row.payments),
            pct(row.share),
            count(row.captured),
            row.successRate === null ? '' : pct(row.successRate),
            pdfMoney(row.capturedAmount, row.currency),
          ])
        : [],
    },
    'sec-failure': {
      title: 'Failure funnel',
      header: ['Reason', 'Code', 'Transactions', 'Share of failures'],
      rows: view.failures.map((row) => [
        row.reason,
        row.code,
        count(row.count),
        formatPercent(row.share, 1, ''),
      ]),
    },
  };
}

/** Header lines stating exactly what the numbers cover. */
export function exportPreamble(request: DashboardRequest, now: Date = new Date()): ExportCell[][] {
  const filters: ExportCell[][] = [];
  if (request.merchantId) {
    filters.push(['Merchant', request.merchantName || request.merchantId]);
  }
  filters.push(['Currency', request.currency]);
  return [
    ['Date range', rangeLabel(request.fromDay, request.toDay)],
    ...(filters.length ? filters : [['Filters', 'None (all data)']]),
    ['Generated', `${istDateTime(now)} IST`],
    ['Amounts', "Major units, in each row's own currency (never summed across currencies)"],
  ];
}

/** '<section-slug>_<YYYYMMDD>-<YYYYMMDD>.pdf' */
export function sectionFileName(table: ExportTable, request: DashboardRequest): string {
  return `${slugify(table.title)}_${rangeSlug(request.fromDay, request.toDay)}.pdf`;
}

/** 'dashboard_<YYYYMMDD>-<YYYYMMDD>.pdf' */
export function allFileName(request: DashboardRequest): string {
  return `dashboard_${rangeSlug(request.fromDay, request.toDay)}.pdf`;
}

/** Text the built-in PDF font can draw (Latin-1 plus common punctuation). */
export function pdfText(value: ExportCell): string {
  return String(value ?? '').replace(
    /[^\x20-\xFF\u2013\u2014\u2018\u2019\u201C\u201D\u2022\u2026]/g,
    '',
  );
}

/** Builds and saves an A3 landscape PDF: title, preamble, one table per section, page numbers. */
export async function downloadPdf(
  title: string,
  tables: readonly ExportTable[],
  preamble: readonly ExportCell[][],
  fileName: string,
): Promise<void> {
  const [{ jsPDF }, autoTableModule] = await Promise.all([
    import('jspdf'),
    import('jspdf-autotable'),
  ]);
  const autoTable = autoTableModule.default;
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a3' });
  const margin = 10;
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const lastY = (fallback: number): number =>
    (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? fallback;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.setTextColor(...PDF_PRIMARY);
  doc.text(pdfText(title), margin, 14);

  autoTable(doc, {
    startY: 18,
    body: preamble.map((row) => row.map(pdfText)),
    theme: 'plain',
    styles: { font: 'helvetica', fontSize: 8, cellPadding: 0.6, textColor: PDF_NAVY },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 30 },
      1: { cellWidth: pageWidth - 2 * margin - 30 },
    },
    margin: { left: margin, right: margin },
  });

  for (const table of tables) {
    let y = lastY(18) + 8;
    // Never strand a section title at the foot of a page, away from its table.
    if (y > pageHeight - 40) {
      doc.addPage();
      y = 14;
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(...PDF_NAVY);
    doc.text(pdfText(table.title), margin, y);
    const note = table.note
      ? [
          [
            {
              content: pdfText(table.note),
              colSpan: table.header.length,
              styles: { fontStyle: 'italic' as const },
            },
          ],
        ]
      : [];
    autoTable(doc, {
      startY: y + 2,
      head: [table.header.map(pdfText)],
      body: table.rows.length
        ? [...note, ...table.rows.map((row) => row.map(pdfText))]
        : [
            [
              {
                content: 'No data',
                colSpan: table.header.length,
                styles: { halign: 'center' as const },
              },
            ],
          ],
      styles: {
        font: 'helvetica',
        fontSize: 7,
        cellPadding: 1.2,
        overflow: 'linebreak',
        textColor: PDF_NAVY,
      },
      headStyles: { fillColor: PDF_PRIMARY, textColor: 255 },
      alternateRowStyles: { fillColor: PDF_ZEBRA },
      margin: { left: margin, right: margin },
      rowPageBreak: 'avoid',
    });
  }

  const pages = doc.getNumberOfPages();
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(...PDF_NAVY);
  for (let page = 1; page <= pages; page++) {
    doc.setPage(page);
    doc.text(`Page ${page} of ${pages}`, pageWidth - margin, pageHeight - 6, { align: 'right' });
  }
  doc.save(fileName);
}
