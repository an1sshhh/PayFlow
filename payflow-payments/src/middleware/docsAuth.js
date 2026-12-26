const crypto = require('crypto');

const { createRateLimiter } = require('./rateLimiter.js');
const docsLogin = require('../modules/website/docsLoginService.js');

// Email-code sign-in for the developer docs under /docs.
//
//   1. GET  /docs/login         enter your @payflow.local email
//   2. POST /docs/login/send    a 6-digit code is emailed (10 min, single use)
//   3. POST /docs/login/verify  enter the code => signed session cookie
//
//   DOCS_SESSION_TTL_HOURS  optional. Session lifetime, default 8 hours.
//
// No password is configured anywhere; see docsLoginService.js for the rules.
// The session cookie is `<base64url email>.<expiresAtMs>.<hmac>`.

const COOKIE_NAME = 'vp_docs_session';
const COOKIE_PATH = '/docs';
const DEFAULT_TTL_HOURS = 8;

const getTtlMs = () => {
	const hours = Number(process.env.DOCS_SESSION_TTL_HOURS);
	return (Number.isFinite(hours) && hours > 0 ? hours : DEFAULT_TTL_HOURS) * 60 * 60 * 1000;
};

const sign = (value) => crypto.createHmac('sha256', docsLogin.sessionKey()).update(value).digest('base64url');

const safeEqual = (a, b) => {
	const digestA = crypto.createHash('sha256').update(String(a)).digest();
	const digestB = crypto.createHash('sha256').update(String(b)).digest();
	return crypto.timingSafeEqual(digestA, digestB);
};

const readCookie = (req, name) => {
	const header = req.headers.cookie;
	if (!header) {
		return undefined;
	}
	for (const part of header.split(';')) {
		const index = part.indexOf('=');
		if (index > 0 && part.slice(0, index).trim() === name) {
			try {
				return decodeURIComponent(part.slice(index + 1).trim());
			} catch {
				return undefined;
			}
		}
	}
	return undefined;
};

/** Returns the signed-in email, or null. */
const getSessionEmail = (req) => {
	const value = readCookie(req, COOKIE_NAME);
	const [encodedEmail, expiresAt, signature] = (value || '').split('.');
	if (!encodedEmail || !/^\d+$/.test(expiresAt || '') || Number(expiresAt) < Date.now() || !signature) {
		return null;
	}
	if (!safeEqual(sign(`${encodedEmail}.${expiresAt}`), signature)) {
		return null;
	}
	const email = Buffer.from(encodedEmail, 'base64url').toString('utf8');
	return docsLogin.isAllowedEmail(email) ? email : null;
};

const cookieOptions = (req) => ({
	httpOnly: true,
	sameSite: 'strict',
	secure: req.secure,
	path: COOKIE_PATH,
});

const startSession = (req, res, email) => {
	const ttlMs = getTtlMs();
	const payload = `${Buffer.from(email).toString('base64url')}.${Date.now() + ttlMs}`;
	res.cookie(COOKIE_NAME, `${payload}.${sign(payload)}`, { ...cookieOptions(req), maxAge: ttlMs });
};

// Only allow redirects back into the docs; anything else could be used as an
// open redirect from the login form.
const safeNext = (next) =>
	typeof next === 'string' && /^\/docs(\/[A-Za-z0-9_-]*)*\/?$/.test(next) && !/^\/docs\/login/.test(next)
		? next
		: '/docs';

const noStore = (res) => {
	res.setHeader('Cache-Control', 'no-store');
	res.setHeader('X-Robots-Tag', 'noindex, nofollow');
	res.setHeader('Referrer-Policy', 'no-referrer');
};

const siteOf = (res) => res.locals.docsSite || { name: 'PayFlow' };

const renderLogin = (
	req,
	res,
	{ status = 200, step = 'email', error = '', notice = '', email = '', next = '/docs' } = {}
) =>
	res.status(status).render('v4/login', {
		site: siteOf(res),
		configured: docsLogin.isConfigured(),
		domain: docsLogin.ALLOWED_DOMAINS[0],
		step,
		error,
		notice,
		email,
		next: safeNext(next),
	});

