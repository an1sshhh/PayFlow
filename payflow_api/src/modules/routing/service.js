const engine = require('./engine.js');
const { listGateways } = require('../../database/dbo/gatewayDBO.js');
const { findMerchantById, getMerchantSettings } = require('../../database/dbo/merchantDBO.js');
const { withTransaction } = require('../../database/index.js');
const Gateway = require('../../database/models/gateway.js');
const RoutingRule = require('../../database/models/routingRule.js');
const { RuleScope } = require('../../schema/routing.js');
const { logType } = require('../../shared/loggers/types.js');
const { recordActivity } = require('../../shared/utils/activity.js');
const { extraLogger } = require('../../shared/utils/logger.js');
const { dateRangeFilter, paginate, parsePagination, parseSort } = require('../../shared/utils/pagination.js');
const { created, fail, ok, page } = require('../../shared/utils/serviceResult.js');
const { ActivityActions, ActivityResourceTypes } = require('../../types/activityActions.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');
const { ErrorCodes } = require('../../types/errorCodes.js');
const {
	CircuitState,
	GatewayOutcome,
	HealthStatus,
	isRetryableGatewayError,
} = require('../../types/gatewayOutcome.js');
const { DEFAULT_CURRENCY, PaymentMethod } = require('../../types/paymentMethods.js');
const { RoutingStrategy } = require('../../types/routingStrategy.js');
const { StepStatus } = require('../../types/stepStatus.js');
const circuitBreaker = require('../gateway/circuitBreaker.js');
const metrics = require('../gateway/metrics.js');
const { GatewayFactory } = require('../payment/gateways/GatewayFactory.js');

/** Sortable fields of the rule list. */
const RULE_SORT_FIELDS = ['priority', 'createdAt', 'name'];

/** The four strategies, for the panel's drop-downs (GET /core/routing/strategies). */
const STRATEGY_CATALOG = Object.freeze([
	{
		strategy: RoutingStrategy.SUCCESS_RATE,
		label: 'Success rate',
		description:
			'Highest recent authorization success rate first, smoothed so that a gateway with little traffic is not over- or under-rated.',
	},
	{
		strategy: RoutingStrategy.LOWEST_COST,
		label: 'Lowest cost',
		description: 'Lowest estimated gateway fee for this amount and payment method first.',
	},
	{
		strategy: RoutingStrategy.PRIORITY,
		label: 'Priority',
		description: "Fixed order: the rule's preferred gateways first, then the platform priority of each gateway.",
	},
	{
		strategy: RoutingStrategy.WEIGHTED,
		label: 'Weighted score',
		description:
			'Weighted blend of success rate, cost, latency and priority, with weights from the rule or the merchant.',
	},
]);

/* ------------------------------------------------------------------ smart routing */

/**
 * @typedef {object} RoutingInput
 * @property {string} merchantId
 * @property {number} amount                 minor units
 * @property {string} currency               Currency
 * @property {string} method                 PaymentMethod
 * @property {string|null} [cardNetwork]     CardNetwork (card payments)
 * @property {string|null} [strategyOverride] RoutingStrategy from the request (routing.strategy)
 * @property {string|null} [preferredGateway] gateway code from the request; moved to rank 1 when eligible
 * @property {string[]} [excludeGateways]    gateway codes that must not be candidates
 * @property {string|null} [paymentId]       for logging
 * @property {boolean} [dryRun]              true = do not touch rule match counters (simulate endpoint)
 */

/**
 * @typedef {object} RoutingCandidate
 * @property {string} gatewayCode
 * @property {number} rank            1-based; the fallback order
 * @property {number} score           0-1, higher is better, 4 decimals
 * @property {number} successRate     0-1 (smoothed, see contract 12.2)
 * @property {number} sampleSize      attempts with a known result in the window
 * @property {number} avgLatencyMs
 * @property {number} estimatedFee    gateway fee in minor units for this amount + method
 * @property {number} costBps         estimatedFee in basis points of the amount
 * @property {number} priority        effective priority (1 = most preferred)
 * @property {string} healthStatus    HealthStatus
 * @property {string} circuitState    CircuitState
 * @property {string[]} reasons       human readable explanation of the score
 */

