/**
 * Seed Script: Populate the merchant_templates collection, the list a merchant's
 * checkout page is chosen from. Runs on server startup and only fills an empty collection.
 * Each id is the name of a page in payflow-payments/views.
 *
 * Non-fatal: errors are logged but NEVER prevent server startup.
 */

const MerchantTemplate = require('../models/merchant_templates');

const TEMPLATES = [
  { id: 'seamless', itemName: 'Standard Checkout' },
  { id: 'nexus-checkout', itemName: 'Nexus Checkout' },
  { id: 'horizon-checkout', itemName: 'Horizon Checkout' },
  { id: 'interactive', itemName: 'Interactive Checkout' },
];

async function seedMerchantTemplates() {
  try {
    const templateCount = await MerchantTemplate.countDocuments();
    if (templateCount === 0) {
      await MerchantTemplate.insertMany(TEMPLATES, { ordered: false });
    }
  } catch (error) {
    // Non-fatal — log and continue so the server still starts
    console.error('[MerchantTemplate Seed] Error:', error.message);
  }
}

module.exports = seedMerchantTemplates;
