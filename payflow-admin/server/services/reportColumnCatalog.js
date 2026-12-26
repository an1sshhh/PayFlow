/**
 * Report Column Catalog
 *
 * Allowlist of the Orders-collection fields (plus the values joined onto an order by the
 * Transactions list / export pipeline) that a Report Config template may expose as a column.
 *
 * It is the single source of truth for:
 *   - the Report Config screen (what can be picked, its default label / width / group)
 *   - the Payment Transaction Report grid (the browser resolves cells from the same spec)
 *   - the templated Excel export (resolveFieldValue below)
 *
 * Only fields listed here can ever reach a template. Secrets and raw gateway payloads
 * (api_key, bot_token, fees_details, acq_fees_details, failure_reason.raw, payment_method_details,
 * card data, callback URLs) are deliberately absent.
 *
 * Personal data is masked exactly like the Transactions grid masks it (see maskValue). A field
 * with `mask` is masked everywhere it is shown, whatever label or template it is used in.
 *
 * Field spec:
 *   key       stable id stored in templates (no dots - it is used as a table column key)
 *   label     default column heading
 *   group     grouping in the picker
 *   sources   dot paths on the order document; the first non-blank one wins
 *   type      'text' | 'amount' (minor units / 100) | 'number' | 'datetime' | 'badge'
 *   mask      'email' | 'mobile' | 'name' (optional)
 *   fallback  value shown when empty (default '-')
 *   dashZero  treat 0 / false as empty (optional)
 *   width     default column width in px
 */

'use strict';

const DEFAULT_FALLBACK = '-';
const DEFAULT_WIDTH = 140;

const field = (key, label, group, sources, opts = {}) => Object.freeze({
    key,
    label,
    group,
    sources: Object.freeze(Array.isArray(sources) ? sources : [sources]),
    type: opts.type || 'text',
    mask: opts.mask || null,
    fallback: opts.fallback ?? DEFAULT_FALLBACK,
    dashZero: opts.dashZero === true,
    width: opts.width || DEFAULT_WIDTH,
});

