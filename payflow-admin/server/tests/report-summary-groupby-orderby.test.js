import { describe, it, expect } from 'vitest';
const summaryCatalog = require('../services/reportSummaryCatalog');
const columnCatalog = require('../services/reportColumnCatalog');
const summaryService = require('../services/reportSummary.service');
const templateService = require('../services/reportTemplate.service');

const dim = (k) => summaryCatalog.getDimension(k);
const measure = (k) => summaryCatalog.getMeasure(k);

describe('summary group-by: every order column', () => {
    it('offers every column-catalog field as a group-by field', () => {
        for (const f of columnCatalog.FIELDS) expect(summaryCatalog.hasDimension(f.key), f.key).toBe(true);
    });

    it('keeps e-mail plain and mobile / names masked', () => {
        expect(dim('customer_email').mask).toBeNull();
        expect(dim('customer_mobile').mask).toBe('mobile');
        expect(dim('customer_first_name').mask).toBe('name');
    });

    it('groups dates as stored (no tz shift) and amounts in major units', () => {
        expect(JSON.stringify(dim('created_at').expr)).toContain('$dateToString');
        expect(dim('created_at').expr.$dateToString.timezone).toBe('UTC');
        expect(JSON.stringify(dim('amount').expr)).toContain('$divide');
        expect(JSON.stringify(dim('points_redeemed').expr)).not.toContain('$divide');
    });

    it('keeps existing overrides (group, fallback) for saved templates', () => {
        expect(dim('card_scheme').group).toBe('Card');
        expect(dim('recon_status').group).toBe('Settlement');
        expect(JSON.stringify(dim('recon_status').expr)).toContain('NOT RECONCILED');
        expect(dim('card_bin').group).toBe('Card');
    });
});

describe('summary order-by: template validation', () => {
    const base = { groupBy: [{ key: 'merchant_name' }, { key: 'curr_code' }], measures: [{ key: 'txn_count' }, { key: 'total_amount' }] };

    it('defaults to no order-by and keeps valid keys with direction', () => {
        expect(templateService.normalizeSummary(base).orderBy).toEqual([]);
        const out = templateService.normalizeSummary({ ...base, orderBy: [{ key: 'total_amount', direction: 'desc' }, { key: 'merchant_name' }] });
        expect(out.orderBy).toEqual([{ key: 'total_amount', direction: 'desc' }, { key: 'merchant_name', direction: 'asc' }]);
    });

    it('rejects keys outside the template, duplicates, bad directions and too many', () => {
        expect(() => templateService.normalizeSummary({ ...base, orderBy: [{ key: 'status' }] })).toThrow(/group-by fields or totals/);
        expect(() => templateService.normalizeSummary({ ...base, orderBy: [{ key: 'txn_count' }, { key: 'txn_count' }] })).toThrow(/more than once/);
        expect(() => templateService.normalizeSummary({ ...base, orderBy: [{ key: 'txn_count', direction: { $gt: '' } }] })).toThrow(/asc/);
        const four = [{ key: 'merchant_name' }, { key: 'curr_code' }, { key: 'txn_count' }, { key: 'total_amount' }];
        expect(() => templateService.normalizeSummary({ ...base, orderBy: four })).toThrow(/at most 3/);
    });

    it('hydrates order-by with labels and drops keys no longer in the template', () => {
        const h = templateService.hydrateSummary({ ...base, orderBy: [{ key: 'total_amount', direction: 'desc' }, { key: 'status', direction: 'asc' }] });
        expect(h.orderBy).toEqual([{ key: 'total_amount', direction: 'desc', label: 'Total Amount' }]);
    });
});

describe('summary order-by: pipeline', () => {
    const dims = [dim('merchant_name'), dim('curr_code')];
    const totals = [measure('txn_count')];
    const sortOf = (stages) => stages.find((s) => s.$sort).$sort;

    it('sorts by group-by fields A-Z by default', () => {
        expect(sortOf(summaryService.buildPipeline({}, dims, totals, 10))).toEqual({ d0: 1, d1: 1 });
    });

    it('sorts by a total before the limit, then group-by tie-breakers, and strips the sort field', () => {
        const stages = summaryService.buildPipeline({}, dims, totals, 10, [{ measure: measure('success_rate'), direction: -1 }]);
        const sortIdx = stages.findIndex((s) => s.$sort);
        const limitIdx = stages.findIndex((s) => s.$limit);
        expect(sortIdx).toBeLessThan(limitIdx);
        expect(Object.keys(sortOf(stages))).toEqual(['s0', 'd0', 'd1']);
        expect(sortOf(stages).s0).toBe(-1);
        expect(stages.find((s) => s.$addFields).$addFields.s0).toBeTruthy();
        expect(stages[stages.length - 1]).toEqual({ $project: { s0: 0 } });
        // The sort total's accumulators are computed even when it is not shown.
        expect(stages[1].$group).toHaveProperty('cnt_st_captured');
    });

    it('sorts by a group-by field in the chosen direction', () => {
        const stages = summaryService.buildPipeline({}, dims, totals, 10, [{ dim: dims[1], direction: -1 }]);
        expect(sortOf(stages)).toEqual({ d1: -1, d0: 1 });
    });

    it('every total has a sort expression', () => {
        for (const m of summaryCatalog.measures()) expect(m.sortExpr, m.key).toBeTruthy();
    });
});
