/**
 * merchants.skip_status_check_rate_limit - the schema field, the hooks that keep every generic
 * writer away from it, and PUT /merchant/skip-status-check-rate-limit/byid/:id.
 *
 * No database: model statics are replaced with stubs, so these tests pin down what the code
 * decides (what it accepts, when it writes, what it audits), not what MongoDB does.
 */

import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';

// services/payout_reports.js is a forked-worker script that misbehaves on import under vitest;
// the controller only imports it, so stub it out (same as mcp-access.controller.test.js).
const payoutReportsPath = require.resolve('../services/payout_reports');
require.cache[payoutReportsPath] = { id: payoutReportsPath, filename: payoutReportsPath, loaded: true, exports: {} };

const merchant = require('../models/merchant');
const AdminLogs = require('../models/adminLogs');
const controller = require('../controllers/merchant_controller');
const { FIELD, stripFlagFromUpdate } = require('../utils/status-check-flag');

const MERCHANT_ID = '64b0f0f0f0f0f0f0f0f0f0f0';

describe('stripFlagFromUpdate', () => {
    it('removes the flag from the top level and from $set, $setOnInsert and $unset', () => {
        const update = {
            name: 'Acme',
            [FIELD]: true,
            $set: { email: 'a@b.c', [FIELD]: true },
            $setOnInsert: { [FIELD]: true },
            $unset: { [FIELD]: '' },
        };
        expect(stripFlagFromUpdate(update)).toEqual({
            name: 'Acme',
            $set: { email: 'a@b.c' },
            $setOnInsert: {},
            $unset: {},
        });
    });

    it('leaves updates without the flag, pipeline updates and non-objects alone', () => {
        const plain = { $set: { name: 'x' } };
        expect(stripFlagFromUpdate(plain)).toEqual({ $set: { name: 'x' } });
        const pipeline = [{ $set: { [FIELD]: true } }];
        expect(stripFlagFromUpdate(pipeline)).toBe(pipeline);
        expect(stripFlagFromUpdate(null)).toBeNull();
        expect(stripFlagFromUpdate(undefined)).toBeUndefined();
    });
});

describe('merchant schema', () => {
    it('declares the field as a Boolean that defaults to false (strict mode would drop it otherwise)', () => {
        const path = merchant.schema.path(FIELD);
        expect(path).toBeDefined();
        expect(path.instance).toBe('Boolean');
        expect(path.defaultValue).toBe(false);
        expect(merchant.schema.options.strict).not.toBe(false);
    });

    // Runs the schema's registered pre hooks against a real Query / document, without a database.
    const runPre = (name, context) =>
        new Promise((resolve, reject) => {
            merchant.schema.s.hooks.execPre(name, context, [], (err) => (err ? reject(err) : resolve()));
        });

    for (const op of ['findOneAndUpdate', 'updateOne', 'updateMany']) {
        it(`${op}: a generic write cannot change the flag`, async () => {
            const query = merchant[op]({ _id: MERCHANT_ID }, { name: 'Acme', [FIELD]: true, $set: { [FIELD]: true } });
            await runPre(op, query);
            const update = query.getUpdate();
            expect(update[FIELD]).toBeUndefined();
            expect(update.$set?.[FIELD]).toBeUndefined();
            expect(update.name).toBe('Acme');
        });
    }

    it('findByIdAndUpdate (what /base/create runs) cannot change the flag either', async () => {
        const query = merchant.findByIdAndUpdate(MERCHANT_ID, { name: 'Acme', [FIELD]: true }, { new: true });
        await runPre('findOneAndUpdate', query);
        expect(query.getUpdate()[FIELD]).toBeUndefined();
    });

    it('a new merchant always starts with the limit enforced, whatever the payload said', async () => {
        const doc = new merchant({ name: 'Acme', [FIELD]: true });
        await runPre('save', doc);
        expect(doc.get(FIELD)).toBe(false);
    });

    it('saving an existing merchant never persists a changed flag', async () => {
        const doc = merchant.hydrate({ _id: MERCHANT_ID, name: 'Acme', [FIELD]: false });
        doc.set(FIELD, true);
        expect(doc.isModified(FIELD)).toBe(true);
        await runPre('save', doc);
        expect(doc.isModified(FIELD)).toBe(false);
    });
});

