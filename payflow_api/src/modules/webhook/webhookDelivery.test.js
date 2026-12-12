const http = require('http');

const deliveryWorker = require('./deliveryWorker.js');
const webhookService = require('./service.js');
const { computeRetryDelayMs } = require('./signature.js');
const { useTestDb, clearTestDb, createMerchantWithTeam, asUser } = require('../../../tests/helpers/index.js');
const config = require('../../config.js');
const webhookDBO = require('../../database/dbo/webhookDBO.js');
const { withTransaction } = require('../../database/index.js');
const Job = require('../../database/models/job.js');
const WebhookDelivery = require('../../database/models/webhookDelivery.js');
const WebhookEndpoint = require('../../database/models/webhookEndpoint.js');
const { queue } = require('../../shared/queue/index.js');
const { sleep } = require('../../shared/utils/sleep.js');
const { JobNames } = require('../../types/jobNames.js');

// Loading the app registers the job handlers (src/shared/queue/RegisterJobs.js).
require('../../app.js');

const BASE = '/core/webhooks';
const RUN = Object.freeze({ names: [JobNames.WEBHOOK_DELIVER] });

/**
 * A real HTTP receiver on 127.0.0.1:<random port>. `respond(request, n)` decides the answer of the
 * n-th request (1-based): `{ status, body }`, or `'hang'` to never answer.
 */
