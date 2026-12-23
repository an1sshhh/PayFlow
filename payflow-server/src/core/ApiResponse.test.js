const express = require('express');
const request = require('supertest');

const ApiError = require('./ApiError.js');
const { ApiResponse, buildPayload } = require('./ApiResponse.js');
const { apiErrorHandler, notFoundHandler, normalizeError } = require('../middleware/errorHandler.js');
const AppLogger = require('../shared/loggers/AppLogger.js');
const { fail, ok, page, unwrap, notImplemented } = require('../shared/utils/serviceResult.js');
const { ErrorCodes } = require('../types/errorCodes.js');
const { StepStatus } = require('../types/stepStatus.js');

/** A minimal app: one route per behaviour, finished by the real 404 + error handlers. */
function buildApp(register) {
	const app = express();
	app.use(express.json({ limit: '1kb' }));
	register(app);
	app.use(notFoundHandler);
	app.use(apiErrorHandler);
	return app;
}

describe('ApiError', () => {
	it('carries status, category type, specific code, details and headers', () => {
		const error = ApiError.conflict('Payment is already captured', ErrorCodes.INVALID_PAYMENT_STATE, {
			status: 'CAPTURED',
		});
		expect(error).toBeInstanceOf(Error);
		expect(error).toBeInstanceOf(ApiError);
		expect(error).toMatchObject({
			statusCode: 409,
			type: 'CONFLICT',
			code: 'INVALID_PAYMENT_STATE',
			message: 'Payment is already captured',
			details: { status: 'CAPTURED' },
			headers: null,
		});
		expect(ApiError.isApiError(error)).toBe(true);
		expect(ApiError.isApiError(new Error('x'))).toBe(false);
		expect(ApiError.isApiError(null)).toBe(false);
	});

	it('maps every factory to its HTTP status and default code', () => {
		expect(ApiError.badRequest()).toMatchObject({ statusCode: 400, code: 'BAD_REQUEST' });
		expect(ApiError.validation('bad', { issues: [] })).toMatchObject({ statusCode: 400, code: 'VALIDATION_ERROR' });
		expect(ApiError.unauthorized()).toMatchObject({ statusCode: 401, code: 'UNAUTHENTICATED' });
		expect(ApiError.forbidden()).toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
		expect(ApiError.notFound()).toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });
		expect(ApiError.conflict()).toMatchObject({ statusCode: 409, code: 'CONFLICT' });
		expect(ApiError.unprocessableEntity()).toMatchObject({ statusCode: 422, code: 'UNPROCESSABLE' });
		expect(ApiError.tooManyRequests()).toMatchObject({ statusCode: 429, code: 'RATE_LIMITED' });
		expect(ApiError.internal()).toMatchObject({ statusCode: 500, code: 'INTERNAL_ERROR' });
		expect(ApiError.notImplemented()).toMatchObject({ statusCode: 501, code: 'NOT_IMPLEMENTED' });
		expect(ApiError.badGateway()).toMatchObject({ statusCode: 502, code: 'GATEWAY_ERROR' });
		expect(ApiError.serviceUnavailable()).toMatchObject({ statusCode: 503, code: 'SERVICE_UNAVAILABLE' });
	});

	it('is built from a failed service result', () => {
		const error = ApiError.fromResult(fail(404, 'Payment not found', ErrorCodes.GATEWAY_NOT_FOUND, { id: 'pay_1' }));
		expect(error).toMatchObject({
			statusCode: 404,
			type: 'NOT_FOUND',
			code: 'GATEWAY_NOT_FOUND',
			message: 'Payment not found',
			details: { id: 'pay_1' },
		});
		expect(ApiError.fromResult({})).toMatchObject({ statusCode: 500, code: 'INTERNAL_ERROR' });
	});
});

describe('service results', () => {
	it('unwrap returns data of a success and throws the ApiError of a failure', () => {
		expect(unwrap(ok({ a: 1 }))).toEqual({ a: 1 });
		expect(() => unwrap(fail(409, 'busy', ErrorCodes.RESOURCE_LOCKED))).toThrow(
			expect.objectContaining({ statusCode: 409, code: 'RESOURCE_LOCKED' })
		);
		expect(() => unwrap(undefined)).toThrow(expect.objectContaining({ statusCode: 500 }));
	});

	it('notImplemented throws 501 naming the function', () => {
		expect(() => notImplemented('ledger.postCapture')).toThrow(
			expect.objectContaining({
				statusCode: 501,
				code: 'NOT_IMPLEMENTED',
				details: { function: 'ledger.postCapture' },
			})
		);
	});
});

