/**
 * MIS Report Generator Service
 *
 * Generates a downloadable file (CSV / TXT / WRI / RPT / XLSX) from an
 * MIS Config's column mappings, run against live Order data filtered by
 * the config's merchants and a date range.
 *
 * Column semantics (see server/models/mis-config.js):
 *  - fixedValue set             -> literal constant, same for every row
 *  - otherwise                  -> value read from mappingFieldName on the order doc
 *                                  (falls back to record.merchant.<field> for field names
 *                                  that only exist on the embedded merchant sub-doc, e.g. "mid")
 *  - type                       -> Date/Time formatting; object values are JSON-stringified
 *                                  rather than rendered as "[object Object]". Number columns
 *                                  whose mappingFieldName looks like a money field (matches
 *                                  /amount/i) are divided by 100 — Order amounts are stored
 *                                  in minor units (paise), same convention used elsewhere in
 *                                  this codebase (e.g. the recon-transaction CSV export).
 *  - startValue/endValue        -> PREFIX/SUFFIX literal strings wrapped around the value
 *                                  (e.g. startValue "REF-" + value + endValue "-END")
 *  - padding                    -> target MINIMUM cell width, applied to every column that
 *                                  sets it, regardless of file type ("padding within cell").
 *                                  Never truncates for CSV/delimited/XLSX output — only a
 *                                  true fixed-width layout (TXT/WRI/RPT, no separator) cuts
 *                                  an overlong value, since every column there MUST be
 *                                  exactly N characters.
 *  - alignment                  -> Left (default): value starts at the left edge, padding
 *                                  spaces fill the right. Right: padding spaces fill the
 *                                  left so the value's end sits flush against the right edge.
 *
 * File type -> layout:
 *  - CSV                        -> always comma-delimited with a header row.
 *                                  fieldSeparation is NOT used for CSV — CSV means CSV.
 *  - TXT/WRI/RPT + fieldSeparation set -> delimited by that separator, no header row
 *  - TXT/WRI/RPT, no fieldSeparation   -> fixed-width columns concatenated with no delimiter
 *  - XLSX                       -> real workbook via ExcelJS
 */

const mongoose = require('mongoose');
const moment = require('moment-timezone');
const MisConfigModel = require('../../models/mis-config');
const OrderModel = require('../../models/order_model');

const TZ = 'Asia/Kolkata';
const FIXED_WIDTH_TYPES = new Set(['TXT', 'WRI', 'RPT']);
const MAX_RECORDS = 50000;

function getByPath(obj, path) {
  if (!obj || !path) return undefined;
  return path.split('.').reduce((acc, key) => (acc == null ? undefined : acc[key]), obj);
}

/**
 * Resolve a mapping field's raw value off an order record. The Mapping Field
 * dropdown merges field names from Merchant + Order + Refund schemas, but the
 * report only queries Order — so a field that lives only on the embedded
 * merchant sub-doc (e.g. "mid") won't exist at the top level. Fall back to
 * record.merchant.<field> before giving up.
 */
function resolveFieldValue(record, path) {
  const direct = getByPath(record, path);
  if (direct !== undefined && direct !== null && direct !== '') return direct;
  if (record && typeof record.merchant === 'object' && record.merchant !== null) {
    return getByPath(record.merchant, path);
  }
  return direct;
}

// Order amount fields (amount, prev_amount, base_currency, platform_currency,
// refunded_amount, etc.) are stored in minor units (paise), same convention
// used elsewhere in this codebase (e.g. the recon-transaction CSV export
// divides by 100). Only fields that actually look like money get converted —
// a blanket /100 on every Number column would corrupt unrelated numeric fields.
const MONEY_FIELD_PATTERN = /amount/i;

function formatByType(value, type, fieldName) {
  if (value === undefined || value === null || value === '') return '';
  switch (type) {
    case 'Date': {
      const m = moment(value);
      return m.isValid() ? m.tz(TZ).format('YYYY-MM-DD') : '';
    }
    case 'Time': {
      const m = moment(value);
      return m.isValid() ? m.tz(TZ).format('HH:mm:ss') : '';
    }
    case 'Number':
      if (typeof value === 'number' && fieldName && MONEY_FIELD_PATTERN.test(fieldName)) {
        return String(value / 100);
      }
      return String(value);
    default:
      // Never emit "[object Object]" — stringify structured values instead.
      if (typeof value === 'object') {
        try {
          return JSON.stringify(value);
        } catch {
          return '';
        }
      }
      return String(value);
  }
}

