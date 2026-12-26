/**
 * Controller tests for the MCP token endpoints, created the way a personal access token is:
 * a name, then scopes (tools), then generate.
 *
 *   POST /mcp-access/byid/:id/key          generate a token (name + scopes) or regenerate the active one
 *   POST /mcp-access/byid/:id/key/revoke   revoke
 *
 * No database. A small in-memory stand-in for the mcpMerchantAccess collection records exactly
 * what the controller writes, and `verify` follows the MCP server's documented rule (look up by
 * key_id, compare sha256(secret), refuse if revoked), so "rotate kills the old key" is shown by
 * trying both tokens, not assumed.
 */

import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';

// services/payout_reports.js registers a process.on('message') handler on import that fires on
// vitest's own IPC. The controller only imports it, so stub it (as in the other MCP tests).
const payoutReportsPath = require.resolve('../services/payout_reports');
require.cache[payoutReportsPath] = { id: payoutReportsPath, filename: payoutReportsPath, loaded: true, exports: {} };

// The token is kept encrypted with AES_SECRET so an admin can show it again; the same secret opens it here.
process.env.AES_SECRET = process.env.AES_SECRET || 'unit-test-aes-secret';

const crypto = require('crypto');
const { decrypt } = require('../services/crypto');
const merchant = require('../models/merchant');
const McpTool = require('../models/mcpTool');
const McpMerchantAccess = require('../models/mcpMerchantAccess');
const AdminLogs = require('../models/adminLogs');
const controller = require('../controllers/merchant_controller');
const merchantRouter = require('../routes/merchant');

const MERCHANT_ID = '64b0f0f0f0f0f0f0f0f0f0f0';
const MID = 'MID_001';
const TOKEN_PATTERN = /^vmcp_([0-9a-f]{16})_([0-9a-f]{64})$/;
const sha256 = (value) => crypto.createHash('sha256').update(value, 'utf8').digest('hex');

const TOOLS = [
    { name: 'get_status', title: 'Get status', group: 'status', risk: 'READ', default_access: 'ALLOW', status: 'ACTIVE' },
    { name: 'create_payment_intent', title: 'Create payment intent', group: 'payments', risk: 'WRITE', default_access: 'DENY', status: 'ACTIVE' },
    { name: 'refund_payment', title: 'Refund payment', group: 'refunds', risk: 'DESTRUCTIVE', default_access: 'DENY', status: 'ACTIVE' },
    { name: 'legacy_report', title: 'Legacy report', group: 'reports', risk: 'READ', default_access: 'ALLOW', status: 'DISABLED' },
];

/** A valid request to create a token: a name and its scopes. expected_key_id null = "the operator saw no key". */
const newToken = (overrides = {}) => ({ name: 'Chatbot production', scopes: ['get_status'], expected_key_id: null, ...overrides });

const originals = {
    findById: merchant.findById,
    find: McpTool.find,
    findOne: McpMerchantAccess.findOne,
    updateOne: McpMerchantAccess.updateOne,
    findOneAndUpdate: McpMerchantAccess.findOneAndUpdate,
    create: McpMerchantAccess.create,
    addLogs: AdminLogs.addLogs,
    logsFindOne: AdminLogs.findOne,
};

const query = (value) => ({ sort: () => query(value), lean: () => Promise.resolve(value) });

// ── in-memory mcpMerchantAccess ─────────────────────────────────────────────
let rows;
let calls; // every write the controller attempted, as it was sent

const matches = (row, filter) =>
    Object.entries(filter).every(([field, cond]) => {
        if (cond && typeof cond === 'object' && '$exists' in cond) return (row[field] !== undefined) === cond.$exists;
        if (cond === null) return row[field] === undefined || row[field] === null;
        return row[field] === cond;
    });

const project = (row, projection) => {
    if (!row) return null;
    const out = { ...row };
    if (projection && Object.values(projection).includes(0)) {
        for (const [field, flag] of Object.entries(projection)) if (flag === 0) delete out[field];
    }
    return out;
};

/** The MCP server's rule (mcp/merchantKey.js): look up by key_id, hash the SECRET half, refuse if revoked. */
const verify = (token) => {
    const parts = TOKEN_PATTERN.exec(token);
    if (!parts) return { ok: false, why: 'malformed' };
    const row = rows.find((r) => r.key_id === parts[1]);
    if (!row) return { ok: false, why: 'unknown key id' };
    if (row.key_hash !== sha256(parts[2])) return { ok: false, why: 'wrong secret' };
    if (row.key_revoked_at) return { ok: false, why: 'revoked' };
    return { ok: true, mid: row.mid };
};

/** A saved, switched-on merchant that can use get_status by default. */
const readyRow = (overrides = {}) => ({ mid: MID, enabled: true, tool_access: [], notes: '', ...overrides });

function reset({ merchantDoc = { _id: MERCHANT_ID, mid: MID, name: 'Acme' }, seed = [readyRow()], tools = TOOLS } = {}) {
    rows = seed.map((r) => ({ ...r }));
    calls = { updateOne: [], create: [], findOne: [], audit: [] };

    merchant.findById = vi.fn(() => query(merchantDoc));
    McpTool.find = vi.fn(() => query(tools));
    McpMerchantAccess.findOne = vi.fn((filter, projection) => {
        calls.findOne.push({ filter, projection });
        return query(project(rows.find((r) => matches(r, filter)) || null, projection));
    });
    McpMerchantAccess.updateOne = vi.fn(async (filter, update) => {
        calls.updateOne.push({ filter, update });
        const row = rows.find((r) => matches(r, filter));
        if (!row) return { matchedCount: 0 };
        Object.assign(row, update.$set || {}, { updatedAt: new Date() });
        for (const field of Object.keys(update.$unset || {})) delete row[field];
        return { matchedCount: 1 };
    });
    McpMerchantAccess.findOneAndUpdate = vi.fn(async () => ({ mid: MID }));
    McpMerchantAccess.create = vi.fn(async (doc) => {
        calls.create.push(doc);
        rows.push({ ...doc, createdAt: new Date(), updatedAt: new Date() });
        return doc;
    });
    AdminLogs.addLogs = vi.fn((entry) => { calls.audit.push(entry); return Promise.resolve(); });
    AdminLogs.findOne = vi.fn(() => query({ created_by_name: 'Asha' }));
}