/**
 * @typedef {object} RoutingDecision
 * @property {string} strategy        RoutingStrategy that was applied
 * @property {string} source          RoutingSource: where the strategy came from
 * @property {string|null} ruleId     matched RoutingRule
 * @property {string|null} ruleName
 * @property {{ successRate: number, cost: number, latency: number, priority: number }|null} weights
 *           weights used (WEIGHTED strategy), else null
 * @property {string|null} selected   gateway code of candidates[0], null when there is none
 * @property {RoutingCandidate[]} candidates ranked; candidates[0] is tried first
 * @property {{ gatewayCode: string, reason: string, detail: string }[]} rejected
 *           gateways that are not candidates and why (RoutingRejectionReason)
 * @property {string} decidedAt       ISO-8601
 * @property {number} evaluationMs
 */

/** @private side effects of a real (not dry-run) decision; never fails the decision */
async function applyDecisionEffects(ranked, input, ctx, now) {
	try {
		if (ranked.rule) {
			await RoutingRule.updateOne(
				{ _id: ranked.rule._id },
				{ $inc: { matchCount: 1 }, $set: { lastMatchedAt: now } }
			).exec();
		}
		for (const code of ranked.probes) {
			if (await circuitBreaker.markHalfOpen(code, { now, reqId: ctx?.requestId })) {
				const candidate = ranked.candidates.find((entry) => entry.gatewayCode === code);
				if (candidate) candidate.circuitState = CircuitState.HALF_OPEN;
			}
		}
	} catch (error) {
		extraLogger(
			ctx?.requestId,
			{ merchantId: input.merchantId, paymentId: input.paymentId },
			{ message: 'routing side effects could not be stored', error: error?.message },
			StepStatus.ROUTING_DECIDED,
			logType.warn
		);
	}
}

/**
 * Smart routing: ranks the gateways that can process a payment.
 * Called by payment/service.js for every new payment, and by the simulate endpoint (dryRun).
 * "No gateway available" is NOT a failure: the result is a success whose `candidates` is empty.
 *
 * @param {RoutingInput} input
 * @param {import('../../shared/utils/context').RequestContext} [ctx]
 * @returns {Promise<{ success: true, statusCode: 200, message: string, data: RoutingDecision }
 *          | { success: false, statusCode: number, message: string, data: null, code: string, details: object|null }>}
 *          fails only for MERCHANT_NOT_FOUND (404)
 */