describe('ApiResponse', () => {
	it('builds the success envelope and exposes _id as id', () => {
		const createdAt = new Date('2026-01-02T03:04:05.000Z');
		const payload = buildPayload(
			true,
			'OK',
			{ _id: 'pay_1', __v: 3, amount: 100, createdAt, nested: [{ _id: 'x' }] },
			null
		);
		// Dates stay Date objects until res.json() serialises them to ISO strings.
		expect(JSON.parse(JSON.stringify(payload))).toEqual({
			status: true,
			message: 'OK',
			data: { id: 'pay_1', amount: 100, createdAt: '2026-01-02T03:04:05.000Z', nested: [{ id: 'x' }] },
			error: null,
		});
	});

	it('sends success, created, accepted, paginated and service results', async () => {
		const pagination = { currentPage: 2, limit: 1, totalPages: 3, totalItems: 3 };
		const app = buildApp((router) => {
			router.get('/ok', (req, res) => ApiResponse.success(res, { _id: 'mer_1' }, 'Fetched'));
			router.post('/created', (req, res) => ApiResponse.created(res, { _id: 'pay_1' }, 'Payment created'));
			router.post('/accepted', (req, res) => ApiResponse.accepted(res, { jobId: 'job_1' }));
			router.get('/page', (req, res) => ApiResponse.paginated(res, [{ _id: 'a' }], pagination));
			router.get('/result', (req, res) => ApiResponse.fromResult(res, page([{ _id: 'b' }], pagination, 'Listed')));
			router.get('/empty', (req, res) => ApiResponse.success(res));
		});

		const okRes = await request(app).get('/ok');
		expect(okRes.status).toBe(200);
		expect(okRes.body).toEqual({ status: true, message: 'Fetched', data: { id: 'mer_1' }, error: null });

		const createdRes = await request(app).post('/created');
		expect(createdRes.status).toBe(201);
		expect(createdRes.body).toEqual({ status: true, message: 'Payment created', data: { id: 'pay_1' }, error: null });

		const acceptedRes = await request(app).post('/accepted');
		expect(acceptedRes.status).toBe(202);
		expect(acceptedRes.body.data).toEqual({ jobId: 'job_1' });

		const pageRes = await request(app).get('/page');
		expect(pageRes.body).toEqual({ status: true, message: 'OK', data: [{ id: 'a' }], error: null, pagination });

		const resultRes = await request(app).get('/result');
		expect(resultRes.body).toEqual({ status: true, message: 'Listed', data: [{ id: 'b' }], error: null, pagination });

		const emptyRes = await request(app).get('/empty');
		expect(emptyRes.body).toEqual({ status: true, message: 'OK', data: null, error: null });
	});
});

