const Joi = require('joi');

const { GatewayFactory } = require('../modules/payment/gateways/GatewayFactory.js');
const { ID_PREFIX } = require('../shared/utils/ids.js');
const { MAX_AMOUNT } = require('../shared/utils/money.js');
const { MAX_LIMIT } = require('../shared/utils/pagination.js');
const { GATEWAY_CODE_PATTERN } = require('../types/gatewayOutcome.js');
const { Currencies, PaymentMethods, CardNetworks } = require('../types/paymentMethods.js');

/**
 * Shared building blocks for the Joi schemas in src/schema/*.js.
 *
 * Convention of every schema file: export one function per request,
 *   validateX(payload) -> { success: true, message: 'OK', data }            (data = validated + normalized payload)
 *                       | { success: false, message, details: { issues } }  (issues = [{ path, message }])
 * built with runValidation(). Controllers answer a failure with
 *   throw ApiError.validation(validation.message, validation.details);
 */

const BODY_OPTIONS = Object.freeze({ abortEarly: false, convert: true, stripUnknown: false, allowUnknown: false });
// Query strings: unknown parameters are ignored (dropped), values are converted from strings.
const QUERY_OPTIONS = Object.freeze({ abortEarly: false, convert: true, stripUnknown: true, allowUnknown: true });

/**
 * Validates `payload` against a Joi schema.
 * @param {import('joi').Schema} schema
 * @param {*} payload req.body, req.query or req.params
 * @param {{ query?: boolean }} [options] query: true = query-string rules (unknown keys ignored)
 * @returns {{ success: true, message: string, data: any }
 *          | { success: false, message: string, data: null, details: { issues: { path: string, message: string }[] } }}
 */
function runValidation(schema, payload, options = {}) {
	const { error, value } = schema.validate(payload ?? {}, options.query ? QUERY_OPTIONS : BODY_OPTIONS);
	if (!error) return { success: true, message: 'OK', data: value };
	const issues = error.details.map((detail) => ({
		path: detail.path.join('.'),
		message: detail.message.replace(/"/g, ''),
	}));
	return {
		success: false,
		message: issues[0]?.message ?? 'Request validation failed',
		data: null,
		details: { issues },
	};
}

/** Prefixed id of one kind: `id('payment')` accepts `pay_` + base62. */
const id = (kind) => {
	const prefix = ID_PREFIX[kind];
	if (!prefix) throw new Error(`schema id(): unknown id kind "${kind}"`);
	return Joi.string()
		.pattern(new RegExp(`^${prefix}_[0-9A-Za-z]{1,40}$`))
		.messages({ 'string.pattern.base': `{{#label}} must be a valid ${kind} id (${prefix}_...)` });
};

/** Money: integer minor units. `amount` must be > 0, `nonNegativeAmount` may be 0. */
const amount = Joi.number().integer().min(1).max(MAX_AMOUNT).strict();
const nonNegativeAmount = Joi.number().integer().min(0).max(MAX_AMOUNT).strict();
/** Basis points, 0-10000. */
const bps = Joi.number().integer().min(0).max(10000).strict();
const currency = Joi.string()
	.uppercase()
	.valid(...Currencies);
const paymentMethod = Joi.string().valid(...PaymentMethods);
const cardNetwork = Joi.string().valid(...CardNetworks);
// A gateway code must name a REGISTERED gateway client (GatewayFactory): Razorpay, an acquirer
// the owner onboarded, or - in the test suite - a simulated fixture gateway. Whether its gateway
// row exists is checked by the services (404 GATEWAY_NOT_FOUND, 422 ...).
const isRegisteredGatewayCode = (value) => GATEWAY_CODE_PATTERN.test(value) && GatewayFactory.has(value);
const gatewayCode = Joi.string()
	.pattern(GATEWAY_CODE_PATTERN)
	.custom((value, helpers) => (GatewayFactory.has(value) ? value : helpers.error('any.invalid')))
	.messages({
		'string.pattern.base': '{{#label}} must be a gateway code such as razorpay',
		'any.invalid': '{{#label}} must be the code of a registered gateway',
	});
/** Most gateway codes a list in a request may hold. */
const MAX_GATEWAY_LIST = 20;
const email = Joi.string().trim().lowercase().email().max(254);
const isoDate = Joi.date().iso();

/**
 * Free text of a panel form: trimmed, at most `max` characters, and without the characters
 * { } [ ] (the rule of the reference panel's forms).
 * @param {number} max
 */
const plainText = (max) =>
	Joi.string()
		.trim()
		.max(max)
		.pattern(/^[^{}[\]]*$/)
		.messages({ 'string.pattern.base': '{{#label}} must not contain curly braces or square brackets' });

/** Free-form key/value pairs a caller may attach: at most 20 string values of up to 500 characters. */
const metadata = Joi.object().pattern(Joi.string().max(40), Joi.string().max(500).allow('')).max(20);

/**
 * A comma separated list of allowed values in a query string (`status=CAPTURED,REFUNDED`),
 * validated and converted to an array.
 * @param {string[]|((value: string) => boolean)} allowed the allowed values, or a predicate
 */
const csvList = (allowed) =>
	Joi.string().custom((value, helpers) => {
		const items = String(value)
			.split(',')
			.map((item) => item.trim())
			.filter(Boolean);
		const isAllowed = (item) => (typeof allowed === 'function' ? allowed(item) : allowed.includes(item));
		const invalid = items.filter((item) => !isAllowed(item));
		if (invalid.length > 0) return helpers.message(`{{#label}} contains unsupported value(s): ${invalid.join(', ')}`);
		return items;
	});

/**
 * Query parameters every paginated list accepts. Spread it into the list's own query schema:
 *   Joi.object({ ...paginationQuery, status: csvList(Object.values(PaymentStatus)) })
 * `from` is inclusive, `to` exclusive; both apply to createdAt unless the endpoint says otherwise.
 */
const paginationQuery = Object.freeze({
	page: Joi.number().integer().min(1).default(1),
	limit: Joi.number().integer().min(1).max(MAX_LIMIT).default(20),
	sort: Joi.string().max(40),
	from: isoDate,
	to: isoDate,
	merchantId: id('merchant'), // admin scope selector, consumed by requireRole
});

/**
 * The per-request `simulate` hint accepted by create payment / refund. Only the test suite's
 * simulated gateways understand it; real acquirers ignore it.
 */
const outcome = Joi.string().valid('SUCCESS', 'FAILED', 'PENDING', 'TIMEOUT');
const simulateHint = Joi.object({
	outcome,
	gateways: Joi.object().pattern(gatewayCode, outcome),
	errorCode: Joi.string().max(60),
	pendingResolution: Joi.string().valid('SUCCESS', 'FAILED'),
	pendingResolveMs: Joi.number().integer().min(0).max(600000),
	timeoutCompletes: Joi.boolean(),
});

module.exports = {
	Joi,
	runValidation,
	id,
	amount,
	nonNegativeAmount,
	bps,
	currency,
	paymentMethod,
	cardNetwork,
	gatewayCode,
	isRegisteredGatewayCode,
	MAX_GATEWAY_LIST,
	email,
	isoDate,
	metadata,
	plainText,
	csvList,
	paginationQuery,
	simulateHint,
};
