/**
 * Report Summary Service
 *
 * Runs a Report Config "summary" template over the orders matching the Payment Transaction Report's
 * filters: one row per unique combination of the template's group-by fields, with its totals.
 *
 *   Merchant Name | MID | Terminal Name | Currency | Status | Transaction Count | Total Amount
 *
 * One aggregation per template:
 *   $match (the same filters as the grid and every export, via txExportFilters)
 *   -> $group on the raw order fields, accumulating only what the chosen totals need (minor units)
 *   -> when Terminal is grouped: terminal name looked up per group (not per order), then terminals
 *      sharing a name merged with a second $group (every accumulator is mergeable: $sum/$min/$max)
 *   -> labels flattened and sorted by the template's Order By (group-by fields or totals, asc/desc),
 *      then by the group-by fields A-Z as tie-breakers
 * Amounts leave this service in major units.
 */

'use strict';

const orders_model = require('../models/order_model');
const summaryCatalog = require('./reportSummaryCatalog');
const { txExportFilters } = require('./transactionsExport.service');
const { maskValue } = require('./reportColumnCatalog');

/** Groups returned to the screen; exports go further. */
const SCREEN_ROW_LIMIT = 2000;
const EXPORT_ROW_LIMIT = 100000;
const MAX_TIME_MS = 120000;
const UNASSIGNED_TERMINAL = 'Unassigned';
const NOT_AVAILABLE = 'Not available';

const dimField = (i) => `d${i}`;
const labelField = (i) => `l${i}`;
const sortField = (i) => `s${i}`;

/** Names of the accumulators the chosen totals need, each once. */
function neededAccumulators(measures) {
    return [...new Set(measures.flatMap((m) => m.needs))];
}

/** $group accumulator expressions for `names`. */
function groupAccumulators(names) {
    const known = summaryCatalog.accumulators();
    return Object.fromEntries(names.map((name) => [name, known[name].expr]));
}

/** $group that merges already-grouped documents again: each accumulator re-applies its own operator. */
function mergeAccumulators(names) {
    const known = summaryCatalog.accumulators();
    return Object.fromEntries(names.map((name) => [name, { [known[name].merge]: `$${name}` }]));
}

/** Terminal name for a group keyed by api_key; orders without one (or an unknown key) are Unassigned. */
function terminalStages(termIndex, dims, names) {
    const key = `$_id.${dimField(termIndex)}`;
    const name = {
        $let: {
            vars: { n: { $arrayElemAt: ['$_terminal.name', 0] } },
            in: { $cond: [{ $in: [{ $ifNull: ['$$n', ''] }, ['']] }, UNASSIGNED_TERMINAL, '$$n'] },
        },
    };
    const id = Object.fromEntries(dims.map((_, i) => [dimField(i), i === termIndex ? name : `$_id.${dimField(i)}`]));
    const labels = Object.fromEntries(dims.map((d, i) => [d, i]).filter(([d]) => d.display)
        .map(([, i]) => [labelField(i), { $last: `$${labelField(i)}` }]));

    return [
        {
            $lookup: {
                from: 'terminals',
                let: { k: key },
                // $eq on a null key would match terminals without an api_key; skip those explicitly.
                pipeline: [
                    { $match: { $expr: { $and: [{ $ne: ['$$k', null] }, { $eq: ['$api_key', '$$k'] }] } } },
                    { $project: { _id: 0, name: 1 } },
                    { $limit: 1 },
                ],
                as: '_terminal',
            },
        },
        { $group: { _id: id, ...labels, ...mergeAccumulators(names) } },
    ];
}

/**
 * @param {Object} match - Mongo filter (already through txExportFilters)
 * @param {Array} dims - catalog dimensions, in group-by order
 * @param {Array} measures - catalog totals to show
 * @param {number} limit - groups to return (one more is read to tell whether there are more)
 * @param {Array<{dim?: Object, measure?: Object, direction: 1|-1}>} [orderBy] - sort keys, in priority
 *   order; the group-by fields (A-Z) always follow as tie-breakers. Empty = group-by fields A-Z.
 */
function buildPipeline(match, dims, measures, limit, orderBy = []) {
    const names = neededAccumulators([...measures, ...orderBy.filter((o) => o.measure).map((o) => o.measure)]);
    const id = Object.fromEntries(dims.map((d, i) => [dimField(i), d.expr]));
    const labels = Object.fromEntries(dims.map((d, i) => [d, i]).filter(([d]) => d.display)
        .map(([d, i]) => [labelField(i), d.display]));

    const stages = [{ $match: match }, { $group: { _id: id, ...labels, ...groupAccumulators(names) } }];

    const termIndex = dims.findIndex((d) => d.terminal);
    if (termIndex >= 0) stages.push(...terminalStages(termIndex, dims, names));

    const flat = Object.fromEntries(dims.map((d, i) => [
        dimField(i),
        d.display ? { $ifNull: [`$${labelField(i)}`, NOT_AVAILABLE] } : `$_id.${dimField(i)}`,
    ]));
    const sortExprs = {};
    const sort = {};
    orderBy.forEach((o, i) => {
        if (o.measure) {
            sortExprs[sortField(i)] = o.measure.sortExpr;
            sort[sortField(i)] = o.direction;
        } else {
            const di = dims.indexOf(o.dim);
            if (di >= 0) sort[dimField(di)] = o.direction;
        }
    });
    dims.forEach((_, i) => { if (!(dimField(i) in sort)) sort[dimField(i)] = 1; });

    stages.push({ $project: { _id: 0, ...flat, ...Object.fromEntries(names.map((name) => [name, 1])) } });
    if (Object.keys(sortExprs).length) stages.push({ $addFields: sortExprs });
    stages.push({ $sort: sort }, { $limit: limit + 1 });
    if (Object.keys(sortExprs).length) stages.push({ $project: Object.fromEntries(Object.keys(sortExprs).map((k) => [k, 0])) });
    return stages;
}

