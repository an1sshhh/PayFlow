const service = require('./service.js');
const ApiError = require('../../core/ApiError.js');
const { ApiResponse } = require('../../core/ApiResponse.js');
const { validateRegister, validateLogin, validateRefresh, validateChangePassword } = require('../../schema/auth.js');
const { buildContext } = require('../../shared/utils/context.js');
const { enrichLog } = require('../../shared/utils/logger.js');
const { StepStatus } = require('../../types/stepStatus.js');

/** POST /core/auth/register - create a merchant with its owner and sign in. */
const register = async (req, res, next) => {
	try {
		const validation = validateRegister(req.body);
		if (!validation.success) throw ApiError.validation(validation.message, validation.details);

		const result = await service.register(validation.data, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		enrichLog(res, { merchantId: result.data.user.merchantId }, StepStatus.LOGIN_SUCCEEDED);
		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** POST /core/auth/login - exchange email + password for a session. */
const login = async (req, res, next) => {
	try {
		const validation = validateLogin(req.body);
		if (!validation.success) throw ApiError.validation(validation.message, validation.details);

		const result = await service.login(validation.data, buildContext(req));
		if (!result.success) {
			enrichLog(res, {}, StepStatus.LOGIN_FAILED);
			throw ApiError.fromResult(result);
		}

		enrichLog(res, { merchantId: result.data.user.merchantId }, StepStatus.LOGIN_SUCCEEDED);
		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** POST /core/auth/refresh - a new token pair for a valid refresh token. */
const refresh = async (req, res, next) => {
	try {
		const validation = validateRefresh(req.body);
		if (!validation.success) throw ApiError.validation(validation.message, validation.details);

		const result = await service.refresh(validation.data, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** POST /core/auth/logout - end every session of the signed-in user. */
const logout = async (req, res, next) => {
	try {
		const result = await service.logout(req.user.id, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** GET /core/auth/me - the signed-in user, their merchant and their permissions. */
const me = async (req, res, next) => {
	try {
		const result = await service.me(req.user.id, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** POST /core/auth/change-password - the signed-in user changes their own password. */
const changePassword = async (req, res, next) => {
	try {
		const validation = validateChangePassword(req.body);
		if (!validation.success) throw ApiError.validation(validation.message, validation.details);

		const result = await service.changePassword(req.user.id, validation.data, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

module.exports = { register, login, refresh, logout, me, changePassword };
