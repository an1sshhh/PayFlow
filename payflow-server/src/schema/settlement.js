const { Joi, runValidation, id, currency, csvList, isoDate, paginationQuery } = require('./common.js');
const { GatewayTxnKind } = require('../types/gatewayOutcome.js');
const { SettlementStatus } = require('../types/settlementStatus.js');

/** Gateway codes are checked against the database by the service (unknown -> 404 GATEWAY_NOT_FOUND). */
const gatewayCodeValue = Joi.string()
	.trim()
	.lowercase()
	.pattern(/^[a-z0-9_]{2,40}$/)
	.messages({ 'string.pattern.base': '{{#label}} must be a gateway code' });

const settlementIdParamSchema = Joi.object({ settlementId: id('settlement').required() });

const generateSettlementSchema = Joi.object({
	gatewayCode: gatewayCodeValue.required(),
	currency: currency.default('INR'),
	// Only what the gateway has already processed can be settled: the cut-off cannot be in the future.
	periodEnd: isoDate.max('now'),
});

const listSettlementsSchema = Joi.object({
	...paginationQuery,
	gatewayCode: gatewayCodeValue,
	status: csvList(Object.values(SettlementStatus)),
	currency,
});

const listSettlementItemsSchema = Joi.object({
	...paginationQuery,
	kind: csvList(Object.values(GatewayTxnKind)),
});

const pendingSettlementsSchema = Joi.object({ currency: currency.default('INR') });

/** Path parameter of /core/settlements/:settlementId[...]. */
const validateSettlementIdParam = (params) => runValidation(settlementIdParamSchema, params, { query: true });
/** Body of POST /core/settlements/generate. */
const validateGenerateSettlement = (body) => runValidation(generateSettlementSchema, body);
/** Query of GET /core/settlements. */
const validateListSettlements = (query) => runValidation(listSettlementsSchema, query, { query: true });
/** Query of GET /core/settlements/:settlementId/items. */
const validateListSettlementItems = (query) => runValidation(listSettlementItemsSchema, query, { query: true });
/** Query of GET /core/settlements/pending. */
const validatePendingSettlements = (query) => runValidation(pendingSettlementsSchema, query, { query: true });

module.exports = {
	validateSettlementIdParam,
	validateGenerateSettlement,
	validateListSettlements,
	validateListSettlementItems,
	validatePendingSettlements,
};
