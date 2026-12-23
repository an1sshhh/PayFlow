const {
	Joi,
	runValidation,
	id,
	amount,
	nonNegativeAmount,
	currency,
	paymentMethod,
	cardNetwork,
	gatewayCode,
	MAX_GATEWAY_LIST,
	paginationQuery,
} = require('./common.js');
const { CardNetworks, Currencies, PaymentMethods } = require('../types/paymentMethods.js');
const { RoutingStrategy } = require('../types/routingStrategy.js');

/** Who a rule list shows: the merchant's own rules, the global ones, or both. */
const RuleScope = Object.freeze({ MERCHANT: 'merchant', GLOBAL: 'global', ALL: 'all' });

// Routing is manual only: a rule's strategy is always PRIORITY (accepted for older clients).
const strategy = Joi.string().trim().uppercase().valid(RoutingStrategy.PRIORITY);
const gatewayList = Joi.array().items(gatewayCode).unique().max(MAX_GATEWAY_LIST);

const conditionsSchema = Joi.object({
	amountMin: nonNegativeAmount.allow(null),
	amountMax: amount.allow(null),
	methods: Joi.array().items(paymentMethod).unique().max(PaymentMethods.length),
	currencies: Joi.array().items(currency).unique().max(Currencies.length),
	cardNetworks: Joi.array().items(cardNetwork).unique().max(CardNetworks.length),
});

/** Fields of RoutingRuleInput (docs/CONTRACT.md 13.7). */
const ruleFields = {
	name: Joi.string().trim().min(1).max(80),
	description: Joi.string().trim().max(500).allow('', null),
	enabled: Joi.boolean(),
	priority: Joi.number().integer().min(1).max(1000).strict(),
	conditions: conditionsSchema,
	strategy,
	preferredGateways: gatewayList,
	forcedGateways: gatewayList,
	blockedGateways: gatewayList,
};

const createRuleSchema = Joi.object({
	...ruleFields,
	name: ruleFields.name.required(),
	priority: ruleFields.priority.required(),
	enabled: ruleFields.enabled.default(true),
});

const updateRuleSchema = Joi.object(ruleFields)
	.min(1)
	.messages({ 'object.min': 'Provide at least one field to update' });

const ruleIdParam = Joi.object({ ruleId: id('routingRule').required() });

const listRulesQuerySchema = Joi.object({
	...paginationQuery,
	enabled: Joi.boolean(),
	scope: Joi.string()
		.lowercase()
		.valid(...Object.values(RuleScope))
		.default(RuleScope.ALL),
});

const simulateSchema = Joi.object({
	amount: amount.required(),
	currency,
	method: paymentMethod.required(),
	cardNetwork: cardNetwork.allow(null),
	preferredGateway: gatewayCode.allow(null),
	excludeGateways: gatewayList,
});

/** @returns validation of POST /core/routing/rules */
const validateCreateRoutingRule = (body) => runValidation(createRuleSchema, body);
/** @returns validation of PATCH /core/routing/rules/:ruleId */
const validateUpdateRoutingRule = (body) => runValidation(updateRuleSchema, body);
/** @returns validation of the `:ruleId` path parameter */
const validateRuleIdParam = (params) => runValidation(ruleIdParam, params, { query: true });
/** @returns validation of GET /core/routing/rules */
const validateListRoutingRules = (query) => runValidation(listRulesQuerySchema, query, { query: true });
/** @returns validation of POST /core/routing/simulate */
const validateSimulateRouting = (body) => runValidation(simulateSchema, body);

module.exports = {
	RuleScope,
	validateCreateRoutingRule,
	validateUpdateRoutingRule,
	validateRuleIdParam,
	validateListRoutingRules,
	validateSimulateRouting,
};
