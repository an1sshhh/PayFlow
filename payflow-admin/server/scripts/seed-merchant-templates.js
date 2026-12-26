/**
 * Seed Script: Populate merchant_templates collection and assign templates to merchants by MID.
 *
 * This runs on server startup (idempotent — safe to run every time).
 * - Creates merchant_templates collection if it doesn't exist
 * - Inserts the 3 template definitions (Booking Bash, Curacao, ENBD) when the collection is empty
 * - Only assigns a template to a merchant if the MID actually exists in the merchants collection
 *
 * Non-fatal: errors are logged but NEVER prevent server startup.
 */

const Merchant = require('../models/merchant');
const MerchantTemplate = require('../models/merchant_templates');

const TEMPLATES = [
  {
    id: 'seamless_bookingBash1',
    itemName: 'Booking Bash',
  },
  {
    id: 'hostpage_curacao',
    itemName: 'Curacao',
  },
  {
    id: 'ENBD_Template',
    itemName: 'ENBD_Template',
  },
];

const MID_MAPPINGS = [
  {
    templateId: 'seamless_bookingBash1',
    mids: [
      'a85d80cfb2a520a47f79',
      '5faeb78444e2afe40da5',
      '84b1c18648178b33ddeb',
      '1c18648178b33ddeb484',
      '8648178b33ddeb48420e',
      '87da58abe826e5970fa6', //prod
      '74dafa74305df91fc5ff',//prod
      '8736a5ad7f2270a155a6',//prod
      '718736a5ad7f2270a155',//prod
      'a5718736a5ad7f2270a1',//prod
      'acf4af52cfb96ac5d3a0'//prod
    ],
  },
  {
    templateId: 'hostpage_curacao',
    mids: [
      '6ac87a1aaef767a1c244',
      '01a2834cc36bb423daac',
      '54d3c88edc260f6db024'
    ],
  },
  {
    templateId: 'ENBD_Template',
    mids: [
      'df29bd3fb5d4508552f8',
      'b74a3ad88434a6a1b082',
      '863b74a3ad88434a6a1b',
      '15e4d92a597149ce9aa7'
    ],
  },
];

async function seedMerchantTemplates() {
  try {
    // ── Step 1: Seed templates if collection is empty ──
    const templateCount = await MerchantTemplate.countDocuments();
    if (templateCount === 0) {
      await MerchantTemplate.insertMany(TEMPLATES, { ordered: false });
    } 

    // ── Step 2: Assign templates only to MIDs that exist ──
    let totalUpdated = 0;
    let totalSkipped = 0;

    for (const mapping of MID_MAPPINGS) {
      const { templateId, mids } = mapping;

      // Find which of these MIDs actually exist in the merchants collection
      const existingMerchants = await Merchant.find(
        { mid: { $in: mids } },
        { _id: 1, mid: 1 }
      ).lean();

      const existingMids = new Set(existingMerchants.map((m) => m.mid));
      const presentMids = mids.filter((mid) => existingMids.has(mid));
      const missingMids = mids.filter((mid) => !existingMids.has(mid));


      if (presentMids.length === 0) {
        totalSkipped += mids.length;
        continue;
      }

      // Update only the merchants that exist
      const result = await Merchant.updateMany(
        { mid: { $in: presentMids } },
        { $set: { template: templateId } }
      );

      totalUpdated += result.modifiedCount;
  
    }

  
  } catch (error) {
    // Non-fatal — log and continue so the server still starts
    console.error('[MerchantTemplate Seed] Error:', error.message);
  }
}

module.exports = seedMerchantTemplates;
