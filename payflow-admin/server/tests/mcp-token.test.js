/**
 * Validation and mapping for MCP tokens created the way a personal access token is:
 * a name, then scopes (tools), then generate (utils/mcp-token.js).
 */

import { describe, it, expect } from 'vitest';

const { validateTokenName, validateScopes, scopesToToolAccess, MAX_TOKEN_NAME_LENGTH } = require('../utils/mcp-token');

const CATALOGUE = [
    { name: 'get_status', status: 'ACTIVE', default_access: 'ALLOW' },
    { name: 'create_payment_intent', status: 'ACTIVE', default_access: 'DENY' },
    { name: 'refund_payment', status: 'ACTIVE', default_access: 'DENY' },
    { name: 'legacy_report', status: 'DISABLED', default_access: 'ALLOW' },
];

describe('validateTokenName', () => {
    it('accepts a normal name and trims it', () => {
        expect(validateTokenName('  Chatbot production ')).toEqual({ valid: true, name: 'Chatbot production' });
    });

    it('collapses runs of whitespace, including newlines and tabs', () => {
        expect(validateTokenName('Chat\n\tbot   prod').name).toBe('Chat bot prod');
    });

    it.each([undefined, null, 42, {}, [], '', '   ', '\n\t'])('requires a name: %j', (value) => {
        const result = validateTokenName(value);
        expect(result.valid).toBe(false);
        expect(result.error).toMatch(/required/);
    });

    it('allows exactly the maximum length and rejects one more', () => {
        expect(validateTokenName('a'.repeat(MAX_TOKEN_NAME_LENGTH)).valid).toBe(true);
        const tooLong = validateTokenName('a'.repeat(MAX_TOKEN_NAME_LENGTH + 1));
        expect(tooLong.valid).toBe(false);
        expect(tooLong.error).toMatch(/longer than/);
    });

    it('rejects control characters', () => {
        expect(validateTokenName('bad\u0000name').valid).toBe(false);
        expect(validateTokenName('bad\u007fname').valid).toBe(false);
    });

    it('keeps markup as plain text (the screen escapes it), and unicode', () => {
        expect(validateTokenName('<b>Ünïcode</b>').name).toBe('<b>Ünïcode</b>');
    });
});

describe('validateScopes', () => {
    it('accepts tools that are in the catalogue and active', () => {
        expect(validateScopes(['get_status', 'create_payment_intent'], CATALOGUE)).toEqual({
            valid: true, scopes: ['get_status', 'create_payment_intent'],
        });
    });

    it('trims tool names', () => {
        expect(validateScopes([' get_status '], CATALOGUE).scopes).toEqual(['get_status']);
    });

    it('requires at least one scope', () => {
        const result = validateScopes([], CATALOGUE);
        expect(result.valid).toBe(false);
        expect(result.error).toMatch(/at least one scope/);
    });

    it.each([undefined, null, 'get_status', 5, {}])('requires a list: %j', (value) => {
        expect(validateScopes(value, CATALOGUE).valid).toBe(false);
    });

    it('rejects a tool that is not in the catalogue', () => {
        const result = validateScopes(['drop_database'], CATALOGUE);
        expect(result.valid).toBe(false);
        expect(result.error).toMatch(/drop_database/);
    });

    it('rejects a tool that PayFlow has globally disabled', () => {
        const result = validateScopes(['legacy_report'], CATALOGUE);
        expect(result.valid).toBe(false);
        expect(result.error).toMatch(/disabled by PayFlow/);
    });

    it('rejects a tool listed twice', () => {
        const result = validateScopes(['get_status', 'get_status'], CATALOGUE);
        expect(result.valid).toBe(false);
        expect(result.error).toMatch(/more than once/);
    });

    it.each([[null], [''], ['  '], [7], [{}]])('rejects a malformed entry: %j', (entry) => {
        expect(validateScopes([entry], CATALOGUE).valid).toBe(false);
    });

    it('rejects everything when the catalogue is empty', () => {
        expect(validateScopes(['get_status'], []).valid).toBe(false);
        expect(validateScopes(['get_status'], undefined).valid).toBe(false);
    });
});

describe('scopesToToolAccess', () => {
    it('gives every catalogue tool an explicit ALLOW (selected) or DENY (not selected), in catalogue order', () => {
        expect(scopesToToolAccess(['create_payment_intent'], CATALOGUE)).toEqual([
            { tool: 'get_status', access: 'DENY' },
            { tool: 'create_payment_intent', access: 'ALLOW' },
            { tool: 'refund_payment', access: 'DENY' },
            { tool: 'legacy_report', access: 'DENY' },
        ]);
    });

    it('denies a read-only tool that would otherwise be allowed by default, so scopes are exactly what was chosen', () => {
        const access = scopesToToolAccess(['refund_payment'], CATALOGUE);
        expect(access.find((e) => e.tool === 'get_status').access).toBe('DENY');
    });

    it('never stores INHERIT: only ALLOW or DENY', () => {
        const values = new Set(scopesToToolAccess(['get_status'], CATALOGUE).map((e) => e.access));
        expect([...values].sort()).toEqual(['ALLOW', 'DENY']);
    });

    it('lists each tool once, so the model\'s duplicate rule is satisfied', () => {
        const tools = scopesToToolAccess(['get_status', 'refund_payment'], CATALOGUE).map((e) => e.tool);
        expect(new Set(tools).size).toBe(tools.length);
    });

    it('handles an empty or missing catalogue', () => {
        expect(scopesToToolAccess(['get_status'], [])).toEqual([]);
        expect(scopesToToolAccess(['get_status'], undefined)).toEqual([]);
    });
});
