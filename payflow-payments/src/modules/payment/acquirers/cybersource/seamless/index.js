// src/modules/payment/acquirers/cybersource/seamless/index.js

const crypto = require('crypto');

const jose = require('node-jose');

const { appUrl } = require('../../../../../config.js');
const ConfigSettings = require('../../../../../database/models/config_settings.js');
const Merchant = require('../../../../../database/models/merchant.js');
const MrtCardTokenDetails = require('../../../../../database/models/mrt_card_token_details.js');
const Order = require('../../../../../database/models/order.js');
const Refund = require('../../../../../database/models/refundModel.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const {
	FAILURE_SOURCES,
	FAILURE_STEPS,
	normalizeFailure,
	toStatusFailureFields,
} = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

// Cybersource REST Payments API — seamless (server-to-server card).
//
// Card data is collected on the PayFlow host page and sent directly to Cybersource
// via the REST Payments API (POST /pts/v2/payments). Auth is Cybersource's
// HTTP-Signature scheme (HMAC-SHA256 over a canonical signing string). PayFlow
// drives the 3DS step-up redirect. Only CARD is supported in seamless mode.
//
// TODO(go-live) — verify against the merchant's Cybersource REST profile:
//   - Endpoints: test HOST 'apitest.cybersource.com', prod 'api.cybersource.com'.
//     BASE_URL defaults to `https://${HOST}`.
//   - Credential field names: MERCHANT_ID, API_KEY_ID, SECRET_KEY (base64, the
//     shared-secret key from the REST key pair), HOST, optional BASE_URL.
//     SECRET_KEY / card / CVV must NEVER be logged.
//   - HTTP-Signature exactness: signing-string line order + header list
//     ('host date (request-target)[ digest] v-c-merchant-id'), digest only on
//     POST, signature = base64(HMAC-SHA256(signingString, base64Decode(SECRET_KEY))).
//   - Card `type` code map (_cardType): 001 Visa / 002 MC / 003 Amex / 004
//     Discover / 005 Diners / 007 JCB — confirm the full set your MID accepts.
//   - amount: MAJOR units, 2 decimals; currency upper-cased ISO-4217. The seamless
//     flow receives order.amount in MINOR units (unlike nonseamless, where
//     captureOrder has already divided), so createOrder divides by 100. Refunds go
//     through convertRefundAmount(), which does the same for CYBERSOURCE_SL.
//   - **Full 3DS Payer Authentication is NOT wired.** Cybersource Payer Auth is a
//     multi-call flow (setup → enrollment/check → validate). Here we only take the
//     simplified path: if createOrder returns PENDING_AUTHENTICATION /
//     AUTHENTICATION_REQUIRED with a step-up URL we redirect to it. Wiring the
//     setup + enrollment + validate calls is a go-live task.
//   - statusCheck endpoint: GET /tss/v2/transactions/{id} (TSS). Confirm status
//     field path (applicationInformation.status) and success values.
//   - Webhooks (Notification Subscriptions): see webhook() below and
//     cybersourceSL.md §5 for the credential fields and subscription set-up.

const DEFAULT_HOST = 'apitest.cybersource.com';
const PAYMENTS_PATH = '/pts/v2/payments';
const TRANSACTIONS_PATH = '/tss/v2/transactions';

// Cybersource REST response `status` values that indicate a successful (or
// still-in-flight-but-not-failed) authorization.
const SUCCESS_STATUSES = ['AUTHORIZED', 'PARTIAL_AUTHORIZED', 'PENDING', 'TRANSMITTED', 'SETTLED'];

// createOrder statuses that require a 3DS step-up redirect (simplified path).
const AUTH_REQUIRED_STATUSES = ['PENDING_AUTHENTICATION', 'AUTHENTICATION_REQUIRED'];

// Decision Manager held the order for manual review: the bank approved it but it
// is neither captured nor failed until a reviewer accepts or rejects it (a
// rejection reverses the authorization). Pending, not a decline.
const REVIEW_STATUSES = ['AUTHORIZED_PENDING_REVIEW', 'PENDING_REVIEW'];

// Statuses a `payments.authorization.status.rejected` notification carries
// (Webhooks guide, Supported Products and Event Types), plus a Decision Manager
// rejection. Only these get failure_* fields on a webhook result.
const WEBHOOK_DECLINE_STATUSES = [
	'DECLINED',
	'INVALID_REQUEST',
	'SERVER_ERROR',
	'SERVER_TIMEOUT',
	'SERVICE_TIMEOUT',
	'AUTHORIZED_RISK_DECLINED',
];

// Common Cybersource reason_code → message. Always prefer the response
// errorInformation.message; this only backfills when Cybersource sends none.
// (Shared with the non-seamless Secure Acceptance client.)
const CYBERSOURCE_REASON_CODES = Object.freeze({
	100: 'Successful transaction',
	102: 'One or more fields contain invalid data',
	202: 'Expired card — customer should use another card',
	203: 'General decline of the card — customer should contact their bank',
	204: 'Insufficient funds — customer should use another card or top up',
	231: 'Invalid account number — customer should check card details',
});

/**
 * Drops keys whose value is `undefined`, `null` or an empty/whitespace string.
 * Cybersource rejects empty-string `billTo` members with `INVALID_REQUEST`
 * rather than ignoring them, so optional address fields must be omitted
 * entirely when the order carries no billing address.
 * @param {object} obj - Flat field map
 * @returns {object} The same map without empty members
 */
function omitEmpty(obj) {
	return Object.fromEntries(
		Object.entries(obj).filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== '')
	);
}

// Tokenization (TMS). Same shape as the N-Genius Standard saved-card flow: PayFlow
// vaults the PAN itself, and the acquirer's own token for that card is kept
// alongside it on mrt_card_token_details — card_token_ni there, card_token_cybs
// here. A later charge sends the token instead of the PAN and falls back to the
// raw card whenever the token is missing or unusable.
//
// `paymentInstrument` is the type stored: it is per-card and self-contained,
// whereas a `customer` token can hold several cards and would be ambiguous once a
// customer saves a second one.
const TOKEN_TYPES = ['customer', 'paymentInstrument', 'instrumentIdentifier'];

/**
 * Encrypts a TMS token as `v1:<iv>:<ciphertext>:<tag>` with
 * config_settings.card_token_cybs_AES256_algo_key (64 hex chars or 32 raw).
 *
 * A fresh random IV per value, and the GCM tag kept — unlike the card_token_ni
 * helpers, which reuse one fixed salt as the IV and discard the tag. A repeated
 * IV in GCM reuses the keystream across rows, and an unverified tag lets a
 * tampered ciphertext decrypt to something plausible.
 * @param {string} type - TMS token type, e.g. 'paymentInstrument'
 * @param {string} id - Token id
 * @returns {Promise<string|null>} Ciphertext, or null when the key is missing
 */
async function encryptCybsToken(type, id) {
	try {
		const raw = (await ConfigSettings.find())[0]?.card_token_cybs_AES256_algo_key;
		const key = raw && (/^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'utf8'));
		if (!key || key.length !== 32) {
			console.error('Cybersource SL: card_token_cybs_AES256_algo_key not configured — TMS token not stored');
			return null;
		}
		const iv = crypto.randomBytes(12);
		const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
		const ct = Buffer.concat([cipher.update(`${type}|${id}`, 'utf8'), cipher.final()]);
		return ['v1', iv.toString('hex'), ct.toString('hex'), cipher.getAuthTag().toString('hex')].join(':');
	} catch (err) {
		console.error('Cybersource SL: TMS token encryption failed:', err.message);
		return null;
	}
}

