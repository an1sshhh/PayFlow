const ApiError = require('../core/ApiError.js');
const { createAuthCaptureSchema, createTokenSchema } = require('../schema/authCapture.js');
const { formatZodErrors } = require('../shared/utils/index');

const validateAuthCapture = (req, res, next) => {
	const parsed = createAuthCaptureSchema.safeParse(req.body ?? {});
	if (!parsed.success) {
		const errors = formatZodErrors(parsed.error);
		return next(ApiError.badRequest('Validation error', errors));
	}
	req.body = parsed.data;
	next();
};
const validateCharge = (req, res, next) => {
	const parsed = createTokenSchema.safeParse(req.body ?? {});
	if (!parsed.success) {
		const errors = formatZodErrors(parsed.error);
		return next(ApiError.badRequest('Validation error', errors));
	}
	req.body = parsed.data;
	next();
};

module.exports = { validateAuthCapture, validateCharge };
