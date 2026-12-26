/**
 * Report Summary Catalog
 *
 * What a Report Config "summary" template can group the Payment Transaction Report by, and which
 * totals it can show per group. A summary is one row per unique combination of the chosen
 * dimensions, e.g. Merchant x Terminal x Currency x Status -> Transaction Count, Total Amount.
 *
 * Nothing here is hand-listed per field. Both sides are generated from the order fields declared in
 * reportColumnCatalog.js (the single source of truth for what an order exposes), so a new order
 * field becomes available to summaries by touching one place:
 *
 *   GROUP BY  (dimensions)
 *     - Every column-catalog field is offered. The expression, label, width and mask come from the
 *       column field itself; FIELD_DIMENSIONS only overrides the picker group, empty label and
 *       description of the common ones. Ids, dates and free text give many rows (one per value);
 *       the screen and exports cap the row count (reportSummary.service).
 *       Dates are grouped to the second as stored (createdAt already holds the merchant's local
 *       time, so no zone conversion - same as the grid), amounts by their value in major units.
 *       Masked fields (mobile, names) are masked in the label like the Transactions grid (`mask`).
 *     - Derived dimensions: calendar buckets of the order date (IST) and the folded status group.
 *     - CUSTOM_DIMENSIONS: fields that need a hand-written expression (merchant id -> name,
 *       terminal lookup, normalised payment type, white label, customer e-mail grouped
 *       case-insensitively).
 *
 *   TOTALS  (measures)
 *     - Numeric column fields (type 'amount' / 'number'): sum, average, lowest, highest.
 *     - Every status group (captured, failed, refunded ...): count, amount and share of orders.
 *     - Transaction count, first and last transaction time.
 *
 * Every total is computed from named accumulators (`needs`). Only the accumulators the chosen totals
 * need are put in the aggregation, and each one can be merged again ($sum / $min / $max), which is
 * how terminals sharing a name are folded into one row.
 *
 * A dimension's `expr` is a $group key expression over a raw order. Its value is also the label
 * shown, except:
 *   - `display`: an accumulator giving the label when the key is an id (merchant: group by
 *     merchant.id so a renamed merchant stays one row, show its latest name);
 *   - `terminal`: the key is the order's api_key; the terminal name is looked up after grouping
 *     and terminals sharing a name are merged (as the Transactions page's Terminal filter does).
 */

'use strict';

const moment = require('moment-timezone');
const columnCatalog = require('./reportColumnCatalog');

const TIMEZONE = 'Asia/Kolkata';
const NOT_AVAILABLE = 'Not available';
const DATETIME_FORMAT = 'YYYY-MM-DD HH:mm:ss';

// ── Expression helpers ──────────────────────────────────────────────────────

const isEmpty = (path) => ({ $in: [{ $ifNull: [path, ''] }, ['']] });

/** `path`, or `fallback` when it is missing, null or ''. */
const orMissing = (path, fallback = NOT_AVAILABLE) => ({ $cond: [isEmpty(path), fallback, path] });

/** The first of `paths` (dot paths on the order) that has a value, else `fallback`. */
const firstFilled = (paths, fallback = NOT_AVAILABLE) => paths
    .map((p) => `$${p}`)
    .reduceRight((rest, path) => ({ $cond: [isEmpty(path), rest, path] }), fallback);

const istDate = (format) => ({ $dateToString: { format, date: '$createdAt', timezone: TIMEZONE } });

const toNumber = (path, fallback) => ({ $convert: { input: path, to: 'double', onError: fallback, onNull: fallback } });
const present = (path) => ({ $not: [{ $in: [{ $type: path }, ['missing', 'null']] }] });

const snake = (text) => text.replace(/([A-Z])/g, '_$1').toLowerCase();

// ── Group-by fields (dimensions) ────────────────────────────────────────────

const dimension = (key, label, group, expr, opts = {}) => Object.freeze({
    key,
    label,
    group,
    description: opts.description || '',
    expr,
    display: opts.display || null,
    terminal: opts.terminal === true,
    mask: opts.mask || null,
    width: opts.width || 160,
});

