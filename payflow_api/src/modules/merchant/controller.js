const credentials = require('./credentials.js');
const service = require('./service.js');
const ApiError = require('../../core/ApiError.js');
const { ApiResponse } = require('../../core/ApiResponse.js');
const {
	validateListMerchants,
	validateCreateMerchant,
	validateUpdateMerchant,
	validateUpdateMerchantStatus,
	validateUpdateSettings,
} = require('../../schema/merchant.js');
const { buildContext } = require('../../shared/utils/context.js');
const { enrichLog } = require('../../shared/utils/logger.js');

/** GET /core/merchants - every merchant of the platform (admin). */
const listMerchants = async (req, res, next) => {
	try {
		const validation = validateListMerchants(req.query);
		if (!validation.success) throw ApiError.validation(validation.message, validation.details);

		const result = await service.listMerchants(validation.data, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** POST /core/merchants - onboard a merchant with its first user; returns the secret once (staff). */
const createMerchant = async (req, res, next) => {
	try {
		const validation = validateCreateMerchant(req.body);
		if (!validation.success) throw ApiError.validation(validation.message, validation.details);

		const result = await service.createMerchant(validation.data, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		enrichLog(res, { merchantId: result.data.merchant._id, status: result.data.merchant.status });
		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** GET /core/merchants/:merchantId - the merchant with its payment configuration. */
const getMerchant = async (req, res, next) => {
	try {
		const result = await service.getMerchant(req.params.merchantId, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** PATCH /core/merchants/:merchantId - update the merchant profile. */
const updateMerchant = async (req, res, next) => {
	try {
		const validation = validateUpdateMerchant(req.body);
		if (!validation.success) throw ApiError.validation(validation.message, validation.details);

		const result = await service.updateMerchant(req.params.merchantId, validation.data, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** PATCH /core/merchants/:merchantId/status - activate or suspend a merchant (admin). */
const updateMerchantStatus = async (req, res, next) => {
	try {
		const validation = validateUpdateMerchantStatus(req.body);
		if (!validation.success) throw ApiError.validation(validation.message, validation.details);

		const result = await service.updateMerchantStatus(req.params.merchantId, validation.data, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		enrichLog(res, { merchantId: result.data._id, status: result.data.status });
		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** GET /core/merchants/:merchantId/settings - the merchant's payment configuration. */
const getSettings = async (req, res, next) => {
	try {
		const result = await service.getSettings(req.params.merchantId, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** PATCH /core/merchants/:merchantId/settings - partial update of the payment configuration. */
const updateSettings = async (req, res, next) => {
	try {
		const validation = validateUpdateSettings(req.body);
		if (!validation.success) throw ApiError.validation(validation.message, validation.details);

		const result = await service.updateSettings(req.params.merchantId, validation.data, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** GET /core/merchants/:merchantId/credentials - MID, secret prefix / last 4, last use (staff). */
const getCredentials = async (req, res, next) => {
	try {
		const result = await credentials.getCredentials(req.params.merchantId, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** POST /core/merchants/:merchantId/credentials/regenerate - new secret, old one revoked (staff). */
const regenerateCredentials = async (req, res, next) => {
	try {
		const result = await credentials.regenerateCredentials(req.params.merchantId, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		enrichLog(res, { merchantId: req.params.merchantId });
		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

module.exports = {
	listMerchants,
	createMerchant,
	getMerchant,
	updateMerchant,
	updateMerchantStatus,
	getSettings,
	updateSettings,
	getCredentials,
	regenerateCredentials,
};
