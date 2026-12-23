/**
 * PDF export of the Acquirer Status Responses (jspdf + jspdf-autotable, loaded on demand in their own
 * chunk). CSV uses the shared `toCsv` / `downloadFile` helpers.
 *
 * jspdf cannot read CSS variables: these RGB triples are the theme's primary, navy and zebra
 * tones (--color_primary, --color_primary_navy, --color_neutral_background).
 */

const PDF_PRIMARY: [number, number, number] = [26, 95, 190];
const PDF_NAVY: [number, number, number] = [13, 27, 42];
const PDF_ZEBRA: [number, number, number] = [245, 247, 250];

export interface PdfTableExport {
  title: string;
  /** Lines printed under the title (date range, generated time, totals). */
  preamble: readonly string[];
  headers: readonly string[];
  rows: readonly (readonly string[])[];
  fileName: string;
  format: 'a3' | 'a4';
  fontSize: number;
}

/** Keeps the characters the built-in PDF font can print. */
function pdfText(value: unknown): string {
  return String(value ?? '').replace(
    /[^\x20-\xFF–—‘’“”•…]/g,
    '',
  );
}

export async function downloadPdfTable(spec: PdfTableExport): Promise<void> {
  const [{ jsPDF }, autoTableModule] = await Promise.all([
    import('jspdf'),
    import('jspdf-autotable'),
  ]);
  const autoTable = autoTableModule.default;
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: spec.format });

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.setTextColor(...PDF_PRIMARY);
  doc.text(pdfText(spec.title), 14, 14);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(...PDF_NAVY);
  let y = 21;
  for (const line of spec.preamble) {
    doc.text(pdfText(line), 14, y);
    y += 5;
  }

  autoTable(doc, {
    head: [spec.headers.map(pdfText)],
    body: spec.rows.map((row) => row.map(pdfText)),
    startY: y,
    margin: { left: 14, right: 14 },
    styles: {
      font: 'helvetica',
      fontSize: spec.fontSize,
      cellPadding: 2,
      overflow: 'linebreak',
      valign: 'middle',
      textColor: PDF_NAVY,
      lineColor: [220, 220, 220],
      lineWidth: 0.2,
    },
    headStyles: { fontStyle: 'bold', fillColor: PDF_PRIMARY, textColor: 255 },
    alternateRowStyles: { fillColor: PDF_ZEBRA },
  });
  doc.save(spec.fileName);
}
