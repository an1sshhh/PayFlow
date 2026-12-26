/**
 * Permission tests for the MCP Access routes.
 *
 * The UI only enables editing for users with the "Edit" permission on Merchant
 * List. These tests pin down that the server enforces the same rule on the PUT,
 * and that the route chain keeps the check ahead of the handler.
 */

import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';

// Importing the router pulls in services/payout_reports.js, a forked-worker script whose
// process.on('message') handler fires on vitest's own IPC. Stub it, as in the controller test.
const payoutReportsPath = require.resolve('../services/payout_reports');
require.cache[payoutReportsPath] = { id: payoutReportsPath, filename: payoutReportsPath, loaded: true, exports: {} };

const Users = require('../models/user_management');
const UserRole = require('../models/role');
const { requireEditAccess } = require('../middleware/roleAccessCheck');
const merchantRouter = require('../routes/merchant');

const original = { usersFindById: Users.findById, roleFindById: UserRole.findById };

const lean = (value) => ({ lean: () => Promise.resolve(value) });

function stub({ user, role }) {
    Users.findById = vi.fn(() => lean(user));
    UserRole.findById = vi.fn(() => lean(role));
}

function run(menuLabel = 'Merchant List', req = { user: { id: 'u1' } }) {
    const res = {
        statusCode: null,
        body: null,
        cleared: false,
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; },
        clearCookie() { this.cleared = true; return this; },
        cookie() { return this; },
    };
    const next = vi.fn();
    return requireEditAccess(menuLabel)(req, res, next).then(() => ({ res, next }));
}

const roleWith = (permissions, { title = 'Merchant List', nested = true } = {}) => {
    const child = { title, access: permissions };
    return { access: nested ? [{ title: 'Merchant Management', access: [], children: [child] }] : [child] };
};

beforeEach(() => {
    stub({ user: { role: 'role-1' }, role: roleWith([{ name: 'View', access: true }, { name: 'Edit', access: true }]) });
});

afterAll(() => {
    Users.findById = original.usersFindById;
    UserRole.findById = original.roleFindById;
});

describe('requireEditAccess', () => {
    it('lets a role with Edit on the menu through', async () => {
        const { res, next } = await run();
        expect(next).toHaveBeenCalledTimes(1);
        expect(res.statusCode).toBeNull();
    });

    it('lets a superuser through without loading a role', async () => {
        stub({ user: { role: 'admin' }, role: null });
        const { next } = await run();
        expect(next).toHaveBeenCalledTimes(1);
        expect(UserRole.findById).not.toHaveBeenCalled();
    });

    it('refuses a view-only role with 403 and does NOT sign the user out', async () => {
        stub({ user: { role: 'role-1' }, role: roleWith([{ name: 'View', access: true }, { name: 'Edit', access: false }]) });
        const { res, next } = await run();
        expect(next).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(403);
        expect(res.body.code).toBe('EDIT_ACCESS_DENIED');
        expect(res.cleared).toBe(false);
    });

    it('refuses a role that has no Edit permission entry at all', async () => {
        stub({ user: { role: 'role-1' }, role: roleWith([{ name: 'View', access: true }]) });
        expect((await run()).res.statusCode).toBe(403);
    });

    it('refuses when the role does not list the menu', async () => {
        stub({ user: { role: 'role-1' }, role: roleWith([{ name: 'Edit', access: true }], { title: 'Something Else' }) });
        expect((await run()).res.statusCode).toBe(403);
    });

    it('refuses when the role document is missing or has no access list', async () => {
        stub({ user: { role: 'role-1' }, role: null });
        expect((await run()).res.statusCode).toBe(403);
        stub({ user: { role: 'role-1' }, role: {} });
        expect((await run()).res.statusCode).toBe(403);
    });

    it('finds a menu that is stored at the top level, not under a parent', async () => {
        stub({ user: { role: 'role-1' }, role: roleWith([{ name: 'Edit', access: true }], { nested: false }) });
        expect((await run()).next).toHaveBeenCalledTimes(1);
    });

    it('returns 401 with no signed-in user, and for an unknown user', async () => {
        expect((await run('Merchant List', {})).res.statusCode).toBe(401);
        stub({ user: null, role: null });
        expect((await run()).res.statusCode).toBe(401);
    });

    it('refuses a suspended or deleted admin, even a superuser, and asks the lookup for the fields it needs', async () => {
        for (const user of [{ role: 'admin', status: false }, { role: 'admin', is_deleted: true }, { role: 'role-1', status: false }, { role: 'role-1', is_deleted: true, status: true }]) {
            stub({ user, role: roleWith([{ name: 'View', access: true }, { name: 'Edit', access: true }]) });
            const { res, next } = await run();
            expect(next).not.toHaveBeenCalled();
            expect(res.statusCode).toBe(401);
            expect(res.body.code).toBe('ACCOUNT_INACTIVE');
        }
        expect(Users.findById.mock.calls[0][1]).toEqual({ role: 1, status: 1, is_deleted: 1 });
    });

    it('treats a user with no status field (older records) as active', async () => {
        stub({ user: { role: 'admin' }, role: null });
        expect((await run()).next).toHaveBeenCalledTimes(1);
        stub({ user: { role: 'role-1', status: true, is_deleted: false }, role: roleWith([{ name: 'Edit', access: true }]) });
        expect((await run()).next).toHaveBeenCalledTimes(1);
    });

    it('fails closed with 500 when the lookup throws', async () => {
        Users.findById = vi.fn(() => { throw new Error('db down'); });
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const { res, next } = await run();
        errorSpy.mockRestore();
        expect(next).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(500);
    });
});

describe('mcp-access route wiring', () => {
    const chain = (method) => {
        const layer = merchantRouter.stack.find((l) => l.route && l.route.path === '/mcp-access/byid/:id' && l.route.methods[method]);
        return layer ? layer.route.stack.map((s) => s.name) : null;
    };

    it('exposes GET and PUT', () => {
        expect(chain('get')).not.toBeNull();
        expect(chain('put')).not.toBeNull();
    });

    it('runs the Edit check on PUT after authentication and before the handler', () => {
        const names = chain('put');
        expect(names[0]).toBe('verifyToken');
        expect(names[1]).toBe('editAccessMiddleware');
        expect(names.indexOf('editAccessMiddleware')).toBeLessThan(names.length - 1);
    });

    it('does not require Edit to read', () => {
        expect(chain('get')).not.toContain('editAccessMiddleware');
        expect(chain('get')[0]).toBe('verifyToken');
    });

    it('reads go through the merchant secret redactor, like every other merchant GET', () => {
        expect(chain('get')).toContain('merchantSecretRedactor');
        // Mounted after the request is decrypted, as the redactor requires.
        const names = chain('get');
        expect(names.indexOf('merchantSecretRedactor')).toBeGreaterThan(names.length - 3);
    });
});