async function startReceiver(respond = () => ({ status: 200, body: 'ok' })) {
	const requests = [];
	const server = http.createServer((req, res) => {
		const chunks = [];
		req.on('data', (chunk) => chunks.push(chunk));
		req.on('end', () => {
			const request = { headers: req.headers, rawBody: Buffer.concat(chunks).toString('utf8'), at: Date.now() };
			requests.push(request);
			const answer = respond(request, requests.length);
			if (answer === 'hang') return;
			res.writeHead(answer.status, { 'Content-Type': 'text/plain' });
			res.end(answer.body ?? '');
		});
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	const { port } = server.address();
	return {
		url: `http://127.0.0.1:${port}/hooks`,
		requests,
		close: () =>
			new Promise((resolve) => {
				server.closeAllConnections();
				server.close(() => resolve());
			}),
	};
}

/** Runs delivery jobs, waiting for retry delays, until the delivery is final (or `maxRounds`). */
async function deliverUntilFinal(deliveryId, maxRounds = 20) {
	for (let round = 0; round < maxRounds; round++) {
		await queue.runUntilIdle(RUN);
		const delivery = await WebhookDelivery.findById(deliveryId).lean();
		if (['SUCCEEDED', 'FAILED'].includes(delivery.status)) return delivery;
		const waitMs = delivery.nextAttemptAt ? new Date(delivery.nextAttemptAt).getTime() - Date.now() : 0;
		await sleep(Math.max(5, waitMs + 5));
	}
	throw new Error(`delivery ${deliveryId} did not finish`);
}

describe('webhook delivery engine', () => {
	useTestDb();
	let team;
	let otherTeam;
	let receiver;

	beforeEach(async () => {
		await clearTestDb();
		[team, otherTeam] = await Promise.all([createMerchantWithTeam(), createMerchantWithTeam()]);
	});

	afterEach(async () => {
		if (receiver) await receiver.close();
		receiver = null;
	});

	/** Creates an endpoint through the API (so the secret is generated server-side). */
	async function createEndpoint(url, events = ['*'], owner = team.owner) {
		const res = await asUser(owner).post(`${BASE}/endpoints`).send({ url, events });
		expect(res.status).toBe(201);
		return res.body.data;
	}

	const paymentEvent = (overrides = {}) => ({
		merchantId: team.merchant._id,
		type: 'payment.captured',
		data: { payment: { _id: 'pay_test000000000000000001', status: 'CAPTURED', amount: 500000, currency: 'INR' } },
		paymentId: 'pay_test000000000000000001',
		...overrides,
	});

	describe('dispatchEvent', () => {
		it('stores one delivery per subscribed, enabled endpoint and enqueues its job', async () => {
			receiver = await startReceiver();
			const all = await createEndpoint(receiver.url, ['*']);
			const captured = await createEndpoint(receiver.url, ['payment.captured']);
			await createEndpoint(receiver.url, ['refund.processed']);
			const disabled = await createEndpoint(receiver.url, ['*']);
			await WebhookEndpoint.updateOne({ _id: disabled.id }, { $set: { status: 'DISABLED' } });
			await createEndpoint(receiver.url, ['*'], otherTeam.owner);

			const result = await webhookService.dispatchEvent(paymentEvent());

			expect(result.success).toBe(true);
			expect(result.data.eventId).toMatch(/^evt_/);
			expect(result.data.deliveryIds).toHaveLength(2);
			const deliveries = await WebhookDelivery.find({ eventId: result.data.eventId }).lean();
			expect(deliveries.map((delivery) => delivery.endpointId).sort()).toEqual([all.id, captured.id].sort());
			for (const delivery of deliveries) {
				expect(delivery).toMatchObject({
					merchantId: team.merchant._id,
					status: 'PENDING',
					attemptCount: 0,
					maxAttempts: config.webhooks.maxAttempts,
					paymentId: 'pay_test000000000000000001',
					isReplay: false,
				});
				expect(delivery.payload).toMatchObject({
					id: result.data.eventId,
					type: 'payment.captured',
					apiVersion: '2026-01',
					merchantId: team.merchant._id,
					data: { payment: { id: 'pay_test000000000000000001', amount: 500000 } },
				});
				expect(delivery.payload.data.payment).not.toHaveProperty('_id');
				const job = await Job.findById(delivery.jobId).lean();
				expect(job).toMatchObject({
					name: JobNames.WEBHOOK_DELIVER,
					payload: { deliveryId: delivery._id },
					dedupeKey: `webhook.deliver:${delivery._id}:1`,
				});
			}
		});

		it('is not a failure when no endpoint is subscribed', async () => {
			const result = await webhookService.dispatchEvent(paymentEvent());
			expect(result).toMatchObject({ success: true, data: { deliveryIds: [] } });
			expect(await Job.countDocuments({})).toBe(0);
		});

		it('rejects a malformed input', async () => {
			expect((await webhookService.dispatchEvent(paymentEvent({ type: 'payment.exploded' }))).statusCode).toBe(400);
			expect((await webhookService.dispatchEvent(paymentEvent({ merchantId: '' }))).statusCode).toBe(400);
		});

		it('writes deliveries and jobs only if the caller transaction commits (outbox)', async () => {
			await createEndpoint('http://127.0.0.1:9/hooks');

			await expect(
				withTransaction(async (session) => {
					const result = await webhookService.dispatchEvent(paymentEvent({ eventId: 'evt_rolledback0001' }), {
						session,
					});
					expect(result.data.deliveryIds).toHaveLength(1);
					throw new Error('state change failed');
				})
			).rejects.toThrow('state change failed');
			expect(await WebhookDelivery.countDocuments({})).toBe(0);
			expect(await Job.countDocuments({})).toBe(0);

			await withTransaction((session) =>
				webhookService.dispatchEvent(paymentEvent({ eventId: 'evt_committed00001' }), { session })
			);
			expect(await WebhookDelivery.countDocuments({ eventId: 'evt_committed00001' })).toBe(1);
			expect(await Job.countDocuments({})).toBe(1);
		});

		it('creates one delivery per endpoint for the same event, also when dispatched concurrently', async () => {
			const first = await createEndpoint('http://127.0.0.1:9/a');
			const second = await createEndpoint('http://127.0.0.1:9/b');
			const input = paymentEvent({ eventId: 'evt_duplicate000001' });

			const results = await Promise.all(Array.from({ length: 8 }, () => webhookService.dispatchEvent(input)));
			expect(results.every((result) => result.success)).toBe(true);
			const createdIds = results.flatMap((result) => result.data.deliveryIds);
			expect(createdIds).toHaveLength(2);

			const again = await webhookService.dispatchEvent(input);
			expect(again.data.deliveryIds).toEqual([]);

			const inTransaction = await withTransaction((session) => webhookService.dispatchEvent(input, { session }));
			expect(inTransaction.data.deliveryIds).toEqual([]);

			const deliveries = await WebhookDelivery.find({ eventId: 'evt_duplicate000001' }).lean();
			expect(deliveries.map((delivery) => delivery.endpointId).sort()).toEqual([first.id, second.id].sort());
			expect(await Job.countDocuments({ name: JobNames.WEBHOOK_DELIVER })).toBe(2);
		});

		it('delivers the same event to an endpoint added later when it is dispatched again', async () => {
			await createEndpoint('http://127.0.0.1:9/a');
			const input = paymentEvent({ eventId: 'evt_lateendpoint001' });
			await webhookService.dispatchEvent(input);
			const late = await createEndpoint('http://127.0.0.1:9/b');

			const result = await webhookService.dispatchEvent(input);
			expect(result.data.deliveryIds).toHaveLength(1);
			const delivery = await WebhookDelivery.findById(result.data.deliveryIds[0]).lean();
			expect(delivery.endpointId).toBe(late.id);
		});
	});

	describe('webhook.deliver worker', () => {
		it('POSTs the signed envelope; the receiver verifies the signature with the exported helper', async () => {
			let verification = null;
			let endpointSecret = null;
			receiver = await startReceiver((request) => {
				verification = webhookService.verifySignature(
					endpointSecret,
					request.rawBody,
					request.headers['x-payflow-signature']
				);
				return { status: 200, body: JSON.stringify({ ok: true }) };
			});
			const endpoint = await createEndpoint(receiver.url);
			endpointSecret = endpoint.secret;
			const { data } = await webhookService.dispatchEvent(paymentEvent());

			const delivery = await deliverUntilFinal(data.deliveryIds[0]);

			expect(receiver.requests).toHaveLength(1);
			const [request] = receiver.requests;
			expect(verification).toEqual({ valid: true, reason: null, timestampSec: expect.any(Number) });
			expect(request.headers).toMatchObject({
				'content-type': 'application/json',
				'user-agent': 'PayFlow-Webhooks/1.0',
				'x-payflow-event-id': data.eventId,
				'x-payflow-event-type': 'payment.captured',
				'x-payflow-delivery-id': delivery._id,
				'x-payflow-attempt': '1',
			});
			expect(request.headers['x-payflow-signature']).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
			expect(JSON.parse(request.rawBody)).toEqual(delivery.payload);

			// A tampered body or the wrong secret does not verify.
			const header = request.headers['x-payflow-signature'];
			expect(webhookService.verifySignature(endpointSecret, `${request.rawBody} `, header).valid).toBe(false);
			expect(webhookService.verifySignature('whsec_wrong', request.rawBody, header).reason).toBe('SIGNATURE_MISMATCH');

			expect(delivery).toMatchObject({ status: 'SUCCEEDED', attemptCount: 1, lastStatusCode: 200, lastError: null });
			expect(delivery.deliveredAt).toBeTruthy();
			expect(delivery.attempts).toHaveLength(1);
			expect(delivery.attempts[0]).toMatchObject({
				attempt: 1,
				statusCode: 200,
				success: true,
				error: null,
				responseBody: '{"ok":true}',
			});
			expect(delivery.attempts[0].durationMs).toBeGreaterThanOrEqual(0);

			const storedEndpoint = await WebhookEndpoint.findById(endpoint.id).lean();
			expect(storedEndpoint).toMatchObject({ consecutiveFailures: 0 });
			expect(storedEndpoint.lastSuccessAt).toBeTruthy();
			expect(storedEndpoint.lastDeliveryAt).toBeTruthy();
		});

		it('retries a failing receiver with growing delays and succeeds on attempt 4', async () => {
			receiver = await startReceiver((request, n) =>
				n <= 3 ? { status: 503, body: `down ${n}` } : { status: 204, body: '' }
			);
			const endpoint = await createEndpoint(receiver.url);
			const { data } = await webhookService.dispatchEvent(paymentEvent());
			const deliveryId = data.deliveryIds[0];

			// One attempt at a time, exactly as the queue would run them: the job the delivery waits
			// for, once its runAt is due. (runUntilIdle could run two attempts in one call when the
			// next one falls due meanwhile, which would hide the schedule of the first.)
			const schedule = [];
			for (let round = 0; round < 10; round++) {
				const before = await WebhookDelivery.findById(deliveryId).lean();
				if (before.status === 'SUCCEEDED') break;
				const job = await Job.findById(before.jobId).lean();
				await sleep(Math.max(0, new Date(job.runAt).getTime() - Date.now() + 2));
				await deliveryWorker.handleDeliveryJob({ deliveryId }, { jobId: job._id, attempt: 1 });

				const current = await WebhookDelivery.findById(deliveryId).lean();
				if (current.status === 'SUCCEEDED') break;
				expect(current.status).toBe('RETRYING');
				const last = current.attempts[current.attempts.length - 1];
				const finishedAt = new Date(last.startedAt).getTime() + last.durationMs;
				const delay = new Date(current.nextAttemptAt).getTime() - finishedAt;
				schedule.push(delay);
				// The job of the next attempt is held back by (at least) that delay.
				const nextJob = await Job.findById(current.jobId).lean();
				expect(nextJob.dedupeKey).toBe(`webhook.deliver:${deliveryId}:${current.attemptCount + 1}`);
				expect(new Date(nextJob.runAt).getTime()).toBeGreaterThanOrEqual(finishedAt + delay - 5);
			}

			const delivery = await WebhookDelivery.findById(deliveryId).lean();
			expect(delivery.status).toBe('SUCCEEDED');
			expect(delivery.attemptCount).toBe(4);
			expect(delivery.attempts.map((attempt) => [attempt.attempt, attempt.statusCode, attempt.success])).toEqual([
				[1, 503, false],
				[2, 503, false],
				[3, 503, false],
				[4, 204, true],
			]);
			expect(delivery.attempts[0]).toMatchObject({ error: 'HTTP 503', responseBody: 'down 1' });
			expect(receiver.requests.map((request) => request.headers['x-payflow-attempt'])).toEqual(['1', '2', '3', '4']);
			// Every attempt carries the same event id (the receiver's dedupe key).
			expect(new Set(receiver.requests.map((request) => request.headers['x-payflow-event-id'])).size).toBe(1);

			// delay(n) = retryBaseMs * 2^(n-1) +- 20 %: strictly growing.
			const base = config.webhooks.retryBaseMs;
			expect(schedule).toHaveLength(3);
			schedule.forEach((delay, index) => {
				const nominal = base * 2 ** index;
				expect(delay).toBeGreaterThanOrEqual(Math.floor(nominal * 0.8) - 1);
				expect(delay).toBeLessThanOrEqual(Math.ceil(nominal * 1.2) + 1);
			});
			expect(schedule[1]).toBeGreaterThan(schedule[0]);
			expect(schedule[2]).toBeGreaterThan(schedule[1]);
			// The receiver saw the attempts spaced by at least the scheduled delays.
			for (let index = 1; index < receiver.requests.length; index++) {
				const gap = receiver.requests[index].at - receiver.requests[index - 1].at;
				expect(gap).toBeGreaterThanOrEqual(schedule[index - 1] - 10);
			}
			// One job per attempt, each with its own dedupe key.
			const jobs = await Job.find({ 'payload.deliveryId': deliveryId }).sort({ createdAt: 1 }).lean();
			expect(jobs.map((job) => job.dedupeKey)).toEqual([1, 2, 3, 4].map((n) => `webhook.deliver:${deliveryId}:${n}`));

			const storedEndpoint = await WebhookEndpoint.findById(endpoint.id).lean();
			expect(storedEndpoint.consecutiveFailures).toBe(0);
			expect(storedEndpoint.lastFailureAt).toBeTruthy();
		});

		it('marks a permanently failing delivery FAILED after maxAttempts', async () => {
			receiver = await startReceiver(() => ({ status: 500, body: 'x'.repeat(5000) }));
			const endpoint = await createEndpoint(receiver.url);
			const { data } = await webhookService.dispatchEvent(paymentEvent());

			const delivery = await deliverUntilFinal(data.deliveryIds[0], 40);

			const max = config.webhooks.maxAttempts;
			expect(delivery).toMatchObject({
				status: 'FAILED',
				attemptCount: max,
				lastStatusCode: 500,
				lastError: 'HTTP 500',
				nextAttemptAt: null,
				deliveredAt: null,
			});
			expect(delivery.attempts).toHaveLength(max);
			expect(delivery.attempts.every((attempt) => attempt.success === false)).toBe(true);
			// The logged answer is truncated to 2000 characters.
			expect(delivery.attempts[0].responseBody).toHaveLength(2000);
			expect(receiver.requests).toHaveLength(max);

			// No further job is left, and running the queue again sends nothing more.
			await queue.runUntilIdle({ ...RUN, ignoreRunAt: true });
			expect(receiver.requests).toHaveLength(max);
			const storedEndpoint = await WebhookEndpoint.findById(endpoint.id).lean();
			expect(storedEndpoint.consecutiveFailures).toBe(max);
		});

		it('records a timeout and a connection error as failed attempts', async () => {
			receiver = await startReceiver(() => 'hang');
			// A port that was just open and is now closed: the connection is refused.
			const closed = await startReceiver();
			await closed.close();
			const unreachableUrl = closed.url;
			await createEndpoint(receiver.url);
			await createEndpoint(unreachableUrl);
			const { data } = await webhookService.dispatchEvent(paymentEvent());

			// Exactly one attempt each (runUntilIdle would also run the retries that fall due meanwhile).
			for (const deliveryId of data.deliveryIds) {
				const { jobId } = await WebhookDelivery.findById(deliveryId).lean();
				await deliveryWorker.handleDeliveryJob({ deliveryId }, { jobId, attempt: 1 });
			}

			const deliveries = await WebhookDelivery.find({ _id: { $in: data.deliveryIds } }).lean();
			const byUrl = Object.fromEntries(deliveries.map((delivery) => [delivery.url, delivery]));
			const timedOut = byUrl[receiver.url];
			expect(timedOut).toMatchObject({ status: 'RETRYING', attemptCount: 1, lastStatusCode: null });
			expect(timedOut.attempts[0].error).toBe(`timeout after ${config.webhooks.timeoutMs} ms`);
			expect(timedOut.attempts[0].durationMs).toBeGreaterThanOrEqual(config.webhooks.timeoutMs - 50);

			const refused = byUrl[unreachableUrl];
			expect(refused).toMatchObject({ status: 'RETRYING', attemptCount: 1, lastStatusCode: null });
			expect(refused.attempts[0].error).toMatch(/ECONNREFUSED/);
		});

		it('does not follow redirects (a 3xx answer is a failed attempt)', async () => {
			receiver = await startReceiver(() => ({ status: 302, body: '' }));
			await createEndpoint(receiver.url);
			const { data } = await webhookService.dispatchEvent(paymentEvent());
			await queue.runUntilIdle(RUN);
			const delivery = await WebhookDelivery.findById(data.deliveryIds[0]).lean();
			expect(delivery).toMatchObject({ status: 'RETRYING', lastStatusCode: 302, lastError: 'HTTP 302' });
		});

		it('signs with both secrets during a rotation grace period', async () => {
			let header = null;
			receiver = await startReceiver((request) => {
				header = request.headers['x-payflow-signature'];
				return { status: 200 };
			});
			const endpoint = await createEndpoint(receiver.url);
			const rotated = (await asUser(team.owner).post(`${BASE}/endpoints/${endpoint.id}/rotate-secret`)).body.data;
			const { data } = await webhookService.dispatchEvent(paymentEvent());
			await deliverUntilFinal(data.deliveryIds[0]);

			expect(header.split(',').filter((part) => part.startsWith('v1='))).toHaveLength(2);
			const rawBody = receiver.requests[0].rawBody;
			expect(webhookService.verifySignature(endpoint.secret, rawBody, header).valid).toBe(true);
			expect(webhookService.verifySignature(rotated.secret, rawBody, header).valid).toBe(true);
		});

		it('ends a delivery as FAILED when its endpoint is disabled or deleted', async () => {
			receiver = await startReceiver();
			const disabled = await createEndpoint(receiver.url);
			const deleted = await createEndpoint(receiver.url);
			const { data } = await webhookService.dispatchEvent(paymentEvent());

			await asUser(team.owner).patch(`${BASE}/endpoints/${disabled.id}`).send({ status: 'DISABLED' });
			await asUser(team.owner).delete(`${BASE}/endpoints/${deleted.id}`);
			await queue.runUntilIdle(RUN);

			const deliveries = await WebhookDelivery.find({ _id: { $in: data.deliveryIds } }).lean();
			expect(deliveries).toHaveLength(2);
			for (const delivery of deliveries) {
				expect(delivery).toMatchObject({ status: 'FAILED', attemptCount: 0, lastError: 'endpoint disabled' });
			}
			expect(receiver.requests).toHaveLength(0);
		});

		describe('idempotency of the job (at-least-once queue)', () => {
			it('a job that runs again after recording its attempt changes nothing', async () => {
				receiver = await startReceiver();
				await createEndpoint(receiver.url);
				const { data } = await webhookService.dispatchEvent(paymentEvent());
				const deliveryId = data.deliveryIds[0];
				const { jobId } = await WebhookDelivery.findById(deliveryId).lean();

				await queue.runUntilIdle(RUN);
				const rerun = await deliveryWorker.handleDeliveryJob({ deliveryId }, { jobId, attempt: 2, maxAttempts: 3 });

				expect(rerun).toMatchObject({ skipped: 'ALREADY_FINAL', status: 'SUCCEEDED' });
				const delivery = await WebhookDelivery.findById(deliveryId).lean();
				expect(delivery.attempts).toHaveLength(1);
				expect(receiver.requests).toHaveLength(1);
			});

			it('an older job of a retrying delivery is stale and does not send', async () => {
				receiver = await startReceiver((request, n) => (n === 1 ? { status: 500 } : { status: 200 }));
				await createEndpoint(receiver.url);
				const { data } = await webhookService.dispatchEvent(paymentEvent());
				const deliveryId = data.deliveryIds[0];
				const firstJobId = (await WebhookDelivery.findById(deliveryId).lean()).jobId;

				await deliveryWorker.handleDeliveryJob({ deliveryId }, { jobId: firstJobId, attempt: 1 });
				const retrying = await WebhookDelivery.findById(deliveryId).lean();
				expect(retrying.status).toBe('RETRYING');
				expect(retrying.jobId).not.toBe(firstJobId);

				const rerun = await deliveryWorker.handleDeliveryJob({ deliveryId }, { jobId: firstJobId, attempt: 2 });
				expect(rerun.skipped).toBe('STALE_JOB');
				expect(receiver.requests).toHaveLength(1);
				expect((await WebhookDelivery.findById(deliveryId).lean()).attemptCount).toBe(1);
			});

			it('the same job run twice at the same time sends and records the attempt once', async () => {
				receiver = await startReceiver();
				await createEndpoint(receiver.url);
				const { data } = await webhookService.dispatchEvent(paymentEvent());
				const deliveryId = data.deliveryIds[0];
				const { jobId } = await WebhookDelivery.findById(deliveryId).lean();

				const results = await Promise.all([
					deliveryWorker.handleDeliveryJob({ deliveryId }, { jobId, attempt: 1 }),
					deliveryWorker.handleDeliveryJob({ deliveryId }, { jobId, attempt: 1 }),
					deliveryWorker.handleDeliveryJob({ deliveryId }, { jobId, attempt: 1 }),
				]);

				expect(results.filter((result) => result.status === 'SUCCEEDED' && !result.skipped)).toHaveLength(1);
				expect(receiver.requests).toHaveLength(1);
				const delivery = await WebhookDelivery.findById(deliveryId).lean();
				expect(delivery).toMatchObject({ status: 'SUCCEEDED', attemptCount: 1 });
				expect(delivery.attempts).toHaveLength(1);
			});

			it('resumes a delivery whose worker crashed mid-attempt (left DELIVERING) exactly once', async () => {
				receiver = await startReceiver();
				await createEndpoint(receiver.url);
				const { data } = await webhookService.dispatchEvent(paymentEvent());
				const deliveryId = data.deliveryIds[0];
				// The crashed worker had claimed the delivery but never recorded the attempt.
				expect(await webhookDBO.claimDeliveryForSending(deliveryId, 0)).toMatchObject({ status: 'DELIVERING' });

				await queue.runUntilIdle(RUN);
				const delivery = await WebhookDelivery.findById(deliveryId).lean();
				expect(delivery).toMatchObject({ status: 'SUCCEEDED', attemptCount: 1 });
				expect(delivery.attempts.map((attempt) => attempt.attempt)).toEqual([1]);
			});

			it('an attempt outcome cannot be recorded twice', async () => {
				await createEndpoint('http://127.0.0.1:9/a');
				const { data } = await webhookService.dispatchEvent(paymentEvent());
				const deliveryId = data.deliveryIds[0];
				await webhookDBO.claimDeliveryForSending(deliveryId, 0);
				const entry = { attempt: 1, startedAt: new Date(), durationMs: 3, statusCode: 200, success: true };
				const set = { status: 'SUCCEEDED', deliveredAt: new Date() };

				const [first, second] = await Promise.all([
					webhookDBO.recordDeliveryAttempt(deliveryId, 0, entry, set),
					webhookDBO.recordDeliveryAttempt(deliveryId, 0, entry, set),
				]);
				expect([first, second].filter(Boolean)).toHaveLength(1);
				const delivery = await WebhookDelivery.findById(deliveryId).lean();
				expect(delivery.attempts).toHaveLength(1);
				expect(delivery.attemptCount).toBe(1);
			});

			it('closes the delivery when the last run of its job fails on PayFlow side', async () => {
				await createEndpoint('http://127.0.0.1:9/a');
				const { data } = await webhookService.dispatchEvent(paymentEvent());
				const deliveryId = data.deliveryIds[0];
				const { jobId } = await WebhookDelivery.findById(deliveryId).lean();
				jest.spyOn(webhookDBO, 'findDeliveryById').mockRejectedValueOnce(new Error('database unavailable'));

				await expect(
					deliveryWorker.handleDeliveryJob({ deliveryId }, { jobId, attempt: 3, isLastAttempt: true })
				).rejects.toThrow('database unavailable');
				const delivery = await WebhookDelivery.findById(deliveryId).lean();
				expect(delivery.status).toBe('FAILED');
				expect(delivery.lastError).toMatch(/^internal error: database unavailable/);
			});
		});

		it('computeRetryDelayMs follows min(max, base * 2^(n-1)) within +-20 % jitter', () => {
			const base = config.webhooks.retryBaseMs;
			expect(computeRetryDelayMs(1, () => 0.5)).toBe(base);
			expect(computeRetryDelayMs(3, () => 0.5)).toBe(base * 4);
			expect(computeRetryDelayMs(1, () => 0)).toBe(Math.round(base * 0.8));
			expect(computeRetryDelayMs(1, () => 0.999999)).toBeLessThanOrEqual(Math.round(base * 1.2));
			expect(computeRetryDelayMs(60, () => 0.5)).toBe(config.webhooks.retryMaxMs);
		});
	});

	describe('replay and send-test', () => {
		it('replays a finished delivery as a new delivery with the same event id and payload', async () => {
			receiver = await startReceiver();
			const endpoint = await createEndpoint(receiver.url);
			const { data } = await webhookService.dispatchEvent(paymentEvent());
			const original = await deliverUntilFinal(data.deliveryIds[0]);

			const res = await asUser(team.developer).post(`${BASE}/deliveries/${original._id}/replay`);
			expect(res.status).toBe(201);
			const replay = res.body.data;
			expect(replay).toMatchObject({
				endpointId: endpoint.id,
				eventId: original.eventId,
				eventType: 'payment.captured',
				isReplay: true,
				replayOf: original._id,
				status: 'PENDING',
				attemptCount: 0,
				payload: original.payload,
			});
			expect(replay.id).not.toBe(original._id);

			const delivered = await deliverUntilFinal(replay.id);
			expect(delivered.status).toBe('SUCCEEDED');
			expect(receiver.requests).toHaveLength(2);
			expect(receiver.requests[1].rawBody).toBe(receiver.requests[0].rawBody);
			expect(receiver.requests[1].headers['x-payflow-event-id']).toBe(original.eventId);
			expect(receiver.requests[1].headers['x-payflow-delivery-id']).toBe(replay.id);

			// The original is untouched; a second replay is allowed too.
			expect((await WebhookDelivery.findById(original._id).lean()).attempts).toHaveLength(1);
			expect((await asUser(team.owner).post(`${BASE}/deliveries/${original._id}/replay`)).status).toBe(201);
		});

		it('refuses to replay an unfinished delivery, analysts and other merchants', async () => {
			await createEndpoint('http://127.0.0.1:9/a');
			const { data } = await webhookService.dispatchEvent(paymentEvent());
			const deliveryId = data.deliveryIds[0];

			const pending = await asUser(team.owner).post(`${BASE}/deliveries/${deliveryId}/replay`);
			expect(pending.status).toBe(409);
			expect(pending.body.error.code).toBe('WEBHOOK_DELIVERY_NOT_REPLAYABLE');

			await WebhookDelivery.updateOne({ _id: deliveryId }, { $set: { status: 'FAILED' } });
			expect((await asUser(team.analyst).post(`${BASE}/deliveries/${deliveryId}/replay`)).status).toBe(403);
			expect((await asUser(otherTeam.owner).post(`${BASE}/deliveries/${deliveryId}/replay`)).status).toBe(404);
			expect((await asUser(team.owner).post(`${BASE}/deliveries/whd_doesnotexist0000001/replay`)).status).toBe(404);
		});

		it('send-test queues a webhook.test event for one endpoint regardless of its subscriptions', async () => {
			receiver = await startReceiver();
			const endpoint = await createEndpoint(receiver.url, ['refund.failed']);
			await createEndpoint(receiver.url, ['*']);

			const res = await asUser(team.developer).post(`${BASE}/endpoints/${endpoint.id}/test`);
			expect(res.status).toBe(201);
			expect(res.body.data).toMatchObject({
				endpointId: endpoint.id,
				eventType: 'webhook.test',
				status: 'PENDING',
				payload: { type: 'webhook.test', data: { message: 'Test event from PayFlow', endpointId: endpoint.id } },
			});
			const delivered = await deliverUntilFinal(res.body.data.id);
			expect(delivered.status).toBe('SUCCEEDED');
			expect(receiver.requests).toHaveLength(1);
			expect(receiver.requests[0].headers['x-payflow-event-type']).toBe('webhook.test');
			expect(
				webhookService.verifySignature(
					endpoint.secret,
					receiver.requests[0].rawBody,
					receiver.requests[0].headers['x-payflow-signature']
				).valid
			).toBe(true);
		});

		it('send-test refuses a disabled endpoint, analysts and other merchants', async () => {
			const endpoint = await createEndpoint('http://127.0.0.1:9/a');
			expect((await asUser(team.analyst).post(`${BASE}/endpoints/${endpoint.id}/test`)).status).toBe(403);
			expect((await asUser(otherTeam.owner).post(`${BASE}/endpoints/${endpoint.id}/test`)).status).toBe(404);

			await asUser(team.owner).patch(`${BASE}/endpoints/${endpoint.id}`).send({ status: 'DISABLED' });
			const disabled = await asUser(team.owner).post(`${BASE}/endpoints/${endpoint.id}/test`);
			expect(disabled.status).toBe(409);
			expect(disabled.body.error.code).toBe('CONFLICT');
		});
	});

	describe('delivery log (GET /core/webhooks/deliveries)', () => {
		let endpointA;
		let captured;
		let refunded;

		beforeEach(async () => {
			endpointA = await createEndpoint('http://127.0.0.1:9/a');
			await createEndpoint('http://127.0.0.1:9/b', ['refund.processed']);
			await createEndpoint('http://127.0.0.1:9/c', ['*'], otherTeam.owner);
			captured = await webhookService.dispatchEvent(paymentEvent());
			refunded = await webhookService.dispatchEvent(
				paymentEvent({
					type: 'refund.processed',
					refundId: 'ref_test000000000000000001',
					data: { refund: { _id: 'ref_test000000000000000001' }, payment: { _id: 'pay_test000000000000000001' } },
				})
			);
			await webhookService.dispatchEvent(paymentEvent({ merchantId: otherTeam.merchant._id }));
			await WebhookDelivery.updateOne({ _id: captured.data.deliveryIds[0] }, { $set: { status: 'FAILED' } });
		});

		it('lists the merchant deliveries without attempts and payload', async () => {
			const res = await asUser(team.analyst).get(`${BASE}/deliveries`);
			expect(res.status).toBe(200);
			expect(res.body.pagination.totalItems).toBe(3);
			for (const item of res.body.data) {
				expect(item.merchantId).toBe(team.merchant._id);
				expect(item).not.toHaveProperty('attempts');
				expect(item).not.toHaveProperty('payload');
			}
		});

		it('filters by status, eventType, endpointId, eventId, paymentId, refundId and isReplay', async () => {
			const get = async (query) => (await asUser(team.owner).get(`${BASE}/deliveries?${query}`)).body;

			expect((await get('status=FAILED')).data.map((item) => item.id)).toEqual([captured.data.deliveryIds[0]]);
			expect((await get('status=PENDING,FAILED')).data).toHaveLength(3);
			expect((await get('eventType=refund.processed')).data).toHaveLength(2);
			expect((await get(`endpointId=${endpointA.id}`)).data).toHaveLength(2);
			expect((await get(`eventId=${refunded.data.eventId}`)).data).toHaveLength(2);
			expect((await get('paymentId=pay_test000000000000000001')).data).toHaveLength(3);
			expect((await get('refundId=ref_test000000000000000001')).data).toHaveLength(2);
			expect((await get('isReplay=true')).data).toHaveLength(0);
			expect((await get('isReplay=false')).data).toHaveLength(3);
			expect((await get('limit=2&page=2')).pagination).toEqual({
				currentPage: 2,
				limit: 2,
				totalPages: 2,
				totalItems: 3,
			});

			const badStatus = await asUser(team.owner).get(`${BASE}/deliveries?status=LOST`);
			expect(badStatus.status).toBe(400);
			const badSort = await asUser(team.owner).get(`${BASE}/deliveries?sort=url`);
			expect(badSort.status).toBe(400);
		});

		it('GET /deliveries/:id returns the attempts and payload; another merchant gets 404', async () => {
			const id = refunded.data.deliveryIds[0];
			const res = await asUser(team.analyst).get(`${BASE}/deliveries/${id}`);
			expect(res.status).toBe(200);
			expect(res.body.data).toMatchObject({ id, attempts: [], eventType: 'refund.processed' });
			expect(res.body.data.payload.data.refund.id).toBe('ref_test000000000000000001');

			expect((await asUser(otherTeam.owner).get(`${BASE}/deliveries/${id}`)).status).toBe(404);
			expect((await asUser(team.owner).get(`${BASE}/deliveries/bad`)).status).toBe(400);
		});
	});
});
