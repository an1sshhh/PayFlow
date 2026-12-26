const mongoose = require('mongoose');

/**
 * merchantBinConfig — Single source of truth for merchant BIN allow/block rules.
 *
 * Replaces the multi-table setup (binlist + merchantBinMapping + restrictBinRange +
 * merchant.monitoring.restrictbinrange) with one unified collection.
 *
 * Each document represents ONE rule: either a single BIN or a BIN range,
 * tied to a specific merchant (or global when is_global=true).
 *
 * BIN Length support (6-digit and 8-digit):
 *   Since April 2022, Visa mandates 8-digit BINs for newly issued cards.
 *   The industry now operates with a mix of 6-digit (legacy) and 8-digit (new) BINs.
 *   This schema supports both via the `bin_length` field.
 *
 *   Evaluation uses "longest prefix match" (industry standard — same as
 *   Stripe, Juspay/Hyperswitch, Razorpay):
 *     - 8-digit rules are evaluated first (more specific)
 *     - 6-digit rules are evaluated as fallback (broader)
 *     - If both match, the 8-digit rule wins
 *
 * Status semantics:
 *   "active"   → BIN is explicitly ALLOWED for this merchant
 *   "blocked"  → BIN is explicitly BLOCKED for this merchant
 *   "inactive" → Rule is disabled/paused (ignored during evaluation)
 *
 * Evaluation priority (when multiple rules match at the same bin_length):
 *   1. Single BIN match (bin_type: "single") takes precedence over range match
 *   2. Among ranges, the narrower range (smaller span) wins
 *   3. "blocked" takes precedence over "active" at same priority level
 *   4. Global rules (is_global: true) are evaluated AFTER merchant-specific rules
 */

const merchantBinConfigSchema = new mongoose.Schema(
	{
		merchant_id: {
			type: mongoose.Schema.Types.ObjectId,
			ref: 'merchant',
			index: true,
			default: null,
		},
		is_global: {
			type: Boolean,
			default: false,
			index: true,
		},
		bin_type: {
			type: String,
			enum: ['single', 'range'],
			required: true,
		},
		// BIN digit length — 6 (legacy/international) or 8 (new Visa/MC post-2022)
		// Determines how many digits are extracted from the card number for matching.
		bin_length: {
			type: Number,
			enum: [6, 8],
			default: 6,
			required: true,
		},
		// For bin_type: "single"
		// Store as integer — 6-digit (e.g. 411111) or 8-digit (e.g. 41111100)
		bin_value: {
			type: Number,
			default: null,
		},
		// For bin_type: "range"
		// Store as integer — must be same digit length as bin_length
		// e.g. bin_length=6: bin_from=411111, bin_to=411120
		// e.g. bin_length=8: bin_from=41111100, bin_to=41111199
		bin_from: {
			type: Number,
			default: null,
		},
		bin_to: {
			type: Number,
			default: null,
		},
		status: {
			type: String,
			enum: ['active', 'blocked', 'inactive'],
			required: true,
			default: 'active',
		},
		// Optional metadata (informational, mirrors old binlist fields)
		card_type: {
			type: String,
			enum: ['POINT', 'CASH', 'MADA', null],
			default: null,
		},
		brand: {
			type: String,
			default: null,
		},
		scheme: {
			type: String,
			default: null,
		},
		bank: {
			type: String,
			default: null,
		},
		description: {
			type: String,
			default: null,
		},
		created_by: {
			type: String,
			default: null,
		},
		updated_by: {
			type: String,
			default: null,
		},
	},
	{
		timestamps: true,
	}
);

// Compound indexes for fast lookups during payment evaluation
// Include bin_length in indexes for efficient filtering by BIN precision level

// Merchant-specific single BIN lookup
merchantBinConfigSchema.index({ merchant_id: 1, bin_length: 1, bin_type: 1, bin_value: 1, status: 1 });

// Merchant-specific range lookup
merchantBinConfigSchema.index({ merchant_id: 1, bin_length: 1, bin_type: 1, bin_from: 1, bin_to: 1, status: 1 });

// Global rules lookup
merchantBinConfigSchema.index({ is_global: 1, bin_length: 1, bin_type: 1, bin_value: 1, status: 1 });
merchantBinConfigSchema.index({ is_global: 1, bin_length: 1, bin_type: 1, bin_from: 1, bin_to: 1, status: 1 });

// Prevent duplicate single BIN entries per merchant (scoped by bin_length)
merchantBinConfigSchema.index(
	{ merchant_id: 1, bin_length: 1, bin_type: 1, bin_value: 1 },
	{
		unique: true,
		partialFilterExpression: { bin_type: 'single', bin_value: { $ne: null } },
	}
);

module.exports =
	mongoose.models.merchantBinConfig || mongoose.model('merchantBinConfig', merchantBinConfigSchema);
