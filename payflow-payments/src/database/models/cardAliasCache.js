const mongoose = require('mongoose');

/**
 * VAC (Visa Alias Card) cache collection.
 *
 * Caches the raw JWE response JWT returned by the Juspay VAC API, keyed by
 * card_alias (scoped per merchant). When an intent/capture carries
 * card_token.flag=true with a card_alias, the service checks this cache
 * first and only falls back to the Juspay round-trip on a miss, then
 * persists the freshly fetched JWT here.
 *
 * The JWT is stored as-is (already encrypted by Juspay with our public key)
 * and is decrypted/verified with the merchant's VAC keys on a cache hit.
 *
 * Cache expiry is determined per-merchant:
 * - Default: 30 minutes (1800 seconds)
 * - If the merchant has a non-zero `Save Card Exp` value in the merchant DB,
 *   that value (in SECONDS) is used as the TTL instead.
 *
 * Physical deletion is handled by MongoDB's TTL monitor via a per-document
 * TTL index on `expires_at` (expireAfterSeconds: 0 → delete exactly when the
 * stored timestamp passes). The monitor scans every ~60s, so actual deletion
 * lands within ~1 minute after expiry. The service additionally purges
 * expired records lazily on cache hit.
 */
const cardAliasCacheSchema = new mongoose.Schema(
	{
		card_alias: { type: String, required: true },
		mid: { type: String },
		trans_id: { type: String },
		response_jwt: { type: String, required: true },
		expires_at: { type: Date, required: true },
	},
	{ timestamps: true }
);

// Primary lookup: cache-first check by alias scoped to the merchant.
cardAliasCacheSchema.index({ card_alias: 1, mid: 1 });

// Per-document TTL index: MongoDB deletes each record when its own
// `expires_at` timestamp passes (expireAfterSeconds: 0). This makes the
// merchant's "Save Card Exp" setting control real physical deletion.
cardAliasCacheSchema.index({ expires_at: 1 }, { expireAfterSeconds: 0 });

const CardAliasCache = mongoose.model('card_alias_cache', cardAliasCacheSchema);

// syncIndexes on startup: drops the legacy fixed 30-minute TTL index
// (`createdAt_1`) that predates per-merchant expiry, and creates the
// expires_at TTL above. Without this, records with Save Card Exp > 30 min
// would be deleted early by the stale index.
CardAliasCache.syncIndexes().catch((err) => {
	console.error('[cardAliasCache] syncIndexes failed:', err.message);
});

module.exports = CardAliasCache;
