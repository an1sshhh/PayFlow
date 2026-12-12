const service = require('./service.js');
const ApiError = require('../../core/ApiError.js');
const { ApiResponse } = require('../../core/ApiResponse.js');
const { validateListApiKeys, validateCreateApiKey, validateRotateApiKey } = require('../../schema/apiKey.js');
const { buildContext } = require('../../shared/utils/context.js');

/** GET /core/api-keys - the merchant's API keys (prefix + last 4, never the secret). */
const listApiKeys = async (req, res, next) => {
	try {
		const validation = validateListApiKeys(req.query);
		if (!validation.success) throw ApiError.validation(validation.message, validation.details);

		const result = await service.listApiKeys(validation.data, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** POST /core/api-keys - generate a key; the response is the only time the secret is shown. */
const createApiKey = async (req, res, next) => {
	try {
		const validation = validateCreateApiKey(req.body);
		if (!validation.success) throw ApiError.validation(validation.message, validation.details);

		const result = await service.createApiKey(req.merchantId, validation.data, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** POST /core/api-keys/:keyId/rotate - replace a key, keeping the old one alive for a grace period. */
const rotateApiKey = async (req, res, next) => {
	try {
		const validation = validateRotateApiKey(req.body);
		if (!validation.success) throw ApiError.validation(validation.message, validation.details);

		const result = await service.rotateApiKey(req.params.keyId, validation.data, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** DELETE /core/api-keys/:keyId - revoke a key. */
const revokeApiKey = async (req, res, next) => {
	try {
		const result = await service.revokeApiKey(req.params.keyId, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

module.exports = { listApiKeys, createApiKey, rotateApiKey, revokeApiKey };
