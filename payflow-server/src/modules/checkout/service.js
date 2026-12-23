const { TokenScope, verifyCheckoutToken, createCheckoutToken } = require('./token.js');
const config = require('../../config.js');
const ApiError = require('../../core/ApiError.js');
const { findMerchantById } = require('../../database/dbo/merchantDBO.js');
const paymentDBO = require('../../database/dbo/paymentDBO.js');
const { logType } = require('../../shared/loggers/types.js');
const { extraLogger } = require('../../shared/utils/logger.js');
const { formatMinor } = require('../../shared/utils/money.js');
const { ErrorCodes } = require('../../types/errorCodes.js');
const { GatewayCode } = require('../../types/gatewayOutcome.js');
const { CaptureMode } = require('../../types/paymentMethods.js');
const { PaymentStatus } = require('../../types/paymentStatus.js');
const { ActorType } = require('../../types/roles.js');
const { StepStatus } = require('../../types/stepStatus.js');
const { GatewayCallbackTypes } = require('../../types/webhookTypes.js');
const checkoutMethods = require('../payment/checkoutMethods.js');
const { GatewayFactory } = require('../payment/gateways/GatewayFactory.js');
const { paymentTxnStatus } = require('../payment/gateways/razorpay/mapper.js');
const { paidMethodFromPayment } = require('../payment/gateways/razorpay/methods.js');
const { resolveForPayment } = require('../payment/merchantAccount.js');
const paymentService = require('../payment/service.js');

/**
 * PayFlow's hosted checkout page (docs/CONTRACT.md 13.18). Razorpay card / UPI entry happens in
 * Razorpay Checkout, in the customer's browser, so a PENDING Razorpay payment carries
 * `nextAction: { type: 'redirect', url: <publicBaseUrl>/checkout/<paymentId>?token=... }`.
 *
 *   GET  /checkout/:paymentId            the page: loads Razorpay Checkout for the payment's order
 *   POST /checkout/:paymentId/complete   what Checkout reports back. PayFlow believes nothing the
 *                                        browser says: it checks the Razorpay signature (constant
 *                                        time), re-reads the payment from Razorpay (order, amount,
 *                                        currency must match) and only then drives the state
 *                                        machine (AUTHORIZED, then CAPTURED for captureMode auto)
 *   POST /checkout/:paymentId/cancel     the customer gives up: PENDING -> CANCELLED (after asking
 *                                        Razorpay whether a payment went through meanwhile)
 *   GET  /checkout/:paymentId/result     where the customer lands when the merchant gave no returnUrl
 *
 * The same transitions arrive by webhook; whichever of the two comes second changes nothing.
 * Functions here return a "page" ({ status, view, locals } or { redirect }) - the controller
 * renders it. Customer-facing pages never show internal error details.
 */

const RAZORPAY_CHECKOUT_HOSTS = Object.freeze([
	'https://checkout.razorpay.com',
	'https://api.razorpay.com',
	'https://cdn.razorpay.com',
	'https://lumberjack.razorpay.com',
]);

/** Customer-facing wording of each payment status. */
const RESULT_TEXT = Object.freeze({
	[PaymentStatus.CAPTURED]: { title: 'Payment successful', tone: 'success' },
	[PaymentStatus.AUTHORIZED]: { title: 'Payment authorized', tone: 'success' },
	[PaymentStatus.PARTIALLY_REFUNDED]: { title: 'Payment successful', tone: 'success' },
	[PaymentStatus.REFUNDED]: { title: 'Payment refunded', tone: 'neutral' },
	[PaymentStatus.PENDING]: { title: 'Payment not completed yet', tone: 'neutral' },
	[PaymentStatus.CREATED]: { title: 'Payment being processed', tone: 'neutral' },
	[PaymentStatus.FAILED]: { title: 'Payment failed', tone: 'failed' },
	[PaymentStatus.CANCELLED]: { title: 'Payment cancelled', tone: 'failed' },
});

/** Context of the customer's browser: on the timeline the customer acts, through the checkout page. */
function checkoutContext(ctx) {
	return { ...ctx, actor: { type: ActorType.SYSTEM, id: 'checkout' }, merchantId: null, source: 'api' };
}

/** @private an error page */
function errorPage(status, code, title, message) {
	return { status, view: 'checkout/error', locals: { title, message, code } };
}

const notFoundPage = () =>
	errorPage(
		404,
		ErrorCodes.NOT_FOUND,
		'Payment not found',
		'This payment link does not exist. Ask the merchant for a new one.'
	);

