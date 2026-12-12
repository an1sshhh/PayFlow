const { Joi, runValidation, id, csvList, isoDate, paginationQuery } = require('./common.js');
const { MAX_AMOUNT } = require('../shared/utils/money.js');
const {
	DiscrepancySeverity,
	DiscrepancyStatus,
	DiscrepancyType,
	ReconReportStatus,
	SimulatorAnomalyType,
} = require('../types/reconciliation.js');

/** The longest period one reconciliation run may cover. */
const MAX_PERIOD_DAYS = 31;
const MAX_PERIOD_MS = MAX_PERIOD_DAYS * 24 * 60 * 60 * 1000;

/** Gateway codes are checked against the database by the service (unknown -> 404 GATEWAY_NOT_FOUND). */
const gatewayCodeValue = Joi.string()
	.trim()
	.lowercase()
	.pattern(/^[a-z0-9_]{2,40}$/)
	.messages({ 'string.pattern.base': '{{#label}} must be a gateway code' });

const reportIdParamSchema = Joi.object({ reportId: id('reconciliationReport').required() });
const discrepancyIdParamSchema = Joi.object({ discrepancyId: id('reconciliationDiscrepancy').required() });

/** periodStart < periodEnd, at most MAX_PERIOD_DAYS apart (when both are given). */
const periodRule = (value, helpers) => {
	const { periodStart, periodEnd } = value;
	if (periodStart && periodEnd) {
		if (periodStart.getTime() >= periodEnd.getTime()) {
			return helpers.message('periodStart must be before periodEnd');
		}
		if (periodEnd.getTime() - periodStart.getTime() > MAX_PERIOD_MS) {
			return helpers.message(`the period may cover at most ${MAX_PERIOD_DAYS} days`);
		}
	}
	return value;
};

const startRunSchema = Joi.object({
	gatewayCodes: Joi.array().items(gatewayCodeValue).min(1).max(10).unique(),
	periodStart: isoDate,
	periodEnd: isoDate,
	// false = compare against gateway_transactions as they are, without pulling from the acquirers
	syncFirst: Joi.boolean(),
}).custom(periodRule);

const syncTransactionsSchema = Joi.object({
	gatewayCodes: Joi.array().items(gatewayCodeValue).min(1).max(10).unique(),
	periodStart: isoDate,
	periodEnd: isoDate,
}).custom(periodRule);

const listReportsSchema = Joi.object({
	...paginationQuery,
	status: csvList(Object.values(ReconReportStatus)),
	gatewayCode: gatewayCodeValue,
});

const discrepancyFilters = {
	type: csvList(Object.values(DiscrepancyType)),
	severity: csvList(Object.values(DiscrepancySeverity)),
	status: csvList(Object.values(DiscrepancyStatus)),
	gatewayCode: gatewayCodeValue,
};

const listReportDiscrepanciesSchema = Joi.object({ ...paginationQuery, ...discrepancyFilters });

const listDiscrepanciesSchema = Joi.object({
	...paginationQuery,
	...discrepancyFilters,
	reportId: id('reconciliationReport'),
	paymentId: id('payment'),
});

const updateDiscrepancySchema = Joi.object({
	status: Joi.string()
		.valid(...Object.values(DiscrepancyStatus))
		.required(),
	resolutionNote: Joi.string().trim().max(500).allow('', null),
});

const injectDiscrepancySchema = Joi.object({
	type: Joi.string()
		.valid(...Object.values(SimulatorAnomalyType))
		.required(),
	paymentId: id('payment').when('type', {
		is: SimulatorAnomalyType.MISSING_INTERNAL,
		then: Joi.optional(),
		otherwise: Joi.required(),
	}),
	delta: Joi.number().integer().min(1).max(MAX_AMOUNT).strict(),
	// MISSING_INTERNAL only: the gateway that gets the unknown transaction (default: first enabled one).
	gatewayCode: gatewayCodeValue.when('type', {
		is: SimulatorAnomalyType.MISSING_INTERNAL,
		then: Joi.optional(),
		otherwise: Joi.forbidden(),
	}),
});

/** Path parameter of /core/reconciliation/reports/:reportId[...]. */
const validateReportIdParam = (params) => runValidation(reportIdParamSchema, params, { query: true });
/** Path parameter of /core/reconciliation/discrepancies/:discrepancyId. */
const validateDiscrepancyIdParam = (params) => runValidation(discrepancyIdParamSchema, params, { query: true });
/** Body of POST /core/reconciliation/run. */
const validateStartRun = (body) => runValidation(startRunSchema, body);
/** Body of POST /core/reconciliation/sync. */
const validateSyncTransactions = (body) => runValidation(syncTransactionsSchema, body);
/** Query of GET /core/reconciliation/reports. */
const validateListReports = (query) => runValidation(listReportsSchema, query, { query: true });
/** Query of GET /core/reconciliation/reports/:reportId/discrepancies. */
const validateListReportDiscrepancies = (query) => runValidation(listReportDiscrepanciesSchema, query, { query: true });
/** Query of GET /core/reconciliation/discrepancies. */
const validateListDiscrepancies = (query) => runValidation(listDiscrepanciesSchema, query, { query: true });
/** Body of PATCH /core/reconciliation/discrepancies/:discrepancyId. */
const validateUpdateDiscrepancy = (body) => runValidation(updateDiscrepancySchema, body);
/** Body of POST /core/reconciliation/inject-discrepancy. */
const validateInjectDiscrepancy = (body) => runValidation(injectDiscrepancySchema, body);

module.exports = {
	MAX_PERIOD_DAYS,
	MAX_PERIOD_MS,
	validateReportIdParam,
	validateDiscrepancyIdParam,
	validateStartRun,
	validateSyncTransactions,
	validateListReports,
	validateListReportDiscrepancies,
	validateListDiscrepancies,
	validateUpdateDiscrepancy,
	validateInjectDiscrepancy,
};
