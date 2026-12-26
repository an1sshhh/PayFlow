const { TokenScope, verifyCheckoutToken, createCheckoutToken } = require('./token.js');
const ApiError = require('../../core/ApiError.js');
const { findMerchantById } = require('../../database/dbo/merchantDBO.js');
const paymentDBO = require('../../database/dbo/paymentDBO.js');
const { logType } = require('../../shared/loggers/types.js');
const { extraLogger } = require('../../shared/utils/logger.js');
const { formatMinor } = require('../../shared/utils/money.js');
const { ErrorCodes } = require('../../types/errorCodes.js');
const { PaymentStatus } = require('../../types/paymentStatus.js');
const { ActorType, MerchantStatus } = require('../../types/roles.js');
const { StepStatus } = require('../../types/stepStatus.js');
const { GatewayCallbackTypes } = require('../../types/webhookTypes.js');
const checkoutMethods = require('../payment/checkoutMethods.js');
const { needsAutoCapture } = require('../payment/gatewayEvents.js');
const { GatewayFactory } = require('../payment/gateways/GatewayFactory.js');
const { resolveForPayment } = require('../payment/merchantAccount.js');
const paymentService = require('../payment/service.js');

/**
 * The pages a customer's browser sees (docs/CONTRACT.md 13.18). Nothing here knows an acquirer: what
 * is specific to one comes from its client (IGatewayClient checkoutView, hostedCheckoutPage,
 * verifyCheckoutCompletion) and its partial in views/checkout/acquirers/.
 *
 *   GET  /checkout/:paymentId            the hosted page of an acquirer whose payment form runs in
 *                                        PayFlow's page (nextAction hosted_checkout)
 *   POST /checkout/:paymentId/complete   what that form reports back. PayFlow believes nothing the
 *                                        browser says: the client proves it (signature, read-back),
 *                                        amount and currency are compared with the payment again and
 *                                        only then the state machine moves (AUTHORIZED, then
 *                                        CAPTURED for captureMode auto)
 *   POST /checkout/:paymentId/cancel     the customer gives up: PENDING -> CANCELLED (after asking
 *                                        the acquirer whether a payment went through meanwhile)
 *   GET, POST /checkout/:paymentId/return   where an acquirer with its own page sends the customer
 *                                        back. Only a reason to ask the acquirer: nothing in the
 *                                        request but the token is read
 *   GET  /checkout/:paymentId/result     where the customer lands when the merchant gave no returnUrl
 *
 * The status poll also confirms payments when the browser closes before completion.
 * Functions here return a "page" ({ status, view, locals } or { redirect }) - the controller
 * renders it. Customer-facing pages never show internal error details.
 */

/** Shown when the merchant's own name is not known. */
const PLATFORM_NAME = 'PayFlow';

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

/** @private an error page; returnUrl: only for a link that proved to be authentic */
function errorPage(status, code, title, message, returnUrl = null) {
	return { status, view: 'checkout/error', locals: { title, message, code, returnUrl } };
}

const notFoundPage = () =>
	errorPage(
		404,
		ErrorCodes.NOT_FOUND,
		'Payment not found',
		'This payment link does not exist. Ask the merchant for a new one.'
	);

/**
 * Content-Security-Policy of the checkout pages: own resources by nonce, on the pay page the hosts
 * its acquirer declares, and the merchant's return origin as a form target (the completion
 * redirects there).
 * @param {string} nonce
 * @param {{ returnUrl?: string|null, hosts?: import('../payment/gateways/IGatewayClient').CheckoutPage['csp'] }} [options]
 */
function contentSecurityPolicy(nonce, { returnUrl = null, hosts = {} } = {}) {
	let returnOrigin = '';
	try {
		returnOrigin = returnUrl ? new URL(returnUrl).origin : '';
	} catch {
		returnOrigin = '';
	}
	const directive = (name, own, extra = []) => [name, ...own, ...extra].join(' ');
	return [
		"default-src 'none'",
		directive('script-src', [`'nonce-${nonce}'`], hosts.script),
		directive('style-src', ["'self'", "'unsafe-inline'"], hosts.style),
		directive('img-src', ["'self'", 'data:'], hosts.img),
		directive('font-src', ["'self'", 'data:'], hosts.font),
		directive('frame-src', hosts.frame?.length ? hosts.frame : ["'none'"]),
		directive('connect-src', ["'self'"], hosts.connect),
		directive('form-action', ["'self'", ...(returnOrigin ? [returnOrigin] : [])], hosts.form),
		"base-uri 'none'",
		"frame-ancestors 'none'",
	].join('; ');
}