/**
 * Content-Security-Policy of the checkout pages: own resources by nonce, Razorpay's checkout
 * domains only, and the merchant's return origin as a form target (the completion redirects there).
 * @param {string} nonce
 * @param {string|null} returnUrl
 */
function contentSecurityPolicy(nonce, returnUrl = null) {
	let returnOrigin = '';
	try {
		returnOrigin = returnUrl ? new URL(returnUrl).origin : '';
	} catch {
		returnOrigin = '';
	}
	const razorpay = RAZORPAY_CHECKOUT_HOSTS.join(' ');
	return [
		"default-src 'none'",
		`script-src 'nonce-${nonce}' https://checkout.razorpay.com`,
		"style-src 'self' 'unsafe-inline' https://checkout.razorpay.com",
		`img-src 'self' data: ${razorpay}`,
		"font-src 'self' data: https://checkout.razorpay.com https://cdn.razorpay.com",
		'frame-src https://api.razorpay.com https://checkout.razorpay.com',
		`connect-src 'self' ${razorpay}`,
		`form-action 'self'${returnOrigin ? ` ${returnOrigin}` : ''}`,
		"base-uri 'none'",
		"frame-ancestors 'none'",
	].join('; ');
}

/** @private the 401 page of a link that is not (or no longer) valid */
function invalidLinkPage(expired) {
	return errorPage(
		401,
		ErrorCodes.CHECKOUT_TOKEN_INVALID,
		expired ? 'This payment link has expired' : 'This payment link is not valid',
		expired
			? 'Payment links are valid for a short time only. Go back to the merchant to start again.'
			: 'Open the payment link you received from the merchant again.'
	);
}

/**
 * @private loads the payment and checks the link; null page = all good
 * @param {{ allowExpired?: boolean, scope?: string }} [options]
 *        scope: TokenScope the link must allow (default checkout: a payment link)
 *        allowExpired: an authentic link that has expired is not refused here; the caller gets
 *        `expiredPage` (the 401 page) and must refuse with it unless Razorpay's signature proves
 *        the payment (the completion: a customer who paid after the link expired is confirmed)
 * @returns {Promise<{ payment?: object, page: object|null, expiredPage?: object|null }>}
 */
async function loadForToken(paymentId, token, options = {}) {
	const payment = await paymentDBO.findPaymentById(paymentId);
	if (!payment) return { page: notFoundPage() };
	const check = verifyCheckoutToken(paymentId, token, { scope: options.scope ?? TokenScope.CHECKOUT });
	const expired = check.reason === 'EXPIRED';
	if (!check.valid && !(options.allowExpired && expired)) return { payment, page: invalidLinkPage(expired) };
	return { payment, page: null, expiredPage: expired ? invalidLinkPage(true) : null };
}

/** @private true when the payment is paid on this page (Razorpay Checkout) */
function paidOnThisPage(payment) {
	return payment.gatewayCode === GatewayCode.RAZORPAY && GatewayFactory.has(GatewayCode.RAZORPAY);
}

/**
 * @private The Razorpay client of the payment's MERCHANT (its own key id for Checkout, its key
 * secret for the signature, its account for the read-back) - never another account's.
 * @returns {Promise<{ client: object|null, unavailable: boolean }>} client null + unavailable false:
 *          not a payment of this page; unavailable true: the merchant has no usable credentials
 */
async function razorpayClientFor(payment, ctx) {
	if (!paidOnThisPage(payment)) return { client: null, unavailable: false };
	const resolved = await resolveForPayment(payment, ctx);
	if (!resolved.ok || typeof resolved.client.verifyCheckoutSignature !== 'function') {
		extraLogger(
			ctx?.requestId ?? '',
			payment,
			{ message: 'checkout without usable merchant credentials', reason: resolved.reason ?? null },
			StepStatus.GATEWAY_RESPONSE,
			logType.warn
		);
		return { client: null, unavailable: true };
	}
	return { client: resolved.client, unavailable: false };
}

/** @private the page of a payment whose merchant has no usable credentials right now */
function providerUnavailablePage() {
	return errorPage(
		503,
		ErrorCodes.GATEWAY_NOT_CONFIGURED,
		'Payment cannot be taken right now',
		'The payment provider is not available. Please try again later or contact the merchant.'
	);
}

/**
 * Where the customer goes once the payment is final: the merchant's returnUrl, else our result
 * page with a RESULT token (it opens the result page only, never the pay page or a cancellation,
 * so an answer of these routes never renews a payment link).
 */