describe('merchant.setSkipStatusCheckRateLimit', () => {
    const originalCollection = Object.getOwnPropertyDescriptor(merchant, 'collection');
    afterAll(() => {
        if (originalCollection) Object.defineProperty(merchant, 'collection', originalCollection);
    });

    it('refuses anything but a real boolean before touching the database', async () => {
        const updateOne = vi.fn();
        Object.defineProperty(merchant, 'collection', { value: { updateOne }, configurable: true });
        for (const bad of ['true', 'false', 1, 0, null, undefined, {}, []]) {
            await expect(merchant.setSkipStatusCheckRateLimit(MERCHANT_ID, bad)).rejects.toThrow(TypeError);
        }
        expect(updateOne).not.toHaveBeenCalled();
    });

    it('writes exactly the boolean it was given, to that merchant only', async () => {
        const updateOne = vi.fn(async () => ({ matchedCount: 1 }));
        Object.defineProperty(merchant, 'collection', { value: { updateOne }, configurable: true });
        expect(await merchant.setSkipStatusCheckRateLimit(MERCHANT_ID, true)).toEqual({ matched: true });
        const [filter, update] = updateOne.mock.calls[0];
        expect(String(filter._id)).toBe(MERCHANT_ID);
        expect(update.$set[FIELD]).toBe(true);
        expect(Object.keys(update.$set).sort()).toEqual([FIELD, 'updatedAt'].sort());
    });

    it('reports an unknown merchant as not matched', async () => {
        const updateOne = vi.fn(async () => ({ matchedCount: 0 }));
        Object.defineProperty(merchant, 'collection', { value: { updateOne }, configurable: true });
        expect(await merchant.setSkipStatusCheckRateLimit(MERCHANT_ID, false)).toEqual({ matched: false });
    });
});

describe('setSkipStatusCheckRateLimit controller', () => {
    const originals = {
        findById: merchant.findById,
        setSkipStatusCheckRateLimit: merchant.setSkipStatusCheckRateLimit,
        addLogs: AdminLogs.addLogs,
    };

    // The controller reads the merchant twice: before the write and again after it.
    let stored;
    const leanQuery = (valueFn) => ({ lean: () => Promise.resolve(valueFn()) });

    function reset({ merchantDoc = { _id: MERCHANT_ID, mid: 'MID_001', name: 'Acme' }, matched = true } = {}) {
        stored = merchantDoc ? { ...merchantDoc } : null;
        merchant.findById = vi.fn(() => leanQuery(() => (stored ? { ...stored } : null)));
        merchant.setSkipStatusCheckRateLimit = vi.fn(async (id, enabled) => {
            if (matched && stored) stored[FIELD] = enabled;
            return { matched };
        });
        AdminLogs.addLogs = vi.fn(() => Promise.resolve());
    }

    function makeRes() {
        const res = { out: null };
        res.success = (data, message) => { res.out = { ok: true, data, message }; return res; };
        res.error = (message, status = 500) => { res.out = { ok: false, message, status }; return res; };
        return res;
    }

    const call = async ({ id = MERCHANT_ID, body = { enabled: true } } = {}) => {
        const res = makeRes();
        const req = {
            params: { id },
            body,
            user: { id: 'u1', first_name: 'Ops', role: 'admin' },
            headers: { 'x-activity-page': 'Edit Merchant' },
        };
        await controller.setSkipStatusCheckRateLimit(req, res);
        return { out: res.out, req };
    };

    beforeEach(() => reset());
    afterAll(() => {
        merchant.findById = originals.findById;
        merchant.setSkipStatusCheckRateLimit = originals.setSkipStatusCheckRateLimit;
        AdminLogs.addLogs = originals.addLogs;
    });

    it('rejects a malformed merchant id without touching the database', async () => {
        const { out } = await call({ id: 'not-an-id' });
        expect(out).toMatchObject({ ok: false, status: 400 });
        expect(merchant.findById).not.toHaveBeenCalled();
    });

    it('rejects every non-boolean value of enabled, so "true" or 1 can never be cast into a switch-off', async () => {
        for (const bad of ['true', 'false', 1, 0, null, undefined, {}, []]) {
            const { out } = await call({ body: { enabled: bad } });
            expect(out).toMatchObject({ ok: false, status: 400 });
        }
        expect((await call({ body: null })).out).toMatchObject({ ok: false, status: 400 }); // no body at all
        expect(merchant.setSkipStatusCheckRateLimit).not.toHaveBeenCalled();
        expect(AdminLogs.addLogs).not.toHaveBeenCalled();
    });

    it('returns 404 for an unknown merchant', async () => {
        reset({ merchantDoc: null });
        expect((await call()).out).toMatchObject({ ok: false, status: 404 });
        expect(merchant.setSkipStatusCheckRateLimit).not.toHaveBeenCalled();
    });

    it('returns 404 when the merchant disappears between the read and the write', async () => {
        reset({ matched: false });
        expect((await call()).out).toMatchObject({ ok: false, status: 404 });
        expect(AdminLogs.addLogs).not.toHaveBeenCalled();
    });

    it('switches it on, answers with the stored value and writes one audit entry', async () => {
        const { out, req } = await call({ body: { enabled: true } });
        expect(out.ok).toBe(true);
        expect(out.data).toEqual({ [FIELD]: true, changed: true });
        expect(merchant.setSkipStatusCheckRateLimit).toHaveBeenCalledWith(MERCHANT_ID, true);

        expect(AdminLogs.addLogs).toHaveBeenCalledTimes(1);
        const entry = AdminLogs.addLogs.mock.calls[0][0];
        expect(entry).toMatchObject({
            module_name: 'merchant',
            module_label: 'Status Check Rate Limit',
            action: 'Update',
            created_by: 'u1',
            changed_fields: [FIELD],
            old_data: { mid: 'MID_001', [FIELD]: false },
            new_data: { mid: 'MID_001', [FIELD]: true },
        });
        expect(entry.action_description).toMatch(/Switched ON/);
        expect(String(entry.module_id)).toBe(MERCHANT_ID);
        expect(req.headers['x-activity-page']).toBeUndefined(); // the stable label wins over the page header
    });

    it('switches it off again and audits that too', async () => {
        reset({ merchantDoc: { _id: MERCHANT_ID, mid: 'MID_001', name: 'Acme', [FIELD]: true } });
        const { out } = await call({ body: { enabled: false } });
        expect(out.data).toEqual({ [FIELD]: false, changed: true });
        const entry = AdminLogs.addLogs.mock.calls[0][0];
        expect(entry.action_description).toMatch(/Switched OFF/);
        expect(entry.old_data[FIELD]).toBe(true);
        expect(entry.new_data[FIELD]).toBe(false);
    });

    it('does nothing and audits nothing when it is already in the requested state', async () => {
        reset({ merchantDoc: { _id: MERCHANT_ID, mid: 'MID_001', name: 'Acme', [FIELD]: true } });
        const { out } = await call({ body: { enabled: true } });
        expect(out.data).toEqual({ [FIELD]: true, changed: false });
        expect(merchant.setSkipStatusCheckRateLimit).not.toHaveBeenCalled();
        expect(AdminLogs.addLogs).not.toHaveBeenCalled();
    });

    it('reads only a stored boolean true as on: the string "true" or 1 count as off', async () => {
        for (const odd of ['true', 1, null]) {
            reset({ merchantDoc: { _id: MERCHANT_ID, mid: 'MID_001', name: 'Acme', [FIELD]: odd } });
            const { out } = await call({ body: { enabled: false } });
            expect(out.data.changed).toBe(false);
        }
    });

    it('fails with 500 if the stored value is not what was asked for', async () => {
        reset();
        merchant.setSkipStatusCheckRateLimit = vi.fn(async () => ({ matched: true })); // write silently lost
        const { out } = await call({ body: { enabled: true } });
        expect(out).toMatchObject({ ok: false, status: 500 });
        expect(AdminLogs.addLogs).not.toHaveBeenCalled();
    });

    it('does not fail the request when the audit write fails', async () => {
        AdminLogs.addLogs = vi.fn(() => Promise.reject(new Error('audit down')));
        const { out } = await call({ body: { enabled: true } });
        expect(out.ok).toBe(true);
    });
});

