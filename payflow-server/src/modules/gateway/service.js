const circuitBreaker = require('./circuitBreaker.js');
const { credentialFields, fieldError } = require('./credentialFields.js');
const { registerCredentialsOnlyClient } = require('./credentialsOnly.js');
const { probeGateway } = require('./healthMonitor.js');
const { buildGatewayMetrics } = require('./metrics.js');
const ApiError = require('../../core/ApiError.js');
const {
	DEFAULT_GATEWAYS,
	findGatewayByCode,
	listGateways,
	withGatewayDefaults,
} = require('../../database/dbo/gatewayDBO.js');
const { isDuplicateKeyError, withTransaction } = require('../../database/index.js');
const Gateway = require('../../database/models/gateway.js');
const GatewayDowntime = require('../../database/models/gatewayDowntime.js');
const GatewayTransaction = require('../../database/models/gatewayTransaction.js');
const { recordActivity } = require('../../shared/utils/activity.js');
const { dateRangeFilter, paginate, parsePagination, parseSort } = require('../../shared/utils/pagination.js');
const { created, fail, ok, page } = require('../../shared/utils/serviceResult.js');
const { ActivityActions, ActivityResourceTypes } = require('../../types/activityActions.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');
const { ErrorCodes } = require('../../types/errorCodes.js');
const { PaymentMethods } = require('../../types/paymentMethods.js');
const CredentialsOnlyClient = require('../payment/gateways/credentialsOnly/index.js');
const { GatewayFactory } = require('../payment/gateways/GatewayFactory.js');

/** Top-level gateway fields PATCH /core/gateways/:gatewayCode replaces as a whole. */
const REPLACED_FIELDS = [
	'extraCredentialFields',
	'name',
	'description',
	'enabled',
	'priority',
	'supportedMethods',
	'supportedCurrencies',
];
const DOWNTIME_SORT_FIELDS = ['startedAt'];
const TRANSACTION_SORT_FIELDS = ['createdAt', 'amount'];

/** @private 404 GATEWAY_NOT_FOUND */
function gatewayNotFound(gatewayCode) {
	return fail(HttpStatus.NOT_FOUND, `Gateway "${gatewayCode}" not found`, ErrorCodes.GATEWAY_NOT_FOUND, {
		resource: 'Gateway',
		id: gatewayCode,
	});
}

/** @private 409 GATEWAY_ALREADY_EXISTS */
function gatewayAlreadyExists(gatewayCode) {
	return fail(
		HttpStatus.CONFLICT,
		`A gateway with the code "${gatewayCode}" already exists`,
		ErrorCodes.GATEWAY_ALREADY_EXISTS,
		{ field: 'code', value: gatewayCode }
	);
}

/** @private 400 for a sort field that is not whitelisted */
function badSort(allowed) {
	const message = `sort must be one of ${allowed.join(', ')} (prefix - for descending)`;
	return fail(HttpStatus.BAD_REQUEST, message, ErrorCodes.VALIDATION_ERROR, { issues: [{ path: 'sort', message }] });
}

/** @private records a gateway change in the activity log (gateways are platform-wide: no merchant) */
function gatewayActivity(ctx, action, gateway, description, changes, session) {
	return recordActivity({
		ctx,
		action,
		resourceType: ActivityResourceTypes.GATEWAY,
		resourceId: gateway._id,
		merchantId: null,
		description,
		changes,
		session,
	});
}

/**
 * A gateway row as the panel sees it: plus `configuration` - whether its client is registered
 * and has its credentials ({ configured, status, mode? }; never a secret).
 */
function withConfiguration(gateway) {
	const configuration = GatewayFactory.has(gateway.code)
		? GatewayFactory.getClient(gateway.code).configurationStatus()
		: { configured: false, status: 'no client registered' };
	return { ...gateway, configuration };
}

/**
 * GET /core/gateways/options - `{ code, name, enabled }` of every gateway, for pickers open to
 * every role. Nothing else of the registry (fees, limits, health, circuit) is exposed.
 */
async function listGatewayOptions() {
	return ok((await listGateways()).map(({ code, name, enabled }) => ({ code, name, enabled })));
}

/**
 * GET /core/gateways/integrations - what the panel needs to configure each registered gateway
 * client: `{ code, name, usesMerchantCredentials, credentialFields, statusCodes }`, ordered by code. `credentialFields` is
 * the manually configured declarations (the fields of a merchant acquirer entry's `credentials`; never a value);
 * `statusCodes` the raw codes the client can report (`acquirerStatusCodes`), the left-hand side
 * of the gateway status mapping. `name` is the gateway row's name (the code when there is none).
 */
