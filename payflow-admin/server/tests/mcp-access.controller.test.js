/**
 * Controller tests for GET/PUT /merchant/mcp-access/byid/:id.
 *
 * No database: the model statics the controller calls are replaced with stubs, so
 * these tests pin down what the controller decides - where mid and updated_by come
 * from, when it writes, when it refuses, and what it audits.
 */

import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';

// services/payout_reports.js is a forked-worker script: on import it registers
// process.on('message') and calls a function that does not exist, which fires on
// vitest's own worker IPC messages. The controller only imports it, so stub it out.
const payoutReportsPath = require.resolve('../services/payout_reports');
require.cache[payoutReportsPath] = { id: payoutReportsPath, filename: payoutReportsPath, loaded: true, exports: {} };

const merchant = require('../models/merchant');
const McpTool = require('../models/mcpTool');
const McpMerchantAccess = require('../models/mcpMerchantAccess');
const AdminLogs = require('../models/adminLogs');
const controller = require('../controllers/merchant_controller');

const MERCHANT_ID = '64b0f0f0f0f0f0f0f0f0f0f0';
const MID = 'MID_001';
const UPDATED_AT = new Date('2026-10-01T10:00:00.000Z');

const TOOLS = [
    { name: 'create_payment_intent', title: 'Create payment intent', group: 'payments', risk: 'WRITE', default_access: 'DENY', status: 'ACTIVE' },
    { name: 'get_status', title: 'Get status', group: 'status', risk: 'READ', default_access: 'ALLOW', status: 'ACTIVE' },
    { name: 'refund_payment', title: 'Refund payment', group: 'refunds', risk: 'DESTRUCTIVE', default_access: 'DENY', status: 'ACTIVE' },
];

// A thenable stand-in for a mongoose Query: the controller only chains .sort() and .lean().
const query = (value) => ({ sort: () => query(value), lean: () => Promise.resolve(value) });

const originals = {
    findById: merchant.findById,
    find: McpTool.find,
    findOne: McpMerchantAccess.findOne,
    findOneAndUpdate: McpMerchantAccess.findOneAndUpdate,
    create: McpMerchantAccess.create,
    addLogs: AdminLogs.addLogs,
};

let state;

function reset(overrides = {}) {
    state = { merchantDoc: { _id: MERCHANT_ID, mid: MID, name: 'Acme' }, row: null, tools: TOOLS, ...overrides };
    merchant.findById = vi.fn(() => query(state.merchantDoc));
    McpTool.find = vi.fn(() => query(state.tools));
    McpMerchantAccess.findOne = vi.fn(() => query(state.row));
    McpMerchantAccess.findOneAndUpdate = vi.fn(async () => ({ mid: MID }));
    McpMerchantAccess.create = vi.fn(async (doc) => doc);
    AdminLogs.addLogs = vi.fn(() => Promise.resolve());
}

function makeRes() {
    const res = { out: null };
    res.success = (data, message) => { res.out = { ok: true, data, message }; return res; };
    res.error = (message, status = 500) => { res.out = { ok: false, message, status }; return res; };
    res.badRequest = (message) => res.error(message, 400);
    return res;
}

const makeReq = ({ id = MERCHANT_ID, body = {}, user = { id: 'u1', email: 'ops@payflow.test', role: 'admin' } } = {}) =>
    ({ params: { id }, body, user, headers: { 'x-activity-page': 'Edit Merchant' } });

const put = async (reqArgs) => {
    const res = makeRes();
    await controller.updateMcpAccess(makeReq(reqArgs), res);
    return res.out;
};

beforeEach(() => reset());

afterAll(() => {
    merchant.findById = originals.findById;
    McpTool.find = originals.find;
    McpMerchantAccess.findOne = originals.findOne;
    McpMerchantAccess.findOneAndUpdate = originals.findOneAndUpdate;
    McpMerchantAccess.create = originals.create;
    AdminLogs.addLogs = originals.addLogs;
});

