// server/controllers/txn_user_agent_logs.controller.js
//
// Masters → User-Agent Logs (collection: txn_ip_audit_logs).
//   POST /api/txn-user-agent-logs/list    paginated, filtered, sorted rows
//   POST /api/txn-user-agent-logs/export  all filtered rows (capped) for CSV/PDF
//   POST /api/txn-user-agent-logs/delete  delete selected rows by id
//   POST /api/txn-user-agent-logs/delete-matching  delete every row matching the
//        filters, capped at the `as_of` time the list was loaded
// List/export need page access; delete also needs the "Delete" action and
// export the "Export" action (checked in the routes file).
'use strict';

const mongoose = require('mongoose');
const TxnIpAuditLogs = require('../models/txn_ip_audit_logs');
const Merchant = require('../models/merchant');

const MAX_PAGE_SIZE = 100;
const MAX_EXPORT_ROWS = 10000;
const MAX_DELETE_IDS = 500;

// Text filters (case-insensitive "contains"): request key -> document path.
const TEXT_FILTERS = {
    trans_id: 'trans_id',
    merchant_order_token: 'merchant_order_token',
    ip_address: 'user_agent_details.ip_address',
    x_client_ip_address: 'user_agent_details.x_client_ip_address',
    client_name: 'user_agent_details.client.name',
    client_version: 'user_agent_details.client.version',
};

// Exact-match filters (multi-select dropdowns): request key -> document path.
const EXACT_FILTERS = {
    type: 'type',
    mid: 'mid',
    client_type: 'user_agent_details.client.type',
    device_type: 'user_agent_details.device.type',
};

// Paths the global search box looks in.
const SEARCH_PATHS = ['type', 'mid', ...Object.values(TEXT_FILTERS),
    'user_agent_details.client.type', 'user_agent_details.device.type'];

// Sortable columns (table key -> document path).
const SORT_FIELDS = {
    created_at: 'created_at',
    type: 'type',
    mid: 'mid',
    trans_id: 'trans_id',
    merchant_order_token: 'merchant_order_token',
    ip_address: 'user_agent_details.ip_address',
    x_client_ip_address: 'user_agent_details.x_client_ip_address',
    client_name: 'user_agent_details.client.name',
    client_version: 'user_agent_details.client.version',
    client_type: 'user_agent_details.client.type',
    device_type: 'user_agent_details.device.type',
};

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Plain trimmed string, capped, or '' for anything that is not a string/number. */
function cleanString(value, max = 200) {
    if (typeof value === 'number') value = String(value);
    if (typeof value !== 'string') return '';
    return value.trim().slice(0, max);
}

/** YYYY-MM-DD or DD/MM/YYYY -> Date, or null. `endOfDay` moves to 23:59:59.999. */
function parseDay(value, endOfDay) {
    const s = cleanString(value, 30);
    if (!s) return null;
    let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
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
        const values = [...new Set((Array.isArray(raw) ? raw.slice(0, 100) : [raw]).map((v) => cleanString(v)).filter(Boolean))];
        if (values.length === 1) query[path] = values[0];
        else if (values.length > 1) query[path] = { $in: values };
    }

    const from = parseDay(filters.from_date, false);
    const to = parseDay(filters.to_date, true);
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
    const path = SORT_FIELDS[cleanString(body && body.sortby, 50)] || 'created_at';
    const dir = Number(body && body.sortdirection) === 1 ? 1 : -1;
    // created_at alone, so Mongo walks the { created_at: -1 } index instead of
    // sorting the whole collection in memory (a { created_at, _id } sort cannot
    // use that index). Other columns get _id as a tie-breaker for stable paging.
    return path === 'created_at' ? { created_at: dir } : { [path]: dir, _id: dir };
}

/** mid -> merchant name for the given rows (one query). */
async function merchantNames(rows) {
    const mids = [...new Set(rows.map((r) => r.mid).filter(Boolean))];
    if (!mids.length) return new Map();
    const merchants = await Merchant.find({ mid: { $in: mids } }, { mid: 1, name: 1 }).lean();
    return new Map(merchants.map((m) => [m.mid, m.name]));
}

/** IP field as display text: the payment API stores a string or an array of hops. */
function ipText(value) {
    if (Array.isArray(value)) return value.filter((v) => typeof v === 'string' && v).join(', ');
    return typeof value === 'string' ? value : '';
}

/** Flattens a stored document into the row shape the page shows and exports. */
function toRow(doc, names) {
    const ua = doc.user_agent_details || {};
    const client = ua.client || {};
    const device = ua.device || {};
    return {
        _id: String(doc._id),
        type: doc.type || '',
        mid: doc.mid || '',
        merchant_name: (doc.mid && names.get(doc.mid)) || '',
        trans_id: doc.trans_id || '',
        merchant_order_token: doc.merchant_order_token || '',
        ip_address: ipText(ua.ip_address),
        x_client_ip_address: ipText(ua.x_client_ip_address),
        client_name: client.name || '',
        client_version: client.version || '',
        client_type: client.type || '',
        device_type: device.type || '',
        created_at: doc.created_at || null,
    };
}

