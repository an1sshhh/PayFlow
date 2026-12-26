const mongoose = require('mongoose');

/**
 * merchantCardSchemeConfig — Per-merchant card scheme allow/block configuration.
 *
 * Each document represents ONE merchant's card scheme rules.
 * Only one config document per merchant (unique on merchant_id).
 *
 * Fields:
 *   enabled        → Master toggle; if false, HPP ignores this config entirely
 *   allowed_schemes → Array of cardSchemaRegex ObjectIds that are explicitly allowed
 *   blocked_schemes → Array of cardSchemaRegex ObjectIds that are explicitly blocked
 *
 * Business rule: A scheme cannot appear in both allowed AND blocked lists simultaneously.
 */

const merchantCardSchemeConfigSchema = new mongoose.Schema(
  {
    merchant_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'merchant',
      required: true,
      unique: true,
    },
    enabled: {
      type: Boolean,
      default: false,
    },
    allowed_schemes: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'cardSchemaRegex',
      },
    ],
    blocked_schemes: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'cardSchemaRegex',
      },
    ],
    created_by: {
      type: String,
      default: null,
    },
    created_by_name: {
      type: String,
      default: null,
    },
    updated_by: {
      type: String,
      default: null,
    },
    updated_by_name: {
      type: String,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

// Indexes
merchantCardSchemeConfigSchema.index({ merchant_id: 1 }, { unique: true });

const MerchantCardSchemeConfig =
  mongoose.models.merchantCardSchemeConfig ||
  mongoose.model('merchantCardSchemeConfig', merchantCardSchemeConfigSchema);

// syncIndexes on startup: drops stale indexes and creates new ones
MerchantCardSchemeConfig.syncIndexes().catch(err => {
  console.error('[merchantCardSchemeConfig] syncIndexes failed:', err.message);
});

module.exports = MerchantCardSchemeConfig;
