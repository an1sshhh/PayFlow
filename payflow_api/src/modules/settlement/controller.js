const service = require('./service.js');
const ApiError = require('../../core/ApiError.js');
const { ApiResponse } = require('../../core/ApiResponse.js');
const {
	validateSettlementIdParam,
	validateGenerateSettlement,
	validateListSettlements,
	validateListSettlementItems,
	validatePendingSettlements,
} = require('../../schema/settlement.js');
const { buildContext } = require('../../shared/utils/context.js');
const { enrichLog } = require('../../shared/utils/logger.js');
const { StepStatus } = require('../../types/stepStatus.js');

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

/** GET /core/settlements */
const listSettlements = async (req, res, next) => {
	try {
		const query = validated(validateListSettlements(req.query));
		return respond(res, await service.listSettlements(query));
	} catch (error) {
		return next(error);
	}
};

/** POST /core/settlements/generate */
const generateSettlement = async (req, res, next) => {
	try {
		const body = validated(validateGenerateSettlement(req.body));
		const result = await service.generateSettlement(body, buildContext(req));
		if (result.success) {
			enrichLog(
				res,
				{ gatewayCode: result.data.gatewayCode, currency: result.data.currency, amount: result.data.netAmount },
				StepStatus.SETTLEMENT_GENERATED
			);
		}
		return respond(res, result);
	} catch (error) {
		return next(error);
	}
};

/** GET /core/settlements/pending */
const getPendingSettlements = async (req, res, next) => {
	try {
		const query = validated(validatePendingSettlements(req.query));
		return respond(res, await service.getPendingSettlements(query));
	} catch (error) {
		return next(error);
	}
};

/** GET /core/settlements/:settlementId */
const getSettlement = async (req, res, next) => {
	try {
		const { settlementId } = validated(validateSettlementIdParam(req.params));
		return respond(res, await service.getSettlement(settlementId));
	} catch (error) {
		return next(error);
	}
};

/** GET /core/settlements/:settlementId/items */
const listSettlementItems = async (req, res, next) => {
	try {
		const { settlementId } = validated(validateSettlementIdParam(req.params));
		const query = validated(validateListSettlementItems(req.query));
		return respond(res, await service.listSettlementItems(settlementId, query));
	} catch (error) {
		return next(error);
	}
};

module.exports = { listSettlements, generateSettlement, getPendingSettlements, getSettlement, listSettlementItems };
