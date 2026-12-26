/**
 * Migration: Populate merchantbinconfigs from old 3 tables
 * 
 * This runs on server startup (idempotent — safe to run every time).
 * Uses upsert so duplicate runs won't create duplicate entries.
 * 
 * Sources:
 *   1. merchant.monitoring.restrictbinrange[] — per-merchant BIN rules
 *   2. binlists — global BIN metadata
 *   3. merchantbinmappings — per-merchant allowed_list / blocked_list
 *
 * Target: merchantbinconfigs
 * 
 * Non-fatal: errors are logged but NEVER prevent server startup.
 */

const Merchant = require('../models/merchant');
const MerchantBinConfig = require('../models/merchant_bin_config');
const binlist = require('../models/binlist');
const merchant_bin_mapping = require('../models/merchant_bin_mapping');

async function migrateBinConfig() {
    try {
        // Check if migration has already populated data — skip if entries exist
        const existingCount = await MerchantBinConfig.countDocuments();
        if (existingCount > 0) {
            return;
        }

        console.log('[BinConfig Migration] Starting — merchantbinconfigs is empty, populating from old tables...');

        // Find all merchants with restrictbinrange entries
        const merchants = await Merchant.find(
            { 'monitoring.restrictbinrange.0': { $exists: true } },
            { _id: 1, 'monitoring.restrictbinrange': 1 }
        ).lean();

        if (merchants.length === 0) {
            return;
        }

        let totalMigrated = 0;
        let totalSkipped = 0;

        for (const merchant of merchants) {
            const ranges = merchant.monitoring?.restrictbinrange || [];
            if (ranges.length === 0) continue;

            // Fetch this merchant's bin mapping
            let mapping = null;
            try {
                mapping = await merchant_bin_mapping.findOne({ merchant_id: merchant._id }).lean();
            } catch (e) {
                // ignore — will use fallback status
            }

            const allowedIds = (mapping?.allowed_list || []).map(id => String(id));
            const blockedIds = (mapping?.blocked_list || []).map(id => String(id));

            for (const entry of ranges) {
                try {
                    const binFromNum = Number(entry.from);
                    const binToNum = Number(entry.to);

                    // Skip invalid entries
                    if (!entry.from || isNaN(binFromNum) || isNaN(binToNum)) {
                        totalSkipped++;
                        continue;
                    }

                    const isSingle = (binFromNum === binToNum);
                    const binType = isSingle ? 'single' : 'range';

                    // Look up binlist for metadata + status determination
                    let binDoc = null;
                    try {
                        binDoc = await binlist.findOne({ digits: binFromNum }).lean();
                    } catch (e) {
                        // ignore
                    }

                    // Determine status
                    let status = 'blocked';
                    if (binDoc && binDoc._id) {
                        const binIdStr = String(binDoc._id);
                        if (allowedIds.includes(binIdStr)) {
                            status = 'active';
                        } else if (blockedIds.includes(binIdStr)) {
                            status = 'blocked';
                        } else {
                            status = (entry.status === true || entry.status === 'active') ? 'active' : 'blocked';
                        }
                    } else {
                        status = (entry.status === true || entry.status === 'active') ? 'active' : 'blocked';
                    }

                    // Gather metadata
                    const configData = {
                        merchant_id: merchant._id,
                        is_global: false,
                        bin_type: binType,
                        bin_value: isSingle ? binFromNum : null,
                        bin_from: isSingle ? null : binFromNum,
                        bin_to: isSingle ? null : binToNum,
                        status: status,
                        card_type: entry.cardType || binDoc?.card_type || null,
                        brand: entry.type || binDoc?.type || null,
                        scheme: entry.scheme || binDoc?.scheme || null,
                        bank: binDoc?.bank || null,
                        description: entry.description || binDoc?.description || null,
                        created_by: 'migration',
                        updated_by: null
                    };

                    // Upsert
                    const filter = isSingle
                        ? { merchant_id: merchant._id, bin_type: 'single', bin_value: binFromNum }
                        : { merchant_id: merchant._id, bin_type: 'range', bin_from: binFromNum, bin_to: binToNum };

                    await MerchantBinConfig.findOneAndUpdate(filter, { $set: configData }, { upsert: true });
                    totalMigrated++;
                } catch (entryErr) {
                    // Per-entry error — skip and continue
                    totalSkipped++;
                }
            }
        }

        console.log(`[BinConfig Migration] Complete — migrated: ${totalMigrated}, skipped: ${totalSkipped}`);
    } catch (err) {
        // Top-level catch — NEVER crash the server
        console.error('[BinConfig Migration] Failed (non-fatal):', err.message);
    }
}

module.exports = migrateBinConfig;