describe('apiErrorHandler', () => {
	const app = buildApp((router) => {
		router.get('/api-error', (req, res, next) =>
			next(
				ApiError.unprocessableEntity(
					'Amount exceeds the refundable amount',
					ErrorCodes.REFUND_AMOUNT_EXCEEDS_AVAILABLE,
					{
						available: 100,
					}
				)
			)
		);
		router.get('/thrown', () => {
			throw ApiError.forbidden('Nope');
		});
		router.get('/async-thrown', async () => {
			throw ApiError.notFound('Payment not found', ErrorCodes.GATEWAY_NOT_FOUND);
		});
		router.get('/result-failure', (req, res, next) => {
			try {
				unwrap(fail(409, 'Payment cannot be captured', ErrorCodes.INVALID_PAYMENT_STATE));
			} catch (error) {
				next(error);
			}
		});
		router.get('/headers', (req, res, next) =>
			next(ApiError.tooManyRequests('Slow down', ErrorCodes.RATE_LIMITED, null, { 'Retry-After': '7' }))
		);
		router.get('/crash', () => {
			throw new TypeError('secret internal detail');
		});
		router.get('/duplicate', (req, res, next) =>
			next(Object.assign(new Error('E11000 duplicate key'), { code: 11000 }))
		);
		router.get('/cast', (req, res, next) =>
			next(Object.assign(new Error('Cast failed'), { name: 'CastError', path: 'amount' }))
		);
		router.post('/echo', (req, res) => ApiResponse.success(res, req.body));
		router.get('/not-configured', (req, res, next) =>
			next(
				ApiError.serviceUnavailable('No payment gateway is configured', ErrorCodes.GATEWAY_NOT_CONFIGURED, {
					gateways: { razorpay: 'not configured' },
				})
			)
		);
		router.get('/ledger-fault', (req, res, next) =>
			next(ApiError.internal('The ledger does not balance', ErrorCodes.LEDGER_UNBALANCED))
		);
	});

	it('renders an ApiError as the error envelope', async () => {
		const res = await request(app).get('/api-error');
		expect(res.status).toBe(422);
		expect(res.body).toEqual({
			status: false,
			message: 'Amount exceeds the refundable amount',
			data: null,
			error: { code: 'REFUND_AMOUNT_EXCEEDS_AVAILABLE', type: 'UNPROCESSABLE_ENTITY', details: { available: 100 } },
		});
	});

	it('handles errors thrown synchronously, thrown in async handlers and failed service results', async () => {
		const thrown = await request(app).get('/thrown');
		expect(thrown.status).toBe(403);
		expect(thrown.body.error).toEqual({ code: 'FORBIDDEN', type: 'FORBIDDEN', details: null });

		const asyncThrown = await request(app).get('/async-thrown');
		expect(asyncThrown.status).toBe(404);
		expect(asyncThrown.body.error.code).toBe('GATEWAY_NOT_FOUND');

		const failure = await request(app).get('/result-failure');
		expect(failure.status).toBe(409);
		expect(failure.body.error).toMatchObject({ code: 'INVALID_PAYMENT_STATE', type: 'CONFLICT' });
	});

	it('sets the headers carried by the error', async () => {
		const res = await request(app).get('/headers');
		expect(res.status).toBe(429);
		expect(res.headers['retry-after']).toBe('7');
		expect(res.body.error.type).toBe('TOO_MANY_REQUESTS');
	});

	it('hides unexpected errors behind a generic 500', async () => {
		const res = await request(app).get('/crash');
		expect(res.status).toBe(500);
		expect(res.body.status).toBe(false);
		expect(res.body.message).toBe('Internal Server Error');
		expect(res.body.error).toMatchObject({ code: 'INTERNAL_ERROR', type: 'INTERNAL_SERVER_ERROR' });
	});

	it('answers unknown routes with 404 ROUTE_NOT_FOUND', async () => {
		const res = await request(app).get('/nope?x=1');
		expect(res.status).toBe(404);
		expect(res.body).toEqual({
			status: false,
			message: 'Route GET /nope not found',
			data: null,
			error: { code: 'ROUTE_NOT_FOUND', type: 'NOT_FOUND', details: null },
		});
	});

	it('translates foreign errors: malformed JSON, oversized body, duplicate key, cast error', async () => {
		const malformed = await request(app).post('/echo').set('Content-Type', 'application/json').send('{"a":');
		expect(malformed.status).toBe(400);
		expect(malformed.body.error.code).toBe('BAD_REQUEST');

		const tooLarge = await request(app)
			.post('/echo')
			.send({ blob: 'x'.repeat(5000) });
		expect(tooLarge.status).toBe(413);
		expect(tooLarge.body.error.code).toBe('PAYLOAD_TOO_LARGE');

		const duplicate = await request(app).get('/duplicate');
		expect(duplicate.status).toBe(409);
		expect(duplicate.body.error.code).toBe('CONFLICT');

		const cast = await request(app).get('/cast');
		expect(cast.status).toBe(400);
		expect(cast.body.error).toMatchObject({
			code: 'VALIDATION_ERROR',
			details: { issues: [{ path: 'amount', message: 'invalid value' }] },
		});
	});

	describe('logging', () => {
		let logged;
		beforeEach(() => {
			logged = [];
			for (const level of ['info', 'warn', 'error']) {
				jest.spyOn(AppLogger, level).mockImplementation((data, raw) => logged.push({ level, data, raw }));
			}
		});
		const rejections = () => logged.filter((entry) => entry.data?.statusCode !== undefined);

		it('logs an expected 503 GATEWAY_NOT_CONFIGURED at warn, not as UNHANDLED_ERROR', async () => {
			const res = await request(app).get('/not-configured');
			expect(res.status).toBe(503);
			expect(res.body.error.code).toBe('GATEWAY_NOT_CONFIGURED');
			expect(rejections()).toEqual([
				expect.objectContaining({
					level: 'warn',
					data: expect.objectContaining({ step: StepStatus.REQUEST_REJECTED, statusCode: 503 }),
					raw: expect.objectContaining({ code: 'GATEWAY_NOT_CONFIGURED' }),
				}),
			]);
			expect(logged.some((entry) => entry.data?.step === StepStatus.UNHANDLED_ERROR)).toBe(false);
		});

		it('logs a 4xx ApiError at info as REQUEST_REJECTED', async () => {
			await request(app).get('/api-error');
			expect(rejections()).toEqual([
				expect.objectContaining({
					level: 'info',
					data: expect.objectContaining({ step: StepStatus.REQUEST_REJECTED, statusCode: 422 }),
					raw: expect.objectContaining({ code: 'REFUND_AMOUNT_EXCEEDS_AVAILABLE' }),
				}),
			]);
		});

		it('keeps real faults at error as UNHANDLED_ERROR: a crash and an unexpected 5xx ApiError', async () => {
			await request(app).get('/crash');
			await request(app).get('/ledger-fault');
			expect(rejections()).toEqual([
				expect.objectContaining({
					level: 'error',
					data: expect.objectContaining({ step: StepStatus.UNHANDLED_ERROR, statusCode: 500 }),
					raw: expect.objectContaining({ name: 'TypeError' }),
				}),
				expect.objectContaining({
					level: 'error',
					data: expect.objectContaining({ step: StepStatus.UNHANDLED_ERROR, statusCode: 500 }),
					raw: expect.objectContaining({ code: 'LEDGER_UNBALANCED' }),
				}),
			]);
		});
	});

	it('normalizeError returns null for errors it does not know', () => {
		expect(normalizeError(new Error('unknown'))).toBeNull();
	});
});