// ── req / res helpers ───────────────────────────────────────────────────────
function makeRes() {
    const res = { out: null, locals: {}, headers: {} };
    res.success = (data, message) => { res.out = { ok: true, data, message }; return res; };
    res.error = (message, status = 500) => { res.out = { ok: false, message, status }; return res; };
    res.badRequest = (message) => res.error(message, 400);
    res.set = (name, value) => { res.headers[name] = value; return res; };
    return res;
}

const makeReq = ({ id = MERCHANT_ID, body = {}, user = { id: 'u1', email: 'ops@payflow.test', role: 'admin' } } = {}) =>
    ({ params: { id }, body, user, headers: { 'x-activity-page': 'Edit Merchant' } });

const call = async (handler, reqArgs) => {
    const res = makeRes();
    await handler(makeReq(reqArgs), res);
    return res;
};

const issue = (body = newToken(), extra = {}) => call(controller.issueMcpKey, { body, ...extra });
const revoke = (body) => call(controller.revokeMcpKey, { body });
const reveal = (body) => call(controller.revealMcpKey, { body });
const rescope = (body) => call(controller.updateMcpKeyScopes, { body });

/** Everything that left the controller toward storage, logs or the console, as one string. */
const leakSurface = (consoleSpies) => JSON.stringify({
    updateOne: calls.updateOne, create: calls.create, audit: calls.audit,
    console: consoleSpies.flatMap((spy) => spy.mock.calls),
});

const allowedOf = (row) => row.tool_access.filter((e) => e.access === 'ALLOW').map((e) => e.tool).sort();

let consoleSpies;
beforeEach(() => {
    reset();
    consoleSpies = ['log', 'info', 'warn', 'error', 'debug'].map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
});

afterAll(() => {
    vi.restoreAllMocks();
    merchant.findById = originals.findById;
    McpTool.find = originals.find;
    McpMerchantAccess.findOne = originals.findOne;
    McpMerchantAccess.updateOne = originals.updateOne;
    McpMerchantAccess.findOneAndUpdate = originals.findOneAndUpdate;
    McpMerchantAccess.create = originals.create;
    AdminLogs.addLogs = originals.addLogs;
    AdminLogs.findOne = originals.logsFindOne;
});