const FIELDS = Object.freeze([
    // ── Transaction ──────────────────────────────────────────────────────────
    field('status', 'Status', 'Transaction', 'status', { type: 'badge', width: 120 }),
    field('trans_id', 'Transaction ID', 'Transaction', 'trans_id', { width: 160 }),
    field('merchant_order_token', 'Order ID', 'Transaction', 'merchant_order_token', { width: 190 }),
    field('created_at', 'Transaction Start Date', 'Transaction', 'createdAt', { type: 'datetime', width: 180 }),
    field('updated_at', 'Last Updated', 'Transaction', 'updatedAt', { type: 'datetime', width: 180 }),
    field('description', 'Description', 'Transaction', 'desc', { width: 200 }),
    field('order_title', 'Order Title', 'Transaction', 'ord_title', { width: 180 }),
    field('message', 'Message', 'Transaction', 'message', { width: 220 }),
    field('supplier_message', 'Supplier Message', 'Transaction', 'supplier_message', { width: 220 }),
    field('chargeback_note', 'Chargeback Note', 'Transaction', 'chargeback_note', { width: 200 }),

    // ── Amount ───────────────────────────────────────────────────────────────
    field('amount', 'Amount', 'Amount', 'amount', { type: 'amount', width: 100 }),
    field('curr_code', 'Currency', 'Amount', 'curr_code', { width: 100 }),
    field('refunded_amount', 'Refunded Amount', 'Amount', 'refunded_amount', { type: 'amount', width: 140 }),
    field('settlement_amount', 'Settlement Amount', 'Amount', 'settlement_amount', { type: 'amount', width: 150 }),
    field('net_amount', 'Net Amount', 'Amount', 'net_amount', { type: 'amount', width: 120 }),
    field('settlement_currency', 'Settlement Currency', 'Amount', 'settlement_currency', { width: 150 }),
    field('settlement_status', 'Settlement Status', 'Amount', 'settlement_status', { width: 140 }),

    // ── Payment ──────────────────────────────────────────────────────────────
    field('payment_type', 'Payment Type', 'Payment', ['payment_type', 'payment_method_details.type'], { width: 130 }),
    // Card BIN / brand captured on the order by the Seamless flow (first 6 digits only, no PAN).
    field('card_bin', 'Card BIN', 'Payment', 'card_details.card_bin', { width: 110 }),
    field('card_brand', 'Card Brand', 'Payment', 'card_details.card_type', { width: 120 }),
    field('bin_from', 'BIN From', 'Payment', 'mrt_card_bin.from', { width: 110 }),
    field('bin_to', 'BIN To', 'Payment', 'mrt_card_bin.to', { width: 110 }),
    field('bin_status', 'BIN Status', 'Payment', 'mrt_card_bin.status', { width: 110 }),
    field('card_type', 'Card Type', 'Payment', 'mrt_card_bin.cardType', { width: 110 }),
    field('card_scheme', 'Scheme', 'Payment', 'mrt_card_bin.scheme', { width: 110 }),
    field('card_kind', 'Type', 'Payment', 'mrt_card_bin.type', { width: 100 }),
    field('bin_description', 'BIN Description', 'Payment', 'mrt_card_bin.description', { width: 180 }),

    // ── Customer (mobile and names masked; e-mail shown in plain text) ───────
    field('customer_email', 'Email ID', 'Customer', 'customer_email', { width: 160 }),
    field('customer_mobile', 'Mobile Number', 'Customer', 'customer_mobile', { mask: 'mobile', width: 140 }),
    field('customer_first_name', 'Customer First Name', 'Customer', 'customer_first_name', { mask: 'name', width: 150 }),
    field('customer_last_name', 'Customer Last Name', 'Customer', 'customer_last_name', { mask: 'name', width: 150 }),
    // Caller's X-Client-IP header, written on the order by the payment API (same name as txn_ip_audit_logs).
    field('x_client_ip_address', 'X-Client IP', 'Customer', 'x_client_ip_address', { width: 140 }),

    // ── Merchant / Terminal / Acquirer ───────────────────────────────────────
    field('mid', 'MID', 'Merchant', 'merchant.mid', { width: 120 }),
    field('merchant_name', 'Merchant Name', 'Merchant', 'merchant.name', { width: 200 }),
    field('terminal_name', 'Terminal Name', 'Merchant', 'terminal_name', { width: 160 }),
    field('acquirer_name', 'Acquirer Name', 'Acquirer', 'acquirer_name', { width: 200 }),
    field('acquirer_transaction_id', 'Acquirer Transaction ID', 'Acquirer', 'acquirer_transaction_id', { width: 200 }),
    field('ul_acquirer_transaction_id', 'UL Acquirer Transaction ID', 'Acquirer', 'ul_acquirer_transaction_id', { width: 210 }),
    // ul_acquirer_transaction_id wins when it has a value; otherwise the existing NI order id (same as the grid).
    field('ni_order_id', 'NI Order ID', 'Acquirer', ['ul_acquirer_transaction_id', 'acquirer_transaction_id', 'ni_order_id'], { width: 140 }),

    // ── Points ───────────────────────────────────────────────────────────────
    field('points_redeemed', 'Points', 'Points', 'numberofpointsredeemed', { type: 'number', dashZero: true, width: 100 }),
    field('point_amount', 'Point Amount', 'Points', 'point_amount', { type: 'number', width: 120 }),
    field('link_id', 'LinkID_XLSTxnID', 'Points', 'LinkID_XLSTxnID', { width: 160 }),
    field('ratio', 'Ratio', 'Points', 'ratio', { width: 90 }),

    // ── Reconciliation ───────────────────────────────────────────────────────
    field('recon_status', 'Recon Status', 'Reconciliation', 'recon_status', { type: 'badge', fallback: 'NOT RECONCILED', width: 160 }),
    field('sftp_file_name', 'SFTP File Name', 'Reconciliation', 'file_name.reconFile', { width: 180 }),

    // ── Failure ──────────────────────────────────────────────────────────────
    field('failure_message', 'Failure Reason', 'Failure', 'failure_reason.message', { width: 220 }),
    field('failure_step', 'Failure Step', 'Failure', 'failure_reason.step', { width: 140 }),
    field('failure_source', 'Failure Source', 'Failure', 'failure_reason.source', { width: 140 }),
    field('failure_code', 'Failure Code', 'Failure', 'failure_reason.code', { width: 130 }),
]);

