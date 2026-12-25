const service = require('./service.js');
const ApiError = require('../../core/ApiError.js');
const { ApiResponse } = require('../../core/ApiResponse.js');
const { findPaymentById } = require('../../database/dbo/paymentDBO.js');
const { listRefundsOfPayment } = require('../../database/dbo/refundDBO.js');
const { validatePaymentIdParam } = require('../../schema/payment.js');
const { validateListRefunds, validateCreateRefund, validateRefundIdParam } = require('../../schema/refund.js');
const { buildContext } = require('../../shared/utils/context.js');
const { enrichLog } = require('../../shared/utils/logger.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');
const { RefundStatus } = require('../../types/refundStatus.js');
const { StepStatus } = require('../../types/stepStatus.js');
const { refundResponse } = require('../payment/merchantResponse.js');

/**
 * HTTP glue of the refund module (docs/CONTRACT.md 13.8 panel, 13.15 merchant API):
 * validate -> service -> ApiResponse. Errors only through next(error).
 */

const STEP_BY_STATUS = Object.freeze({
	[RefundStatus.PROCESSED]: StepStatus.REFUND_PROCESSED,
	[RefundStatus.PENDING]: StepStatus.REFUND_CREATED,
	[RefundStatus.FAILED]: StepStatus.REFUND_FAILED,
});

function validated(validation) {
	if (!validation.success) throw ApiError.validation(validation.message, validation.details);
	return validation.data;
}

/** Answers a ServiceResult; a single resource also enriches the request's log line. */
function respond(res, result, step) {
	if (!result.success) throw ApiError.fromResult(result);
	if (result.data && !Array.isArray(result.data)) enrichLog(res, result.data, step);
	return ApiResponse.fromResult(res, result);
}

/** POST /core/payments/:paymentId/refunds */
const createRefund = async (req, res, next) => {
	try {
		const { paymentId } = validated(validatePaymentIdParam(req.params));
		const input = validated(validateCreateRefund(req.body));
		const result = await service.createRefund(req.merchantId, { ...input, paymentId }, buildContext(req));
		return respond(res, result, STEP_BY_STATUS[result.data?.status]);
	} catch (error) {
		return next(error);
	}
};

/** POST /api/v1/payments/:paymentId/refunds: VePay's refund response (merchantResponse.js) */
const createApiRefund = async (req, res, next) => {
	try {
		const { paymentId } = validated(validatePaymentIdParam(req.params));
		const input = validated(validateCreateRefund(req.body));
		const ctx = buildContext(req);
		const result = await service.createRefund(req.merchantId, { ...input, paymentId }, ctx);
		if (!result.success) throw ApiError.fromResult(result);
		enrichLog(res, result.data, STEP_BY_STATUS[result.data.status]);
		const [payment, refunds] = await Promise.all([
			findPaymentById(paymentId, { merchantId: req.merchantId }),
			listRefundsOfPayment(paymentId),
		]);
		return res.status(HttpStatus.OK).json(refundResponse(payment, refunds, result.data._id));
	} catch (error) {
		return next(error);
	}
};

/** GET /api/v1/payments/:paymentId/refunds, GET /core/payments/:paymentId/refunds (not paginated) */
const listPaymentRefunds = async (req, res, next) => {
	try {
		const { paymentId } = validated(validatePaymentIdParam(req.params));
		return respond(res, await service.listPaymentRefunds(paymentId, buildContext(req)));
	} catch (error) {
		return next(error);
	}
};

/** GET /api/v1/refunds */
const listRefunds = async (req, res, next) => {
	try {
		const query = validated(validateListRefunds(req.query));
		return respond(res, await service.listRefunds(query, buildContext(req)));
	} catch (error) {
		return next(error);
	}
};

/** GET /api/v1/refunds/:refundId */
const getRefund = async (req, res, next) => {
	try {
		const { refundId } = validated(validateRefundIdParam(req.params));
		return respond(res, await service.getRefund(refundId, buildContext(req)));
	} catch (error) {
		return next(error);
	}
};

module.exports = { createRefund, createApiRefund, listPaymentRefunds, listRefunds, getRefund };
