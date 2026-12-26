'use strict';

/**
 * One-time data migrations that run automatically when the server starts, for
 * environments where nobody can run a mongosh script by hand.
 *
 * Each migration runs ONCE per database: its id is recorded in the
 * `startup_migrations` collection. So a later manual change (e.g. an admin
 * removing an action in Admin Menu) is never undone on the next restart.
 *
 * Several server processes may start together: the first to insert the id
 * claims the migration; the others skip it. If a migration fails, its claim is
 * removed so it is retried on the next start. Migrations must be idempotent.
 */
const mongoose = require('mongoose');

const MIGRATIONS = [
    {
        // Same change as server/scripts/db-update-merchant-user-delete.mongosh.js:
        // the startup permission seed only inserts missing pages, so existing
        // pages need the new "Delete" action added.
        id: '2026-11-02-user-management-delete-permission',
        async run() {
            const PermissionMaster = require('../models/permission_master');
            const res = await PermissionMaster.updateMany(
                { panel: 'admin', label: { $in: ['Merchant User Management', 'User Management'] } },
                { $addToSet: { access: 'Delete' } }
            );
            return `permission_master: matched ${res.matchedCount}, modified ${res.modifiedCount}`;
        },
    },
    {
        // Masters → User-Agent Logs (txn_ip_audit_logs). Same change as
        // server/scripts/db-update-txn-user-agent-logs.mongosh.js.
        // (Replaces the never-deployed "2026-11-03-txn-user-agent-logs-page",
        // which used the earlier label "Transaction User-Agent Logs".)
        id: '2026-11-03-user-agent-logs-page',
        run: () => ensureTxnUserAgentLogsPage(require('../models/permission_master'), require('../models/role')),
    },
    {
        // Indexes for the User-Agent Logs page filters (merchant,
        // type) so they read only matching rows, newest first. Same change as
        // server/scripts/db-update-txn-user-agent-logs.mongosh.js.
        id: '2026-11-03-txn-ip-audit-logs-indexes',
        run: () => ensureTxnIpAuditLogsIndexes(mongoose.connection.db.collection('txn_ip_audit_logs')),
    },
    // "2026-12-08-kibana-logs-page" (Masters → Kibana Logs) was removed with the
    // page; the migration below takes the page out of databases where it ran.
    {
        // Same change as server/scripts/db-update-acquirer-status-responses.mongosh.js (STEP 1).
        id: '2026-12-15-remove-kibana-logs-page',
        run: () => removeAdminPage(require('../models/permission_master'), require('../models/role'), KIBANA_LOGS_PAGE),
    },
    {
        // Masters → Acquirer Status Responses (txn_acquirer_status_responses).
        // Same change as server/scripts/db-update-acquirer-status-responses.mongosh.js (STEP 2).
        id: '2026-12-15-acquirer-status-responses-page',
        run: () => ensureAdminPage(require('../models/permission_master'), require('../models/role'), ACQUIRER_STATUS_RESPONSES_PAGE),
    },
    {
        // Newest-first paging and the date filter of that page read the index
        // instead of the whole collection. Same change as the mongosh script (STEP 3).
        id: '2026-12-15-txn-acquirer-status-responses-indexes',
        run: () => ensureIndexes(
            mongoose.connection.db.collection('txn_acquirer_status_responses'),
            TXN_ACQUIRER_STATUS_RESPONSES_INDEXES,
        ),
    },
    {
        // World currencies (ISO 4217) from server/database/currencies.json:
        // inserts missing codes, updates name/symbol/decimals that differ,
        // skips the rest. Same change as
        // server/scripts/db-upsert-currencies.mongosh.js. Runs once, so later
        // admin edits to a currency are not undone on restart; to re-apply an
        // edited currencies.json, add a new entry with a new id.
        id: '2026-12-15-sync-iso4217-currencies',
        run: () => syncCurrencies(require('../models/currencies'), require('../database/currencies.json')),
    },
];

const CURRENCY_FIELDS = ['name', 'symbol', 'decimals'];

/**
 * Makes `currencies` match `list` ([{ code, name, symbol, decimals }]), keyed
 * on code (case-insensitive): missing codes are inserted with status true;
 * existing ones get name/symbol/decimals set where they differ. Never changes
 * status, never deletes. Writes nothing when everything already matches.
 */