describe('getMcpAccess', () => {
    const get = async (id) => {
        const res = makeRes();
        await controller.getMcpAccess(makeReq({ id }), res);
        return res.out;
    };

    it('rejects a malformed merchant id without hitting the database', async () => {
        const out = await get('not-an-id');
        expect(out).toMatchObject({ ok: false, status: 400 });
        expect(merchant.findById).not.toHaveBeenCalled();
    });

    it('returns 404 for an unknown merchant', async () => {
        reset({ merchantDoc: null });
        expect(await get(MERCHANT_ID)).toMatchObject({ ok: false, status: 404 });
    });

    it('returns the catalogue and an empty, disabled state when the merchant has no row', async () => {
        const { data } = await get(MERCHANT_ID);
        expect(data).toMatchObject({ mid: MID, exists: false, enabled: false, notes: '', tool_access: [], retired_overrides: [], updatedAt: null });
        expect(data.tools.map((t) => t.name)).toEqual(TOOLS.map((t) => t.name));
        expect(McpTool.find.mock.calls[0][0]).toEqual({ in_code: true });
    });

    it('hides overrides for retired tools and lists them separately', async () => {
        reset({
            row: {
                mid: MID, enabled: true, notes: 'VP-1', updated_by: 'a@b.c', updatedAt: UPDATED_AT,
                tool_access: [{ tool: 'get_status', access: 'DENY' }, { tool: 'gone_tool', access: 'ALLOW' }],
            },
        });
        const { data } = await get(MERCHANT_ID);
        expect(data.exists).toBe(true);
        expect(data.tool_access).toEqual([{ tool: 'get_status', access: 'DENY' }]);
        expect(data.retired_overrides).toEqual(['gone_tool']);
        expect(data.updated_by).toBe('a@b.c');
    });

    it('skips the access lookup for a merchant with no MID yet', async () => {
        reset({ merchantDoc: { _id: MERCHANT_ID, name: 'New' } });
        const { data } = await get(MERCHANT_ID);
        expect(data.mid).toBe('');
        expect(data.exists).toBe(false);
        expect(McpMerchantAccess.findOne).not.toHaveBeenCalled();
    });
});

