const { accountFingerprint } = require('./accountFingerprint.js');
const { GatewayFactory } = require('./GatewayFactory.js');
const credentialDBO = require('../../../database/dbo/merchantGatewayCredentialDBO.js');
const { credentialAad, open } = require('../../../shared/utils/secretBox.js');
const { GatewayCredentialStatus } = require('../../../types/gatewayCredentialStatus.js');
const { onCredentialsChanged } = require('../../merchant/acquirers.js');

/**
 * The client of ONE merchant's own account with an acquirer (docs/ACQUIRERS.md 3.1). Every
 * merchant-scoped acquirer call - authorize, capture, void, refund, status reads, the hosted
 * checkout, transaction sync - goes through here; nothing falls back to another merchant's
 * credentials or to the platform keys.
 *
 *   const resolution = await resolveMerchantClient('razorpay', payment.merchantId);
 *   if (!resolution.ok) ... // resolution.reason / resolution.message (no secret)
 *   await resolution.client.capture(reqId, { ... });
 *   resolution.account      // { credentialId, fingerprint } - non-secret, kept on the payment
 *
 * Resolution: the registered client for the code, the merchant's acquirer entry, which must be
 * ACTIVE and verified (`verifiedAt` set, like routing requires), its sealed secrets opened HERE
 * (the only place that decrypts them for calls), then `client.withCredentials(values, account)`.
 * A client without merchant accounts answers with its shared instance (IGatewayClient default).
 *
 * Cache: one resolved client per (merchant, gateway), dropped when the acquirer list of that
 * merchant changes in this process (acquirers.onCredentialsChanged, fired after commit) and in
 * any case after MERCHANT_CLIENT_TTL_MS (the safety net for other processes), or when another
 * client was registered for the gateway since (GatewayFactory.register). Failed resolutions
 * are not cached. Cached values are client instances whose secrets are not enumerable; the cache
 * itself is module-private and never serialized or logged.
 */

const MERCHANT_CLIENT_TTL_MS = 60 * 1000;

/** Why a merchant has no usable client for a gateway. */
const UnavailableReason = Object.freeze({
	NO_CLIENT: 'NO_CLIENT', // no client registered for the code
	NO_MERCHANT: 'NO_MERCHANT', // the call did not say which merchant it is for
	NO_ENTRY: 'NO_ENTRY', // the merchant has no acquirer entry for the gateway
	DISABLED: 'DISABLED', // the entry is DISABLED
	NOT_VERIFIED: 'NOT_VERIFIED', // the entry's credentials were never verified
	UNREADABLE: 'UNREADABLE', // the sealed secrets do not open (e.g. another master key)
	REFUSED: 'REFUSED', // the client refuses these credentials (e.g. a live key in test mode)
});

const DETAIL = Object.freeze({
	[UnavailableReason.NO_CLIENT]: 'no client is registered for this gateway',
	[UnavailableReason.NO_MERCHANT]: 'the call names no merchant',
	[UnavailableReason.NO_ENTRY]: 'the merchant has no acquirer entry for it',
	[UnavailableReason.DISABLED]: "the merchant's acquirer entry is disabled",
	[UnavailableReason.NOT_VERIFIED]: "the merchant's credentials are not verified",
	[UnavailableReason.UNREADABLE]: "the merchant's stored credentials cannot be read; they must be entered again",
	[UnavailableReason.REFUSED]: "the merchant's credentials are refused",
});

/** key -> { promise, expiresAt, generation } */
const cache = new Map();
/** key -> generation, bumped on every invalidation (an in-flight resolution does not repopulate) */
const generations = new Map();

const normalizeCode = (gatewayCode) =>
	String(gatewayCode ?? '')
		.trim()
		.toLowerCase();
const keyOf = (merchantId, gatewayCode) => `${merchantId}|${normalizeCode(gatewayCode)}`;

/** @private */
function unavailable(gatewayCode, reason, detail) {
	return {
		ok: false,
		reason,
		message: `No usable ${normalizeCode(gatewayCode) || 'gateway'} credentials for this merchant: ${detail ?? DETAIL[reason]}`,
	};
}