/**
 * The merchant's returnUrl with what the customer's browser tells it. A HINT only: the customer can
 * edit it, so the merchant confirms the payment through the status API.
 * @returns {string|null} null when the payment has no returnUrl
 */
function merchantReturnUrl(payment) {
	if (!payment.returnUrl) return null;
	const url = new URL(payment.returnUrl);
	url.searchParams.set('payflow_payment_id', payment._id);
	if (payment.orderId) url.searchParams.set('payflow_order_id', payment.orderId);
	url.searchParams.set('status', payment.status);
	return url.toString();
}

/** @private the 401 page of a link that is not PayFlow's: nothing about the payment is shown */
function invalidLinkPage() {
	return errorPage(
		401,
		ErrorCodes.CHECKOUT_TOKEN_INVALID,
		'This payment link is not valid',
		'Open the payment link you received from the merchant again.'
	);
}

/** @private the 401 page of an authentic link that has expired, with the way back to the merchant */
function expiredLinkPage(payment) {
	return errorPage(
		401,
		ErrorCodes.CHECKOUT_TOKEN_INVALID,
		'This payment link has expired',
		'Payment links are valid for a short time only. Go back to the merchant to start again.',
		merchantReturnUrl(payment)
	);
}

/**
 * @private loads the payment and checks the link; null page = all good
 * @param {{ allowExpired?: boolean, scope?: string }} [options]
 *        scope: TokenScope the link must allow (default checkout: a payment link)
 *        allowExpired: an authentic link that has expired is not refused here; the caller gets
 *        `expiredPage` (the 401 page) and must refuse with it unless the acquirer's client proves
 *        the payment (the completion: a customer who paid after the link expired is confirmed)
 * @returns {Promise<{ payment?: object, page: object|null, expiredPage?: object|null, expiresAt?: Date|null }>}
 */
async function loadForToken(paymentId, token, options = {}) {
	const payment = await paymentDBO.findPaymentById(paymentId);
	if (!payment) return { page: notFoundPage() };
	const check = verifyCheckoutToken(paymentId, token, { scope: options.scope ?? TokenScope.CHECKOUT });
	const expired = check.reason === 'EXPIRED';
	if (!check.valid && !expired) return { payment, page: invalidLinkPage() };
	const expiredPage = expired ? expiredLinkPage(payment) : null;
	if (expired && !options.allowExpired) return { payment, page: expiredPage };
	return { payment, page: null, expiredPage, expiresAt: check.expiresAt };
}

/** @private the acquirer's partial when the payment is paid on PayFlow's hosted page, else null */
function checkoutViewOf(payment) {
	return (payment.gatewayCode && GatewayFactory.clientClass(payment.gatewayCode)?.checkoutView) || null;
}

/**
 * @private The client of the payment's MERCHANT (its own keys for the page, for the proof of a
 * completion and for the read-back) - never another account's.
 * @returns {Promise<object|null>} null: not a payment of this page, or no usable credentials
 */
