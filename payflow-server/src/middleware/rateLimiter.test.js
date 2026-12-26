const express = require('express');
const request = require('supertest');

const { apiErrorHandler } = require('./errorHandler.js');
const { createRateLimiter } = require('./rateLimiter.js');
const config = require('../config.js');
const AppLogger = require('../shared/loggers/AppLogger.js');
const { StepStatus } = require('../types/stepStatus.js');

describe('createRateLimiter', () => {
	let warned;

	beforeEach(() => {
		jest.replaceProperty(config.rateLimit, 'enabled', true);
		warned = [];
		jest.spyOn(AppLogger, 'warn').mockImplementation((data, raw) => warned.push({ data, raw }));
	});

	const appWith = (limiter) => {
		const app = express();
		app.use((req, res, next) => {
			req.merchantId = req.get('x-merchant-id');
			next();
		});
		app.use(limiter);
		app.get(['/thing', '/health'], (req, res) => res.json({ ok: true }));
		app.use(apiErrorHandler);
		return app;
	};

	it('answers 429 with the seconds left in the window and logs the path without its query', async () => {
		const app = appWith(createRateLimiter({ max: 1, windowMs: 60000 }));
		const now = Date.now();
		await request(app).get('/thing').expect(200);
		jest.spyOn(Date, 'now').mockReturnValue(now + 45000);
		const res = await request(app).get('/thing?token=179.abc').expect(429);
		expect(res.body.error.code).toBe('RATE_LIMITED');
		expect(Number(res.headers['retry-after'])).toBeGreaterThanOrEqual(15);
		expect(Number(res.headers['retry-after'])).toBeLessThanOrEqual(16);
		expect(warned.map(({ data }) => [data.step, data.apiEndPoint])).toEqual([
			[StepStatus.RATE_LIMIT_EXCEEDED, 'GET /thing'],
		]);
		await request(app).get('/health').expect(200);
	});

	it('counts per merchant with a merchant key, and can leave the RateLimit headers out', async () => {
		const app = appWith(createRateLimiter({ max: 1, keyGenerator: (req) => req.merchantId, rateLimitHeaders: false }));
		const as = (merchantId) => request(app).get('/thing').set('X-Merchant-Id', merchantId);
		const first = await as('mer_a').expect(200);
		expect(first.headers.ratelimit).toBeUndefined();
		await as('mer_b').expect(200);
		const limited = await as('mer_a').expect(429);
		expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
		expect(warned.map(({ data }) => data.merchantId)).toEqual(['mer_a']);
	});
});
