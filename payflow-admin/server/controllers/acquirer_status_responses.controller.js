// server/controllers/acquirer_status_responses.controller.js
//
// Masters → Acquirer Status Responses (collection: txn_acquirer_status_responses,
// the acquirer's raw answer to a transaction status check, written by the
// payment API, one row per transaction).
//   POST /api/acquirer-status-responses/list     paginated, filtered rows (without raw_response)
//   GET  /api/acquirer-status-responses/options  filter dropdown values
//   POST /api/acquirer-status-responses/get      one row in full, for the View popup
//   POST /api/acquirer-status-responses/export   all filtered rows (capped) for CSV/PDF
//   POST /api/acquirer-status-responses/delete   delete selected rows by id
//   POST /api/acquirer-status-responses/delete-matching  delete every row matching
//        the filters, capped at the `as_of` time the list was loaded
// List/get/export need page access; delete also needs the "Delete" action and
// export the "Export" action (checked in the routes file).
'use strict';

const mongoose = require('mongoose');
const StatusResponses = require('../models/txn_acquirer_status_responses');
const Merchant = require('../models/merchant');
const Acquirer = require('../models/acquirer');

const MAX_PAGE_SIZE = 100;
const MAX_EXPORT_ROWS = 5000;
const MAX_DELETE_IDS = 500;
// raw_response averages ~3.5 KB (up to ~17 KB): the list leaves it out, the
// View popup (POST /get) loads it for one row.
const LIST_PROJECTION = { raw_response: 0 };
// raw_response in an export is cut so 5,000 rows stay a sensible file.
const EXPORT_LONG_CHARS = 2000;

// Text filters (case-insensitive "contains"): request key -> document path.
const TEXT_FILTERS = {
    trans_id: 'trans_id',
    merchant_order_token: 'merchant_order_token',
};

// Exact-match filters (multi-select dropdowns): request key -> document path.
const EXACT_FILTERS = {
    mid: 'mid',
    acquirer_id: 'acquirer_id',
};

// Paths the global search box looks in. raw_response is an object of varying
// shape and is not searchable.
const SEARCH_PATHS = ['trans_id', 'merchant_order_token', 'mid'];

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Row count for `query`. With no filters it reads the collection's stored
 * count: countDocuments({}) would scan every row, and the page opens that way.
 */
function countRows(query) {
    return Object.keys(query).length === 0
        ? StatusResponses.estimatedDocumentCount()
        : StatusResponses.countDocuments(query);
}

/** Plain trimmed string, capped, or '' for anything that is not a string/number. */
function cleanString(value, max = 200) {
    if (typeof value === 'number') value = String(value);
    if (typeof value !== 'string') return '';
    return value.trim().slice(0, max);
}

/**
 * A date-range bound -> Date, or null.
 * The page sends full ISO times (the start / end of the day in the user's own
 * timezone), so the range matches the times the table shows. A bare
 * YYYY-MM-DD or DD/MM/YYYY is read as a day in the server's timezone
 * (`endOfDay` moves it to 23:59:59.999).
 */
function parseBound(value, endOfDay) {
    const s = cleanString(value, 40);
    if (!s) return null;
    if (/^\d{4}-\d{2}-\d{2}T/.test(s)) {
        const date = new Date(s);
        return Number.isNaN(date.getTime()) ? null : date;
    }
    let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    let y, mo, d;
    if (m) { [, y, mo, d] = m; } else {
        m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s);
        if (!m) return null;
        [, d, mo, y] = m;
    }
    const date = new Date(Number(y), Number(mo) - 1, Number(d));
    if (Number.isNaN(date.getTime())) return null;
    if (endOfDay) date.setHours(23, 59, 59, 999);
    return date;
}

/** Builds the Mongo query from the request body. Every field is optional. */
function buildQuery(body) {
    const filters = (body && typeof body.filters === 'object' && body.filters) || {};
    const query = {};

    for (const [key, path] of Object.entries(TEXT_FILTERS)) {
        const v = cleanString(filters[key]);
        if (v) query[path] = { $regex: escapeRegex(v), $options: 'i' };
    }
    // Dropdowns are multi-select: a string or an array of strings.
    for (const [key, path] of Object.entries(EXACT_FILTERS)) {
        const raw = filters[key];
        const values = [...new Set((Array.isArray(raw) ? raw.slice(0, 200) : [raw]).map((v) => cleanString(v)).filter(Boolean))];
        if (values.length === 1) query[path] = values[0];
        else if (values.length > 1) query[path] = { $in: values };
    }

    const from = parseBound(filters.from_date, false);
    const to = parseBound(filters.to_date, true);
    if (from || to) {
        query.created_at = {};
        if (from) query.created_at.$gte = from;
        if (to) query.created_at.$lte = to;
    }

    const search = cleanString(body && body.search, 100);
    if (search) {
        const re = { $regex: escapeRegex(search), $options: 'i' };
        query.$or = SEARCH_PATHS.map((p) => ({ [p]: re }));
    }
    return query;
}