async function checkoutClientFor(payment, ctx) {
	if (!checkoutViewOf(payment)) return null;
	const resolved = await resolveForPayment(payment, ctx);
	if (resolved.ok) return resolved.client;
	extraLogger(
		ctx?.requestId ?? '',
		payment,
		{ message: 'checkout without usable merchant credentials', reason: resolved.reason ?? null },
		StepStatus.GATEWAY_RESPONSE,
		logType.warn
	);
	return null;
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

/** @private the page of an open payment whose merchant may not collect money */
function merchantUnavailablePage() {
	return errorPage(
		403,
		ErrorCodes.FORBIDDEN,
		'Payment cannot be taken',
		'This merchant cannot take payments at the moment. If you have already paid, do not pay again: your payment is still being confirmed. Contact the merchant if you have questions.'
	);
}

/**
 * Where the customer goes once the payment is final: the merchant's returnUrl, else our result
 * page with a RESULT token (it opens the result page only, never the pay page or a cancellation,
 * so an answer of these routes never renews a payment link).
 */
function finalRedirect(payment) {
	const url = merchantReturnUrl(payment);
	if (url) return { redirect: url };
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
			merchantName: merchant?.name ?? PLATFORM_NAME,
			message: extra.message ?? null,
			returnUrl: merchantReturnUrl(payment),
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

/** @private how long the page may still start a payment: until the link or the payment expires */
function payableMs(payment, linkExpiresAt) {
	const ends = [linkExpiresAt, payment.pendingExpiresAt].filter(Boolean).map((date) => new Date(date).getTime());
	return Math.max(0, Math.min(...ends) - Date.now());
}

/**
 * GET /checkout/:paymentId?token=...
 * @returns {Promise<{ status: number, view: string, locals: object, csp?: string }>}
 */
async function getCheckoutPage(paymentId, token, { nonce, ctx } = {}) {
	const { payment, page, expiresAt } = await loadForToken(paymentId, token);
	if (page) return page;
	const merchant = await findMerchantById(payment.merchantId);
	if (payment.status !== PaymentStatus.PENDING) return resultPage(payment, merchant);
	if (merchant?.status !== MerchantStatus.ACTIVE) return merchantUnavailablePage();

	const client = await checkoutClientFor(payment, ctx);
	if (!client || !client.isConfigured()) return providerUnavailablePage();
	const merchantName = merchant.name;
	const restriction = await methodRestriction(payment, client, checkoutContext(ctx));
	const acquirerPage = client.hostedCheckoutPage({ payment, merchantName, restriction });
	return {
		status: 200,
		view: 'checkout/pay',
		csp: contentSecurityPolicy(nonce, { returnUrl: payment.returnUrl, hosts: acquirerPage.csp }),
		locals: {
			nonce,
			title: `Pay ${merchantName}`,
			merchantName,
			amount: formatMinor(payment.amount, payment.currency),
			description: payment.description ?? null,
			testMode: acquirerPage.testMode === true,
			paymentId: payment._id,
			token,
			returnUrl: merchantReturnUrl(payment),
			expiresInMs: payableMs(payment, expiresAt),
			// Named by the registered client, never by the request.
			acquirerView: checkoutViewOf(payment),
			acquirer: acquirerPage.data,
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

/** @private asks the acquirer about a PENDING payment and applies the answer (failures, late successes). */
async function syncWithAcquirer(paymentId, ctx) {
	try {
		await paymentService.syncPayment(paymentId, ctx);
	} catch (error) {
		// Busy (another operation holds the lock): the poll job finishes the payment; the customer
		// sees the current state.
		if (!(ApiError.isApiError(error) && error.code === ErrorCodes.RESOURCE_LOCKED)) throw error;
	}
}

/** @private true for the error of a payment lock another operation holds (a poll, a capture) */
function isLockBusy(error) {
	return ApiError.isApiError(error) && error.code === ErrorCodes.RESOURCE_LOCKED;
}

/** @private the result page with a "still being confirmed" note (202): the poll job finishes it */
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
	if (payment?.status !== PaymentStatus.AUTHORIZED || !needsAutoCapture(payment)) return;
	try {
		await paymentService.autoCapturePayment(paymentId, ctx);
	} catch (error) {
		if (!(ApiError.isApiError(error) && error.code === ErrorCodes.RESOURCE_LOCKED)) throw error;
	}
}

/** @private the ways a proven completion can still differ from the payment ([] = none) */
function completionMismatch(payment, event) {
	const mismatch = [];
	if (event?.gatewayCode !== payment.gatewayCode) mismatch.push('gatewayCode');
	if (event?.gatewayRef !== payment.gatewayRef) mismatch.push('gatewayRef');
	if (event?.amount !== payment.amount) mismatch.push('amount');
	if (event?.currency !== payment.currency) mismatch.push('currency');
	if (![GatewayCallbackTypes.PAYMENT_AUTHORIZED, GatewayCallbackTypes.PAYMENT_CAPTURED].includes(event?.type))
		mismatch.push('type');
	return mismatch;
}

/**
 * POST /checkout/:paymentId/complete - the answer of the acquirer's payment form, posted by the page.
 *
 * Success body: { token, ...the acquirer's own fields }.
 * Failure body: { token, status: 'failed' }: the acquirer is asked for the truth, which fails the
 * payment.
 *
 * The payment link must be valid, with ONE exception: an expired (but authentic) link is accepted
 * on the success path once the acquirer's client proved the completion - a customer who paid after
 * the link expired is still confirmed. Nothing else is done for an expired link.
 *
 * @returns {Promise<{ redirect: string }|{ status: number, view: string, locals: object }>}
 */
async function completeCheckout(paymentId, body, ctx) {
	const context = checkoutContext(ctx);
	const { payment, page, expiredPage } = await loadForToken(paymentId, body?.token, { allowExpired: true });
	if (page) return page;
	// Only the acquirer's proof (checked below) can stand in for an expired link.
	if (expiredPage && body?.status === 'failed') return expiredPage;
	if (!checkoutViewOf(payment))
		return errorPage(
			409,
			ErrorCodes.INVALID_PAYMENT_STATE,
			'Payment cannot be completed here',
			'This payment is not paid through this page.'
		);
	const client = await checkoutClientFor(payment, context);
	// Without the merchant's credentials nothing can be proven or decided here: the poll job finishes
	// the payment once they are usable again.
	if (!client) return providerUnavailablePage();

	if (body?.status === 'failed') {
		if (payment.status === PaymentStatus.PENDING) await syncWithAcquirer(paymentId, context);
		return finalRedirect(await paymentDBO.findPaymentById(paymentId));
	}

	const reject = ({ code, message, details }) => {
		extraLogger(
			ctx.requestId,
			payment,
			{ message: 'checkout completion rejected', code, details },
			StepStatus.INBOUND_CALLBACK_REJECTED,
			logType.warn
		);
		return errorPage(400, code, 'We could not confirm this payment', message);
	};

	const completion = await client.verifyCheckoutCompletion(ctx.requestId, { payment, fields: body ?? {} });
	if (completion.rejected) return reject(completion.rejected);
	if (!completion.ok) {
		extraLogger(
			ctx.requestId,
			payment,
			{ message: 'the acquirer could not be read back', error: completion.unreadable },
			StepStatus.GATEWAY_RESPONSE,
			logType.warn
		);
		return beingConfirmedPage(paymentId);
	}
	const mismatch = completionMismatch(payment, completion.event);
	if (mismatch.length > 0) {
		return reject({
			code: ErrorCodes.CHECKOUT_MISMATCH,
			message: 'The payment does not match this order. Contact the merchant.',
			details: { mismatch },
		});
	}

	const applied = await paymentService
		.applyGatewayEvent({ ...completion.event, paymentId: payment._id }, context)
		.then(() => true)
		.catch((error) => {
			// Busy (a poll or a capture holds the payment): the customer paid and the acquirer confirmed
			// it; the poll job applies it. Never answer the customer's browser with JSON.
			if (isLockBusy(error)) return false;
			throw error;
		});
	if (!applied) return beingConfirmedPage(paymentId);
	await captureIfAutomatic(paymentId, context);
	return finalRedirect(await paymentDBO.findPaymentById(paymentId));
}

/**
 * GET / POST /checkout/:paymentId/return?token=... - the customer comes back from the acquirer's own
 * page. Whatever the browser or the acquirer's redirect says is ignored: the acquirer is asked with
 * the merchant's keys, and only its answer moves the payment. Repeating it changes nothing.
 * @returns {Promise<{ redirect: string }|{ status: number, view: string, locals: object }>}
 */
async function returnFromAcquirer(paymentId, token, ctx) {
	const context = checkoutContext(ctx);
	const { payment, page } = await loadForToken(paymentId, token, { scope: TokenScope.RETURN });
	if (page) return page;
	if (payment.status === PaymentStatus.PENDING) await syncWithAcquirer(paymentId, context);
	await captureIfAutomatic(paymentId, context);
	const current = await paymentDBO.findPaymentById(paymentId);
	if ([PaymentStatus.CREATED, PaymentStatus.PENDING].includes(current.status)) return beingConfirmedPage(paymentId);
	return finalRedirect(current);
}

/**
 * POST /checkout/:paymentId/cancel - the customer gives up on the page. The acquirer is asked first:
 * a payment that went through meanwhile is completed, not cancelled.
 */
async function cancelCheckout(paymentId, body, ctx) {
	const context = checkoutContext(ctx);
	const { payment, page } = await loadForToken(paymentId, body?.token);
	if (page) return page;
	if (payment.status === PaymentStatus.PENDING) {
		await syncWithAcquirer(paymentId, context);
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
				// The acquirer could not be asked right now: nothing was cancelled, say so.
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
	contentSecurityPolicy,
	getCheckoutPage,
	getResultPage,
	completeCheckout,
	returnFromAcquirer,
	cancelCheckout,
};
