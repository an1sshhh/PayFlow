jest.mock('../shared/loggers/AppLogger.js', () => ({ info: jest.fn(), error: jest.fn() }));
jest.mock('../shared/utils/timezone.js', () => ({ getTimezoneAdjustedTime: jest.fn() }));
jest.mock('../shared/utils', () => ({
	formatTimestamp: () => 'ts',
	isEndpointEnabled: jest.fn(() => true),
	logWithEnrichment: jest.fn(),
	getStep: (endpoint, type) => `STEP_${type}`,
	// the real helpers, so these tests cover the cleanup and the masking and not a stand-in for them
	omitServerAttachedFields: (message) =>
		jest.requireActual('../shared/utils/logger.js').omitServerAttachedFields(message),
	requestHeadersForLog: jest.fn((req) => jest.requireActual('../shared/utils/logger.js').requestHeadersForLog(req)),
	responseHeadersForLog: jest.fn((res) => jest.requireActual('../shared/utils/logger.js').responseHeadersForLog(res)),
}));

const { centralizedLogger } = require('./logger.js');
const {
	isEndpointEnabled,
	logWithEnrichment,
	requestHeadersForLog,
	responseHeadersForLog,
} = require('../shared/utils');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const buildReq = (query = {}) => ({
	query,
	method: 'POST',
	body: { orderId: 'o1' },
	params: {},
	headers: { 'user-agent': 'jest' },
	rawHeaders: [
		'mid',
		'863b74a3ad88434a6a1b',
		'password',
		'63b74a3ad88434a6a1b0826c7',
		'Content-Type',
		'application/json',
	],
	socket: { remoteAddress: '127.0.0.1' },
	originalUrl: '/core/capture/o1',
});

// What Node has written once the response is out: Express adds Content-Length and ETag in send(),
// Node adds Date, Connection and Keep-Alive.
const WIRE_HEADERS =
	'HTTP/1.1 200 OK\r\nRateLimit-Policy: 200;w=1\r\nContent-Type: application/json; charset=utf-8\r\n' +
	'Content-Length: 198\r\nETag: W/"c6-xtx"\r\nDate: Mon, 26 Oct 2026 10:07:46 GMT\r\n' +
	'Connection: keep-alive\r\nKeep-Alive: timeout=5\r\n\r\n';

const buildRes = () => {
	const res = { locals: {}, statusCode: 200, _header: WIRE_HEADERS };
	res.send = jest.fn((body) => body);
	res.redirect = jest.fn();
	return res;
};

beforeEach(() => {
	jest.clearAllMocks();
	isEndpointEnabled.mockReturnValue(true);
});

describe('centralizedLogger — reqId', () => {
	it('keeps a plain caller-supplied reqId', () => {
		const req = buildReq({ reqId: 'abc-123_XYZ' });
		centralizedLogger(req, buildRes(), jest.fn());
		expect(req.requestId).toBe('abc-123_XYZ');
	});

	it.each([
		['brackets', 'a]b[c'],
		['a newline', 'abc\n[2026-01-01][INFO]'],
		['a space', 'abc def'],
		['too long', 'a'.repeat(65)],
		['an array', ['a', 'b']],
		['empty', ''],
	])('replaces a reqId containing %s with a generated one', (_label, reqId) => {
		const req = buildReq({ reqId });
		centralizedLogger(req, buildRes(), jest.fn());
		expect(req.requestId).toMatch(UUID);
	});

	it('generates a reqId when none is supplied, even for endpoints that are not logged', () => {
		isEndpointEnabled.mockReturnValue(false);
		const req = buildReq();
		const next = jest.fn();

		centralizedLogger(req, buildRes(), next);

		expect(req.requestId).toMatch(UUID);
		expect(next).toHaveBeenCalled();
	});
});

describe('centralizedLogger — response body', () => {
	const sendAndGetLoggedRes = (res, body) => {
		res.send(body);
		return logWithEnrichment.mock.calls[0][0].res;
	};

	it('logs a rendered HTML page as its size, not its content', () => {
		const res = buildRes();
		centralizedLogger(buildReq(), res, jest.fn());
		const html = `<!DOCTYPE html><html><body>${'x'.repeat(5000)}</body></html>`;

		const logged = sendAndGetLoggedRes(res, html);

		expect(logged.rawMessage).toEqual({ contentType: 'text/html', bytes: Buffer.byteLength(html) });
	});

	it('logs a JSON body as sent', () => {
		const res = buildRes();
		centralizedLogger(buildReq(), res, jest.fn());
		const json = JSON.stringify({ success: true });

		expect(sendAndGetLoggedRes(res, json).rawMessage).toBe(json);
	});

	it('prefers the raw message the controller attached', () => {
		const res = buildRes();
		centralizedLogger(buildReq(), res, jest.fn());
		res.locals.__payflowLog.req.rawMessageForRes = { success: true };

		expect(sendAndGetLoggedRes(res, '<html></html>').rawMessage).toEqual({ success: true });
	});
});

