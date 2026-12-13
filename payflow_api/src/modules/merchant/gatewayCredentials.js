const config = require('../../config.js');
const { DEFAULT_GATEWAYS, listGateways } = require('../../database/dbo/gatewayDBO.js');
const { findMerchantById } = require('../../database/dbo/merchantDBO.js');
const credentialDBO = require('../../database/dbo/merchantGatewayCredentialDBO.js');
const { withTransaction } = require('../../database/index.js');
const { validateGatewayCredentialValues } = require('../../schema/gatewayCredentials.js');
const AppLogger = require('../../shared/loggers/AppLogger.js');
const { recordActivity } = require('../../shared/utils/activity.js');
const { credentialAad, seal, open } = require('../../shared/utils/secretBox.js');
const { ok, fail } = require('../../shared/utils/serviceResult.js');
const { ActivityActions, ActivityResourceTypes } = require('../../types/activityActions.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');
const { ErrorCodes } = require('../../types/errorCodes.js');
const { GatewayCredentialStatus } = require('../../types/gatewayCredentialStatus.js');
const { StepStatus } = require('../../types/stepStatus.js');
const { GatewayFactory } = require('../payment/gateways/GatewayFactory.js');

/**
 * A merchant's own acquirer credentials, one record per (merchant, gateway) - spec §8. Staff
 * configure them on the merchant page; every gateway call made for the merchant uses them (Task
 * 5C), and there is no platform default.
 *
 *  - Each gateway client declares its fields (`credentialFields`): public ones are stored and
 *    shown in plain text, secret ones are sealed (secretBox, AAD credentialAad(merchant, gateway))
 *    and only their last 4 characters are ever shown.
 *  - PUT verifies the keys with the gateway before anything is stored (`verifyCredentials`).
 *  - No secret value reaches a response, an error, a log line or an activity entry: activity
 *    records the gateway code and the names of the fields that changed.
 *
 * Status: a record is ACTIVE (used) or DISABLED (kept, unused); without a record the gateway is
 * NOT_CONFIGURED for the merchant. Saving (PUT) never changes the status of an existing record:
 * a DISABLED record stays DISABLED until PATCH re-enables it. A new record starts ACTIVE.
 */

const NOT_CONFIGURED = 'NOT_CONFIGURED';
// A secret shorter than this gets no `last4` hint: `hints[key]` is stored as null and shown as
// `{ set: true, last4: null }`, because the last 4 characters of a short secret would disclose
// most of it. Secrets themselves have no minimum length (merchants choose their webhook secret).
const HINT_MIN_SECRET_LENGTH = 12;
const VERIFICATION_REJECTED = 'REJECTED';

/* ------------------------------------------------------------ change events */

const listeners = new Set();

/**
 * Subscribes to "the credentials of (merchant, gateway) changed" (saved, status changed, removed),
 * in this process. Task 5C drops its cached client for that merchant and gateway.
 * @param {(change: { merchantId: string, gatewayCode: string }) => void} listener
 * @returns {() => void} unsubscribe
 */
