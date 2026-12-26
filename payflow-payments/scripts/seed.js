/**
 * Seeds the minimum data the payment server needs to take a payment: status codes, one Razorpay
 * acquirer and one demo merchant. Local or payflow-server's cluster only; safe to run again (it upserts by code / mid).
 *
 *   RAZORPAY_KEY_ID=rzp_test_... RAZORPAY_KEY_SECRET=... node scripts/seed.js
 *
 * Without Razorpay test keys the merchant is created with placeholders: intents work, the payment page does not.
 */
const crypto = require('node:crypto');

const mongoose = require('mongoose');

const { assertAllowedDb } = require('./allowed-db.js');
const { db, dbUrl, environment } = require('../src/config.js');

const {
	RAZORPAY_KEY_ID = 'rzp_test_placeholder',
	RAZORPAY_KEY_SECRET = 'placeholder',
	RAZORPAY_API = 'https://api.razorpay.com/v1',
	// Lower case: the admin panel lower-cases the mid when it calls this server, and the match is exact.
	DEMO_MID = 'payflowdemo',
	MERCHANT_WEBHOOK_URL,
} = process.env;

// code: our identifier; abbreviation: the order status it stands for (docs/TRANSACTION_STATUS_FLOW.md).
const STATUS_CODES = [
	['INIT', 'Order initiated'],
	['CREATED', 'Order created'],
	['INPROGRESS', 'Transaction is in progress'],
	['PENDING', 'Transaction is pending'],
	['AUTHORIZED', 'Transaction authorized'],
	['CAPTURED', 'Transaction successful'],
	['FAIL', 'Transaction failed'],
	['CANCEL', 'Transaction cancelled'],
	['TIMEOUT', 'Transaction timed out'],
	['SESSION_EXPIRED', 'Session timeout exceeded'],
	['REFUND_PENDING', 'Refund is pending'],
	['PARTIAL_REFUNDED', 'Transaction has been partially refunded'],
	['REFUNDED', 'Transaction has been refunded'],
	['REFUND_FAILED', 'Refund failed'],
	// Set by the admin project's status poller after 20 attempts, spelled as in its code.
	['DROPED', 'Transaction dropped'],
];

// aqcode: what the Razorpay client returns as status_code. REFUNDED is what refund() returns: without it
// /api/payment/refundv1.0 sends the refund and then answers 500 without saving it.
const RAZORPAY_STATUS_MAPPING = [
	['created', 'INPROGRESS'],
	['authorized', 'AUTHORIZED'],
	['captured', 'CAPTURED'],
	['failed', 'FAIL'],
	['processed', 'REFUNDED'],
	['REFUNDED', 'REFUNDED'],
	['PARTIAL_REFUNDED', 'PARTIAL_REFUNDED'],
	['REFUND_PENDING', 'REFUND_PENDING'],
	['REFUND_FAILED', 'REFUND_FAILED'],
].map(([aqcode, code]) => ({ aqcode, code }));

const seed = async () => {
	if (environment.toUpperCase() === 'PROD') throw new Error('Refusing to seed PROD');
	assertAllowedDb(dbUrl);

	await mongoose.connect(dbUrl, { dbName: db.name, serverSelectionTimeoutMS: 15000 });
	// Native driver on purpose: the merchant schema lists only some acquirers' credential keys, so
	// saving through Mongoose would silently drop Razorpay's MID and PASSWORD.
	const collection = (name) => mongoose.connection.collection(name);
	const now = new Date();
	const upsert = (name, filter, $set, $setOnInsert = {}) =>
		collection(name).findOneAndUpdate(
			filter,
			{ $set: { ...$set, updatedAt: now }, $setOnInsert: { ...$setOnInsert, createdAt: now } },
			{ upsert: true, returnDocument: 'after' }
		);

	for (const [code, message] of STATUS_CODES) {
		await upsert('status_codes', { code }, { desc: message, abbreviation: code, message, status: true });
	}

	const acquirer = await upsert(
		'acquirers',
		{ code: 'RAZORPAY' },
		{
			name: 'Razorpay',
			type: 'razorpay.nonseamless',
			pay_type: 'pay_in',
			basecurrency: 'INR',
			credential: [],
			status_mapping: RAZORPAY_STATUS_MAPPING,
			status: true,
		}
	);

	const service = { selected: true };
	const merchant = await upsert(
		'merchants',
		{ mid: DEMO_MID },
		{
			name: 'PayFlow Demo Merchant',
			basecurrency: 'INR',
			status: 'A',
			timezone: 'Asia/Kolkata',
			session_timeout: 15,
			allow_refund: true,
			allow_payin: true,
			services: { creditcards: service, debitcards: service, upis: service, wallets: service, banks: service },
			rules: [],
			monitoring: {},
			webhook: MERCHANT_WEBHOOK_URL ? [{ method: 'POST', url: MERCHANT_WEBHOOK_URL }] : [],
			acquirers: [
				{
					name: String(acquirer._id),
					proprity: 1,
					round: 1,
					value: 'A',
					identifier: 'Razorpay',
					status: true,
					allow_refund: true,
					credential: {
						MID: RAZORPAY_KEY_ID,
						PASSWORD: RAZORPAY_KEY_SECRET,
						STATUS_URL: `${RAZORPAY_API}/orders`,
						CAPTURE_URL: `${RAZORPAY_API}/payments`,
						PAYMENT_URL: 'https://checkout.razorpay.com/v1/checkout.js',
					},
				},
			],
		},
		// The admin panel refuses to refund for a merchant without a merchant_hash.
		{ password: crypto.randomBytes(16).toString('hex'), merchant_hash: crypto.randomBytes(16).toString('hex') }
	);

	process.stdout.write(`Demo merchant headers:\n  mid: ${merchant.mid}\n  password: ${merchant.password}\n`);
};

seed()
	.catch((error) => {
		process.stderr.write(`${error.message}\n`);
		process.exitCode = 1;
	})
	.finally(() => mongoose.disconnect());