describe('updateMcpAccess', () => {
    const valid = { enabled: true, notes: 'VP-1', tool_access: [{ tool: 'get_status', access: 'ALLOW' }] };

    it('refuses a merchant with no MID and writes nothing', async () => {
        reset({ merchantDoc: { _id: MERCHANT_ID, name: 'New' } });
        const out = await put({ body: valid });
        expect(out).toMatchObject({ ok: false, status: 400 });
        expect(out.message).toMatch(/no MID/);
        expect(McpMerchantAccess.create).not.toHaveBeenCalled();
    });

    it('rejects an invalid body and writes nothing', async () => {
        const out = await put({ body: { ...valid, tool_access: [{ tool: 'drop_everything', access: 'ALLOW' }] } });
        expect(out).toMatchObject({ ok: false, status: 400 });
        expect(McpMerchantAccess.create).not.toHaveBeenCalled();
        expect(McpMerchantAccess.findOneAndUpdate).not.toHaveBeenCalled();
        expect(AdminLogs.addLogs).not.toHaveBeenCalled();
    });

    it('creates the row using the merchant\'s own MID and the signed-in admin, ignoring body claims', async () => {
        const out = await put({ body: { ...valid, mid: 'OTHER_MERCHANT', updated_by: 'someone-else' } });
        expect(out.ok).toBe(true);
        expect(McpMerchantAccess.create).toHaveBeenCalledTimes(1);
        expect(McpMerchantAccess.create.mock.calls[0][0]).toEqual({
            mid: MID, enabled: true, notes: 'VP-1', updated_by: 'ops@payflow.test',
            tool_access: [{ tool: 'get_status', access: 'ALLOW' }],
        });
    });

    it('falls back to the admin name when the token has no email', async () => {
        await put({ body: valid, user: { id: 'u1', first_name: 'Asha', role: 'admin' } });
        expect(McpMerchantAccess.create.mock.calls[0][0].updated_by).toBe('Asha');
    });

    it('audits a first save as Create under a stable label', async () => {
        const req = makeReq({ body: valid });
        await controller.updateMcpAccess(req, makeRes());
        expect(AdminLogs.addLogs).toHaveBeenCalledTimes(1);
        const entry = AdminLogs.addLogs.mock.calls[0][0];
        expect(entry).toMatchObject({
            action: 'Create', module_label: 'MCP Access', module_name: 'mcp_merchant_access', platform: 'Admin Panel',
            changed_fields: ['enabled', 'notes', 'tool_access'],
        });
        expect(entry.old_data).toEqual({ mid: MID });
        expect(entry.new_data).toMatchObject({ mid: MID, enabled: true });
        // The page header would otherwise override module_label inside addLogs.
        expect(req.headers['x-activity-page']).toBeUndefined();
    });

    it('does nothing when the submitted state equals the stored state, whatever the order', async () => {
        reset({
            row: {
                mid: MID, enabled: true, notes: 'VP-1', updatedAt: UPDATED_AT,
                tool_access: [{ tool: 'refund_payment', access: 'DENY' }, { tool: 'get_status', access: 'ALLOW' }],
            },
        });
        const out = await put({
            body: { enabled: true, notes: 'VP-1', tool_access: [{ tool: 'get_status', access: 'ALLOW' }, { tool: 'refund_payment', access: 'DENY' }] },
        });
        expect(out).toMatchObject({ ok: true, message: 'No changes to save' });
        expect(McpMerchantAccess.findOneAndUpdate).not.toHaveBeenCalled();
        expect(AdminLogs.addLogs).not.toHaveBeenCalled();
    });

    it('updates with a compare-and-set on updatedAt and audits only the changed fields', async () => {
        reset({ row: { mid: MID, enabled: false, notes: 'VP-1', updatedAt: UPDATED_AT, tool_access: [] } });
        const out = await put({ body: valid });
        expect(out.ok).toBe(true);
        const [filter, update] = McpMerchantAccess.findOneAndUpdate.mock.calls[0];
        expect(filter).toEqual({ mid: MID, updatedAt: UPDATED_AT });
        expect(update.$set).toEqual({
            enabled: true, notes: 'VP-1', updated_by: 'ops@payflow.test',
            tool_access: [{ tool: 'get_status', access: 'ALLOW' }],
        });
        const entry = AdminLogs.addLogs.mock.calls[0][0];
        expect(entry.action).toBe('Update');
        expect(entry.changed_fields).toEqual(['enabled', 'tool_access']);
        expect(entry.old_data).toMatchObject({ mid: MID, enabled: false, tool_access: [] });
    });

    it('returns 409 when another admin saved in between (compare-and-set misses)', async () => {
        reset({ row: { mid: MID, enabled: false, notes: '', updatedAt: UPDATED_AT, tool_access: [] } });
        McpMerchantAccess.findOneAndUpdate = vi.fn(async () => null);
        const out = await put({ body: valid });
        expect(out).toMatchObject({ ok: false, status: 409 });
        expect(AdminLogs.addLogs).not.toHaveBeenCalled();
    });

    it('returns 409 before writing when expected_updated_at is stale', async () => {
        reset({ row: { mid: MID, enabled: false, notes: '', updatedAt: UPDATED_AT, tool_access: [] } });
        const out = await put({ body: { ...valid, expected_updated_at: '2026-09-01T00:00:00.000Z' } });
        expect(out).toMatchObject({ ok: false, status: 409 });
        expect(McpMerchantAccess.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('accepts a matching expected_updated_at', async () => {
        reset({ row: { mid: MID, enabled: false, notes: '', updatedAt: UPDATED_AT, tool_access: [] } });
        const out = await put({ body: { ...valid, expected_updated_at: UPDATED_AT.toISOString() } });
        expect(out.ok).toBe(true);
    });

    it('returns 409 if a row appeared after the client loaded none', async () => {
        reset({ row: { mid: MID, enabled: false, notes: '', updatedAt: UPDATED_AT, tool_access: [] } });
        const out = await put({ body: { ...valid, expected_updated_at: null } });
        expect(out).toMatchObject({ ok: false, status: 409 });
    });

    it('maps a duplicate-key race on first save to 409', async () => {
        McpMerchantAccess.create = vi.fn(async () => { throw Object.assign(new Error('dup'), { code: 11000 }); });
        expect(await put({ body: valid })).toMatchObject({ ok: false, status: 409 });
    });

    it('drops overrides for retired tools and records them in the audit entry', async () => {
        reset({
            row: {
                mid: MID, enabled: true, notes: 'VP-1', updatedAt: UPDATED_AT,
                tool_access: [{ tool: 'get_status', access: 'ALLOW' }, { tool: 'gone_tool', access: 'ALLOW' }],
            },
        });
        const out = await put({ body: valid });
        expect(out.ok).toBe(true);
        expect(McpMerchantAccess.findOneAndUpdate.mock.calls[0][1].$set.tool_access).toEqual([{ tool: 'get_status', access: 'ALLOW' }]);
        const entry = AdminLogs.addLogs.mock.calls[0][0];
        expect(entry.new_data.dropped_retired_tool_overrides).toEqual(['gone_tool']);
        expect(entry.old_data.tool_access).toContainEqual({ tool: 'gone_tool', access: 'ALLOW' });
    });

    it('still succeeds when writing the audit entry fails', async () => {
        AdminLogs.addLogs = vi.fn(() => Promise.reject(new Error('log db down')));
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const out = await put({ body: valid });
        await new Promise((resolve) => setImmediate(resolve));
        expect(out.ok).toBe(true);
        errorSpy.mockRestore();
    });
});
