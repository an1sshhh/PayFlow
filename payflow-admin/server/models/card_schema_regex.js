const mongoose = require('mongoose');

/**
 * cardSchemaRegex — Global registry of card scheme regex patterns.
 *
 * Each document represents a card network/scheme (Visa, Mastercard, AMEX, etc.)
 * with its BIN-matching regex pattern. These patterns are used by the HPP to
 * validate which card schemes are allowed/blocked for a merchant.
 *
 * Status semantics:
 *   "active"   → Scheme is available for use in merchant configurations
 *   "inactive" → Scheme is disabled/archived (soft deleted)
 */

const cardSchemaRegexSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    regex: {
      type: String,
      required: true,
    },
    status: {
      type: String,
      enum: ['active', 'inactive'],
      default: 'active',
    },
    description: {
      type: String,
      default: '',
    },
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
cardSchemaRegexSchema.index({ name: 1 }, { unique: true });
cardSchemaRegexSchema.index({ status: 1 });

const CardSchemaRegex =
  mongoose.models.cardSchemaRegex ||
  mongoose.model('cardSchemaRegex', cardSchemaRegexSchema);

// syncIndexes on startup: drops stale indexes and creates new ones
CardSchemaRegex.syncIndexes().catch(err => {
  console.error('[cardSchemaRegex] syncIndexes failed:', err.message);
});

module.exports = CardSchemaRegex;
