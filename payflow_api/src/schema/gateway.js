const {
	Joi,
	runValidation,
	id,
	amount,
	nonNegativeAmount,
	bps,
	currency,
	paymentMethod,
	csvList,
	paginationQuery,
} = require('./common.js');
const { GatewayTxnKind, GatewayTxnStatus } = require('../types/gatewayOutcome.js');
const { PaymentMethods } = require('../types/paymentMethods.js');

/** Path parameter: any gateway-code-shaped string (an unknown code is a 404, not a 400). */
const gatewayCodeParam = Joi.object({
	gatewayCode: Joi.string()
		.trim()
		.lowercase()
		.pattern(/^[a-z0-9_]{1,40}$/)
		.required()
		.messages({ 'string.pattern.base': '{{#label}} must be a gateway code such as razorpay' }),
});

/** A fee model, or null = the gateway does not offer the method. */
const feeModel = Joi.object({
	percentBps: bps.required(),
	fixed: nonNegativeAmount.default(0),
}).allow(null);

const updateGatewaySchema = Joi.object({
	name: Joi.string().trim().min(1).max(80),
	description: Joi.string().trim().max(300).allow(''),
	enabled: Joi.boolean(),
	priority: Joi.number().integer().min(1).max(1000).strict(),
	supportedMethods: Joi.array().items(paymentMethod).unique().max(PaymentMethods.length),
	supportedCurrencies: Joi.array().items(currency).unique().max(10),
	fees: Joi.object(Object.fromEntries(PaymentMethods.map((method) => [method, feeModel]))).min(1),
	limits: Joi.object({
		minAmount: nonNegativeAmount,
		maxAmount: amount,
	})
		.min(1)
		.custom((value, helpers) => {
			if (value.minAmount != null && value.maxAmount != null && value.minAmount > value.maxAmount) {
				return helpers.message('limits.minAmount must be less than or equal to limits.maxAmount');
			}
			return value;
		}),
})
	.min(1)
	.messages({ 'object.min': 'Provide at least one field to update' });

const metricsQuerySchema = Joi.object({
	windowMinutes: Joi.number().integer().min(5).max(1440).default(60),
	method: paymentMethod,
});

const listDowntimesQuerySchema = Joi.object({
	...paginationQuery,
	isOpen: Joi.boolean(),
});

const listTransactionsQuerySchema = Joi.object({
	...paginationQuery,
	kind: csvList(Object.values(GatewayTxnKind)),
	status: csvList(Object.values(GatewayTxnStatus)),
	paymentId: id('payment'),
	settled: Joi.boolean(),
});

/** @returns validation of the `:gatewayCode` path parameter */
const validateGatewayCodeParam = (params) => runValidation(gatewayCodeParam, params, { query: true });
/** @returns validation of PATCH /core/gateways/:gatewayCode */
const validateUpdateGateway = (body) => runValidation(updateGatewaySchema, body);
/** @returns validation of GET /core/gateways/:gatewayCode/metrics */
const validateMetricsQuery = (query) => runValidation(metricsQuerySchema, query, { query: true });
/** @returns validation of GET /core/gateways/:gatewayCode/downtimes */
const validateListDowntimes = (query) => runValidation(listDowntimesQuerySchema, query, { query: true });
/** @returns validation of GET /core/gateways/:gatewayCode/transactions */
const validateListGatewayTransactions = (query) => runValidation(listTransactionsQuerySchema, query, { query: true });

module.exports = {
	validateGatewayCodeParam,
	validateUpdateGateway,
	validateMetricsQuery,
	validateListDowntimes,
	validateListGatewayTransactions,
};
