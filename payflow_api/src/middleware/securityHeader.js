const helmet = require('helmet');

// The API serves JSON only: nothing may be framed, embedded or loaded from it.
const apiSecurityHeaders = helmet({
	contentSecurityPolicy: {
		useDefaults: false,
		directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
	},
	crossOriginResourcePolicy: { policy: 'same-site' },
	referrerPolicy: { policy: 'no-referrer' },
});

// Swagger UI needs its own scripts, styles and inline bootstrap code.
const docsSecurityHeaders = helmet({
	contentSecurityPolicy: {
		useDefaults: false,
		directives: {
			defaultSrc: ["'self'"],
			scriptSrc: ["'self'", "'unsafe-inline'"],
			styleSrc: ["'self'", "'unsafe-inline'"],
			imgSrc: ["'self'", 'data:'],
			connectSrc: ["'self'"],
			frameAncestors: ["'none'"],
		},
	},
});

// The hosted checkout page sets its own Content-Security-Policy per response (a nonce for its
// script, Razorpay's checkout domains only - src/modules/checkout/service.js). Razorpay Checkout
// may open a popup for 3-D Secure / UPI, so the opener must stay reachable.
const checkoutSecurityHeaders = helmet({
	contentSecurityPolicy: false,
	crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
	crossOriginEmbedderPolicy: false,
	referrerPolicy: { policy: 'no-referrer' },
});

/**
 * Security headers for every response; `/docs` gets the policy Swagger UI can run under and
 * `/checkout` the base headers of the hosted checkout page.
 */
function securityHeaders(req, res, next) {
	if (req.path === '/docs' || req.path.startsWith('/docs/')) return docsSecurityHeaders(req, res, next);
	if (req.path === '/checkout' || req.path.startsWith('/checkout/')) return checkoutSecurityHeaders(req, res, next);
	return apiSecurityHeaders(req, res, next);
}

module.exports = securityHeaders;
