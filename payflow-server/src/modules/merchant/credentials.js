const config = require('../../config.js');
const { findMerchantById } = require('../../database/dbo/merchantDBO.js');
const { withTransaction } = require('../../database/index.js');
const ApiKey = require('../../database/models/apiKey.js');
const AppLogger = require('../../shared/loggers/AppLogger.js');
const { recordActivity } = require('../../shared/utils/activity.js');
const { describeApiKey, generateApiKey, looksLikeApiKey } = require('../../shared/utils/crypto.js');
const { openMerchantSecret, sealMerchantSecret } = require('../../shared/utils/merchantSecretBox.js');
const { ok, fail } = require('../../shared/utils/serviceResult.js');
const { ActivityActions, ActivityResourceTypes } = require('../../types/activityActions.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');
const { ErrorCodes } = require('../../types/errorCodes.js');
const { ApiKeyStatus } = require('../../types/roles.js');
const { StepStatus } = require('../../types/stepStatus.js');

/**
 * Merchant credentials: the MID (the merchant's id) and its one secret (an ApiKey record named
 * "Merchant secret"). The merchant server API authenticates with both, in `X-Merchant-Id` and
 * `X-Merchant-Secret` (middleware/apiKeyAuth.js).
 *
 * The secret is issued once, when the merchant is created. It is stored as a hash (authentication)
 * and as an encrypted copy (`sealedSecret`) that staff can view. A secret issued before the copy
 * existed has none until the merchant next authenticates with it: apiKeyAuth.js stores it then. It
 * also replaces a copy that can no longer be opened.
 */

const SECRET_NAME = 'Merchant secret';

function merchantNotFound(merchantId) {
	return fail(HttpStatus.NOT_FOUND, 'Merchant not found', ErrorCodes.MERCHANT_NOT_FOUND, {
		resource: 'Merchant',
		id: merchantId,
	});
}

/**
 * Creates the secret of a new merchant, inside the transaction that creates the merchant. The
 * unique partial index of models/apiKey.js refuses a second active one.
 *
 * @param {string} merchantId
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @param {{ session: import('mongoose').ClientSession, fixedSecret?: string|null }} options
 *        fixedSecret: a known `pf_sk_...` value (local development only); refused in production
 * @returns {Promise<string>} the plain secret
 */
async function issueMerchantSecret(merchantId, ctx, { session, fixedSecret }) {
	if (fixedSecret !== undefined && fixedSecret !== null) {
		if (config.isProd) throw new Error('A fixed merchant secret is refused in production');
		if (!looksLikeApiKey(fixedSecret)) throw new Error('A fixed merchant secret must look like pf_sk_<20-80 base62>');
	}
	const { secret, keyHash, prefix, last4 } = fixedSecret ? describeApiKey(fixedSecret) : generateApiKey();

	await ApiKey.create(
		[
			{
				merchantId,
				name: SECRET_NAME,
				keyHash,
				sealedSecret: sealMerchantSecret(merchantId, secret),
				prefix,
				last4,
				createdBy: ctx?.actor?.id ?? null,
			},
		],
		{ session }
	);
	return secret;
}

/** The merchant's active key with its encrypted copy, or null. */
function findActiveKey(merchantId) {
	return ApiKey.findOne({ merchantId, status: ApiKeyStatus.ACTIVE }).select('+sealedSecret').lean().exec();
}

/**
 * The plain secret of a key; null when no copy is stored yet or the copy cannot be opened (another
 * GATEWAY_CREDENTIALS_KEY, damaged data), which is logged.
 */
function readSecret(apiKey) {
	if (!apiKey?.sealedSecret) return null;
	try {
		return openMerchantSecret(apiKey.merchantId, apiKey.sealedSecret);
	} catch {
		AppLogger.warn(
			{ step: StepStatus.MERCHANT_SECRET_UNREADABLE, merchantId: apiKey.merchantId },
			{ message: 'the stored copy of the merchant secret could not be decrypted', apiKeyId: apiKey._id }
		);
		return null;
	}
}

/**
 * GET /core/merchants/:merchantId/credentials (staff) - the MID and whether the secret can be
 * viewed. Nothing of the secret itself is returned here.
 *
 * @param {string} merchantId
 * @returns {Promise<object>} ServiceResult, data `{ mid, secretAvailable, createdAt, lastUsedAt }`
 *          (dates null when the merchant has no active secret). Failure: 404 MERCHANT_NOT_FOUND.
 */
async function getCredentials(merchantId) {
	const merchant = await findMerchantById(merchantId);
	if (!merchant) return merchantNotFound(merchantId);

	const active = await findActiveKey(merchantId);
	return ok({
		mid: merchant._id,
		secretAvailable: readSecret(active) !== null,
		createdAt: active?.createdAt ?? null,
		lastUsedAt: active?.lastUsedAt ?? null,
	});
}

/**
 * POST /core/merchants/:merchantId/credentials/reveal (staff) - the plain secret. Every view is
 * written to the activity log first; when that fails, the secret is not returned.
 *
 * @param {string} merchantId
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} ServiceResult, data `{ secret }`. Failures: 404 MERCHANT_NOT_FOUND,
 *          404 MERCHANT_SECRET_UNAVAILABLE (no readable stored copy).
 */
async function revealSecret(merchantId, ctx) {
	const merchant = await findMerchantById(merchantId);
	if (!merchant) return merchantNotFound(merchantId);

	const active = await findActiveKey(merchantId);
	const secret = readSecret(active);
	if (secret === null) {
		return fail(
			HttpStatus.NOT_FOUND,
			active
				? 'The secret is not available yet. It can be shown after the merchant next calls the merchant API with it.'
				: 'The merchant has no active secret',
			ErrorCodes.MERCHANT_SECRET_UNAVAILABLE
		);
	}

	// In a transaction, recordActivity throws instead of swallowing a failed write.
	await withTransaction((session) =>
		recordActivity({
			ctx,
			session,
			action: ActivityActions.MERCHANT_SECRET_VIEWED,
			resourceType: ActivityResourceTypes.MERCHANT,
			resourceId: merchantId,
			merchantId,
			description: `Merchant secret of "${merchant.name}" viewed`,
			metadata: { apiKeyId: active._id },
		})
	);
	return ok({ secret });
}

module.exports = { issueMerchantSecret, getCredentials, revealSecret };