function buildCellValue(record, col) {
  let core;
  if (col.fixedValue !== undefined && col.fixedValue !== null && String(col.fixedValue).trim() !== '') {
    core = String(col.fixedValue);
  } else {
    const raw = resolveFieldValue(record, col.mappingFieldName);
    core = formatByType(raw, col.type, col.mappingFieldName);
  }

  const prefix = col.startValue != null ? String(col.startValue) : '';
  const suffix = col.endValue != null ? String(col.endValue) : '';
  return prefix + core + suffix;
}

/**
 * Pad a value to col.padding width.
 * @param {boolean} allowTruncate - true only for genuine fixed-width layouts
 *   (TXT/WRI/RPT with no delimiter), where every column MUST be exactly N
 *   characters so overflow has to be cut. For CSV and any delimited output,
 *   padding is a MINIMUM width only — pad with spaces if shorter, never
 *   truncate a longer value (truncating a transaction ID etc. would corrupt data).
 */
function applyPadding(value, col, allowTruncate) {
  const str = value == null ? '' : String(value);
  const width = col.padding != null && col.padding !== '' ? Number(col.padding) : null;
  if (!width || width <= 0) return str;
  if (str.length >= width) return allowTruncate ? str.slice(0, width) : str;
  const fill = ' '.repeat(width - str.length);
  return col.alignment === 'Right' ? fill + str : str + fill;
}

function buildFormattedCell(record, col, allowTruncate) {
  return applyPadding(buildCellValue(record, col), col, allowTruncate);
}

