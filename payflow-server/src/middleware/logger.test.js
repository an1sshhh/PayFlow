const express = require('express');
const request = require('supertest');

const { apiErrorHandler } = require('./errorHandler.js');
const { assignRequestId, centralizedLogger } = require('./logger.js');
const ApiError = require('../core/ApiError.js');
const AppLogger = require('../shared/loggers/AppLogger.js');
const { ErrorCodes } = require('../types/errorCodes.js');
const { StepStatus } = require('../types/stepStatus.js');

/**
 * The RESPONSE_SENT line of centralizedLogger: its level must agree with the error handler. An
 * expected 5xx (503 GATEWAY_NOT_CONFIGURED: Razorpay keys not set) is an operator task, not a
 * fault, so it is not written at error; real faults still are.
 */
describe('centralizedLogger RESPONSE_SENT level', () => {
	let app;
	let logged;

	beforeAll(() => {
		app = express();
		app.use(assignRequestId);
		app.use(centralizedLogger);
		app.get('/not-configured', (req, res, next) =>
			next(ApiError.serviceUnavailable('No payment gateway is configured', ErrorCodes.GATEWAY_NOT_CONFIGURED))
		);
		app.get('/unavailable', (req, res, next) => next(ApiError.serviceUnavailable('Database unavailable')));
		app.get('/crash', () => {
			throw new TypeError('boom');
		});
		app.get('/rejected', (req, res, next) => next(ApiError.badRequest('Bad input')));
		app.use(apiErrorHandler);
	});

	beforeEach(() => {
		logged = [];
		for (const level of ['info', 'warn', 'error']) {
			jest.spyOn(AppLogger, level).mockImplementation((data, raw) => logged.push({ level, data, raw }));
		}
	});

	const responseSentLevel = () => logged.find((entry) => entry.data?.step === StepStatus.RESPONSE_SENT)?.level;

	it('an expected 503 GATEWAY_NOT_CONFIGURED is logged at warn, with no error line at all', async () => {
		const res = await request(app).get('/not-configured');
		expect(res.status).toBe(503);
		expect(responseSentLevel()).toBe('warn');
		expect(logged.filter((entry) => entry.level === 'error')).toEqual([]);
	});

	it('any other 5xx stays at error', async () => {
		await request(app).get('/crash');
		expect(responseSentLevel()).toBe('error');
		logged.length = 0;
		await request(app).get('/unavailable');
		expect(responseSentLevel()).toBe('error');
	});

	it('a 4xx is logged at warn', async () => {
		await request(app).get('/rejected');
		expect(responseSentLevel()).toBe('warn');
	});

	it('both lines carry the request id of the response; an unsafe caller id is replaced', async () => {
		const res = await request(app).get('/rejected').set('X-Request-Id', 'bad][id');
		expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
		const steps = [StepStatus.REQUEST_RECEIVED, StepStatus.RESPONSE_SENT];
		const lines = logged.filter((entry) => steps.includes(entry.data.step));
		expect(lines.map((entry) => entry.data.reqId)).toEqual(Array(2).fill(res.headers['x-request-id']));
	});
});