const requireDocsAuth = (req, res, next) => {
	noStore(res);
	if (!docsLogin.isConfigured()) {
		return renderLogin(req, res, { status: 503 });
	}
	const email = getSessionEmail(req);
	if (email) {
		res.locals.docsUser = { email };
		return next();
	}
	return res.redirect(302, `/docs/login?next=${encodeURIComponent(req.originalUrl.split('?')[0])}`);
};

const showLogin = (req, res) => {
	noStore(res);
	if (docsLogin.isConfigured() && getSessionEmail(req)) {
		return res.redirect(302, safeNext(req.query.next));
	}
	return renderLogin(req, res, { status: docsLogin.isConfigured() ? 200 : 503, next: req.query.next });
};

const SEND_ERRORS = {
	not_allowed: (domain) => `Only @${domain} email addresses can access the documentation.`,
	cooldown: () => 'A code was sent less than a minute ago. Check your inbox, or wait a moment and try again.',
	send_failed: () => 'We could not send the email right now. Please try again in a few minutes.',
};

// The sign-in forms carry an email and a one-time code. Keep them out of the
// request logger (it holds req.body by reference and would record it if /docs
// were ever added to enabledEndpoints) and drop the raw form body.
const keepOutOfLogs = (req, res) => {
	if (res.locals.__payflowLog) {
		res.locals.__payflowLog.skip = true;
	}
	req.rawBody = undefined;
};

const sendCode = async (req, res, next) => {
	try {
		noStore(res);
		keepOutOfLogs(req, res);
		const nextUrl = safeNext(req.body?.next);
		const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase().slice(0, 254) : '';
		if (!docsLogin.isConfigured()) {
			return renderLogin(req, res, { status: 503 });
		}
		const result = await docsLogin.requestCode(email, siteOf(res).name);
		if (!result.success && result.reason !== 'cooldown') {
			return renderLogin(req, res, {
				status: result.reason === 'not_allowed' ? 403 : 502,
				error: SEND_ERRORS[result.reason](docsLogin.ALLOWED_DOMAINS[0]),
				email,
				next: nextUrl,
			});
		}
		return renderLogin(req, res, {
			step: 'code',
			email,
			next: nextUrl,
			notice: result.success ? '' : SEND_ERRORS.cooldown(),
		});
	} catch (error) {
		return next(error);
	}
};

const verifyCode = async (req, res, next) => {
	try {
		noStore(res);
		keepOutOfLogs(req, res);
		const nextUrl = safeNext(req.body?.next);
		const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase().slice(0, 254) : '';
		if (!docsLogin.isConfigured()) {
			return renderLogin(req, res, { status: 503 });
		}
		const code = req.body?.code;
		if (req.body) {
			delete req.body.code;
		}
		const signedIn = await docsLogin.verifyCode(email, code);
		if (!signedIn) {
			return renderLogin(req, res, {
				status: 401,
				step: 'code',
				error: 'That code is incorrect or has expired. Check the latest email, or request a new code.',
				email,
				next: nextUrl,
			});
		}
		startSession(req, res, signedIn);
		return res.redirect(303, nextUrl);
	} catch (error) {
		return next(error);
	}
};

const logout = (req, res) => {
	noStore(res);
	res.clearCookie(COOKIE_NAME, cookieOptions(req));
	return res.redirect(303, '/docs/login');
};

// Per-IP guard on both steps: 10 requests per 15 minutes. Codes themselves are
// capped at 5 guesses and one resend per minute in docsLoginService.js.
const docsLoginRateLimiter = createRateLimiter({ limit: 10, windowMs: 15 * 60 * 1000 });

module.exports = {
	requireDocsAuth,
	showLogin,
	sendCode,
	verifyCode,
	logout,
	docsLoginRateLimiter,
	// exported for tests
	getSessionEmail,
	safeNext,
	COOKIE_NAME,
};
