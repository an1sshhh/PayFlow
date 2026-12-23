const { findGatewayByCode } = require('../../database/dbo/gatewayDBO.js');
const { withTransaction } = require('../../database/index.js');
const Gateway = require('../../database/models/gateway.js');
const GatewayServices = require('../../database/models/gatewayServices.js');
const { lockManager, lockKey } = require('../../shared/lock/index.js');
const { recordActivity } = require('../../shared/utils/activity.js');
const { newId } = require('../../shared/utils/ids.js');
const { fail, ok } = require('../../shared/utils/serviceResult.js');
const { ActivityActions, ActivityResourceTypes } = require('../../types/activityActions.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');
const { ErrorCodes } = require('../../types/errorCodes.js');
const { PaymentMethodKind } = require('../../types/paymentMethodMasters.js');
const { PaymentMethod, PaymentMethods } = require('../../types/paymentMethods.js');
const paymentMethodService = require('../paymentMethod/service.js');

/**
 * The services of a gateway (Acquirer Configuration > Basic Information / Services Mapping / MOP
 * Settings; docs/CONTRACT.md 13.6): which methods it offers and, per bank and wallet master,
 * whether it is selected and the acquirer's own code for it.
 *
 * Storage: the on / off flags ARE the gateway's `supportedMethods` (not stored twice: a PATCH of
 * supportedMethods is what the services show, and a PUT of the services writes supportedMethods).
 * A service reads as enabled only when it is in supportedMethods AND has a fee (`fees.<method>`
 * not null), the same rule routing applies; a PUT cannot enable a method without a fee (422).
 * The bank / wallet overrides live in `gateway_services`, one document per gateway. A master that
 * has no override yet counts as selected with no acquirer code; an override whose master was
 * deactivated is kept and shown with `active: false`. Routing is unchanged: it reads only
 * supportedMethods.
 */

const LOCK_WAIT_MS = 5000;

/** The service key, the stored list, the request list and the master kind of the two lists. */
const LISTS = Object.freeze([
	{ service: 'netbanking', list: 'banks', kind: PaymentMethodKind.BANKS },
	{ service: 'wallet', list: 'wallets', kind: PaymentMethodKind.WALLETS },
]);

// The services of the request and the method (supportedMethods / fees key) each one switches.
const SERVICE_KEYS = Object.freeze([
	{ service: 'card', method: PaymentMethod.CARD },
	{ service: 'upi', method: PaymentMethod.UPI },
	{ service: 'netbanking', method: PaymentMethod.NETBANKING },
	{ service: 'wallet', method: PaymentMethod.WALLET },
]);

/** @private 404 GATEWAY_NOT_FOUND */
function gatewayNotFound(gatewayCode) {
	return fail(HttpStatus.NOT_FOUND, `Gateway "${gatewayCode}" not found`, ErrorCodes.GATEWAY_NOT_FOUND, {
		resource: 'Gateway',
		id: gatewayCode,
	});
}

/**
 * Every ACTIVE master merged with the stored overrides, plus the overrides whose master is
 * inactive (or gone) with `active: false`; ordered by name, then code.
 * @param {{ code: string, name: string, active: boolean }[]} masters every master of the kind
 * @param {{ code: string, selected: boolean, acquirerCode: string, description: string }[]} rows stored overrides
 */
function mergeWithMasters(masters, rows) {
	const stored = new Map((rows ?? []).map((row) => [row.code, row]));
	const merged = [];
	const seen = new Set();
	for (const master of masters) {
		const row = stored.get(master.code);
		seen.add(master.code);
		if (!master.active && !row) continue;
		merged.push({
			code: master.code,
			name: master.name,
			selected: row ? row.selected !== false : true,
			acquirerCode: row?.acquirerCode ?? '',
			description: row?.description ?? '',
			active: master.active === true,
		});
	}
	for (const row of rows ?? []) {
		if (seen.has(row.code)) continue;
		merged.push({
			code: row.code,
			name: row.code,
			selected: row.selected !== false,
			acquirerCode: row.acquirerCode ?? '',
			description: row.description ?? '',
			active: false,
		});
	}
	return merged.sort((a, b) => a.name.localeCompare(b.name) || a.code.localeCompare(b.code));
}

/**
 * The acquirer's code for a bank / wallet row of the services: its `acquirerCode`, or the master
 * code when that is blank.
 * @param {{ code: string, acquirerCode?: string }} row
 * @returns {string}
 */
