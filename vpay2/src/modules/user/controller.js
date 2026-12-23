const service = require('./service.js');
const ApiError = require('../../core/ApiError.js');
const { ApiResponse } = require('../../core/ApiResponse.js');
const {
	validateListUsers,
	validateCreateUser,
	validateUpdateUser,
	validateResetPassword,
} = require('../../schema/user.js');
const { buildContext } = require('../../shared/utils/context.js');

/** GET /core/users - the users the caller manages. */
const listUsers = async (req, res, next) => {
	try {
		const validation = validateListUsers(req.query);
		if (!validation.success) throw ApiError.validation(validation.message, validation.details);

		const result = await service.listUsers(validation.data, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** POST /core/users - invite a user with a role. */
const createUser = async (req, res, next) => {
	try {
		const validation = validateCreateUser(req.body);
		if (!validation.success) throw ApiError.validation(validation.message, validation.details);

		const result = await service.createUser(validation.data, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** GET /core/users/:userId */
const getUser = async (req, res, next) => {
	try {
		const result = await service.getUser(req.params.userId, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** PATCH /core/users/:userId - change name, role or status. */
const updateUser = async (req, res, next) => {
	try {
		const validation = validateUpdateUser(req.body);
		if (!validation.success) throw ApiError.validation(validation.message, validation.details);

		const result = await service.updateUser(req.params.userId, validation.data, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** POST /core/users/:userId/reset-password - set a new password for a user. */
const resetPassword = async (req, res, next) => {
	try {
		const validation = validateResetPassword(req.body);
		if (!validation.success) throw ApiError.validation(validation.message, validation.details);

		const result = await service.resetPassword(req.params.userId, validation.data, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** DELETE /core/users/:userId */
const deleteUser = async (req, res, next) => {
	try {
		const result = await service.deleteUser(req.params.userId, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

module.exports = { listUsers, createUser, getUser, updateUser, resetPassword, deleteUser };
