const { intentResponse, statusResponse } = require('./merchantResponse.js');
const service = require('./service.js');
const ApiError = require('../../core/ApiError.js');
const { ApiResponse } = require('../../core/ApiResponse.js');
const { listRefundsOfPayment } = require('../../database/dbo/refundDBO.js');
const {
	validateApiListPayments,
	validateCancelPayment,
	validateCapturePayment,
	validateChangePaymentStatus,
	validateCreatePayment,
	validateListPayments,
	validatePaymentIdParam,
} = require('../../schema/payment.js');
const { buildContext } = require('../../shared/utils/context.js');
const { enrichLog } = require('../../shared/utils/logger.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');
const { PaymentStatus } = require('../../types/paymentStatus.js');
const { StepStatus } = require('../../types/stepStatus.js');

/**
 * HTTP glue of the payment module (docs/CONTRACT.md 13.8 panel, 13.15 merchant API):
 * validate -> service -> ApiResponse. Errors only through next(error).
 */

// Sort fields the merchant API offers (the panel also sorts by status).
const API_SORT_FIELDS = ['createdAt', 'amount'];

const STEP_BY_STATUS = Object.freeze({
	[PaymentStatus.CAPTURED]: StepStatus.PAYMENT_CAPTURED,
	[PaymentStatus.AUTHORIZED]: StepStatus.PAYMENT_AUTHORIZED,
	[PaymentStatus.PENDING]: StepStatus.PAYMENT_PENDING,
	[PaymentStatus.FAILED]: StepStatus.PAYMENT_FAILED,
	[PaymentStatus.CANCELLED]: StepStatus.PAYMENT_CANCELLED,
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

/** POST /core/payments */
const createPayment = async (req, res, next) => {
	try {
		const input = validated(validateCreatePayment(req.body));
		const result = await service.createPayment(req.merchantId, input, buildContext(req));
		return respond(res, result, STEP_BY_STATUS[result.data?.status] ?? StepStatus.PAYMENT_CREATED);
	} catch (error) {
		return next(error);
	}
};

/** POST /api/v1/payments: VePay's intent response (merchantResponse.js) */
const createApiPayment = async (req, res, next) => {
	try {
		const input = validated(validateCreatePayment(req.body));
		const result = await service.createPayment(req.merchantId, input, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);
		enrichLog(res, result.data, STEP_BY_STATUS[result.data.status] ?? StepStatus.PAYMENT_CREATED);
		return res.status(HttpStatus.OK).json(intentResponse(result.data));
	} catch (error) {
		return next(error);
	}
};

/** GET /core/payments */
const listPayments = async (req, res, next) => {
	try {
		const query = validated(validateListPayments(req.query));
		return respond(res, await service.listPayments(query, buildContext(req)));
	} catch (error) {
		return next(error);
	}
};

/** GET /api/v1/payments */
const listApiPayments = async (req, res, next) => {
	try {
		const query = validated(validateApiListPayments(req.query));
		return respond(res, await service.listPayments(query, buildContext(req), { sortable: API_SORT_FIELDS }));
	} catch (error) {
		return next(error);
	}
};

/** GET /api/v1/payments/:paymentId: VePay's status check response (merchantResponse.js) */
const getPayment = async (req, res, next) => {
	try {
		const { paymentId } = validated(validatePaymentIdParam(req.params));
		const result = await service.getPayment(paymentId, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);
		enrichLog(res, result.data);
		return res.status(HttpStatus.OK).json(statusResponse(result.data, await listRefundsOfPayment(paymentId)));
	} catch (error) {
		return next(error);
	}
};

/** GET /core/payments/:paymentId (payment + attempts + events + refunds) */
const getPaymentDetail = async (req, res, next) => {
	try {
		const { paymentId } = validated(validatePaymentIdParam(req.params));
		return respond(res, await service.getPaymentDetail(paymentId, buildContext(req)));
	} catch (error) {
		return next(error);
	}
};

/** GET /core/payments/:paymentId/attempts */
const listPaymentAttempts = async (req, res, next) => {
	try {
		const { paymentId } = validated(validatePaymentIdParam(req.params));
		return respond(res, await service.listPaymentAttempts(paymentId, buildContext(req)));
	} catch (error) {
		return next(error);
	}
};

/** GET /core/payments/:paymentId/events */
const listPaymentEvents = async (req, res, next) => {
	try {
		const { paymentId } = validated(validatePaymentIdParam(req.params));
		return respond(res, await service.listPaymentEvents(paymentId, buildContext(req)));
	} catch (error) {
		return next(error);
	}
};

/** POST /api/v1/payments/:paymentId/capture, POST /core/payments/:paymentId/capture */
const capturePayment = async (req, res, next) => {
	try {
		const { paymentId } = validated(validatePaymentIdParam(req.params));
		const input = validated(validateCapturePayment(req.body));
		return respond(res, await service.capturePayment(paymentId, input, buildContext(req)), StepStatus.PAYMENT_CAPTURED);
	} catch (error) {
		return next(error);
	}
};

/** POST /api/v1/payments/:paymentId/cancel, POST /core/payments/:paymentId/cancel */
const cancelPayment = async (req, res, next) => {
	try {
		const { paymentId } = validated(validatePaymentIdParam(req.params));
		const input = validated(validateCancelPayment(req.body));
		return respond(res, await service.cancelPayment(paymentId, input, buildContext(req)), StepStatus.PAYMENT_CANCELLED);
	} catch (error) {
		return next(error);
	}
};

/** POST /core/payments/:paymentId/status (staff: close a stuck payment by hand) */
const changePaymentStatus = async (req, res, next) => {
	try {
		const { paymentId } = validated(validatePaymentIdParam(req.params));
		const input = validated(validateChangePaymentStatus(req.body));
		const result = await service.changePaymentStatus(paymentId, input, buildContext(req));
		return respond(res, result, STEP_BY_STATUS[result.data?.status]);
	} catch (error) {
		return next(error);
	}
};

/** POST /core/payments/:paymentId/sync */
const syncPayment = async (req, res, next) => {
	try {
		const { paymentId } = validated(validatePaymentIdParam(req.params));
		return respond(res, await service.syncPayment(paymentId, buildContext(req)), StepStatus.STATUS_SYNCED);
	} catch (error) {
		return next(error);
	}
};

module.exports = {
	createPayment,
	createApiPayment,
	listPayments,
	listApiPayments,
	getPayment,
	getPaymentDetail,
	listPaymentAttempts,
	listPaymentEvents,
	capturePayment,
	cancelPayment,
	changePaymentStatus,
	syncPayment,
};