function onCredentialsChanged(listener) {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

/** @private a listener that throws is logged and does not stop the others or the caller */
function emitChanged(merchantId, gatewayCode) {
	for (const listener of listeners) {
		try {
			listener({ merchantId, gatewayCode });
		} catch (error) {
			AppLogger.error(
				{ step: StepStatus.UNHANDLED_ERROR, merchantId },
				{ message: 'gateway credentials change listener failed', gatewayCode, error: error?.message }
			);
		}
	}
}

/* ----------------------------------------------------------------- helpers */

function merchantNotFound(merchantId) {
	return fail(HttpStatus.NOT_FOUND, 'Merchant not found', ErrorCodes.MERCHANT_NOT_FOUND, {
		resource: 'Merchant',
		id: merchantId,
	});
}

function gatewayNotFound(gatewayCode) {
	return fail(
		HttpStatus.NOT_FOUND,
		`No gateway client is registered for "${gatewayCode}"`,
		ErrorCodes.GATEWAY_NOT_FOUND,
		{ gatewayCode }
	);
}

function credentialsNotFound(merchantId, gatewayCode) {
	return fail(
		HttpStatus.NOT_FOUND,
		'This merchant has no credentials for this gateway',
		ErrorCodes.GATEWAY_CREDENTIALS_NOT_FOUND,
		{ merchantId, gatewayCode }
	);
}

/** @returns {import('../payment/gateways/IGatewayClient')|null} the registered client */
function clientFor(gatewayCode) {
	const code = typeof gatewayCode === 'string' ? gatewayCode.trim().toLowerCase() : '';
	return code && GatewayFactory.has(code) ? GatewayFactory.getClient(code) : null;
}

/** @returns {import('../payment/gateways/IGatewayClient').CredentialField[]} */
function fieldsOf(client) {
	return client.constructor.credentialFields ?? [];
}

/** @returns {Promise<Map<string, string>>} display name per gateway code */
async function gatewayNames() {
	const names = new Map(DEFAULT_GATEWAYS.map((gateway) => [gateway.code, gateway.name]));
	for (const gateway of await listGateways()) names.set(gateway.code, gateway.name);
	return names;
}

function webhookUrlOf(merchantId, gatewayCode) {
	return `${config.publicBaseUrl}/webhooks/${gatewayCode}/${merchantId}`;
}

/** A record has a secret field when its `hints` has the key (the hint itself may be null). */
function isSecretStored(record, key) {
	const hints = record?.hints;
	return Boolean(hints) && typeof hints === 'object' && Object.prototype.hasOwnProperty.call(hints, key);
}

/**
 * What the API shows of one (merchant, gateway): public values in plain text, each secret as
 * `{ set, last4 }`. Built from a record WITHOUT its secret box.
 */
function describeEntry(merchantId, client, record, names) {
	const fields = fieldsOf(client);
	const values = {};
	for (const field of fields) {
		if (field.secret) {
			const set = isSecretStored(record, field.key);
			values[field.key] = { set, last4: set ? (record.hints[field.key] ?? null) : null };
		} else {
			values[field.key] = record?.publicValues?.[field.key] ?? null;
		}
	}
	return {
		gatewayCode: client.code,
		gatewayName: names.get(client.code) ?? client.code,
		fields,
		status: record ? record.status : NOT_CONFIGURED,
		values,
		verifiedAt: record?.verifiedAt ?? null,
		updatedAt: record?.updatedAt ?? null,
		updatedBy: record?.updatedBy ?? null,
		webhookUrl: webhookUrlOf(merchantId, client.code),
	};
}

/** Names of the declared fields whose value differs between two `{ publicValues, secrets }`. */
function changedFieldsOf(fields, before, after) {
	return fields
		.filter((field) => {
			const bag = field.secret ? 'secrets' : 'publicValues';
			return (before?.[bag]?.[field.key] ?? null) !== (after[bag][field.key] ?? null);
		})
		.map((field) => field.key);
}

/** Field keys that hold a value in a record. */
function storedFieldsOf(fields, record) {
	return fields
		.filter((field) => (field.secret ? isSecretStored(record, field.key) : record?.publicValues?.[field.key] != null))
		.map((field) => field.key);
}

/** The ApiResult of a failed verification (no secret in it). */
function verificationFailure(client, verification) {
	if (verification.reason === VERIFICATION_REJECTED) {
		return fail(
			HttpStatus.UNPROCESSABLE_ENTITY,
			`${client.code}: the gateway rejected these credentials`,
			ErrorCodes.GATEWAY_CREDENTIALS_REJECTED,
			{ gatewayCode: client.code, reason: verification.message }
		);
	}
	return fail(
		HttpStatus.SERVICE_UNAVAILABLE,
		`${client.code}: the gateway could not be reached to verify these credentials; nothing was saved`,
		ErrorCodes.GATEWAY_UNAVAILABLE,
		{ gatewayCode: client.code, reason: verification.message }
	);
}

/* ---------------------------------------------------------------- service */

/**
 * GET /core/merchants/:merchantId/gateway-credentials (staff) - one entry per registered gateway,
 * configured or not.
 * @param {string} merchantId
 * @returns {Promise<object>} ServiceResult, data: entries (see describeEntry). 404 MERCHANT_NOT_FOUND.
 */
async function listGatewayCredentials(merchantId) {
	const merchant = await findMerchantById(merchantId);
	if (!merchant) return merchantNotFound(merchantId);

	const [records, names] = await Promise.all([credentialDBO.listByMerchant(merchantId), gatewayNames()]);
	const byCode = new Map(records.map((record) => [record.gatewayCode, record]));
	const entries = GatewayFactory.listClients()
		.map((client) => describeEntry(merchantId, client, byCode.get(client.code) ?? null, names))
		.sort((a, b) => a.gatewayCode.localeCompare(b.gatewayCode));
	return ok(entries);
}

/**
 * PUT /core/merchants/:merchantId/gateway-credentials/:gatewayCode (staff) - creates or replaces
 * the merchant's credentials for the gateway.
 *
 *  - Values are checked against the client's credentialFields and checkCredentials()
 *    (400 VALIDATION_ERROR). On replace, an omitted secret field keeps its stored value.
 *  - The resulting keys are verified with the gateway first (verifyCredentials): rejected ->
 *    422 GATEWAY_CREDENTIALS_REJECTED, unreachable -> 503 GATEWAY_UNAVAILABLE; nothing is saved.
 *  - verifiedAt = the time of that verification (null when verification was skipped).
 *  - The status of an existing record is kept (a DISABLED one stays DISABLED: PATCH changes it);
 *    a new record is ACTIVE.
 *
 * @param {string} merchantId
 * @param {string} gatewayCode
 * @param {Record<string, string>} input the credential values (validated shape, see schema)
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @param {{ verify?: boolean }} [options] verify: false skips the gateway call - INTERNAL (the
 *        seed and test factories), never reachable from a request; refused under production
 * @returns {Promise<object>} ServiceResult, data: the entry
 */
async function saveGatewayCredentials(merchantId, gatewayCode, input, ctx, { verify = true } = {}) {
	if (verify !== true && config.isProd) {
		throw new Error('Saving gateway credentials without verification is refused in production');
	}
	const merchant = await findMerchantById(merchantId);
	if (!merchant) return merchantNotFound(merchantId);
	const client = clientFor(gatewayCode);
	if (!client) return gatewayNotFound(gatewayCode);
	const fields = fieldsOf(client);
	if (fields.length === 0) {
		return fail(
			HttpStatus.UNPROCESSABLE_ENTITY,
			`${client.code} takes no merchant credentials`,
			ErrorCodes.UNPROCESSABLE,
			{ gatewayCode: client.code }
		);
	}
	const aad = credentialAad(merchantId, client.code);

	const existing = await credentialDBO.findOne(merchantId, client.code, { withSecret: true });
	let storedSecrets = null;
	if (existing) {
		try {
			storedSecrets = open(existing.secret, aad);
		} catch {
			storedSecrets = null; // unreadable (e.g. another master key): every secret must be entered again
		}
	}
	const storedSecretKeys = Object.keys(storedSecrets ?? {});

	const validation = validateGatewayCredentialValues(fields, input ?? {}, { storedSecretKeys });
	if (!validation.success) {
		return fail(HttpStatus.BAD_REQUEST, validation.message, ErrorCodes.VALIDATION_ERROR, validation.details);
	}
	const publicValues = {};
	const secrets = {};
	for (const field of fields) {
		const value = validation.data[field.key] ?? (field.secret ? storedSecrets?.[field.key] : undefined);
		if (value === undefined) continue;
		if (field.secret) secrets[field.key] = value;
		else publicValues[field.key] = value;
	}
	const issues = client.constructor.checkCredentials({ ...publicValues, ...secrets }) ?? [];
	if (issues.length > 0) {
		return fail(HttpStatus.BAD_REQUEST, issues[0].message, ErrorCodes.VALIDATION_ERROR, {
			issues: issues.map(({ path, message }) => ({ path, message })),
		});
	}

	let verifiedAt = null;
	if (verify === true) {
		const verification = await client.verifyCredentials(ctx?.requestId ?? '', { ...publicValues, ...secrets });
		if (!verification?.ok) return verificationFailure(client, verification ?? { reason: 'UNREACHABLE' });
		verifiedAt = new Date();
	}

	const before = existing ? { publicValues: existing.publicValues ?? {}, secrets: storedSecrets ?? {} } : null;
	const changedFields = changedFieldsOf(fields, before, { publicValues, secrets });
	// One key per stored secret (it says the secret is set); the hint itself only for long ones.
	const hints = Object.fromEntries(
		Object.entries(secrets).map(([key, value]) => [
			key,
			value.length >= HINT_MIN_SECRET_LENGTH ? value.slice(-4) : null,
		])
	);

	const record = await withTransaction(async (session) => {
		const saved = await credentialDBO.upsert(
			merchantId,
			client.code,
			{
				publicValues,
				secret: seal(secrets, aad),
				hints,
				verifiedAt,
				updatedBy: ctx?.actor?.id ?? null,
				// status deliberately not set: an existing record keeps its own, a new one starts ACTIVE
			},
			{ session }
		);
		await recordActivity({
			ctx,
			session,
			action: ActivityActions.MERCHANT_GATEWAY_CREDENTIALS_UPDATED,
			resourceType: ActivityResourceTypes.MERCHANT_GATEWAY_CREDENTIAL,
			resourceId: saved._id,
			merchantId,
			description: `${client.code} credentials of "${merchant.name}" ${existing ? 'updated' : 'configured'}`,
			metadata: { gatewayCode: client.code, changedFields },
		});
		return saved;
	});
	emitChanged(merchantId, client.code);

	const names = await gatewayNames();
	return ok(describeEntry(merchantId, client, record, names), 'Gateway credentials saved');
}

/**
 * PATCH /core/merchants/:merchantId/gateway-credentials/:gatewayCode (staff) - ACTIVE or DISABLED.
 * @param {string} merchantId
 * @param {string} gatewayCode
 * @param {{ status: 'ACTIVE'|'DISABLED' }} input
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} ServiceResult, data: the entry. 404 MERCHANT_NOT_FOUND,
 *          GATEWAY_NOT_FOUND, GATEWAY_CREDENTIALS_NOT_FOUND.
 */
async function setGatewayCredentialStatus(merchantId, gatewayCode, input, ctx) {
	const merchant = await findMerchantById(merchantId);
	if (!merchant) return merchantNotFound(merchantId);
	const client = clientFor(gatewayCode);
	if (!client) return gatewayNotFound(gatewayCode);

	const result = await withTransaction(async (session) => {
		const existing = await credentialDBO.findOne(merchantId, client.code, { session });
		if (!existing) return null;
		if (existing.status === input.status) return { record: existing, changed: false };
		const updated = await credentialDBO.setStatus(merchantId, client.code, input.status, {
			session,
			updatedBy: ctx?.actor?.id ?? null,
		});
		await recordActivity({
			ctx,
			session,
			action: ActivityActions.MERCHANT_GATEWAY_CREDENTIALS_STATUS_CHANGED,
			resourceType: ActivityResourceTypes.MERCHANT_GATEWAY_CREDENTIAL,
			resourceId: existing._id,
			merchantId,
			description: `${client.code} credentials of "${merchant.name}" ${input.status === GatewayCredentialStatus.ACTIVE ? 'enabled' : 'disabled'}`,
			changes: { before: { status: existing.status }, after: { status: input.status } },
			metadata: { gatewayCode: client.code, changedFields: ['status'] },
		});
		return { record: updated, changed: true };
	});
	if (!result) return credentialsNotFound(merchantId, client.code);
	if (result.changed) emitChanged(merchantId, client.code);

	const names = await gatewayNames();
	return ok(
		describeEntry(merchantId, client, result.record, names),
		`Gateway credentials ${input.status.toLowerCase()}`
	);
}

/**
 * DELETE /core/merchants/:merchantId/gateway-credentials/:gatewayCode (staff).
 * @param {string} merchantId
 * @param {string} gatewayCode
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} ServiceResult, data: the entry, now NOT_CONFIGURED. 404 as PATCH.
 */
async function removeGatewayCredentials(merchantId, gatewayCode, ctx) {
	const merchant = await findMerchantById(merchantId);
	if (!merchant) return merchantNotFound(merchantId);
	const client = clientFor(gatewayCode);
	if (!client) return gatewayNotFound(gatewayCode);

	const removed = await withTransaction(async (session) => {
		const existing = await credentialDBO.findOne(merchantId, client.code, { session });
		if (!existing) return false;
		await credentialDBO.remove(merchantId, client.code, { session });
		await recordActivity({
			ctx,
			session,
			action: ActivityActions.MERCHANT_GATEWAY_CREDENTIALS_REMOVED,
			resourceType: ActivityResourceTypes.MERCHANT_GATEWAY_CREDENTIAL,
			resourceId: existing._id,
			merchantId,
			description: `${client.code} credentials of "${merchant.name}" removed`,
			metadata: { gatewayCode: client.code, changedFields: storedFieldsOf(fieldsOf(client), existing) },
		});
		return true;
	});
	if (!removed) return credentialsNotFound(merchantId, client.code);
	emitChanged(merchantId, client.code);

	const names = await gatewayNames();
	return ok(describeEntry(merchantId, client, null, names), 'Gateway credentials removed');
}

/**
 * The decrypted ACTIVE credentials of (merchant, gateway), for building that merchant's client
 * (Task 5C). Never returned by any API, never logged.
 * @param {string} merchantId
 * @param {string} gatewayCode
 * @returns {Promise<{ publicValues: object, secrets: object, updatedAt: Date }|null>} null when
 *          there is no record or it is DISABLED
 * @throws {Error} `credentials could not be decrypted` when the stored box does not open
 */
async function loadActiveCredentials(merchantId, gatewayCode) {
	const record = await credentialDBO.findOne(merchantId, gatewayCode, { withSecret: true });
	if (!record || record.status !== GatewayCredentialStatus.ACTIVE) return null;
	const secrets = open(record.secret, credentialAad(merchantId, record.gatewayCode));
	return { publicValues: { ...(record.publicValues ?? {}) }, secrets, updatedAt: record.updatedAt };
}

module.exports = {
	HINT_MIN_SECRET_LENGTH,
	listGatewayCredentials,
	saveGatewayCredentials,
	setGatewayCredentialStatus,
	removeGatewayCredentials,
	loadActiveCredentials,
	onCredentialsChanged,
};
