const config = require('../../config.js');
const ApiError = require('../../core/ApiError.js');
const { DEFAULT_GATEWAYS, listGateways } = require('../../database/dbo/gatewayDBO.js');
const { findMerchantById, getMerchantSettings } = require('../../database/dbo/merchantDBO.js');
const credentialDBO = require('../../database/dbo/merchantGatewayCredentialDBO.js');
const { withTransaction } = require('../../database/index.js');
const Gateway = require('../../database/models/gateway.js');
const Job = require('../../database/models/job.js');
const MerchantGatewayCredential = require('../../database/models/merchantGatewayCredential.js');
const MerchantSettings = require('../../database/models/merchantSettings.js');
const Payment = require('../../database/models/payment.js');
const PaymentAttempt = require('../../database/models/paymentAttempt.js');
const Refund = require('../../database/models/refund.js');
const { validateAcquirerCredentials } = require('../../schema/acquirers.js');
const AppLogger = require('../../shared/loggers/AppLogger.js');
const { recordActivity } = require('../../shared/utils/activity.js');
const { credentialAad, seal, open } = require('../../shared/utils/secretBox.js');
const { ok, fail } = require('../../shared/utils/serviceResult.js');
const { ActivityActions, ActivityResourceTypes } = require('../../types/activityActions.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');
const { ErrorCodes } = require('../../types/errorCodes.js');
const { GatewayCredentialStatus } = require('../../types/gatewayCredentialStatus.js');
const { JobNames, JobStatus } = require('../../types/jobNames.js');
const { PaymentStatus } = require('../../types/paymentStatus.js');
const { RefundStatus } = require('../../types/refundStatus.js');
const { StepStatus } = require('../../types/stepStatus.js');
const { credentialFields } = require('../gateway/credentialFields.js');
const { accountFingerprintOf } = require('../payment/gateways/accountFingerprint.js');
const { GatewayFactory } = require('../payment/gateways/GatewayFactory.js');
const { merchantWebhookUrl } = require('../webhook/inboundUrls.js');

/**
 * A merchant's acquirer list (docs/CONTRACT.md 13.2, "Merchant acquirers"), stored in the
 * encrypted credential store `merchant_gateway_credentials`: one entry per (merchant, gateway)
 * with a title, a priority (routing order), a status, the merchant's own credentials, a session
 * timeout and the Allow Refund permission. Staff read it and save it whole.
 *
 *  - A Super Admin configures the gateway credential fields (`credentialFields`): public ones are
 *    stored and shown in plain text, secret ones are sealed (secretBox, AAD
 *    credentialAad(merchant, gateway)) and only a hint of their last 4 characters is shown.
 *  - New or changed credentials (and stored ones never verified) are verified with the acquirer
 *    before anything is stored; unchanged, verified ones are not called again.
 *  - Routing uses an entry when it is ACTIVE and verified (`verifiedAt` set), in priority order.
 *  - No secret value reaches a response, an error, a log line or an activity entry.
 */

// A secret shorter than this gets no hint: `hints[key]` is stored as null, because the last 4
// characters of a short secret would disclose most of it. Secrets have no minimum length.
const HINT_MIN_SECRET_LENGTH = 12;
const HINT_PREFIX = '•••• ';
const VERIFICATION_REJECTED = 'REJECTED';
// Payments that still need the acquirer account they were made with.
const OPEN_PAYMENT_STATUSES = [PaymentStatus.CREATED, PaymentStatus.PENDING, PaymentStatus.AUTHORIZED];

/* ------------------------------------------------------------ change events */

const listeners = new Set();

/**
 * Subscribes to "the acquirer entry of (merchant, gateway) changed" (saved with other values -
 * credentials, status, priority ... - or removed), in this process, after the change committed.
 * Used by gateways/merchantClients.js to drop its cached client of that merchant and gateway.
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

/** @returns {import('../payment/gateways/IGatewayClient')|null} the registered client */
function clientFor(gatewayCode) {
	const code = typeof gatewayCode === 'string' ? gatewayCode.trim().toLowerCase() : '';
	return code && GatewayFactory.has(code) ? GatewayFactory.getClient(code) : null;
}

async function gatewayInfo() {
	return new Map([...DEFAULT_GATEWAYS, ...(await listGateways())].map((gateway) => [gateway.code, gateway]));
}