async function listGatewayIntegrations() {
	const gateways = new Map([...DEFAULT_GATEWAYS, ...(await listGateways())].map((gateway) => [gateway.code, gateway]));
	const integrations = GatewayFactory.listClients()
		.map((client) => ({
			code: client.code,
			name: gateways.get(client.code)?.name ?? client.code,
			usesMerchantCredentials: client.usesMerchantCredentials,
			credentialFields: credentialFields(client, gateways.get(client.code)),
			statusCodes: (client.constructor.acquirerStatusCodes ?? []).map(({ code, description }) => ({
				code,
				description,
			})),
		}))
		.sort((a, b) => a.code.localeCompare(b.code));
	return ok(integrations);
}

/** GET /core/gateways - every gateway, ordered by priority (not paginated). */
async function listAllGateways() {
	return ok((await listGateways()).map(withConfiguration));
}

/**
 * GET /core/gateways/:gatewayCode
 * @param {string} gatewayCode
 */
async function getGateway(gatewayCode) {
	const gateway = await findGatewayByCode(gatewayCode);
	return gateway ? ok(withConfiguration(gateway)) : gatewayNotFound(gatewayCode);
}

/**
 * POST /core/gateways (super admin) - creates a CREDENTIALS-ONLY acquirer: a gateway row
 * (`credentialsOnly: true`, disabled, no methods, currencies or fees) holding credential field
 * definitions, served by the generic CredentialsOnlyClient. Merchants can then store their values
 * for it; it can never take a payment, be routed, probed or synced until a real client is written
 * for its code (docs/ACQUIRERS.md).
 *
 * The client is registered in THIS process after the commit; other API processes register it at
 * their next boot (registerCredentialsOnlyGateways).
 *
 * @param {{ code: string, name: string, description: string, extraCredentialFields: object[] }} input
 *        validated body (validateCreateGateway)
 * @param {import('../../shared/utils/context').RequestContext} ctx
 */
async function createGateway(input, ctx) {
	const { code } = input;
	// A code that already has a client (Razorpay, an onboarded acquirer) is taken even without a row.
	if (GatewayFactory.has(code) || (await findGatewayByCode(code))) return gatewayAlreadyExists(code);

	// Same rules as PATCH, against the client the acquirer will get (not registered yet).
	const message = await fieldError(
		new CredentialsOnlyClient(code),
		{ code, extraCredentialFields: [] },
		input.extraCredentialFields
	);
	if (message) {
		return fail(HttpStatus.BAD_REQUEST, message, ErrorCodes.VALIDATION_ERROR, {
			issues: [{ path: 'extraCredentialFields', message }],
		});
	}

	const definition = {
		code,
		name: input.name,
		description: input.description,
		credentialsOnly: true,
		enabled: false,
		priority: 100,
		supportedMethods: [],
		supportedCurrencies: [],
		extraCredentialFields: input.extraCredentialFields,
	};
	try {
		await withTransaction(async (session) => {
			const [gateway] = await Gateway.create([definition], { session });
			await gatewayActivity(
				ctx,
				ActivityActions.GATEWAY_CREATED,
				gateway,
				`Gateway ${code} created (credentials only)`,
				{ before: null, after: definition },
				session
			);
		});
	} catch (error) {
		// Two requests created the same code at the same moment: the unique index let one through.
		if (isDuplicateKeyError(error)) return gatewayAlreadyExists(code);
		throw error;
	}

	registerCredentialsOnlyClient(code);
	return created(withConfiguration(await findGatewayByCode(code)), 'Gateway created');
}

/**
 * PATCH /core/gateways/:gatewayCode - commercial and routing settings. `fees` and `limits` merge
 * per key; the other fields replace.
 * @param {string} gatewayCode
 * @param {object} input validated body (validateUpdateGateway)
 * @param {import('../../shared/utils/context').RequestContext} ctx
 */
