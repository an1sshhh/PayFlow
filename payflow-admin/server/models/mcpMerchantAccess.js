const mongoose = require('mongoose');

/**
 * Per-merchant MCP access, set by PayFlow when the merchant's contract covers
 * agentic payments.
 *
 * Lives in the SHARED database: the admin panel writes it, the MCP server only
 * reads it. A merchant with no document here, or `enabled: false`, cannot use the
 * MCP server at all. Which tools an enabled merchant may use is resolved from
 * this document plus the `mcpTools` catalogue — see `toolPolicy.resolveToolAccess`
 * and `docs/MCP_ADMIN_PANEL.md`.
 */
const toolAccessSchema = new mongoose.Schema(
	{
		// An `mcpTools.name`. Pick it from the catalogue, never free-typed.
		tool: { type: String, required: true, trim: true },
		access: { type: String, enum: ['ALLOW', 'DENY'], required: true },
	},
	{ _id: false }
);

const mcpMerchantAccessSchema = new mongoose.Schema(
	{
		// Joins `merchants.mid`.
		mid: { type: String, required: true, unique: true, trim: true },
		// Master switch. Defaults to false so a half-filled record grants nothing.
		enabled: { type: Boolean, default: false },
		// Explicit per-tool decisions. A tool with no entry follows `mcpTools.default_access`.
		// If a tool somehow appears twice, DENY wins.
		tool_access: { type: [toolAccessSchema], default: [] },
		// Free text for the operator, e.g. the contract reference.
		notes: { type: String, default: '' },
		// Admin user who last changed this record.
		updated_by: { type: String, default: '' },

		// --- MERCHANT KEY (written by the admin panel, only READ by the MCP server) ---
		// The merchant's MCP credential, `vmcp_<key_id>_<secret>`. The MCP server verifies with the public id
		// and the SHA-256 of the secret only. One key per merchant: rotating replaces these fields. Never write
		// `null` here — leave the field out (or `$unset` it); see the partial index below.
		key_id: { type: String, trim: true },
		key_hash: { type: String },
		// ADMIN-PANEL ONLY: the full token, encrypted with the admin panel's AES_SECRET, so an admin can show and
		// copy it again. The MCP server must NEVER read or write this (it verifies with key_hash); only the admin
		// panel can open it. Removed when the key is revoked. Keys issued before this existed have none.
		key_token_enc: { type: String },
		key_issued_at: { type: Date },
		// ADMIN-PANEL ONLY: the operator's label for the key, like a personal access token's name.
		// The MCP server never reads it, so this is safe to have here first; mirror it into the
		// hosted-page model (mcp/lib/database/models/mcpMerchantAccess.js) to keep the copies identical.
		key_name: { type: String, trim: true },
		// Set to revoke. The key stays on record (for the audit trail) but stops working.
		key_revoked_at: { type: Date },
	},
	{ timestamps: true, collection: 'mcpMerchantAccess' }
);

// Unique only where a key exists, so merchants without one never collide.
mcpMerchantAccessSchema.index(
	{ key_id: 1 },
	{ unique: true, partialFilterExpression: { key_id: { $type: 'string' } } }
);

mcpMerchantAccessSchema.path('tool_access').validate((entries) => {
	const names = (entries ?? []).map((entry) => entry.tool);
	return new Set(names).size === names.length;
}, 'tool_access must not list the same tool twice.');

module.exports = mongoose.model('McpMerchantAccess', mcpMerchantAccessSchema);