/** A record has a secret field when its `hints` has the key (the hint itself may be null). */
function isSecretStored(record, key) {
	const hints = record?.hints;
	return Boolean(hints) && typeof hints === 'object' && Object.prototype.hasOwnProperty.call(hints, key);
}

/**
 * One key per secret (it says the secret is set); its last 4 characters only for long ones.
 * @param {Record<string, string>} secrets
 * @returns {Record<string, string|null>}
 */
function hintsOf(secrets) {
	return Object.fromEntries(
		Object.entries(secrets).map(([key, value]) => [
			key,
			value.length >= HINT_MIN_SECRET_LENGTH ? value.slice(-4) : null,
		])
	);
}

/** @returns {boolean} the entry may carry the merchant's payments (ACTIVE and verified) */
function isRoutable(record) {
	return record?.status === GatewayCredentialStatus.ACTIVE && record?.verifiedAt != null;
}

/** @returns {object|null} the stored secrets, null when the box does not open */
function openSecrets(record) {
	if (!record?.secret) return null;
	try {
		return open(record.secret, credentialAad(record.merchantId, record.gatewayCode));
	} catch {
		return null; // unreadable (e.g. another master key): every secret must be entered again
	}
}

/**
 * What the API shows of one entry: public values in plain text, each secret as a hint.
 * Built from a record WITHOUT its secret box.
 */
function describeEntry(record, names) {
	const client = clientFor(record.gatewayCode);
	const declared = credentialFields(client, names.get(record.gatewayCode));
	const publicKeys = client
		? declared.filter((field) => !field.secret).map((field) => field.key)
		: Object.keys(record.publicValues ?? {});
	const secretKeys = client
		? declared.filter((field) => field.secret).map((field) => field.key)
		: Object.keys(record.hints ?? {});
	const credentials = Object.fromEntries(publicKeys.map((key) => [key, record.publicValues?.[key] ?? null]));
	const hints = {};
	const secretsStored = [];
	for (const key of secretKeys) {
		const stored = isSecretStored(record, key);
		if (stored) secretsStored.push(key);
		hints[key] = stored && record.hints[key] ? `${HINT_PREFIX}${record.hints[key]}` : null;
	}
	return {
		title: record.title ?? names.get(record.gatewayCode)?.name ?? record.gatewayCode,
		gatewayCode: record.gatewayCode,
		gatewayName: names.get(record.gatewayCode)?.name ?? record.gatewayCode,
		priority: record.priority ?? null,
		active: record.status === GatewayCredentialStatus.ACTIVE,
		allowRefund: record.allowRefund !== false,
		sessionTimeout: record.sessionTimeout ?? 0,
		credentials,
		hints,
		secretsStored,
		verifiedAt: record.verifiedAt ?? null,
		updatedAt: record.updatedAt ?? null,
		webhookUrl: client?.supportsCallbacks ? merchantWebhookUrl(record.gatewayCode, record.merchantId) : null,
	};
}

