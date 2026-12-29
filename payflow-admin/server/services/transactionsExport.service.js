/**
 * Transactions Export Service
 *
 * Single source of truth for the Payments > Transactions Excel export. Used by:
 *   - base.controller.js            -> POST /api/base/transactions/export-excel (page "Export" button)
 *   - reports-server scheduler      -> "Payment Transaction Report" scheduled e-mail attachment
 *
 * The filter handling, aggregation pipeline, row mapping and sheet layout below were moved
 * out of base.controller.js unchanged, so the page export and the scheduled report always
 * produce the same workbook for the same filters.
 */

const { PassThrough } = require('stream');
const mongoose = require('mongoose');
const moment = require('moment-timezone');
const ExcelJS = require('exceljs');
const { styleHeader, styleRow } = require('../utils/excelStyle');

const orders_model = require('../models/order_model');
const { resolveFieldValue } = require('./reportColumnCatalog');

const TIMEZONE = 'Asia/Kolkata';

// A sheet holds at most 1,048,576 rows, so a very large result continues on
// "Transactions 2", "Transactions 3", … rather than being cut off.
const SHEET_ROWS = 1000000;

// Turns "/pattern/" strings (nested anywhere in the object) into case-insensitive RegExps.
function replaceData(obj) {
    for (const d of Object.keys(obj)) {
        if (typeof obj[d] == 'object') {
            replaceData(obj[d]);
        } else if (typeof obj[d] === 'string' && obj[d].startsWith('/') && obj[d].endsWith('/')) { // NOSONAR
            obj[d] = new RegExp(obj[d].substring(1, obj[d].length - 1), 'i');
        }
    }
    return obj;
}

// "/pattern/" strings become case-insensitive regexes, createdAt bounds snap to
// the start/end of the day in IST, and $or goes through replaceData.
function txExportFilterValue(key, value) {
    if (typeof value === 'string' && value.startsWith('/')) {
        return new RegExp(value.substring(1, value.length - 1), 'i');
    }
    if (key === 'createdAt') {
        const range = {};
        if (value['$gte']) range.$gte = new Date(moment(value['$gte']).tz(TIMEZONE).startOf('day').toISOString());
        if (value['$lte']) range.$lte = new Date(moment(value['$lte']).tz(TIMEZONE).endOf('day').toISOString());
        return range;
    }
    return key === '$or' ? replaceData(value) : value;
}

function txExportFilters(bodyFilters) {
    const filters = {};
    for (const [key, value] of Object.entries(bodyFilters ?? {})) {
        filters[key] = txExportFilterValue(key, value);
    }
    if (filters._id) {
        try {
            filters._id = new mongoose.Types.ObjectId(filters._id);
        } catch (e) { // NOSONAR
            delete filters._id;
        }
    }
    return filters;
}

// First element of a joined collection's field, or a default when there is none.
const txExportFirst = (path, fallback) => ({ $ifNull: [{ $arrayElemAt: [path, 0] }, fallback] });

// Sort BEFORE the joins: the match can be hundreds of thousands of orders, and the three
// $lookups (plus an in-memory sort of the joined documents) used to run on every one of them,
// exceeding MongoDB's sort memory limit on a wide range. No row limit: every match is exported.
function txExportPipeline(filters, sortby, sortdirection, limit = 0) {
    const join = (from, localField, foreignField, as) => ({ $lookup: { from, localField, foreignField, as } });
    return [
        { $match: filters },
        { $sort: { [sortby]: sortdirection, _id: sortdirection } },
        // A row cap (PDF) is applied right after the sort, so the joins below only run on the rows kept.
        ...(limit > 0 ? [{ $limit: limit }] : []),
        join('xlspoints', '_id', 'orderId', 'pointsData'),
        join('terminals', 'api_key', 'api_key', 'terminalData'),
        join('recon_txn_logs', 'trans_id', 'transaction_id', 'reconData'),
        {
            $addFields: {
                numberofpointsredeemed: txExportFirst('$pointsData.numberofpointsredeemed', 0),
                LinkID_XLSTxnID: txExportFirst('$pointsData.refId', null),
                point_amount: txExportFirst('$pointsData.pointValue', 0),
                ratio: txExportFirst('$pointsData.ratio', null),
                terminal_name: txExportFirst('$terminalData.name', null),
                recon_status: txExportFirst('$reconData.status', null),
            }
        },
        { $project: { pointsData: 0, terminalData: 0, reconData: 0 } },
    ];
}