/**
 * Overrides for column-catalog fields, as column-catalog keys. `group` is the heading in the picker;
 * `fallback` is the label for orders without a value (default "Not available"). Fields not listed
 * here are still offered, under their column group (see GROUP_RENAME).
 */
const FIELD_DIMENSIONS = Object.freeze([
    { field: 'mid', group: 'Merchant' },
    { field: 'acquirer_name', group: 'Transaction' },
    { field: 'curr_code', group: 'Transaction', fallback: 'N/A', width: 100,
      description: 'Needed whenever an amount is shown: amounts in different currencies are never added up.' },
    { field: 'status', group: 'Transaction', fallback: 'UNKNOWN', width: 140,
      description: 'Each status as stored (CAPTURED, FAIL, DROPED ...).' },
    { field: 'settlement_currency', group: 'Settlement', width: 150,
      description: 'Needed to add up Settlement Amount.' },
    { field: 'settlement_status', group: 'Settlement', width: 150 },
    { field: 'recon_status', group: 'Settlement', width: 160, fallback: 'NOT RECONCILED' },
    { field: 'card_scheme', group: 'Card', width: 130 },
    { field: 'card_type', group: 'Card', width: 120 },
    { field: 'card_kind', group: 'Card', width: 120, description: 'Credit / Debit / Prepaid.' },
    { field: 'bin_status', group: 'Card', width: 120 },
    { field: 'failure_source', group: 'Failure', width: 140 },
    { field: 'failure_step', group: 'Failure', width: 150 },
    { field: 'failure_code', group: 'Failure', width: 140 },
    { field: 'failure_message', group: 'Failure', width: 260,
      description: 'The failure reason text. Many distinct texts can mean many rows.' },
]);

/** Column-catalog group -> picker group, so new fields sit next to the overridden ones. */
const GROUP_RENAME = Object.freeze({ Payment: 'Card', Reconciliation: 'Settlement' });

/** Group key expression for a column field, by its type. Empty values become `empty`. */
function fieldExpr(spec, empty) {
    const value = firstFilled(spec.sources, null);
    if (spec.type === 'datetime') {
        return {
            $dateToString: {
                format: '%Y-%m-%d %H:%M:%S',
                date: { $convert: { input: value, to: 'date', onError: null, onNull: null } },
                timezone: 'UTC', // stored value is already merchant-local time
                onNull: empty,
            },
        };
    }
    if (spec.type === 'amount' || spec.type === 'number') {
        const n = toNumber(value, null);
        const shown = spec.type === 'amount' ? { $round: [{ $divide: [n, 100] }, 2] } : n;
        return { $cond: [{ $eq: [n, null] }, empty, shown] };
    }
    return firstFilled(spec.sources, empty);
}

/** A dimension generated from a column-catalog field. Returns null when the field no longer exists. */
function fieldDimension({ field: fieldKey, group, fallback, width, description }) {
    const spec = columnCatalog.getField(fieldKey);
    if (!spec) {
        console.error(`reportSummaryCatalog: column field '${fieldKey}' is not in reportColumnCatalog`);
        return null;
    }
    const empty = fallback ?? (spec.fallback === '-' ? NOT_AVAILABLE : spec.fallback);
    return dimension(spec.key, spec.label, group || GROUP_RENAME[spec.group] || spec.group, fieldExpr(spec, empty), {
        width: width || spec.width,
        mask: spec.mask,
        description: description ?? `One row per ${spec.label}. Can give many rows.`,
    });
}

/** Every column-catalog field, with its override when there is one. */
function allFieldDimensions() {
    const overrides = new Map(FIELD_DIMENSIONS.map((o) => [o.field, o]));
    return columnCatalog.FIELDS.map((f) => fieldDimension(overrides.get(f.key) || { field: f.key }));
}

/**
 * Status groups, in display order. Same buckets as the dashboard (base.controller DASH_STATUS_GROUPS),
 * which is read lazily so the two always classify a status the same way.
 */