function buildSort(body) {
    // Newest first unless asked otherwise; created_at alone so Mongo walks the
    // { created_at: -1 } index instead of sorting in memory.
    return { created_at: Number(body && body.sortdirection) === 1 ? 1 : -1 };
}

/** mid -> merchant name for the given rows (one query). */
async function merchantNames(rows) {
    const mids = [...new Set(rows.map((r) => r.mid).filter((v) => typeof v === 'string' && v))];
    if (!mids.length) return new Map();
    const merchants = await Merchant.find({ mid: { $in: mids } }, { mid: 1, name: 1 }).lean();
    return new Map(merchants.map((m) => [m.mid, m.name]));
}

/** acquirer_id -> { name, code } for the given rows (one query). */
async function acquirerNames(rows) {
    const ids = [...new Set(rows.map((r) => r.acquirer_id)
        .filter((v) => typeof v === 'string' && mongoose.Types.ObjectId.isValid(v)))];
    if (!ids.length) return new Map();
    const acquirers = await Acquirer.find({ _id: { $in: ids } }, { name: 1, code: 1 }).lean();
    return new Map(acquirers.map((a) => [String(a._id), { name: a.name || '', code: a.code || '' }]));
}

async function lookups(rows) {
    const [merchants, acquirers] = await Promise.all([merchantNames(rows), acquirerNames(rows)]);
    return { merchants, acquirers };
}

const str = (v) => (v === undefined || v === null ? '' : String(v));
const cut = (s, n) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** raw_response as JSON text (it is stored as an object; older rows may hold text). */
function responseText(value) {
    if (value === undefined || value === null) return '';
    if (typeof value === 'string') return value;
    try {
        return JSON.stringify(value);
    } catch {
        return str(value);
    }
}

/**
 * Flattens a stored document into the row shape the page shows and exports.
 * `longChars` cuts raw_response (null keeps it whole); the list never loads it.
 */
function toRow(doc, names, longChars) {
    const mid = str(doc.mid);
    const acqId = str(doc.acquirer_id);
    const acq = (acqId && names.acquirers.get(acqId)) || null;
    const raw = responseText(doc.raw_response);
    return {
        _id: String(doc._id),
        created_at: doc.created_at || null,
        trans_id: str(doc.trans_id),
        merchant_order_token: str(doc.merchant_order_token),
        mid,
        merchant_name: (mid && names.merchants.get(mid)) || '',
        acquirer_id: acqId,
        acquirer_name: acq ? acq.name : '',
        acquirer_code: acq ? acq.code : '',
        raw_response: longChars ? cut(raw, longChars) : raw,
    };
}

module.exports.list = async function list(req, res) {
    try {
        const body = req.body || {};
        const page = Math.max(1, parseInt(body.page, 10) || 1);
        const pagesize = Math.min(MAX_PAGE_SIZE, Math.max(1, parseInt(body.pagesize, 10) || 10));
        const query = buildQuery(body);

        // Server time of this snapshot; "delete all matching" sends it back so
        // rows written after the page loaded are not deleted.
        const asOf = new Date();
        const [docs, totalItems] = await Promise.all([
            StatusResponses.find(query, LIST_PROJECTION).sort(buildSort(body)).skip((page - 1) * pagesize).limit(pagesize).lean(),
            countRows(query),
        ]);
        const names = await lookups(docs);

        return res.status(200).json({
            status: true,
            data: {
                items: docs.map((d) => toRow(d, names, null)),
                pagination: { page, pageSize: pagesize, totalItems, totalPages: Math.ceil(totalItems / pagesize) },
                asOf: asOf.toISOString(),
            },
        });
    } catch (err) {
        console.error('[acquirer_status_responses.list]', err);
        return res.status(500).json({ status: false, message: 'Could not load acquirer status responses' });
    }
};

/** Filter dropdown values: the merchants and acquirers present in the collection. */
module.exports.options = async function options(req, res) {
    try {
        const [mids, acquirerIds] = await Promise.all([
            StatusResponses.distinct('mid'),
            StatusResponses.distinct('acquirer_id'),
        ]);
        const clean = (arr) => arr.filter((v) => typeof v === 'string' && v).sort();
        const merchantIds = clean(mids);
        const acqIds = clean(acquirerIds);
        const names = await lookups([
            ...merchantIds.map((mid) => ({ mid })),
            ...acqIds.map((acquirer_id) => ({ acquirer_id })),
        ]);
        const acquirers = acqIds
            .map((id) => ({ id, name: (names.acquirers.get(id) || {}).name || '' }))
            .sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id));
        return res.status(200).json({
            status: true,
            data: {
                merchants: merchantIds.map((mid) => ({ mid, name: names.merchants.get(mid) || '' })),
                acquirers,
            },
        });
    } catch (err) {
        console.error('[acquirer_status_responses.options]', err);
        return res.status(500).json({ status: false, message: 'Could not load filter options' });
    }
};