async function rankGateways(input, ctx) {
	const startedAt = Date.now();
	const merchant = input?.merchantId ? await findMerchantById(input.merchantId) : null;
	if (!merchant) {
		return fail(HttpStatus.NOT_FOUND, 'Merchant not found', ErrorCodes.MERCHANT_NOT_FOUND, {
			resource: 'Merchant',
			id: input?.merchantId ?? null,
		});
	}

	const now = new Date();
	const [settings, gatewayRows, rules] = await Promise.all([
		getMerchantSettings(merchant._id),
		listGateways(),
		RoutingRule.find({ merchantId: { $in: [merchant._id, null] }, enabled: true })
			.lean()
			.exec(),
	]);
	// A gateway row without a registered client, or whose client has no credentials (Razorpay
	// without keys), is never a candidate (GATEWAY_NOT_CONFIGURED).
	const gateways = gatewayRows.map((gateway) => ({
		...gateway,
		configured: GatewayFactory.isConfigured(gateway.code),
		configurationStatus: GatewayFactory.has(gateway.code)
			? (GatewayFactory.getClient(gateway.code).configurationStatus()?.status ?? null)
			: 'no client registered',
	}));
	const routingInput = {
		amount: input.amount,
		currency: input.currency ?? settings.defaultCurrency ?? DEFAULT_CURRENCY,
		method: input.method,
		cardNetwork: input.cardNetwork ?? null,
		strategyOverride: input.strategyOverride ?? null,
		preferredGateway: input.preferredGateway ?? null,
		excludeGateways: input.excludeGateways ?? [],
	};
	const statsByCode = await metrics.windowStats(
		gateways.map((gateway) => gateway.code),
		{ method: routingInput.method, now }
	);
	const ranked = engine.rankGateways({ gateways, settings, rules, input: routingInput, statsByCode, now });
	if (!input.dryRun) await applyDecisionEffects(ranked, input, ctx, now);

	/** @type {RoutingDecision} */
	const decision = {
		strategy: ranked.strategy,
		source: ranked.source,
		ruleId: ranked.rule?._id ?? null,
		ruleName: ranked.rule?.name ?? null,
		weights: ranked.weights,
		selected: ranked.candidates[0]?.gatewayCode ?? null,
		candidates: ranked.candidates,
		rejected: ranked.rejected,
		decidedAt: now.toISOString(),
		evaluationMs: Date.now() - startedAt,
	};

	extraLogger(
		ctx?.requestId,
		{
			merchantId: merchant._id,
			paymentId: input.paymentId ?? undefined,
			amount: input.amount,
			currency: routingInput.currency,
		},
		{
			dryRun: input.dryRun === true,
			method: routingInput.method,
			strategy: decision.strategy,
			source: decision.source,
			ruleId: decision.ruleId,
			order: decision.candidates.map((candidate) => `${candidate.gatewayCode}:${candidate.score}`),
			rejected: decision.rejected.map((entry) => `${entry.gatewayCode}:${entry.reason}`),
			evaluationMs: decision.evaluationMs,
		},
		StepStatus.ROUTING_DECIDED,
		decision.selected ? logType.info : logType.warn
	);

	const message = decision.selected
		? `${decision.candidates.length} gateway(s) can process this payment; ${decision.selected} is tried first`
		: 'No gateway can process this payment right now: every gateway was rejected (see rejected[] for the reasons)';
	return ok(decision, message);
}

/**
 * @typedef {object} OutcomeReport
 * @property {string} gatewayCode
 * @property {string} method           PaymentMethod
 * @property {'SUCCESS'|'FAILED'|'PENDING'|'TIMEOUT'} outcome GatewayOutcome of the AUTHORIZE call
 * @property {boolean} [retryable]     GatewayResult.retryable (FAILED only)
 * @property {string|null} [errorCode] GatewayErrorCode
 * @property {number} latencyMs
 * @property {number} [amount]         minor units
 * @property {string|null} [paymentId]
 * @property {string|null} [attemptId]
 */

/**
 * Feeds the result of one authorize attempt back into the gateway metrics and the circuit
 * breaker. Called by payment/service.js after EVERY authorize call. Never throws and never
 * fails: a metrics problem must not fail a payment.
 *
 * @param {OutcomeReport} report
 * @returns {Promise<{ success: true, statusCode: 200, message: string,
 *           data: { gatewayCode: string, circuitState: string, healthStatus: string } }>}
 */
async function reportOutcome(report) {
	const gatewayCode = report?.gatewayCode ?? null;
	try {
		if (gatewayCode && Object.values(GatewayOutcome).includes(report.outcome)) {
			const retryable =
				report.outcome === GatewayOutcome.FAILED
					? (report.retryable ?? isRetryableGatewayError(report.errorCode ?? null))
					: report.outcome === GatewayOutcome.TIMEOUT;
			if (report.method) {
				await metrics.recordAttempt({ ...report, retryable });
			}
			const isFailure =
				report.outcome === GatewayOutcome.TIMEOUT || (report.outcome === GatewayOutcome.FAILED && retryable);
			const options = { errorCode: report.errorCode ?? null, reqId: report.paymentId ?? '' };
			if (isFailure) await circuitBreaker.recordFailure(gatewayCode, options);
			else await circuitBreaker.recordSuccess(gatewayCode, options);
		}
	} catch (error) {
		extraLogger(
			report?.paymentId ?? '',
			{ paymentId: report?.paymentId ?? undefined, gatewayCode },
			{
				message: 'gateway outcome could not be recorded',
				gatewayCode,
				outcome: report?.outcome,
				error: error?.message,
			},
			StepStatus.GATEWAY_RESPONSE,
			logType.error
		);
	}

	let gateway = null;
	try {
		gateway = gatewayCode ? await Gateway.findOne({ code: gatewayCode }).select('health circuit').lean().exec() : null;
	} catch {
		gateway = null;
	}
	return ok(
		{
			gatewayCode,
			circuitState: gateway?.circuit?.state ?? CircuitState.CLOSED,
			healthStatus: gateway?.health?.status ?? HealthStatus.UP,
		},
		'Outcome recorded'
	);
}