/** @private one uncached resolution */
async function build(gatewayCode, merchantId, shared) {
	const code = normalizeCode(gatewayCode);
	const record = await credentialDBO.findOne(merchantId, code, { withSecret: true });
	if (!record) return unavailable(code, UnavailableReason.NO_ENTRY);
	if (record.status !== GatewayCredentialStatus.ACTIVE) return unavailable(code, UnavailableReason.DISABLED);
	if (record.verifiedAt == null) return unavailable(code, UnavailableReason.NOT_VERIFIED);

	let secrets;
	try {
		secrets = open(record.secret, credentialAad(merchantId, record.gatewayCode));
	} catch {
		return unavailable(code, UnavailableReason.UNREADABLE);
	}
	const publicValues = { ...(record.publicValues ?? {}) };
	const account = Object.freeze({
		credentialId: record._id,
		fingerprint: accountFingerprint(
			code,
			code === 'razorpay' ? { keyId: publicValues.mid ?? publicValues.keyId } : publicValues
		),
	});
	const client = shared.withCredentials({ ...publicValues, ...secrets }, { merchantId, ...account });
	secrets = null;
	if (!client || client.isConfigured() === false) {
		return unavailable(code, UnavailableReason.REFUSED, client?.configurationStatus()?.status ?? undefined);
	}
	return { ok: true, client, account };
}

/**
 * @param {string} gatewayCode
 * @param {string} merchantId
 * @returns {Promise<{ ok: true, client: import('./IGatewayClient'), account: { credentialId: string, fingerprint: string } }
 *          | { ok: false, reason: string, message: string }>} never throws for missing / unusable
 *          credentials; message never contains a secret
 */
async function resolveMerchantClient(gatewayCode, merchantId) {
	const code = normalizeCode(gatewayCode);
	if (!code || !GatewayFactory.has(code)) return unavailable(code, UnavailableReason.NO_CLIENT);
	if (typeof merchantId !== 'string' || merchantId === '') return unavailable(code, UnavailableReason.NO_MERCHANT);

	const key = keyOf(merchantId, code);
	const now = Date.now();
	const shared = GatewayFactory.getClient(code);
	const cached = cache.get(key);
	// An entry built from another registered client (it was replaced: tests, the seed) is stale too.
	if (cached && cached.expiresAt > now && cached.shared === shared) {
		const resolution = await cached.promise;
		if (resolution.ok) return resolution;
	}

	const generation = generations.get(key) ?? 0;
	const promise = build(code, merchantId, shared);
	cache.set(key, { promise, expiresAt: now + MERCHANT_CLIENT_TTL_MS, generation, shared });
	let resolution;
	try {
		resolution = await promise;
	} catch (error) {
		if (cache.get(key)?.promise === promise) cache.delete(key);
		throw error;
	}
	// Failures are not kept; a change that happened while resolving wins over this result.
	const current = cache.get(key);
	if (current?.promise === promise && (!resolution.ok || (generations.get(key) ?? 0) !== generation)) {
		cache.delete(key);
	}
	return resolution;
}

/**
 * Drops the cached client of (merchant, gateway); without a gateway, every client of the merchant.
 * @param {string} merchantId
 * @param {string} [gatewayCode]
 */
function invalidateMerchantClient(merchantId, gatewayCode) {
	const keys = gatewayCode
		? [keyOf(merchantId, gatewayCode)]
		: [...new Set([...cache.keys(), ...generations.keys()])].filter((key) => key.startsWith(`${merchantId}|`));
	for (const key of keys) {
		generations.set(key, (generations.get(key) ?? 0) + 1);
		cache.delete(key);
	}
}

/** Drops every cached client (tests, or after a master key change). */
function clearMerchantClients() {
	for (const key of cache.keys()) generations.set(key, (generations.get(key) ?? 0) + 1);
	cache.clear();
}

/** @returns {number} cached (merchant, gateway) clients (tests / diagnostics; no values) */
function cachedMerchantClientCount() {
	return cache.size;
}

/**
 * The merchants whose ACTIVE, verified credentials for a gateway can be used for platform-level
 * work (health probe, transaction sync), most recently verified first.
 * @param {string} gatewayCode
 * @returns {Promise<string[]>} merchant ids
 */
async function listUsableMerchants(gatewayCode) {
	const records = await credentialDBO.listActiveByGateway(gatewayCode);
	return records.filter((record) => record.verifiedAt != null).map((record) => record.merchantId);
}

onCredentialsChanged(({ merchantId, gatewayCode }) => invalidateMerchantClient(merchantId, gatewayCode));

module.exports = {
	MERCHANT_CLIENT_TTL_MS,
	UnavailableReason,
	resolveMerchantClient,
	invalidateMerchantClient,
	clearMerchantClients,
	cachedMerchantClientCount,
	accountFingerprint,
	listUsableMerchants,
};