// One spreadsheet row. `orDash` blanks any falsy value (like the old `|| '-'`);
// `nullDash` only blanks null/undefined, so 0 and '' survive.
function txExportRow(item) {
    const orDash = (v) => v || '-';
    const nullDash = (v) => v ?? '-';
    // BIN fields can be an empty string (e.g. no description) — show "-" like the grid does.
    const binDash = (v) => (v === null || v === undefined || String(v).trim() === '' ? '-' : v);
    const bin = item.mrt_card_bin;
    const failure = item.failure_reason;
    return {
        'Status': orDash(item.status),
        'Txn ID': orDash(item.trans_id),
        'Order ID': orDash(item.merchant_order_token),
        'Email ID': orDash(item.customer_email),
        'Mobile Number': orDash(item.customer_mobile),
        'First Name': orDash(item.customer_first_name),
        'Last Name': orDash(item.customer_last_name),
        'X-Client IP': orDash(Array.isArray(item.x_client_ip_address)
            ? item.x_client_ip_address.filter(Boolean).join(', ')
            : item.x_client_ip_address),
        'Terminal Name': orDash(item.terminal_name),
        'Amount': item.amount == null ? '-' : (item.amount / 100).toFixed(2),
        'Redeem Points': orDash(item.numberofpointsredeemed),
        'Point Amount': nullDash(item.point_amount),
        'LinkID_XLSTxnID': orDash(item.LinkID_XLSTxnID),
        'Acquirer Name': orDash(item.acquirer_name),
        // ul_acquirer_transaction_id wins when it has a value; otherwise the existing NI order id (same as the grid).
        'NI Order ID': orDash([item.ul_acquirer_transaction_id, item.acquirer_transaction_id, item.ni_order_id]
            .find(v => v !== null && v !== undefined && String(v).trim() !== '')),
        'Ratio': orDash(item.ratio),
        'Payment Type': orDash(item.payment_type || item.payment_method_details?.type),
        // Card BIN / brand captured on the order by the Seamless flow (VP-3538), same as the grid.
        'Card BIN': binDash(item.card_details?.card_bin),
        'Card Brand': binDash(item.card_details?.card_type),
        'BIN From': binDash(bin?.from),
        'BIN To': binDash(bin?.to),
        'BIN Status': binDash(bin?.status),
        'Card Type': binDash(bin?.cardType),
        'Scheme': binDash(bin?.scheme),
        'Type': binDash(bin?.type),
        'BIN Description': binDash(bin?.description),
        'Currency': orDash(item.curr_code),
        'Recon Status': item.recon_status || 'NOT RECONCILED',
        // createdAt is stored in the merchant's timezone: show it exactly as stored, no zone conversion.
        'Txn Datetime': item.createdAt ? moment.utc(item.createdAt).format('DD/MM/YYYY, HH:mm:ss') : '-',
        'SFTP File Name': orDash(item.file_name?.reconFile),
        'Merchant Name': orDash(item.merchant?.name),
        'MID': orDash(item.merchant?.mid),
        'Failure Reason': orDash(failure?.message),
        'Failure Step': orDash(failure?.step),
        'Failure Source': orDash(failure?.source),
    };
}

/**
 * Opens the export cursor for the given (already request-shaped) filters.
 * @param {Object} bodyFilters - filters in the same shape the Transactions page sends
 */
function openTransactionsCursor(bodyFilters, sortby = 'createdAt', sortdirection = -1, limit = 0) {
    const filters = txExportFilters(bodyFilters);
    return orders_model.aggregate(txExportPipeline(filters, sortby, sortdirection, limit)).allowDiskUse(true).cursor();
}

/**
 * Streams every cursor row into an .xlsx written to `output`, starting with the already
 * read `first` document (when there is none the workbook only holds the header row).
 * Resolves with the number of exported rows.
 */
async function writeTransactionsWorkbook(cursor, first, output) {
    try {
        const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: output, useStyles: true, useSharedStrings: false });
        const columns = Object.keys(txExportRow({})).map(key => ({ header: key, key }));
        let sheet = null;
        let sheetNo = 0;
        let inSheet = 0;
        let total = 0;

        const startSheet = () => {
            sheetNo += 1;
            inSheet = 0;
            sheet = workbook.addWorksheet(sheetNo === 1 ? 'Transactions' : `Transactions ${sheetNo}`);
            sheet.columns = columns;
            styleHeader(sheet);
        };

        if (!first) startSheet();
        for (let doc = first; doc; doc = await cursor.next()) {
            if (!sheet || inSheet >= SHEET_ROWS) {
                if (sheet) await sheet.commit();
                startSheet();
            }
            styleRow(sheet.addRow(txExportRow(doc))).commit();
            inSheet += 1;
            total += 1;
        }
        await sheet.commit();
        await workbook.commit();
        return total;
    } catch (error) {
        console.error('Error writing transactions workbook:', error);
        throw new Error(`Failed to write transactions workbook: ${error.message}`);
    }
}

