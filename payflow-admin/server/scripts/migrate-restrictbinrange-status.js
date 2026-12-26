/**
 * Migration: Populate merchantbinconfigs from old 3 tables
 * 
 * Sources:
 *   1. merchant.monitoring.restrictbinrange[] — per-merchant BIN rules
 *   2. binlists — global BIN metadata (digits, card_type, scheme, type, bank, description)
 *   3. merchantbinmappings — per-merchant allowed_list / blocked_list (binlist ObjectIds)
 *
 * Target: merchantbinconfigs (upsert — safe to run multiple times)
 *
 * Run:
 *   node server/scripts/migrate-restrictbinrange-status.js
 */

require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const mongoose = require('mongoose');
const Merchant = require('../models/merchant');
const MerchantBinConfig = require('../models/merchant_bin_config');
const binlist = require('../models/binlist');
const merchant_bin_mapping = require('../models/merchant_bin_mapping');

async function run() {
    const uri = process.env.MONGODB_URI || process.env.MONGO_URI || process.env.DB_URL;
    if (!uri) {
        console.error('No MongoDB URI found in environment. Set MONGODB_URI, MONGO_URI, or DB_URL.');
        process.exit(1);
    }

    await mongoose.connect(uri);
    console.log('Connected to MongoDB');

    // Find all merchants that have at least one restrictbinrange entry
    const merchants = await Merchant.find(
        { 'monitoring.restrictbinrange.0': { $exists: true } },
        { _id: 1, 'monitoring.restrictbinrange': 1 }
    ).lean();

    console.log(`Found ${merchants.length} merchants with restrictbinrange entries\n`);

    let totalMigrated = 0;
    let totalSkipped = 0;
    let merchantsProcessed = 0;

    for (const merchant of merchants) {
        const ranges = merchant.monitoring?.restrictbinrange || [];
        if (ranges.length === 0) continue;

        // Fetch this merchant's bin mapping (allowed_list / blocked_list)
        const mapping = await merchant_bin_mapping.findOne({ merchant_id: merchant._id }).lean();
        const allowedIds = (mapping?.allowed_list || []).map(id => String(id));
        const blockedIds = (mapping?.blocked_list || []).map(id => String(id));

        let merchantMigratedCount = 0;

        for (const entry of ranges) {
            // Validate from value
            const fromRaw = entry.from;
            const binFromNum = Number(fromRaw);

            if (!fromRaw || isNaN(binFromNum)) {
                console.log(`  [SKIP] Merchant ${merchant._id}: invalid from="${fromRaw}"`);
                totalSkipped++;
                continue;
            }

            const binToNum = Number(entry.to);
            if (isNaN(binToNum)) {
                console.log(`  [SKIP] Merchant ${merchant._id}: invalid to="${entry.to}" for from=${fromRaw}`);
                totalSkipped++;
                continue;
            }

            // Determine bin_type
            const isSingle = (binFromNum === binToNum);
            const binType = isSingle ? 'single' : 'range';

            // Look up binlist doc for metadata and status determination
            let binDoc = null;
            try {
                binDoc = await binlist.findOne({ digits: binFromNum }).lean();
            } catch (e) {
                // ignore lookup errors
            }

            // Determine status (priority: merchantbinmapping > restrictbinrange.status)
            let status = 'blocked'; // default
            if (binDoc && binDoc._id) {
                const binIdStr = String(binDoc._id);
                if (allowedIds.includes(binIdStr)) {
                    status = 'active';
                } else if (blockedIds.includes(binIdStr)) {
                    status = 'blocked';
                } else {
                    // Not in mapping — fallback to restrictbinrange.status
                    status = (entry.status === true || entry.status === 'active') ? 'active' : 'blocked';
                }
            } else {
                // No binlist doc — fallback to restrictbinrange.status
                status = (entry.status === true || entry.status === 'active') ? 'active' : 'blocked';
            }

            // Gather metadata (restrictbinrange fields take priority, fallback to binlist)
            const card_type = entry.cardType || binDoc?.card_type || null;
            const scheme = entry.scheme || binDoc?.scheme || null;
            const brand = entry.type || binDoc?.type || null; // "type" in old = "brand" in new
            const bank = binDoc?.bank || null;
            const description = entry.description || binDoc?.description || null;

            // Build the document
            const configData = {
                merchant_id: merchant._id,
                is_global: false,
                bin_type: binType,
                bin_value: isSingle ? binFromNum : null,
                bin_from: isSingle ? null : binFromNum,
                bin_to: isSingle ? null : binToNum,
                status: status,
                card_type: card_type,
                brand: brand,
                scheme: scheme,
                bank: bank,
                description: description,
                created_by: 'migration',
                updated_by: null
            };

            // Upsert filter
            const filter = isSingle
                ? { merchant_id: merchant._id, bin_type: 'single', bin_value: binFromNum }
                : { merchant_id: merchant._id, bin_type: 'range', bin_from: binFromNum, bin_to: binToNum };

            try {
                await MerchantBinConfig.findOneAndUpdate(
                    filter,
                    { $set: configData },
                    { upsert: true, new: true }
                );
                merchantMigratedCount++;
                totalMigrated++;
            } catch (upsertErr) {
                console.log(`  [ERROR] Merchant ${merchant._id}: BIN ${fromRaw} — ${upsertErr.message}`);
                totalSkipped++;
            }
        }

        merchantsProcessed++;
        if (merchantMigratedCount > 0) {
            console.log(`  Merchant ${merchant._id}: migrated ${merchantMigratedCount} entries`);
        }
    }

    console.log(`\n════════════════════════════════════`);
    console.log(`Migration complete:`);
    console.log(`  Merchants processed: ${merchantsProcessed}`);
    console.log(`  Entries migrated:    ${totalMigrated}`);
    console.log(`  Entries skipped:     ${totalSkipped}`);
    console.log(`════════════════════════════════════`);

    await mongoose.disconnect();
    console.log('Disconnected');
}

run().catch(err => {
    console.error('Migration failed:', err);
    process.exit(1);
});
