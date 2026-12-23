const crypto = require('crypto');

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const ID_RANDOM_LENGTH = 22;

/**
 * Prefix of every id kind. Ids look like `pay_9Xk2LmN8pQrStUvWxYz012`: prefix + `_` + 22 base62
 * characters (~131 bits of randomness). They are the `_id` of the document and are exposed as `id`.
 */
const ID_PREFIX = Object.freeze({
	merchant: 'mer',
	merchantSettings: 'mset',
	merchantRiskSettings: 'mrs',
	user: 'usr',
	apiKey: 'key',
	gateway: 'gw',
	gatewayMetric: 'gwm',
	gatewayDowntime: 'gwd',
	merchantGatewayCredential: 'mgc',
	routingRule: 'rule',
	statusCode: 'sc',
	gatewayStatusMapping: 'gsm',
	gatewayServices: 'gsv',
	paymentMethod: 'pm',
	binRange: 'bin',
	payment: 'pay',
	paymentAttempt: 'att',
	paymentEvent: 'pev',
	refund: 'ref',
	chargeback: 'cbk',
	idempotencyKey: 'idem',
	webhookEndpoint: 'whe',
	webhookDelivery: 'whd',
	inboundGatewayEvent: 'ige',
	ledgerAccount: 'acc',
	ledgerTransaction: 'ltx',
	gatewayTransaction: 'gtx',
	settlement: 'stl',
	settlementItem: 'sti',
	reconciliationReport: 'rec',
	reconciliationDiscrepancy: 'dsc',
	job: 'job',
	activityLog: 'act',
	event: 'evt',
	request: 'req',
	worker: 'wrk',
	lockOwner: 'lko',
});

/**
 * Cryptographically random base62 string (uniform: bytes >= 248 are rejected, 248 = 62 * 4).
 * @param {number} length
 * @returns {string}
 */
function randomString(length) {
	let output = '';
	while (output.length < length) {
		const bytes = crypto.randomBytes(length - output.length + 8);
		for (let i = 0; i < bytes.length && output.length < length; i++) {
			if (bytes[i] < 248) output += BASE62[bytes[i] % 62];
		}
	}
	return output;
}

/** @param {number} length @returns {string} random decimal digits */
function randomDigits(length) {
	let output = '';
	while (output.length < length) {
		const bytes = crypto.randomBytes(length - output.length + 8);
		for (let i = 0; i < bytes.length && output.length < length; i++) {
			if (bytes[i] < 250) output += String(bytes[i] % 10);
		}
	}
	return output;
}

/**
 * @param {keyof typeof ID_PREFIX} kind
 * @returns {string} new prefixed id, e.g. newId('payment') -> "pay_9Xk2LmN8pQrStUvWxYz012"
 */
function newId(kind) {
	const prefix = ID_PREFIX[kind];
	if (!prefix) throw new Error(`newId: unknown id kind "${kind}"`);
	return `${prefix}_${randomString(ID_RANDOM_LENGTH)}`;
}

/** Mongoose `default` factory: `_id: { type: String, default: idDefault('payment') }`. */
function idDefault(kind) {
	if (!ID_PREFIX[kind]) throw new Error(`idDefault: unknown id kind "${kind}"`);
	return () => newId(kind);
}

/** @returns {boolean} true when `id` is a well formed id of the given kind */
function hasPrefix(id, kind) {
	const prefix = ID_PREFIX[kind];
	return (
		typeof id === 'string' &&
		Boolean(prefix) &&
		id.startsWith(`${prefix}_`) &&
		/^[0-9A-Za-z]+$/.test(id.slice(prefix.length + 1))
	);
}

module.exports = { ID_PREFIX, newId, idDefault, hasPrefix, randomString, randomDigits };
