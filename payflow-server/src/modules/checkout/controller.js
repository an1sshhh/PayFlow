const crypto = require('crypto');

const service = require('./service.js');
const { resolveError } = require('../../middleware/errorHandler.js');
const { validatePaymentIdParam } = require('../../schema/payment.js');
const { buildContext } = require('../../shared/utils/context.js');
const { enrichLog } = require('../../shared/utils/logger.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');
const { StepStatus } = require('../../types/stepStatus.js');

/**
 * HTTP glue of the hosted checkout pages. Unlike the JSON API these answer HTML (EJS views in
 * payflow-server/views/checkout) and redirects; errors are rendered as pages, never as JSON.
 */

const NOT_FOUND = {
	status: 404,
	view: 'checkout/error',
	locals: {
		title: 'Payment not found',
		message: 'This payment link does not exist. Ask the merchant for a new one.',
		code: 'NOT_FOUND',
	},
};

/** @private sends a page: a redirect (303 after a POST) or a rendered view with its own CSP */
function send(res, page, nonce) {
	res.set('Cache-Control', 'no-store');
	if (page.redirect) return res.redirect(303, page.redirect);
	res.set('Content-Security-Policy', page.csp ?? service.contentSecurityPolicy(nonce));
	res.set('Referrer-Policy', 'no-referrer');
	return res.status(page.status).render(page.view, { nonce, ...page.locals });
}

/** @private the payment id of the path, or null when it is not one */
function paymentIdOf(req) {
	const validation = validatePaymentIdParam(req.params);
	return validation.success ? validation.data.paymentId : null;
}

const handle = (run) => async (req, res, next) => {
	const nonce = crypto.randomBytes(16).toString('base64');
	try {
		const paymentId = paymentIdOf(req);
		if (!paymentId) return send(res, NOT_FOUND, nonce);
		enrichLog(res, { paymentId }, StepStatus.REQUEST_RECEIVED);
		return send(res, await run(paymentId, req, nonce), nonce);
	} catch (error) {
		return next(error);
	}
};

/** GET /checkout/:paymentId?token=... */
const showCheckout = handle((paymentId, req, nonce) =>
	service.getCheckoutPage(paymentId, req.query?.token, { nonce, ctx: buildContext(req) })
);

/** GET /checkout/:paymentId/result?token=... */
const showResult = handle((paymentId, req) => service.getResultPage(paymentId, req.query?.token));

/** POST /checkout/:paymentId/complete (form post of the page) */
const completeCheckout = handle((paymentId, req) =>
	service.completeCheckout(
		paymentId,
		{ ...(req.body ?? {}), token: req.body?.token ?? req.query?.token },
		buildContext(req)
	)
);

/**
 * GET / POST /checkout/:paymentId/return?token=... (the acquirer sends the customer back). Only the
 * token of the URL is read; the first one, because the acquirer may append a `token` of its own.
 */
const returnFromAcquirer = handle((paymentId, req) =>
	service.returnFromAcquirer(paymentId, [req.query?.token].flat()[0], buildContext(req))
);

/** POST /checkout/:paymentId/cancel (form post of the page) */
const cancelCheckout = handle((paymentId, req) =>
	service.cancelCheckout(
		paymentId,
		{ ...(req.body ?? {}), token: req.body?.token ?? req.query?.token },
		buildContext(req)
	)
);

/** @private what the customer reads: never the error's own message */
function errorText(statusCode) {
	if (statusCode === HttpStatus.TOO_MANY_REQUESTS)
		return ['Too many requests', 'Please wait a minute and reload this page.'];
	if (statusCode < HttpStatus.INTERNAL_SERVER_ERROR)
		return ['This page cannot be shown', 'Open the payment link you received from the merchant again.'];
	return [
		'Something went wrong',
		'Please try again in a moment. If you have already paid, do not pay again: the merchant is notified once the payment is confirmed.',
	];
}

/**
 * Error handler of every /checkout path, also for errors raised before the router (rate limit,
 * unreadable body): the customer gets a page, not the JSON envelope.
 */
function renderError(error, req, res, next) {
	if (res.headersSent) return next(error);
	const apiError = resolveError(error, req);
	if (apiError.headers) res.set(apiError.headers);
	const [title, message] = errorText(apiError.statusCode);
	const page = { status: apiError.statusCode, view: 'checkout/error', locals: { title, message, code: apiError.code } };
	return send(res, page, crypto.randomBytes(16).toString('base64'));
}

module.exports = { showCheckout, showResult, completeCheckout, returnFromAcquirer, cancelCheckout, renderError };