async function updateGateway(gatewayCode, input, ctx) {
	const before = await findGatewayByCode(gatewayCode);
	if (!before) return gatewayNotFound(gatewayCode);

	if (input.extraCredentialFields) {
		const client = GatewayFactory.has(gatewayCode) ? GatewayFactory.getClient(gatewayCode) : null;
		const message = await fieldError(client, before, input.extraCredentialFields);
		if (message)
			return fail(HttpStatus.BAD_REQUEST, message, ErrorCodes.VALIDATION_ERROR, {
				issues: [{ path: 'extraCredentialFields', message }],
			});
	}
	const set = {};
	for (const field of REPLACED_FIELDS) {
		if (input[field] !== undefined) set[field] = input[field];
	}
	for (const method of PaymentMethods) {
		if (input.fees && input.fees[method] !== undefined) set[`fees.${method}`] = input.fees[method];
	}
	const limits = { ...before.limits, ...(input.limits ?? {}) };
	if (input.limits) {
		if (limits.minAmount > limits.maxAmount) {
			return fail(
				HttpStatus.UNPROCESSABLE_ENTITY,
				'limits.minAmount must be less than or equal to limits.maxAmount',
				ErrorCodes.UNPROCESSABLE,
				{
					issues: [{ path: 'limits', message: 'limits.minAmount must be less than or equal to limits.maxAmount' }],
					limits,
				}
			);
		}
		for (const [key, value] of Object.entries(input.limits)) set[`limits.${key}`] = value;
	}

	const after = await withTransaction(async (session) => {
		const updated = withGatewayDefaults(
			await Gateway.findOneAndUpdate(
				{ code: gatewayCode },
				{ $set: set },
				{ returnDocument: 'after', runValidators: true, session }
			)
				.lean()
				.exec()
		);
		await gatewayActivity(
			ctx,
			ActivityActions.GATEWAY_UPDATED,
			updated,
			`Gateway ${gatewayCode} updated (${Object.keys(set).join(', ')})`,
			{ before: pickChanged(before, set), after: pickChanged(updated, set) },
			session
		);
		return updated;
	});
	return ok(after, 'Gateway updated');
}

/** @private the values of the `$set` paths in a document */
function pickChanged(doc, set) {
	const picked = {};
	for (const path of Object.keys(set)) {
		picked[path] = path.split('.').reduce((value, key) => (value == null ? value : value[key]), doc) ?? null;
	}
	return picked;
}

/**
 * POST /core/gateways/:gatewayCode/health-check - runs the probe of the health-check job now.
 * @param {string} gatewayCode
 * @param {import('../../shared/utils/context').RequestContext} ctx
 */
async function runHealthCheck(gatewayCode, ctx) {
	const before = await findGatewayByCode(gatewayCode);
	if (!before) return gatewayNotFound(gatewayCode);
	const outcome = await probeGateway(gatewayCode, { reqId: ctx.requestId });
	const gateway = await findGatewayByCode(gatewayCode);
	await gatewayActivity(
		ctx,
		ActivityActions.GATEWAY_HEALTH_CHECKED,
		gateway,
		`Health check of ${gatewayCode}: ${outcome.skipped ? 'not probed (no credentials)' : outcome.probe.healthy ? 'healthy' : 'unhealthy'} (status ${gateway.health.status})`,
		{ before: { health: before.health }, after: { health: gateway.health } }
	);
	if (outcome.skipped) {
		return ok({ gateway, probe: outcome.probe }, 'Gateway not probed: no platform keys and no merchant credentials');
	}
	return ok({ gateway, probe: outcome.probe }, outcome.probe.healthy ? 'Gateway is healthy' : 'Gateway is not healthy');
}

/**
 * POST /core/gateways/:gatewayCode/circuit/reset - closes the circuit and its downtime.
 * @param {string} gatewayCode
 * @param {import('../../shared/utils/context').RequestContext} ctx
 */
async function resetGatewayCircuit(gatewayCode, ctx) {
	const before = await findGatewayByCode(gatewayCode);
	if (!before) return gatewayNotFound(gatewayCode);
	await circuitBreaker.resetCircuit(gatewayCode, { reqId: ctx.requestId });
	const gateway = await findGatewayByCode(gatewayCode);
	await gatewayActivity(
		ctx,
		ActivityActions.GATEWAY_CIRCUIT_RESET,
		gateway,
		`Circuit of ${gatewayCode} reset (was ${before.circuit?.state ?? 'CLOSED'})`,
		{ before: { circuit: before.circuit }, after: { circuit: gateway.circuit } }
	);
	return ok(gateway, 'Circuit reset');
}

/**
 * GET /core/gateways/:gatewayCode/metrics
 * @param {string} gatewayCode
 * @param {{ windowMinutes: number, method?: string }} query validated query
 */
