const mongoose = require('mongoose');
const { adminLogsPlugin } = require('../middleware/audit');

/**
 * merchantBinConfig — Single source of truth for merchant BIN allow/block rules.
 *
 * Replaces the multi-table setup (binlist + merchantBinMapping + restrictBinRange +
 * merchant.monitoring.restrictbinrange) with one unified collection.
 *
 * Each document represents ONE rule: either a single BIN or a BIN range,
 * tied to a specific merchant (or global when is_global=true).
 *
 * Status semantics:
 *   "active"   → BIN is explicitly ALLOWED for this merchant
 *   "blocked"  → BIN is explicitly BLOCKED for this merchant
 *   "inactive" → Rule is disabled/paused (ignored during evaluation)
 *
 * Evaluation priority (when multiple rules match):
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
    // For bin_type: "single"
    bin_value: {
      type: Number,
      default: null,
    },
    // For bin_type: "range"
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
    dynamic_descriptor_support_bin: {
      type: Boolean,
      default: false,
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
// Merchant-specific single BIN lookup
merchantBinConfigSchema.index({ merchant_id: 1, bin_type: 1, bin_value: 1, status: 1 });
// Merchant-specific range lookup
merchantBinConfigSchema.index({ merchant_id: 1, bin_type: 1, bin_from: 1, bin_to: 1, status: 1 });
// Global rules lookup
merchantBinConfigSchema.index({ is_global: 1, bin_type: 1, bin_value: 1, status: 1 });
merchantBinConfigSchema.index({ is_global: 1, bin_type: 1, bin_from: 1, bin_to: 1, status: 1 });

merchantBinConfigSchema.plugin(adminLogsPlugin);

const MerchantBinConfig =
  mongoose.models.merchantBinConfig ||
  mongoose.model('merchantBinConfig', merchantBinConfigSchema);

// syncIndexes on startup: drops any stale/removed indexes from DB that are
// no longer in the schema, and creates any new ones defined above.
MerchantBinConfig.syncIndexes().catch(err => {
  console.error('[merchantBinConfig] syncIndexes failed:', err.message);
});

module.exports = MerchantBinConfig;
