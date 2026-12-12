const config = require('../config.js');
const ApiError = require('../core/ApiError.js');
const ApiKey = require('../database/models/apiKey.js');
const Merchant = require('../database/models/merchant.js');
const AppLogger = require('../shared/loggers/AppLogger.js');
const { hashApiKey, looksLikeApiKey } = require('../shared/utils/crypto.js');
const { ErrorCodes } = require('../types/errorCodes.js');
const { ActorType, ApiKeyStatus, MerchantStatus } = require('../types/roles.js');
const { StepStatus } = require('../types/stepStatus.js');

const API_KEY_HEADER = 'x-api-key';

/** Reads the key from `X-API-Key`, or from `Authorization: Bearer pf_sk_...`. */
function extractApiKey(req) {
	const header = req.get(API_KEY_HEADER);
	if (typeof header === 'string' && header.trim() !== '') return header.trim();
	const authorization = req.get('authorization');
	if (typeof authorization === 'string' && authorization.startsWith('Bearer ')) {
		const token = authorization.slice(7).trim();
		if (token.startsWith('pf_sk_')) return token;
	}
	return null;
}

function reject(req, error) {
	AppLogger.warn(
		{ step: StepStatus.API_KEY_AUTH_FAILED, reqId: req.requestId, apiEndPoint: `${req.method} ${req.originalUrl}` },
		{ code: error.code, ip: req.ip }
	);
	return error;
}

/**
 * Authentication of the merchant-facing server API (`/api/v1`).
 *
 * Looks the key up by its SHA-256, rejects unknown, revoked and expired keys and suspended
 * merchants, then attaches the caller to the request:
 *
 *   req.merchant   = the merchant (lean document)
 *   req.merchantId = merchant id - the scope of everything the request may touch
 *   req.apiKey     = { id, merchantId, name, prefix }
 *   req.actor      = { type: 'api_key', id: <api key id> }
 *
 * Errors: 401 UNAUTHENTICATED (no key), 401 INVALID_API_KEY, 401 API_KEY_REVOKED,
 * 401 API_KEY_EXPIRED, 403 MERCHANT_SUSPENDED.
 */
async function validateMerchant(req, res, next) {
	try {
		const secret = extractApiKey(req);
		if (!secret) {
			throw reject(req, ApiError.unauthorized('An API key is required (X-API-Key header)', ErrorCodes.UNAUTHENTICATED));
		}
		if (!looksLikeApiKey(secret)) {
			throw reject(req, ApiError.unauthorized('The API key is invalid', ErrorCodes.INVALID_API_KEY));
		}

		const apiKey = await ApiKey.findOne({ keyHash: hashApiKey(secret) })
			.lean()
			.exec();
		if (!apiKey) {
			throw reject(req, ApiError.unauthorized('The API key is invalid', ErrorCodes.INVALID_API_KEY));
		}
		if (apiKey.status !== ApiKeyStatus.ACTIVE) {
			throw reject(req, ApiError.unauthorized('The API key has been revoked', ErrorCodes.API_KEY_REVOKED));
		}
		const now = Date.now();
		if (apiKey.expiresAt && new Date(apiKey.expiresAt).getTime() <= now) {
			throw reject(req, ApiError.unauthorized('The API key has expired', ErrorCodes.API_KEY_EXPIRED));
		}

		const merchant = await Merchant.findById(apiKey.merchantId).lean().exec();
		if (!merchant) {
			throw reject(req, ApiError.unauthorized('The API key is invalid', ErrorCodes.INVALID_API_KEY));
		}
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

		return next();
	} catch (error) {
		return next(error);
	}
}

module.exports = { validateMerchant, extractApiKey };
