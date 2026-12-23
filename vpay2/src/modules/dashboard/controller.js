const service = require('./service.js');
const ApiError = require('../../core/ApiError.js');
const { ApiResponse } = require('../../core/ApiResponse.js');
const { validateDashboardQuery, validateTimeseriesQuery } = require('../../schema/dashboard.js');
const { buildContext } = require('../../shared/utils/context.js');

/** Returns the validated payload or throws the 400 VALIDATION_ERROR of the request. */
const validated = (validation) => {
	if (!validation.success) throw ApiError.validation(validation.message, validation.details);
	return validation.data;
};

/** Sends a service result, or throws the ApiError a failed one stands for. */
const respond = (res, result) => {
	if (!result.success) throw ApiError.fromResult(result);
	return ApiResponse.fromResult(res, result);
};

/**
 * Builds the controller of one dashboard endpoint: validate the query, call the service, answer.
 * @param {(query: object, ctx: object) => Promise<object>} serviceFn
 * @param {(query: object) => object} validator
 */
const dashboardEndpoint = (serviceFn, validator) => async (req, res, next) => {
	try {
		const query = validated(validator(req.query));
		return respond(res, await serviceFn(query, buildContext(req)));
	} catch (error) {
		return next(error);
	}
};

/** GET /core/dashboard/overview */
const getOverview = dashboardEndpoint((query, ctx) => service.getOverview(query, ctx), validateDashboardQuery);
/** GET /core/dashboard/timeseries */
const getTimeseries = dashboardEndpoint((query, ctx) => service.getTimeseries(query, ctx), validateTimeseriesQuery);
/** GET /core/dashboard/gateways */
const getGatewayPerformance = dashboardEndpoint(
	(query, ctx) => service.getGatewayPerformance(query, ctx),
	validateDashboardQuery
);
/** GET /core/dashboard/methods */
const getMethodBreakdown = dashboardEndpoint(
	(query, ctx) => service.getMethodBreakdown(query, ctx),
	validateDashboardQuery
);
/** GET /core/dashboard/failures */
const getFailureBreakdown = dashboardEndpoint(
	(query, ctx) => service.getFailureBreakdown(query, ctx),
	validateDashboardQuery
);
/** GET /core/dashboard/system */
const getSystemStatus = dashboardEndpoint((query, ctx) => service.getSystemStatus(query, ctx), validateDashboardQuery);

module.exports = {
	getOverview,
	getTimeseries,
	getGatewayPerformance,
	getMethodBreakdown,
	getFailureBreakdown,
	getSystemStatus,
};