/**
 * True when at least one order matches the (request-shaped) filters. Lets the caller answer
 * "nothing to export" before it starts streaming a file.
 */
async function countTransactions(bodyFilters) {
    return orders_model.countDocuments(txExportFilters(bodyFilters));
}

async function hasTransactions(bodyFilters) {
    return Boolean(await orders_model.exists(txExportFilters(bodyFilters)));
}

// Excel sheet names: max 31 chars, none of  \ / ? * [ ] :  and unique within the workbook.
function templateSheetName(name, used) {
    const base = (String(name).replace(/[\\/?*[\]:]/g, ' ').replace(/\s+/g, ' ').trim() || 'Template').slice(0, 31);
    let candidate = base;
    for (let n = 2; used.has(candidate.toLowerCase()); n += 1) {
        const suffix = ` ${n}`;
        candidate = `${base.slice(0, 31 - suffix.length)}${suffix}`;
    }
    used.add(candidate.toLowerCase());
    return candidate;
}

/** One column template: its columns for every matching order, from its own cursor. */
async function writeColumnsSheet(workbook, usedNames, bodyFilters, template, sortby, sortdirection) {
    const baseName = templateSheetName(template.name, usedNames);
    const columns = template.columns.map(col => ({
        header: col.label,
        key: col.key,
        width: Math.max(8, Math.round(col.width / 7)),
    }));
    const cursor = openTransactionsCursor(bodyFilters, sortby, sortdirection);
    try {
        let sheet = null;
        let sheetNo = 0;
        let inSheet = 0;
        let total = 0;

        const startSheet = () => {
            sheetNo += 1;
            inSheet = 0;
            // Further sheets of a very large result: "<name> 2" (still within 31 chars).
            const name = sheetNo === 1 ? baseName : templateSheetName(baseName, usedNames);
            sheet = workbook.addWorksheet(name);
            sheet.columns = columns;
            styleHeader(sheet);
        };

        startSheet();
        for (let doc = await cursor.next(); doc; doc = await cursor.next()) {
            if (inSheet >= SHEET_ROWS) {
                await sheet.commit();
                startSheet();
            }
            const row = {};
            for (const col of template.columns) row[col.key] = resolveFieldValue(col.field, doc);
            styleRow(sheet.addRow(row)).commit();
            inSheet += 1;
            total += 1;
        }
        await sheet.commit();
        return total;
    } finally {
        try { await cursor.close(); } catch { /* already closed */ }
    }
}

/**
 * One summary template: one row per group, totals as numbers (amounts in major units).
 * Lazy require: reportSummary.service imports this module for its filters.
 */
async function writeSummarySheet(workbook, usedNames, bodyFilters, template) {
    const summaryService = require('./reportSummary.service');
    const summary = await summaryService.getSummary(bodyFilters, template, { limit: summaryService.EXPORT_ROW_LIMIT });
    const sheet = workbook.addWorksheet(templateSheetName(template.name, usedNames));
    sheet.columns = summary.columns.map(col => ({ header: col.label, key: col.key, width: Math.max(10, Math.round(col.width / 7)) }));
    styleHeader(sheet);
    for (const row of summary.rows) styleRow(sheet.addRow(row)).commit();
    if (summary.truncated && summary.columns.length) {
        sheet.addRow({}).commit();
        styleRow(sheet.addRow({ [summary.columns[0].key]: `Only the first ${summary.rowLimit} groups are included. Narrow the filters for the rest.` })).commit();
    }
    await sheet.commit();
    return summary.rows.length;
}

/**
 * Streams a workbook with one sheet per Report Config template into `output`. A column template's
 * sheet holds its columns (custom label / order / width) for every order matching the filters;
 * personal data is masked by the catalog. Every column template gets its own cursor so a large
 * result is never held in memory, and an empty result still gets its header row. A summary
 * template's sheet holds its group-by rows and totals.
 *
 * @param {Object} bodyFilters - same shape as the Transactions page filters
 * @param {Array} templates - hydrated templates (reportTemplate.service#hydrate)
 * @param {import('stream').Writable} output
 * @returns {Promise<number>} rows written per sheet (all sheets hold the same rows)
 */
async function writeTemplatedWorkbook(bodyFilters, templates, output, sortby = 'createdAt', sortdirection = -1) {
    try {
        const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: output, useStyles: true, useSharedStrings: false });
        const usedNames = new Set();
        let rowsPerSheet = 0;

        for (const template of templates.filter(t => t.kind !== 'section')) {
            rowsPerSheet = template.kind === 'summary'
                ? await writeSummarySheet(workbook, usedNames, bodyFilters, template)
                : await writeColumnsSheet(workbook, usedNames, bodyFilters, template, sortby, sortdirection);
        }

        await workbook.commit();
        return rowsPerSheet;
    } catch (error) {
        console.error('Error writing templated transactions workbook:', error);
        throw new Error(`Failed to write templated transactions workbook: ${error.message}`);
    }
}