/* ------------------------------------------------------------------ routing rules */

/** @private rules the caller may see: its merchant's and the global ones (admins: per scope) */
function visibilityFilter(scope, merchantId) {
	if (scope === RuleScope.GLOBAL) return { merchantId: null };
	if (merchantId) return scope === RuleScope.MERCHANT ? { merchantId } : { merchantId: { $in: [merchantId, null] } };
	return scope === RuleScope.MERCHANT ? { merchantId: { $ne: null } } : {};
}

/** @private */
function notFound(ruleId) {
	return fail(HttpStatus.NOT_FOUND, 'Routing rule not found', ErrorCodes.NOT_FOUND, {
		resource: 'RoutingRule',
		id: ruleId,
	});
}

/** @private loads a rule the caller may see, or the failure to return */
async function loadVisibleRule(ruleId, ctx) {
	const rule = await RoutingRule.findById(ruleId).lean().exec();
	if (!rule) return { failure: notFound(ruleId) };
	if (ctx?.merchantId && rule.merchantId !== null && rule.merchantId !== ctx.merchantId) {
		return { failure: notFound(ruleId) };
	}
	return { rule };
}

/** @private loads a rule the caller may change */
async function loadWritableRule(ruleId, ctx) {
	const loaded = await loadVisibleRule(ruleId, ctx);
	if (loaded.failure) return loaded;
	if (loaded.rule.merchantId === null && !ctx?.isAdmin) {
		return {
			failure: fail(
				HttpStatus.FORBIDDEN,
				'Global routing rules can only be changed by an admin',
				ErrorCodes.FORBIDDEN,
				{
					ruleId,
				}
			),
		};
	}
	return loaded;
}

/**
 * The checks of docs/CONTRACT.md 13.7 that need the whole rule (and the gateway registry).
 * @param {object} rule merged rule fields
 * @returns {Promise<{ path: string, message: string }[]>}
 */
async function ruleIssues(rule) {
	const issues = [];
	const conditions = rule.conditions ?? {};
	if (conditions.amountMin != null && conditions.amountMax != null && conditions.amountMin > conditions.amountMax) {
		issues.push({
			path: 'conditions.amountMax',
			message: 'conditions.amountMax must be greater than or equal to amountMin',
		});
	}
	if (
		conditions.cardNetworks?.length > 0 &&
		conditions.methods?.length > 0 &&
		!conditions.methods.includes(PaymentMethod.CARD)
	) {
		issues.push({
			path: 'conditions.cardNetworks',
			message: 'conditions.cardNetworks requires card in conditions.methods',
		});
	}

	const known = new Set((await Gateway.find({}).select('code').lean().exec()).map((gateway) => gateway.code));
	for (const field of ['preferredGateways', 'forcedGateways', 'blockedGateways']) {
		const unknown = (rule[field] ?? []).filter((code) => !known.has(code));
		if (unknown.length > 0)
			issues.push({ path: field, message: `${field} contains unknown gateway(s): ${unknown.join(', ')}` });
	}
	const blocked = new Set(rule.blockedGateways ?? []);
	const forcedAndBlocked = (rule.forcedGateways ?? []).filter((code) => blocked.has(code));
	if (forcedAndBlocked.length > 0) {
		issues.push({
			path: 'blockedGateways',
			message: `Gateway(s) both forced and blocked: ${forcedAndBlocked.join(', ')}`,
		});
	}
	const preferredAndBlocked = (rule.preferredGateways ?? []).filter((code) => blocked.has(code));
	if (preferredAndBlocked.length > 0) {
		issues.push({
			path: 'preferredGateways',
			message: `Preferred gateway(s) are blocked: ${preferredAndBlocked.join(', ')}`,
		});
	}
	if (rule.strategy === RoutingStrategy.WEIGHTED && !engine.usableWeights(rule.weights)) {
		issues.push({ path: 'weights', message: 'The WEIGHTED strategy needs weights whose sum is greater than 0' });
	}
	return issues;
}

