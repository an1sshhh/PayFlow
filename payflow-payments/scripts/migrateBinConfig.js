/**
 * Migration Script: Seed merchantBinConfig from existing multi-table BIN data.
 *
 * Sources migrated:
 *   1. merchantBinMapping (allowed_list + blocked_list → binlist lookup → merchantBinConfig)
 *   2. merchant.monitoring.restrictbinrange (per-merchant ranges → merchantBinConfig)
 *   3. restrictBinRange (global BIN blocks → merchantBinConfig with is_global: true)
 *
 * Usage:
 *   DRY_RUN=true node scripts/migrateBinConfig.js    # preview only, no writes
 *   node scripts/migrateBinConfig.js                  # actual migration
 *
 * Safety:
 *   - Uses $addToSet-style upsert logic to avoid duplicates on re-run
 *   - Logs all actions to console
 *   - Set DRY_RUN=true to preview without writing
 */

require('dotenv').config();
const mongoose = require('mongoose');

const binlist = require('../src/database/models/binlist');
const Merchant = require('../src/database/models/merchant');
const MerchantBinConfig = require('../src/database/models/merchantBinConfig');
const merchantBinMapping = require('../src/database/models/merchantBinMapping');
const restrictBinRange = require('../src/database/models/restrictBinRange');
const { normaliseRangeStatus } = require('../src/shared/utils/binRangeEvaluator');

const DRY_RUN = process.env.DRY_RUN === 'true';

// Build MongoDB URI the same way the app does (from src/config.js)
const environment = process.env.NODE_ENV ?? 'SIT';
const dbConfig = {
	SIT: {
		name: process.env.SIT_DB_NAME ?? '',
		host: process.env.SIT_DB_HOST ?? '',
		port: process.env.SIT_DB_PORT ?? '',
		user: process.env.SIT_DB_USER ?? '',
		password: process.env.SIT_DB_USER_PWD ?? '',
	},
	UAT: {
		name: process.env.UAT_DB_NAME ?? '',
		host: process.env.UAT_DB_HOST ?? '',
		port: process.env.UAT_DB_PORT ?? '',
		user: process.env.UAT_DB_USER ?? '',
		password: process.env.UAT_DB_USER_PWD ?? '',
	},
	PROD: {
		name: process.env.PROD_DB_NAME ?? '',
		host: process.env.PROD_DB_HOST ?? '',
		port: process.env.PROD_DB_PORT ?? '',
		user: process.env.PROD_DB_USER ?? '',
		password: process.env.PROD_DB_USER_PWD ?? '',
	},
};
const db = dbConfig[environment.toUpperCase()] ?? dbConfig.SIT;
const MONGO_URI =
	process.env.DB_URL ||
	process.env.MONGO_URI ||
	`mongodb://${db.user}:${db.password}@${db.host}:${db.port}/${db.name}?authMechanism=DEFAULT&retryWrites=true&w=majority`;

const stats = {
	fromMappingAllowed: 0,
	fromMappingBlocked: 0,
	fromMonitoringRanges: 0,
	fromGlobalRestrict: 0,
	duplicatesSkipped: 0,
	errors: 0,
};

async function main() {
	console.log(`\n${'='.repeat(60)}`);
	console.log('  BIN Config Migration Script');
	console.log(`  Mode: ${DRY_RUN ? 'DRY RUN (no writes)' : 'LIVE (will write to DB)'}`);
	console.log(`  Environment: ${environment.toUpperCase()}`);
	console.log(`  Database: ${db.name} @ ${db.host}:${db.port}`);
	console.log(`${'='.repeat(60)}\n`);

	await mongoose.connect(MONGO_URI);
	console.log('Connected to MongoDB\n');

	try {
		await migrateFromMerchantBinMapping();
		await migrateFromMerchantMonitoring();
		await migrateFromGlobalRestrictBinRange();
	} catch (err) {
		console.error('Migration failed:', err);
	}

	console.log(`\n${'='.repeat(60)}`);
	console.log('  Migration Summary:');
	console.log(`    From merchantBinMapping (allowed): ${stats.fromMappingAllowed}`);
	console.log(`    From merchantBinMapping (blocked): ${stats.fromMappingBlocked}`);
	console.log(`    From merchant.monitoring.restrictbinrange: ${stats.fromMonitoringRanges}`);
	console.log(`    From global restrictBinRange: ${stats.fromGlobalRestrict}`);
	console.log(`    Duplicates skipped: ${stats.duplicatesSkipped}`);
	console.log(`    Errors: ${stats.errors}`);
	console.log(`${'='.repeat(60)}\n`);

	await mongoose.disconnect();
}