/** One row with raw_response in full. */
module.exports.getOne = async function getOne(req, res) {
    try {
        const id = req.body && req.body.id;
        if (typeof id !== 'string' || !mongoose.Types.ObjectId.isValid(id)) {
            return res.status(400).json({ status: false, message: 'Invalid record id' });
        }
        const doc = await StatusResponses.findById(id).lean();
        if (!doc) {
            return res.status(404).json({ status: false, message: 'Record not found. It may have been deleted.' });
        }
        const names = await lookups([doc]);
        return res.status(200).json({ status: true, data: toRow(doc, names, null) });
    } catch (err) {
        console.error('[acquirer_status_responses.get]', err);
        return res.status(500).json({ status: false, message: 'Could not load the record' });
    }
};

module.exports.exportRows = async function exportRows(req, res) {
    try {
        const body = req.body || {};
        const query = buildQuery(body);
        const totalItems = await countRows(query);
        const docs = await StatusResponses.find(query).sort(buildSort(body)).limit(MAX_EXPORT_ROWS).lean();
        const names = await lookups(docs);
        return res.status(200).json({
            status: true,
            data: {
                items: docs.map((d) => toRow(d, names, EXPORT_LONG_CHARS)),
                totalItems,
                truncated: totalItems > MAX_EXPORT_ROWS,
                limit: MAX_EXPORT_ROWS,
            },
        });
    } catch (err) {
        console.error('[acquirer_status_responses.export]', err);
        return res.status(500).json({ status: false, message: 'Could not export acquirer status responses' });
    }
};

const deletedMessage = (n) => `${n} record${n === 1 ? '' : 's'} deleted`;

module.exports.remove = async function remove(req, res) {
    try {
        const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids : [];
        const valid = [...new Set(ids.filter((id) => typeof id === 'string' && mongoose.Types.ObjectId.isValid(id)))];
        if (!valid.length) {
            return res.status(400).json({ status: false, message: 'Select at least one record to delete' });
        }
        if (valid.length > MAX_DELETE_IDS) {
            return res.status(400).json({ status: false, message: `You can delete at most ${MAX_DELETE_IDS} records at a time` });
        }
        const result = await StatusResponses.deleteMany({ _id: { $in: valid.map((id) => new mongoose.Types.ObjectId(id)) } });
        const n = result.deletedCount || 0;
        return res.status(200).json({ status: true, data: { deletedCount: n }, message: deletedMessage(n) });
    } catch (err) {
        console.error('[acquirer_status_responses.delete]', err);
        return res.status(500).json({ status: false, message: 'Could not delete records' });
    }
};

/**
 * Query for "delete all matching": the list filters, capped at as_of twice:
 *  - created_at <= as_of, and
 *  - _id older than as_of's second, so a row inserted after the list loaded is
 *    never matched, whatever its created_at.
 * Returns null when as_of is missing/invalid (refuse rather than delete newer rows).
 */
function buildDeleteMatchingQuery(body) {
    const raw = cleanString(body && body.as_of, 40);
    const asOf = raw ? new Date(raw) : null;
    if (!asOf || Number.isNaN(asOf.getTime())) return null;
    const query = buildQuery(body);
    const range = query.created_at || {};
    range.$lte = range.$lte && range.$lte < asOf ? range.$lte : asOf;
    query.created_at = range;
    query._id = { $lt: mongoose.Types.ObjectId.createFromTime(Math.floor(asOf.getTime() / 1000)) };
    return query;
}

module.exports.removeMatching = async function removeMatching(req, res) {
    try {
        const query = buildDeleteMatchingQuery(req.body || {});
        if (!query) {
            return res.status(400).json({ status: false, message: 'Reload the list and try again' });
        }
        const result = await StatusResponses.deleteMany(query);
        const n = result.deletedCount || 0;
        return res.status(200).json({ status: true, data: { deletedCount: n }, message: deletedMessage(n) });
    } catch (err) {
        console.error('[acquirer_status_responses.deleteMatching]', err);
        return res.status(500).json({ status: false, message: 'Could not delete records' });
    }
};

// Exposed for unit tests.
module.exports._countRows = countRows;
module.exports._buildDeleteMatchingQuery = buildDeleteMatchingQuery;
module.exports._buildQuery = buildQuery;
module.exports._buildSort = buildSort;
module.exports._toRow = toRow;