// ═══════════════════════════════════════════════════════════════════════════
describe('generate a token: name, then scopes, then generate', () => {
    it('returns the full token once, in data.token, and nowhere else in the response', async () => {
        const res = await issue();
        expect(res.out.ok).toBe(true);
        const token = res.out.data.token;
        expect(token).toMatch(TOKEN_PATTERN);
        const secret = TOKEN_PATTERN.exec(token)[2];
        expect(JSON.stringify(res.out).split(secret).length - 1).toBe(1);
        expect(res.out.data).toMatchObject({ has_key: true, key_id: TOKEN_PATTERN.exec(token)[1], key_name: 'Chatbot production' });
    });

    it('stores key_id and the hash of the SECRET half for the MCP server, never the token or the secret in plain text', async () => {
        const token = (await issue()).out.data.token;
        const [, keyId, secret] = TOKEN_PATTERN.exec(token);
        expect(rows).toHaveLength(1);
        expect(rows[0].key_id).toBe(keyId);
        expect(rows[0].key_hash).toBe(sha256(secret));
        expect(rows[0].key_hash).not.toBe(sha256(token));
        expect(JSON.stringify(rows)).not.toContain(secret);
        expect(JSON.stringify(rows)).not.toContain(token);
    });

    it('keeps the token itself only as ciphertext in key_token_enc, so an admin can show it again', async () => {
        const token = (await issue()).out.data.token;
        const stored = rows[0].key_token_enc;
        expect(typeof stored).toBe('string');
        expect(stored).not.toBe('');
        expect(stored).not.toContain(TOKEN_PATTERN.exec(token)[2]);
        expect(decrypt(stored)).toBe(token);
    });

    it('never sends the token or secret to the database, the audit log, or the console', async () => {
        const token = (await issue()).out.data.token;
        const surface = leakSurface(consoleSpies);
        expect(surface).not.toContain(token);
        expect(surface).not.toContain(TOKEN_PATTERN.exec(token)[2]);
    });

    it('saves the chosen scopes as the merchant\'s access list: ALLOW for each selected tool, DENY for every other', async () => {
        await issue(newToken({ scopes: ['create_payment_intent', 'get_status'] }));
        expect(rows[0].tool_access).toEqual([
            { tool: 'get_status', access: 'ALLOW' },
            { tool: 'create_payment_intent', access: 'ALLOW' },
            { tool: 'refund_payment', access: 'DENY' },
            { tool: 'legacy_report', access: 'DENY' },
        ]);
    });

    it('makes the scopes exact: a default-allowed read tool that was not selected is denied', async () => {
        await issue(newToken({ scopes: ['refund_payment'] }));
        expect(allowedOf(rows[0])).toEqual(['refund_payment']);
        expect(rows[0].tool_access.find((e) => e.tool === 'get_status').access).toBe('DENY');
    });

    it('returns the scopes the token covers, and records them in the audit entry', async () => {
        const res = await issue(newToken({ scopes: ['get_status', 'create_payment_intent'] }));
        expect(res.out.data.allowed_tools).toEqual(['get_status', 'create_payment_intent']);
        expect(calls.audit[0].new_data.allowed_tools).toEqual(['get_status', 'create_payment_intent']);
    });

    it('creates the row, switched ON, for a merchant that has no MCP access saved yet', async () => {
        reset({ seed: [] });
        const res = await issue();
        expect(res.out.ok).toBe(true);
        expect(calls.create).toHaveLength(1);
        expect(calls.create[0]).toMatchObject({ mid: MID, enabled: true, key_name: 'Chatbot production', updated_by: 'ops@payflow.test' });
        expect(rows[0].enabled).toBe(true);
    });

    it('switches an existing but switched-off merchant ON as part of generating, and replaces its old scopes', async () => {
        reset({ seed: [readyRow({ enabled: false, tool_access: [{ tool: 'refund_payment', access: 'ALLOW' }] })] });
        await issue(newToken({ scopes: ['get_status'] }));
        expect(rows[0].enabled).toBe(true);
        expect(allowedOf(rows[0])).toEqual(['get_status']);
    });

    it('keeps notes and the merchant row otherwise untouched', async () => {
        reset({ seed: [readyRow({ notes: 'VP-1' })] });
        await issue();
        expect(rows[0].notes).toBe('VP-1');
    });

    it('trims the token name', async () => {
        await issue(newToken({ name: '  Spaced   name ' }));
        expect(rows[0].key_name).toBe('Spaced name');
    });

    it('records the signed-in admin as updated_by and sets key_issued_at', async () => {
        await issue();
        expect(rows[0].updated_by).toBe('ops@payflow.test');
        expect(rows[0].key_issued_at).toBeInstanceOf(Date);
    });

    it('audits who, which merchant, the key_id and the name, with no hash and no secret', async () => {
        const res = await issue();
        const keyId = res.out.data.key_id;
        const entry = calls.audit[0];
        expect(entry).toMatchObject({ action: 'Create', module_label: 'MCP Access', created_by: 'u1', created_by_name: 'ops@payflow.test' });
        expect(entry.action_description).toBe(`Issued MCP key ${keyId} for merchant: Acme`);
        expect(entry.new_data).toMatchObject({ mid: MID, key_id: keyId, key_name: 'Chatbot production' });
        expect(JSON.stringify(entry)).not.toContain(rows[0].key_hash);
    });

    it('marks the response sensitive and non-cacheable', async () => {
        const res = await issue();
        expect(res.locals.sensitiveResponse).toBe(true);
        expect(res.headers['Cache-Control']).toBe('no-store');
    });

    it('never writes null into key_id, and removes key_revoked_at with $unset rather than nulling it', async () => {
        await issue();
        expect(calls.updateOne).toHaveLength(1);
        const { update } = calls.updateOne[0];
        expect(update.$set.key_id).toMatch(/^[0-9a-f]{16}$/);
        expect(update.$unset).toEqual({ key_revoked_at: 1 });
        expect('key_revoked_at' in rows[0]).toBe(false);
    });

    it('does not echo the token when the write fails', async () => {
        McpMerchantAccess.updateOne = vi.fn(async () => { throw new Error('write failed'); });
        const res = await issue();
        expect(res.out).toMatchObject({ ok: false, status: 500 });
        expect(JSON.stringify(res.out)).not.toMatch(/vmcp_/);
        expect(res.locals.sensitiveResponse).toBeUndefined();
    });

    it('refuses without a token if another admin changed the key in between (compare-and-set misses)', async () => {
        McpMerchantAccess.updateOne = vi.fn(async () => ({ matchedCount: 0 }));
        const res = await issue();
        expect(res.out).toMatchObject({ ok: false, status: 409 });
        expect(JSON.stringify(res.out)).not.toMatch(/vmcp_/);
        expect(calls.audit).toHaveLength(0);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
describe('generating needs a name and scopes, and refuses everything else', () => {
    const expectRefused = (res, status, messagePattern) => {
        expect(res.out).toMatchObject({ ok: false, status });
        expect(res.out.message).toMatch(messagePattern);
        expect(calls.updateOne).toHaveLength(0);
        expect(calls.create).toHaveLength(0);
        expect(calls.audit).toHaveLength(0);
        expect(JSON.stringify(res.out)).not.toMatch(/vmcp_/);
        expect(res.locals.sensitiveResponse).toBeUndefined();
        expect(rows.every((r) => r.key_id === undefined)).toBe(true);
    };

    it('refuses with no name', async () => {
        expectRefused(await issue(newToken({ name: undefined })), 400, /Token name is required/);
    });

    it('refuses a blank name', async () => {
        expectRefused(await issue(newToken({ name: '   ' })), 400, /Token name is required/);
    });

    it('refuses a name that is too long', async () => {
        expectRefused(await issue(newToken({ name: 'x'.repeat(61) })), 400, /longer than/);
    });

    it('refuses with no scopes field at all, and says what to do', async () => {
        const { scopes, ...noScopes } = newToken();
        expectRefused(await issue(noScopes), 400, /Name the token and select its scopes/);
    });

    it('refuses an empty scope list: a token must have at least one scope', async () => {
        expectRefused(await issue(newToken({ scopes: [] })), 400, /at least one scope/);
    });

    it('refuses a tool that is not in the catalogue', async () => {
        expectRefused(await issue(newToken({ scopes: ['drop_database'] })), 400, /drop_database/);
    });

    it('refuses a tool PayFlow has globally disabled', async () => {
        expectRefused(await issue(newToken({ scopes: ['legacy_report'] })), 400, /disabled by PayFlow/);
    });

    it('refuses a duplicated scope', async () => {
        expectRefused(await issue(newToken({ scopes: ['get_status', 'get_status'] })), 400, /more than once/);
    });

    it('refuses a merchant with no MID and writes nothing', async () => {
        reset({ merchantDoc: { _id: MERCHANT_ID, name: 'New' } });
        const res = await issue();
        expect(res.out).toMatchObject({ ok: false, status: 400 });
        expect(res.out.message).toMatch(/no MID/);
        expect(calls.create).toHaveLength(0);
        expect(calls.updateOne).toHaveLength(0);
    });

    it('returns 404 for an unknown merchant and 400 for a malformed id', async () => {
        reset({ merchantDoc: null });
        expect((await issue()).out).toMatchObject({ ok: false, status: 404 });
        expect((await issue(newToken(), { id: 'nope' })).out).toMatchObject({ ok: false, status: 400 });
    });

    it('refuses a malformed expected_key_id', async () => {
        const res = await issue(newToken({ expected_key_id: 'not-a-key-id' }));
        expect(res.out).toMatchObject({ ok: false, status: 400 });
        expect(calls.updateOne).toHaveLength(0);
    });

    it('refuses to generate from a stale screen: the operator saw no key, but one exists now', async () => {
        const first = (await issue()).out.data;
        const stale = await issue(newToken({ expected_key_id: null }));
        expect(stale.out).toMatchObject({ ok: false, status: 409 });
        expect(verify(first.token)).toMatchObject({ ok: true });
    });
});

// ═══════════════════════════════════════════════════════════════════════════
describe('regenerate the active token', () => {
    const first = async () => (await issue()).out.data;

    it('kills the old key at once and the new one works, with the same name and scopes', async () => {
        const one = await first();
        const scopesBefore = JSON.stringify(rows[0].tool_access);

        const two = (await issue({ expected_key_id: one.key_id })).out.data;
        expect(two.token).not.toBe(one.token);
        expect(two.key_id).not.toBe(one.key_id);
        expect(verify(one.token)).toMatchObject({ ok: false });
        expect(verify(two.token)).toMatchObject({ ok: true, mid: MID });
        expect(rows[0].key_name).toBe('Chatbot production');
        expect(JSON.stringify(rows[0].tool_access)).toBe(scopesBefore);
        expect(rows).toHaveLength(1);
    });

    it('does not rewrite the access list when regenerating', async () => {
        const one = await first();
        await issue({ expected_key_id: one.key_id });
        const { update } = calls.updateOne[1];
        expect(update.$set.tool_access).toBeUndefined();
        expect(update.$set.enabled).toBeUndefined();
    });

    it('cannot rename or re-scope a token: a name or scopes sent with a regenerate are refused, and nothing changes', async () => {
        const one = await first();
        const snapshot = JSON.stringify(rows[0]);
        const updatesBefore = calls.updateOne.length;
        for (const extra of [{ name: 'Chatbot v2' }, { scopes: ['refund_payment'] }, { name: 'x', scopes: ['get_status'] }]) {
            const res = await issue({ expected_key_id: one.key_id, ...extra });
            expect(res.out).toMatchObject({ ok: false, status: 400 });
            expect(res.out.message).toMatch(/Edit the scopes/);
            expect(JSON.stringify(res.out)).not.toMatch(/vmcp_/);
        }
        expect(calls.updateOne).toHaveLength(updatesBefore);
        expect(JSON.stringify(rows[0])).toBe(snapshot);
        expect(verify(one.token)).toMatchObject({ ok: true });
    });

    it('replaces the stored copy: it opens to the new token, not the old one', async () => {
        const one = await first();
        const oldCopy = rows[0].key_token_enc;
        const two = (await issue({ expected_key_id: one.key_id })).out.data;
        expect(rows[0].key_token_enc).not.toBe(oldCopy);
        expect(decrypt(rows[0].key_token_enc)).toBe(two.token);
    });

    it('revoking and generating a new token also changes the name and scopes', async () => {
        const one = await first();
        await revoke({ expected_key_id: one.key_id });
        const two = (await issue(newToken({ expected_key_id: one.key_id, name: 'Wider', scopes: ['get_status', 'refund_payment'] }))).out.data;
        expect(allowedOf(rows[0])).toEqual(['get_status', 'refund_payment']);
        expect(two.key_name).toBe('Wider');
        expect(verify(one.token)).toMatchObject({ ok: false });
    });

    it('audits the rotation as Rotated, with the new key_id and still no secret', async () => {
        const one = await first();
        const two = (await issue({ expected_key_id: one.key_id })).out.data;
        const entry = calls.audit[1];
        expect(entry.action).toBe('Update');
        expect(entry.action_description).toBe(`Rotated MCP key ${two.key_id} for merchant: Acme`);
        expect(entry.old_data.key_id).toBe(one.key_id);
        const surface = leakSurface(consoleSpies);
        expect(surface).not.toContain(one.token);
        expect(surface).not.toContain(two.token);
    });

    it('refuses to regenerate from a stale screen and keeps the current key', async () => {
        const one = await first();
        const current = (await issue({ expected_key_id: one.key_id })).out.data;
        const stale = await issue({ expected_key_id: one.key_id });
        expect(stale.out).toMatchObject({ ok: false, status: 409 });
        expect(verify(current.token)).toMatchObject({ ok: true });
    });

    it('refuses to regenerate while the merchant is switched off, and the old key is untouched', async () => {
        const one = await first();
        rows[0].enabled = false;
        const res = await issue({ expected_key_id: one.key_id });
        expect(res.out).toMatchObject({ ok: false, status: 409 });
        expect(res.out.message).toMatch(/Turn MCP access on/);
        expect(verify(one.token)).toMatchObject({ ok: true });
    });

    it('refuses to regenerate a token that has no scopes left', async () => {
        const one = await first();
        rows[0].tool_access = rows[0].tool_access.map((e) => ({ ...e, access: 'DENY' }));
        const res = await issue({ expected_key_id: one.key_id });
        expect(res.out).toMatchObject({ ok: false, status: 409 });
        expect(res.out.message).toMatch(/no scopes left/);
    });

    it('names a legacy key that never had a name', async () => {
        reset({ seed: [readyRow({ key_id: '3f9a1c07d2b84e55', key_hash: 'h', key_issued_at: new Date() })] });
        const res = await issue({ expected_key_id: '3f9a1c07d2b84e55' });
        expect(res.out.data.key_name).toBe('MCP token');
    });

    it('needs the full name-and-scopes flow again once the token was revoked', async () => {
        const one = await first();
        await revoke({ expected_key_id: one.key_id });

        const bare = await issue({ expected_key_id: one.key_id });
        expect(bare.out).toMatchObject({ ok: false, status: 400 });
        expect(bare.out.message).toMatch(/Name the token and select its scopes/);

        const fresh = (await issue(newToken({ expected_key_id: one.key_id, name: 'Second', scopes: ['get_status', 'refund_payment'] }))).out.data;
        expect('key_revoked_at' in rows[0]).toBe(false);
        expect(fresh.key_revoked_at).toBeNull();
        expect(verify(fresh.token)).toMatchObject({ ok: true });
        expect(verify(one.token)).toMatchObject({ ok: false });
        expect(allowedOf(rows[0])).toEqual(['get_status', 'refund_payment']);
        expect(calls.audit[2].action_description).toMatch(/^Issued MCP key /);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
describe('revoke', () => {
    const issued = async () => (await issue()).out.data;

    it('sets key_revoked_at and keeps key_id, key_hash and the name for the record', async () => {
        const key = await issued();
        const hashBefore = rows[0].key_hash;
        const res = await revoke({ expected_key_id: key.key_id });
        expect(res.out.ok).toBe(true);
        expect(rows[0].key_revoked_at).toBeInstanceOf(Date);
        expect(rows[0].key_id).toBe(key.key_id);
        expect(rows[0].key_hash).toBe(hashBefore);
        expect(rows[0].key_name).toBe('Chatbot production');
        expect(res.out.data.key_revoked_at).toBeInstanceOf(Date);
    });

    it('removes the recoverable copy of the token, so a dead token can never be shown again', async () => {
        const key = await issued();
        expect(rows[0].key_token_enc).toBeTruthy();
        await revoke({ expected_key_id: key.key_id });
        expect(rows[0].key_token_enc).toBeUndefined();
        expect(calls.updateOne.at(-1).update.$unset).toEqual({ key_token_enc: 1 });
    });

    it('makes the key stop verifying on the very next request', async () => {
        const key = await issued();
        expect(verify(key.token)).toMatchObject({ ok: true });
        await revoke({ expected_key_id: key.key_id });
        expect(verify(key.token)).toEqual({ ok: false, why: 'revoked' });
    });

    it('does not return a token', async () => {
        const key = await issued();
        const res = await revoke({ expected_key_id: key.key_id });
        expect(res.out.data.token).toBeUndefined();
        expect(JSON.stringify(res.out)).not.toMatch(/vmcp_/);
    });

    it('audits who, which merchant and the key_id', async () => {
        const key = await issued();
        await revoke({ expected_key_id: key.key_id });
        const entry = calls.audit[1];
        expect(entry.action).toBe('Deactivate');
        expect(entry.action_description).toBe(`Revoked MCP key ${key.key_id} for merchant: Acme`);
        expect(entry.new_data.key_id).toBe(key.key_id);
        expect(JSON.stringify(entry)).not.toContain(rows[0].key_hash);
    });

    it('is idempotent: revoking a revoked key keeps the first date and writes nothing', async () => {
        const key = await issued();
        await revoke({ expected_key_id: key.key_id });
        const firstDate = rows[0].key_revoked_at;
        const updatesBefore = calls.updateOne.length;
        const auditsBefore = calls.audit.length;
        const again = await revoke({ expected_key_id: key.key_id });
        expect(again.out.ok).toBe(true);
        expect(rows[0].key_revoked_at).toBe(firstDate);
        expect(calls.updateOne).toHaveLength(updatesBefore);
        expect(calls.audit).toHaveLength(auditsBefore);
    });

    it('still works when the merchant is switched off: an operator can always kill a key', async () => {
        const key = await issued();
        rows[0].enabled = false;
        const res = await revoke({ expected_key_id: key.key_id });
        expect(res.out.ok).toBe(true);
        expect(verify(key.token)).toEqual({ ok: false, why: 'revoked' });
    });

    it('refuses when there is no key to revoke', async () => {
        const res = await revoke({ expected_key_id: null });
        expect(res.out).toMatchObject({ ok: false, status: 400 });
        expect(calls.updateOne).toHaveLength(0);
    });

    it('refuses from a stale screen and leaves the newer key working', async () => {
        const one = await issued();
        const current = (await issue({ expected_key_id: one.key_id })).out.data;
        const res = await revoke({ expected_key_id: one.key_id });
        expect(res.out).toMatchObject({ ok: false, status: 409 });
        expect(verify(current.token)).toMatchObject({ ok: true });
    });

    it('refuses a merchant with no MID', async () => {
        reset({ merchantDoc: { _id: MERCHANT_ID, name: 'New' } });
        expect((await revoke({})).out).toMatchObject({ ok: false, status: 400 });
        expect(calls.updateOne).toHaveLength(0);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
describe('getMcpAccess token fields', () => {
    const KEY_HASH = sha256('a-secret-that-must-never-leave-the-server');
    const seeded = () => ({
        mid: MID, enabled: true, tool_access: [], notes: '', updated_by: 'ops@payflow.test', updatedAt: new Date('2026-10-01T10:00:00Z'),
        key_id: '3f9a1c07d2b84e55', key_hash: KEY_HASH, key_name: 'Chatbot production', key_issued_at: new Date('2026-10-01T09:00:00Z'),
    });
    const get = async () => (await call(controller.getMcpAccess, {})).out;

    it('never returns key_hash, even if the query layer handed it back', async () => {
        reset({ seed: [seeded()] });
        McpMerchantAccess.findOne = vi.fn(() => query(seeded()));
        const body = JSON.stringify(await get());
        expect(body).not.toContain(KEY_HASH);
        expect(body).not.toContain('key_hash');
    });

    it('never returns the stored copy of the token, even if the query layer handed it back', async () => {
        reset({ seed: [seeded()] });
        McpMerchantAccess.findOne = vi.fn(() => query({ ...seeded(), key_token_enc: 'ciphertext-that-must-never-leave' }));
        const body = JSON.stringify(await get());
        expect(body).not.toContain('ciphertext-that-must-never-leave');
        expect(body).not.toContain('key_token_enc');
    });

    it('says the token can be shown only while it is active and a stored copy exists', async () => {
        const canReveal = async (row) => { reset({ seed: [row] }); return (await get()).data.can_reveal; };
        expect(await canReveal({ ...seeded(), key_token_enc: 'x' })).toBe(true);
        expect(await canReveal(seeded())).toBe(false); // issued before tokens could be shown
        expect(await canReveal({ ...seeded(), key_token_enc: 'x', key_revoked_at: new Date() })).toBe(false);
        expect(await canReveal(readyRow())).toBe(false); // no token at all
    });

    it('asks the database to leave key_hash out', async () => {
        reset({ seed: [seeded()] });
        await get();
        expect(calls.findOne.find((c) => c.filter.mid === MID).projection).toEqual({ key_hash: 0 });
    });

    it('returns exactly has_key, key_id, key_name, key_issued_at, key_revoked_at and the issuer name', async () => {
        reset({ seed: [seeded()] });
        const { data } = await get();
        expect(Object.keys(data).filter((k) => k.startsWith('key_') || k === 'has_key').sort())
            .toEqual(['has_key', 'key_id', 'key_issued_at', 'key_issued_by', 'key_name', 'key_revoked_at']);
        expect(data).toMatchObject({ has_key: true, key_id: '3f9a1c07d2b84e55', key_name: 'Chatbot production', key_issued_by: 'Asha', key_revoked_at: null });
    });

    it('reports the tools the merchant can use as saved, which is what the token covers', async () => {
        reset({ seed: [seeded()] });
        expect((await get()).data.allowed_tools).toEqual(['get_status']);
        reset({ seed: [{ ...seeded(), tool_access: [{ tool: 'get_status', access: 'DENY' }] }] });
        expect((await get()).data.allowed_tools).toEqual([]);
        reset({ seed: [{ ...seeded(), enabled: false }] });
        expect((await get()).data.allowed_tools).toEqual([]);
    });

    it('reports no key as has_key false with null key fields, and skips the issuer lookup', async () => {
        reset({ seed: [readyRow()] });
        const { data } = await get();
        expect(data).toMatchObject({ has_key: false, key_id: null, key_name: null, key_issued_at: null, key_revoked_at: null, key_issued_by: null });
        expect(AdminLogs.findOne).not.toHaveBeenCalled();
    });

    it('reports a revoked key with its revoked date', async () => {
        reset({ seed: [{ ...seeded(), key_revoked_at: new Date('2026-10-02T00:00:00Z') }] });
        const { data } = await get();
        expect(data.has_key).toBe(true);
        expect(data.key_revoked_at).toEqual(new Date('2026-10-02T00:00:00Z'));
    });

    it('still answers when the audit lookup for the issuer fails', async () => {
        reset({ seed: [seeded()] });
        AdminLogs.findOne = vi.fn(() => { throw new Error('log db down'); });
        const res = await get();
        expect(res.ok).toBe(true);
        expect(res.data.key_issued_by).toBeNull();
    });
});

// ═══════════════════════════════════════════════════════════════════════════
describe('updateMcpAccess (the toggle) cannot touch the token fields', () => {
    it('ignores key_* values in the body: they are never in the update', async () => {
        reset({ seed: [{ mid: MID, enabled: false, notes: '', tool_access: [], key_id: '3f9a1c07d2b84e55', key_hash: 'orig-hash', key_name: 'Orig', updatedAt: new Date('2026-10-01T10:00:00Z') }] });
        const res = await call(controller.updateMcpAccess, {
            body: {
                enabled: true, notes: 'n', tool_access: [],
                key_id: 'ffffffffffffffff', key_hash: 'attacker-hash', key_name: 'Attacker', key_issued_at: '2020-01-01', key_revoked_at: null,
            },
        });
        expect(res.out.ok).toBe(true);
        const [, update] = McpMerchantAccess.findOneAndUpdate.mock.calls[0];
        expect(Object.keys(update.$set).sort()).toEqual(['enabled', 'notes', 'tool_access', 'updated_by']);
        expect(JSON.stringify(update)).not.toContain('attacker-hash');
        expect(rows[0].key_hash).toBe('orig-hash');
        expect(rows[0].key_name).toBe('Orig');
    });

    it('ignores key_* values when it creates the row', async () => {
        reset({ seed: [] });
        await call(controller.updateMcpAccess, {
            body: { enabled: true, notes: '', tool_access: [], key_id: 'ffffffffffffffff', key_hash: 'attacker-hash', key_name: 'Attacker', mid: 'OTHER' },
        });
        expect(calls.create).toHaveLength(1);
        expect(calls.create[0].key_id).toBeUndefined();
        expect(calls.create[0].key_hash).toBeUndefined();
        expect(calls.create[0].key_name).toBeUndefined();
        expect(calls.create[0].mid).toBe(MID);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
describe('show the token again (reveal)', () => {
    const issued = async () => (await issue()).out.data;

    it('returns the same token that was generated, and it still authenticates', async () => {
        const key = await issued();
        const res = await reveal({ expected_key_id: key.key_id });
        expect(res.out.ok).toBe(true);
        expect(res.out.data.token).toBe(key.token);
        expect(verify(res.out.data.token)).toMatchObject({ ok: true, mid: MID });
    });

    it('can be asked for as often as needed, and gives the same token every time', async () => {
        const key = await issued();
        const tokens = [];
        for (let i = 0; i < 3; i += 1) tokens.push((await reveal({ expected_key_id: key.key_id })).out.data.token);
        expect(tokens).toEqual([key.token, key.token, key.token]);
    });

    it('returns only the token and its key_id', async () => {
        const key = await issued();
        const { data } = (await reveal({ expected_key_id: key.key_id })).out;
        expect(Object.keys(data).sort()).toEqual(['key_id', 'token']);
        expect(data.key_id).toBe(key.key_id);
    });

    it('marks the response sensitive and non-cacheable', async () => {
        const key = await issued();
        const res = await reveal({ expected_key_id: key.key_id });
        expect(res.locals.sensitiveResponse).toBe(true);
        expect(res.headers['Cache-Control']).toBe('no-store');
    });

    it('records who viewed which token in the audit log, and never the token', async () => {
        const key = await issued();
        await reveal({ expected_key_id: key.key_id });
        const entry = calls.audit[1];
        expect(entry).toMatchObject({ action: 'View', module_label: 'MCP Access', created_by: 'u1', created_by_name: 'ops@payflow.test' });
        expect(entry.action_description).toBe(`Viewed MCP key ${key.key_id} for merchant: Acme`);
        const surface = leakSurface(consoleSpies);
        expect(surface).not.toContain(key.token);
        expect(surface).not.toContain(TOKEN_PATTERN.exec(key.token)[2]);
    });

    it('writes nothing to the database', async () => {
        const key = await issued();
        const writes = calls.updateOne.length;
        await reveal({ expected_key_id: key.key_id });
        expect(calls.updateOne).toHaveLength(writes);
        expect(calls.create).toHaveLength(0);
    });

    it('refuses a token issued before tokens could be shown, and says to regenerate it', async () => {
        reset({ seed: [readyRow({ key_id: '3f9a1c07d2b84e55', key_hash: sha256('s'), key_name: 'Old' })] });
        const res = await reveal({ expected_key_id: '3f9a1c07d2b84e55' });
        expect(res.out).toMatchObject({ ok: false, status: 409 });
        expect(res.out.message).toMatch(/regenerate/i);
    });

    it('refuses a revoked token', async () => {
        const key = await issued();
        await revoke({ expected_key_id: key.key_id });
        const res = await reveal({ expected_key_id: key.key_id });
        expect(res.out).toMatchObject({ ok: false, status: 409 });
        expect(res.out.message).toMatch(/revoked/);
        expect(JSON.stringify(res.out)).not.toMatch(/vmcp_/);
    });

    it('refuses a revoked token even if a stored copy is somehow still there', async () => {
        const key = await issued();
        rows[0].key_revoked_at = new Date();
        const res = await reveal({ expected_key_id: key.key_id });
        expect(res.out).toMatchObject({ ok: false, status: 409 });
        expect(res.out.message).toMatch(/revoked/);
        expect(JSON.stringify(res.out)).not.toMatch(/vmcp_/);
    });

    it('refuses when the merchant has no token', async () => {
        const res = await reveal({ expected_key_id: null });
        expect(res.out).toMatchObject({ ok: false, status: 400 });
    });

    it('refuses from a stale screen: a newer token exists, and neither token is returned', async () => {
        const one = await issued();
        const two = (await issue({ expected_key_id: one.key_id })).out.data;
        const res = await reveal({ expected_key_id: one.key_id });
        expect(res.out).toMatchObject({ ok: false, status: 409 });
        expect(JSON.stringify(res.out)).not.toContain(TOKEN_PATTERN.exec(one.token)[2]);
        expect(JSON.stringify(res.out)).not.toContain(TOKEN_PATTERN.exec(two.token)[2]);
    });

    it('refuses a stored copy that would not authenticate: it must match the stored hash', async () => {
        const key = await issued();
        rows[0].key_hash = sha256('a-different-secret');
        const res = await reveal({ expected_key_id: key.key_id });
        expect(res.out).toMatchObject({ ok: false, status: 409 });
        expect(JSON.stringify(res.out)).not.toMatch(/vmcp_/);
    });

    it('refuses a stored copy that cannot be opened, without echoing it', async () => {
        const key = await issued();
        rows[0].key_token_enc = 'not-a-real-ciphertext';
        const res = await reveal({ expected_key_id: key.key_id });
        expect(res.out).toMatchObject({ ok: false, status: 409 });
        expect(JSON.stringify(res.out)).not.toContain('not-a-real-ciphertext');
        expect(res.locals.sensitiveResponse).toBeUndefined();
    });

    it('refuses a malformed expected_key_id', async () => {
        await issued();
        expect((await reveal({ expected_key_id: 'nope' })).out).toMatchObject({ ok: false, status: 400 });
    });

    it('refuses a merchant with no MID', async () => {
        reset({ merchantDoc: { _id: MERCHANT_ID, name: 'New' } });
        expect((await reveal({})).out).toMatchObject({ ok: false, status: 400 });
    });
});

// ═══════════════════════════════════════════════════════════════════════════
describe('edit the scopes of the active token', () => {
    const NEW_TOOL = { name: 'list_refunds', title: 'List refunds', group: 'refunds', risk: 'READ', default_access: 'DENY', status: 'ACTIVE' };
    const issued = async (scopes = ['get_status']) => (await issue(newToken({ scopes }))).out.data;
    const edit = (key, scopes, extra = {}) => rescope({ expected_key_id: key.key_id, scopes, ...extra });

    it('adds a tool that was added to the catalogue later, on the very same token', async () => {
        const key = await issued();
        McpTool.find = vi.fn(() => query([...TOOLS, NEW_TOOL]));
        const res = await edit(key, ['get_status', 'list_refunds']);
        expect(res.out.ok).toBe(true);
        expect(res.out.data.allowed_tools).toEqual(['get_status', 'list_refunds']);
        expect(allowedOf(rows[0])).toEqual(['get_status', 'list_refunds']);
        expect(res.out.data.key_id).toBe(key.key_id);
        expect(verify(key.token)).toMatchObject({ ok: true, mid: MID });
    });

    it('can remove a scope too; every tool that is not selected is denied', async () => {
        const key = await issued(['get_status', 'create_payment_intent']);
        const res = await edit(key, ['create_payment_intent']);
        expect(res.out.ok).toBe(true);
        expect(allowedOf(rows[0])).toEqual(['create_payment_intent']);
        expect(rows[0].tool_access.find((e) => e.tool === 'get_status').access).toBe('DENY');
    });

    it('leaves the token untouched: same id, hash, name, issue date and stored copy, and it can still be shown', async () => {
        const key = await issued();
        const before = { id: rows[0].key_id, hash: rows[0].key_hash, name: rows[0].key_name, at: rows[0].key_issued_at, enc: rows[0].key_token_enc };
        await edit(key, ['get_status', 'refund_payment']);
        expect({ id: rows[0].key_id, hash: rows[0].key_hash, name: rows[0].key_name, at: rows[0].key_issued_at, enc: rows[0].key_token_enc }).toEqual(before);
        expect((await reveal({ expected_key_id: key.key_id })).out.data.token).toBe(key.token);
    });

    it('writes only the access list and who changed it, guarded by the key, its switch and its revision', async () => {
        const key = await issued();
        const revision = rows[0].updatedAt;
        await edit(key, ['get_status', 'refund_payment']);
        const { filter, update } = calls.updateOne.at(-1);
        expect(Object.keys(update.$set).sort()).toEqual(['tool_access', 'updated_by']);
        expect(update.$set.updated_by).toBe('ops@payflow.test');
        expect(update.$unset).toBeUndefined();
        expect(filter).toMatchObject({ mid: MID, key_id: key.key_id, key_revoked_at: null, enabled: true });
        expect(filter.updatedAt).toBe(revision);
    });

    it('audits who, which key and which tools were added and removed, without the token', async () => {
        const key = await issued(['get_status', 'create_payment_intent']);
        await edit(key, ['get_status', 'refund_payment']);
        const entry = calls.audit[1];
        expect(entry).toMatchObject({ action: 'Update', module_label: 'MCP Access', created_by: 'u1', changed_fields: ['tool_access'] });
        expect(entry.action_description).toBe(`Updated scopes of MCP key ${key.key_id} for merchant: Acme`);
        expect(entry.old_data).toMatchObject({ mid: MID, key_id: key.key_id, allowed_tools: ['get_status', 'create_payment_intent'] });
        expect(entry.new_data).toMatchObject({ mid: MID, key_id: key.key_id, allowed_tools: ['get_status', 'refund_payment'], added: ['refund_payment'], removed: ['create_payment_intent'] });
        expect(leakSurface(consoleSpies)).not.toContain(key.token);
    });

    it('says so and writes nothing when the scopes are the same, whatever order they come in', async () => {
        const key = await issued(['get_status', 'create_payment_intent']);
        const writes = calls.updateOne.length;
        const audits = calls.audit.length;
        const res = await edit(key, ['create_payment_intent', 'get_status']);
        expect(res.out).toMatchObject({ ok: true, message: 'No changes to save' });
        expect(calls.updateOne).toHaveLength(writes);
        expect(calls.audit).toHaveLength(audits);
    });

    it('refuses an empty list, an unknown tool, a disabled tool and a duplicate, and changes nothing', async () => {
        const key = await issued();
        const snapshot = JSON.stringify(rows[0]);
        for (const scopes of [[], ['nope'], ['legacy_report'], ['get_status', 'get_status'], 'get_status', undefined]) {
            const res = await edit(key, scopes);
            expect(res.out).toMatchObject({ ok: false, status: 400 });
        }
        expect(JSON.stringify(rows[0])).toBe(snapshot);
    });

    it('does not return a token', async () => {
        const key = await issued();
        const res = await edit(key, ['get_status', 'refund_payment']);
        expect(res.out.data.token).toBeUndefined();
        expect(JSON.stringify(res.out)).not.toMatch(/vmcp_/);
    });

    it('refuses when the merchant has no token', async () => {
        const res = await rescope({ expected_key_id: null, scopes: ['get_status'] });
        expect(res.out).toMatchObject({ ok: false, status: 400 });
        expect(calls.updateOne).toHaveLength(0);
    });

    it('refuses a revoked token', async () => {
        const key = await issued();
        await revoke({ expected_key_id: key.key_id });
        const res = await edit(key, ['get_status', 'refund_payment']);
        expect(res.out).toMatchObject({ ok: false, status: 409 });
        expect(res.out.message).toMatch(/revoked/);
        expect(allowedOf(rows[0])).toEqual(['get_status']);
    });

    it('refuses while the merchant is switched off', async () => {
        const key = await issued();
        rows[0].enabled = false;
        const res = await edit(key, ['get_status', 'refund_payment']);
        expect(res.out).toMatchObject({ ok: false, status: 409 });
        expect(res.out.message).toMatch(/Turn MCP access on/);
        expect(allowedOf(rows[0])).toEqual(['get_status']);
    });

    it('refuses from a stale screen: a newer token exists', async () => {
        const one = await issued();
        await issue({ expected_key_id: one.key_id });
        const res = await edit(one, ['get_status', 'refund_payment']);
        expect(res.out).toMatchObject({ ok: false, status: 409 });
        expect(allowedOf(rows[0])).toEqual(['get_status']);
    });

    it('accepts the revision the screen holds, and refuses an older one', async () => {
        const key = await issued();
        const revision = rows[0].updatedAt.toISOString();
        const stale = await edit(key, ['get_status', 'refund_payment'], { expected_updated_at: '2020-01-01T00:00:00.000Z' });
        expect(stale.out).toMatchObject({ ok: false, status: 409 });
        const fresh = await edit(key, ['get_status', 'refund_payment'], { expected_updated_at: revision });
        expect(fresh.out.ok).toBe(true);
    });

    it('refuses if another admin saved in between (compare-and-set misses), and writes no audit entry', async () => {
        const key = await issued();
        const audits = calls.audit.length;
        McpMerchantAccess.updateOne = vi.fn(async () => ({ matchedCount: 0 }));
        const res = await edit(key, ['get_status', 'refund_payment']);
        expect(res.out).toMatchObject({ ok: false, status: 409 });
        expect(calls.audit).toHaveLength(audits);
    });

    it('refuses a malformed expected_key_id, and a merchant with no MID', async () => {
        await issued();
        expect((await rescope({ expected_key_id: 'nope', scopes: ['get_status'] })).out).toMatchObject({ ok: false, status: 400 });
        reset({ merchantDoc: { _id: MERCHANT_ID, name: 'New' } });
        expect((await rescope({ scopes: ['get_status'] })).out).toMatchObject({ ok: false, status: 400 });
    });
});

// ═══════════════════════════════════════════════════════════════════════════
describe('route wiring for the token endpoints', () => {
    const chain = (path, method) => {
        const layer = merchantRouter.stack.find((l) => l.route && l.route.path === path && l.route.methods[method]);
        return layer ? layer.route.stack.map((s) => s.name) : null;
    };

    for (const [method, path] of [
        ['post', '/mcp-access/byid/:id/key'],
        ['post', '/mcp-access/byid/:id/key/revoke'],
        ['post', '/mcp-access/byid/:id/key/reveal'],
        ['put', '/mcp-access/byid/:id/key/scopes'],
    ]) {
        it(`${method.toUpperCase()} ${path} requires sign-in, then the Edit permission, ahead of the handler`, () => {
            const names = chain(path, method);
            expect(names).not.toBeNull();
            expect(names[0]).toBe('verifyToken');
            expect(names[1]).toBe('editAccessMiddleware');
            expect(names.indexOf('editAccessMiddleware')).toBeLessThan(names.length - 1);
        });
    }
});