/** What the activity log keeps of an entry: everything but secrets (only their names). */
function auditOf(entry) {
	if (!entry) return null;
	return {
		title: entry.title,
		gatewayCode: entry.gatewayCode,
		priority: entry.priority,
		active: entry.active,
		allowRefund: entry.allowRefund,
		sessionTimeout: entry.sessionTimeout,
		credentials: entry.credentials,
		secretsStored: entry.secretsStored,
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

/** The ServiceResult of a failed verification of entry `index` (no secret in it). */
function verificationFailure(client, verification, index) {
	if (verification.reason === VERIFICATION_REJECTED) {
		const message = `${client.code}: the acquirer rejected these credentials`;
		return fail(HttpStatus.UNPROCESSABLE_ENTITY, message, ErrorCodes.GATEWAY_CREDENTIALS_REJECTED, {
			gatewayCode: client.code,
			reason: verification.message,
			index,
			issues: [{ path: `acquirers.${index}.credentials`, message }],
		});
	}
	return fail(
		HttpStatus.SERVICE_UNAVAILABLE,
		`${client.code}: the acquirer could not be reached to verify these credentials; nothing was saved`,
		ErrorCodes.GATEWAY_UNAVAILABLE,
		{ gatewayCode: client.code, reason: verification.message, index }
	);
}

/* ---------------------------------------------------------------- service */

/**
 * GET /core/merchants/:merchantId/acquirers (staff).
 * @param {string} merchantId
 * @returns {Promise<object>} ServiceResult, data: { paymentsEnabled, acquirers } (by priority).
 *          404 MERCHANT_NOT_FOUND.
 */
async function listAcquirers(merchantId, message = 'OK') {
	const merchant = await findMerchantById(merchantId);
	if (!merchant) return merchantNotFound(merchantId);
	const [records, names, settings] = await Promise.all([
		credentialDBO.listByMerchant(merchantId),
		gatewayInfo(),
		getMerchantSettings(merchantId),
	]);
	const acquirers = records
		.map((record) => describeEntry(record, names))
		.sort((a, b) => (a.priority ?? 1000) - (b.priority ?? 1000) || a.gatewayCode.localeCompare(b.gatewayCode));
	return ok({ paymentsEnabled: settings?.paymentsEnabled !== false, acquirers }, message);
}

/**
 * Resolves one validated entry of a PUT against its stored record: credential checks, the
 * values to store, and whether the acquirer must verify them.
 * @returns {{ issues: object[], plan?: object }}
 */
function planEntry(entry, index, existing, gateway) {
	const client = clientFor(entry.gatewayCode);
	const fields = credentialFields(client, gateway);
	const storedSecrets = openSecrets(existing) ?? {};
	const storedSecretKeys = Object.keys(storedSecrets);
	const prefix = (path) => `acquirers.${index}.credentials${path ? `.${path}` : ''}`;

	// Blank values are "not sent": a blank secret keeps the stored one.
	const sent = Object.fromEntries(Object.entries(entry.credentials ?? {}).filter(([, value]) => value !== ''));
	const validation = validateAcquirerCredentials(fields, sent, { storedSecretKeys });
	if (!validation.success) {
		return {
			issues: validation.details.issues.map((issue) => ({ path: prefix(issue.path), message: issue.message })),
		};
	}
	// Preserve values saved before manual field configuration, even on a settings-only edit.
	const publicValues = { ...existing?.publicValues };
	const secrets = { ...storedSecrets };
	for (const field of fields) {
		const value = validation.data[field.key] ?? (field.secret ? storedSecrets[field.key] : undefined);
		if (value === undefined) {
			delete publicValues[field.key];
			continue;
		}
		if (field.secret) secrets[field.key] = value;
		else publicValues[field.key] = value;
	}
	if (client.usesMerchantCredentials && !fields.length && !existing) {
		return { issues: [{ path: prefix(''), message: 'Configure credential fields for this acquirer first.' }] };
	}
	const acquirerIssues = client.usesMerchantCredentials
		? client.constructor.checkCredentials({ ...publicValues, ...secrets })
		: [];
	if (acquirerIssues.length > 0) {
		return { issues: acquirerIssues.map(({ path, message }) => ({ path: prefix(path), message })) };
	}

	const before = existing ? { publicValues: existing.publicValues ?? {}, secrets: storedSecrets } : null;
	const changedFields = changedFieldsOf(fields, before, { publicValues, secrets });
	const credentialsChanged = !existing || changedFields.length > 0;
	return {
		issues: [],
		plan: {
			index,
			entry,
			client,
			existing,
			publicValues,
			secrets,
			changedFields,
			credentialsChanged,
			// Verify new, changed and previously unverified merchant accounts.
			needsVerification: client.usesMerchantCredentials && (credentialsChanged || existing?.verifiedAt == null),
		},
	};
}

/** @returns {boolean} anything stored about the entry differs */
function entryChanged(plan, status) {
	const { existing, entry } = plan;
	if (!existing || plan.credentialsChanged || plan.verifiedAt !== (existing.verifiedAt ?? null)) return true;
	return (
		existing.title !== entry.title ||
		existing.priority !== entry.priority ||
		existing.status !== status ||
		(existing.allowRefund !== false) !== entry.allowRefund ||
		(existing.sessionTimeout ?? 0) !== entry.sessionTimeout
	);
}

/** @returns {string} changes whenever an entry is added, removed or saved */
function versionOf(records) {
	return records
		.map((record) => `${record.gatewayCode}|${record.secret?.data}|${record.updatedAt?.getTime()}`)
		.sort()
		.join('\n');
}

const LIVE_JOB = [JobStatus.QUEUED, JobStatus.ACTIVE];

/** @private distinct `payload[key]` of the jobs that match (platform-wide: only few are ever open) */
async function jobSubjects(filter, key, session) {
	const jobs = await Job.find(filter).select('payload').session(session).lean().exec();
	return [...new Set(jobs.map((job) => job.payload?.[key]).filter(Boolean))];
}

/**
 * @private Charges on closed payments, or on attempts the payment moved away from, that PayFlow still
 * has to give back through the account. A reversal that gave up (DEAD) counts: a sync starts it again.
 * A resolve job that gave up does not: nothing would ever end the block.
 */
async function countOpenCharges(filter, session) {
	const [paymentIds, attemptIds] = await Promise.all([
		jobSubjects(
			{ name: JobNames.PAYMENT_REVERSE_LATE_CHARGE, status: { $in: [...LIVE_JOB, JobStatus.DEAD] } },
			'paymentId',
			session
		),
		jobSubjects({ name: JobNames.PAYMENT_RESOLVE_TIMEOUT, status: { $in: LIVE_JOB } }, 'attemptId', session),
	]);
	const reversals = await Payment.countDocuments({ ...filter, _id: { $in: paymentIds } }, { session });
	const attempts = await PaymentAttempt.countDocuments(
		{ ...filter, _id: { $in: attemptIds }, resolution: null },
		{ session }
	);
	return reversals + attempts;
}

/** @private closed payments of the account that the 24-hour late-charge watch still asks about */
async function countWatchedPayments(filter, session) {
	const paymentIds = await jobSubjects(
		{ name: JobNames.PAYMENT_POLL_STATUS, status: { $in: LIVE_JOB }, 'payload.checkLateCharge': true },
		'paymentId',
		session
	);
	return Payment.countDocuments({ ...filter, _id: { $in: paymentIds } }, { session });
}

/**
 * Refuses to take away an acquirer account that open work still needs: the acquirer would no longer
 * know those payments and refunds, and money held on the old account could not be followed up.
 * Closed payments that are only watched for a late charge do not block (that would take 24 hours
 * after every cancelled payment); they are counted for the log and the activity entry.
 * @param {string} merchantId
 * @param {object[]} records stored entries that are removed or get another account
 * @param {import('mongoose').ClientSession} session
 * @returns {Promise<number>} closed payments whose late-charge watch loses its account
 * @throws {ApiError} 409 ACQUIRER_ACCOUNT_IN_USE
 */
async function assertAccountsUnused(merchantId, records, session) {
	let watched = 0;
	for (const record of records) {
		const client = clientFor(record.gatewayCode);
		if (!client) continue; // nothing can be called with it either
		const filter = { merchantId, 'acquirerAccount.fingerprint': accountFingerprintOf(client, record.publicValues) };
		const openPayments = await Payment.countDocuments(
			{ ...filter, status: { $in: OPEN_PAYMENT_STATUSES } },
			{ session }
		);
		const pendingRefunds = await Refund.countDocuments({ ...filter, status: RefundStatus.PENDING }, { session });
		const openCharges = await countOpenCharges(filter, session);
		if (openPayments + pendingRefunds + openCharges === 0) {
			watched += await countWatchedPayments(filter, session);
			continue;
		}
		throw ApiError.conflict(
			`${record.gatewayCode}: this account still has open work (open payments: ${openPayments}, pending refunds: ${pendingRefunds}, charges to reverse or resolve: ${openCharges}). Wait until it is finished before changing or removing the account. Nothing was saved.`,
			ErrorCodes.ACQUIRER_ACCOUNT_IN_USE,
			{ gatewayCode: record.gatewayCode, openPayments, pendingRefunds, openCharges }
		);
	}
	return watched;
}

/**
 * PUT /core/merchants/:merchantId/acquirers (staff) - replaces the merchant's acquirer list.
 *
 *  - Each entry's credentials are checked against the gateway's configured fields and
 *    checkCredentials() (400 VALIDATION_ERROR, paths `acquirers.<i>.credentials.<key>`). A blank
 *    or omitted secret keeps the stored one.
 *  - New or changed credentials, and stored ones never verified, are verified with the acquirer
 *    first (verifyCredentials): rejected -> 422 GATEWAY_CREDENTIALS_REJECTED, unreachable ->
 *    503 GATEWAY_UNAVAILABLE; nothing is saved. Entries of a credentials-only acquirer (created
 *    with POST /core/gateways, no integration) are the exception: stored without verification,
 *    `verifiedAt` null.
 *  - 409 CONCURRENT_MODIFICATION when another save changed the list meanwhile (a blank secret would
 *    bring back the one this request read); 409 ACQUIRER_ACCOUNT_IN_USE when an entry is removed or
 *    gets another account while open payments, refunds or charges to give back use it (a new secret
 *    alone is fine).
 *  - Then, in one transaction: every new or changed entry is written, entries missing from the
 *    list are deleted, `paymentsEnabled` is stored, and one activity entry records before / after.
 *
 * @param {string} merchantId
 * @param {{ paymentsEnabled?: boolean, acquirers: object[] }} input validated (validateReplaceAcquirers)
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @param {{ verify?: boolean }} [options] verify: false trusts the values as verified - INTERNAL
 *        (the seed and test factories, with the Razorpay mock's account), never reachable from a
 *        request; refused under production
 * @returns {Promise<object>} ServiceResult, data: { paymentsEnabled, acquirers } as GET
 */
async function replaceAcquirers(merchantId, input, ctx, { verify = true } = {}) {
	if (verify !== true && config.isProd) {
		throw new Error('Saving acquirer credentials without verification is refused in production');
	}
	const merchant = await findMerchantById(merchantId);
	if (!merchant) return merchantNotFound(merchantId);

	const [stored, settings, names] = await Promise.all([
		credentialDBO.listByMerchant(merchantId, { withSecret: true }),
		getMerchantSettings(merchantId),
		gatewayInfo(),
	]);
	const byCode = new Map(stored.map((record) => [record.gatewayCode, record]));

	const issues = [];
	const plans = [];
	input.acquirers.forEach((entry, index) => {
		const result = planEntry(entry, index, byCode.get(entry.gatewayCode) ?? null, names.get(entry.gatewayCode));
		issues.push(...result.issues);
		if (result.plan) plans.push(result.plan);
	});
	if (issues.length > 0) {
		return fail(HttpStatus.BAD_REQUEST, issues[0].message, ErrorCodes.VALIDATION_ERROR, { issues });
	}

	// Verification happens before any write, outside the transaction (network calls).
	for (const plan of plans) {
		// A credentials-only acquirer has no integration to verify against: its values are stored,
		// never verified (verifiedAt stays null, so the entry is never routable) and never sent to it.
		if (plan.client.credentialsOnly === true) {
			plan.verifiedAt = null;
			continue;
		}
		if (!plan.needsVerification) {
			plan.verifiedAt = plan.existing?.verifiedAt ?? (!plan.client.usesMerchantCredentials ? new Date() : null);
			continue;
		}
		if (verify !== true) {
			plan.verifiedAt = new Date();
			continue;
		}
		const verification = await plan.client.verifyCredentials(ctx?.requestId ?? '', {
			...plan.publicValues,
			...plan.secrets,
		});
		if (!verification?.ok) {
			return verificationFailure(plan.client, verification ?? { reason: 'UNREACHABLE' }, plan.index);
		}
		plan.verifiedAt = new Date();
	}

	const keptCodes = new Set(plans.map((plan) => plan.entry.gatewayCode));
	const removed = stored.filter((record) => !keptCodes.has(record.gatewayCode));
	const writes = plans.filter((plan) =>
		entryChanged(plan, plan.entry.active ? GatewayCredentialStatus.ACTIVE : GatewayCredentialStatus.DISABLED)
	);
	const enabledBefore = settings?.paymentsEnabled !== false;
	const enabledAfter = input.paymentsEnabled ?? enabledBefore;
	if (writes.length === 0 && removed.length === 0 && enabledBefore === enabledAfter) {
		return listAcquirers(merchantId, 'Acquirers saved (nothing changed)');
	}

	const accountChanged = ({ existing, client, publicValues }) =>
		existing && accountFingerprintOf(client, existing.publicValues) !== accountFingerprintOf(client, publicValues);
	const accountsLeft = [...removed, ...writes.filter(accountChanged).map((plan) => plan.existing)];
	const before = stored.map((record) => auditOf(describeEntry(record, names)));
	let watched = 0;
	await withTransaction(async (session) => {
		const current = await credentialDBO.listByMerchant(merchantId, { session, withSecret: true });
		if (versionOf(current) !== versionOf(stored)) {
			throw ApiError.conflict(
				'The acquirer list was changed by someone else. Reload it and save again.',
				ErrorCodes.CONCURRENT_MODIFICATION,
				{ merchantId }
			);
		}
		watched = await assertAccountsUnused(merchantId, accountsLeft, session);
		for (const plan of writes) {
			const { entry } = plan;
			await credentialDBO.upsert(
				merchantId,
				entry.gatewayCode,
				{
					title: entry.title,
					priority: entry.priority,
					status: entry.active ? GatewayCredentialStatus.ACTIVE : GatewayCredentialStatus.DISABLED,
					allowRefund: entry.allowRefund,
					sessionTimeout: entry.sessionTimeout,
					publicValues: plan.publicValues,
					secret: seal(plan.secrets, credentialAad(merchantId, entry.gatewayCode)),
					hints: hintsOf(plan.secrets),
					verifiedAt: plan.verifiedAt,
					updatedBy: ctx?.actor?.id ?? null,
				},
				{ session }
			);
		}
		for (const record of removed) await credentialDBO.remove(merchantId, record.gatewayCode, { session });
		if (enabledBefore !== enabledAfter) {
			await MerchantSettings.updateOne(
				{ merchantId },
				{ $set: { paymentsEnabled: enabledAfter, updatedBy: ctx?.actor?.id ?? null } },
				{ session }
			).exec();
		}
		const after = (await credentialDBO.listByMerchant(merchantId, { session })).map((record) =>
			auditOf(describeEntry(record, names))
		);
		await recordActivity({
			ctx,
			session,
			action: ActivityActions.MERCHANT_ACQUIRERS_UPDATED,
			resourceType: ActivityResourceTypes.MERCHANT,
			resourceId: merchantId,
			merchantId,
			description: `Acquirers of "${merchant.name}" updated (${after.length} entr${after.length === 1 ? 'y' : 'ies'})`,
			changes: {
				before: { paymentsEnabled: enabledBefore, acquirers: before },
				after: { paymentsEnabled: enabledAfter, acquirers: after },
			},
			metadata: {
				saved: writes.map((plan) => plan.entry.gatewayCode),
				removed: removed.map((record) => record.gatewayCode),
				changedFields: Object.fromEntries(
					writes
						.filter((plan) => plan.changedFields.length > 0)
						.map((plan) => [plan.entry.gatewayCode, plan.changedFields])
				),
				...(watched > 0 ? { closedPaymentsStillWatched: watched } : {}),
			},
		});
	});
	if (watched > 0) {
		AppLogger.warn(
			{ step: StepStatus.ACQUIRER_ACCOUNT_CHANGED, reqId: ctx?.requestId, merchantId },
			{
				message: 'late charges on recently closed payments can no longer be found: their acquirer account was replaced',
				closedPaymentsStillWatched: watched,
			}
		);
	}
	// Any change of an entry (credentials, status, verification...) drops its cached client.
	for (const plan of writes) emitChanged(merchantId, plan.entry.gatewayCode);
	for (const record of removed) emitChanged(merchantId, record.gatewayCode);

	return listAcquirers(merchantId, 'Acquirers saved');
}

/**
 * The acquirer entry of (merchant, gateway), without secrets (refund permission, routing).
 * @returns {Promise<object|null>} lean record
 */
async function findAcquirer(merchantId, gatewayCode) {
	if (!merchantId || !gatewayCode) return null;
	return credentialDBO.findOne(merchantId, gatewayCode);
}

/* -------------------------------------------------------------- migration */

// Remove retired fields and encrypt any password previously marked public. Match the original ciphertext
// so a concurrent credential update wins. Keep all other custom fields intact.
async function migrateRazorpayCredentials() {
	const collection = MerchantGatewayCredential.collection;
	const records = collection.find({
		gatewayCode: 'razorpay',
		$or: [
			{ 'hints.webhookSecret': { $exists: true } },
			{ 'publicValues.webhookSecret': { $exists: true } },
			{ 'publicValues.password': { $exists: true } },
		],
	});
	for await (const record of records) {
		const secrets = openSecrets(record);
		if (!secrets) continue;
		delete secrets.webhookSecret;
		const password = record.publicValues?.password;
		if (password && !secrets.password) secrets.password = password;
		await collection.updateOne(
			{ _id: record._id, 'secret.data': record.secret.data },
			{
				$set: { secret: seal(secrets, credentialAad(record.merchantId, record.gatewayCode)), hints: hintsOf(secrets) },
				$unset: { 'publicValues.webhookSecret': '', 'publicValues.password': '' },
			}
		);
	}
}

/**
 * Brings records written before the acquirer list to its shape; idempotent, run at boot.
 *  1. Entries without a title get the gateway's name; without a priority, the merchant's next
 *     free priorities in gateway-code order; missing allowRefund / sessionTimeout get true / 0.
 *  2. The retired merchant setting `routing.enabledGateways` (the "use for routing" switch): when
 *     it was not empty, the merchant's entries it did not list become DISABLED; then the field
 *     is removed from every settings document.
 * @returns {Promise<{ titled: number, prioritized: number, disabled: number, settingsCleaned: number }>}
 */
async function migrateAcquirerEntries() {
	await migrateRazorpayCredentials();
	await Gateway.collection.updateOne(
		{ code: 'razorpay', extraCredentialFields: { $elemMatch: { key: 'password', secret: false } } },
		{ $set: { 'extraCredentialFields.$.secret': true } }
	);
	await Gateway.collection.updateOne(
		{ code: 'razorpay', 'extraCredentialFields.key': 'webhookSecret' },
		{ $pull: { extraCredentialFields: { key: 'webhookSecret' } } }
	);
	const names = await gatewayInfo();
	const result = { titled: 0, prioritized: 0, disabled: 0, settingsCleaned: 0 };

	await MerchantGatewayCredential.updateMany({ allowRefund: { $exists: false } }, { $set: { allowRefund: true } });
	await MerchantGatewayCredential.updateMany({ sessionTimeout: { $exists: false } }, { $set: { sessionTimeout: 0 } });

	const incomplete = await MerchantGatewayCredential.find({ $or: [{ title: null }, { priority: null }] })
		.select({ merchantId: 1 })
		.lean()
		.exec();
	for (const merchantId of new Set(incomplete.map((record) => record.merchantId))) {
		const records = await credentialDBO.listByMerchant(merchantId);
		const used = new Set(records.map((record) => record.priority).filter((priority) => priority != null));
		let next = 1;
		const missing = records
			.filter((record) => record.title == null || record.priority == null)
			.sort((a, b) => a.gatewayCode.localeCompare(b.gatewayCode));
		for (const record of missing) {
			const fields = {};
			if (record.title == null) {
				fields.title = names.get(record.gatewayCode)?.name ?? record.gatewayCode;
				result.titled++;
			}
			if (record.priority == null) {
				while (used.has(next)) next++;
				fields.priority = next;
				used.add(next);
				result.prioritized++;
			}
			await credentialDBO.updateFields(merchantId, record.gatewayCode, fields);
		}
	}

	// The field left the schema: read and remove it through the raw collection.
	const settingsCollection = MerchantSettings.collection;
	const restricted = await settingsCollection
		.find({ 'routing.enabledGateways.0': { $exists: true } }, { projection: { merchantId: 1, routing: 1 } })
		.toArray();
	for (const settings of restricted) {
		const allowed = new Set(settings.routing.enabledGateways);
		const outcome = await MerchantGatewayCredential.updateMany(
			{
				merchantId: settings.merchantId,
				gatewayCode: { $nin: [...allowed] },
				status: GatewayCredentialStatus.ACTIVE,
			},
			{ $set: { status: GatewayCredentialStatus.DISABLED } }
		);
		result.disabled += outcome.modifiedCount ?? 0;
	}
	const cleaned = await settingsCollection.updateMany(
		{ 'routing.enabledGateways': { $exists: true } },
		{ $unset: { 'routing.enabledGateways': '' } }
	);
	result.settingsCleaned = cleaned.modifiedCount ?? 0;

	if (Object.values(result).some((count) => count > 0)) {
		AppLogger.info({ step: StepStatus.SERVER_STARTED }, { message: 'merchant acquirer entries migrated', ...result });
	}
	return result;
}

module.exports = {
	HINT_MIN_SECRET_LENGTH,
	listAcquirers,
	replaceAcquirers,
	findAcquirer,
	onCredentialsChanged,
	migrateAcquirerEntries,
	isRoutable,
	hintsOf,
};