async function getGatewayMetrics(gatewayCode, query) {
	const gateway = await findGatewayByCode(gatewayCode);
	if (!gateway) return gatewayNotFound(gatewayCode);
	return ok(await buildGatewayMetrics(gateway, { windowMinutes: query.windowMinutes, method: query.method ?? null }));
}

/**
 * GET /core/gateways/:gatewayCode/downtimes - `from` / `to` apply to startedAt.
 * @param {string} gatewayCode
 * @param {object} query validated query
 */
async function listGatewayDowntimes(gatewayCode, query) {
	const gateway = await findGatewayByCode(gatewayCode);
	if (!gateway) return gatewayNotFound(gatewayCode);
	const { sort } = parseSort(query.sort, DOWNTIME_SORT_FIELDS, '-startedAt');
	if (!sort) return badSort(DOWNTIME_SORT_FIELDS);
	const filter = { gatewayCode, ...dateRangeFilter(query.from, query.to, 'startedAt') };
	if (typeof query.isOpen === 'boolean') filter.isOpen = query.isOpen;
	const { page: pageNumber, limit } = parsePagination(query);
	const { items, pagination } = await paginate(GatewayDowntime, filter, { page: pageNumber, limit, sort });
	return page(items, pagination);
}

/**
 * GET /core/gateways/:gatewayCode/transactions - the gateway's own records (admin only).
 * @param {string} gatewayCode
 * @param {object} query validated query
 */
async function listGatewayTransactions(gatewayCode, query) {
	const gateway = await findGatewayByCode(gatewayCode);
	if (!gateway) return gatewayNotFound(gatewayCode);
	const { sort } = parseSort(query.sort, TRANSACTION_SORT_FIELDS, '-createdAt');
	if (!sort) return badSort(TRANSACTION_SORT_FIELDS);
	const filter = { gatewayCode, ...dateRangeFilter(query.from, query.to) };
	if (query.kind?.length > 0) filter.kind = { $in: query.kind };
	if (query.status?.length > 0) filter.status = { $in: query.status };
	if (query.paymentId) filter.paymentId = query.paymentId;
	if (typeof query.settled === 'boolean') filter.settlementId = query.settled ? { $ne: null } : null;
	const { page: pageNumber, limit } = parsePagination(query);
	const { items, pagination } = await paginate(GatewayTransaction, filter, { page: pageNumber, limit, sort });
	return page(items, pagination);
}

/**
 * Body of the recurring `gateway.health_check` job: probes every enabled gateway. A gateway
 * whose probe lock is held (a manual check running) is skipped this round.
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<{ success: true, statusCode: 200, message: string,
 *           data: { checked: number, skipped: string[], notConfigured: string[], results: object[] } }>}
 */
async function runHealthChecks(ctx) {
	const gateways = await listGateways({ enabledOnly: true });
	const results = [];
	const skipped = [];
	const notConfigured = [];
	for (const gateway of gateways) {
		// A gateway without a usable client is not probed: it is not "down", it is not set up -
		// routing already skips it (GATEWAY_NOT_CONFIGURED). Nor is one with nothing to probe with
		// (no platform keys, no merchant with verified credentials): reported as not configured.
		if (!GatewayFactory.isConfigured(gateway.code)) {
			notConfigured.push(gateway.code);
			continue;
		}
		try {
			const outcome = await probeGateway(gateway.code, { reqId: ctx.requestId });
			if (outcome?.skipped) {
				notConfigured.push(gateway.code);
			} else if (outcome) {
				results.push({
					gatewayCode: gateway.code,
					healthy: outcome.probe.healthy,
					previousStatus: outcome.previousStatus,
					status: outcome.status,
				});
			}
		} catch (error) {
			if (ApiError.isApiError(error) && error.code === ErrorCodes.RESOURCE_LOCKED) skipped.push(gateway.code);
			else throw error;
		}
	}
	return ok({ checked: results.length, skipped, notConfigured, results }, 'Health checks completed');
}

Object.assign(module.exports, {
	listAllGateways,
	createGateway,
	listGatewayOptions,
	listGatewayIntegrations,
	getGateway,
	updateGateway,
	runHealthCheck,
	resetGatewayCircuit,
	getGatewayMetrics,
	listGatewayDowntimes,
	listGatewayTransactions,
	runHealthChecks,
});
