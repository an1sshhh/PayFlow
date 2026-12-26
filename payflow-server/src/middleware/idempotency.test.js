const express = require('express');
const request = require('supertest');

const { apiErrorHandler } = require('./errorHandler.js');
const { idempotency, computeRequestHash, IDEMPOTENCY_HEADER } = require('./idempotency.js');
const { useTestDb, clearTestDb } = require('../../tests/helpers');
const config = require('../config.js');
const ApiError = require('../core/ApiError.js');
const { ApiResponse } = require('../core/ApiResponse.js');
const IdempotencyKey = require('../database/models/idempotencyKey.js');
const { buildContext } = require('../shared/utils/context.js');
const { sleep } = require('../shared/utils/sleep.js');
const { ErrorCodes } = require('../types/errorCodes.js');

const { IdempotencyState } = IdempotencyKey;

describe('idempotency middleware', () => {
	useTestDb();

	let executions;
	let closed;
	let conflictCode;
	let app;

	beforeEach(async () => {
		await clearTestDb();
		executions = 0;
		closed = 0;

		app = express();
		app.use(express.json());
		// Stand-in for the auth middleware: the merchant comes from a test header.
		app.use((req, res, next) => {
			const merchantId = req.get('x-test-merchant');
			if (merchantId) {
				req.merchantId = merchantId;
				req.actor = { type: 'api_key', id: 'key_test' };
			}
			next();
		});

		app.post('/payments', idempotency(), async (req, res) => {
			executions++;
			const number = executions;
			res.on('close', () => closed++);
			await sleep(Number(req.query.delayMs || 0));
			return ApiResponse.created(res, {
				_id: `pay_${number}`,
				amount: req.body.amount,
				key: buildContext(req).idempotencyKey,
			});
		});
		app.post('/payments/:id/capture', idempotency(), (req, res) => {
			executions++;
			return ApiResponse.success(res, { _id: req.params.id, status: 'CAPTURED' });
		});
		app.post('/required', idempotency({ required: true }), (req, res) => {
			executions++;
			return ApiResponse.success(res, { done: true });
		});
		app.post('/declined', idempotency(), (req, res, next) => {
			executions++;
			next(ApiError.unprocessableEntity('Card declined', ErrorCodes.AMOUNT_OUT_OF_RANGE));
		});
		app.post('/crash', idempotency(), (req, res, next) => {
			executions++;
			if (executions === 1) return next(new Error('database went away'));
			return ApiResponse.success(res, { attempt: executions });
		});
		app.post('/locked', idempotency(), (req, res, next) => {
			executions++;
			if (executions === 1) return next(ApiError.conflict('Payment is busy', conflictCode));
			return ApiResponse.success(res, { attempt: executions });
		});
		app.use(apiErrorHandler);
	});

	const post = (path, key, body = { amount: 500 }, merchant = 'mer_a') => {
		const req = request(app).post(path).set('x-test-merchant', merchant);
		if (key !== undefined) req.set(IDEMPOTENCY_HEADER, key);
		return req.send(body);
	};

	it('runs the handler once and replays the stored response for the same key and request', async () => {
		const first = await post('/payments', 'key-1');
		expect(first.status).toBe(201);
		expect(first.body.data).toEqual({ id: 'pay_1', amount: 500, key: 'key-1' });
		expect(first.headers['idempotent-replayed']).toBeUndefined();

		const second = await post('/payments', 'key-1');
		expect(second.status).toBe(201);
		expect(second.body).toEqual(first.body);
		expect(second.headers['idempotent-replayed']).toBe('true');

		const third = await post('/payments', 'key-1');
		expect(third.body).toEqual(first.body);
		expect(executions).toBe(1);

		const record = await IdempotencyKey.findOne({ scope: 'mer_a', key: 'key-1' }).lean();
		expect(record).toMatchObject({
			state: IdempotencyState.COMPLETED,
			endpoint: 'POST /payments',
			responseStatus: 201,
			lockToken: null,
		});
		expect(record.expiresAt.getTime() - Date.now()).toBeGreaterThan(config.idempotency.ttlMs - 60000);
	});

	it('treats a body with the same content in a different key order as the same request', async () => {
		const first = await post('/payments', 'key-order', { amount: 500, currency: 'INR', meta: { a: 1, b: 2 } });
		const second = await post('/payments', 'key-order', { meta: { b: 2, a: 1 }, currency: 'INR', amount: 500 });
		expect(second.headers['idempotent-replayed']).toBe('true');
		expect(second.body).toEqual(first.body);
		expect(executions).toBe(1);
	});

	it('rejects the same key with a different body with 422 IDEMPOTENCY_KEY_REUSED', async () => {
		await post('/payments', 'key-2', { amount: 500 });
		const res = await post('/payments', 'key-2', { amount: 501 });

		expect(res.status).toBe(422);
		expect(res.body.error).toMatchObject({
			code: 'IDEMPOTENCY_KEY_REUSED',
			type: 'UNPROCESSABLE_ENTITY',
			details: { originalEndpoint: 'POST /payments' },
		});
		expect(executions).toBe(1);
	});

	it('rejects the same key on a different path with 422', async () => {
		await post('/payments/pay_1/capture', 'key-3', {});
		const res = await post('/payments/pay_2/capture', 'key-3', {});
		expect(res.status).toBe(422);
		expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
		expect(executions).toBe(1);
	});

	it('scopes keys per merchant', async () => {
		const a = await post('/payments', 'shared-key', { amount: 500 }, 'mer_a');
		const b = await post('/payments', 'shared-key', { amount: 999 }, 'mer_b');
		expect(a.status).toBe(201);
		expect(b.status).toBe(201);
		expect(b.headers['idempotent-replayed']).toBeUndefined();
		expect(b.body.data.id).not.toBe(a.body.data.id);
		expect(executions).toBe(2);
	});

	it('answers 409 IDEMPOTENCY_IN_PROGRESS while the first request is still running', async () => {
		const slow = post('/payments?delayMs=600', 'key-4').then((res) => res);
		// Wait until the first request owns the key (its record exists), not for a fixed time.
		for (let i = 0; i < 200 && (await IdempotencyKey.countDocuments({ key: 'key-4' })) === 0; i++) {
			await sleep(5);
		}
		const concurrent = await post('/payments?delayMs=600', 'key-4');

		expect(concurrent.status).toBe(409);
		expect(concurrent.body.error.code).toBe('IDEMPOTENCY_IN_PROGRESS');
		expect(concurrent.headers['retry-after']).toBe('1');

		const first = await slow;
		expect(first.status).toBe(201);
		expect(executions).toBe(1);

		const replay = await post('/payments?delayMs=600', 'key-4');
		expect(replay.headers['idempotent-replayed']).toBe('true');
		expect(replay.body).toEqual(first.body);
		expect(executions).toBe(1);
	});

	it('keeps the key when the client disconnects: 409 while the handler runs, then the replay', async () => {
		const server = app.listen(0);
		const client = new AbortController();
		const aborted = fetch(`http://127.0.0.1:${server.address().port}/payments?delayMs=500`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', 'x-test-merchant': 'mer_a', [IDEMPOTENCY_HEADER]: 'key-gone' },
			body: JSON.stringify({ amount: 500 }),
			signal: client.signal,
		}).catch((error) => error.name);
		for (let i = 0; i < 200 && executions === 0; i++) await sleep(5);
		client.abort();
		expect(await aborted).toBe('AbortError');
		server.close();
		for (let i = 0; i < 200 && closed === 0; i++) await sleep(5);
		expect(closed).toBe(1);

		const during = await post('/payments?delayMs=500', 'key-gone');
		expect(during.status).toBe(409);
		expect(during.body.error.code).toBe('IDEMPOTENCY_IN_PROGRESS');

		const completed = { key: 'key-gone', state: IdempotencyState.COMPLETED };
		for (let i = 0; i < 400 && (await IdempotencyKey.countDocuments(completed)) === 0; i++) await sleep(5);
		const replay = await post('/payments?delayMs=500', 'key-gone');
		expect(replay.status).toBe(201);
		expect(replay.headers['idempotent-replayed']).toBe('true');
		expect(replay.body.data.id).toBe('pay_1');
		expect(executions).toBe(1);
	});

	it('executes exactly once when many identical requests arrive at the same time', async () => {
		const responses = await Promise.all(Array.from({ length: 12 }, () => post('/payments?delayMs=50', 'key-5')));

		const created = responses.filter((res) => res.status === 201);
		const inProgress = responses.filter((res) => res.status === 409);
		expect(executions).toBe(1);
		expect(created.length).toBeGreaterThanOrEqual(1);
		expect(created.length + inProgress.length).toBe(12);
		expect(new Set(created.map((res) => res.body.data.id)).size).toBe(1);
		expect(created.filter((res) => !res.headers['idempotent-replayed'])).toHaveLength(1);
		expect(inProgress.every((res) => res.body.error.code === 'IDEMPOTENCY_IN_PROGRESS')).toBe(true);
		expect(await IdempotencyKey.countDocuments({ scope: 'mer_a', key: 'key-5' })).toBe(1);
	});

	it('stores and replays a business failure (4xx) as well', async () => {
		const first = await post('/declined', 'key-6');
		const second = await post('/declined', 'key-6');
		expect(first.status).toBe(422);
		expect(second.status).toBe(422);
		expect(second.body).toEqual(first.body);
		expect(second.headers['idempotent-replayed']).toBe('true');
		expect(executions).toBe(1);
	});

	it('does not store a 5xx: the retry with the same key executes again', async () => {
		const first = await post('/crash', 'key-7');
		expect(first.status).toBe(500);
		expect(await IdempotencyKey.countDocuments({ key: 'key-7' })).toBe(0);

		const second = await post('/crash', 'key-7');
		expect(second.status).toBe(200);
		expect(second.headers['idempotent-replayed']).toBeUndefined();
		expect(executions).toBe(2);
	});

	it.each([ErrorCodes.RESOURCE_LOCKED, ErrorCodes.IDEMPOTENCY_IN_PROGRESS])('does not store a 409 %s', async (code) => {
		conflictCode = code;
		const first = await post('/locked', 'key-8');
		expect(first.status).toBe(409);
		const second = await post('/locked', 'key-8');
		expect(second.status).toBe(200);
		expect(executions).toBe(2);
	});

	it('takes over a key whose in-progress lock expired (the first request died)', async () => {
		await IdempotencyKey.create({
			scope: 'mer_a',
			key: 'key-9',
			endpoint: 'POST /payments',
			requestHash: computeRequestHash({ method: 'POST', originalUrl: '/payments', body: { amount: 500 } }),
			state: IdempotencyState.IN_PROGRESS,
			lockToken: 'own_dead',
			lockExpiresAt: new Date(Date.now() - 1000),
			expiresAt: new Date(Date.now() + 60000),
		});

		const res = await post('/payments', 'key-9');
		expect(res.status).toBe(201);
		expect(executions).toBe(1);
		const record = await IdempotencyKey.findOne({ key: 'key-9' }).lean();
		expect(record.state).toBe(IdempotencyState.COMPLETED);
	});

	it('lets requests without the header through and never stores them', async () => {
		const first = await post('/payments', undefined);
		const second = await post('/payments', undefined);
		expect(first.body.data.id).toBe('pay_1');
		expect(second.body.data.id).toBe('pay_2');
		expect(first.body.data.key).toBeNull();
		expect(await IdempotencyKey.countDocuments({})).toBe(0);
	});

	it('rejects a missing key with 400 when the route requires one', async () => {
		const res = await post('/required', undefined);
		expect(res.status).toBe(400);
		expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
		expect((await post('/required', 'key-10')).status).toBe(200);
	});

	it('rejects malformed keys with 400 IDEMPOTENCY_KEY_INVALID', async () => {
		for (const key of ['has space', 'x'.repeat(256)]) {
			const res = await post('/payments', key);
			expect(res.status).toBe(400);
			expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_INVALID');
		}
		expect(executions).toBe(0);
	});

	it('rejects an unauthenticated request that carries a key', async () => {
		const res = await request(app).post('/payments').set(IDEMPOTENCY_HEADER, 'key-11').send({ amount: 1 });
		expect(res.status).toBe(401);
		expect(executions).toBe(0);
	});
});
