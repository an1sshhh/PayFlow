'use strict';

/**
 * Which MCP tools a merchant can actually use: the rule from MCP_ADMIN_PANEL.md section 5,
 * the same one the MCP server applies on every request (mcp/toolPolicy.js in the hosted-page
 * repo) and the screen applies for its "Effective" column.
 *
 *   merchant has no row, or enabled !== true          -> nothing
 *   tool is not ACTIVE                                -> denied (global kill switch wins)
 *   tool has overrides                                -> allowed only if every entry is ALLOW
 *   no override                                       -> allowed only if default_access is ALLOW
 *
 * Used to refuse issuing a key for a merchant that could not use any tool, and to tell
 * the screen which tools a key covers.
 */

/**
 * @param {{enabled?: boolean, tool_access?: {tool: string, access: string}[]} | null | undefined} row mcpMerchantAccess row.
 * @param {{name: string, status?: string, default_access?: string}[]} tools Catalogue rows (in code).
 * @returns {string[]} Names of the tools the merchant can use, in catalogue order.
 */
function listAllowedTools(row, tools) {
    if (!row || row.enabled !== true) return [];

    const overrides = new Map();
    for (const entry of row.tool_access || []) {
        if (!overrides.has(entry.tool)) overrides.set(entry.tool, []);
        overrides.get(entry.tool).push(entry.access);
    }

    return (tools || [])
        .filter((tool) => {
            if (tool.status !== 'ACTIVE') return false;
            const entries = overrides.get(tool.name);
            if (entries && entries.length) return entries.every((access) => access === 'ALLOW');
            return tool.default_access === 'ALLOW';
        })
        .map((tool) => tool.name);
}

module.exports = { listAllowedTools };