const labelText = (value) => (value === null || value === undefined || value === '' ? NOT_AVAILABLE : String(value));

/** A group label as shown: personal fields (`dim.mask`) are masked, "Not available" is left as is. */
const dimLabel = (dim, value) => {
    const text = labelText(value);
    return dim.mask && text !== NOT_AVAILABLE ? maskValue(dim.mask, text) : text;
};

/** The template's group-by fields, totals and sort keys that still exist in the catalog. */
function resolveSpec(template) {
    const groupBy = (template.summary?.groupBy || [])
        .map((item) => ({ item, dim: summaryCatalog.getDimension(item.key) }))
        .filter((x) => x.dim);
    const measures = (template.summary?.measures || [])
        .map((item) => ({ item, measure: summaryCatalog.getMeasure(item.key) }))
        .filter((x) => x.measure);
    // Sort keys must be one of the template's own group-by fields or totals.
    const orderBy = (template.summary?.orderBy || [])
        .map((item) => {
            const direction = item?.direction === 'desc' ? -1 : 1;
            const g = groupBy.find((x) => x.dim.key === item?.key);
            if (g) return { dim: g.dim, direction };
            const m = measures.find((x) => x.measure.key === item?.key);
            return m ? { measure: m.measure, direction } : null;
        })
        .filter(Boolean);
    return { groupBy, measures, orderBy };
}

/**
 * Column descriptors, shared by the screen and every export.
 * `type`: text (group-by label), count, amount (major units, 2 decimals), percent (1 decimal).
 */
function summaryColumns(template) {
    const { groupBy, measures } = resolveSpec(template);
    return [
        ...groupBy.map(({ item, dim }) => ({ key: dim.key, label: item.label || dim.label, type: 'text', width: dim.width })),
        ...measures.map(({ item, measure }) => ({ key: measure.key, label: item.label || measure.label, type: measure.type, width: 140 })),
    ];
}

/**
 * @param {Object} bodyFilters - the Transactions page filter shape (what /base/filter takes)
 * @param {Object} template - a hydrated summary template
 * @param {{ limit?: number }} [options]
 * @returns {Promise<{ code, name, columns, rows, truncated, rowLimit }>}
 */
async function getSummary(bodyFilters, template, options = {}) {
    const limit = Math.max(1, Math.min(Number(options.limit) || SCREEN_ROW_LIMIT, EXPORT_ROW_LIMIT));
    const { groupBy, measures, orderBy } = resolveSpec(template);
    const columns = summaryColumns(template);
    const base = { code: template.code, name: template.name, columns, rows: [], truncated: false, rowLimit: limit };
    if (groupBy.length === 0 || measures.length === 0) return base;

    const dims = groupBy.map((g) => g.dim);
    const totals = measures.map((m) => m.measure);
    try {
        const docs = await orders_model
            .aggregate(buildPipeline(txExportFilters(bodyFilters), dims, totals, limit, orderBy))
            .allowDiskUse(true)
            .option({ maxTimeMS: MAX_TIME_MS });

        const truncated = docs.length > limit;
        const rows = docs.slice(0, limit).map((doc) => {
            const row = {};
            dims.forEach((d, i) => { row[d.key] = dimLabel(d, doc[dimField(i)]); });
            totals.forEach((total) => { row[total.key] = total.compute(doc); });
            return row;
        });
        return { ...base, rows, truncated };
    } catch (error) {
        console.error(`Error building report summary (template ${template.code}):`, error);
        throw new Error(`Failed to build the report summary for template "${template.code}": ${error.message}`);
    }
}

/** Several summary templates over the same filters, in parallel. */
async function getSummaries(bodyFilters, templates, options = {}) {
    try {
        const summaries = (templates || []).filter((t) => t.kind === 'summary');
        return await Promise.all(summaries.map((t) => getSummary(bodyFilters, t, options)));
    } catch (error) {
        console.error('Error building report summaries:', error);
        throw new Error(`Failed to build the report summaries: ${error.message}`);
    }
}

/** Text of a summary cell for CSV / PDF (Excel keeps the numbers). */
function cellText(column, value) {
    if (value === null || value === undefined) return '';
    if (column.type === 'amount') return Number(value).toFixed(2);
    if (column.type === 'percent') return Number(value).toFixed(1);
    return String(value);
}

module.exports = {
    SCREEN_ROW_LIMIT,
    EXPORT_ROW_LIMIT,
    buildPipeline,
    summaryColumns,
    getSummary,
    getSummaries,
    cellText,
};
