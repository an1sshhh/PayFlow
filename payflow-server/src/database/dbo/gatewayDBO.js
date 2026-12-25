const { GatewayCode } = require('../../types/gatewayOutcome.js');
const Gateway = require('../models/gateway.js');

/**
 * The gateway row of every acquirer PayFlow ships, inserted when missing (ensureDefaultGateways,
 * called at boot). Later edits made through the panel are never overwritten. PayFlow ships ONE
 * real acquirer, Razorpay in test mode; the owner onboards others (docs/ACQUIRERS.md).
 *
 * `fees` are ESTIMATES used by routing to rank gateways by cost (percentBps = basis points of the
 * amount, fixed = minor units; null = method not offered). The fee actually charged is the one
 * Razorpay reports on the captured payment (`fee`, tax included) - that is what the ledger,
 * settlements and reconciliation use. Razorpay's standard domestic rate is 2 % + 18 % GST on
 * the fee = 236 bps.
 */
const DEFAULT_GATEWAYS = Object.freeze([
	{
		code: GatewayCode.RAZORPAY,
		name: 'Razorpay',
		description: 'Razorpay (test mode): cards, UPI, netbanking and wallets through Razorpay Checkout',
		enabled: true,
		priority: 1,
		supportedMethods: ['card', 'upi', 'netbanking', 'wallet'],
		supportedCurrencies: ['INR'],
		fees: {
			card: { percentBps: 236, fixed: 0 },
			upi: { percentBps: 236, fixed: 0 },
			netbanking: { percentBps: 236, fixed: 0 },
			wallet: { percentBps: 236, fixed: 0 },
		},
		limits: { minAmount: 100, maxAmount: 50000000 },
	},
]);

/**
 * Inserts the default gateway documents that are missing. Idempotent; called at every boot, by
 * the seed script and by the test factories.
 * @returns {Promise<number>} number of gateways inserted
 */
async function ensureDefaultGateways() {
	const existing = await Gateway.find({ code: { $in: DEFAULT_GATEWAYS.map((gateway) => gateway.code) } })
		.select('code')
		.lean();
	const present = new Set(existing.map((gateway) => gateway.code));
	const missing = DEFAULT_GATEWAYS.filter((gateway) => !present.has(gateway.code));
	if (missing.length === 0) return 0;
	try {
		await Gateway.insertMany(
			missing.map((gateway) => ({ ...gateway })),
			{ ordered: false }
		);
	} catch (error) {
		// Another instance booting at the same time inserted some of them.
		if (error?.code !== 11000 && !Array.isArray(error?.writeErrors)) throw error;
	}
	return missing.length;
}

/**
 * Lean reads do not apply schema defaults: a row stored before `credentialsOnly` existed has no
 * such key. Gateways are always returned with the boolean (docs/CONTRACT.md 4, Gateway).
 * @param {object|null} gateway lean gateway (changed in place)
 * @returns {object|null} the same object
 */
function withGatewayDefaults(gateway) {
	if (gateway) gateway.credentialsOnly = gateway.credentialsOnly === true;
	return gateway;
}

/** @returns {Promise<object|null>} lean gateway */
async function findGatewayByCode(code, options = {}) {
	return withGatewayDefaults(
		await Gateway.findOne({ code })
			.session(options.session ?? null)
			.lean()
			.exec()
	);
}

/**
 * @param {{ enabledOnly?: boolean }} [filter]
 * @returns {Promise<object[]>} lean gateways ordered by priority
 */
async function listGateways(filter = {}) {
	const query = filter.enabledOnly ? { enabled: true } : {};
	return (await Gateway.find(query).sort({ priority: 1, code: 1 }).lean().exec()).map(withGatewayDefaults);
}

module.exports = { DEFAULT_GATEWAYS, ensureDefaultGateways, findGatewayByCode, listGateways, withGatewayDefaults };
