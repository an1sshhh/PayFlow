/**
 * Tests for the MCP Access PUT payload validator.
 *
 * Covers the handoff rules that concern the request body:
 *   rule 4 - tool must be an existing catalogue name
 *   rule 5 - one entry per tool
 *   rule 6 - only ALLOW / DENY; "inherit" is the absence of an entry
 */

import { describe, it, expect } from 'vitest';

const { validateMcpAccessPayload, MAX_NOTES_LENGTH } = require('../utils/mcp-access-validator');

const CATALOGUE = ['create_payment_intent', 'execute_payment', 'refund_payment', 'get_status'];

const body = (overrides = {}) => ({ enabled: true, notes: '', tool_access: [], ...overrides });

describe('validateMcpAccessPayload', () => {
    it('accepts an enrolled merchant with no overrides', () => {
        const result = validateMcpAccessPayload(body(), CATALOGUE);
        expect(result.valid).toBe(true);
        expect(result.data).toEqual({ enabled: true, notes: '', tool_access: [], expected_updated_at: undefined });
    });

    it('accepts ALLOW and DENY overrides for catalogue tools', () => {
        const tool_access = [
            { tool: 'create_payment_intent', access: 'ALLOW' },
            { tool: 'get_status', access: 'DENY' },
        ];
        const result = validateMcpAccessPayload(body({ tool_access }), CATALOGUE);
        expect(result.valid).toBe(true);
        expect(result.data.tool_access).toEqual(tool_access);
    });

    it('trims notes and tool names', () => {
        const result = validateMcpAccessPayload(
            body({ notes: '  Contract VP-123  ', tool_access: [{ tool: ' get_status ', access: 'ALLOW' }] }),
            CATALOGUE
        );
        expect(result.valid).toBe(true);
        expect(result.data.notes).toBe('Contract VP-123');
        expect(result.data.tool_access[0].tool).toBe('get_status');
    });

    it('drops unknown extra fields on entries (only tool and access are kept)', () => {
        const result = validateMcpAccessPayload(
            body({ tool_access: [{ tool: 'get_status', access: 'ALLOW', updated_by: 'someone-else' }] }),
            CATALOGUE
        );
        expect(result.valid).toBe(true);
        expect(result.data.tool_access).toEqual([{ tool: 'get_status', access: 'ALLOW' }]);
    });

    it.each([null, undefined, 'text', 5, []])('rejects a non-object body: %j', (bad) => {
        expect(validateMcpAccessPayload(bad, CATALOGUE).valid).toBe(false);
    });

    it.each([undefined, null, 'true', 1, 0])('rejects a non-boolean enabled: %j', (enabled) => {
        const result = validateMcpAccessPayload(body({ enabled }), CATALOGUE);
        expect(result.valid).toBe(false);
        expect(result.error).toMatch(/enabled/);
    });

    it('rejects notes that are not text or are too long', () => {
        expect(validateMcpAccessPayload(body({ notes: 42 }), CATALOGUE).valid).toBe(false);
        const tooLong = validateMcpAccessPayload(body({ notes: 'x'.repeat(MAX_NOTES_LENGTH + 1) }), CATALOGUE);
        expect(tooLong.valid).toBe(false);
        expect(tooLong.error).toMatch(/notes/);
    });

    it('treats missing notes as empty', () => {
        const { notes, ...rest } = body();
        expect(validateMcpAccessPayload(rest, CATALOGUE).data.notes).toBe('');
    });

    it('rejects tool_access that is not a list', () => {
        expect(validateMcpAccessPayload(body({ tool_access: undefined }), CATALOGUE).valid).toBe(false);
        expect(validateMcpAccessPayload(body({ tool_access: { get_status: 'ALLOW' } }), CATALOGUE).valid).toBe(false);
    });

    it('rejects a tool that is not in the catalogue (rule 4)', () => {
        const result = validateMcpAccessPayload(body({ tool_access: [{ tool: 'drop_database', access: 'ALLOW' }] }), CATALOGUE);
        expect(result.valid).toBe(false);
        expect(result.error).toMatch(/drop_database/);
    });

    it('rejects a retired tool, which is absent from the in-code catalogue', () => {
        const live = CATALOGUE.filter((n) => n !== 'refund_payment');
        const result = validateMcpAccessPayload(body({ tool_access: [{ tool: 'refund_payment', access: 'ALLOW' }] }), live);
        expect(result.valid).toBe(false);
    });

    it('rejects a duplicated tool (rule 5)', () => {
        const result = validateMcpAccessPayload(
            body({ tool_access: [{ tool: 'get_status', access: 'ALLOW' }, { tool: 'get_status', access: 'DENY' }] }),
            CATALOGUE
        );
        expect(result.valid).toBe(false);
        expect(result.error).toMatch(/more than once/);
    });

    it.each(['INHERIT', 'allow', 'Deny', '', null, undefined])('rejects access value %j (rule 6)', (access) => {
        const result = validateMcpAccessPayload(body({ tool_access: [{ tool: 'get_status', access }] }), CATALOGUE);
        expect(result.valid).toBe(false);
    });

    it.each([null, 'get_status', 7, []])('rejects a malformed entry: %j', (entry) => {
        expect(validateMcpAccessPayload(body({ tool_access: [entry] }), CATALOGUE).valid).toBe(false);
    });

    it('rejects an entry with no tool name', () => {
        expect(validateMcpAccessPayload(body({ tool_access: [{ tool: '  ', access: 'ALLOW' }] }), CATALOGUE).valid).toBe(false);
    });

    describe('expected_updated_at', () => {
        it('is undefined when the caller omits it', () => {
            expect(validateMcpAccessPayload(body(), CATALOGUE).data.expected_updated_at).toBeUndefined();
        });

        it('keeps null, meaning "the client loaded no row"', () => {
            expect(validateMcpAccessPayload(body({ expected_updated_at: null }), CATALOGUE).data.expected_updated_at).toBeNull();
        });

        it('normalises a valid date to ISO', () => {
            const result = validateMcpAccessPayload(body({ expected_updated_at: '2026-10-29T10:00:00Z' }), CATALOGUE);
            expect(result.data.expected_updated_at).toBe('2026-10-29T10:00:00.000Z');
        });

        it.each(['not-a-date', 12345, {}])('rejects %j', (value) => {
            expect(validateMcpAccessPayload(body({ expected_updated_at: value }), CATALOGUE).valid).toBe(false);
        });
    });
});
