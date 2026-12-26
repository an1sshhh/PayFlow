'use strict';

/**
 * Which collections the generic, model-named endpoints may touch.
 *
 * Generic routes (/base/create, /base/update/:model/:id, /base/delete,
 * /base/list, /user_management/filter, ...) take the model name from the
 * request. Without a policy any logged-in user could read session tokens or
 * rewrite their own role to "admin".
 */

// Never reachable through a request-supplied model name (read or write).
const SECRET_MODELS = new Set([
    'user_session',
    'otp_store',
    'golden_otp',
    'passwordHistory',
    'merchantPasswordHistory',
    'user_reset_password',
    'merchant_reset_password',
    'known_device',
]);

// Writes through generic endpoints need one of these menu permissions (superusers pass).
const WRITE_ACCESS = {
    user_management: 'User Management',
    role: 'Role Management',
    admin_menu_registry: 'Admin Menu',
    // Routing Pages (Masters) is the page that edits permission_master today.
    permission_master: ['Routing Pages', 'Admin Menu'],
    merchant_role: 'Merchant Roles',
    merchant_route_registry: 'Merchant Routes',
    merchant_login: 'Merchant User Management',
    smtp_config: 'SMTP Configuration',
    // Superuser only: the User-Agent Logs and Acquirer Status Responses pages
    // delete through their own routes (/api/txn-user-agent-logs,
    // /api/acquirer-status-responses), which also check the Delete action. Page
    // access alone (View) must not let /base/delete or /base/update remove or
    // change these rows.
    txn_ip_audit_logs: [],
    txn_acquirer_status_responses: [],
};

/**
 * Throws an Error with status 403 when the logged-in user may not write to
 * `modelName` via a generic endpoint. Call after verifyToken.
 */
async function assertModelWriteAccess(req, modelName) {
    const rule = WRITE_ACCESS[modelName];
    if (!rule) return;
    const { invalidateAccessCache } = require('../middleware/roleAccessCheck');
    const ok = await anyMenuAccess(req.user && req.user.id, Array.isArray(rule) ? rule : [rule]);
    if (!ok) {
        const err = new Error('You do not have permission to modify this data');
        err.status = 403;
        throw err;
    }
    // Role / user edits change permissions: drop the cached snapshots once
    // the write has completed so the change applies immediately.
    if ((modelName === 'role' || modelName === 'user_management') && req.res && typeof req.res.on === 'function') {
        req.res.on('finish', () => invalidateAccessCache());
    }
}

/**
 * Reads through generic endpoints: the user needs permission on at least one
 * page that uses the collection (derived from the frontend callers).
 * Collections not listed here are shared reference data readable by any
 * logged-in admin (currencies, status codes, banks, ...).
 * An empty list means superuser only.
 */
const READ_ACCESS = {
    user_management: ['User Management', 'Tickets'],
    merchant_login: ['Merchant User Management'],
    merchant_registration: ['Check/Approve Request', 'New Requests'],
    merchant_customer: ['Customer'],
    customer_card: ['Card Vaults'],
    mst_card_token_details: ['Card Token'],
    mrt_card_token_details: ['Merchant Card Token'],
    card_token_audit: ['Merchant Card Token'],
    order_model: ['Payment Transaction Report', 'Transactions'],
    webhook_data: ['Payment Transaction Report'],
    payout_order: ['Payout Dashboard', 'Transactions'],
    payout_reports: ['Payout Transactions'],
    bulk_payout: ['Bulk Payout'],
    payment_ledger: ['Load Money', 'Merchant Ledger'],
    self_ledger: ['Load Money', 'Self Ledger'],
    load_money: ['Load Money'],
    settlement_bank_account: ['Settlements'],
    reconcilation: ['Reconcillation'],
    smtp_config: ['SMTP Configuration'],
    adminLogs: ['Activity Logs'],
    txn_ip_audit_logs: ['User-Agent Logs'],
    txn_acquirer_status_responses: ['Acquirer Status Responses'],
    ip_whitelisting: ['IP Whitelisting'],
    rule_setting: ['Risk Score Settings'],
    webhook: ['Scheduler Configuration'],
    email_template: ['Email Template Configuration'],
    reseller: ['Reseller List'],
    tickets: ['Tickets', 'Payment Transaction Report'],
    ticket_notes: ['Tickets'],
    restrictbinrange: ['Blocklists'],
    restrictcard: ['Blocklists'],
    restrictdomain: ['Blocklists'],
    restrictemail: ['Blocklists'],
    restrictipaddress: ['Blocklists'],
    restrictissuercountry: ['Blocklists'],
    restrictmobilenumber: ['Blocklists'],
    restrictupi: ['Blocklists'],
    restrictusercountry: ['Blocklists'],
    restrichpaymentcard: ['Blocklists'],
    restrictbankaccount: ['Blocklists'],
    restrictcustomer: ['Blocklists'],
    restrictfingureprint: ['Blocklists'],
    integration_config: [],
    resendCount: [],
    login_attempts: [],
    merchant_login_attempts: [],
};