const STATUS_GROUP_LABELS = Object.freeze([
    ['captured', 'Captured'],
    ['failed', 'Failed'],
    ['refunded', 'Refunded'],
    ['cancelled', 'Cancelled'],
    ['pending', 'Pending'],
    ['inProgress', 'In progress'],
    ['created', 'Created'],
]);

/** [id, label, statuses] for every status group the dashboard knows. */
function statusGroups() {
    const groups = require('../controllers/base.controller').dashboardPipelines.DASH_STATUS_GROUPS;
    return STATUS_GROUP_LABELS.filter(([id]) => Array.isArray(groups[id])).map(([id, label]) => [id, label, groups[id]]);
}

function statusGroupExpr() {
    return {
        $switch: {
            branches: statusGroups().map(([, label, statuses]) => ({ case: { $in: ['$status', statuses] }, then: label })),
            default: 'Other',
        },
    };
}

// payment_type is set on a minority of orders; payment_method_details.type covers most card payments.
// Upper-cased so "Card" / "CARD" are one row, and CARDS (the method type) joins CARD.
const PAYMENT_TYPE_EXPR = {
    $let: {
        vars: {
            t: {
                $toUpper: {
                    $trim: {
                        input: {
                            $cond: [
                                isEmpty('$payment_type'),
                                { $ifNull: ['$payment_method_details.type', ''] },
                                '$payment_type',
                            ],
                        },
                    },
                },
            },
        },
        in: {
            $switch: {
                branches: [
                    { case: { $in: ['$$t', ['', 'UNKNOWN']] }, then: NOT_AVAILABLE },
                    { case: { $eq: ['$$t', 'CARDS'] }, then: 'CARD' },
                ],
                default: '$$t',
            },
        },
    },
};

const WEEKDAYS = Object.freeze(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);

/** Dimensions that need a hand-written expression. Lazy: status groups come from the dashboard. */
function customDimensions() {
    return [
        dimension('merchant_name', 'Merchant Name', 'Merchant', { $ifNull: ['$merchant.id', '$merchant.name'] },
            { display: { $last: '$merchant.name' }, width: 200, description: 'One row per merchant (its current name).' }),
        dimension('terminal_name', 'Terminal Name', 'Merchant', '$api_key',
            { terminal: true, width: 180, description: 'Terminals with the same name are one row. Orders without a terminal show as Unassigned.' }),
        dimension('whitelabel', 'White Label', 'Merchant', orMissing('$whitelabel_name.app_name'), { width: 160 }),
        dimension('status_group', 'Status Group', 'Transaction', statusGroupExpr(),
            { width: 140, description: 'Statuses folded into Captured, Failed, Refunded, Cancelled, Pending, In progress, Created.' }),
        dimension('payment_type', 'Payment Type', 'Transaction', PAYMENT_TYPE_EXPR, { width: 140 }),
        // Lower-cased and trimmed so one customer is one row whatever case the e-mail was typed in.
        dimension('customer_email', 'Email ID', 'Customer',
            orMissing({ $toLower: { $trim: { input: { $toString: { $ifNull: ['$customer_email', ''] } } } } }),
            { width: 200, description: 'One row per customer e-mail. Can give many rows.' }),

        // Calendar buckets of the order date, in IST.
        dimension('date_day', 'Date', 'Date', istDate('%Y-%m-%d'), { width: 120 }),
        dimension('date_week', 'Week', 'Date', istDate('%G-W%V'), { width: 110, description: 'ISO week, e.g. 2026-W42.' }),
        dimension('date_month', 'Month', 'Date', istDate('%Y-%m'), { width: 110 }),
        dimension('date_year', 'Year', 'Date', istDate('%Y'), { width: 100 }),
        dimension('date_weekday', 'Day of Week', 'Date', {
            $switch: {
                branches: WEEKDAYS.map((name, i) => ({
                    case: { $eq: [{ $isoDayOfWeek: { date: '$createdAt', timezone: TIMEZONE } }, i + 1] },
                    then: `${i + 1} ${name}`,
                })),
                default: NOT_AVAILABLE,
            },
        }, { width: 120, description: 'Monday to Sunday.' }),
        dimension('date_hour', 'Hour of Day', 'Date', { $concat: [istDate('%H'), ':00'] },
            { width: 120, description: 'The hour the order was started (IST), 00:00 to 23:00.' }),
    ];
}