describe('centralizedLogger — request body', () => {
	// validateMerchant attaches the merchant record to req.body after this middleware has run
	const attachMerchant = (req) => {
		req.body.merchant = {
			id: 'id-1',
			name: 'Test Merchant',
			mid: 'mid-863b',
			hash_secret: 'secret',
			acquirers: [{ identifier: 'UL SL', credential: { API_KEY: 'k', 'terminal id': 'tid-1' } }],
		};
	};

	const sendAndGetLoggedReq = (req, res) => {
		res.send('{}');
		return logWithEnrichment.mock.calls[0][0].req;
	};

	it('logs the body the client sent, without the merchant record middleware attached later', () => {
		const req = buildReq();
		const res = buildRes();
		centralizedLogger(req, res, jest.fn());
		attachMerchant(req);

		const logged = sendAndGetLoggedReq(req, res);

		expect(logged.rawMessage).toEqual({ body: { orderId: 'o1' } });
		expect(JSON.stringify(logged)).not.toContain('secret');
		expect(JSON.stringify(logged)).not.toContain('tid-1');
	});

	it('keeps the merchant identity in the structured merchantId slot', () => {
		const req = buildReq();
		const res = buildRes();
		centralizedLogger(req, res, jest.fn());
		attachMerchant(req);

		expect(sendAndGetLoggedReq(req, res).merchantId).toBe('mid-863b');
	});

	it('does not overwrite a merchantId that order enrichment already set', () => {
		const req = buildReq();
		const res = buildRes();
		centralizedLogger(req, res, jest.fn());
		attachMerchant(req);
		res.locals.__payflowLog.req.merchantId = 'from-order';

		expect(sendAndGetLoggedReq(req, res).merchantId).toBe('from-order');
	});

	it.each([
		['the body itself', (req) => req.body],
		['a { body } wrapper', (req) => ({ body: req.body, orderId: 'o1' })],
		['a { reqData } wrapper', (req) => ({ reqData: req.body })],
	])('also cleans a body a controller passed to enrichLogWithOrder as %s', (_label, wrap) => {
		const req = buildReq();
		const res = buildRes();
		centralizedLogger(req, res, jest.fn());
		attachMerchant(req);
		res.locals.__payflowLog.req.rawMessage = wrap(req);

		const logged = sendAndGetLoggedReq(req, res);

		expect(JSON.stringify(logged.rawMessage)).not.toContain('secret');
		expect(JSON.stringify(logged.rawMessage)).toContain('o1');
	});

	it('does not touch req.body itself', () => {
		const req = buildReq();
		const res = buildRes();
		centralizedLogger(req, res, jest.fn());
		attachMerchant(req);

		res.send('{}');

		expect(req.body.merchant.hash_secret).toBe('secret');
	});

	it('cleans the request line of a redirect too', () => {
		const req = buildReq();
		const res = buildRes();
		centralizedLogger(req, res, jest.fn());
		attachMerchant(req);

		res.redirect(302, 'https://merchant.test/done');

		expect(JSON.stringify(logWithEnrichment.mock.calls[0][0].req)).not.toContain('secret');
	});
});

describe('centralizedLogger — headers', () => {
	const logged = () => logWithEnrichment.mock.calls[0][0];

	it('logs every request header with the method, and masks the credential header completely', () => {
		const req = buildReq();
		const res = buildRes();
		centralizedLogger(req, res, jest.fn());

		res.send('{}');

		expect(logged().req.extraData).toEqual({
			method: 'POST',
			headers: { mid: '863b74a3ad88434a6a1b', password: '********', 'Content-Type': 'application/json' },
		});
		expect(JSON.stringify(logged().req)).not.toContain('63b74a3ad88434a6a1b0826c7');
	});

	it('logs the response headers as written to the wire, not the request headers', () => {
		const req = buildReq();
		const res = buildRes();
		centralizedLogger(req, res, jest.fn());

		res.send('{}');

		expect(logged().res.extraData).toEqual({
			headers: {
				'RateLimit-Policy': '200;w=1',
				'Content-Type': 'application/json; charset=utf-8',
				'Content-Length': '198',
				ETag: 'W/"c6-xtx"',
				Date: 'Mon, 26 Oct 2026 10:07:46 GMT',
				Connection: 'keep-alive',
				'Keep-Alive': 'timeout=5',
			},
		});
	});

	it('reads the response headers only after the response was sent', () => {
		const req = buildReq();
		const res = buildRes();
		res._header = undefined; // nothing written yet
		res.send = jest.fn((body) => {
			res._header = WIRE_HEADERS;
			return body;
		});
		centralizedLogger(req, res, jest.fn());

		res.send('{}');

		expect(logged().res.extraData.headers['Content-Length']).toBe('198');
	});

	it('logs the redirect target and response headers on a redirect, without repeating the headers in the message', () => {
		const req = buildReq();
		const res = buildRes();
		centralizedLogger(req, res, jest.fn());

		res.redirect(302, 'https://merchant.test/done');

		const { extraData, rawMessage } = logged().res;
		expect(extraData).toMatchObject({ statusCode: 302, redirectUrl: 'https://merchant.test/done' });
		expect(extraData.headers['Content-Type']).toBe('application/json; charset=utf-8');
		expect(rawMessage).toMatchObject({ message: 'Redirecting to https://merchant.test/done', statusCode: 302 });
		expect(rawMessage.headers).toBeUndefined();
	});
});