/**
 * Source 1: merchantBinMapping → resolve ObjectId refs to binlist.digits → single BIN entries
 */
async function migrateFromMerchantBinMapping() {
	console.log('── Source 1: merchantBinMapping ──');

	const mappings = await merchantBinMapping.find({}).lean();
	console.log(`  Found ${mappings.length} merchant BIN mappings\n`);

	for (const mapping of mappings) {
		const merchantId = mapping.merchant_id;
		if (!merchantId) {
			console.warn('  ⚠ Skipping mapping with no merchant_id:', mapping._id);
			continue;
		}

		// Process allowed_list
		for (const binId of mapping.allowed_list || []) {
			const binDoc = await binlist.findById(binId).lean();
			if (!binDoc) {
				console.warn(`  ⚠ binlist ${binId} not found (merchant ${merchantId}), skipping`);
				stats.errors++;
				continue;
			}
			await upsertConfig({
				merchant_id: merchantId,
				is_global: false,
				bin_type: 'single',
				bin_value: binDoc.digits,
				status: 'active',
				card_type: binDoc.card_type || null,
				brand: binDoc.brand || binDoc.type || null,
				scheme: binDoc.scheme || null,
				bank: binDoc.bank || null,
				description: 'Migrated from merchantBinMapping.allowed_list',
				created_by: 'migration_script',
			});
			stats.fromMappingAllowed++;
		}

		// Process blocked_list
		for (const binId of mapping.blocked_list || []) {
			const binDoc = await binlist.findById(binId).lean();
			if (!binDoc) {
				console.warn(`  ⚠ binlist ${binId} not found (merchant ${merchantId}), skipping`);
				stats.errors++;
				continue;
			}
			await upsertConfig({
				merchant_id: merchantId,
				is_global: false,
				bin_type: 'single',
				bin_value: binDoc.digits,
				status: 'blocked',
				card_type: binDoc.card_type || null,
				brand: binDoc.brand || binDoc.type || null,
				scheme: binDoc.scheme || null,
				bank: binDoc.bank || null,
				description: 'Migrated from merchantBinMapping.blocked_list',
				created_by: 'migration_script',
			});
			stats.fromMappingBlocked++;
		}
	}
}

/**
 * Source 2: merchant.monitoring.restrictbinrange → per-merchant range entries
 */
async function migrateFromMerchantMonitoring() {
	console.log('\n── Source 2: merchant.monitoring.restrictbinrange ──');

	const merchants = await Merchant.find(
		{ 'monitoring.restrictbinrange': { $exists: true, $ne: [] } },
		{ _id: 1, mid: 1, monitoring: 1 }
	).lean();

	console.log(`  Found ${merchants.length} merchants with monitoring.restrictbinrange\n`);

	for (const mrt of merchants) {
		const ranges = mrt.monitoring?.restrictbinrange || [];
		for (const range of ranges) {
			const from = parseInt(range.from, 10);
			const to = parseInt(range.to, 10);
			if (isNaN(from) || isNaN(to)) {
				console.warn(`  ⚠ Invalid range for merchant ${mrt.mid}: from=${range.from} to=${range.to}`);
				stats.errors++;
				continue;
			}

			// Status semantics come from the shared runtime evaluator so that a
			// migrated rule decides exactly what it decided before migration:
			//   explicitly truthy status        → 'active' (an allow exception)
			//   inactive / disabled / paused    → 'inactive' (rule stays switched off)
			//   falsey status / missing status  → 'blocked'
			// A missing status maps to 'blocked' because restrictbinrange is a
			// restriction list — see shared/utils/binRangeEvaluator.js.
			const RANGE_STATUS_TO_CONFIG_STATUS = { allowed: 'active', ignored: 'inactive', blocked: 'blocked' };
			const newStatus = RANGE_STATUS_TO_CONFIG_STATUS[normaliseRangeStatus(range.status)];

			// Determine bin_type: single (from === to) vs range
			const isSingle = from === to;

			// Look up binlist record for additional metadata (only for single BINs)
			let binDoc = null;
			if (isSingle) {
				binDoc = await binlist.findOne({ digits: from }).lean();
			}

			// Also check merchantBinMapping for authoritative status. A rule that is
			// switched off stays off — reviving it here would turn a disabled rule
			// into a live one during migration.
			const mapping = await merchantBinMapping.findOne({ merchant_id: mrt._id }).lean();
			let resolvedStatus = newStatus;
			if (newStatus !== 'inactive' && binDoc && mapping) {
				const isInAllowed = (mapping.allowed_list || []).some((id) => id.toString() === binDoc._id.toString());
				const isInBlocked = (mapping.blocked_list || []).some((id) => id.toString() === binDoc._id.toString());
				if (isInBlocked) resolvedStatus = 'blocked';
				else if (isInAllowed) resolvedStatus = 'active';
				// else keep the range.status-derived value
			}

			await upsertConfig({
				merchant_id: mrt._id,
				is_global: false,
				bin_type: isSingle ? 'single' : 'range',
				bin_value: isSingle ? from : null,
				bin_from: isSingle ? null : from,
				bin_to: isSingle ? null : to,
				status: resolvedStatus,
				card_type: range.cardType || binDoc?.card_type || null,
				brand: range.type || binDoc?.brand || binDoc?.type || null,
				scheme: range.scheme || binDoc?.scheme || null,
				bank: binDoc?.bank || null,
				description: range.description || 'Migrated from merchant.monitoring.restrictbinrange',
				created_by: 'migration_script',
			});
			stats.fromMonitoringRanges++;
		}
	}
}