/**
 * Decrypts a stored TMS token. The GCM tag is verified, so a tampered value
 * returns null instead of a wrong-but-plausible token.
 * @param {string} stored - mrt_card_token_details.card_token_cybs
 * @returns {Promise<{type: string, id: string}|null>}
 */
async function decryptCybsToken(stored) {
	const parts = String(stored || '').split(':');
	if (parts.length !== 4 || parts[0] !== 'v1') {
		return null;
	}
	try {
		const raw = (await ConfigSettings.find())[0]?.card_token_cybs_AES256_algo_key;
		const key = raw && (/^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'utf8'));
		if (!key || key.length !== 32) {
			return null;
		}
		const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(parts[1], 'hex'));
		decipher.setAuthTag(Buffer.from(parts[3], 'hex'));
		const plain = Buffer.concat([decipher.update(Buffer.from(parts[2], 'hex')), decipher.final()]).toString('utf8');
		const [type, ...rest] = plain.split('|');
		return type && rest.length ? { type, id: rest.join('|') } : null;
	} catch (err) {
		// A bad stored value must not fail the payment — the caller charges the PAN.
		console.error('Cybersource SL: TMS token decryption failed:', err.message);
		return null;
	}
}

/** Parse "MM/YY" or "MM/YYYY" into { exp_month, exp_year } (4-digit year). */
function parseExpiry(expDate) {
	const [month, yearStr] = String(expDate).replace(/\s+/g, '').split('/');
	let exp_year;
	if (yearStr && yearStr.length === 2) {
		const currentYear = new Date().getFullYear();
		const currentCentury = Math.floor(currentYear / 100) * 100;
		const twoDigitYear = parseInt(yearStr, 10);
		const fullYear = currentCentury + twoDigitYear;
		exp_year = fullYear < currentYear - 20 ? fullYear + 100 : fullYear;
	} else {
		exp_year = parseInt(yearStr, 10);
	}
	return { exp_month: parseInt(month, 10), exp_year };
}

/**
 * Maps a Cybersource refund `status` to the refund status codes
 * `processRefund` understands. Anything unmapped stays null so the caller's
 * `default` branch logs it rather than this map silently inventing a result.
 *
 * `PENDING` is Cybersource's **successful** answer to a refund request, not a
 * maybe: the refund is accepted and queued for the settlement batch (their REST
 * example shows exactly this). It becomes `TRANSMITTED` when sent to the
 * processor and `SETTLED` once complete; refund webhooks report that step as
 * `BATCHED`. There is no synchronous status beyond `PENDING` to wait for.
 *
 * It is therefore mapped to `REFUND_SUCCESS`, the same way PayTabs maps its
 * approved (`A`) refund to `REFUNDED`. Reporting `REFUND_PENDING` instead left
 * the order at `REFUND_PENDING`, which `refundOrderService` does not accept as a
 * refundable state — so the first partial refund blocked every later one — and
 * left `refunded_amount` at 0, so the over-refund guard compared against the
 * wrong number. Only a real failure (below) is a failure.
 * @param {string} status - Cybersource `status` from the refunds response
 * @returns {string|null} A PayFlow refund status code, or null when unrecognised
 */
function mapCybersourceRefundStatus(status) {
	switch (status) {
		case 'PENDING':
		case 'ACCEPTED':
		case 'BATCHED':
		case 'TRANSMITTED':
		case 'SETTLED':
		case 'COMPLETED':
			return 'REFUND_SUCCESS';
		case 'DECLINED':
		case 'INVALID_REQUEST':
		case 'VOIDED':
		case 'CANCELLED':
			return 'REFUND_FAILED';
		default:
			return status || null;
	}
}

/**
 * The status of a payment from its Transaction Details (TSS) record — or from
 * the stored authorization, which has the same shape.
 *
 * TSS usually carries it in `applicationInformation.status` (e.g. PENDING for a
 * captured sale awaiting settlement), but omits it for some outcomes — observed
 * for a Decision Manager review. Then the per-service `applications` decide:
 * `ics_decision` DREVIEW (reason 480) is a review, DREJECT (481) a rejection;
 * otherwise `ics_auth` rCode 1 / 0 is an approval / decline.
 * @param {object} record - TSS record
 * @returns {string|null} Payment status, or null when it cannot be determined
 */
function resolveTssStatus(record = {}) {
	const info = record.applicationInformation || {};
	if (info.status) {
		return info.status;
	}
	if (record.status) {
		return record.status;
	}
	const apps = info.applications || [];
	const decision = apps.find((a) => a.name === 'ics_decision');
	const flag = String(decision?.rFlag || '').toUpperCase();
	const reasonCode = String(info.reasonCode ?? '');
	if (flag === 'DREVIEW' || reasonCode === '480') {
		return 'AUTHORIZED_PENDING_REVIEW';
	}
	if (flag === 'DREJECT' || reasonCode === '481') {
		return 'AUTHORIZED_RISK_DECLINED';
	}
	const auth = apps.find((a) => a.name === 'ics_auth');
	if (auth?.rCode != null) {
		return String(auth.rCode) === '1' ? 'AUTHORIZED' : 'DECLINED';
	}
	return null;
}

/**
 * Maps a Transaction Details (TSS) record for a REFUND to a PayFlow refund status
 * code — the same codes the PayPal / Cashfree refund status checks emit, so the
 * same `status_mapping` rows apply.
 *
 * The refund itself is the `ics_credit` application: its `rCode` 0 / -1 is a
 * decline / error, and its `status` moves PENDING (accepted, queued for the
 * settlement batch) → TRANSMITTED (sent to the processor), or VOIDED if the
 * refund was cancelled before the batch ran.
 *
 * `PENDING` reads as refunded here for the same reason as in
 * mapCybersourceRefundStatus: the refund was accepted and `refund()` already
 * counted it. Reporting `REFUND_PENDING` would drag an order that is already
 * REFUNDED back to REFUND_PENDING on the next status check (same status rank, so
 * the guard allows it) and re-block further refunds.
 * @param {object} tss - GET /tss/v2/transactions/{refundId} response body
 * @param {boolean} isPartial - Whether refunds so far total less than the capture
 * @returns {string|null} PayFlow refund status code, or the native status when unknown
 */
function mapTssRefundStatus(tss = {}, isPartial = false) {
	const info = tss.applicationInformation || {};
	const credit = (info.applications || []).find((a) => a.name === 'ics_credit');
	const rCode = credit?.rCode != null ? String(credit.rCode) : null;
	if (rCode === '0' || rCode === '-1') {
		return 'REFUND_FAILED';
	}
	const nativeStatus = String(credit?.status || info.status || '').toUpperCase();
	switch (nativeStatus) {
		case 'PENDING':
		case 'BATCHED':
		case 'TRANSMITTED':
		case 'SETTLED':
		case 'COMPLETED':
			return isPartial ? 'PARTIAL_REFUNDED' : 'REFUNDED';
		case 'VOIDED':
		case 'CANCELLED':
		case 'FAILED':
		case 'DECLINED':
			return 'REFUND_FAILED';
		default:
			return nativeStatus || null;
	}
}