/** Picker order: the most used fields first within each group. */
const DIMENSION_ORDER = Object.freeze([
    'merchant_name', 'mid', 'terminal_name', 'whitelabel',
    'status', 'status_group', 'curr_code', 'payment_type', 'acquirer_name',
    'settlement_currency', 'settlement_status', 'recon_status',
    'date_day', 'date_week', 'date_month', 'date_year', 'date_weekday', 'date_hour',
    'card_scheme', 'card_type', 'card_kind', 'bin_status',
    'failure_source', 'failure_step', 'failure_code', 'failure_message',
    'customer_email',
]);

const orderIndex = (key) => {
    const i = DIMENSION_ORDER.indexOf(key);
    return i === -1 ? DIMENSION_ORDER.length : i;
};

/** Built lazily: the status-group expression reads the dashboard's groups. */
let dimensionsCache = null;

function buildDimensions() {
    const generated = allFieldDimensions().filter(Boolean);
    const byKey = new Map();
    // Hand-written entries win over a generated one with the same key.
    [...generated, ...customDimensions()].forEach((d) => byKey.set(d.key, d));
    return Object.freeze([...byKey.values()].sort((x, y) => orderIndex(x.key) - orderIndex(y.key)));
}

function dimensions() {
    if (!dimensionsCache) dimensionsCache = buildDimensions();
    return dimensionsCache;
}

// ── Accumulators ────────────────────────────────────────────────────────────
// Named building blocks that totals are computed from. `merge` is how two groups are combined.

const SUM = '$sum';
const MIN = '$min';
const MAX = '$max';

const accumulator = (expr, merge) => Object.freeze({ expr, merge });

/** Numeric order fields: what sums, averages, lowest and highest can be taken over. */
function numericFields() {
    return columnCatalog.FIELDS.filter((f) => f.type === 'amount' || f.type === 'number');
}

const numericPath = (f) => `$${f.sources[0]}`;

let accumulatorCache = null;

function buildAccumulators() {
    const acc = { n: accumulator({ $sum: 1 }, SUM) };

    numericFields().forEach((f) => {
        const path = numericPath(f);
        acc[`sum_${f.key}`] = accumulator({ $sum: toNumber(path, 0) }, SUM);
        acc[`cnt_${f.key}`] = accumulator({ $sum: { $cond: [present(path), 1, 0] } }, SUM);
        acc[`min_${f.key}`] = accumulator({ $min: toNumber(path, null) }, MIN);
        acc[`max_${f.key}`] = accumulator({ $max: toNumber(path, null) }, MAX);
    });

    statusGroups().forEach(([id, , statuses]) => {
        const inGroup = { $in: ['$status', statuses] };
        acc[`cnt_st_${id}`] = accumulator({ $sum: { $cond: [inGroup, 1, 0] } }, SUM);
        acc[`amt_st_${id}`] = accumulator({ $sum: { $cond: [inGroup, toNumber('$amount', 0), 0] } }, SUM);
    });

    acc.first_txn = accumulator({ $min: '$createdAt' }, MIN);
    acc.last_txn = accumulator({ $max: '$createdAt' }, MAX);
    return Object.freeze(acc);
}

/** name -> { expr, merge } */
function accumulators() {
    if (!accumulatorCache) accumulatorCache = buildAccumulators();
    return accumulatorCache;
}

// ── Totals (measures) ───────────────────────────────────────────────────────