/**
 * Columns of the Payment Transaction Report's default view, in order. Seeds the protected "Default"
 * template and is the fallback when that template is missing.
 */
const DEFAULT_COLUMN_KEYS = Object.freeze([
    'status', 'trans_id', 'merchant_order_token', 'created_at', 'merchant_name', 'mid',
    'customer_email', 'customer_mobile', 'amount', 'curr_code', 'payment_type', 'acquirer_name',
]);

const FIELD_MAP = new Map(FIELDS.map((f) => [f.key, f]));

const getField = (key) => FIELD_MAP.get(key);
const hasField = (key) => FIELD_MAP.has(key);

/** What the browser needs to resolve a cell. Nothing here is sensitive. */
function describeField(f) {
    return {
        key: f.key,
        label: f.label,
        group: f.group,
        sources: [...f.sources],
        type: f.type,
        mask: f.mask,
        fallback: f.fallback,
        dashZero: f.dashZero,
        width: f.width,
    };
}

const listCatalog = () => FIELDS.map(describeField);

// ── Cell resolution (Excel / server side) ───────────────────────────────────

const isBlank = (v) => v === null || v === undefined || (typeof v === 'string' && v.trim() === '');

const getPath = (obj, path) => path.split('.').reduce((acc, k) => (acc === null || acc === undefined ? undefined : acc[k]), obj);

function firstFilled(f, doc) {
    for (const path of f.sources) {
        const value = getPath(doc, path);
        if (!isBlank(value)) return value;
    }
    return undefined;
}

// Same masking the Transactions grid applies to Email ID / Mobile Number.
function maskValue(mask, text) {
    switch (mask) {
        case 'email': {
            const [user, domain] = text.split('@');
            return domain ? `${user.substring(0, 1)}***@${domain}` : text;
        }
        case 'mobile':
            return text.length <= 4 ? text : `${text.substring(0, 2)}${'*'.repeat(text.length - 4)}${text.substring(text.length - 2)}`;
        case 'name':
            return `${text.substring(0, 1)}***`;
        default:
            return text;
    }
}

function asText(value) {
    if (value instanceof Date) return value.toISOString();
    // A list of plain values (e.g. several IPs) reads as "a, b" rather than JSON.
    if (Array.isArray(value) && value.every((v) => v === null || typeof v !== 'object')) {
        return value.filter((v) => !isBlank(v)).join(', ');
    }
    if (typeof value === 'object' && !value._bsontype) return JSON.stringify(value);
    return String(value);
}

/**
 * The text shown in a spreadsheet cell for `doc`. Mirrors the grid's rules in
 * report-template-columns.ts (resolveCell) so the page and the export always agree.
 */
function resolveFieldValue(f, doc) {
    let value = firstFilled(f, doc);
    if (value !== undefined && f.dashZero && (value === 0 || value === false)) value = undefined;
    if (value === undefined) return f.fallback;

    if (f.type === 'amount') {
        const n = Number(value);
        return Number.isFinite(n) ? (n / 100).toFixed(2) : String(value);
    }
    if (f.type === 'datetime') {
        const d = new Date(value);
        return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleString('en-GB');
    }
    const text = asText(value);
    return f.mask ? maskValue(f.mask, text) : text;
}

module.exports = {
    FIELDS,
    DEFAULT_WIDTH,
    DEFAULT_COLUMN_KEYS,
    getField,
    hasField,
    describeField,
    listCatalog,
    resolveFieldValue,
    maskValue,
};
