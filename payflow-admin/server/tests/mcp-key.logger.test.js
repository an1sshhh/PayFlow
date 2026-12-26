/**
 * The central logger writes the full response body whenever it classifies a
 * response as an error. The MCP key endpoint returns a one-time token in its body,
 * so a handler that sets res.locals.sensitiveResponse must never have that body
 * reach the logs, even on the error path (for example a 500 after res.json ran).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { centralizedLogger } = require('../middleware/logger');

const TOKEN = 'vmcp_0123456789abcdef_' + 'a'.repeat(64);

/** A minimal Express-shaped response: json() ends in send(), as in Express. */
function makeRes(statusCode) {
    return {
        statusCode,
        locals: {},
        json(obj) { return this.send(JSON.stringify(obj)); },
        send(body) { this.sentBody = body; return this; },
    };
}

const makeReq = () => ({ query: {}, originalUrl: '/api/merchant/mcp-access/byid/abc/key', headers: {}, socket: {}, user: { id: 'u1' } });

let logged;
beforeEach(() => {
    logged = [];
    for (const method of ['log', 'info', 'warn', 'error']) {
        vi.spyOn(console, method).mockImplementation((...args) => logged.push(args.join(' ')));
    }
});
afterEach(() => vi.restoreAllMocks());

function respond({ statusCode, sensitive }) {
    const res = makeRes(statusCode);
    centralizedLogger(makeReq(), res, () => {});
    if (sensitive) res.locals.sensitiveResponse = true;
    res.json({ status: true, message: 'MCP key issued', data: { token: TOKEN, key_id: '0123456789abcdef' } });
    return res;
}

describe('centralizedLogger and one-time secrets', () => {
    it('control: without the flag, an error-path response body IS logged (so this test can detect a leak)', () => {
        respond({ statusCode: 500, sensitive: false });
        expect(logged.join('\n')).toContain(TOKEN);
    });

    it('with sensitiveResponse set, an error-path response never logs the token', () => {
        respond({ statusCode: 500, sensitive: true });
        expect(logged.length).toBeGreaterThan(0); // the failure is still logged
        expect(logged.join('\n')).not.toContain(TOKEN);
        expect(logged.join('\n')).not.toContain('a'.repeat(64));
    });

    it('still logs the status and message of the failed response', () => {
        respond({ statusCode: 500, sensitive: true });
        expect(logged.join('\n')).toContain('MCP key issued');
    });

    it('does not alter what is actually sent to the client', () => {
        const res = respond({ statusCode: 200, sensitive: true });
        expect(JSON.parse(res.sentBody).data.token).toBe(TOKEN);
    });

    it('a successful response logs nothing at all', () => {
        respond({ statusCode: 200, sensitive: true });
        expect(logged).toEqual([]);
    });
});
