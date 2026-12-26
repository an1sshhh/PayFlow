const ApiError = require('../core/ApiError.js');
const { checkStatusSchema } = require('../schema/checkStatus.js');
const { formatZodErrors } = require('../shared/utils/index');

const validateCheckStatus = (req, res, next) => {
	const parsed = checkStatusSchema.safeParse(req.body ?? {});
	if (!parsed.success) {
		const errors = formatZodErrors(parsed.error);
		return next(ApiError.badRequest('Validation error', errors));
	}
	req.body = parsed.data;
	next();
};

module.exports = { validateCheckStatus };