/** @private 422 INVALID_ROUTING_RULE */
function invalidRule(issues) {
	return fail(HttpStatus.UNPROCESSABLE_ENTITY, issues[0].message, ErrorCodes.INVALID_ROUTING_RULE, { issues });
}

/** @private full conditions object with every key present */
function normalizeConditions(conditions = {}) {
	return {
		amountMin: conditions.amountMin ?? null,
		amountMax: conditions.amountMax ?? null,
		methods: conditions.methods ?? [],
		currencies: conditions.currencies ?? [],
		cardNetworks: conditions.cardNetworks ?? [],
	};
}

/**
 * GET /core/routing/rules - paginated; merchant users see their own and the global rules.
 * @param {object} query validated query (validateListRoutingRules)
 * @param {import('../../shared/utils/context').RequestContext} ctx
 */
async function listRoutingRules(query, ctx) {
	const { sort } = parseSort(query.sort, RULE_SORT_FIELDS, 'priority');
	if (!sort) {
		return fail(
			HttpStatus.BAD_REQUEST,
			`sort must be one of ${RULE_SORT_FIELDS.join(', ')}`,
			ErrorCodes.VALIDATION_ERROR,
			{
				issues: [
					{ path: 'sort', message: `sort must be one of ${RULE_SORT_FIELDS.join(', ')} (prefix - for descending)` },
				],
			}
		);
	}
	const filter = {
		...visibilityFilter(query.scope ?? RuleScope.ALL, ctx.merchantId),
		...dateRangeFilter(query.from, query.to),
	};
	if (typeof query.enabled === 'boolean') filter.enabled = query.enabled;
	if (query.strategy?.length > 0) filter.strategy = { $in: query.strategy };
	const { page: pageNumber, limit } = parsePagination(query);
	const { items, pagination } = await paginate(RoutingRule, filter, { page: pageNumber, limit, sort });
	return page(items, pagination);
}

/**
 * GET /core/routing/rules/:ruleId
 * @param {string} ruleId
 * @param {import('../../shared/utils/context').RequestContext} ctx
 */
async function getRoutingRule(ruleId, ctx) {
	const { rule, failure } = await loadVisibleRule(ruleId, ctx);
	return failure ?? ok(rule);
}

/**
 * POST /core/routing/rules - the rule belongs to the caller's merchant; an admin without a
 * selected merchant creates a global rule.
 * @param {object} input validated RoutingRuleInput
 * @param {import('../../shared/utils/context').RequestContext} ctx
 */
async function createRoutingRule(input, ctx) {
	const merchantId = ctx.merchantId ?? null;
	if (!merchantId && !ctx.isAdmin) {
		return fail(
			HttpStatus.BAD_REQUEST,
			'A merchant is required to create a routing rule',
			ErrorCodes.MERCHANT_REQUIRED
		);
	}
	const doc = {
		merchantId,
		name: input.name,
		description: input.description ?? '',
		enabled: input.enabled ?? true,
		priority: input.priority,
		conditions: normalizeConditions(input.conditions),
		strategy: input.strategy,
		preferredGateways: input.preferredGateways ?? [],
		forcedGateways: input.forcedGateways ?? [],
		blockedGateways: input.blockedGateways ?? [],
		weights: input.weights ?? null,
		createdBy: ctx.actor?.id ?? null,
	};
	const issues = await ruleIssues(doc);
	if (issues.length > 0) return invalidRule(issues);

	const rule = await withTransaction(async (session) => {
		const [stored] = await RoutingRule.create([doc], { session });
		await recordActivity({
			ctx,
			action: ActivityActions.ROUTING_RULE_CREATED,
			resourceType: ActivityResourceTypes.ROUTING_RULE,
			resourceId: stored._id,
			merchantId,
			description: `Routing rule "${stored.name}" created${merchantId ? '' : ' (global)'}`,
			changes: { before: null, after: stored.toObject() },
			session,
		});
		return stored.toObject();
	});
	return created(rule, 'Routing rule created');
}