describe('centralizedLogger — logging safety', () => {
	it('logs a response once even when send() is re-entered for an object body', () => {
		const req = buildReq();
		const res = buildRes();
		const inner = res.send;
		// Express: send(object) -> json() -> send(string)
		res.send = jest.fn(function (body) {
			return typeof body === 'object' ? res.send(JSON.stringify(body)) : inner(body);
		});
		centralizedLogger(req, res, jest.fn());

		res.send({ ok: true });

		expect(logWithEnrichment).toHaveBeenCalledTimes(1);
	});

	it('still sends the response when logging itself fails', () => {
		const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
		logWithEnrichment.mockImplementationOnce(() => {
			throw new Error('disk full');
		});
		const res = buildRes();
		centralizedLogger(buildReq(), res, jest.fn());

		expect(res.send('{"ok":true}')).toBe('{"ok":true}');
		expect(errorSpy).toHaveBeenCalledWith('centralizedLogger: failed to log the response:', 'disk full');
		errorSpy.mockRestore();
	});

	it('logs and rethrows when the underlying send throws', () => {
		const res = buildRes();
		res.send = jest.fn(() => {
			throw new Error('ERR_HTTP_HEADERS_SENT');
		});
		centralizedLogger(buildReq(), res, jest.fn());

		expect(() => res.send('{}')).toThrow('ERR_HTTP_HEADERS_SENT');
		expect(logWithEnrichment).toHaveBeenCalledTimes(1);
	});

	it('writes nothing when the controller suppressed logging', () => {
		const res = buildRes();
		centralizedLogger(buildReq(), res, jest.fn());
		res.locals.__payflowLog.skip = true;

		res.send('{}');
		res.redirect(302, 'https://merchant.test/done');

		expect(logWithEnrichment).not.toHaveBeenCalled();
	});
});

describe('centralizedLogger — a logging fault never reaches the request', () => {
	let errorSpy;
	beforeEach(() => {
		errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
	});
	afterEach(() => errorSpy.mockRestore());

	it('lets the request through when reading the request headers fails', () => {
		requestHeadersForLog.mockImplementationOnce(() => {
			throw new Error('boom');
		});
		const next = jest.fn();
		const res = buildRes();

		expect(() => centralizedLogger(buildReq(), res, next)).not.toThrow();
		expect(next).toHaveBeenCalledTimes(1);

		res.send('{}');
		expect(logWithEnrichment.mock.calls[0][0].req.extraData.headers).toEqual({});
	});

	it('still sends the response when reading the response headers fails; only the log is lost', () => {
		responseHeadersForLog.mockImplementationOnce(() => {
			throw new Error('boom');
		});
		const res = buildRes();
		centralizedLogger(buildReq(), res, jest.fn());

		expect(res.send('{"ok":true}')).toBe('{"ok":true}');
		expect(logWithEnrichment).not.toHaveBeenCalled();
	});

	it('still sends the response when the log state has gone missing', () => {
		const res = buildRes();
		centralizedLogger(buildReq(), res, jest.fn());
		delete res.locals.__payflowLog;

		expect(res.send('{"ok":true}')).toBe('{"ok":true}');
	});

	it('still redirects when writing the log fails', () => {
		logWithEnrichment.mockImplementationOnce(() => {
			throw new Error('disk full');
		});
		const res = buildRes();
		const underlyingRedirect = res.redirect;
		centralizedLogger(buildReq(), res, jest.fn());

		expect(() => res.redirect(302, 'https://merchant.test/done')).not.toThrow();
		expect(underlyingRedirect).toHaveBeenCalledWith(302, 'https://merchant.test/done');
	});

	it('hands the response to Node before it logs', () => {
		const order = [];
		const res = buildRes();
		res.send = jest.fn((body) => {
			order.push('sent');
			return body;
		});
		logWithEnrichment.mockImplementationOnce(() => order.push('logged'));
		centralizedLogger(buildReq(), res, jest.fn());

		res.send('{}');

		expect(order).toEqual(['sent', 'logged']);
	});
});
