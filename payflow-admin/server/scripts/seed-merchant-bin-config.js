/**
 * Seed Script: Sync merchant.monitoring.restrictbinrange → merchantBinConfig
 *
 * This runs on server startup (idempotent — safe to run every time).
 * For each merchant that has monitoring.restrictbinrange entries,
 * it upserts corresponding documents into merchantBinConfig.
 *
 * This ensures merchantBinConfig always has the latest data from the legacy
 * monitoring array, even if entries were added via old flows that didn't dual-write.
 *
 * Non-fatal: errors are logged but NEVER prevent server startup.
 */

const Merchant = require('../models/merchant');
const MerchantBinConfig = require('../models/merchant_bin_config');

async function seedMerchantBinConfig() {
  try {
    // Find all merchants that have at least one restrictbinrange entry
    const merchants = await Merchant.find(
      { 'monitoring.restrictbinrange': { $exists: true, $ne: [] } },
      { _id: 1, monitoring: 1 }
    ).lean();

    if (!merchants || merchants.length === 0) {
      return;
    }

    let totalUpserted = 0;
    let totalSkipped = 0;

    for (const merchant of merchants) {
      const merchantId = merchant._id;
      const binRanges = merchant.monitoring?.restrictbinrange || [];

      for (const entry of binRanges) {
        try {
          const binFrom = Number(entry.from);
          const binTo = Number(entry.to);

          if (isNaN(binFrom) || !entry.from) continue; // skip invalid entries

          const isSingleBin = (binFrom === binTo) || !entry.to;
          const effectiveTo = isNaN(binTo) ? binFrom : binTo;

          // Map status: boolean true/false or string → canonical enum
          let status;
          if (typeof entry.status === 'boolean') {
            status = entry.status ? 'active' : 'blocked';
          } else if (['active', 'blocked', 'inactive'].includes(entry.status)) {
            status = entry.status;
          } else {
            status = 'blocked'; // safe default
          }

          const configData = {
            merchant_id: merchantId,
            is_global: false,
            bin_type: isSingleBin ? 'single' : 'range',
            bin_value: isSingleBin ? binFrom : null,
            bin_from: isSingleBin ? null : binFrom,
            bin_to: isSingleBin ? null : effectiveTo,
            status: status,
            card_type: entry.cardType || null,
            brand: entry.type || null,
            scheme: entry.scheme || null,
            bank: null,
            description: entry.description || null,
            dynamic_descriptor_support_bin: entry.dynamic_descriptor_support_bin === true,
          };

          // Upsert — match by merchant_id + bin_from + bin_to (same key as dual-write)
          const upsertFilter = { merchant_id: merchantId };
          if (isSingleBin) {
            upsertFilter.bin_type = 'single';
            upsertFilter.bin_value = binFrom;
          } else {
            upsertFilter.bin_type = 'range';
            upsertFilter.bin_from = binFrom;
            upsertFilter.bin_to = effectiveTo;
          }

          const result = await MerchantBinConfig.findOneAndUpdate(
            upsertFilter,
            { $set: configData },
            { upsert: true, new: true }
          );

          if (result) {
            totalUpserted++;
          }
        } catch (entryErr) {
          // Skip individual entry errors (e.g., validation failures)
          totalSkipped++;
          if (entryErr.code !== 11000) {
            console.warn(`[BinConfig Seed] Entry skip for merchant ${merchantId}:`, entryErr.message);
          }
        }
      }
    }

  } catch (error) {
    // Non-fatal — log and continue so the server still starts
    console.error('[BinConfig Seed] Error:', error.message);
  }
}

module.exports = seedMerchantBinConfig;