/** Minor units (paise / fils) to major units. */
const toMajor = (minor) => Math.round(Number(minor) || 0) / 100;
const round2 = (value) => Math.round((Number(value) || 0) * 100) / 100;
const round1 = (value) => Math.round((Number(value) || 0) * 10) / 10;
const formatTime = (value) => (value ? moment(value).tz(TIMEZONE).format(DATETIME_FORMAT) : null);

/**
 * `type`: count (integer), number (decimal), amount (major units; needs a currency field in the
 * group-by, see `currencyBy`), percent, datetime.
 * `needs`: accumulator names. `compute(doc)`: the cell value from a grouped document.
 * `currencyBy`: group-by fields of which at least one must be present for an amount to add up.
 * `sortExpr`: the same value as `compute`, as an aggregation expression over the accumulators, so a
 * summary can be ordered by the total before the row limit is applied (Order By).
 */
const measure = (key, label, group, type, description, needs, compute, currencyBy = [], sortExpr = null) => Object.freeze({
    key,
    label,
    group,
    type,
    description,
    needs: Object.freeze(needs),
    compute,
    currencyBy: Object.freeze(currencyBy),
    sortExpr: sortExpr || `$${needs[0]}`,
});

/** a / b as an aggregation expression, 0 when b is 0. */
const ratioExpr = (a, b) => ({ $cond: [{ $gt: [`$${b}`, 0] }, { $divide: [`$${a}`, `$${b}`] }, 0] });

// Keys and labels of totals that existed before the catalog was generated: saved templates use them.
const SUM_KEY = Object.freeze({ amount: 'total_amount', refunded_amount: 'refunded_amount' });
const SUM_LABEL = Object.freeze({ amount: 'Total Amount', refunded_amount: 'Refunded Amount' });
const AVG_KEY = Object.freeze({ amount: 'avg_ticket' });
const AVG_LABEL = Object.freeze({ amount: 'Average Ticket' });

// Amounts in the settlement currency are only comparable per settlement currency.
const CURRENCY_BY = Object.freeze({
    settlement_amount: ['settlement_currency'],
    net_amount: ['curr_code', 'settlement_currency'],
});
const DEFAULT_CURRENCY_BY = Object.freeze(['curr_code']);

/** Sum, average, lowest and highest of a numeric order field. */
function numericMeasures(f) {
    const isAmount = f.type === 'amount';
    const type = isAmount ? 'amount' : 'number';
    const currencyBy = isAmount ? (CURRENCY_BY[f.key] || DEFAULT_CURRENCY_BY) : [];
    const out = (value) => (isAmount ? toMajor(value) : round2(value));
    const unit = isAmount ? 'amount' : 'value';

    const sumKey = SUM_KEY[f.key] || `${f.key}_sum`;
    const avgKey = AVG_KEY[f.key] || `${f.key}_avg`;

    return [
        measure(sumKey, SUM_LABEL[f.key] || `Total ${f.label}`, f.label, type,
            `Sum of the ${f.label} ${unit} of every order in the group.`,
            [`sum_${f.key}`], (d) => out(d[`sum_${f.key}`]), currencyBy),
        measure(avgKey, AVG_LABEL[f.key] || `Average ${f.label}`, f.label, type,
            `${f.label} per order that has one (total / orders with a value).`,
            [`sum_${f.key}`, `cnt_${f.key}`],
            (d) => (d[`cnt_${f.key}`] ? out(d[`sum_${f.key}`] / d[`cnt_${f.key}`]) : 0), currencyBy,
            ratioExpr(`sum_${f.key}`, `cnt_${f.key}`)),
        measure(`${f.key}_min`, `Lowest ${f.label}`, f.label, type,
            `The smallest ${f.label} in the group.`,
            [`min_${f.key}`], (d) => (d[`min_${f.key}`] == null ? null : out(d[`min_${f.key}`])), currencyBy),
        measure(`${f.key}_max`, `Highest ${f.label}`, f.label, type,
            `The largest ${f.label} in the group.`,
            [`max_${f.key}`], (d) => (d[`max_${f.key}`] == null ? null : out(d[`max_${f.key}`])), currencyBy),
    ];
}