describe('wiring', () => {
    const fs = require('fs');
    const path = require('path');
    const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

    it('the route is a PUT behind verifyToken and the Edit permission, before body decryption', () => {
        const line = read('routes/merchant.js')
            .split('\n')
            .find((l) => l.includes('setSkipStatusCheckRateLimit'));
        expect(line).toMatch(/router\.put\("\/skip-status-check-rate-limit\/byid\/:id"/);
        expect(line.indexOf('verifyToken')).toBeLessThan(line.indexOf('requireMerchantEdit'));
        expect(line.indexOf('requireMerchantEdit')).toBeLessThan(line.indexOf('reqDecrypt'));
    });

    it('the central activity audit leaves this route to the controller\'s own audit entry (no duplicate)', async () => {
        // Same import style as activity-audit-bulk-payout.test.js: the test-only export is only visible via import().
        const { classify } = await import('../middleware/activityAudit.js');
        expect(classify('PUT', `/api/merchant/skip-status-check-rate-limit/byid/${MERCHANT_ID}`)).toBeNull();
    });

    // The source of one exported handler: from its declaration to the next module.exports.
    const handlerSource = (name) => {
        const src = read('controllers/merchant_controller.js');
        const start = src.indexOf(`module.exports.${name} =`);
        expect(start).toBeGreaterThan(-1);
        const next = src.indexOf('\nmodule.exports.', start + 1);
        return src.slice(start, next === -1 ? undefined : next);
    };

    it('the OTHER SETTINGS tab read returns the flag', () => {
        expect(handlerSource('otherDetails')).toMatch(/\[STATUS_CHECK_FLAG\]: 1/);
    });

    it('the flag is kept out of the other merchant reads that use an explicit projection', () => {
        for (const name of ['merchant_config', 'basicDetails']) {
            expect(handlerSource(name)).not.toMatch(/skip_status_check|STATUS_CHECK_FLAG/);
        }
    });
});
