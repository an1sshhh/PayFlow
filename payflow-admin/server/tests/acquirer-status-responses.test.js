import { describe, it, expect, vi } from 'vitest';
const mongoose = require('mongoose');
const c = require('../controllers/acquirer_status_responses.controller');

describe('acquirer status responses query builder', () => {
    it('maps text filters to escaped, case-insensitive regex', () => {
        const q = c._buildQuery({ filters: { trans_id: 'ab.c', merchant_order_token: 'a(b' } });
        expect(q.trans_id).toEqual({ $regex: 'ab\\.c', $options: 'i' });
        expect(q.merchant_order_token).toEqual({ $regex: 'a\\(b', $options: 'i' });
    });

    it('uses exact match for dropdown filters and ignores non-strings (no operator injection)', () => {
        const q = c._buildQuery({ filters: { mid: 'MID001', acquirer_id: { $ne: '' }, trans_id: { $gt: '' } } });
        expect(q).toEqual({ mid: 'MID001' });
    });

    it('turns multi-select arrays into $in and drops non-string entries', () => {
        const q = c._buildQuery({ filters: { acquirer_id: ['a1', 'a2', { $gt: '' }], mid: ['MID001'] } });
        expect(q.acquirer_id).toEqual({ $in: ['a1', 'a2'] });
        expect(q.mid).toBe('MID001');
    });

    it('takes the ISO day bounds the page sends as they are (the user\'s own timezone)', () => {
        const q = c._buildQuery({ filters: { from_date: '2026-12-14T18:30:00.000Z', to_date: '2026-12-15T18:29:59.999Z' } });
        expect(q.created_at.$gte).toEqual(new Date('2026-12-14T18:30:00.000Z'));
        expect(q.created_at.$lte).toEqual(new Date('2026-12-15T18:29:59.999Z'));
    });

    it('still reads a bare day as a whole day in the server timezone', () => {
        const q = c._buildQuery({ filters: { from_date: '01/12/2026', to_date: '2026-12-08' } });
        expect(q.created_at.$gte).toEqual(new Date(2026, 11, 1));
        expect(q.created_at.$lte).toEqual(new Date(2026, 11, 8, 23, 59, 59, 999));
        expect(c._buildQuery({ filters: { from_date: '2026-13-45Tnope' } })).toEqual({});
    });

    it('global search covers the id fields but never raw_response', () => {
        const q = c._buildQuery({ search: 'abc' });
        const paths = q.$or.map((o) => Object.keys(o)[0]);
        expect(paths).toEqual(['trans_id', 'merchant_order_token', 'mid']);
    });

    it('sorts on created_at only, newest first by default', () => {
        expect(c._buildSort({})).toEqual({ created_at: -1 });
        expect(c._buildSort({ sortdirection: 1 })).toEqual({ created_at: 1 });
        expect(c._buildSort({ sortby: '$where', sortdirection: '$gt' })).toEqual({ created_at: -1 });
    });
});

describe('acquirer status responses delete-matching', () => {
    it('refuses without a valid as_of snapshot time', () => {
        expect(c._buildDeleteMatchingQuery({ filters: { mid: 'MID001' } })).toBeNull();
        expect(c._buildDeleteMatchingQuery({ as_of: 'nope' })).toBeNull();
        expect(c._buildDeleteMatchingQuery({ as_of: { $gt: '' } })).toBeNull();
    });

    it('keeps the filters and caps both created_at and _id at as_of', () => {
        const asOf = '2026-12-08T10:00:00.000Z';
        const q = c._buildDeleteMatchingQuery({ as_of: asOf, filters: { mid: ['MID001'], from_date: '2026-12-01' } });
        expect(q.mid).toBe('MID001');
        expect(q.created_at.$gte).toEqual(new Date(2026, 11, 1));
        expect(q.created_at.$lte).toEqual(new Date(asOf));
        // A row inserted at as_of or later is not matched.
        expect(q._id.$lt.getTimestamp()).toEqual(new Date(asOf));
        const later = mongoose.Types.ObjectId.createFromTime(Date.parse(asOf) / 1000 + 5);
        expect(later > q._id.$lt).toBe(true);
    });

    it('keeps an earlier to_date over as_of', () => {
        const q = c._buildDeleteMatchingQuery({ as_of: '2026-12-08T10:00:00.000Z', filters: { to_date: '2026-12-03T18:29:59.999Z' } });
        expect(q.created_at.$lte).toEqual(new Date('2026-12-03T18:29:59.999Z'));
    });
});

