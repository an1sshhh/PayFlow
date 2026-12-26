const acquirers = require('./acquirers.js');
const credentials = require('./credentials.js');
const paymentMethods = require('./paymentMethods.js');
const riskSettings = require('./riskSettings.js');
const service = require('./service.js');
const ApiError = require('../../core/ApiError.js');
const { ApiResponse } = require('../../core/ApiResponse.js');
const { validateReplaceAcquirers } = require('../../schema/acquirers.js');
const {
	validateListMerchants,
	validateCreateMerchant,
	validateUpdateMerchant,
	validateUpdateMerchantStatus,
	validateUpdateSettings,
} = require('../../schema/merchant.js');
const { validateReplaceMerchantPaymentMethods } = require('../../schema/paymentMethod.js');
const { validateReplaceMonitoringRules, validateReplaceVelocityLimits } = require('../../schema/riskSettings.js');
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

/** POST /core/merchants - onboard a merchant with its first user; returns its credentials (staff). */
const createMerchant = async (req, res, next) => {
	try {
		const validation = validateCreateMerchant(req.body);
		if (!validation.success) throw ApiError.validation(validation.message, validation.details);

		const result = await service.createMerchant(validation.data, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		res.set('Cache-Control', 'no-store'); // the body carries the plain merchant secret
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

/** GET /core/merchants/:merchantId/credentials - MID, whether the secret can be viewed, last use (staff). */
const getCredentials = async (req, res, next) => {
	try {
		const result = await credentials.getCredentials(req.params.merchantId, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** POST /core/merchants/:merchantId/credentials/reveal - the plain secret; audited, never cached (staff). */
const revealSecret = async (req, res, next) => {
	try {
		const result = await credentials.revealSecret(req.params.merchantId, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		res.set('Cache-Control', 'no-store');
		enrichLog(res, { merchantId: req.params.merchantId });
		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** GET /core/merchants/:merchantId/acquirers - the merchant's acquirer list (staff). */
const listAcquirers = async (req, res, next) => {
	try {
		const result = await acquirers.listAcquirers(req.params.merchantId);
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/**
 * PUT /core/merchants/:merchantId/acquirers - replaces the list; new or changed credentials are
 * verified with the acquirer first (staff). Verification always runs: no request can skip it.
 */
const replaceAcquirers = async (req, res, next) => {
	try {
		const validation = validateReplaceAcquirers(req.body);
		if (!validation.success) throw ApiError.validation(validation.message, validation.details);

		const result = await acquirers.replaceAcquirers(req.params.merchantId, validation.data, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		enrichLog(res, { merchantId: req.params.merchantId });
		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** GET /core/merchants/:merchantId/payment-methods - the merchant's payment methods (staff). */
const getPaymentMethods = async (req, res, next) => {
	try {
		const result = await paymentMethods.getPaymentMethods(req.params.merchantId);
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** PUT /core/merchants/:merchantId/payment-methods - full replace (staff). */
const replacePaymentMethods = async (req, res, next) => {
	try {
		const validation = validateReplaceMerchantPaymentMethods(req.body);
		if (!validation.success) throw ApiError.validation(validation.message, validation.details);

		const result = await paymentMethods.replacePaymentMethods(
			req.params.merchantId,
			validation.data,
			buildContext(req)
		);
		if (!result.success) throw ApiError.fromResult(result);

		enrichLog(res, { merchantId: req.params.merchantId });
		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** GET /core/merchants/:merchantId/monitoring-rules - the merchant's monitoring rules (staff). */
const getMonitoringRules = async (req, res, next) => {
	try {
		const result = await riskSettings.getMonitoringRules(req.params.merchantId);
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** PUT /core/merchants/:merchantId/monitoring-rules - full replace (staff). */
const replaceMonitoringRules = async (req, res, next) => {
	try {
		const validation = validateReplaceMonitoringRules(req.body);
		if (!validation.success) throw ApiError.validation(validation.message, validation.details);

		const result = await riskSettings.replaceMonitoringRules(req.params.merchantId, validation.data, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		enrichLog(res, { merchantId: req.params.merchantId });
		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** GET /core/merchants/:merchantId/velocity-limits - the merchant's velocity limits and usage (staff). */
const getVelocityLimits = async (req, res, next) => {
	try {
		const result = await riskSettings.getVelocityLimits(req.params.merchantId);
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** PUT /core/merchants/:merchantId/velocity-limits - full replace (staff). */
const replaceVelocityLimits = async (req, res, next) => {
	try {
		const validation = validateReplaceVelocityLimits(req.body);
		if (!validation.success) throw ApiError.validation(validation.message, validation.details);

		const result = await riskSettings.replaceVelocityLimits(req.params.merchantId, validation.data, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		enrichLog(res, { merchantId: req.params.merchantId });
		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

module.exports = {
	getMonitoringRules,
	replaceMonitoringRules,
	getVelocityLimits,
	replaceVelocityLimits,
	getPaymentMethods,
	replacePaymentMethods,
	listMerchants,
	createMerchant,
	getMerchant,
	updateMerchant,
	updateMerchantStatus,
	getSettings,
	updateSettings,
	getCredentials,
	revealSecret,
	listAcquirers,
	replaceAcquirers,
};