function effectiveAcquirerCode(row) {
	return row?.acquirerCode ? row.acquirerCode : row.code;
}

/**
 * Whether the gateway offers a method: listed in supportedMethods AND with a fee. Routing refuses a
 * method without a fee (METHOD_NOT_SUPPORTED), so the services must not show it as enabled.
 * @param {{ supportedMethods?: string[], fees?: object }} gateway
 * @param {string} method PaymentMethod
 * @returns {boolean}
 */
function offersMethod(gateway, method) {
	return (gateway.supportedMethods ?? []).includes(method) && gateway.fees?.[method] != null;
}

/** @private the services resource from a gateway row, its stored overrides and the masters */
function describeServices(gateway, stored, mastersByKind) {
	const enabled = (method) => offersMethod(gateway, method);
	return {
		gatewayCode: gateway.code,
		services: {
			card: { enabled: enabled(PaymentMethod.CARD) },
			upi: { enabled: enabled(PaymentMethod.UPI) },
			netbanking: {
				enabled: enabled(PaymentMethod.NETBANKING),
				banks: mergeWithMasters(mastersByKind[PaymentMethodKind.BANKS], stored?.banks),
			},
			wallet: {
				enabled: enabled(PaymentMethod.WALLET),
				wallets: mergeWithMasters(mastersByKind[PaymentMethodKind.WALLETS], stored?.wallets),
			},
		},
		updatedAt: stored?.updatedAt ?? null,
	};
}

/**
 * The merged services of a gateway - exactly what GET /core/gateways/:gatewayCode/services
 * answers. Read fresh on every call (three small queries, no cache), so a change is seen by the
 * next caller.
 *
 * For the hosted checkout: a bank / wallet is offered by the gateway when its service is enabled,
 * the row is `selected` and `active`; its code at the acquirer is effectiveAcquirerCode(row).
 *
 * @param {string} gatewayCode
 * @param {{ session?: import('mongoose').ClientSession }} [options]
 * @returns {Promise<{ gatewayCode: string, services: object, updatedAt: Date|null }|null>} null when
 *          the gateway does not exist
 */
async function resolveGatewayServices(gatewayCode, options = {}) {
	const gateway = await findGatewayByCode(gatewayCode, options);
	if (!gateway) return null;
	const [stored, banks, wallets] = await Promise.all([
		GatewayServices.findOne({ gatewayCode })
			.session(options.session ?? null)
			.lean()
			.exec(),
		paymentMethodService.listMastersOfKind(PaymentMethodKind.BANKS),
		paymentMethodService.listMastersOfKind(PaymentMethodKind.WALLETS),
	]);
	return describeServices(gateway, stored, {
		[PaymentMethodKind.BANKS]: banks,
		[PaymentMethodKind.WALLETS]: wallets,
	});
}

/**
 * GET /core/gateways/:gatewayCode/services
 * @param {string} gatewayCode
 */
async function getGatewayServices(gatewayCode) {
	const services = await resolveGatewayServices(gatewayCode);
	return services ? ok(services) : gatewayNotFound(gatewayCode);
}

/** @private 400 issues for codes of the request lists that are not masters of their kind */
async function unknownCodeIssues(services) {
	const issues = [];
	for (const { service, list, kind } of LISTS) {
		const rows = services[service]?.[list];
		if (!rows) continue;
		const known = await paymentMethodService.findMastersByCode(
			kind,
			rows.map((row) => row.code)
		);
		rows.forEach((row, index) => {
			if (!known.has(row.code)) {
				issues.push({
					path: `services.${service}.${list}.${index}.code`,
					message: `services.${service}.${list}[${index}].code ${row.code} is not a known ${kind} entry`,
				});
			}
		});
	}
	return issues;
}

/** @private `{ supportedMethods, banks: { stored, selected }, wallets: { stored, selected } }` of a state */
function counts(supportedMethods, stored) {
	const count = (rows) => ({
		stored: (rows ?? []).length,
		selected: (rows ?? []).filter((row) => row.selected !== false).length,
	});
	return {
		supportedMethods: [...(supportedMethods ?? [])],
		banks: count(stored?.banks),
		wallets: count(stored?.wallets),
	};
}

