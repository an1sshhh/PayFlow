/**
 * The server-side copy of the MCP access rule (handoff section 5). It decides whether a key
 * may be issued (at least one usable tool) and which tools a key covers, so it has to agree
 * with the MCP server's own rule and with the screen's "Effective" column.
 */

import { describe, it, expect } from 'vitest';

const { listAllowedTools } = require('../utils/mcp-policy');

const tool = (name, { status = 'ACTIVE', default_access = 'ALLOW' } = {}) => ({ name, status, default_access });
const row = (overrides = {}) => ({ enabled: true, tool_access: [], ...overrides });

describe('listAllowedTools: the handoff section 5 table', () => {
    const rows = [
        { name: 'merchant switched off', enabled: false, status: 'ACTIVE', def: 'ALLOW', override: 'ALLOW', allowed: false },
        { name: 'tool globally disabled beats an ALLOW override', enabled: true, status: 'DISABLED', def: 'ALLOW', override: 'ALLOW', allowed: false },
        { name: 'default ALLOW, no override', enabled: true, status: 'ACTIVE', def: 'ALLOW', override: null, allowed: true },
        { name: 'default DENY, no override', enabled: true, status: 'ACTIVE', def: 'DENY', override: null, allowed: false },
        { name: 'default DENY, override ALLOW', enabled: true, status: 'ACTIVE', def: 'DENY', override: 'ALLOW', allowed: true },
        { name: 'default ALLOW, override DENY', enabled: true, status: 'ACTIVE', def: 'ALLOW', override: 'DENY', allowed: false },
    ];

    for (const r of rows) {
        it(r.name, () => {
            const access = row({ enabled: r.enabled, tool_access: r.override ? [{ tool: 't', access: r.override }] : [] });
            const result = listAllowedTools(access, [tool('t', { status: r.status, default_access: r.def })]);
            expect(result).toEqual(r.allowed ? ['t'] : []);
        });
    }
});

describe('listAllowedTools: shape and edge cases', () => {
    const catalogue = [
        tool('read_a'),
        tool('pay', { default_access: 'DENY' }),
        tool('refund', { default_access: 'DENY' }),
        tool('off', { status: 'DISABLED' }),
    ];

    it('returns nothing when there is no row at all', () => {
        expect(listAllowedTools(null, catalogue)).toEqual([]);
        expect(listAllowedTools(undefined, catalogue)).toEqual([]);
    });

    it('requires enabled to be exactly true', () => {
        expect(listAllowedTools(row({ enabled: undefined }), catalogue)).toEqual([]);
        expect(listAllowedTools(row({ enabled: 'true' }), catalogue)).toEqual([]);
    });

    it('lists every usable tool in catalogue order', () => {
        const access = row({ tool_access: [{ tool: 'refund', access: 'ALLOW' }, { tool: 'pay', access: 'ALLOW' }] });
        expect(listAllowedTools(access, catalogue)).toEqual(['read_a', 'pay', 'refund']);
    });

    it('is empty when the merchant is on but every tool is denied', () => {
        const access = row({ tool_access: [{ tool: 'read_a', access: 'DENY' }] });
        expect(listAllowedTools(access, [tool('read_a'), tool('pay', { default_access: 'DENY' })])).toEqual([]);
    });

    it('lets DENY win if a tool somehow appears twice', () => {
        const access = row({ tool_access: [{ tool: 'pay', access: 'ALLOW' }, { tool: 'pay', access: 'DENY' }] });
        expect(listAllowedTools(access, catalogue)).not.toContain('pay');
    });

    it('ignores overrides for tools that are not in the catalogue', () => {
        const access = row({ tool_access: [{ tool: 'gone', access: 'ALLOW' }] });
        expect(listAllowedTools(access, catalogue)).toEqual(['read_a']);
    });

    it('copes with a row without tool_access and an empty or missing catalogue', () => {
        expect(listAllowedTools({ enabled: true }, catalogue)).toEqual(['read_a']);
        expect(listAllowedTools(row(), [])).toEqual([]);
        expect(listAllowedTools(row(), undefined)).toEqual([]);
    });
});
