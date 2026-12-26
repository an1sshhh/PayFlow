jest.mock('../shared/loggers/AppLogger.js', () => ({ error: jest.fn(), info: jest.fn() }));

const { createRestrictEndpoints, normalisePath } = require('./restrictEndpoints.js');
const ApiError = require('../core/ApiError.js');
const AppLogger = require('../shared/loggers/AppLogger.js');
const { HttpStatus } = require('../types/enums/httpStatusCode.js');

const ENDPOINTS = ['/test/*', '/api/debug/dump', '/core/tools/*/reset'];

const buildReq = (path, originalUrl = path) => ({
	path,
	originalUrl,
	method: 'GET',
	headers: {},
	ip: '10.0.0.1',
	requestId: 'req-1',
});

// Runs the middleware and returns what it passed to `next` (undefined = allowed).
const run = (middleware, req) => {
	const next = jest.fn();
	middleware(req, {}, next);
	expect(next).toHaveBeenCalledTimes(1);
	return next.mock.calls[0][0];
};

const NOT_FOUND_ERROR = expect.objectContaining({ statusCode: HttpStatus.NOT_FOUND });

describe('restrictEndpoints middleware', () => {
	beforeEach(() => jest.clearAllMocks());

	describe('in a restricted environment (PROD)', () => {
		const middleware = createRestrictEndpoints({
			isRestricted: true,
			endpoints: ENDPOINTS,
			environmentName: 'PROD',
		});

		it.each([
			'/test',
			'/test/',
			'/test/anything/deep',
			'/api/debug/dump',
			'/api/debug/dump/extra',
			'/core/tools/abc/reset',
		])('blocks %s with a 404 and logs it', (path) => {
			const err = run(middleware, buildReq(path));
			expect(err).toBeInstanceOf(ApiError);
			expect(err).toEqual(NOT_FOUND_ERROR);
			expect(AppLogger.error).toHaveBeenCalledTimes(1);
			expect(AppLogger.error.mock.calls[0][0]).toMatchObject({
				step: 'RESTRICTED_ENDPOINT_BLOCKED',
				statusCode: HttpStatus.NOT_FOUND,
			});
		});

		it.each(['/TEST', '/Api/Debug/DUMP', '//test//x', '/api/debug/dump/', '/%74est'])(
			'blocks bypass attempt %s',
			(path) => {
				expect(run(middleware, buildReq(path))).toEqual(NOT_FOUND_ERROR);
			}
		);

		it('ignores the query string', () => {
			expect(run(middleware, buildReq('/api/debug/dump', '/api/debug/dump?x=1'))).toEqual(NOT_FOUND_ERROR);
		});

		it.each(['/testing', '/api/debug/dumpster', '/api/debug', '/api/payment/intent', '/'])(
			'allows unlisted path %s',
			(path) => {
				expect(run(middleware, buildReq(path))).toBeUndefined();
				expect(AppLogger.error).not.toHaveBeenCalled();
			}
		);
	});

	describe('in an unrestricted environment', () => {
		it('allows listed endpoints', () => {
			const middleware = createRestrictEndpoints({ isRestricted: false, endpoints: ENDPOINTS });
			expect(run(middleware, buildReq('/test/x'))).toBeUndefined();
			expect(AppLogger.error).not.toHaveBeenCalled();
		});
	});

	it('is a no-op when the endpoint list is empty', () => {
		const middleware = createRestrictEndpoints({ isRestricted: true, endpoints: [] });
		expect(run(middleware, buildReq('/test'))).toBeUndefined();
	});
});

describe('normalisePath', () => {
	it.each([
		['/A/B/', '/a/b'],
		['//a///b', '/a/b'],
		['a/b', '/a/b'],
		['/', '/'],
		['/%E0%A4%A', '/%e0%a4%a'], // malformed encoding falls back to the raw path
	])('normalises %s to %s', (input, expected) => {
		expect(normalisePath(input)).toBe(expected);
	});
});

describe('config restriction environment', () => {
	const originalEnv = process.env.NODE_ENV;

	afterEach(() => {
		if (originalEnv === undefined) {
			delete process.env.NODE_ENV;
		} else {
			process.env.NODE_ENV = originalEnv;
		}
	});

	const loadConfig = () => {
		let config;
		jest.isolateModules(() => {
			// Keep the local .env from filling in NODE_ENV.
			jest.doMock('dotenv', () => ({ config: jest.fn() }));
			config = require('../config.js');
		});
		return config;
	};

	it.each([
		[undefined, 'PROD', true],
		['', 'PROD', true],
		['  ', 'PROD', true],
		['PROD', 'PROD', true],
		['prod', 'PROD', true],
		['production', 'PRODUCTION', true],
		['PRD', 'PRD', true],
		['SIT', 'SIT', false],
		['uat', 'UAT', false],
		['DEV', 'DEV', false],
		['test', 'TEST', false],
	])('NODE_ENV=%p resolves to %s (restricted: %s)', (value, expectedName, expectedRestricted) => {
		if (value === undefined) {
			delete process.env.NODE_ENV;
		} else {
			process.env.NODE_ENV = value;
		}
		const config = loadConfig();
		expect(config.restrictionEnvironment).toBe(expectedName);
		expect(config.isRestrictedEnvironment).toBe(expectedRestricted);
	});

	it('does not change the DB environment fallback (SIT) when NODE_ENV is missing', () => {
		delete process.env.NODE_ENV;
		expect(loadConfig().environment).toBe('SIT');
	});
});
