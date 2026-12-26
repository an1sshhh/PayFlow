const config = require('../config.js');
const ApiError = require('../core/ApiError.js');
const ApiKey = require('../database/models/apiKey.js');
const Merchant = require('../database/models/merchant.js');
const AppLogger = require('../shared/loggers/AppLogger.js');
const { hashApiKey, looksLikeApiKey } = require('../shared/utils/crypto.js');
const { openMerchantSecret, sealMerchantSecret } = require('../shared/utils/merchantSecretBox.js');
const { ErrorCodes } = require('../types/errorCodes.js');
const { ActorType, ApiKeyStatus, MerchantStatus } = require('../types/roles.js');
const { StepStatus } = require('../types/stepStatus.js');

const MERCHANT_ID_HEADER = 'x-merchant-id';
const MERCHANT_SECRET_HEADER = 'x-merchant-secret';
// One answer for every wrong credential (bad or unknown secret, MID mismatch, unknown merchant,
// revoked or expired secret), so a caller cannot probe which part was wrong.
const INVALID_CREDENTIALS_MESSAGE = 'The merchant credentials are invalid';

function headerValue(req, name) {
	const value = req.get(name);
	return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/**
 * Reads the merchant credentials: the MID from `X-Merchant-Id` and the secret from
 * `X-Merchant-Secret`. `X-API-Key` and `Authorization: Bearer pf_sk_...` are not read.
 *
 * @returns {{ merchantId: string, secret: string } | null} null when either header is missing
 */
function extractMerchantCredentials(req) {
	const merchantId = headerValue(req, MERCHANT_ID_HEADER);
	const secret = headerValue(req, MERCHANT_SECRET_HEADER);
	if (!merchantId || !secret) return null;
	return { merchantId, secret };
}

function reject(req, error) {
	AppLogger.warn(
		{
			step: StepStatus.API_KEY_AUTH_FAILED,
			reqId: req.requestId,
			apiEndPoint: `${req.method} ${req.originalUrl.split('?')[0]}`,
		},
		{ code: error.code, ip: req.ip }
	);
	return error;
}

const invalidCredentials = (req) =>
	reject(req, ApiError.unauthorized(INVALID_CREDENTIALS_MESSAGE, ErrorCodes.INVALID_CREDENTIALS));

function hasReadableCopy(apiKey) {
	if (!apiKey.sealedSecret) return false;
	try {
		openMerchantSecret(apiKey.merchantId, apiKey.sealedSecret);
		return true;
	} catch {
		return false;
	}
}

/**
 * Stores the encrypted copy of a secret that has none (issued before copies existed) or whose copy
 * cannot be opened (GATEWAY_CREDENTIALS_KEY changed), so staff can view it. Called only after a
 * successful authentication, never awaited, never throws. The filter replaces exactly the copy
 * that was read.
 */
async function captureSecret(req, apiKey, secret) {
	try {
		await ApiKey.updateOne(
			apiKey.sealedSecret
				? { _id: apiKey._id, 'sealedSecret.iv': apiKey.sealedSecret.iv }
				: { _id: apiKey._id, sealedSecret: null },
			{ $set: { sealedSecret: sealMerchantSecret(apiKey.merchantId, secret) } }
		).exec();
	} catch (error) {
		AppLogger.warn(
			{ step: StepStatus.MERCHANT_SECRET_NOT_STORED, reqId: req.requestId, merchantId: apiKey.merchantId },
			{ message: 'the encrypted copy of the merchant secret could not be stored', apiKeyId: apiKey._id, error }
		);
	}
}

/**
 * Authentication of the merchant-facing server API (`/api/v1`): `X-Merchant-Id` (the MID) and
 * `X-Merchant-Secret` (the merchant secret, `pf_sk_...`).
 *
 * Check order: (1) both headers present, (2) secret format, (3) key looked up by its SHA-256,
 * (4) key ACTIVE and not expired, (5) key.merchantId === X-Merchant-Id, (6) merchant exists,
 * (7) merchant ACTIVE. Then it attaches the caller to the request:
 *
 *   req.merchant   = the merchant (lean document)
 *   req.merchantId = merchant id - the scope of everything the request may touch
 *   req.apiKey     = { id, merchantId, name, prefix }
 *   req.actor      = { type: 'api_key', id: <api key id> }
 *
 * Errors: 401 UNAUTHENTICATED (a header is missing), 401 INVALID_CREDENTIALS (steps 2-6, one
 * message), 403 MERCHANT_SUSPENDED.
 */
async function validateMerchant(req, res, next) {
	try {
		const credentials = extractMerchantCredentials(req);
		if (!credentials) {
			throw reject(
				req,
				ApiError.unauthorized(
					'Merchant credentials are required (X-Merchant-Id and X-Merchant-Secret headers)',
					ErrorCodes.UNAUTHENTICATED
				)
			);
		}
		if (!looksLikeApiKey(credentials.secret)) throw invalidCredentials(req);

		const apiKey = await ApiKey.findOne({ keyHash: hashApiKey(credentials.secret) })
			.select('+sealedSecret')
			.lean()
			.exec();
		if (!apiKey) throw invalidCredentials(req);
		const now = Date.now();
		if (apiKey.status !== ApiKeyStatus.ACTIVE) throw invalidCredentials(req);
		if (apiKey.expiresAt && new Date(apiKey.expiresAt).getTime() <= now) throw invalidCredentials(req);
		if (apiKey.merchantId !== credentials.merchantId) throw invalidCredentials(req);

		const merchant = await Merchant.findById(apiKey.merchantId).lean().exec();
		if (!merchant) throw invalidCredentials(req);
		if (merchant.status !== MerchantStatus.ACTIVE) {
			throw reject(req, ApiError.forbidden('The merchant account is suspended', ErrorCodes.MERCHANT_SUSPENDED));
		}

		req.merchant = merchant;
		req.merchantId = merchant._id;
		req.apiKey = { id: apiKey._id, merchantId: apiKey.merchantId, name: apiKey.name, prefix: apiKey.prefix };
		req.actor = { type: ActorType.API_KEY, id: apiKey._id };

		// "Last used" is informational: stamped at most once a minute and never awaited.
		const lastUsedAt = apiKey.lastUsedAt ? new Date(apiKey.lastUsedAt).getTime() : 0;
		if (now - lastUsedAt > config.apiKeys.lastUsedThrottleMs) {
			ApiKey.updateOne({ _id: apiKey._id }, { $set: { lastUsedAt: new Date(now) } })
				.exec()
				.catch(() => undefined);
		}

		if (!hasReadableCopy(apiKey)) captureSecret(req, apiKey, credentials.secret);

		return next();
	} catch (error) {
		return next(error);
	}
}

module.exports = { validateMerchant, extractMerchantCredentials };