describe('acquirer status responses row shape', () => {
    const acqId = new mongoose.Types.ObjectId().toString();
    const names = {
        merchants: new Map([['MID001', 'Acme']]),
        acquirers: new Map([[acqId, { name: 'Stripe', code: 'STRIPE' }]]),
    };
    const doc = {
        _id: new mongoose.Types.ObjectId(),
        trans_id: 'T1', mid: 'MID001', merchant_order_token: 'tok', acquirer_id: acqId,
        created_at: new Date('2026-12-09T07:20:41.557Z'),
        raw_response: { id: 'cs_1', note: 'x'.repeat(500) },
    };

    it('adds merchant and acquirer names and returns raw_response as JSON text', () => {
        const row = c._toRow(doc, names, null);
        expect(row).toMatchObject({ merchant_name: 'Acme', acquirer_name: 'Stripe', acquirer_code: 'STRIPE', trans_id: 'T1' });
        expect(JSON.parse(row.raw_response)).toEqual(doc.raw_response);
    });

    it('cuts raw_response only when asked, and tolerates missing fields', () => {
        expect(c._toRow(doc, names, 100).raw_response).toHaveLength(101); // 100 chars + "…"
        expect(c._toRow({ _id: 'x', raw_response: 'plain' }, names, 100)).toMatchObject({
            mid: '', merchant_name: '', acquirer_name: '', raw_response: 'plain',
        });
        expect(c._toRow({ _id: 'x' }, names, null).raw_response).toBe('');
    });
});

describe('acquirer status responses count', () => {
    const Model = require('../models/txn_acquirer_status_responses');

    it('uses the stored count when nothing is filtered, and a real count otherwise', async () => {
        const estimated = vi.spyOn(Model, 'estimatedDocumentCount').mockResolvedValue(478);
        const counted = vi.spyOn(Model, 'countDocuments').mockResolvedValue(12);
        expect(await c._countRows({})).toBe(478);
        expect(counted).not.toHaveBeenCalled();
        expect(await c._countRows({ mid: 'MID001' })).toBe(12);
        expect(counted).toHaveBeenCalledWith({ mid: 'MID001' });
        estimated.mockRestore();
        counted.mockRestore();
    });
});

describe('acquirer status responses get one', () => {
    const makeRes = () => {
        const res = {};
        res.status = vi.fn(() => res);
        res.json = vi.fn(() => res);
        return res;
    };

    it('rejects a malformed id before touching the database', async () => {
        const res = makeRes();
        await c.getOne({ body: { id: { $ne: null } } }, res);
        expect(res.status).toHaveBeenCalledWith(400);
    });
});

describe('acquirer status responses wiring', () => {
    const fs = require('fs');
    const path = require('path');
    const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

    it('every route is behind verifyToken and page access; delete/export need their action', () => {
        const lines = read('routes/acquirer_status_responses.js').split('\n').filter((l) => l.startsWith('router.'));
        expect(lines).toHaveLength(6);
        for (const l of lines) expect(l).toMatch(/verifyToken, pageAccess,/);
        expect(lines.find((l) => l.includes("'/export'"))).toMatch(/requireAction\('Export'\)/);
        expect(lines.find((l) => l.includes("'/delete'"))).toMatch(/requireAction\('Delete'\)/);
        expect(lines.find((l) => l.includes("'/delete-matching'"))).toMatch(/requireAction\('Delete'\)/);
    });

    it('generic reads need the page; generic writes are superuser only; Kibana Logs is gone', () => {
        const { READ_ACCESS, WRITE_ACCESS } = require('../utils/modelPolicy');
        expect(READ_ACCESS.txn_acquirer_status_responses).toEqual(['Acquirer Status Responses']);
        // View on the page must not be enough to delete through /base/delete.
        expect(WRITE_ACCESS.txn_acquirer_status_responses).toEqual([]);
        // Same rule for the User-Agent Logs collection.
        expect(READ_ACCESS.txn_ip_audit_logs).toEqual(['User-Agent Logs']);
        expect(WRITE_ACCESS.txn_ip_audit_logs).toEqual([]);
        expect(READ_ACCESS.kibana_logs).toBeUndefined();
        expect(read('app.js')).not.toMatch(/kibana/i);
        expect(read('middleware/acccess.js')).not.toMatch(/Kibana Logs/);
    });

    it('the central activity audit treats the View popup read as a read', async () => {
        const { classify } = await import('../middleware/activityAudit.js');
        expect(classify('POST', '/api/acquirer-status-responses/get')).toBeNull();
        expect(classify('POST', '/api/acquirer-status-responses/list')).toBeNull();
        expect(classify('POST', '/api/acquirer-status-responses/export')).toBe('Export');
        expect(classify('POST', '/api/acquirer-status-responses/delete')).toBe('Delete');
    });
});
