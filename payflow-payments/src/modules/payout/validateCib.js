const { cibRegistrationSchema } = require('./cibSchema');
const { enrichLogWithOrder } = require('../../shared/utils/index');
const { StepStatus } = require('./payoutStepStatus');
const { logType } = require('../../shared/loggers/types');

const validateCibRegistration = async (req, res, next) => {
	const parsed = cibRegistrationSchema.safeParse(req.body ?? {});
	if (!parsed.success) {
		const issues = parsed.error.issues.map((iss) => {
			const path = Array.isArray(iss.path) ? iss.path : [];
			const key = path.length ? path[path.length - 1] : '';
			const label = path.length ? path.join('.') : key;
			return {
				message: iss.message,
				path,
				type: typeof iss.code === 'string' ? iss.code.toLowerCase() : String(iss.code).toLowerCase(),
				context: { label, key },
			};
		});

		const responseBody = { status: false, message: 'Invalid request', errors: issues };
		try {
			const order = { merchant: { mid: req.headers.mid } };
			await enrichLogWithOrder(order, res, req.body, responseBody, StepStatus.PAYOUT_INVALID_REQUEST, logType.error);
		} catch (e) {
			// ignore logging failures
		}
		return res.status(400).json(responseBody);
	}
	req.body = parsed.data;
	return next();
};

module.exports = {
	validateCibRegistration,
};