function finalRedirect(payment) {
	const status = payment.status;
	if (payment.returnUrl) {
		const url = new URL(payment.returnUrl);
		url.searchParams.set('payflow_payment_id', payment._id);
		url.searchParams.set('status', status);
		return { redirect: url.toString() };
	}
	const { token } = createCheckoutToken(payment._id, { scope: TokenScope.RESULT });
	return { redirect: `/checkout/${encodeURIComponent(payment._id)}/result?token=${encodeURIComponent(token)}` };
}

/** @private the result page of a payment */
function resultPage(payment, merchant, extra = {}) {
	const text = RESULT_TEXT[payment.status] ?? { title: 'Payment status', tone: 'neutral' };
	return {
		status: 200,
		view: 'checkout/result',
		locals: {
			title: text.title,
			tone: text.tone,
			status: payment.status,
			paymentId: payment._id,
			amount: formatMinor(payment.amount, payment.currency),
			merchantName: merchant?.name ?? config.razorpay.displayName,
			message: extra.message ?? null,
			returnUrl: payment.returnUrl ?? null,
		},
	};
}

/**
 * @private The acquirer's checkout options that show only the methods allowed for this payment
 * (docs/CONTRACT.md 8.8): merchant methods x gateway services x declared method, through the
 * client's checkoutMethodConfig. Nothing allowed -> no restriction (warning + one
 * CHECKOUT_METHODS_UNRESTRICTED event). Never blocks the page: a failure opens it unrestricted.
 * @returns {Promise<object>} options to merge into the checkout options ({} = no restriction)
 */
async function methodRestriction(payment, client, ctx) {
	try {
		const allowed = await checkoutMethods.allowedCheckoutMethods(payment, client);
		if (allowed.methods.length === 0) {
			await checkoutMethods.recordUnrestrictedCheckout(payment, ctx);
			return {};
		}
		const restriction = typeof client.checkoutMethodConfig === 'function' ? client.checkoutMethodConfig(allowed) : null;
		return restriction && typeof restriction === 'object' ? restriction : {};
	} catch (error) {
		extraLogger(
			ctx?.requestId ?? '',
			payment,
			{ message: 'checkout methods could not be resolved: the page is not restricted', error: error.message },
			StepStatus.CHECKOUT_METHODS_UNRESTRICTED,
			logType.warn
		);
		return {};
	}
}

/**
 * GET /checkout/:paymentId?token=...
 * @returns {Promise<{ status: number, view: string, locals: object, csp?: string }>}
 */
