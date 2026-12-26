/**
 * Read-only BIN decision diagnostic.
 *
 * Prints, for one merchant and a list of BINs, exactly what the BIN pipeline
 * decides and why — the stored rule shapes, the range verdict, the
 * binlist/merchantBinMapping verdict, and whether the ALLOW-range grant fires.
 *
 * Nothing is written to the database. No secrets are printed.
 *
 * Usage:
 *   node scripts/diagnoseBin.js --mid=<merchant mid or _id> --bins=99988840,99988850
 *   node scripts/diagnoseBin.js --mid=MID001 --bins=99988840,99988850 --type=POINT
 *
 *   --type may be omitted (sends null), a single value, or comma separated:
 *          --type=CASH,POINT   (mirrors the 'card-only' checkout option)
 *          --type=POINT        (mirrors 'card-points' and 'points-only')
 */

require('dotenv').config();
const mongoose = require('mongoose');

const binlist = require('../src/database/models/binlist');
const Merchant = require('../src/database/models/merchant');
const MerchantBinConfig = require('../src/database/models/merchantBinConfig');
const merchantBinMapping = require('../src/database/models/merchantBinMapping');
const { evaluateBin } = require('../src/shared/utils/binEvaluator');
const { evaluateBinRanges, normaliseRangeStatus } = require('../src/shared/utils/binRangeEvaluator');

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

function arg(name, fallback = null) {
	const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
	return hit ? hit.split('=').slice(1).join('=') : fallback;
}

const MID = arg('mid');
const BINS = (arg('bins') ?? '').split(',').filter(Boolean);
const TYPE_ARG = arg('type');
const TYPE = TYPE_ARG ? TYPE_ARG.split(',').filter(Boolean) : null;

async function main() {
	if (!MID || BINS.length === 0) {
		console.error('Usage: node scripts/diagnoseBin.js --mid=<mid|_id> --bins=99988840,99988850 [--type=CASH,POINT]');
		process.exit(1);
	}

	await mongoose.connect(MONGO_URI);
	console.log(`Connected to ${environment.toUpperCase()} (db: ${db.name || 'from DB_URL'})\n`);

	const merchant = await Merchant.findOne({
		$or: [{ mid: MID }, ...(mongoose.isValidObjectId(MID) ? [{ _id: MID }] : [])],
	}).lean();

	if (!merchant) {
		console.error(`Merchant not found for "${MID}"`);
		return;
	}

	console.log('─'.repeat(78));
	console.log(`MERCHANT           : ${merchant.mid}  (_id ${merchant._id})`);
	console.log(`use_new_bin_config : ${merchant.use_new_bin_config === true}`);
	console.log(`requested type     : ${TYPE ? JSON.stringify(TYPE) : 'null (no type sent)'}`);
	console.log('─'.repeat(78));

	const ranges = merchant.monitoring?.restrictbinrange ?? [];
	console.log(`\nmonitoring.restrictbinrange — ${ranges.length} entr${ranges.length === 1 ? 'y' : 'ies'}`);
	if (ranges.length === 0) {
		console.log('  (empty — the ALLOW range is NOT stored here)');
	}
	for (const r of ranges) {
		console.log(
			`  from=${JSON.stringify(r.from)} (${typeof r.from})  to=${JSON.stringify(r.to)} (${typeof r.to})` +
				`  status=${JSON.stringify(r.status)} (${typeof r.status}) -> ${normaliseRangeStatus(r.status)}` +
				`  cardType=${JSON.stringify(r.cardType ?? r.card_type ?? null)}`
		);
	}

	const configCount = await MerchantBinConfig.countDocuments({ merchant_id: merchant._id });
	console.log(`\nmerchantBinConfig rules for this merchant: ${configCount}`);

	const mapping = await merchantBinMapping.findOne({ merchant_id: merchant._id }).lean();
	console.log(
		`merchantBinMapping: ${
			mapping
				? `allowed_list=${(mapping.allowed_list || []).length}, blocked_list=${(mapping.blocked_list || []).length}`
				: 'NO DOCUMENT'
		}`
	);

	for (const bin of BINS) {
		console.log('\n' + '='.repeat(78));
		console.log(`BIN ${bin}`);
		console.log('='.repeat(78));

		// 1. Range verdict (legacy path)
		const rangeResult = evaluateBinRanges(bin, ranges);
		console.log('range check   :', {
			matched: rangeResult.matched,
			blocked: rangeResult.blocked,
			explicitlyAllowed: rangeResult.explicitlyAllowed,
			winningRule: rangeResult.rule
				? `${rangeResult.rule.from}-${rangeResult.rule.to} len${rangeResult.rule.bin_length} ${rangeResult.rule.status} cardType=${rangeResult.rule.card_type}`
				: null,
		});

		// 2. binlist / merchantBinMapping verdict (what produces 'Invalid card BIN')
		const possible = [];
		for (let i = 6; i <= Math.min(bin.length, 8); i++) possible.push(Number.parseInt(bin.substring(0, i), 10));
		const records = await binlist.find({ digits: { $in: possible } }).lean();
		let record = null;
		if (records.length > 0) {
			record = records.reduce((a, b) => (String(b.digits).length > String(a.digits).length ? b : a));
		}
		console.log(
			'binlist       :',
			records.length === 0
				? 'NO RECORD for prefixes ' + possible.join(',')
				: `matched digits=${record.digits} card_type=${record.card_type}`
		);

		if (record && mapping) {
			const inAllowed = (mapping.allowed_list || []).some((id) => id.toString() === record._id.toString());
			const inBlocked = (mapping.blocked_list || []).some((id) => id.toString() === record._id.toString());
			console.log('mapping       :', { inAllowedList: inAllowed, inBlockedList: inBlocked });
		}

		// 3. Would the ALLOW-range grant fire?
		let grant;
		if (!rangeResult.explicitlyAllowed) {
			grant = 'NO — range did not explicitly allow this BIN';
		} else if (TYPE && rangeResult.rule?.card_type && !TYPE.includes(rangeResult.rule.card_type)) {
			grant = `NO — RANGE_CARD_TYPE_MISMATCH (range is ${rangeResult.rule.card_type}, request asks for ${JSON.stringify(TYPE)})`;
		} else {
			grant = 'YES — range grants authorisation (unless binStorage denied explicitly)';
		}
		console.log('range grant   :', grant);

		// 4. New-config path verdict, for comparison
		if (merchant.use_new_bin_config) {
			const evalResult = await evaluateBin(bin, String(merchant._id), { allowedTypes: TYPE });
			console.log('evaluateBin   :', { status: evalResult.status, message: evalResult.message });
		}
	}

	console.log('\n' + '─'.repeat(78));
}

main()
	.catch((err) => console.error('Diagnostic failed:', err.message))
	.finally(async () => {
		await mongoose.disconnect();
		process.exit(0);
	});
