const config = require('../../config.js');
const credentialDBO = require('../../database/dbo/merchantGatewayCredentialDBO.js');
const { extraLogger } = require('../../shared/utils/logger.js');
const { StepStatus } = require('../../types/stepStatus.js');

/**
 * The session timeout of a PENDING payment (docs/CONTRACT.md 8.5, "Pending expiry").
 *
 * Each merchant acquirer entry has `sessionTimeout` (whole minutes, 0 = PayFlow default). When a
 * payment becomes PENDING on a gateway, the timeout of THAT merchant's entry for THAT gateway is
 * copied onto the payment (`sessionTimeoutSec`, null for the default) together with
 * `pendingExpiresAt` = createdAt + the timeout. Later edits of the entry do not change payments in
 * flight. The timeout decides both when the hosted checkout link expires and when a payment still
 * PENDING is expired (voided at the gateway, then FAILED PENDING_EXPIRED).
 *
 *   sessionTimeoutSec null -> the global defaults: config.payments.pendingMaxAgeMs for PENDING
 *                             expiry and config.checkout.tokenTtlSec from issue for the link
 *   sessionTimeoutSec n    -> PENDING expiry and the link both end at createdAt + n s
 */

/**
 * @param {{ sessionTimeoutSec?: number|null }} payment
 * @returns {number} how long the payment may stay PENDING, in ms (before the still-paying factor)
 */
function pendingMaxAgeMsOf(payment) {
	const seconds = payment?.sessionTimeoutSec;
	return Number.isInteger(seconds) && seconds > 0 ? seconds * 1000 : config.payments.pendingMaxAgeMs;
}

/**
 * @param {{ sessionTimeoutSec?: number|null }} payment
 * @returns {{ maxAgeMs: number, source: 'ACQUIRER'|'DEFAULT', minutes: number }} the timeout used
 *          for a payment, as stated in its PENDING_EXPIRED failure
 */
function describeTimeout(payment) {
	const maxAgeMs = pendingMaxAgeMsOf(payment);
	const source = Number.isInteger(payment?.sessionTimeoutSec) && payment.sessionTimeoutSec > 0 ? 'ACQUIRER' : 'DEFAULT';
	return { maxAgeMs, source, minutes: Math.round((maxAgeMs / 60000) * 100) / 100 };
}

/**
 * The snapshot a payment gets when it becomes PENDING on `gatewayCode`. A read error is logged and
 * gives the default: a payment the gateway already holds must still be recorded as PENDING.
 * @param {object} payment lean payment (merchantId, createdAt)
 * @param {string} gatewayCode the gateway the payment is PENDING on (the attempt's)
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<{ sessionTimeoutSec: number|null, pendingExpiresAt: Date, maxAgeMs: number }>}
 */
async function pendingTimingFor(payment, gatewayCode, ctx) {
	let sessionTimeoutSec = null;
	try {
		const entry = await credentialDBO.findOne(payment.merchantId, gatewayCode);
		const minutes = entry?.sessionTimeout;
		if (Number.isInteger(minutes) && minutes > 0) sessionTimeoutSec = minutes * 60;
	} catch (error) {
		extraLogger(
			ctx?.requestId ?? '',
			payment,
			{ message: 'acquirer session timeout could not be read; the default applies', gatewayCode, error },
			StepStatus.PAYMENT_PENDING,
			'warn'
		);
	}
	const maxAgeMs = pendingMaxAgeMsOf({ sessionTimeoutSec });
	const createdAt = new Date(payment.createdAt ?? Date.now()).getTime();
	return { sessionTimeoutSec, pendingExpiresAt: new Date(createdAt + maxAgeMs), maxAgeMs };
}

Object.assign(module.exports, { pendingMaxAgeMsOf, describeTimeout, pendingTimingFor });