async function getCheckoutPage(paymentId, token, { nonce, ctx } = {}) {
	const { payment, page } = await loadForToken(paymentId, token);
	if (page) return page;
	const merchant = await findMerchantById(payment.merchantId);
	if (payment.status !== PaymentStatus.PENDING) return resultPage(payment, merchant);

	const { client } = await razorpayClientFor(payment, ctx);
	if (!client || !client.isConfigured()) return providerUnavailablePage();
	const options = client.checkoutOptions;
	const merchantName = merchant?.name ?? options.displayName;
	const restriction = await methodRestriction(payment, client, checkoutContext(ctx));
	return {
		status: 200,
		view: 'checkout/pay',
		csp: contentSecurityPolicy(nonce, payment.returnUrl),
		locals: {
			nonce,
			title: `Pay ${merchantName}`,
			merchantName,
			amount: formatMinor(payment.amount, payment.currency),
			description: payment.description ?? null,
			testMode: options.mode === 'test',
			scriptUrl: options.scriptUrl,
			paymentId: payment._id,
			token,
			// Everything Razorpay Checkout needs - public values only (the key id is public). The
			// method restriction comes first: it can add options, never replace these.
			checkout: {
				...restriction,
				key: options.keyId,
				amount: payment.amount,
				currency: payment.currency,
				name: merchantName,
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

/**
 * GET /checkout/:paymentId/result?token=... - the status page after the checkout.
 */
async function getResultPage(paymentId, token) {
	const { payment, page } = await loadForToken(paymentId, token, { scope: TokenScope.RESULT });
	if (page) return page;
	return resultPage(payment, await findMerchantById(payment.merchantId));
}

/** @private asks Razorpay about a PENDING payment and applies the answer (failures, late successes). */
async function syncWithRazorpay(paymentId, ctx) {
	try {
		await paymentService.syncPayment(paymentId, ctx);
	} catch (error) {
		// Busy (a webhook is being applied right now) or Razorpay unreachable: the webhook / poll
		// job finishes the payment; the customer sees the current state.
		if (!(ApiError.isApiError(error) && error.code === ErrorCodes.RESOURCE_LOCKED)) throw error;
	}
}

/** @private true for the error of a payment lock another operation holds (a webhook, a capture) */
function isLockBusy(error) {
	return ApiError.isApiError(error) && error.code === ErrorCodes.RESOURCE_LOCKED;
}

/** @private the result page with a "still being confirmed" note (202): the webhook / poll job finishes it */
async function beingConfirmedPage(paymentId) {
	const payment = await paymentDBO.findPaymentById(paymentId);
	const merchant = await findMerchantById(payment.merchantId);
	return {
		...resultPage(payment, merchant, {
			message:
				'Your payment is being confirmed. This page does not need to stay open: the merchant is notified once it is.',
		}),
		status: 202,
	};
}

/** @private PayFlow captures (captureMode auto) right after the authorization; the job is the safety net. */
async function captureIfAutomatic(paymentId, ctx) {
	const payment = await paymentDBO.findPaymentById(paymentId);
	if (payment?.status !== PaymentStatus.AUTHORIZED || payment.captureMode !== CaptureMode.AUTO) return;
	try {
		await paymentService.autoCapturePayment(paymentId, ctx);
	} catch (error) {
		if (!(ApiError.isApiError(error) && error.code === ErrorCodes.RESOURCE_LOCKED)) throw error;
	}
}

/**
 * POST /checkout/:paymentId/complete - Razorpay Checkout's answer, posted by the page.
 *
 * Success body: { token, razorpay_payment_id, razorpay_order_id, razorpay_signature }.
 * Failure body: { token, status: 'failed' } (Checkout's payment.failed): Razorpay is asked for the
 * truth, which fails the payment (Checkout retry is disabled: one attempt per payment).
 *
 * The payment link must be valid, with ONE exception: an expired (but authentic) link is accepted
 * on the success path once Razorpay's signature over the order and payment checks out - a customer
 * who paid after the link expired is still confirmed. Nothing else is done for an expired link.
 *
 * @returns {Promise<{ redirect: string }|{ status: number, view: string, locals: object }>}
 */
async function completeCheckout(paymentId, body, ctx) {
	const context = checkoutContext(ctx);
	const { payment, page, expiredPage } = await loadForToken(paymentId, body?.token, { allowExpired: true });
	if (page) return page;
	// Only Razorpay's signature (checked below) can stand in for an expired link.
	if (expiredPage && body?.status === 'failed') return expiredPage;
	if (!paidOnThisPage(payment))
		return errorPage(
			409,
			ErrorCodes.INVALID_PAYMENT_STATE,
			'Payment cannot be completed here',
			'This payment is not paid through this page.'
		);
	const { client } = await razorpayClientFor(payment, context);
	// Without the merchant's key secret the signature cannot be checked: nothing is decided here;
	// the webhook / poll job finishes the payment once the merchant's credentials are usable again.
	if (!client) return providerUnavailablePage();

	if (body?.status === 'failed') {
		if (payment.status === PaymentStatus.PENDING) await syncWithRazorpay(paymentId, context);
		return finalRedirect(await paymentDBO.findPaymentById(paymentId));
	}

	const orderId = body?.razorpay_order_id;
	const razorpayPaymentId = body?.razorpay_payment_id;
	const reject = (status, code, message, details) => {
		extraLogger(
			ctx.requestId,
			payment,
			{ message: 'checkout completion rejected', code, details },
			StepStatus.INBOUND_CALLBACK_REJECTED,
			logType.warn
		);
		return errorPage(status, code, 'We could not confirm this payment', message);
	};

	const signatureValid = client.verifyCheckoutSignature({
		orderId,
		paymentId: razorpayPaymentId,
		signature: body?.razorpay_signature,
	});
	if (!signatureValid) {
		return reject(
			400,
			ErrorCodes.CHECKOUT_SIGNATURE_INVALID,
			'The payment confirmation is not valid. Nothing was charged by PayFlow.',
			{
				orderId: orderId ?? null,
			}
		);
	}
	if (orderId !== payment.gatewayRef) {
		return reject(400, ErrorCodes.CHECKOUT_MISMATCH, 'The payment confirmation belongs to another order.', {
			orderId,
			expected: payment.gatewayRef,
		});
	}

	// Never trust the browser: read the payment back from Razorpay.
	const fetched = await client.fetchPayment(ctx.requestId, razorpayPaymentId, { paymentId: payment._id });
	if (!fetched.ok) {
		extraLogger(
			ctx.requestId,
			payment,
			{ message: 'Razorpay payment could not be read back', error: fetched.error },
			StepStatus.GATEWAY_RESPONSE,
			logType.warn
		);
		return beingConfirmedPage(paymentId);
	}
	const entity = fetched.entity;
	const status = paymentTxnStatus(entity);
	const mismatch = [];
	if (entity.order_id !== payment.gatewayRef) mismatch.push('order_id');
	if (entity.amount !== payment.amount) mismatch.push('amount');
	if (String(entity.currency).toUpperCase() !== payment.currency) mismatch.push('currency');
	if (!['authorized', 'captured'].includes(entity.status)) mismatch.push('status');
	if (mismatch.length > 0) {
		return reject(400, ErrorCodes.CHECKOUT_MISMATCH, 'The payment does not match this order. Contact the merchant.', {
			mismatch,
			razorpayPaymentId,
			razorpayStatus: entity.status,
		});
	}

	const type =
		entity.status === 'captured' ? GatewayCallbackTypes.PAYMENT_CAPTURED : GatewayCallbackTypes.PAYMENT_AUTHORIZED;
	const applied = await paymentService
		.applyGatewayEvent(
			{
				gatewayCode: GatewayCode.RAZORPAY,
				eventId: `checkout:${entity.id}:${entity.status}`,
				type,
				gatewayRef: payment.gatewayRef,
				gatewayRefundRef: null,
				paymentId: payment._id,
				refundId: null,
				amount: entity.amount,
				fee: status === 'CAPTURED' ? (entity.fee ?? null) : null,
				error: null,
				// Looked up in the gateway's status mapping like any acquirer answer.
				acquirerCode: entity.status,
				acquirerMessage: null,
				// What the customer paid with (read back with the card expanded).
				paidMethod: paidMethodFromPayment(entity),
				occurredAt: new Date().toISOString(),
				raw: { source: 'checkout', paymentId: entity.id, status: entity.status },
			},
			context
		)
		.then(() => true)
		.catch((error) => {
			// Busy (a webhook or a capture holds the payment): the customer paid and Razorpay confirmed
			// it; the webhook / poll job applies it. Never answer the customer's browser with JSON.
			if (isLockBusy(error)) return false;
			throw error;
		});
	if (!applied) return beingConfirmedPage(paymentId);
	await captureIfAutomatic(paymentId, context);
	return finalRedirect(await paymentDBO.findPaymentById(paymentId));
}

/**
 * POST /checkout/:paymentId/cancel - the customer gives up on the page. Razorpay is asked first:
 * a payment that went through meanwhile is completed, not cancelled.
 */
async function cancelCheckout(paymentId, body, ctx) {
	const context = checkoutContext(ctx);
	const { payment, page } = await loadForToken(paymentId, body?.token);
	if (page) return page;
	if (payment.status === PaymentStatus.PENDING) {
		if (paidOnThisPage(payment)) await syncWithRazorpay(paymentId, context);
		const current = await paymentDBO.findPaymentById(paymentId);
		if (current.status === PaymentStatus.PENDING) {
			const result = await paymentService
				.cancelPayment(paymentId, { reason: 'The customer cancelled on the checkout page' }, context)
				.catch((error) => {
					// Busy: nothing was cancelled; the page says so instead of answering with JSON.
					if (isLockBusy(error)) return { success: false, code: ErrorCodes.RESOURCE_LOCKED, message: error.message };
					throw error;
				});
			if (!result.success && result.code !== ErrorCodes.INVALID_PAYMENT_STATE) {
				extraLogger(
					ctx.requestId,
					current,
					{ message: 'checkout cancellation failed', error: result.message },
					StepStatus.VOID_FAILED,
					logType.warn
				);
				// Razorpay could not be asked right now: nothing was cancelled, say so.
				const merchant = await findMerchantById(current.merchantId);
				return {
					...resultPage(await paymentDBO.findPaymentById(paymentId), merchant, {
						message: 'The payment could not be cancelled right now. Please try again in a moment.',
					}),
					status: 202,
				};
			}
		} else {
			await captureIfAutomatic(paymentId, context);
		}
	}
	return finalRedirect(await paymentDBO.findPaymentById(paymentId));
}

module.exports = {
	RAZORPAY_CHECKOUT_HOSTS,
	contentSecurityPolicy,
	getCheckoutPage,
	getResultPage,
	completeCheckout,
	cancelCheckout,
};