async function syncCurrencies(Currencies, list) {
    const norm = (code) => String(code || '').trim().toUpperCase();

    const existing = new Map();
    const docs = await Currencies.find({}, { code: 1, name: 1, symbol: 1, decimals: 1 }).lean();
    for (const doc of docs) {
        const k = norm(doc.code);
        if (!existing.has(k)) existing.set(k, []);
        existing.get(k).push(doc);
    }

    const ops = [];
    const seen = new Set();
    let inserted = 0, updated = 0, unchanged = 0;
    for (const c of list) {
        const code = norm(c.code);
        if (!code || seen.has(code)) continue;
        seen.add(code);

        const rows = existing.get(code);
        if (!rows) {
            ops.push({ insertOne: { document: { code, name: c.name, symbol: c.symbol, decimals: c.decimals, status: true } } });
            inserted++;
            continue;
        }
        for (const row of rows) {
            const set = {};
            for (const f of CURRENCY_FIELDS) {
                if (c[f] !== undefined && row[f] !== c[f]) set[f] = c[f];
            }
            if (Object.keys(set).length) {
                ops.push({ updateOne: { filter: { _id: row._id }, update: { $set: set } } });
                updated++;
            } else {
                unchanged++;
            }
        }
    }

    if (ops.length) await Currencies.bulkWrite(ops, { ordered: false });
    return `currencies: inserted ${inserted}, updated ${updated}, unchanged ${unchanged}`;
}

const TXN_IP_AUDIT_LOGS_INDEXES = [
    { key: { mid: 1, created_at: -1 }, name: 'mid_1_created_at_-1' },
    { key: { type: 1, created_at: -1 }, name: 'type_1_created_at_-1' },
];

/**
 * createIndex is a no-op when the same index already exists, so this is safe
 * to re-run. On MongoDB 4.2+ the build holds an exclusive lock only briefly at
 * the start and end, so the payment API keeps writing while it builds.
 */
async function ensureIndexes(collection, indexes) {
    const names = [];
    for (const idx of indexes) {
        names.push(await collection.createIndex(idx.key, { name: idx.name }));
    }
    return `${collection.collectionName || 'collection'} indexes: ${names.join(', ')}`;
}

function ensureTxnIpAuditLogsIndexes(collection) {
    return ensureIndexes(collection, TXN_IP_AUDIT_LOGS_INDEXES);
}

const TXN_ACQUIRER_STATUS_RESPONSES_INDEXES = [
    { key: { created_at: -1 }, name: 'created_at_-1' },
];

/** Renames the page's old labels to the current one inside role.access (both role formats). */
async function renameInRoles(Role, p) {
    if (!p.oldLabels.length) return 0;
    const old = { $in: p.oldLabels };
    // Hierarchical format: access[] = groups, each with children[] pages.
    const nested = await Role.updateMany(
        { 'access.children.title': old },
        { $set: { 'access.$[].children.$[page].title': p.label } },
        { arrayFilters: [{ 'page.title': old }], strict: false }
    );
    // Flat format: access[] = pages.
    const flat = await Role.updateMany(
        { 'access.title': old },
        { $set: { 'access.$[page].title': p.label } },
        { arrayFilters: [{ 'page.title': old }], strict: false }
    );
    return (nested.modifiedCount || 0) + (flat.modifiedCount || 0);
}

const TXN_UA_LOGS_PAGE = {
    panel: 'admin',
    pageId: 'txn-user-agent-logs',
    parentId: 'grp-masters',
    label: 'User-Agent Logs',
    // Earlier names of the page; renamed to `label` wherever they are stored.
    oldLabels: ['Transaction User-Agent Logs'],
    route: '/txn-user-agent-logs',
    actions: ['View', 'Delete', 'Export'],
};

// Removed page: only its identifiers are kept, for removeAdminPage.
const KIBANA_LOGS_PAGE = {
    panel: 'admin',
    pageId: 'kibana-logs',
    label: 'Kibana Logs',
    route: '/kibana-logs',
};

const ACQUIRER_STATUS_RESPONSES_PAGE = {
    panel: 'admin',
    pageId: 'acquirer-status-responses',
    parentId: 'grp-masters',
    label: 'Acquirer Status Responses',
    oldLabels: [],
    route: '/acquirer-status-responses',
    actions: ['View', 'Delete', 'Export'],
};

function ensureTxnUserAgentLogsPage(PermissionMaster, Role) {
    return ensureAdminPage(PermissionMaster, Role, TXN_UA_LOGS_PAGE);
}

