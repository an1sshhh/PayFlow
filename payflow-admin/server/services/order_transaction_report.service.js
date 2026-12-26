// Order Transaction Report Service (VP-2766)
// Fully dynamic CSV generation — columns are derived at runtime from actual document
// structure. Adding a new field to orderSchema automatically appears in the next report.

const createCsvWriter = require('csv-writer').createObjectCsvWriter;
const path = require('path');
const fs = require('fs');
const moment = require('moment-timezone');

const orders_model = require('../models/order_model');
const orderTransactionReports = require('../models/order_transaction_reports');

const UPLOAD_DIR = path.resolve(__dirname, '../../uploads');
const TIMEZONE = 'Asia/Kolkata';

// Keys to exclude from CSV output (internal Mongoose / MongoDB fields)
const SKIP_KEYS = new Set(['__v']);

// Numeric fields stored as integer × 100 that should be divided before export
const DIVIDE_BY_100 = new Set(['amount', 'prev_amount']);

// Columns that must appear first in the CSV, in this order.
// Add any future priority columns here — everything else follows dynamically.
const PINNED_FIRST = ['trans_id', 'merchant_order_token'];

/**
 * Convert a dot-notation key like "fees_details.percent_fees"
 * into a readable CSV header like "Fees Details Percent Fees".
 */
