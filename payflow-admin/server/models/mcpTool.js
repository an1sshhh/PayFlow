const mongoose = require('mongoose');

/**
 * Catalogue of every MCP tool the server has ever registered.
 *
 * Lives in the SHARED database: the MCP server writes it and the admin panel
 * reads it (and edits two fields). Each field has exactly one owner, so neither
 * side can overwrite the other:
 *
 *  - CODE-OWNED   — rewritten by the MCP server on every start, from the tool
 *                   definitions in code. The admin panel must treat these as
 *                   read-only.
 *  - ADMIN-OWNED  — seeded once when a tool is first seen, then only ever
 *                   changed by the admin panel. The MCP server never overwrites
 *                   them after the first insert.
 *
 * A developer adds a tool in code and registers it; the next MCP start inserts a
 * row here, and the admin panel's tool dropdown picks it up with no UI change.
 * Full contract: `docs/MCP_ADMIN_PANEL.md`.
 */
const mcpToolSchema = new mongoose.Schema(
	{
		// --- CODE-OWNED -------------------------------------------------------
		// Stable tool identifier, exactly as agents call it (snake_case).
		name: { type: String, required: true, unique: true, trim: true },
		title: { type: String, default: '' },
		description: { type: String, default: '' },
		// Which module the tool is registered under: payments, status, refunds, reports, discovery, ...
		group: { type: String, default: '' },
		// Derived in code: READ (changes nothing), WRITE (creates/charges), DESTRUCTIVE (refunds).
		risk: { type: String, enum: ['READ', 'WRITE', 'DESTRUCTIVE'], required: true },
		// True when a failed call leaves a transaction in an unknown state.
		mutating: { type: Boolean, default: false },
		// False once the tool is no longer registered in code (retired). Never deleted.
		in_code: { type: Boolean, default: true },
		last_synced_at: { type: Date },

		// --- ADMIN-OWNED ------------------------------------------------------
		// Global kill switch: DISABLED hides the tool from every merchant.
		status: { type: String, enum: ['ACTIVE', 'DISABLED'], default: 'ACTIVE' },
		// What an enrolled merchant gets when it has no explicit override for this tool.
		default_access: { type: String, enum: ['ALLOW', 'DENY'], default: 'DENY' },
	},
	{ timestamps: true, collection: 'mcpTools' }
);

mcpToolSchema.index({ in_code: 1, group: 1 });

module.exports = mongoose.model('McpTool', mcpToolSchema);
