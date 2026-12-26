/**
 * Order Transaction Report Service (reports-server)
 * Mirrors the legacy /api/base/order-transaction-report async CSV flow while
 * keeping the implementation inside reports-server.
 */

const createCsvWriter = require('csv-writer').createObjectCsvWriter;
const path = require('path');
const fs = require('fs');
const moment = require('moment-timezone');
const mongoose = require('mongoose');

const ordersModel = require('../../models/order_model');
const orderTransactionReports = require('../../models/order_transaction_reports');

const UPLOAD_DIR = path.resolve(__dirname, '../../../uploads');
const TIMEZONE = 'Asia/Kolkata';

const SKIP_KEYS = new Set(['__v']);
const DIVIDE_BY_100 = new Set(['amount', 'prev_amount']);
const PINNED_FIRST = ['trans_id', 'merchant_order_token'];

function toHeaderLabel(key) {
  return key
    .replace(/\./g, ' ')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function isObjectId(value) {
  return (
    value != null &&
    typeof value === 'object' &&
    (
      value._bsontype === 'ObjectId' ||
      (value.constructor && value.constructor.name === 'ObjectId')
    )
  );
}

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
      flattenDocument(value, fullKey, result);
    } else {
      result[fullKey] = (DIVIDE_BY_100.has(key) && typeof value === 'number')
        ? value / 100
        : value;
    }
  }

  return result;
}

function buildMatchQuery(args) {
  const {
    from_date,
    to_date,
    status,
    acquirer,
    acquirer_code,
    acquirer_id,
    merchant,
    merchant_mid,
    merchant_id,
    curr_code
  } = args;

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

  if (status) matchQuery.status = status;
  if (curr_code) matchQuery.curr_code = curr_code;

  const acquirerValue = acquirer_code || acquirer || acquirer_id;
  if (acquirerValue) {
    matchQuery.$or = [
      { acquirer_id: acquirerValue },
      { acquirer: acquirerValue },
      { acquirer_name: acquirerValue }
    ];
  }

  if (merchant_mid || merchant) {
    matchQuery['merchant.mid'] = merchant_mid || merchant;
  } else if (merchant_id && mongoose.Types.ObjectId.isValid(merchant_id)) {
    matchQuery['merchant.id'] = new mongoose.Types.ObjectId(merchant_id);
  }

  return matchQuery;
}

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

async function generateOrderTransactionReport(args) {
  const { id } = args;
  const startTime = Date.now();

  try {
    if (!fs.existsSync(UPLOAD_DIR)) {
      fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    }

    const todayDate = moment().tz(TIMEZONE).format('YYYYMMDD');
    const fileName = `order_txn_${todayDate}${Date.now()}`;
    const filePath = path.join(UPLOAD_DIR, `${fileName}.csv`);
    const matchQuery = buildMatchQuery(args);

    // ── Pass 1: stream via cursor to discover the column set ─────────────
    const keySet = new Set();
    let rowCount = 0;

    let cursor = ordersModel.find(matchQuery).lean().cursor({ batchSize: BATCH_SIZE });
    for await (const order of cursor) {
      const row = flattenDocument(order);
      for (const key of Object.keys(row)) keySet.add(key);
      rowCount++;
    }

    if (rowCount === 0) {
      const schemaPaths = Object.keys(ordersModel.schema.paths).filter((p) => !SKIP_KEYS.has(p));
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

    PINNED_FIRST.forEach((key) => keySet.delete(key));
    const allKeys = [...PINNED_FIRST, ...keySet];

    // ── Pass 2: stream again, normalise + write in batches ───────────────
    const csvWriter = createCsvWriter({
      path: filePath,
      header: allKeys.map((key) => ({ id: key, title: toHeaderLabel(key) }))
    });

    let batch = [];
    cursor = ordersModel.find(matchQuery).sort({ _id: -1 }).lean().cursor({ batchSize: BATCH_SIZE });
    for await (const order of cursor) {
      const row = flattenDocument(order);
      const output = {};
      for (const key of allKeys) {
        output[key] = row[key] !== undefined ? row[key] : '';
      }
      batch.push(output);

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
}

function getFilePath(fileName) {
  if (!fileName || !/^[\w\-\.]+$/.test(fileName)) return null;

  const filePath = path.resolve(UPLOAD_DIR, fileName);
  if (!filePath.startsWith(UPLOAD_DIR)) return null;
  if (!fs.existsSync(filePath)) return null;

  return filePath;
}

module.exports = {
  buildMatchQuery,
  flattenDocument,
  generateOrderTransactionReport,
  getFilePath,
  toHeaderLabel,
  UPLOAD_DIR
};
