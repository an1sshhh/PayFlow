const ApiError = require('../core/ApiError.js');
const { createRefundSchema, createRefundV1Schema, refundStatusSchema } = require('../schema/refund.js');
const { logType } = require('../shared/loggers/types.js');
const { formatZodErrors, enrichLogWithOrder } = require('../shared/utils/index');
const { StepStatus } = require('../types/stepStatus.js');

const buildValidateRefund = (schema) => async (req, res, next) => {
	const order = {
		trans_id: req.body.transaction_id,
		merchant: { mid: req.headers.mid },
	};
	const parsed = schema.safeParse(req.body ?? {});
	if (!parsed.success) {
		const errors = formatZodErrors(parsed.error);
		await enrichLogWithOrder(order, res, req.body, errors, StepStatus.REFUND_INVALID_REQ_BODY, logType.error);
		return next(ApiError.badRequest('Validation error', errors));
	}
	req.body = parsed.data;
	next();
};

const validateRefund = buildValidateRefund(createRefundSchema);

// refundv1.0 (indigo): skips the cancel_points decimal-place limit.
const validateRefundV1 = buildValidateRefund(createRefundV1Schema);

const validateRefundStatus = async (req, res, next) => {
	const order = {
		mrt_refund_id: req.body.mrt_refund_id,
		merchant: { mid: req.headers.mid },
	};
	const parsed = refundStatusSchema.safeParse(req.body ?? {});
	if (!parsed.success) {
		const errors = formatZodErrors(parsed.error);
		await enrichLogWithOrder(order, res, req.body, errors, StepStatus.REFUND_STATUS_INVALID_REQ_BODY, logType.error);
		return next(ApiError.badRequest('Validation error', errors));
	}
	req.body = parsed.data;
	next();
};

module.exports = { validateRefund, validateRefundV1, validateRefundStatus };
