const { MAX_FIELDS, FIELD_KEY_PATTERN } = require('./acquirers.js');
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
	plainText,
} = require('./common.js');
const { statusCodeValue } = require('./statusCode.js');
const { GATEWAY_CODE_PATTERN, GatewayTxnKind, GatewayTxnStatus } = require('../types/gatewayOutcome.js');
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

const extraField = Joi.object({
	key: Joi.string()
		.trim()
		.pattern(FIELD_KEY_PATTERN)
		.invalid(...Object.getOwnPropertyNames(Object.prototype), 'prototype', 'then', 'toJSON')
		.required(),
	label: plainText(60).required(),
	secret: Joi.boolean().strict().required(),
	required: Joi.boolean().strict().required(),
	help: plainText(200).allow('').default(''),
});

/**
 * Words that can never be a gateway code: path segments of the gateway router (`options`,
 * `integrations`), the summary keys of the `/health` gateway check, which is keyed by client code
 * next to them (`registered`, `configured`), and `constructor` (objects keyed by gateway code).
 */
const RESERVED_GATEWAY_CODES = ['options', 'integrations', 'registered', 'configured', 'constructor'];

/**
 * POST /core/gateways - a credentials-only acquirer: its code, its name and its credential field
 * definitions. Nothing about routing (methods, currencies, fees, enabled) can be set here.
 */
const createGatewaySchema = Joi.object({
	code: Joi.string()
		.trim()
		.lowercase()
		.pattern(GATEWAY_CODE_PATTERN)
		.invalid(...RESERVED_GATEWAY_CODES)
		.required()
		.messages({
			'string.pattern.base':
				'{{#label}} must start with a letter and hold 2 to 40 lowercase letters, digits or underscores',
			'any.invalid': '{{#label}} is reserved',
		}),
	name: Joi.string().trim().min(1).max(80).required(),
	description: Joi.string().trim().max(300).allow('').default(''),
	extraCredentialFields: Joi.array().items(extraField).max(MAX_FIELDS).unique('key').default([]),
});

const updateGatewaySchema = Joi.object({
	extraCredentialFields: Joi.array().items(extraField).max(MAX_FIELDS).unique('key'),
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

/** Most rows a gateway status mapping may hold. */
const MAX_STATUS_MAPPINGS = 500;

const statusMappingRow = Joi.object({
	acquirerCode: Joi.string().trim().min(1).max(64).required(),
	transactionCode: Joi.string().trim().max(64).allow('').default(''),
	statusCode: statusCodeValue.required(),
	description: plainText(200).allow('').default(''),
});

const replaceStatusMappingSchema = Joi.object({
	mappings: Joi.array().items(statusMappingRow).max(MAX_STATUS_MAPPINGS).required(),
});

/** @returns {{ path: string, message: string }[]} one issue per row that repeats an earlier acquirerCode (case-insensitive) */
function duplicateAcquirerCodeIssues(mappings) {
	const seen = new Map();
	const issues = [];
	mappings.forEach((row, index) => {
		const key = row.acquirerCode.toLowerCase();
		if (seen.has(key)) {
			issues.push({
				path: `mappings.${index}.acquirerCode`,
				message: `mappings[${index}].acquirerCode repeats mappings[${seen.get(key)}].acquirerCode (compared case-insensitively)`,
			});
		} else {
			seen.set(key, index);
		}
	});
	return issues;
}

/**
 * PUT /core/gateways/:gatewayCode/status-mapping - shape of every row, and acquirer codes unique
 * within the list (case-insensitively). Whether each statusCode exists and is active is checked by
 * the service.
 */
function validateReplaceStatusMapping(body) {
	const validation = runValidation(replaceStatusMappingSchema, body);
	if (!validation.success) return validation;
	const issues = duplicateAcquirerCodeIssues(validation.data.mappings);
	if (issues.length === 0) return validation;
	return { success: false, message: issues[0].message, data: null, details: { issues } };
}

/** @returns validation of the `:gatewayCode` path parameter */
const validateGatewayCodeParam = (params) => runValidation(gatewayCodeParam, params, { query: true });
/** @returns validation of POST /core/gateways */
const validateCreateGateway = (body) => runValidation(createGatewaySchema, body);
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
	validateCreateGateway,
	validateUpdateGateway,
	validateMetricsQuery,
	validateListDowntimes,
	validateListGatewayTransactions,
	validateReplaceStatusMapping,
	MAX_STATUS_MAPPINGS,
};
