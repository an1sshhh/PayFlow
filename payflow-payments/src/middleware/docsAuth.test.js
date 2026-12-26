/**
 * Email-code sign-in for /docs: @payflow.local only, 6-digit code by email,
 * 10-minute expiry, single use, 5 guesses, 1-minute resend cooldown, signed
 * session cookie, no open redirect.
 *
 * The docs_login_codes model is an in-memory store and the mailer is captured,
 * so the service's real logic runs without a DB or SMTP.
 */

'use strict';

jest.mock('./rateLimiter.js', () => ({ createRateLimiter: jest.fn(() => (req, res, next) => next()) }));
jest.mock('../shared/loggers/AppLogger.js', () => ({ error: jest.fn(), info: jest.fn() }));
jest.mock('../shared/EmailService.js', () => ({
	sent: [],
	fail: false,
	sendPrivateEmail: jest.fn(async function (mail) {
		if (this.fail) {
			return { status: false, errorCode: 'EAUTH' };
		}
		this.sent.push(mail);
		return { status: true };
	}),
}));
jest.mock('../database/models/docsLoginCode.js', () => {
	const rows = [];
	let seq = 0;
	const matches = (row, filter) => Object.entries(filter).every(([k, v]) => String(row[k]) === String(v));
	return {
		rows,
		findOne: jest.fn(async (filter) => rows.find((r) => matches(r, filter)) || null),
		findOneAndUpdate: jest.fn(async (filter, update, opts = {}) => {
			let row = rows.find((r) => matches(r, filter));
			if (!row && opts.upsert) {
				seq += 1;
				row = { _id: `id${seq}`, ...filter };
				rows.push(row);
			}
			if (!row) {
				return null;
			}
			Object.assign(row, update.$set || {});
			for (const [k, by] of Object.entries(update.$inc || {})) {
				row[k] = (row[k] || 0) + by;
			}
			return row;
		}),
		deleteOne: jest.fn(async (filter) => {
			const index = rows.findIndex((r) => matches(r, filter));
			if (index >= 0) {
				rows.splice(index, 1);
			}
			return { deletedCount: index >= 0 ? 1 : 0 };
		}),
	};
});

const {
	COOKIE_NAME,
	getSessionEmail,
	logout,
	requireDocsAuth,
	safeNext,
	sendCode,
	verifyCode,
} = require('./docsAuth.js');
const DocsLoginCode = require('../database/models/docsLoginCode.js');
const emailService = require('../shared/EmailService.js');
const AppLogger = require('../shared/loggers/AppLogger.js');

const makeRes = () => {
	const res = { locals: {}, headers: {}, cookies: {} };
	res.setHeader = jest.fn((k, v) => {
		res.headers[k] = v;
	});
	res.status = jest.fn((code) => {
		res.statusCode = code;
		return res;
	});
	res.render = jest.fn((view, data) => {
		res.view = view;
		res.data = data;
		return res;
	});
	res.redirect = jest.fn((code, url) => {
		res.statusCode = code;
		res.location = url;
		return res;
	});
	res.cookie = jest.fn((name, value, opts) => {
		res.cookies[name] = { value, opts };
	});
	res.clearCookie = jest.fn();
	return res;
};

const makeReq = ({ cookie, body, query, url = '/docs/intent' } = {}) => ({
	headers: cookie ? { cookie } : {},
	body: body || {},
	rawBody: body ? new URLSearchParams(body).toString() : undefined,
	query: query || {},
	originalUrl: url,
	secure: true,
});

const EMAIL = 'dev@payflow.local';
const lastCode = () => /(\d{6})/.exec(emailService.sent.at(-1).text)[1];
const cookieFrom = (res) => `${COOKIE_NAME}=${encodeURIComponent(res.cookies[COOKIE_NAME].value)}`;