/**
 * Source 3: restrictBinRange (global blocks) → is_global: true entries
 */
async function migrateFromGlobalRestrictBinRange() {
	console.log('\n── Source 3: Global restrictBinRange ──');

	const globalRanges = await restrictBinRange.find({}).lean();
	console.log(`  Found ${globalRanges.length} global BIN range restrictions\n`);

	for (const range of globalRanges) {
		const from = parseInt(range.from, 10);
		const to = parseInt(range.to, 10);
		if (isNaN(from) || isNaN(to)) {
			console.warn(`  ⚠ Invalid global range: from=${range.from} to=${range.to}`);
			stats.errors++;
			continue;
		}

		await upsertConfig({
			merchant_id: null,
			is_global: true,
			bin_type: 'range',
			bin_from: from,
			bin_to: to,
			status: 'blocked',
			description: 'Migrated from global restrictBinRange',
			created_by: 'migration_script',
		});
		stats.fromGlobalRestrict++;
	}
}

/**
 * Upsert a config entry — avoids duplicates on re-run.
 * Auto-detects bin_length (6 or 8) from bin_value/bin_from digit count.
 */
async function upsertConfig(entry) {
	// Auto-detect bin_length if not explicitly set
	if (!entry.bin_length) {
		if (entry.bin_type === 'single' && entry.bin_value != null) {
			entry.bin_length = String(entry.bin_value).length >= 8 ? 8 : 6;
		} else if (entry.bin_type === 'range' && entry.bin_from != null) {
			entry.bin_length = String(entry.bin_from).length >= 8 ? 8 : 6;
		} else {
			entry.bin_length = 6; // default
		}
	}

	// Build the query for duplicate detection
	const query = {
		merchant_id: entry.merchant_id,
		is_global: entry.is_global,
		bin_type: entry.bin_type,
		bin_length: entry.bin_length,
	};

	if (entry.bin_type === 'single') {
		query.bin_value = entry.bin_value;
	} else {
		query.bin_from = entry.bin_from;
		query.bin_to = entry.bin_to;
	}

	if (DRY_RUN) {
		const exists = await MerchantBinConfig.findOne(query).lean();
		if (exists) {
			stats.duplicatesSkipped++;
			return;
		}
		console.log('  [DRY RUN] Would insert:', JSON.stringify(entry, null, 0));
		return;
	}

	try {
		const result = await MerchantBinConfig.findOneAndUpdate(
			query,
			{ $setOnInsert: entry },
			{ upsert: true, new: true, rawResult: true }
		);

		if (!result.lastErrorObject?.updatedExisting) {
			// New document created
		} else {
			stats.duplicatesSkipped++;
		}
	} catch (err) {
		if (err.code === 11000) {
			// Duplicate key — skip
			stats.duplicatesSkipped++;
		} else {
			console.error('  ✗ Error upserting:', err.message, entry);
			stats.errors++;
		}
	}
}

main().catch((err) => {
	console.error('Fatal error:', err);
	process.exit(1);
});