/**
 * PATCH /core/routing/rules/:ruleId - `conditions` merge per key, other fields replace.
 * @param {string} ruleId
 * @param {object} input validated partial RoutingRuleInput
 * @param {import('../../shared/utils/context').RequestContext} ctx
 */
async function updateRoutingRule(ruleId, input, ctx) {
	const { rule, failure } = await loadWritableRule(ruleId, ctx);
	if (failure) return failure;

	const set = { ...input };
	if (input.conditions) set.conditions = normalizeConditions({ ...rule.conditions, ...input.conditions });
	if (input.description === null) set.description = '';
	const merged = { ...rule, ...set };
	const issues = await ruleIssues(merged);
	if (issues.length > 0) return invalidRule(issues);

	const updated = await withTransaction(async (session) => {
		const after = await RoutingRule.findOneAndUpdate(
			{ _id: ruleId },
			{ $set: set },
			{ returnDocument: 'after', session }
		)
			.lean()
			.exec();
		if (!after) return null;
		await recordActivity({
			ctx,
			action: ActivityActions.ROUTING_RULE_UPDATED,
			resourceType: ActivityResourceTypes.ROUTING_RULE,
			resourceId: ruleId,
			merchantId: rule.merchantId,
			description: `Routing rule "${after.name}" updated`,
			changes: { before: rule, after },
			session,
		});
		return after;
	});
	return updated ? ok(updated, 'Routing rule updated') : notFound(ruleId);
}

/**
 * DELETE /core/routing/rules/:ruleId
 * @param {string} ruleId
 * @param {import('../../shared/utils/context').RequestContext} ctx
 */
async function deleteRoutingRule(ruleId, ctx) {
	const { rule, failure } = await loadWritableRule(ruleId, ctx);
	if (failure) return failure;
	const deleted = await withTransaction(async (session) => {
		const result = await RoutingRule.deleteOne({ _id: ruleId }, { session }).exec();
		if (result.deletedCount !== 1) return false;
		await recordActivity({
			ctx,
			action: ActivityActions.ROUTING_RULE_DELETED,
			resourceType: ActivityResourceTypes.ROUTING_RULE,
			resourceId: ruleId,
			merchantId: rule.merchantId,
			description: `Routing rule "${rule.name}" deleted`,
			changes: { before: rule, after: null },
			session,
		});
		return true;
	});
	return deleted ? ok({ id: ruleId }, 'Routing rule deleted') : notFound(ruleId);
}

/**
 * POST /core/routing/simulate - dry run of rankGateways for the caller's merchant: nothing is
 * stored, no counter moves, no circuit changes.
 * @param {object} input validated simulate body
 * @param {import('../../shared/utils/context').RequestContext} ctx
 */
async function simulateRouting(input, ctx) {
	return rankGateways(
		{
			merchantId: ctx.merchantId,
			amount: input.amount,
			currency: input.currency ?? null,
			method: input.method,
			cardNetwork: input.cardNetwork ?? null,
			strategyOverride: input.strategy ?? null,
			preferredGateway: input.preferredGateway ?? null,
			excludeGateways: input.excludeGateways ?? [],
			dryRun: true,
		},
		ctx
	);
}

/** GET /core/routing/strategies */
async function listRoutingStrategies() {
	return ok(STRATEGY_CATALOG.map((entry) => ({ ...entry })));
}

Object.assign(module.exports, {
	rankGateways,
	reportOutcome,
	listRoutingRules,
	getRoutingRule,
	createRoutingRule,
	updateRoutingRule,
	deleteRoutingRule,
	simulateRouting,
	listRoutingStrategies,
});