function toHeaderLabel(key) {
    return key
        .replace(/\./g, ' ')
        .replace(/_/g, ' ')
        .replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Duck-type check for Mongoose / BSON ObjectId */
function isObjectId(value) {
    return (
        value != null &&
        typeof value === 'object' &&
        (value._bsontype === 'ObjectId' ||
            (value.constructor && value.constructor.name === 'ObjectId'))
    );
}

/**
 * Flatten an array value to a single CSV-safe string.
 *  - Empty array          → ''
 *  - Array of primitives  → joined with " | "
 *  - Array of Dates       → formatted dates joined with " | "
 *  - Array of objects     → each object fully flattened then JSON-stringified, joined with " | "
 *  - Array of arrays      → JSON-stringified
 */
function flattenArray(arr) {
    if (!arr || arr.length === 0) return '';
    return arr.map((item) => {
        if (item === null || item === undefined) return '';
        if (item instanceof Date) return moment(item).tz(TIMEZONE).format('DD/MM/YYYY HH:mm:ss');
        if (Array.isArray(item)) return JSON.stringify(item);
        if (typeof item === 'object') return JSON.stringify(flattenDocument(item));
        return String(item);
    }).join(' | ');
}

/**
 * Recursively flatten a single document into a flat key→value map.
 *
 * Rules:
 *  - Dates                  → "DD/MM/YYYY HH:mm:ss" (IST)
 *  - ObjectId               → String(value)
 *  - Plain object           → recurse with dotted prefix
 *  - Array<primitive>       → joined with " | "
 *  - Array<Date>            → formatted dates joined with " | "
 *  - Array<object>          → each item flattened → JSON-stringified, joined with " | "
 *  - Array<array>           → JSON-stringified
 *  - Primitives             → as-is  (DIVIDE_BY_100 fields are divided by 100)
 */
function flattenDocument(doc, prefix = '', result = {}) {
    if (doc === null || doc === undefined || typeof doc !== 'object') return result;

    for (const [key, value] of Object.entries(doc)) {
        if (SKIP_KEYS.has(key)) continue;

        const fullKey = prefix ? `${prefix}.${key}` : key;

        if (value === null || value === undefined) {
            result[fullKey] = '';
        } else if (value instanceof Date) {
            result[fullKey] = moment(value).tz(TIMEZONE).format('DD/MM/YYYY HH:mm:ss');
        } else if (Buffer.isBuffer(value)) {
            result[fullKey] = value.toString('hex');
        } else if (Array.isArray(value)) {
            result[fullKey] = flattenArray(value);
        } else if (isObjectId(value)) {
            result[fullKey] = String(value);
        } else if (typeof value === 'object') {
            // Plain nested object — recurse deeper
            flattenDocument(value, fullKey, result);
        } else {
            // Primitive
            result[fullKey] = (DIVIDE_BY_100.has(key) && typeof value === 'number')
                ? value / 100
                : value;
        }
    }

    return result;
}

// Export helpers so other modules (e.g. controller export endpoint) can reuse them.
module.exports.flattenDocument = flattenDocument;
module.exports.toHeaderLabel = toHeaderLabel;

/**
 * Main export: generate the CSV for the given filter args.
 *
 * Three-pass strategy:
 *  1. Fetch all matching orders and flatten every document into a plain key→value map.
 *  2. Walk all flattened rows to collect the UNION of every key that actually appears
 *     in the data (handles Mixed / dynamic sub-documents that vary per document).
 *  3. Normalise every row to the full key set (missing keys → '') and write the CSV.
 *
 * Adding a new field to orderSchema (or any nested object) automatically shows up
 * as a column in the next generated report — zero code changes required.
 */
// Rows are fetched and written to disk in chunks of this size, so the process
// never has to hold more than one batch's worth of flattened documents (plus
// the CSV-string for that batch) in memory at once. Without this, a wide date
// range (a year+ of orders) loads every matching document into a single array,
// flattens all of them, and hands csv-writer one multi-hundred-MB string to
// stringify + write in one shot — that's what was spiking memory and crashing
// the whole Node process (taking every other in-flight request down with it).
const BATCH_SIZE = 2000;

// CSV write batch size: how many rows to accumulate before flushing to disk
// Larger batches = fewer disk I/O operations = faster CSV generation
// With 2K rows/batch written to CSV 5 times per pass, writing becomes the bottleneck.
// Accumulate to 10K rows before writing to reduce I/O overhead by ~5x.
const CSV_WRITE_BATCH_SIZE = 10000;

module.exports.generateOrderTransactionReport = async function (args) {
    const { from_date, to_date, status, acquirer, merchant, id } = args;
    const startTime = Date.now();

    try {
        if (!fs.existsSync(UPLOAD_DIR)) {
            fs.mkdirSync(UPLOAD_DIR, { recursive: true });
        }

        const todayDate = moment().tz(TIMEZONE).format('YYYYMMDD');
        const fileName  = `order_txn_${todayDate}${Date.now()}`;
        const filePath  = `${UPLOAD_DIR}/${fileName}.csv`;

        // ── Build match query ────────────────────────────────────────────────
        const matchQuery = {};

        if (from_date) {
            matchQuery.createdAt = {
                ...matchQuery.createdAt,
                $gte: new Date(moment(from_date).tz(TIMEZONE).startOf('day').toISOString())
            };
        }
        if (to_date) {
            matchQuery.createdAt = {
                ...matchQuery.createdAt,
                $lte: new Date(moment(to_date).tz(TIMEZONE).endOf('day').toISOString())
            };
        }
        if (status)   matchQuery.status = status;
        if (acquirer) matchQuery.acquirer_id = acquirer;
        if (merchant) matchQuery['merchant.mid'] = merchant;

        // ── Pass 1: stream via cursor to discover the column set ─────────────
        const keySet = new Set();
        let rowCount = 0;

        let cursor = orders_model.find(matchQuery).lean().cursor({ batchSize: BATCH_SIZE });
        for await (const order of cursor) {
            const row = flattenDocument(order);
            for (const key of Object.keys(row)) keySet.add(key);
            rowCount++;
        }

        // Empty result: write a header-only CSV derived from the Mongoose schema paths
        if (rowCount === 0) {
            const schemaPaths = Object.keys(orders_model.schema.paths).filter(
                (p) => !SKIP_KEYS.has(p)
            );
            const csvWriter = createCsvWriter({
                path: filePath,
                header: schemaPaths.map((p) => ({ id: p, title: toHeaderLabel(p) }))
            });
            await csvWriter.writeRecords([]);

            await orderTransactionReports.updateOne(
                { _id: id },
                { $set: { fileName: `${fileName}.csv`, status: 'COMPLETED' } }
            );
            return;
        }

        PINNED_FIRST.forEach((k) => keySet.delete(k));
        const allKeys = [...PINNED_FIRST, ...keySet];

        // ── Pass 2: stream again, normalise + write in batches ───────────────
        const csvWriter = createCsvWriter({
            path: filePath,
            header: allKeys.map((k) => ({ id: k, title: toHeaderLabel(k) }))
        });

        let batch = [];
        cursor = orders_model.find(matchQuery).sort({ _id: -1 }).lean().cursor({ batchSize: BATCH_SIZE });
        for await (const order of cursor) {
            const row = flattenDocument(order);
            const out = {};
            for (const key of allKeys) {
                out[key] = row[key] !== undefined ? row[key] : '';
            }
            batch.push(out);

            // Write to disk in larger batches to reduce I/O overhead
            if (batch.length >= CSV_WRITE_BATCH_SIZE) {
                await csvWriter.writeRecords(batch);
                batch = [];
            }
        }
        if (batch.length > 0) {
            await csvWriter.writeRecords(batch);
        }

        const elapsedSeconds = Math.round((Date.now() - startTime) / 1000);
        await orderTransactionReports.updateOne(
            { _id: id },
            { $set: { fileName: `${fileName}.csv`, status: 'COMPLETED' } }
        );

    } catch (error) {
        const elapsedSeconds = Math.round((Date.now() - startTime) / 1000);
        await orderTransactionReports.updateOne(
            { _id: id },
            { $set: { status: 'FAILED' } }
        ).catch(() => {});
    }
};