function csvEscape(value) {
  const s = value == null ? '' : String(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// A {token} made only of these characters is treated as a moment date format,
// so a config can ask for whatever layout its recipient expects ({DDMMYYYY},
// {YYYY-MM-DD}, {HHmmss}) without us maintaining a list of allowed shapes.
// Deliberately excludes letters like i/l/t so {Title} is never read as a date.
const DATE_TOKEN_PATTERN = /^[YMDHhmsSAaWwQEeZkX_\-/.: ]+$/;

// Illegal in a file name on the common platforms, plus the quote/CR/LF that
// would corrupt the Content-Disposition header this name gets written into.
const UNSAFE_FILENAME_CHARS = /[\\/:*?"<>|\r\n\t]/g;

/**
 * Build the download file name.
 *
 * The File Name Pattern the user types is just a NAME — the generation date is
 * appended for them, so "Gjsajsa" downloads as "Gjsajsa_02092026.csv" and the
 * file is distinguishable from the previous run (otherwise the browser has to
 * disambiguate them itself, as "Gjsajsa (4).csv"). With no pattern set, the
 * config's Title is used as the name.
 *
 * Placeholders are still honoured for patterns saved before this, and a pattern
 * that positions a date itself is left to do so rather than getting a second one:
 *   {Title}      the config's title, with anything unsafe replaced by "_"
 *   {date}       YYYYMMDD
 *   {DDMMYYYY}   any moment date format: {YYYYMMDD}, {DD-MM-YYYY}, {HHmmss} …
 *
 * Date tokens and the appended stamp both resolve to the moment the report is
 * GENERATED (in IST), not to the selected from/to range. An extension typed in
 * the pattern is kept, and the date is inserted before it, never after.
 */
function buildFileName(misConfig, extension) {
  const when = moment().tz(TZ);
  const safeTitle = String(misConfig.title || 'mis_report').replace(/[^a-zA-Z0-9_-]/g, '_');

  const pattern = misConfig.fileNamePattern && misConfig.fileNamePattern.trim();
  const base = pattern || safeTitle;

  // Tracks whether the pattern already places a date, so we don't append a second one.
  let hasOwnDate = false;
  const resolved = base.replace(/\{([^{}]+)\}/g, (token, inner) => {
    const key = String(inner).trim();
    const lower = key.toLowerCase();
    if (lower === 'title') return safeTitle;
    if (lower === 'date') {
      hasOwnDate = true;
      return when.format('YYYYMMDD');
    }
    if (DATE_TOKEN_PATTERN.test(key)) {
      hasOwnDate = true;
      return when.format(key);
    }
    return token;
  });

  const cleaned = resolved.replace(UNSAFE_FILENAME_CHARS, '_').trim();

  // Peel off an extension the user typed so the stamp lands before it.
  const extMatch = /\.([a-zA-Z0-9]+)$/.exec(cleaned);
  const stem = (extMatch ? cleaned.slice(0, -extMatch[0].length) : cleaned).trim() || safeTitle;
  const ext = extMatch ? extMatch[1] : extension;

  return `${hasOwnDate ? stem : `${stem}_${when.format('DDMMYYYY')}`}.${ext}`;
}

async function buildQuery(misConfig, from_date, to_date) {
  const query = {};

  const merchantIds = (misConfig.merchants || [])
    .map((m) => m.merchantId)
    .filter((id) => id && mongoose.Types.ObjectId.isValid(id))
    .map((id) => new mongoose.Types.ObjectId(id));

  if (merchantIds.length > 0) {
    query['merchant.id'] = { $in: merchantIds };
  }

  if (from_date || to_date) {
    query.createdAt = {};
    if (from_date) query.createdAt.$gte = new Date(moment(from_date).tz(TZ).startOf('day').toISOString());
    if (to_date) query.createdAt.$lte = new Date(moment(to_date).tz(TZ).endOf('day').toISOString());
  }

  return query;
}

/**
 * @param {Object} params
 * @param {string} params.misConfigId
 * @param {string} [params.from_date]
 * @param {string} [params.to_date]
 * @returns {Promise<{content: Buffer|string, mimeType: string, filename: string, recordCount: number}>}
 */
async function generateMisReportFile({ misConfigId, from_date, to_date }) {
  if (!misConfigId) throw new Error('MIS Config is required');
  if (!mongoose.Types.ObjectId.isValid(misConfigId)) throw new Error('Invalid MIS Config ID');

  const misConfig = await MisConfigModel.findById(misConfigId).lean();
  if (!misConfig || misConfig.isDeleted) throw new Error('MIS Config not found');
  if (!misConfig.columns || misConfig.columns.length === 0) throw new Error('MIS Config has no columns configured');

  const query = await buildQuery(misConfig, from_date, to_date);
  const records = await OrderModel.find(query).sort({ createdAt: -1 }).limit(MAX_RECORDS).lean();

  const isCSV = misConfig.fileType === 'CSV';
  // CSV always means comma — fieldSeparation only applies to TXT/WRI/RPT.
  const hasCustomSeparator = !isCSV && !!(misConfig.fieldSeparation && misConfig.fieldSeparation.trim());
  const isFixedWidth = FIXED_WIDTH_TYPES.has(misConfig.fileType) && !hasCustomSeparator;

  let content;
  let mimeType;
  let extension;

  if (misConfig.fileType === 'XLSX') {
    // eslint-disable-next-line global-require
    const ExcelJS = require('exceljs');
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Report');
    sheet.addRow(misConfig.columns.map((c) => c.fieldName || c.mappingFieldName));
    records.forEach((record) => {
      sheet.addRow(misConfig.columns.map((c) => buildFormattedCell(record, c, false)));
    });
    content = await workbook.xlsx.writeBuffer();
    mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    extension = 'xlsx';
  } else if (isFixedWidth) {
    // True fixed-width layout — every column MUST be exactly `padding` wide, so
    // overflow is truncated (this is the only branch where that's correct).
    const lines = records.map((record) =>
      misConfig.columns.map((c) => buildFormattedCell(record, c, true)).join('')
    );
    content = lines.join('\r\n');
    mimeType = 'text/plain';
    extension = misConfig.fileType.toLowerCase();
  } else {
    const delimiter = isCSV ? ',' : (misConfig.fieldSeparation && misConfig.fieldSeparation.trim()) || ',';
    const headerRow = misConfig.columns.map((c) => csvEscape(c.fieldName || c.mappingFieldName)).join(delimiter);
    const rows = records.map((record) =>
      misConfig.columns.map((c) => csvEscape(buildFormattedCell(record, c, false))).join(delimiter)
    );
    content = [headerRow, ...rows].join('\r\n');
    mimeType = isCSV ? 'text/csv' : 'text/plain';
    extension = misConfig.fileType.toLowerCase();
  }

  const filename = buildFileName(misConfig, extension);

  return { content, mimeType, filename, recordCount: records.length };
}

module.exports = { generateMisReportFile };