/**
 * Makes sure the admin permission_master row for page `p` exists with its
 * actions (e.g. View / Delete / Export) and the current label, so it shows in
 * Routing Pages, Role Management and the sidebar. Reuses a row someone
 * already added by hand (same route, or current/old label) instead of
 * creating a duplicate. Never removes actions or re-enables a page an admin
 * switched off.
 *
 * Roles store the page by its label (role.access[].children[].title) and
 * permission checks match on it, so an old label is renamed in roles too —
 * otherwise roles already granted the page would lose access.
 */
async function ensureAdminPage(PermissionMaster, Role, p) {
    const labels = [p.label, ...p.oldLabels];
    const renamed = Role ? await renameInRoles(Role, p) : 0;
    const existing = await PermissionMaster.findOne({
        panel: p.panel,
        $or: [{ pageId: p.pageId }, { route: p.route }, { label: { $in: labels } }],
    }).lean();

    if (existing) {
        const res = await PermissionMaster.updateOne(
            { _id: existing._id },
            { $set: { label: p.label }, $addToSet: { access: { $each: p.actions } } }
        );
        return `permission_master: page existed (${existing.pageId}), modified ${res.modifiedCount}; roles renamed ${renamed}`;
    }

    // Place it after the last page under Masters.
    const last = await PermissionMaster.findOne({ panel: p.panel, parentId: p.parentId })
        .sort({ order: -1 }).select({ order: 1 }).lean();
    await PermissionMaster.create({
        panel: p.panel,
        pageId: p.pageId,
        parentId: p.parentId,
        label: p.label,
        route: p.route,
        icon: '',
        svg: '',
        access: p.actions,
        order: last && typeof last.order === 'number' ? last.order + 1 : 0,
        status: true,
    });
    return `permission_master: page created; roles renamed ${renamed}`;
}

/**
 * Takes a removed page out of permission_master (so it leaves Routing Pages,
 * Role Management and the sidebar) and out of every role's access list (both
 * role formats). Matches only the page's own pageId / route / label.
 */
async function removeAdminPage(PermissionMaster, Role, p) {
    const pages = await PermissionMaster.deleteMany({
        panel: p.panel,
        $or: [{ pageId: p.pageId }, { route: p.route }, { label: p.label }],
    });
    let roles = 0;
    if (Role) {
        // Hierarchical format: access[] = groups, each with children[] pages.
        const nested = await Role.updateMany(
            { 'access.children.title': p.label },
            { $pull: { 'access.$[].children': { title: p.label } } },
            { strict: false }
        );
        // Flat format: access[] = pages.
        const flat = await Role.updateMany(
            { 'access.title': p.label },
            { $pull: { access: { title: p.label } } },
            { strict: false }
        );
        roles = (nested.modifiedCount || 0) + (flat.modifiedCount || 0);
    }
    return `permission_master: removed ${pages.deletedCount || 0} "${p.label}" page(s); roles updated ${roles}`;
}

async function runStartupMigrations({ migrations = MIGRATIONS, collection } = {}) {
    const col = collection || mongoose.connection.db.collection('startup_migrations');
    for (const migration of migrations) {
        try {
            await col.insertOne({ _id: migration.id, status: 'running', startedAt: new Date() });
        } catch (err) {
            if (err && err.code === 11000) continue; // already ran, or another process has it
            console.error(`[startup-migration] ${migration.id}: could not claim:`, err.message);
            continue;
        }
        try {
            const summary = await migration.run();
            await col.updateOne(
                { _id: migration.id },
                { $set: { status: 'done', finishedAt: new Date(), summary: summary || '' } }
            );
            console.log(`[startup-migration] ${migration.id}: done. ${summary || ''}`);
        } catch (err) {
            console.error(`[startup-migration] ${migration.id}: failed, will retry on next start:`, err.message);
            await col.deleteOne({ _id: migration.id }).catch(() => {});
        }
    }
}

module.exports = {
    runStartupMigrations, MIGRATIONS,
    ensureAdminPage, removeAdminPage, ensureIndexes,
    ensureTxnUserAgentLogsPage, TXN_UA_LOGS_PAGE,
    KIBANA_LOGS_PAGE, ACQUIRER_STATUS_RESPONSES_PAGE,
    syncCurrencies,
    ensureTxnIpAuditLogsIndexes, TXN_IP_AUDIT_LOGS_INDEXES,
    TXN_ACQUIRER_STATUS_RESPONSES_INDEXES,
};
