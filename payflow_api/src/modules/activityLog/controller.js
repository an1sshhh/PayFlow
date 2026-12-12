const service = require('./service.js');
const ApiError = require('../../core/ApiError.js');
const { ApiResponse } = require('../../core/ApiResponse.js');
const { validateListActivityLogs } = require('../../schema/activityLog.js');
const { buildContext } = require('../../shared/utils/context.js');

/** GET /core/activity-logs - the audit trail, filterable by action, resource, actor and date. */
const listActivityLogs = async (req, res, next) => {
	try {
		const validation = validateListActivityLogs(req.query);
		if (!validation.success) throw ApiError.validation(validation.message, validation.details);

		const result = await service.listActivityLogs(validation.data, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** GET /core/activity-logs/:activityId */
const getActivityLog = async (req, res, next) => {
	try {
		const result = await service.getActivityLog(req.params.activityId, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

module.exports = { listActivityLogs, getActivityLog };
