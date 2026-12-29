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
        id: '2026-12-15-remove-kibana-logs-page',
        run: () => removeAdminPage(require('../models/permission_master'), require('../models/role'), KIBANA_LOGS_PAGE),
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
    {
        // Registrations, KYC / Email Alert / MIS Configuration, Merchant Onboarding
        // Workflow, Exchange Rates, Offers and Ga4 Pages were removed from the panel.
        id: '2026-12-27-remove-registration-config-and-ga4-pages',
        run: () => removeAdminPages(require('../models/permission_master'), require('../models/role'), REMOVED_PAGES, REMOVED_GROUP),
    },
    {
        // Nothing can create an MIS configuration any more, so the report page went too.
        id: '2026-12-27-remove-mis-reports-page',
        run: () => removeAdminPages(require('../models/permission_master'), require('../models/role'), [MIS_REPORTS_PAGE]),
    },
    {
        // The page was the only one in its own menu group, so the group goes too.
        id: '2026-12-27-remove-merchant-acquirer-copy-page',
        run: () => removeAdminPages(require('../models/permission_master'), require('../models/role'),
            [ACQUIRER_COPY_PAGE], ACQUIRER_COPY_GROUP),
    },
    {
        // Only the removed PGP job wrote these logs.
        id: '2026-12-27-remove-sftp-scheduler-logs-page',
        run: () => removeAdminPages(require('../models/permission_master'), require('../models/role'), [SFTP_LOGS_PAGE]),
    },
    {
        // The merchant panel's menu entry for the same logs.
        id: '2026-12-27-remove-merchant-sftp-scheduler-page',
        run: () => removeMerchantPage(require('../models/permission_master'), 'reports_sftp_scheduler'),
    },
    {
        // The client checkout pages were deleted from payflow-payments/views.
        id: '2026-12-27-remove-client-checkout-templates',
        run: () => removeCheckoutTemplates(require('../models/merchant_templates'), require('../models/merchant'),
            require('../scripts/seed-merchant-templates')),
    },
    {
        id: '2026-12-27-remove-rate-report-pages',
        run: () => removeAdminPages(require('../models/permission_master'), require('../models/role'), RATE_REPORT_PAGES),
    },
    {
        id: '2026-12-27-remove-web-analytics-page',
        run: () => removeAdminPages(require('../models/permission_master'), require('../models/role'), [WEB_ANALYTICS_PAGE]),
    },
    {
        // The same reports are under Reports Server. Scheduler Configuration listed
        // webhooks; the page that manages the jobs takes its place. One entry, so the
        // old Reports → Scheduler row is gone before the new "Scheduler" row is looked up.
        id: '2026-12-27-remove-duplicate-and-unused-pages',
        run: async () => {
            const PermissionMaster = require('../models/permission_master');
            const Role = require('../models/role');
            const removed = await removeAdminPages(PermissionMaster, Role, DUPLICATE_AND_UNUSED_PAGES);
            return `${removed}; ${await ensureAdminPage(PermissionMaster, Role, SCHEDULER_PAGE)}`;
        },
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

const SCHEDULER_PAGE = {
    panel: 'admin',
    pageId: 'configurations-scheduler',
    parentId: 'grp-configurations',
    label: 'Scheduler',
    oldLabels: [],
    route: '/configurations/scheduler',
    actions: ['View', 'Edit'],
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

    // Place it after the last page of its group.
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

// Pages removed together, by the group they were under. `group` is a role's parent title.
const REMOVED_PAGES = [
    { group: 'Registrations', pageId: 'registration-newreq', label: 'New Requests' },
    { group: 'Registrations', pageId: 'registration-approve', label: 'Check/Approve Request' },
    { group: 'Configurations', pageId: 'kyc-configuration', label: 'KYC Configuration' },
    { group: 'Configurations', pageId: 'email-alert', label: 'Email Alert Configuration' },
    { group: 'Configurations', pageId: 'mis-config', label: 'MIS Configuration' },
    { group: 'Masters', pageId: 'merchant-onboarding-flow', label: 'Merchant Onboarding Workflow' },
    { group: 'Masters', pageId: 'exchange-rates', label: 'Exchange Rates' },
    { group: 'Masters', pageId: 'offers', label: 'Offers' },
    { group: 'Masters', pageId: 'ga4-pages', label: 'Ga4 Pages' },
];
const MIS_REPORTS_PAGE = { group: 'Reports Server', pageId: 'reports-server-mis-reports', label: 'MIS Reports' };
const SFTP_LOGS_PAGE = { group: 'Reports', pageId: 'reports-sftp-scheduler-logs', label: 'SFTP Scheduler Logs' };
const RATE_REPORT_PAGES = [
    { group: 'Reports', pageId: 'reports-sale-rate-report', label: 'Sale Rate Report' },
    { group: 'Reports', pageId: 'reports-buy-rate-report', label: 'Buy Rate Report' },
];
const WEB_ANALYTICS_PAGE = { group: 'Masters', pageId: 'web-analytics', label: 'Web Analytics' };
const DUPLICATE_AND_UNUSED_PAGES = [
    // sharedLabel: Payments → Transactions has the same title, so a role that stores
    // its pages without their group keeps "Transactions".
    { group: 'Reports', pageId: 'reports-transactions', label: 'Transactions', sharedLabel: true },
    { group: 'Reports', pageId: 'reports-scheduler', label: 'Scheduler' },
    { group: 'Reports', pageId: 'reports-order-transaction-report', label: 'Order Transaction Report' },
    { group: 'Reports', pageId: 'reports-payment-transaction-report', label: 'Payment Transaction Report' },
    { group: 'Reports', pageId: 'reports-funnel-report', label: 'Funnel Report' },
    { group: 'Configurations', pageId: 'scheduler-config', label: 'Scheduler Configuration' },
    { group: 'Masters', pageId: 'acquirer-status-responses', label: 'Acquirer Status Responses' },
];
const REMOVED_GROUP = { pageId: 'grp-registrations', label: 'Registrations' };
const ACQUIRER_COPY_PAGE = { group: 'Merchant Acquirer Copy', pageId: 'merchant-acquirer-copy', label: 'Merchant Acquirer Copy' };
const ACQUIRER_COPY_GROUP = { pageId: 'grp-merchant-acquirer-copy', label: 'Merchant Acquirer Copy' };

const hasGrant = (item) => (Array.isArray(item.access) && item.access.some((a) => a && a.access === true))
    || (Array.isArray(item.children) && item.children.some(hasGrant));

/**
 * Takes several pages, and the menu group left empty by them (if any), out of
 * permission_master and out of the saved roles.
 * A role that would be left with no granted page is not changed: the sidebar
 * shows the full menu to a role with no grants (see getSideMenuAccess). Its
 * name is in the summary, so an admin can give it another page.
 */
async function removeAdminPages(PermissionMaster, Role, pages, group = null) {
    const removed = await PermissionMaster.deleteMany({
        panel: 'admin',
        pageId: { $in: [...(group ? [group.pageId] : []), ...pages.map((p) => p.pageId)] },
    });

    const isRemoved = (parent, title) => pages.some((p) => p.label === title && (parent ? p.group === parent : !p.sharedLabel));
    let updated = 0;
    const skipped = [];
    for (const role of await Role.find({}).lean()) {
        if (!Array.isArray(role.access)) continue;
        const access = role.access
            .filter((item) => item && !(group && item.title === group.label)
                && (Array.isArray(item.children) || !isRemoved(null, item.title)))
            .map((item) => (Array.isArray(item.children)
                ? { ...item, children: item.children.filter((c) => c && !isRemoved(item.title, c.title)) }
                : item));
        if (JSON.stringify(access) === JSON.stringify(role.access)) continue;
        if (role.access.some((item) => item && hasGrant(item)) && !access.some(hasGrant)) {
            skipped.push(role.name || String(role._id));
            continue;
        }
        await Role.updateOne({ _id: role._id }, { $set: { access } }, { strict: false });
        updated++;
    }
    return `permission_master: removed ${removed.deletedCount || 0} page(s); roles updated ${updated}`
        + (skipped.length ? `; roles with only removed pages, give them another page: ${skipped.join(', ')}` : '');
}

/** Takes one page out of the merchant panel's menu. Saved merchant access is not changed. */
async function removeMerchantPage(PermissionMaster, pageId) {
    const res = await PermissionMaster.deleteMany({ panel: 'merchant', pageId });
    return `permission_master: removed ${res.deletedCount || 0} merchant page(s)`;
}

/** Ids of the deleted checkout pages, including the names they had before. */
const REMOVED_CHECKOUT_TEMPLATES = [
    'seamless_bookingBash', 'seamless_bookingBash1', 'seamless_bookingBash_Visa', 'hostpage_curacao', 'TezJet', 'hostpage_tez',
    'indigo_hostedpage', 'arabbank', 'vpbank-checkout',
    'seamless_applepay', 'seamless_hyperpay', 'seamless_hyperpay_visa', 'hostpage_card', 'hostpage_multi',
    'juspay_hostedpage', 'arabic-checkout', 'vietnamese-checkout',
];

/** Takes the deleted pages out of the template list and off the merchants, who then get the default page. */
async function removeCheckoutTemplates(MerchantTemplate, Merchant, seedTemplates) {
    const rows = await MerchantTemplate.deleteMany({ id: { $in: REMOVED_CHECKOUT_TEMPLATES } });
    const merchants = await Merchant.updateMany(
        { template: { $in: REMOVED_CHECKOUT_TEMPLATES } }, { $unset: { template: '' } });
    await seedTemplates();
    return `merchant_templates: removed ${rows.deletedCount || 0}; merchants set to the default page: ${merchants.modifiedCount || 0}`;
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
    ensureAdminPage, removeAdminPage, removeAdminPages, removeMerchantPage, removeCheckoutTemplates, REMOVED_CHECKOUT_TEMPLATES, RATE_REPORT_PAGES, WEB_ANALYTICS_PAGE, REMOVED_PAGES, REMOVED_GROUP, MIS_REPORTS_PAGE,
    ACQUIRER_COPY_PAGE, ACQUIRER_COPY_GROUP, SFTP_LOGS_PAGE, ensureIndexes,
    ensureTxnUserAgentLogsPage, TXN_UA_LOGS_PAGE,
    KIBANA_LOGS_PAGE, SCHEDULER_PAGE, DUPLICATE_AND_UNUSED_PAGES,
    syncCurrencies,
    ensureTxnIpAuditLogsIndexes, TXN_IP_AUDIT_LOGS_INDEXES,
};