/** Runs a workbook writer into memory. Resolves once the writer has finished the stream. */
async function collectWorkbook(write) {
    const sink = new PassThrough();
    const chunks = [];
    sink.on('data', chunk => chunks.push(chunk));
    const finished = new Promise((resolve, reject) => {
        sink.on('end', resolve);
        sink.on('error', reject);
    });
    const recordCount = await write(sink);
    await finished;
    return { buffer: Buffer.concat(chunks), recordCount };
}

/**
 * The Payment Transaction Report workbook for the given templates, in memory (scheduled e-mails).
 * @returns {Promise<{ buffer: Buffer, recordCount: number }>}
 */
async function buildTemplatedWorkbookBuffer(bodyFilters, templates, sortby = 'createdAt', sortdirection = -1) {
    try {
        return await collectWorkbook(sink => writeTemplatedWorkbook(bodyFilters, templates, sink, sortby, sortdirection));
    } catch (error) {
        console.error('Error building templated workbook buffer:', error);
        throw new Error(`Failed to build templated workbook buffer: ${error.message}`);
    }
}

/**
 * Builds the Payments > Transactions workbook in memory (used for e-mail attachments).
 * @param {Object} bodyFilters - same shape as the Transactions page filters
 * @returns {Promise<{ buffer: Buffer, recordCount: number }>}
 */
async function buildTransactionsWorkbookBuffer(bodyFilters, sortby = 'createdAt', sortdirection = -1) {
    const cursor = openTransactionsCursor(bodyFilters, sortby, sortdirection);
    try {
        const first = await cursor.next();
        return await collectWorkbook(sink => writeTransactionsWorkbook(cursor, first, sink));
    } catch (error) {
        console.error('Error building transactions workbook buffer:', error);
        throw new Error(`Failed to build transactions workbook buffer: ${error.message}`);
    } finally {
        try { await cursor.close(); } catch { /* already closed */ }
    }
}

/**
 * Maps a Reports Server schedule's runtime filters to the Transactions page filter shape.
 * Dates are whole IST days; merchant/currency are optional.
 * @param {Object} scheduleFilters - { from_date, to_date, merchant_id, curr_code } (dates 'YYYY-MM-DD')
 */
/** The merchants a schedule is limited to (`merchant_ids` plus a legacy `merchant_id`): how many were named and the valid ObjectIds among them. */
function scheduleMerchantIds(scheduleFilters = {}) {
    const raw = [
        ...(Array.isArray(scheduleFilters.merchant_ids) ? scheduleFilters.merchant_ids : []),
        scheduleFilters.merchant_id,
    ];
    const unique = [...new Set(raw.filter(Boolean).map(String))];
    return {
        requested: unique.length,
        valid: unique
            .filter((id) => mongoose.Types.ObjectId.isValid(id))
            .map((id) => new mongoose.Types.ObjectId(id)),
    };
}

function buildScheduleFilters(scheduleFilters = {}) {
    const filters = {};
    const range = {};
    if (scheduleFilters.from_date) range.$gte = moment.tz(scheduleFilters.from_date, 'YYYY-MM-DD', TIMEZONE).startOf('day').toISOString();
    if (scheduleFilters.to_date) range.$lte = moment.tz(scheduleFilters.to_date, 'YYYY-MM-DD', TIMEZONE).endOf('day').toISOString();
    if (range.$gte || range.$lte) filters.createdAt = range;
    // A schedule can cover several merchants (`merchant_ids`) or, as older ones do, a single `merchant_id`.
    // No merchant at all means every merchant.
    // If merchants were named but none is a usable id, match nothing rather than widening to every merchant.
    const { requested, valid } = scheduleMerchantIds(scheduleFilters);
    if (valid.length === 1) filters['merchant.id'] = valid[0];
    else if (valid.length > 1 || requested > 0) filters['merchant.id'] = { $in: valid };
    if (scheduleFilters.curr_code) filters.curr_code = scheduleFilters.curr_code;
    return filters;
}

module.exports = {
    txExportFilters,
    txExportPipeline,
    txExportRow,
    openTransactionsCursor,
    hasTransactions,
    countTransactions,
    writeTransactionsWorkbook,
    writeTemplatedWorkbook,
    buildTransactionsWorkbookBuffer,
    buildTemplatedWorkbookBuffer,
    buildScheduleFilters,
};