module.exports.list = async function list(req, res) {
    try {
        const body = req.body || {};
        const page = Math.max(1, parseInt(body.page, 10) || 1);
        const pagesize = Math.min(MAX_PAGE_SIZE, Math.max(1, parseInt(body.pagesize, 10) || 10));
        const query = buildQuery(body);

        // Server time of this snapshot; "delete all matching" sends it back so
        // logs the payment API writes after the page loaded are not deleted.
        const asOf = new Date();
        const [docs, totalItems] = await Promise.all([
            TxnIpAuditLogs.find(query).sort(buildSort(body)).skip((page - 1) * pagesize).limit(pagesize).lean(),
            TxnIpAuditLogs.countDocuments(query),
        ]);
        const names = await merchantNames(docs);

        return res.status(200).json({
            status: true,
            data: {
                items: docs.map((d) => toRow(d, names)),
                pagination: { page, pageSize: pagesize, totalItems, totalPages: Math.ceil(totalItems / pagesize) },
                asOf: asOf.toISOString(),
            },
        });
    } catch (err) {
        console.error('[txn_user_agent_logs.list]', err);
        return res.status(500).json({ status: false, message: 'Could not load user-agent logs' });
    }
};

/** Filter dropdown values: the transaction types, client/device types and merchants present in the collection. */
module.exports.options = async function options(req, res) {
    try {
        const [types, clientTypes, deviceTypes, mids] = await Promise.all([
            TxnIpAuditLogs.distinct('type'),
            TxnIpAuditLogs.distinct('user_agent_details.client.type'),
            TxnIpAuditLogs.distinct('user_agent_details.device.type'),
            TxnIpAuditLogs.distinct('mid'),
        ]);
        const names = await merchantNames(mids.map((mid) => ({ mid })));
        const clean = (arr) => arr.filter((v) => typeof v === 'string' && v).sort();
        return res.status(200).json({
            status: true,
            data: {
                types: clean(types),
                client_types: clean(clientTypes),
                device_types: clean(deviceTypes),
                merchants: clean(mids).map((mid) => ({ mid, name: names.get(mid) || '' })),
            },
        });
    } catch (err) {
        console.error('[txn_user_agent_logs.options]', err);
        return res.status(500).json({ status: false, message: 'Could not load filter options' });
    }
};

module.exports.exportRows = async function exportRows(req, res) {
    try {
        const body = req.body || {};
        const query = buildQuery(body);
        const totalItems = await TxnIpAuditLogs.countDocuments(query);
        const docs = await TxnIpAuditLogs.find(query).sort(buildSort(body)).limit(MAX_EXPORT_ROWS).lean();
        const names = await merchantNames(docs);
        return res.status(200).json({
            status: true,
            data: {
                items: docs.map((d) => toRow(d, names)),
                totalItems,
                truncated: totalItems > MAX_EXPORT_ROWS,
                limit: MAX_EXPORT_ROWS,
            },
        });
    } catch (err) {
        console.error('[txn_user_agent_logs.export]', err);
        return res.status(500).json({ status: false, message: 'Could not export user-agent logs' });
    }
};

module.exports.remove = async function remove(req, res) {
    try {
        const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids : [];
        const valid = [...new Set(ids.filter((id) => typeof id === 'string' && mongoose.Types.ObjectId.isValid(id)))];
        if (!valid.length) {
            return res.status(400).json({ status: false, message: 'Select at least one log to delete' });
        }
        if (valid.length > MAX_DELETE_IDS) {
            return res.status(400).json({ status: false, message: `You can delete at most ${MAX_DELETE_IDS} logs at a time` });
        }
        const result = await TxnIpAuditLogs.deleteMany({ _id: { $in: valid.map((id) => new mongoose.Types.ObjectId(id)) } });
        const n = result.deletedCount || 0;
        return res.status(200).json({
            status: true,
            data: { deletedCount: n },
            message: `${n} log${n === 1 ? '' : 's'} deleted`,
        });
    } catch (err) {
        console.error('[txn_user_agent_logs.delete]', err);
        return res.status(500).json({ status: false, message: 'Could not delete logs' });
    }
};

/**
 * Query for "delete all matching": the list filters plus created_at <= as_of.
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
    return query;
}

module.exports.removeMatching = async function removeMatching(req, res) {
    try {
        const query = buildDeleteMatchingQuery(req.body || {});
        if (!query) {
            return res.status(400).json({ status: false, message: 'Reload the list and try again' });
        }
        const result = await TxnIpAuditLogs.deleteMany(query);
        const n = result.deletedCount || 0;
        return res.status(200).json({
            status: true,
            data: { deletedCount: n },
            message: `${n} log${n === 1 ? '' : 's'} deleted`,
        });
    } catch (err) {
        console.error('[txn_user_agent_logs.deleteMatching]', err);
        return res.status(500).json({ status: false, message: 'Could not delete logs' });
    }
};

// Exposed for unit tests.
module.exports._buildDeleteMatchingQuery = buildDeleteMatchingQuery;
module.exports._buildQuery = buildQuery;
module.exports._buildSort = buildSort;
module.exports._parseDay = parseDay;
module.exports._toRow = toRow;