/** Count, amount and share of orders for one status group. */
function statusMeasures([id, label]) {
    const base = snake(id);
    // "Refunded Amount" is the sum of the refunded_amount field; the refunded status group is "orders".
    const prefix = id === 'refunded' ? 'refunded_orders' : base;
    const noun = id === 'refunded' ? 'Refunded Orders' : label;
    const countKey = `${prefix}_count`;
    const rateKey = id === 'captured' ? 'success_rate' : `${prefix}_rate`;
    const rateLabel = id === 'captured' ? 'Success Rate %' : `${noun} %`;

    return [
        measure(countKey, `${noun} Count`, label, 'count', `Orders in the ${label} status group.`,
            [`cnt_st_${id}`], (d) => d[`cnt_st_${id}`] || 0),
        measure(`${prefix}_amount`, `${noun} Amount`, label, 'amount', `Order amount of the ${label} orders.`,
            [`amt_st_${id}`], (d) => toMajor(d[`amt_st_${id}`]), DEFAULT_CURRENCY_BY),
        measure(rateKey, rateLabel, label, 'percent', `${label} orders / all orders in the group.`,
            ['n', `cnt_st_${id}`], (d) => (d.n ? round1(((d[`cnt_st_${id}`] || 0) / d.n) * 100) : 0), [],
            ratioExpr(`cnt_st_${id}`, 'n')),
    ];
}

let measuresCache = null;

function buildMeasures() {
    const volume = [
        measure('txn_count', 'Transaction Count', 'Volume', 'count', 'Orders in the group.', ['n'], (d) => d.n || 0),
        measure('first_txn', 'First Transaction', 'Volume', 'datetime', 'When the first order in the group started (IST).',
            ['first_txn'], (d) => formatTime(d.first_txn)),
        measure('last_txn', 'Last Transaction', 'Volume', 'datetime', 'When the last order in the group started (IST).',
            ['last_txn'], (d) => formatTime(d.last_txn)),
    ];
    const all = [
        ...volume,
        ...statusGroups().flatMap(statusMeasures),
        ...numericFields().flatMap(numericMeasures),
    ];
    const known = accumulators();
    const valid = all.filter((m) => {
        const missing = m.needs.filter((name) => !known[name]);
        if (missing.length) console.error(`reportSummaryCatalog: total '${m.key}' needs unknown accumulators: ${missing.join(', ')}`);
        return missing.length === 0;
    });
    return Object.freeze(valid);
}

/** Built lazily: the status groups come from the dashboard. */
function measures() {
    if (!measuresCache) measuresCache = buildMeasures();
    return measuresCache;
}

/** Shown on a new summary until the admin changes it. */
const DEFAULT_MEASURE_KEYS = Object.freeze(['txn_count', 'total_amount']);

const getDimension = (key) => dimensions().find((d) => d.key === key);
const hasDimension = (key) => !!getDimension(key);
const getMeasure = (key) => measures().find((m) => m.key === key);
const hasMeasure = (key) => !!getMeasure(key);

/** What the browser needs (no pipeline expressions). */
const describeDimension = (d) => ({ key: d.key, label: d.label, group: d.group, description: d.description, width: d.width });
const describeMeasure = (m) => ({
    key: m.key,
    label: m.label,
    group: m.group,
    type: m.type,
    description: m.description,
    currencyBy: [...m.currencyBy],
});

function listCatalog() {
    return {
        dimensions: dimensions().map(describeDimension),
        measures: measures().map(describeMeasure),
        defaultMeasures: [...DEFAULT_MEASURE_KEYS],
    };
}

module.exports = {
    DEFAULT_MEASURE_KEYS,
    STATUS_GROUP_LABELS,
    NOT_AVAILABLE,
    dimensions,
    measures,
    accumulators,
    getDimension,
    hasDimension,
    getMeasure,
    hasMeasure,
    describeDimension,
    describeMeasure,
    listCatalog,
};