/**
 * Reads that need a specific action, not just page access: the user needs View
 * and `action` on at least one of `labels` (superusers pass).
 */
const READ_ACTION_ACCESS = {
    // Transaction popup → Order Journey (Role Management: Payments → Transactions → "Order Journey").
    order_journey: { action: 'Order Journey', labels: ['Transactions'] },
};

/**
 * Collections readable by many pages but holding secrets: these fields are
 * removed from responses unless the user has one of `labels`.
 * Matching is by key name anywhere in the document (nested objects too).
 */
const REDACT = {
    // RSA private keys, AES salts/keys, hash & webhook secrets, SFTP/report passwords.
    // restrictterminalrefund: monitoring rule whose entries hold terminal API keys as
    // { value }, so the whole rule is stripped (terminal API keys are redacted everywhere else).
    merchant: {
        labels: ['Merchant List'],
        keyPattern: /(password|private|secret|salt|aes_key|dec_key|privatekey|merchant_hash|restrictterminalrefund)/i,
    },
    terminals: {
        labels: ['Merchant List', 'Merchant User Management'],
        keyPattern: /^api_key$/i,
    },
};

async function anyMenuAccess(userId, labels) {
    const { hasMenuAccess } = require('../middleware/roleAccessCheck');
    if (labels.length === 0) {
        // superuser only
        return hasMenuAccess(userId, '\u0000superuser-only');
    }
    for (const label of labels) {
        if (await hasMenuAccess(userId, label)) return true;
    }
    return false;
}

async function hasViewAndAction(userId, labels, action) {
    const { hasMenuAction } = require('../middleware/roleAccessCheck');
    for (const label of labels) {
        if ((await hasMenuAction(userId, label, ['View'])) && (await hasMenuAction(userId, label, [action]))) return true;
    }
    return false;
}

async function assertModelReadAccess(req, modelName) {
    const actionRule = READ_ACTION_ACCESS[modelName];
    if (actionRule) {
        if (!(await hasViewAndAction(req.user && req.user.id, actionRule.labels, actionRule.action))) {
            const err = new Error('You do not have permission to view this data');
            err.status = 403;
            throw err;
        }
        return;
    }
    const labels = READ_ACCESS[modelName];
    if (!labels) return;
    if (!(await anyMenuAccess(req.user && req.user.id, labels))) {
        const err = new Error('You do not have permission to view this data');
        err.status = 403;
        throw err;
    }
}

function redactKeys(value, keyPattern) {
    if (Array.isArray(value)) return value.map((v) => redactKeys(v, keyPattern));
    if (value && typeof value === 'object' && !(value instanceof Date) && !Buffer.isBuffer(value)) {
        const out = {};
        for (const [k, v] of Object.entries(value)) {
            if (keyPattern.test(k)) continue;
            out[k] = redactKeys(v, keyPattern);
        }
        return out;
    }
    return value;
}

/** Returns a function that redacts a response body for this user/model, or null. */
async function responseRedactor(req, modelName) {
    const rule = REDACT[modelName];
    if (!rule) return null;
    if (await anyMenuAccess(req.user && req.user.id, rule.labels)) return null;
    return (body) => {
        // Mongoose documents → plain JSON first (applies schema toJSON transforms).
        const plain = JSON.parse(JSON.stringify(body));
        return redactKeys(plain, rule.keyPattern);
    };
}

module.exports = {
    SECRET_MODELS, WRITE_ACCESS, READ_ACCESS, READ_ACTION_ACCESS, REDACT,
    assertModelWriteAccess, assertModelReadAccess, responseRedactor, redactKeys,
};
