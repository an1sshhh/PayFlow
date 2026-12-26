/**
 * Seed Script: Populate cardSchemaRegex with predefined card schemes.
 *
 * This runs on server startup (idempotent — safe to run every time).
 * Skips if records already exist. Uses insertMany with ordered:false
 * so individual duplicate errors don't block the rest.
 *
 * Non-fatal: errors are logged but NEVER prevent server startup.
 */

const CardSchemaRegex = require('../models/card_schema_regex');

const CARD_SCHEMES = [
  {
    name: 'Visa',
    regex: '^4[0-9]{0,}',
    status: 'active',
    description: 'Visa card numbers start with 4',
  },
  {
    name: 'Mastercard',
    regex: '^(5[1-5]|2[2-7])[0-9]{0,}',
    status: 'active',
    description: 'Mastercard numbers start with 51-55 or 2200-2720',
  },
  {
    name: 'AMEX',
    regex: '^3[47][0-9]{0,}',
    status: 'active',
    description: 'American Express card numbers start with 34 or 37',
  },
  {
    name: 'RuPay',
    regex: '^(508[5-9]|6069|6070|6071|6072|607[3-9]|608[0-9]|6521|6522)[0-9]{0,}',
    status: 'active',
    description: 'RuPay card numbers start with specific Indian BIN ranges',
  },
  {
    name: 'Discover',
    regex: '^(6011|65|64[4-9])[0-9]{0,}',
    status: 'active',
    description: 'Discover card numbers start with 6011, 65, or 644-649',
  },
];

async function seedCardSchemes() {
  try {
    // Check if any records already exist — skip if so
    const existingCount = await CardSchemaRegex.countDocuments();
    if (existingCount > 0) {
      return;
    }


    // Insert with ordered:false so duplicates don't block other inserts
    const result = await CardSchemaRegex.insertMany(CARD_SCHEMES, { ordered: false });

  } catch (error) {
    // Handle partial insert (some duplicates) gracefully
    if (error.code === 11000 || error.insertedDocs) {
      const inserted = error.insertedDocs ? error.insertedDocs.length : 0;
    } else {
      // Non-fatal — log and continue so the server still starts
      console.error('[CardScheme Seed] Error:', error.message);
    }
  }
}

module.exports = seedCardSchemes;