/**
 * PUT /core/gateways/:gatewayCode/services - PARTIAL per service: an omitted service, flag or
 * list is left as it is; a provided `banks` / `wallets` list replaces that list's stored overrides
 * (a master left out of it then reads as selected with no acquirer code again). The `enabled`
 * flags are written to the gateway's supportedMethods in the same transaction. Codes must be
 * masters of the kind (any state; unknown -> 400 VALIDATION_ERROR, issue path
 * `services.netbanking.banks.<i>.code`). Holds the payment-methods lock (a master code cannot be
 * renamed while it is being saved here).
 * @param {string} gatewayCode
 * @param {{ services: object }} input validated body (validateReplaceGatewayServices)
 * @param {import('../../shared/utils/context').RequestContext} ctx
 */
async function replaceGatewayServices(gatewayCode, input, ctx) {
	const gateway = await findGatewayByCode(gatewayCode);
	if (!gateway) return gatewayNotFound(gatewayCode);
	const { services } = input;

	return lockManager.withLock(
		lockKey.paymentMethods(),
		async () => {
			const issues = await unknownCodeIssues(services);
			if (issues.length > 0) {
				return fail(HttpStatus.BAD_REQUEST, issues[0].message, ErrorCodes.VALIDATION_ERROR, { issues });
			}
			// A method switched on needs a fee first (routing refuses a method without one).
			const latest = await findGatewayByCode(gatewayCode);
			const feeIssues = SERVICE_KEYS.filter(
				({ service, method }) => services[service]?.enabled === true && latest.fees?.[method] == null
			).map(({ service, method }) => ({
				path: `services.${service}.enabled`,
				message: `services.${service}.enabled: set a ${method} fee on the gateway before enabling ${method}`,
			}));
			if (feeIssues.length > 0) {
				return fail(HttpStatus.UNPROCESSABLE_ENTITY, feeIssues[0].message, ErrorCodes.UNPROCESSABLE, {
					issues: feeIssues,
				});
			}

			await withTransaction(async (session) => {
				const current = await findGatewayByCode(gatewayCode, { session });
				const before = await GatewayServices.findOne({ gatewayCode }).session(session).lean().exec();

				const switches = {
					[PaymentMethod.CARD]: services.card?.enabled,
					[PaymentMethod.UPI]: services.upi?.enabled,
					[PaymentMethod.NETBANKING]: services.netbanking?.enabled,
					[PaymentMethod.WALLET]: services.wallet?.enabled,
				};
				const supportedMethods = PaymentMethods.filter((method) =>
					typeof switches[method] === 'boolean' ? switches[method] : current.supportedMethods.includes(method)
				);
				// Methods the gateway row lists that are not one of the four are kept as they are.
				const others = current.supportedMethods.filter((method) => !PaymentMethods.includes(method));
				const nextMethods = [...supportedMethods, ...others];
				if (nextMethods.join(',') !== current.supportedMethods.join(',')) {
					await Gateway.updateOne(
						{ code: gatewayCode },
						{ $set: { supportedMethods: nextMethods } },
						{ session }
					).exec();
				}

				const set = { updatedBy: ctx.actor?.id ?? null };
				for (const { service, list } of LISTS) {
					const rows = services[service]?.[list];
					if (rows) {
						set[list] = rows.map((row) => ({
							code: row.code,
							selected: row.selected,
							acquirerCode: row.acquirerCode ?? '',
							description: row.description ?? '',
						}));
					}
				}
				const after = await GatewayServices.findOneAndUpdate(
					{ gatewayCode },
					{ $set: set, $setOnInsert: { _id: newId('gatewayServices') } },
					{ upsert: true, returnDocument: 'after', runValidators: true, session }
				)
					.lean()
					.exec();

				const changes = {
					before: counts(current.supportedMethods, before),
					after: counts(nextMethods, after),
				};
				await recordActivity({
					ctx,
					action: ActivityActions.GATEWAY_SERVICES_UPDATED,
					resourceType: ActivityResourceTypes.GATEWAY,
					resourceId: current._id,
					merchantId: null,
					description: `Services of ${gatewayCode} saved (${nextMethods.join(', ') || 'no methods'})`,
					changes,
					metadata: { gatewayCode, services: Object.keys(services) },
					session,
				});
			});
			return ok(await resolveGatewayServices(gatewayCode), 'Gateway services saved');
		},
		{ waitMs: LOCK_WAIT_MS }
	);
}

Object.assign(module.exports, {
	offersMethod,
	resolveGatewayServices,
	effectiveAcquirerCode,
	mergeWithMasters,
	getGatewayServices,
	replaceGatewayServices,
});
