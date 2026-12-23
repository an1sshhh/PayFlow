const { callGateway } = require('./gatewayCall.js');
const { resolveMerchantClient } = require('./gateways/merchantClients.js');
const PaymentEvent = require('../../database/models/paymentEvent.js');
const { extraLogger } = require('../../shared/utils/logger.js');
const { StepStatus } = require('../../types/stepStatus.js');

/**
 * Which acquirer account a payment (or refund) is handled with (docs/CONTRACT.md 8.7).
 *
 * A payment is made with the merchant's account that its acquirer entry held at the time; the
 * payment, its attempt and its refunds keep a non-secret reference of it: `acquirerAccount =
 * { credentialId, fingerprint }` (the entry's id and gateways/accountFingerprint.js). Follow-up
 * calls (capture, void, status reads, refunds, polls, sweeps) always use the merchant's CURRENT
 * credentials. When those belong to another account (another fingerprint: the merchant replaced
 * its key id), the call is still made - the acquirer will answer "not found" if it really is
 * another account - and the change is recorded once per payment and fingerprint as a payment
 * event ACQUIRER_ACCOUNT_CHANGED plus a warning log line.
 */

/**
 * @param {object} account resolveMerchantClient().account
 * @returns {{ credentialId: string, fingerprint: string }} what payments / attempts / refunds store
 */
function accountReference(account) {
	return account ? { credentialId: account.credentialId, fingerprint: account.fingerprint } : null;
}

/** @private records (once per payment, gateway and new fingerprint) that the account changed */
async function noteAccountChange(payment, gatewayCode, expected, current, ctx, refundId) {
	try {
		const seen = await PaymentEvent.exists({
			paymentId: payment._id,
			type: StepStatus.ACQUIRER_ACCOUNT_CHANGED,
			'data.gatewayCode': gatewayCode,
			'data.currentFingerprint': current.fingerprint,
		});
		const data = {
			gatewayCode,
			recordedFingerprint: expected.fingerprint,
			currentFingerprint: current.fingerprint,
			recordedCredentialId: expected.credentialId ?? null,
			currentCredentialId: current.credentialId,
		};
		extraLogger(
			ctx?.requestId ?? '',
			{ merchantId: payment.merchantId, paymentId: payment._id, refundId: refundId ?? undefined, gatewayCode },
			{
				message: "the merchant's acquirer account changed since this payment was made; using the current one",
				...data,
			},
			StepStatus.ACQUIRER_ACCOUNT_CHANGED,
			'warn'
		);
		if (seen) return;
		// Required here: the state machine's module graph requires the payment service, which requires this.
		const stateMachine = require('./stateMachine.js');
		await stateMachine.recordEvent(
			payment,
			{
				type: StepStatus.ACQUIRER_ACCOUNT_CHANGED,
				gatewayCode,
				refundId: refundId ?? null,
				message: `The merchant's ${gatewayCode} account changed since this payment was made; follow-up calls use the current account`,
				data,
			},
			ctx
		);
	} catch (error) {
		extraLogger(
			ctx?.requestId ?? '',
			{ merchantId: payment.merchantId, paymentId: payment._id, gatewayCode },
			{ message: 'acquirer account change could not be recorded', error: error?.message },
			StepStatus.UNHANDLED_ERROR,
			'error'
		);
	}
}

/**
 * The merchant's current client for a follow-up call about `payment`, noting an account change.
 * @param {object} payment lean payment (merchantId, gatewayCode, acquirerAccount)
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @param {{ gatewayCode?: string, expected?: { credentialId?: string, fingerprint?: string }|null,
 *           refundId?: string|null }} [options] gatewayCode default the payment's; expected default
 *        the payment's acquirerAccount when the gateway is the payment's (an attempt or a refund
 *        passes its own)
 * @returns {Promise<object>} resolveMerchantClient() answer
 */
async function resolveForPayment(payment, ctx, options = {}) {
	const gatewayCode = options.gatewayCode ?? payment.gatewayCode;
	const expected =
		options.expected !== undefined
			? options.expected
			: gatewayCode === payment.gatewayCode
				? (payment.acquirerAccount ?? null)
				: null;
	const resolution = await resolveMerchantClient(gatewayCode, payment.merchantId);
	if (resolution.ok && expected?.fingerprint && expected.fingerprint !== resolution.account.fingerprint) {
		await noteAccountChange(payment, gatewayCode, expected, resolution.account, ctx, options.refundId);
	}
	return resolution;
}

/**
 * callGateway() for a follow-up call about `payment`, with the merchant's current credentials
 * (resolveForPayment). Without usable credentials the answer is FAILED GATEWAY_UNAVAILABLE with
 * `raw.merchantCredentials` UNAVAILABLE - never a decision about the payment.
 * @param {object} payment lean payment
 * @param {string} operation GatewayOperation
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @param {(client: object) => Promise<object>} invoke
 * @param {{ gatewayCode?: string, expected?: object|null, refundId?: string|null }} [options]
 * @returns {Promise<import('./gateways/IGatewayClient').GatewayResult>}
 */
async function callForPayment(payment, operation, ctx, invoke, options = {}) {
	const gatewayCode = options.gatewayCode ?? payment.gatewayCode;
	let resolved;
	try {
		resolved = await resolveForPayment(payment, ctx, options);
	} catch {
		resolved = undefined; // callGateway resolves (and reports a store problem) itself
	}
	return callGateway(gatewayCode, operation, ctx.requestId, invoke, { merchantId: payment.merchantId, resolved });
}

module.exports = { accountReference, resolveForPayment, callForPayment };