/**
 * Looks up the current status of every refund recorded against an order, via
 * the Transaction Details API (GET /tss/v2/transactions/{acq_refund_id}), and
 * reduces them to one refund status for the status check — the pattern the
 * PayPal / Cashfree / dLocal clients use. Read-only: nothing is written.
 *
 * Returns null when there are no refunds with a Cybersource id or no lookup
 * succeeds, so the caller falls back to the payment's own status.
 * @param {CybersourceSeamlessClient} client - Transport used to sign and send
 * @param {string} reqId - Request id for logging
 * @param {object} order - Order document (needs trans_id)
 * @param {object} restCredential - { MERCHANT_ID, API_KEY_ID, SECRET_KEY, HOST }
 * @param {string} type - Type.seamless | Type.nonseamless (log label only)
 * @returns {Promise<object|null>} Normalised refund status, or null
 */
async function fetchCybersourceRefundStatus(client, reqId, order, restCredential, type) {
	try {
		const refundRecords = await Refund.find({ trans_id: order.trans_id }).lean();
		const refundsWithIds = (refundRecords || []).filter((r) => r.acq_refund_id);
		if (refundsWithIds.length === 0) {
			return null;
		}

		const results = await Promise.all(
			refundsWithIds.map(async (record) => {
				try {
					const tss = await client._send(
						reqId,
						'get',
						`${TRANSACTIONS_PATH}/${encodeURIComponent(record.acq_refund_id)}`,
						null,
						restCredential,
						order,
						Steps.fetchRefunds,
						type
					);
					return tss?.id ? { record, tss } : null;
				} catch (_err) {
					// One unreadable refund (e.g. not indexed yet) must not hide the others.
					return null;
				}
			})
		);
		const found = results.filter(Boolean);
		if (found.length === 0) {
			return null;
		}

		// Partial vs full: TSS amounts are MAJOR units, the refund record's
		// total_amount (the captured amount) is MINOR — compare in minor units,
		// counting only refunds that have not failed.
		const refundedMinor = found
			.filter(({ tss }) => mapTssRefundStatus(tss) !== 'REFUND_FAILED')
			.reduce(
				(sum, { tss }) => sum + Math.round(Number(tss.orderInformation?.amountDetails?.totalAmount || 0) * 100),
				0
			);
		const latest = found[found.length - 1];
		const capturedMinor = Number(latest.record.total_amount ?? order.amount);
		const mappedStatus = mapTssRefundStatus(latest.tss, refundedMinor < capturedMinor);

		return {
			status_code: mappedStatus,
			payment_ref: String(latest.tss.id),
			payment_id: String(latest.tss.id),
			refund_id: String(latest.tss.id),
			payment_type: 'refund',
			message: `Cybersource refund ${mappedStatus}`,
			// Complete Cybersource refund records, one per refund.
			raw_response: found.map(({ tss }) => tss),
		};
	} catch (error) {
		console.error('Error in Cybersource refund status check:', error.message);
		return null;
	}
}

/**
 * Classifies a non-success Cybersource REST Payments response.
 * `INVALID_REQUEST` is a request-shape problem on our side (OUR_END); every
 * other non-success status (DECLINED / AUTHORIZED_RISK_DECLINED / …) is an
 * acquirer-side decline (ACQUIRER). `code` is `errorInformation.reason` (falling
 * back to `status`); message prefers `errorInformation.message`, then the
 * reason-code map, then a generic string. Step is 3DS for authentication-related
 * failures, otherwise the supplied `defaultStep`.
 * @param {object} resp - REST response body ({ status, errorInformation, ... })
 * @param {string} defaultStep - Step to record when the failure is not 3DS-related
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyCybersourceSeamlessFailure(resp = {}, defaultStep) {
	const errorInfo = resp.errorInformation || {};
	const status = resp.status || null;
	const reason = errorInfo.reason || status || null;
	const code = reason != null ? String(reason) : null;
	const message =
		errorInfo.message || (code != null ? CYBERSOURCE_REASON_CODES[code] : null) || 'Payment failed at Cybersource';
	const isOurEnd = status === 'INVALID_REQUEST' || reason === 'INVALID_REQUEST';
	const is3ds = /authenticat|3-?d(s|secure)|payer.?auth|step.?up|otp/i.test(`${reason || ''} ${message}`);
	return {
		source: isOurEnd ? FAILURE_SOURCES.OUR_END : FAILURE_SOURCES.ACQUIRER,
		code,
		message,
		step: is3ds ? FAILURE_STEPS.THREE_DS : defaultStep,
	};
}

//------------------------------------------------------------------------------
// Webhooks (Notification Subscriptions)
//
// Cybersource POSTs `{ organizationId, webhookId, productId, eventType,
// eventDate, payload, ... }` to the subscribed URL with a `v-c-signature:
// t=<ms>;keyId=<uuid>;sig=<base64>` header. `sig` is base64(HMAC-SHA256(
// base64Decode(digital signature key), `${t}.${body}`)). The digital signature
// key is per organization (POST /kms/egress/v2/keys-sym). Payment events are
// additionally message-level encrypted: the payload is a JWE (RSA-OAEP +
// A256GCM) for the certificate registered via POST /kms/egress/v2/keys-asym.
// Webhooks Implementation Guide: "Validating a Notification with the Digital
// Signature Key" and "Message-Level Encryption".

const WEBHOOK_ACQ_NAME = `${AcqName.cybersource}_${Type.seamless}`;

// A compact JWE is five base64url segments; the encrypted key segment may be
// empty for direct encryption, the others may not.
const COMPACT_JWE_PATTERN = /^[\w-]+\.[\w-]*\.[\w-]+\.[\w-]+\.[\w-]+$/;

/**
 * Splits the `v-c-signature` header into its `t`, `keyId` and `sig` parts.
 * `sig` is base64 and may end in `=` padding, so only the first `=` of each
 * segment separates name from value. Tolerates the quotes and trailing `;`
 * shown in the guide's example.
 * @param {string} header - Raw `v-c-signature` header value
 * @returns {{ t: string, keyId: string|null, sig: string }|null} Parts, or null when malformed
 */