const send = async (email = EMAIL) => {
	const res = makeRes();
	await sendCode(makeReq({ body: { email, next: '/docs/refund' } }), res, jest.fn());
	return res;
};
const verify = async (code, email = EMAIL) => {
	const res = makeRes();
	await verifyCode(makeReq({ body: { email, code, next: '/docs/refund' } }), res, jest.fn());
	return res;
};
const wrong = (code) => (code === '000000' ? '111111' : '000000');

describe('docsAuth (email code)', () => {
	const env = { ...process.env };

	beforeEach(() => {
		process.env.ENCRYPT_PASSWORD = 'test-at-rest-key';
		DocsLoginCode.rows.length = 0;
		emailService.sent.length = 0;
		emailService.fail = false;
		AppLogger.error.mockClear();
	});

	afterAll(() => {
		process.env = env;
	});

	it('fails closed with 503 when ENCRYPT_PASSWORD is not set', () => {
		delete process.env.ENCRYPT_PASSWORD;
		const res = makeRes();
		const next = jest.fn();
		requireDocsAuth(makeReq(), res, next);
		expect(next).not.toHaveBeenCalled();
		expect(res.statusCode).toBe(503);
	});

	it('redirects an unauthenticated request to the login page with next', () => {
		const res = makeRes();
		requireDocsAuth(makeReq({ url: '/docs/refund?x=1' }), res, jest.fn());
		expect(res.location).toBe('/docs/login?next=%2Fdocs%2Frefund');
		expect(res.headers['Cache-Control']).toBe('no-store');
	});

	it.each(['someone@gmail.com', 'dev@payflow.local.evil.io', 'dev@sub.payflow.local', 'not-an-email'])(
		'refuses to send a code to %s',
		async (email) => {
			const res = await send(email);
			expect(res.statusCode).toBe(403);
			expect(emailService.sent).toHaveLength(0);
		}
	);

	it('emails a code to the address only, and stores just a hash', async () => {
		const res = await send(' Dev@payflow.local ');
		expect(res.data.step).toBe('code');
		expect(res.data.email).toBe(EMAIL);
		const [mail] = emailService.sent;
		expect(mail.to).toBe(EMAIL);
		expect(mail).not.toHaveProperty('bcc');
		expect(mail.html).toContain(lastCode());
		const [row] = DocsLoginCode.rows;
		expect(row.code_hash).toMatch(/^[a-f0-9]{64}$/);
		expect(JSON.stringify(row)).not.toContain(`"${lastCode()}"`);
	});

	it('signs in with the right code, once', async () => {
		await send();
		const code = lastCode();
		const ok = await verify(code);
		expect(ok.location).toBe('/docs/refund');
		expect(ok.cookies[COOKIE_NAME].opts).toMatchObject({
			httpOnly: true,
			sameSite: 'strict',
			secure: true,
			path: '/docs',
		});

		const pageRes = makeRes();
		const next = jest.fn();
		requireDocsAuth(makeReq({ cookie: cookieFrom(ok) }), pageRes, next);
		expect(next).toHaveBeenCalled();
		expect(pageRes.locals.docsUser).toEqual({ email: EMAIL });

		expect((await verify(code)).statusCode).toBe(401);
	});

	it('rejects an expired code', async () => {
		await send();
		DocsLoginCode.rows[0].expires_at = new Date(Date.now() - 1000);
		expect((await verify(lastCode())).statusCode).toBe(401);
	});

	it('discards the code after 5 wrong guesses', async () => {
		await send();
		const code = lastCode();
		for (let i = 0; i < 5; i++) {
			expect((await verify(wrong(code))).statusCode).toBe(401);
		}
		expect(DocsLoginCode.rows).toHaveLength(0);
		expect((await verify(code)).statusCode).toBe(401);
	});

	it('allows one resend per minute and the new code replaces the old', async () => {
		await send();
		const again = await send();
		expect(again.data.notice).toMatch(/less than a minute/);
		expect(emailService.sent).toHaveLength(1);

		DocsLoginCode.rows[0].sent_at = new Date(Date.now() - 61 * 1000);
		await send();
		expect(emailService.sent).toHaveLength(2);
		const second = lastCode();
		// The old code's hash is gone: only the newest code is stored.
		expect(DocsLoginCode.rows).toHaveLength(1);
		expect(DocsLoginCode.rows[0].sent_at.getTime()).toBeGreaterThan(Date.now() - 5000);
		expect((await verify(second)).statusCode).toBe(303);
	});

	it('reports a mail failure and does not leave a usable code behind', async () => {
		emailService.fail = true;
		const res = await send();
		expect(res.statusCode).toBe(502);
		expect(DocsLoginCode.rows).toHaveLength(0);
	});

	it('keeps the code out of the subject, the page, the logs and the request', async () => {
		const sendRes = makeRes();
		sendRes.locals.__payflowLog = {};
		const sendReq = makeReq({ body: { email: EMAIL } });
		await sendCode(sendReq, sendRes, jest.fn());
		const code = lastCode();
		expect(emailService.sent[0].subject).not.toMatch(/\d{6}/);
		expect(JSON.stringify(sendRes.data)).not.toContain(code);
		expect(sendRes.locals.__payflowLog.skip).toBe(true);
		expect(sendReq.rawBody).toBeUndefined();
		expect(sendRes.headers['Referrer-Policy']).toBe('no-referrer');

		const verifyRes = makeRes();
		verifyRes.locals.__payflowLog = {};
		const verifyReq = makeReq({ body: { email: EMAIL, code } });
		await verifyCode(verifyReq, verifyRes, jest.fn());
		expect(verifyRes.statusCode).toBe(303);
		expect(verifyReq.body).not.toHaveProperty('code');
		expect(verifyReq.rawBody).toBeUndefined();
		expect(verifyRes.locals.__payflowLog.skip).toBe(true);
		expect(verifyRes.location).not.toContain(code);
	});

	it('logs a mail failure with a masked address and no code or SMTP detail', async () => {
		emailService.fail = true;
		await send('sagar.ranpise@payflow.local');
		expect(AppLogger.error).toHaveBeenCalledTimes(1);
		const logged = JSON.stringify(AppLogger.error.mock.calls[0]);
		expect(logged).toContain('s***@payflow.local');
		expect(logged).toContain('EAUTH');
		expect(logged).not.toContain('sagar.ranpise');
		expect(logged).not.toMatch(/\d{6}/);
	});

	it('rejects tampered and expired cookies', async () => {
		await send();
		const ok = await verify(lastCode());
		const [email, expiresAt, sig] = ok.cookies[COOKIE_NAME].value.split('.');
		const forge = (value) => makeReq({ cookie: `${COOKIE_NAME}=${encodeURIComponent(value)}` });
		const other = Buffer.from('boss@payflow.local').toString('base64url');
		expect(getSessionEmail(forge(`${other}.${expiresAt}.${sig}`))).toBeNull();
		expect(getSessionEmail(forge(`${email}.${Number(expiresAt) + 1000}.${sig}`))).toBeNull();
		expect(getSessionEmail(forge(`${email}.1.${sig}`))).toBeNull();
		expect(getSessionEmail(forge(`${email}.${expiresAt}.${sig}`))).toBe(EMAIL);
	});

	it('only redirects back into /docs', () => {
		expect(safeNext('/docs/refund')).toBe('/docs/refund');
		expect(safeNext('https://evil.example')).toBe('/docs');
		expect(safeNext('//evil.example')).toBe('/docs');
		expect(safeNext('/docs/../admin')).toBe('/docs');
		expect(safeNext('/docs/login')).toBe('/docs');
		expect(safeNext(undefined)).toBe('/docs');
	});

	it('clears the cookie on logout', () => {
		const res = makeRes();
		logout(makeReq(), res);
		expect(res.clearCookie).toHaveBeenCalledWith(COOKIE_NAME, expect.objectContaining({ path: '/docs' }));
		expect(res.location).toBe('/docs/login');
	});
});
