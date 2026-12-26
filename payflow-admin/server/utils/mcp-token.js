'use strict';

/**
 * A merchant's MCP token is created the way a personal access token is: a name, then the
 * scopes it may use, then generate. Here a scope is one MCP tool.
 *
 * The MCP server decides what a request may do from the merchant's saved access list
 * (mcpMerchantAccess.tool_access), read on every request, and a merchant has exactly one
 * token. So the scopes chosen for the token ARE that list: they are written there, which is
 * what makes them real. Nothing is stored on the key itself that the MCP server would ignore.
 *
 * Every tool in the catalogue gets an explicit ALLOW (selected) or DENY (not selected) entry,
 * so a later change to a tool's default cannot silently widen or narrow an existing token.
 */

const MAX_TOKEN_NAME_LENGTH = 60;
const DEFAULT_TOKEN_NAME = 'MCP token';

const fail = (error) => ({ valid: false, error });

/** @returns {{valid: true, name: string} | {valid: false, error: string}} */
function validateTokenName(raw) {
    if (typeof raw !== 'string') return fail('Token name is required');
    const name = raw.replace(/\s+/g, ' ').trim();
    if (!name) return fail('Token name is required');
    if (name.length > MAX_TOKEN_NAME_LENGTH) return fail(`Token name cannot be longer than ${MAX_TOKEN_NAME_LENGTH} characters`);
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(name)) return fail('Token name cannot contain control characters');
    return { valid: true, name };
}

/**
 * @param {unknown} scopes Tool names chosen for the token.
 * @param {{name: string, status?: string}[]} catalogue Tools currently in code.
 * @returns {{valid: true, scopes: string[]} | {valid: false, error: string}}
 */
function validateScopes(scopes, catalogue) {
    if (!Array.isArray(scopes)) return fail('scopes must be a list of tools');

    const byName = new Map((catalogue || []).map((tool) => [tool.name, tool]));
    const chosen = [];
    const seen = new Set();

    for (const entry of scopes) {
        const name = typeof entry === 'string' ? entry.trim() : '';
        if (!name) return fail('Each scope must name a tool');
        const tool = byName.get(name);
        if (!tool) return fail(`Unknown or retired MCP tool: ${name}`);
        if (tool.status !== 'ACTIVE') return fail(`The tool ${name} is disabled by PayFlow and cannot be a scope`);
        if (seen.has(name)) return fail(`Scope listed more than once: ${name}`);
        seen.add(name);
        chosen.push(name);
    }

    if (!chosen.length) return fail('Select at least one scope');
    return { valid: true, scopes: chosen };
}

/**
 * The merchant access list that gives a token exactly these scopes.
 * @returns {{tool: string, access: 'ALLOW'|'DENY'}[]} One entry per catalogue tool, in catalogue order.
 */
function scopesToToolAccess(scopes, catalogue) {
    const selected = new Set(scopes);
    return (catalogue || []).map((tool) => ({ tool: tool.name, access: selected.has(tool.name) ? 'ALLOW' : 'DENY' }));
}

module.exports = { MAX_TOKEN_NAME_LENGTH, DEFAULT_TOKEN_NAME, validateTokenName, validateScopes, scopesToToolAccess };
