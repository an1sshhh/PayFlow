const service = require('./service.js');
const ApiError = require('../../core/ApiError.js');
const { ApiResponse } = require('../../core/ApiResponse.js');
const {
	validateCreateStatusCode,
	validateListStatusCodes,
	validateStatusCodeIdParam,
	validateUpdateStatusCode,
} = require('../../schema/statusCode.js');
const { buildContext } = require('../../shared/utils/context.js');

/** @private validated `:statusCodeId`, or throws 400 */
function statusCodeIdOf(req) {
	const validation = validateStatusCodeIdParam(req.params);
	if (!validation.success) throw ApiError.validation(validation.message, validation.details);
	return validation.data.statusCodeId;
}

/** GET /core/status-codes */
const listStatusCodes = async (req, res, next) => {
	try {
		const validation = validateListStatusCodes(req.query);
		if (!validation.success) throw ApiError.validation(validation.message, validation.details);

		const result = await service.listStatusCodes(validation.data);
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** GET /core/status-codes/options */
const listStatusCodeOptions = async (req, res, next) => {
	try {
		const result = await service.listStatusCodeOptions();
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** GET /core/status-codes/:statusCodeId */
const getStatusCode = async (req, res, next) => {
	try {
		const result = await service.getStatusCode(statusCodeIdOf(req));
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** POST /core/status-codes */
const createStatusCode = async (req, res, next) => {
	try {
		const validation = validateCreateStatusCode(req.body);
		if (!validation.success) throw ApiError.validation(validation.message, validation.details);

		const result = await service.createStatusCode(validation.data, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** PATCH /core/status-codes/:statusCodeId */
const updateStatusCode = async (req, res, next) => {
	try {
		const statusCodeId = statusCodeIdOf(req);
		const validation = validateUpdateStatusCode(req.body);
		if (!validation.success) throw ApiError.validation(validation.message, validation.details);

		const result = await service.updateStatusCode(statusCodeId, validation.data, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

module.exports = {
	listStatusCodes,
	listStatusCodeOptions,
	getStatusCode,
	createStatusCode,
	updateStatusCode,
};
