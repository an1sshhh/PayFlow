const service = require('./service.js');
const ApiError = require('../../core/ApiError.js');
const { ApiResponse } = require('../../core/ApiResponse.js');
const { validateCreateChargeback, validateResolveChargeback } = require('../../schema/chargeback.js');
const { validatePaymentIdParam } = require('../../schema/payment.js');
const { buildContext } = require('../../shared/utils/context.js');

/**
 * HTTP glue of chargebacks (docs/CONTRACT.md 13.8), mounted on `/core/payments/:paymentId/chargeback`:
 * validate -> service -> ApiResponse. Errors only through next(error).
 */

function validated(validation) {
	if (!validation.success) throw ApiError.validation(validation.message, validation.details);
	return validation.data;
}

function respond(res, result) {
	if (!result.success) throw ApiError.fromResult(result);
	return ApiResponse.fromResult(res, result);
}

/** GET /core/payments/:paymentId/chargeback */
const getPaymentChargeback = async (req, res, next) => {
	try {
		const { paymentId } = validated(validatePaymentIdParam(req.params));
		return respond(res, await service.getPaymentChargeback(paymentId, buildContext(req)));
	} catch (error) {
		return next(error);
	}
};

/** POST /core/payments/:paymentId/chargeback (staff) */
const createChargeback = async (req, res, next) => {
	try {
		const { paymentId } = validated(validatePaymentIdParam(req.params));
		const input = validated(validateCreateChargeback(req.body));
		return respond(res, await service.createChargeback(paymentId, input, buildContext(req)));
	} catch (error) {
		return next(error);
	}
};

/** PATCH /core/payments/:paymentId/chargeback (staff) */
const resolveChargeback = async (req, res, next) => {
	try {
		const { paymentId } = validated(validatePaymentIdParam(req.params));
		const input = validated(validateResolveChargeback(req.body));
		return respond(res, await service.resolveChargeback(paymentId, input, buildContext(req)));
	} catch (error) {
		return next(error);
	}
};

module.exports = { getPaymentChargeback, createChargeback, resolveChargeback };
