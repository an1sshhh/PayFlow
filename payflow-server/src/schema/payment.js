const {
	Joi,
	runValidation,
	amount,
	cardNetwork,
	csvList,
	currency,
	email,
	gatewayCode,
	isRegisteredGatewayCode,
	MAX_GATEWAY_LIST,
	id,
	metadata,
	paginationQuery,
	paymentMethod,
	simulateHint,
} = require('./common.js');
const { CaptureMode, Currencies, PaymentMethods, PaymentSource } = require('../types/paymentMethods.js');
const { PaymentStatus } = require('../types/paymentStatus.js');

/**
 * Joi validators of the payment module (docs/CONTRACT.md 13.8 and 13.15).
 * Every function returns `{ success, message, data }` (see runValidation in common.js).
 */

const methodDetailsSchema = Joi.object({
	cardNetwork: cardNetwork.allow(null),
	cardLast4: Joi.string()
		.pattern(/^[0-9]{4}$/)
		.allow(null)
		.messages({ 'string.pattern.base': '{{#label}} must be exactly 4 digits' }),
	upiVpa: Joi.string().trim().max(100).allow(null),
	bankCode: Joi.string().trim().max(20).allow(null),
	walletProvider: Joi.string().trim().max(40).allow(null),
});

const customerSchema = Joi.object({
	name: Joi.string().trim().max(120).allow('', null),
	email: email.allow(null),
	phone: Joi.string().trim().max(20).allow('', null),
});

const routingOverrideSchema = Joi.object({
	preferredGateway: gatewayCode,
	excludeGateways: Joi.array().items(gatewayCode).unique().max(MAX_GATEWAY_LIST),
});

/** CreatePaymentInput (docs/CONTRACT.md 13.15). */
const createPaymentSchema = Joi.object({
	amount: amount.required(),
	currency,
	method: paymentMethod.required(),
	methodDetails: methodDetailsSchema,
	captureMode: Joi.string().valid(...Object.values(CaptureMode)),
	orderId: Joi.string().trim().max(80).allow('', null),
	customer: customerSchema,
	description: Joi.string().trim().max(500).allow('', null),
	metadata,
	routing: routingOverrideSchema,
	// Where the hosted checkout page sends the customer when the payment is finished
	// (?payflow_payment_id=...&status=...). Without it the page shows PayFlow's own result page.
	returnUrl: Joi.string()
		.trim()
		.uri({ scheme: ['https', 'http'] })
		.max(2048)
		.allow(null),
	simulate: simulateHint.allow(null),
});

const capturePaymentSchema = Joi.object({ amount });

const cancelPaymentSchema = Joi.object({ reason: Joi.string().trim().max(200).allow('', null) });

const paymentIdParamSchema = Joi.object({ paymentId: id('payment').required() });

/** Closing a stuck payment by hand (docs/CONTRACT.md 8.10). */
const changePaymentStatusSchema = Joi.object({
	status: Joi.string()
		.valid(PaymentStatus.FAILED, PaymentStatus.CANCELLED)
		.required()
		.messages({ 'any.only': 'status must be FAILED or CANCELLED' }),
	note: Joi.string().trim().min(1).max(500).required(),
	notifyMerchant: Joi.boolean().default(true),
});

const integerQuery = Joi.number().integer().min(0);

/** Panel list filters (docs/CONTRACT.md 13.8). */
const listPaymentsSchema = Joi.object({
	...paginationQuery,
	status: csvList(Object.values(PaymentStatus)),
	method: csvList(PaymentMethods),
	gatewayCode: csvList(isRegisteredGatewayCode),
	currency: Joi.string()
		.uppercase()
		.valid(...Currencies),
	source: Joi.string().valid(...Object.values(PaymentSource)),
	amountMin: integerQuery,
	amountMax: integerQuery,
	orderId: Joi.string().trim().max(80),
	q: Joi.string().trim().max(120),
});

/** Merchant API list filters (docs/CONTRACT.md 13.15): a subset of the panel's. */
const listApiPaymentsSchema = Joi.object({
	page: paginationQuery.page,
	limit: paginationQuery.limit,
	sort: paginationQuery.sort,
	from: paginationQuery.from,
	to: paginationQuery.to,
	status: csvList(Object.values(PaymentStatus)),
	method: csvList(PaymentMethods),
	orderId: Joi.string().trim().max(80),
});

/** Range filters must make sense together: amountMin <= amountMax, from < to. */
function checkRanges(result) {
	if (!result.success) return result;
	const { amountMin, amountMax, from, to } = result.data;
	const issues = [];
	if (amountMin !== undefined && amountMax !== undefined && amountMin > amountMax) {
		issues.push({ path: 'amountMin', message: 'amountMin must be less than or equal to amountMax' });
	}
	if (from && to && from.getTime() >= to.getTime()) {
		issues.push({ path: 'from', message: 'from must be earlier than to' });
	}
	if (issues.length === 0) return result;
	return { success: false, message: issues[0].message, data: null, details: { issues } };
}

const validateCreatePayment = (body) => runValidation(createPaymentSchema, body);
const validateCapturePayment = (body) => runValidation(capturePaymentSchema, body);
const validateCancelPayment = (body) => runValidation(cancelPaymentSchema, body);
const validateChangePaymentStatus = (body) => runValidation(changePaymentStatusSchema, body);
const validatePaymentIdParam = (params) => runValidation(paymentIdParamSchema, params, { query: true });
const validateListPayments = (query) => checkRanges(runValidation(listPaymentsSchema, query, { query: true }));
const validateApiListPayments = (query) => checkRanges(runValidation(listApiPaymentsSchema, query, { query: true }));

module.exports = {
	validateCreatePayment,
	validateCapturePayment,
	validateCancelPayment,
	validateChangePaymentStatus,
	validatePaymentIdParam,
	validateListPayments,
	validateApiListPayments,
};
