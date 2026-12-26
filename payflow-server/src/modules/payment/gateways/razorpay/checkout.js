const { paymentTxnStatus } = require('./mapper.js');
const { paidMethodFromPayment } = require('./methods.js');
const { ErrorCodes } = require('../../../../types/errorCodes.js');
const { GatewayCode, GatewayTxnStatus } = require('../../../../types/gatewayOutcome.js');
const { GatewayCallbackTypes } = require('../../../../types/webhookTypes.js');

/**
 * Razorpay Checkout on PayFlow's hosted page (docs/CONTRACT.md 13.18): the options the page opens
 * it with, and the check of what the browser posts after paying.
 */

const CHECKOUT_ORIGIN = 'https://checkout.razorpay.com';
const API_ORIGIN = 'https://api.razorpay.com';
const CDN_ORIGIN = 'https://cdn.razorpay.com';
const RAZORPAY_CHECKOUT_HOSTS = Object.freeze([
	CHECKOUT_ORIGIN,
	API_ORIGIN,
	CDN_ORIGIN,
	'https://lumberjack.razorpay.com',
]);

const CSP = Object.freeze({
	script: [CHECKOUT_ORIGIN],
	style: [CHECKOUT_ORIGIN],
	img: RAZORPAY_CHECKOUT_HOSTS,
	font: [CHECKOUT_ORIGIN, CDN_ORIGIN],
	frame: [API_ORIGIN, CHECKOUT_ORIGIN],
	connect: RAZORPAY_CHECKOUT_HOSTS,
});

/**
 * @param {{ keyId: string, scriptUrl: string, displayName: string, mode: string }} options the
 *        client's checkoutOptions
 * @param {import('../IGatewayClient').CheckoutPageRequest} request
 * @returns {import('../IGatewayClient').CheckoutPage}
 */
function checkoutPage(options, { payment, merchantName, restriction }) {
	return {
		testMode: options.mode === 'test',
		csp: CSP,
		data: {
			scriptUrl: options.scriptUrl,
			// Everything Razorpay Checkout needs - public values only (the key id is public). The
			// method restriction comes first: it can add options, never replace these.
			checkout: {
				...restriction,
				key: options.keyId,
				amount: payment.amount,
				currency: payment.currency,
				name: merchantName ?? options.displayName,
				description: payment.description ?? `Payment ${payment._id}`,
				order_id: payment.gatewayRef,
				prefill: {
					name: payment.customer?.name ?? undefined,
					email: payment.customer?.email ?? undefined,
					contact: payment.customer?.phone ?? undefined,
				},
				notes: { payflow_payment_id: payment._id, ...(payment.metadata?.demo === 'true' ? { demo: 'true' } : {}) },
				// One Razorpay payment per PayFlow payment: a failed attempt fails the payment
				// (the merchant creates a new one), so no late success can follow a reported failure.
				retry: { enabled: false },
				theme: { color: '#1A5FBE' },
			},
		},
	};
}

/** @private an answer that proves nothing about the payment */
function rejected(code, message, details) {
	return { ok: false, rejected: { code, message, details } };
}

/**
 * Never trusts the browser: the signature, the order, then the payment as Razorpay reports it.
 * @param {import('./index.js')} client the merchant's own client
 * @param {string} reqId
 * @param {{ payment: object, fields: object }} request
 * @returns {Promise<import('../IGatewayClient').CheckoutCompletion>}
 */
async function verifyCompletion(client, reqId, { payment, fields }) {
	const orderId = fields.razorpay_order_id;
	const razorpayPaymentId = fields.razorpay_payment_id;
	if (
		!client.verifyCheckoutSignature({ orderId, paymentId: razorpayPaymentId, signature: fields.razorpay_signature })
	) {
		return rejected(
			ErrorCodes.CHECKOUT_SIGNATURE_INVALID,
			'The payment confirmation is not valid. Nothing was charged by PayFlow.',
			{ orderId: orderId ?? null }
		);
	}
	if (orderId !== payment.gatewayRef) {
		return rejected(ErrorCodes.CHECKOUT_MISMATCH, 'The payment confirmation belongs to another order.', {
			orderId,
			expected: payment.gatewayRef,
		});
	}

	const fetched = await client.fetchPayment(reqId, razorpayPaymentId, { paymentId: payment._id });
	if (!fetched.ok) return { ok: false, unreadable: fetched.error };
	const entity = fetched.entity;
	const mismatch = [];
	if (entity.order_id !== payment.gatewayRef) mismatch.push('order_id');
	if (entity.amount !== payment.amount) mismatch.push('amount');
	if (String(entity.currency).toUpperCase() !== payment.currency) mismatch.push('currency');
	if (!['authorized', 'captured'].includes(entity.status)) mismatch.push('status');
	if (mismatch.length > 0) {
		return rejected(ErrorCodes.CHECKOUT_MISMATCH, 'The payment does not match this order. Contact the merchant.', {
			mismatch,
			razorpayPaymentId,
			razorpayStatus: entity.status,
		});
	}

	const captured = paymentTxnStatus(entity) === GatewayTxnStatus.CAPTURED;
	return {
		ok: true,
		event: {
			gatewayCode: GatewayCode.RAZORPAY,
			eventId: `checkout:${entity.id}:${entity.status}`,
			type: captured ? GatewayCallbackTypes.PAYMENT_CAPTURED : GatewayCallbackTypes.PAYMENT_AUTHORIZED,
			gatewayRef: payment.gatewayRef,
			gatewayRefundRef: null,
			paymentId: payment._id,
			refundId: null,
			amount: entity.amount,
			currency: String(entity.currency).toUpperCase(),
			fee: captured ? (entity.fee ?? null) : null,
			error: null,
			// Looked up in the gateway's status mapping like any acquirer answer.
			acquirerCode: entity.status,
			acquirerMessage: null,
			// What the customer paid with (read back with the card expanded).
			paidMethod: paidMethodFromPayment(entity),
			occurredAt: new Date().toISOString(),
			raw: { source: 'checkout', paymentId: entity.id, status: entity.status },
		},
	};
}

module.exports = { checkoutPage, verifyCompletion };
