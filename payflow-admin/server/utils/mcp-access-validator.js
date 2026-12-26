'use strict';

/**
 * Validation for PUT /merchant/mcp-access/byid/:id.
 *
 * Pure (no DB access): the controller passes in the names of the tools that are
 * currently in code (`mcpTools` rows with in_code: true), so every rule from the
 * MCP Access handoff that concerns the request body lives here and is unit-tested.
 *
 *  - tool_access[].tool must be an existing catalogue name (rule 4)
 *  - only ALLOW / DENY are valid; "inherit" is the absence of an entry (rule 6)
 *  - one entry per tool (rule 5)
 */

const ACCESS_VALUES = Object.freeze(['ALLOW', 'DENY']);
const MAX_NOTES_LENGTH = 500;

const fail = (error) => ({ valid: false, error });

/**
 * Optional optimistic-concurrency token: the updatedAt the client loaded (null when it loaded no row yet).
 * Absent means the caller opts out of the check.
 * @returns {{valid: true, value: string|null|undefined} | {valid: false, error: string}}
 */
function parseExpectedUpdatedAt(body) {
    if (!body || body.expected_updated_at === undefined) return { valid: true, value: undefined };
    if (body.expected_updated_at === null) return { valid: true, value: null };
    const parsed = new Date(body.expected_updated_at);
    if (typeof body.expected_updated_at !== 'string' || Number.isNaN(parsed.getTime())) {
        return fail('expected_updated_at must be a valid date or null');
    }
    return { valid: true, value: parsed.toISOString() };
}

/**
 * @param {object} body            Raw request body.
 * @param {string[]} catalogueNames Names of mcpTools with in_code: true.
 * @returns {{valid: true, data: {enabled: boolean, notes: string, tool_access: {tool: string, access: string}[], expected_updated_at: (string|null|undefined)}} | {valid: false, error: string}}
 */
function validateMcpAccessPayload(body, catalogueNames) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return fail('Request body is required');
    }

    if (typeof body.enabled !== 'boolean') {
        return fail('enabled must be true or false');
    }

    const rawNotes = body.notes ?? '';
    if (typeof rawNotes !== 'string') {
        return fail('notes must be text');
    }
    const notes = rawNotes.trim();
    if (notes.length > MAX_NOTES_LENGTH) {
        return fail(`notes cannot be longer than ${MAX_NOTES_LENGTH} characters`);
    }

    if (!Array.isArray(body.tool_access)) {
        return fail('tool_access must be a list');
    }

    const known = new Set(catalogueNames);
    const seen = new Set();
    const toolAccess = [];

    for (const entry of body.tool_access) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
            return fail('Each tool_access entry must have a tool and an access value');
        }
        const tool = typeof entry.tool === 'string' ? entry.tool.trim() : '';
        if (!tool) {
            return fail('Each tool_access entry must name a tool');
        }
        if (!known.has(tool)) {
            return fail(`Unknown or retired MCP tool: ${tool}`);
        }
        if (seen.has(tool)) {
            return fail(`Tool listed more than once: ${tool}`);
        }
        if (!ACCESS_VALUES.includes(entry.access)) {
            return fail(`Access for ${tool} must be ALLOW or DENY (remove the entry to inherit the default)`);
        }
        seen.add(tool);
        toolAccess.push({ tool, access: entry.access });
    }

    const expected = parseExpectedUpdatedAt(body);
    if (!expected.valid) return fail(expected.error);
    const expectedUpdatedAt = expected.value;

    return {
        valid: true,
        data: {
            enabled: body.enabled,
            notes,
            tool_access: toolAccess,
            expected_updated_at: expectedUpdatedAt,
        },
    };
}

module.exports = { validateMcpAccessPayload, parseExpectedUpdatedAt, ACCESS_VALUES, MAX_NOTES_LENGTH };