function parseWebhookSignatureHeader(header) {
	if (!header || typeof header !== 'string') {
		return null;
	}
	const parts = {};
	for (const segment of header.replace(/"/g, '').split(';')) {
		const idx = segment.indexOf('=');
		if (idx > 0) {
			parts[segment.slice(0, idx).trim()] = segment.slice(idx + 1).trim();
		}
	}
	if (!parts.t || !parts.sig) {
		return null;
	}
	return { t: parts.t, keyId: parts.keyId || null, sig: parts.sig };
}

/**
 * Verifies a webhook notification's digital signature: base64(HMAC-SHA256
 * keyed with the base64-decoded digital signature key, over `${t}.${rawBody}`),
 * compared in constant time.
 * @param {string} rawBody - Exact request body as received
 * @param {string} signatureHeader - `v-c-signature` header value
 * @param {string} secretKey - Digital signature key, base64 (as Cybersource returns it)
 * @returns {boolean} Whether the signature is valid
 */
function verifyCybersourceWebhookSignature(rawBody, signatureHeader, secretKey) {
	const parsed = parseWebhookSignatureHeader(signatureHeader);
	if (!parsed || !secretKey || typeof rawBody !== 'string') {
		return false;
	}
	const expected = crypto
		.createHmac('sha256', Buffer.from(secretKey, 'base64'))
		.update(`${parsed.t}.${rawBody}`)
		.digest();
	const received = Buffer.from(parsed.sig, 'base64');
	return received.length === expected.length && crypto.timingSafeEqual(expected, received);
}

/**
 * Finds the message-level-encrypted JWE in a notification payload. The guide
 * does not pin down the wrapper, so accept the payload itself or any of its
 * top-level string members that is a compact JWE.
 * @param {*} payload - Notification `payload`
 * @returns {string|null} Compact JWE, or null when the payload is plaintext
 */
function findPayloadJwe(payload) {
	const isJwe = (v) => typeof v === 'string' && COMPACT_JWE_PATTERN.test(v.trim());
	if (isJwe(payload)) {
		return payload.trim();
	}
	if (payload && typeof payload === 'object') {
		const member = Object.values(payload).find(isJwe);
		return member ? member.trim() : null;
	}
	return null;
}

/**
 * Decrypts a message-level-encrypted payload with the private key of the
 * certificate registered for MLE. The key is passed directly rather than via
 * a keystore, so node-jose does not require the JWE `kid` to match.
 * @param {string} jwe - Compact JWE
 * @param {string} privateKeyPem - PEM private key (literal `\n` sequences allowed)
 * @returns {Promise<object>} The decrypted payload
 */
async function decryptWebhookPayload(jwe, privateKeyPem) {
	const pem = String(privateKeyPem).replace(/\\n/g, '\n');
	const key = await jose.JWK.asKey(pem, 'pem');
	const { plaintext } = await jose.JWE.createDecrypt(key).decrypt(jwe);
	return JSON.parse(plaintext.toString('utf8'));
}

/**
 * The identifiers a (decrypted) notification payload may carry. Payment and
 * refund events carry the same fields as the REST response (`id`, `status`,
 * `clientReferenceInformation.code` — our trans_id); Unified Checkout and some
 * other products nest them under `transactionResult` / `data`.
 * @param {object} payload - Decrypted notification payload
 * @returns {{ reference: string|null, ids: string[] }} Our reference and Cybersource ids
 */
function webhookPayloadRefs(payload = {}) {
	const reference =
		payload.clientReferenceInformation?.code ||
		payload.data?.clientReferenceInformation?.code ||
		payload.details?.clientReferenceInformation?.code ||
		null;
	const ids = [payload.id, payload.transactionResult?.id, payload.data?.id, payload.transactionId]
		.filter((v) => typeof v === 'string' || typeof v === 'number')
		.map(String);
	return { reference: reference ? String(reference) : null, ids: [...new Set(ids)] };
}

/**
 * Refusal of a webhook notification (bad signature, missing key, …).
 *
 * Thrown rather than returned: handleAcquirerWebHook processes any result
 * without `transaction_id` using the trans_id it parsed from the (unverified)
 * body, so a returned refusal could still trigger processing. A throw ends the
 * request there — the service answers 500 and processes nothing — and
 * Cybersource retries it, which helps when the cause is our own configuration.
 */
class CybersourceWebhookError extends Error {
	constructor(message) {
		super(message);
		this.name = 'CybersourceWebhookError';
	}
}

/**
 * A result handleAcquirerWebHook answers 200 without processing anything —
 * its `isTestWebhook` path, meant for notifications that carry no payment to
 * update. Used for verified notifications about transactions PayFlow does not
 * have, so Cybersource does not retry them.
 * @param {string} acqName - Acquirer label for logging
 * @param {string} message - What was acknowledged
 * @param {object} [extra] - Extra fields for the log
 * @returns {object} Acknowledge-only result
 */
function webhookAcknowledgement(acqName, message, extra = {}) {
	return { success: true, isTestWebhook: true, message, acqName, ...extra };
}

class CybersourceSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.cybersource, Type.seamless);
	}

	/**
	 * Create + capture a payment server-to-server via the REST Payments API.
	 * Card data is collected on the PayFlow host page and sent to Cybersource
	 * directly; PayFlow drives the (simplified) 3DS step-up redirect. Only CARD is
	 * supported in seamless mode.
	 *
	 * Every result carries `success`: the host-page checkout
	 * (order/service createSeamlessPayment) treats a result without it as a
	 * failure — it marked an AUTHORIZED, captured payment FAIL before this was
	 * added. `acquirer_transaction_id` is written to the order by that caller (it
	 * is otherwise overwritten with ''). `status` / `type` / `action_url` are kept
	 * for the older seamless-order path.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			const pt = order.payment_method_details?.type;
			if (pt !== 'CARD') {
				return {
					success: false,
					message: `Cybersource seamless supports CARD only, got ${pt}`,
					status: false,
					type: viewTypes.RENDER,
					render_data: { view_name: 'error', message: `Cybersource seamless supports CARD only, got ${pt}` },
				};
			}

			const cd = order.payment_method_details.card_details;
			const { exp_month, exp_year } = parseExpiry(cd.exp_date);
			// `billing_details` nests the postal address under `.address` (line1,
			// line2, city, state, postal_code, country) — see the CCAvenue/HyperPay
			// clients. Reading `billing.address` directly yields the whole object.
			const billing = order.billing_details || {};
			const billingAddress = billing.address || {};

			// Saved card: charge the TMS token instead of the PAN when we hold one for
			// this PayFlow token. Any miss falls through to the raw card below.
			const savedToken = await this._savedCybsToken(order);

			// The saved-card page hides the CVV field when a card_token_cybs exists (see
			// skip_cvv in payment/util.js). If that token then turns out unusable here,
			// falling back to the raw card would send a PAN with no CVV. Fail with a
			// message the customer can act on instead — the N-Genius Standard rule.
			if (!savedToken && order.additional_info?.card_token_details?.payflow_id && !cd.card_cvv) {
				const message = 'This saved card cannot be charged right now. Please pay with your card details again.';
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							source: FAILURE_SOURCES.OUR_END,
							code: 'SAVED_CARD_TOKEN_UNUSABLE',
							message: 'card_token_cybs missing/undecryptable and no CVV collected for raw-card fallback',
							step: FAILURE_STEPS.CREATE_ORDER,
						}),
					}
				).catch((dbErr) => console.error('Cybersource SL: could not store failure_reason:', dbErr.message));
				return {
					success: false,
					message,
					status: false,
					type: viewTypes.RENDER,
					render_data: { view_name: 'error', message, errormsg: message },
				};
			}

			// Vault the card while charging it, for a tokenization merchant paying by
			// card (a token payment is already vaulted by definition).
			const wantsToken = Boolean(merchantInfo?.card_tokenization) && !savedToken;

			let paymentInformation;
			if (savedToken) {
				// The token supplies number/expiry/type. The CVV is still sent when the
				// page collected one — Cybersource accepts it with a token.
				paymentInformation = { [savedToken.type]: { id: savedToken.id } };
				if (cd.card_cvv) {
					paymentInformation.card = { securityCode: cd.card_cvv };
				}
			} else {
				paymentInformation = {
					card: {
						number: cd.card_number,
						expirationMonth: String(exp_month).padStart(2, '0'),
						expirationYear: String(exp_year),
						securityCode: cd.card_cvv,
						type: this._cardType(cd.card_number),
					},
				};
			}

			const payload = {
				clientReferenceInformation: { code: order.trans_id },
				processingInformation: {
					capture: true,
					...(wantsToken ? { actionList: ['TOKEN_CREATE'], actionTokenTypes: TOKEN_TYPES } : {}),
				},
				paymentInformation,
				orderInformation: {
					amountDetails: {
						// Cybersource `totalAmount` is MAJOR units with 2 decimals. Unlike the
						// nonseamless flow, the seamless path hands the client `order.amount`
						// in MINOR units, so convert here.
						totalAmount: (Number(order.amount) / 100).toFixed(2),
						currency: (order.curr_code || '').toUpperCase(),
					},
					billTo: omitEmpty({
						firstName: order.customer_first_name,
						lastName: order.customer_last_name,
						email: order.customer_email,
						phoneNumber: order.customer_mobile,
						address1: billingAddress.line1,
						address2: billingAddress.line2,
						locality: billingAddress.city,
						administrativeArea: billingAddress.state,
						postalCode: billingAddress.postal_code,
						// `country` is required by Cybersource; fall back to the order's
						// customer country when no billing address was supplied.
						country: billingAddress.country || order.customer_country,
					}),
				},
			};

			const resp = await this._send(reqId, 'post', PAYMENTS_PATH, payload, credential, order, Steps.createOrder);
			const status = resp.status;

			// Keep Cybersource's id whatever the outcome — without it no later status
			// check can find the transaction (a Decision Manager review was
			// unrecoverable before this).
			if (resp.id) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: resp.id });
			}

			// Keep the TMS token Cybersource just created, but only on an outcome that
			// authorized the card, so a decline never leaves a usable token behind.
			if (SUCCESS_STATUSES.includes(status) || REVIEW_STATUSES.includes(status)) {
				await this._storeCybsToken(order, resp);
			}

			// Successful, in-flight or held-for-review authorization — hand control
			// back to our own response handler to reconcile status. A review is
			// pending, not failed: it resolves when Decision Manager accepts/rejects.
			if (SUCCESS_STATUSES.includes(status) || REVIEW_STATUSES.includes(status)) {
				// Keep Cybersource's own authorization result on the order: it is the
				// only real-time record of the outcome (see _fetchPaymentRecord). Stored
				// under payment_method_details with a dot-path, as the PayGlocal client
				// does, so the rest of that object is untouched. No card data.
				try {
					await Order.updateOne(
						{ _id: order._id },
						{
							'payment_method_details.cybersource_authorization': {
								id: resp.id,
								status,
								submit_time_utc: resp.submitTimeUtc || null,
								approval_code: resp.processorInformation?.approvalCode || null,
								response_code: resp.processorInformation?.responseCode || null,
								authorized_amount: resp.orderInformation?.amountDetails?.authorizedAmount || null,
								currency: resp.orderInformation?.amountDetails?.currency || null,
							},
						}
					);
				} catch (_dbErr) {
					// Never fail an authorized payment over this record. Without it the
					// immediate status check is merely inconclusive until TSS indexes.
					console.error('Failed to store Cybersource authorization result on the order:', _dbErr.message);
				}
				return {
					success: true,
					acquirer_transaction_id: resp.id,
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: `${appUrl}/core/payment/response/${order._id}`,
				};
			}

			// 3DS step-up required — redirect the customer (simplified Payer Auth path).
			const cai = resp.consumerAuthenticationInformation || {};
			const stepUpUrl = cai.stepUpUrl || cai.redirectUrl || cai.acsUrl;
			if (AUTH_REQUIRED_STATUSES.includes(status) && stepUpUrl) {
				return {
					success: true,
					acquirer_transaction_id: resp.id,
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: stepUpUrl,
				};
			}

			// Synchronous decline / invalid request. Persist acquirer-wise failure
			// classification (additive — status flow unchanged).
			const failureInput = classifyCybersourceSeamlessFailure(resp, FAILURE_STEPS.CREATE_ORDER);
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							...failureInput,
							raw: {
								id: resp.id || null,
								status: status || null,
								reason: resp.errorInformation?.reason || null,
								message: resp.errorInformation?.message || null,
							},
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist Cybersource createOrder failure_reason to DB:', _dbErr);
			}
			return {
				success: false,
				message: failureInput.message,
				status: false,
				type: viewTypes.RENDER,
				render_data: { view_name: 'error', message: failureInput.message },
			};
		} catch (e) {
			const errData = e.response?.data;
			console.error(
				'CybersourceSeamlessClient createOrder error:',
				errData?.errorInformation?.message || errData?.message || e.message
			);
			// A Cybersource error body (errorInformation / status) is a genuine
			// decline / invalid-request; anything else (network, our exception) is OUR_END.
			let failureInput;
			if (errData?.errorInformation || errData?.status) {
				failureInput = {
					...classifyCybersourceSeamlessFailure(errData, FAILURE_STEPS.CREATE_ORDER),
					raw: {
						status: errData.status || null,
						reason: errData.errorInformation?.reason || null,
						message: errData.errorInformation?.message || null,
					},
				};
			} else {
				failureInput = {
					source: FAILURE_SOURCES.OUR_END,
					code: String(e.response?.status || 'CREATE_ORDER_EXCEPTION'),
					message: e.message || 'Cybersource payment failed',
					step: FAILURE_STEPS.CREATE_ORDER,
					raw: null,
				};
			}
			try {
				await Order.updateOne({ _id: order._id }, { failure_reason: normalizeFailure(failureInput) });
			} catch (_dbErr) {
				console.error('Failed to persist Cybersource createOrder failure_reason to DB:', _dbErr);
			}
			return {
				success: false,
				message: errData?.errorInformation?.message || e.message || 'Cybersource payment failed',
				status: false,
				type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					message: errData?.errorInformation?.message || e.message || 'Cybersource payment failed',
				},
			};
		}
	}

	/**
	 * Query a transaction's status: Transaction Details (TSS) first, falling back
	 * to the real-time Payments record when TSS has not indexed it yet.
	 */
	async statusCheck(reqId, order, credential) {
		try {
			if (!order.temp_order_id) {
				throw new Error('Missing temp_order_id for status check');
			}
			const resp = await this._fetchPaymentRecord(reqId, order, credential);

			const status = resolveTssStatus(resp);
			const isSuccess = SUCCESS_STATUSES.includes(status);
			const isReview = REVIEW_STATUSES.includes(status);

			// Non-success terminal states carry acquirer-wise failure_* fields. The
			// generic layer clears failure_reason on terminal success. A review is
			// pending, so it carries none.
			let failureDetails = {};
			if (!isSuccess && !isReview) {
				failureDetails = toStatusFailureFields(
					classifyCybersourceSeamlessFailure(
						{ status, errorInformation: resp.errorInformation },
						FAILURE_STEPS.AUTHORIZATION
					)
				);
			}

			const data = {
				status_code: status,
				payment_ref: resp.clientReferenceInformation?.code || order.trans_id,
				payment_id: resp.id || order.temp_order_id,
				raw_response: resp,
				...failureDetails,
			};

			// Refund status wins when a refund exists (as for PayPal / Cashfree).
			const refundStatus = await fetchCybersourceRefundStatus(this, reqId, order, credential, Type.seamless);
			if (refundStatus) {
				data.payment_status = { ...data };
				data.refund_status = refundStatus;
				data.status_code = refundStatus.status_code;
				data.payment_type = 'refund';
				data.message = refundStatus.message;
			}

			return { success: true, data };
		} catch (err) {
			console.error('CybersourceSeamlessClient statusCheck error:', err.response?.data?.message || err.message);
			return {
				success: false,
				data: {
					status_code: 'STATUS_CHECK_ERROR',
					message: err.message || 'Status check failed',
					raw_response: err.response?.data || { error: err.message },
				},
			};
		}
	}

	/** Refund a captured payment (full or partial). */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.cybersource, Type.seamless);
			const resourcePath = `${PAYMENTS_PATH}/${order.temp_order_id}/refunds`;
			const payload = {
				clientReferenceInformation: { code: order.trans_id },
				orderInformation: {
					amountDetails: {
						// Same MAJOR-unit, 2-decimal format as the payment. convertRefundAmount
						// divides the request's minor-unit amount by 100 for CYBERSOURCE_SL.
						totalAmount: Number(convertedAmount).toFixed(2),
						currency: (order.curr_code || '').toUpperCase(),
					},
				},
			};

			const resp = await this._send(reqId, 'post', resourcePath, payload, credential, order, Steps.refundOrder);

			return {
				success: true,
				status_code: mapCybersourceRefundStatus(resp.status),
				acquirer_status_code: resp.status,
				refundid: resp.id,
				raw_response: resp,
			};
		} catch (err) {
			console.error(
				'CybersourceSeamlessClient refund error:',
				err.response?.data?.errorInformation?.message || err.message
			);
			return {
				success: false,
				message: err.response?.data?.errorInformation?.message || err.message,
				error_code: err.response?.status,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	/**
	 * Receives a Cybersource webhook notification (Notification Subscriptions),
	 * posted to `/core/acquirer_webhook/cybersourcesl`.
	 *
	 * 1. Verifies the `v-c-signature` against the digital signature key of the
	 *    organization in the notification (or the order's own credential).
	 * 2. Decrypts a message-level-encrypted payload (payment events).
	 * 3. Resolves the PayFlow order by our reference or Cybersource's id; for an
	 *    authorization event it records Cybersource's id on an order that lacks
	 *    one (e.g. createOrder timed out after Cybersource authorized).
	 *
	 * The order's status is NOT written here. The service's webhookCallAndUpdate
	 * re-checks it through statusCheck — the same path as the payment-response
	 * page — which maps it via status_mapping and enforces the status order.
	 *
	 * Outcomes, as handleAcquirerWebHook answers them:
	 * - order resolved → `transaction_id: trans_id` → status check, 200;
	 * - verified but nothing to update (no payload, unknown transaction) →
	 *   `isTestWebhook` → 200, nothing processed, no retries;
	 * - refused (signature, key, decryption, organization) → throws
	 *   CybersourceWebhookError → 500, nothing processed.
	 * @param {string} reqId - Request id for logging
	 * @param {object} webhookData - Envelope: { body, headers, rawBody, ... }
	 * @param {object} [credential] - The order's credential when the service could resolve it
	 * @returns {Promise<object>} Normalised webhook result
	 * @throws {CybersourceWebhookError} When the notification is refused
	 */
	async webhook(reqId, webhookData, credential) {
		const envelope = webhookData || {};
		let body = envelope.body && typeof envelope.body === 'object' ? envelope.body : envelope;
		const headers = envelope.headers || {};

		const signatureHeader = headers['v-c-signature'];
		const signature = parseWebhookSignatureHeader(signatureHeader);
		if (!signature) {
			throw new CybersourceWebhookError('Missing or malformed v-c-signature header');
		}
		const organizationId = body.organizationId || headers['v-c-organization-id'] || null;
		// The signature covers the exact bytes received; re-serialising the parsed
		// body is only a fallback for callers without the raw body.
		const rawBody = typeof envelope.rawBody === 'string' && envelope.rawBody ? envelope.rawBody : JSON.stringify(body);
		const candidates = await this._webhookCredentials(organizationId, signature.keyId, credential);
		const signingCredential = candidates.find((c) =>
			verifyCybersourceWebhookSignature(rawBody, signatureHeader, c.WEBHOOK_SECRET_KEY)
		);
		if (!signingCredential) {
			throw new CybersourceWebhookError('Cybersource webhook signature verification failed');
		}

		// Plaintext or encrypted — the same event arrives either way, so look for
		// ciphertext before deciding the notification carries nothing (an encrypted
		// body may hide eventType and payload until it is opened).
		let payload = body.payload;
		const jwe = findNotificationJwe(body, rawBody);
		if (jwe) {
			if (!signingCredential.WEBHOOK_MLE_PRIVATE_KEY) {
				throw new CybersourceWebhookError(
					'Encrypted Cybersource notification but WEBHOOK_MLE_PRIVATE_KEY is not configured'
				);
			}
			let decrypted;
			try {
				decrypted = await decryptWebhookPayload(jwe, signingCredential.WEBHOOK_MLE_PRIVATE_KEY);
			} catch (err) {
				throw new CybersourceWebhookError(`Cybersource notification could not be decrypted: ${err.message}`);
			}
			// The ciphertext holds either the payload alone or the whole envelope
			// (shape 4). An envelope replaces what the clear part told us — except
			// the fields already used to verify and to find the key.
			const isEnvelope = decrypted && typeof decrypted === 'object' && (decrypted.eventType || decrypted.payload);
			body = isEnvelope ? { ...body, ...decrypted } : body;
			payload = isEnvelope ? (decrypted.payload ?? decrypted) : decrypted;
		} else if (!body.eventType && body.payload === undefined) {
			return webhookAcknowledgement(WEBHOOK_ACQ_NAME, 'Cybersource notification without an event; acknowledged');
		}
		payload = payload && typeof payload === 'object' ? payload : {};

		const eventType = body.eventType || headers['v-c-event-type'] || '';
		const order = await this._findWebhookOrder(payload);
		if (!order) {
			return webhookAcknowledgement(
				WEBHOOK_ACQ_NAME,
				`No PayFlow order for Cybersource ${eventType || 'notification'}; acknowledged`,
				{ event: eventType }
			);
		}
		const orderOrganization = order.acquirer_info?.MERCHANT_ID || order.acquirer_info?.REST_MERCHANT_ID;
		if (organizationId && orderOrganization && orderOrganization !== organizationId) {
			throw new CybersourceWebhookError('Cybersource notification is for a different organization');
		}

		const paymentId = webhookPayloadRefs(payload).ids[0] || null;
		if (paymentId && eventType.startsWith('payments.authorization.')) {
			await this._recordWebhookPaymentId(order, paymentId);
		}

		const isRefundEvent = /^payments\.(refund|credit)\./.test(eventType);
		const nativeStatus = resolveTssStatus(payload);
		const statusCode = (isRefundEvent ? mapCybersourceRefundStatus(nativeStatus) : nativeStatus) || eventType;

		let failureDetails = {};
		if (!isRefundEvent && WEBHOOK_DECLINE_STATUSES.includes(nativeStatus)) {
			failureDetails = toStatusFailureFields(
				classifyCybersourceSeamlessFailure(
					{ status: nativeStatus, errorInformation: payload.errorInformation },
					FAILURE_STEPS.WEBHOOK
				)
			);
		}

		return {
			success: true,
			transaction_id: order.trans_id,
			status_code: statusCode,
			pay_id: paymentId,
			event: eventType,
			acqName: WEBHOOK_ACQ_NAME,
			data: {
				status_code: statusCode,
				payment_id: paymentId,
				payment_ref: order.trans_id,
				event_type: eventType,
				webhook_id: body.webhookId || headers['v-c-webhook-id'] || null,
				raw_response: payload,
				...failureDetails,
			},
		};
	}

	//------------------------------------------------------------------------------
	// Helpers

	/**
	 * Credentials whose digital signature key may have signed a notification:
	 * the order's own credential when the service resolved one, plus every
	 * merchant's Cybersource credential for the notification's organization (the
	 * seamless MERCHANT_ID or the non-seamless REST_MERCHANT_ID). Resolved by
	 * organization because a message-level-encrypted payload hides our
	 * reference until it is decrypted. A candidate whose WEBHOOK_KEY_ID differs
	 * from the header's keyId is skipped.
	 * @param {string|null} organizationId - Notification organizationId
	 * @param {string|null} keyId - keyId from the v-c-signature header
	 * @param {object} [credential] - The order's credential, if known
	 * @returns {Promise<object[]>} Credentials carrying WEBHOOK_SECRET_KEY, de-duplicated
	 */
	async _webhookCredentials(organizationId, keyId, credential) {
		const candidates = credential?.WEBHOOK_SECRET_KEY ? [credential] : [];
		if (organizationId) {
			const merchants = await Merchant.find(
				{ 'acquirers.type': /^cybersource\./i },
				{
					'acquirers.type': 1,
					'acquirers.credential.MERCHANT_ID': 1,
					'acquirers.credential.REST_MERCHANT_ID': 1,
					'acquirers.credential.WEBHOOK_KEY_ID': 1,
					'acquirers.credential.WEBHOOK_SECRET_KEY': 1,
					'acquirers.credential.WEBHOOK_MLE_PRIVATE_KEY': 1,
				}
			).lean();
			for (const merchant of merchants || []) {
				for (const acq of merchant.acquirers || []) {
					const c = acq.credential || {};
					const sameOrganization = c.MERCHANT_ID === organizationId || c.REST_MERCHANT_ID === organizationId;
					if (/^cybersource\./i.test(acq.type || '') && c.WEBHOOK_SECRET_KEY && sameOrganization) {
						candidates.push(c);
					}
				}
			}
		}
		const seen = new Set();
		return candidates.filter((c) => {
			if ((keyId && c.WEBHOOK_KEY_ID && c.WEBHOOK_KEY_ID !== keyId) || seen.has(c.WEBHOOK_SECRET_KEY)) {
				return false;
			}
			seen.add(c.WEBHOOK_SECRET_KEY);
			return true;
		});
	}

	/**
	 * The PayFlow order a (verified, decrypted) notification concerns: by our
	 * reference (clientReferenceInformation.code = trans_id), else by
	 * Cybersource's id, else — for a refund event, which carries the refund's own
	 * id — through the refund record.
	 * @param {object} payload - Decrypted notification payload
	 * @returns {Promise<object|null>} Order (trans_id, ids, acquirer_info) or null
	 */
	async _findWebhookOrder(payload) {
		const { reference, ids } = webhookPayloadRefs(payload);
		// Only defined values: Mongo drops `undefined` from a filter, so a missing
		// value would otherwise match an arbitrary order.
		const conditions = [];
		if (reference) {
			conditions.push({ trans_id: reference });
		}
		if (ids.length) {
			conditions.push({ temp_order_id: { $in: ids } }, { acquirer_transaction_id: { $in: ids } });
		}
		if (conditions.length === 0) {
			return null;
		}
		const projection = { trans_id: 1, temp_order_id: 1, acquirer_transaction_id: 1, acquirer_info: 1 };
		const order = await Order.findOne({ $or: conditions }, projection).lean();
		if (order || ids.length === 0) {
			return order;
		}
		const refund = await Refund.findOne({ acq_refund_id: { $in: ids } }, { trans_id: 1 }).lean();
		return refund?.trans_id ? Order.findOne({ trans_id: refund.trans_id }, projection).lean() : null;
	}

	/**
	 * Records Cybersource's payment id from a verified authorization notification
	 * on an order that has none, so later status checks and refunds can find the
	 * transaction. Never overwrites an existing id. Isolated: a failed write only
	 * leaves the order as it was.
	 * @param {object} order - Order (needs _id, temp_order_id, acquirer_transaction_id)
	 * @param {string} paymentId - Cybersource payment id
	 * @returns {Promise<void>}
	 */
	async _recordWebhookPaymentId(order, paymentId) {
		try {
			if (!order.temp_order_id) {
				await Order.updateOne(
					{ _id: order._id, temp_order_id: { $in: [null, ''] } },
					{ $set: { temp_order_id: paymentId } }
				);
			}
			if (!order.acquirer_transaction_id) {
				await Order.updateOne(
					{ _id: order._id, acquirer_transaction_id: { $in: [null, ''] } },
					{ $set: { acquirer_transaction_id: paymentId } }
				);
			}
		} catch (dbErr) {
			console.error('Failed to record Cybersource payment id from webhook:', dbErr.message);
		}
	}

	/**
	 * The payment's record, from Transaction Details (TSS) when available.
	 *
	 * The payment-response page checks status seconds after authorization, but
	 * TSS is a search index: per the Transaction Search and Details guide it is
	 * "not intended for use in real-time transaction processing" and answers 404
	 * until the transaction is indexed ("retry the API call 5 minutes later").
	 * Retrieve-a-Payment (GET /pts/v2/payments/{id}) is served from the same
	 * store and 404s at the same moment — observed 2.7s after authorization — so
	 * Cybersource has no real-time read.
	 *
	 * The only real-time record is the authorization response createOrder
	 * received and stored on the order. On a TSS 404 that stored result is used,
	 * provided it is for this very transaction and was a success; otherwise the
	 * 404 stands and the check stays inconclusive. Once TSS has indexed the
	 * payment it is authoritative again.
	 * @param {string} reqId - Request id for logging
	 * @param {object} order - Order document (needs temp_order_id; may carry the stored authorization)
	 * @param {object} credential - REST credential
	 * @returns {Promise<object>} A TSS record, or a TSS-shaped record from the stored authorization
	 */
	async _fetchPaymentRecord(reqId, order, credential) {
		try {
			return await this._send(
				reqId,
				'get',
				`${TRANSACTIONS_PATH}/${encodeURIComponent(order.temp_order_id)}`,
				null,
				credential,
				order,
				Steps.statusCheck
			);
		} catch (err) {
			const auth = order.payment_method_details?.cybersource_authorization;
			const usable =
				err.response?.status === 404 &&
				auth?.id === order.temp_order_id &&
				(SUCCESS_STATUSES.includes(auth?.status) || REVIEW_STATUSES.includes(auth?.status));
			if (!usable) {
				throw err;
			}
			return {
				id: auth.id,
				applicationInformation: { status: auth.status },
				clientReferenceInformation: { code: order.trans_id },
				processorInformation: { approvalCode: auth.approval_code, responseCode: auth.response_code },
				orderInformation: { amountDetails: { authorizedAmount: auth.authorized_amount, currency: auth.currency } },
				submitTimeUTC: auth.submit_time_utc,
				source: 'AUTHORIZATION_RESPONSE',
			};
		}
	}

	/**
	 * Sends a signed REST request. Builds the canonical body string, HTTP-Signature
	 * headers, and dispatches via the shared axios logger. The POST body is sent as
	 * the exact string the digest was computed over.
	 * `type` only labels the log entry; the non-seamless client passes its own so
	 * its REST calls are not logged as seamless.
	 * @returns {Promise<object>} The parsed response body (`resp.data`).
	 */
	async _send(reqId, method, resourcePath, body, credential, order, steps, type = Type.seamless) {
		const baseUrl = (credential.BASE_URL || `https://${credential.HOST || DEFAULT_HOST}`).replace(/\/$/, '');
		const url = `${baseUrl}${resourcePath}`;
		const bodyString = body ? JSON.stringify(body) : '';
		const config = {
			headers: this._signedHeaders(method, resourcePath, bodyString, credential),
			metadata: { reqId, order, name: AcqName.cybersource, type, steps },
		};
		if (method.toLowerCase() === 'get') {
			const resp = await axios.get(url, config);
			return resp.data;
		}
		const resp = await axios.post(url, bodyString, config);
		return resp.data;
	}

	/**
	 * Builds Cybersource HTTP-Signature headers. The digest (base64 SHA-256 of the
	 * body) is included on POST only. The signature is the base64 HMAC-SHA256 of the
	 * canonical signing string, keyed with the base64-decoded shared SECRET_KEY.
	 * @param {string} method - 'post' | 'get'
	 * @param {string} resourcePath - e.g. '/pts/v2/payments'
	 * @param {string} bodyString - Exact request body (POST); ignored for GET
	 * @param {object} credential - { MERCHANT_ID, API_KEY_ID, SECRET_KEY (base64), HOST }
	 * @returns {object} Header map (Content-Type, Accept, v-c-merchant-id, Date, Host, [Digest], Signature)
	 */
	_signedHeaders(method, resourcePath, bodyString, credential) {
		const { MERCHANT_ID, API_KEY_ID, SECRET_KEY, HOST } = credential;
		const host = HOST || DEFAULT_HOST;
		const date = new Date().toUTCString();
		const isPost = method.toLowerCase() === 'post';

		const headers = {
			'v-c-merchant-id': MERCHANT_ID,
			Date: date,
			Host: host,
			'Content-Type': 'application/json',
			// Cybersource's REST APIs serve hal+json, as their SDKs request. A plain
			// `application/json` Accept is rejected before the request is processed —
			// the Payments/Refunds APIs (/pts/v2/...) answer with a bare-text
			// "404 Resource not found" and Transaction Details (/tss/v2/...) with 406 —
			// which reads like an unprovisioned merchant, not a header problem. Verified
			// against the sandbox. `Accept` is not a signed header, so this does not
			// affect the signature.
			Accept: 'application/hal+json;charset=utf-8',
		};

		const signedHeaderNames = ['host', 'date', '(request-target)'];
		const signingLines = [
			`host: ${host}`,
			`date: ${date}`,
			`(request-target): ${method.toLowerCase()} ${resourcePath}`,
		];

		if (isPost) {
			const digest = `SHA-256=${crypto
				.createHash('sha256')
				.update(bodyString || '')
				.digest('base64')}`;
			headers.Digest = digest;
			signingLines.push(`digest: ${digest}`);
			signedHeaderNames.push('digest');
		}

		signingLines.push(`v-c-merchant-id: ${MERCHANT_ID}`);
		signedHeaderNames.push('v-c-merchant-id');

		const signingString = signingLines.join('\n');

		const signature = crypto
			.createHmac('sha256', Buffer.from(SECRET_KEY || '', 'base64'))
			.update(signingString)
			.digest('base64');

		headers.Signature =
			`keyid="${API_KEY_ID}", algorithm="HmacSHA256", ` +
			`headers="${signedHeaderNames.join(' ')}", signature="${signature}"`;
		return headers;
	}

	/**
	 * The TMS token for the card this charge uses, when one is on file and usable.
	 * Mirrors the N-Genius Standard lookup: the charge must reference a PayFlow token,
	 * that row must hold a card_token_cybs, and it must not be blocked.
	 * @param {object} order - Order document
	 * @returns {Promise<{type: string, id: string}|null>}
	 */
	async _savedCybsToken(order) {
		try {
			const details = order?.additional_info?.card_token_details;
			if (!details?.payflow_id || !details?.card_token) {
				return null;
			}
			const row = await MrtCardTokenDetails.findOne({
				payflow_id: details.payflow_id,
				card_token: details.card_token,
				is_deleted: false,
			});
			return row?.card_token_cybs && !row.is_blocked ? await decryptCybsToken(row.card_token_cybs) : null;
		} catch (error) {
			console.error('Cybersource SL: could not resolve the saved TMS token:', error.message);
			return null;
		}
	}

	/**
	 * Stores the TMS token from a Payments response on this card's
	 * mrt_card_token_details row.
	 *
	 * Which row, exactly as the N-Genius client picks it: when the charge itself
	 * used a saved PayFlow token, that row (payflow_id + card_token); otherwise the row
	 * the auto-vault step in createSeamlessPayment created for this trans_id. The
	 * row may still be pending — processPaymentResponse commits it on CAPTURED and
	 * the token rides along.
	 *
	 * Never throws: the payment is already authorized.
	 * @param {object} order - Order document (needs trans_id)
	 * @param {object} resp - POST /pts/v2/payments response body
	 * @returns {Promise<void>}
	 */
	async _storeCybsToken(order, resp) {
		try {
			const info = resp.tokenInformation || {};
			// Never fabricate a token: absent means tokenization is not enabled on the
			// merchant account, or was not requested on this payment.
			const type = ['paymentInstrument', 'customer', 'instrumentIdentifier'].find((t) => info[t]?.id);
			if (!type) {
				return;
			}
			const encrypted = await encryptCybsToken(type, String(info[type].id));
			if (!encrypted) {
				return;
			}
			const details = order.additional_info?.card_token_details;
			const filter =
				details?.payflow_id && details?.card_token
					? { payflow_id: details.payflow_id, card_token: details.card_token, is_deleted: false }
					: { reference_id: order.trans_id };
			await MrtCardTokenDetails.updateOne(filter, { $set: { card_token_cybs: encrypted, updated_at: new Date() } });
		} catch (error) {
			console.error('Cybersource SL: could not store the TMS token:', error.message);
		}
	}

	/**
	 * Derives the Cybersource card `type` code from the card number BIN.
	 * @param {string} number - PAN (never logged)
	 * @returns {string} Cybersource card type code (defaults to '001' Visa)
	 */
	_cardType(number) {
		const n = String(number || '').replace(/\D/g, '');
		if (/^4/.test(n)) {
			return '001'; // Visa
		}
		if (/^(5[1-5]|222[1-9]|22[3-9]|2[3-6]|27[01]|2720)/.test(n)) {
			return '002'; // Mastercard
		}
		if (/^3[47]/.test(n)) {
			return '003'; // American Express
		}
		if (/^6(?:011|5|4[4-9]|22)/.test(n)) {
			return '004'; // Discover
		}
		if (/^3(?:0[0-5]|[68])/.test(n)) {
			return '005'; // Diners Club
		}
		if (/^35/.test(n)) {
			return '007'; // JCB
		}
		return '001';
	}
}

module.exports = {
	CybersourceSeamlessClient,
	CybersourceWebhookError,
	fetchCybersourceRefundStatus,
	mapCybersourceRefundStatus,
	verifyCybersourceWebhookSignature,
	webhookAcknowledgement,
};
