const service = require('./service.js');
const ApiError = require('../../core/ApiError.js');
const { ApiResponse } = require('../../core/ApiResponse.js');
const {
	validateCreateRoutingRule,
	validateListRoutingRules,
	validateRuleIdParam,
	validateSimulateRouting,
	validateUpdateRoutingRule,
} = require('../../schema/routing.js');
const { buildContext } = require('../../shared/utils/context.js');
const { enrichLog } = require('../../shared/utils/logger.js');
const { StepStatus } = require('../../types/stepStatus.js');

/** @private validated `:ruleId`, or throws 400 */
function ruleIdOf(req) {
	const validation = validateRuleIdParam(req.params);
	if (!validation.success) throw ApiError.validation(validation.message, validation.details);
	return validation.data.ruleId;
}

/** GET /core/routing/rules */
const listRoutingRules = async (req, res, next) => {
	try {
		const validation = validateListRoutingRules(req.query);
		if (!validation.success) throw ApiError.validation(validation.message, validation.details);

		const result = await service.listRoutingRules(validation.data, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** GET /core/routing/rules/:ruleId */
const getRoutingRule = async (req, res, next) => {
	try {
		const result = await service.getRoutingRule(ruleIdOf(req), buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** POST /core/routing/rules */
const createRoutingRule = async (req, res, next) => {
	try {
		const validation = validateCreateRoutingRule(req.body);
		if (!validation.success) throw ApiError.validation(validation.message, validation.details);

		const result = await service.createRoutingRule(validation.data, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		enrichLog(res, { merchantId: result.data.merchantId });
		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** PATCH /core/routing/rules/:ruleId */
const updateRoutingRule = async (req, res, next) => {
	try {
		const ruleId = ruleIdOf(req);
		const validation = validateUpdateRoutingRule(req.body);
		if (!validation.success) throw ApiError.validation(validation.message, validation.details);

		const result = await service.updateRoutingRule(ruleId, validation.data, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		enrichLog(res, { merchantId: result.data.merchantId });
		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** DELETE /core/routing/rules/:ruleId */
const deleteRoutingRule = async (req, res, next) => {
	try {
		const result = await service.deleteRoutingRule(ruleIdOf(req), buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** POST /core/routing/simulate */
const simulateRouting = async (req, res, next) => {
	try {
		const validation = validateSimulateRouting(req.body);
		if (!validation.success) throw ApiError.validation(validation.message, validation.details);

		const result = await service.simulateRouting(validation.data, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		enrichLog(
			res,
			{ merchantId: req.merchantId, amount: validation.data.amount, currency: validation.data.currency },
			StepStatus.ROUTING_DECIDED
		);
		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

/** GET /core/routing/strategies */
const listRoutingStrategies = async (req, res, next) => {
	try {
		const result = await service.listRoutingStrategies();
		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

module.exports = {
	listRoutingRules,
	getRoutingRule,
	createRoutingRule,
	updateRoutingRule,
	deleteRoutingRule,
	simulateRouting,
	listRoutingStrategies,
};
