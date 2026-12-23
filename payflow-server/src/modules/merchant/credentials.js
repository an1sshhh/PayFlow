const config = require('../../config.js');
const { findMerchantById } = require('../../database/dbo/merchantDBO.js');
const { withTransaction } = require('../../database/index.js');
const ApiKey = require('../../database/models/apiKey.js');
const { recordActivity } = require('../../shared/utils/activity.js');
const { describeApiKey, generateApiKey, looksLikeApiKey } = require('../../shared/utils/crypto.js');
const { ok, fail } = require('../../shared/utils/serviceResult.js');
const { ActivityActions, ActivityResourceTypes } = require('../../types/activityActions.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');
const { ErrorCodes } = require('../../types/errorCodes.js');
const { ApiKeyStatus } = require('../../types/roles.js');

/**
 * Merchant credentials: the MID (the merchant's id) and its one secret (an ApiKey record named
 * "Merchant secret"). The merchant server API authenticates with both, in `X-Merchant-Id` and
 * `X-Merchant-Secret` (middleware/apiKeyAuth.js).
 *
 * One active secret per merchant: issuing a secret revokes the active one in the same
 * transaction, and the unique partial index `{ merchantId }` where `status: ACTIVE` (models/apiKey.js)
 * makes the database refuse a second active key, so concurrent regenerations serialise (write
 * conflict -> the transaction re-runs and revokes the winner's key) instead of both committing.
 */

const SECRET_NAME = 'Merchant secret';
// Concurrent regenerations of one merchant collide on its active key (write conflict) and are
// re-run until the other transaction has committed.
const REGENERATE_CONFLICT_RETRY_MS = 10000;

function merchantNotFound(merchantId) {
	return fail(HttpStatus.NOT_FOUND, 'Merchant not found', ErrorCodes.MERCHANT_NOT_FOUND, {
		resource: 'Merchant',
		id: merchantId,
	});
}

/** The stored key without its hash, as a plain object. */
function toPublicKey(apiKey) {
	const plain = typeof apiKey.toObject === 'function' ? apiKey.toObject() : { ...apiKey };
	delete plain.keyHash;
	return plain;
}

/**
 * Revokes the merchant's active secret (if any) and creates a new one. Runs in the caller's
 * transaction when `session` is given (provisionMerchant, regenerateCredentials), otherwise in
 * its own.
 *
 * @param {string} merchantId
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @param {{ session?: import('mongoose').ClientSession, fixedSecret?: string|null }} [options]
 *        fixedSecret: a known `pf_sk_...` value (seed / local development only); refused in production
 * @returns {Promise<{ apiKey: object, secret: string }>} the stored key (no hash) and the plain secret
 */
async function issueMerchantSecret(merchantId, ctx, { session, fixedSecret } = {}) {
	if (fixedSecret !== undefined && fixedSecret !== null) {
		if (config.isProd) throw new Error('A fixed merchant secret is refused in production');
		if (!looksLikeApiKey(fixedSecret)) throw new Error('A fixed merchant secret must look like pf_sk_<20-80 base62>');
	}
	const generated = fixedSecret ? describeApiKey(fixedSecret) : generateApiKey();
	const actorId = ctx?.actor?.id ?? null;

	return withTransaction(
		async (txSession) => {
			const now = new Date();
			await ApiKey.updateMany(
				{ merchantId, status: ApiKeyStatus.ACTIVE },
				{ $set: { status: ApiKeyStatus.REVOKED, revokedAt: now, revokedBy: actorId } },
				{ session: txSession }
			).exec();

			const [apiKey] = await ApiKey.create(
				[
					{
						merchantId,
						name: SECRET_NAME,
						keyHash: generated.keyHash,
						prefix: generated.prefix,
						last4: generated.last4,
						createdBy: actorId,
					},
				],
				{ session: txSession }
			);
			return { apiKey: toPublicKey(apiKey), secret: generated.secret };
		},
		{ session }
	);
}

/**
 * GET /core/merchants/:merchantId/credentials (staff) - the MID and what identifies the secret.
 * The secret itself is never returned here.
 *
 * @param {string} merchantId
 * @returns {Promise<object>} ServiceResult, data `{ mid, prefix, last4, createdAt, lastUsedAt }`
 *          (prefix ... null when the merchant has no active secret). Failure: 404 MERCHANT_NOT_FOUND.
 */
async function getCredentials(merchantId) {
	const merchant = await findMerchantById(merchantId);
	if (!merchant) return merchantNotFound(merchantId);

	const active = await ApiKey.findOne({ merchantId, status: ApiKeyStatus.ACTIVE })
		.sort({ createdAt: -1 })
		.lean()
		.exec();
	return ok({
		mid: merchant._id,
		prefix: active?.prefix ?? null,
		last4: active?.last4 ?? null,
		createdAt: active?.createdAt ?? null,
		lastUsedAt: active?.lastUsedAt ?? null,
	});
}

/**
 * POST /core/merchants/:merchantId/credentials/regenerate (staff) - a new secret; the old one
 * stops working at once (no grace period). The plain secret is part of this response only.
 *
 * @param {string} merchantId
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} ServiceResult, data `{ mid, secret, prefix, last4, createdAt }`.
 *          Failure: 404 MERCHANT_NOT_FOUND.
 */
async function regenerateCredentials(merchantId, ctx) {
	const merchant = await findMerchantById(merchantId);
	if (!merchant) return merchantNotFound(merchantId);

	const { apiKey, secret } = await withTransaction(
		async (session) => {
			const previous = await ApiKey.find({ merchantId, status: ApiKeyStatus.ACTIVE })
				.session(session)
				.select('_id prefix last4')
				.lean()
				.exec();
			const issued = await issueMerchantSecret(merchantId, ctx, { session });

			await recordActivity({
				ctx,
				session,
				action: ActivityActions.MERCHANT_CREDENTIALS_REGENERATED,
				resourceType: ActivityResourceTypes.MERCHANT,
				resourceId: merchantId,
				merchantId,
				description: `Merchant secret of "${merchant.name}" regenerated`,
				changes: {
					before: previous.length ? { prefix: previous[0].prefix, last4: previous[0].last4 } : null,
					after: { prefix: issued.apiKey.prefix, last4: issued.apiKey.last4 },
				},
				metadata: { apiKeyId: issued.apiKey._id, revokedKeyIds: previous.map((key) => key._id) },
			});
			return issued;
		},
		{ maxRetryTimeMS: REGENERATE_CONFLICT_RETRY_MS }
	);

	return ok(
		{ mid: merchantId, secret, prefix: apiKey.prefix, last4: apiKey.last4, createdAt: apiKey.createdAt },
		'Merchant secret regenerated. Copy it now: it will not be shown again.'
	);
}

module.exports = { issueMerchantSecret, getCredentials, regenerateCredentials };
