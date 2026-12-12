const {
	Joi,
	runValidation,
	amount,
	csvList,
	id,
	isRegisteredGatewayCode,
	metadata,
	paginationQuery,
	simulateHint,
} = require('./common.js');
const { RefundStatus } = require('../types/refundStatus.js');

/**
 * Joi validators of the refund module (docs/CONTRACT.md 13.8, 13.9 and 13.15).
 * Every function returns `{ success, message, data }` (see runValidation in common.js).
 */

/** Body of POST .../payments/:paymentId/refunds - the payment comes from the path. */
const createRefundSchema = Joi.object({
	amount,
	reason: Joi.string().trim().max(200).allow('', null),
	metadata,
	simulate: simulateHint.allow(null),
});

const refundIdParamSchema = Joi.object({ refundId: id('refund').required() });

/** Panel list filters (docs/CONTRACT.md 13.9). */
const listRefundsSchema = Joi.object({
	...paginationQuery,
	status: csvList(Object.values(RefundStatus)),
	paymentId: id('payment'),
	gatewayCode: csvList(isRegisteredGatewayCode),
});

/** Merchant API list filters (docs/CONTRACT.md 13.15). */
const listApiRefundsSchema = Joi.object({
	page: paginationQuery.page,
	limit: paginationQuery.limit,
	sort: paginationQuery.sort,
	from: paginationQuery.from,
	to: paginationQuery.to,
	status: csvList(Object.values(RefundStatus)),
	paymentId: id('payment'),
});

function checkDateRange(result) {
	if (!result.success) return result;
	const { from, to } = result.data;
	if (from && to && from.getTime() >= to.getTime()) {
		const issues = [{ path: 'from', message: 'from must be earlier than to' }];
		return { success: false, message: issues[0].message, data: null, details: { issues } };
	}
	return result;
}

const validateCreateRefund = (body) => runValidation(createRefundSchema, body);
const validateRefundIdParam = (params) => runValidation(refundIdParamSchema, params, { query: true });
const validateListRefunds = (query) => checkDateRange(runValidation(listRefundsSchema, query, { query: true }));
const validateApiListRefunds = (query) => checkDateRange(runValidation(listApiRefundsSchema, query, { query: true }));

module.exports = { validateCreateRefund, validateRefundIdParam, validateListRefunds, validateApiListRefunds };
