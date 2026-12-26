const { registerSimulatedGateways } = require('../../../tests/fixtures/simulatedGateway');
const {
	asMerchantStored,
	asUser,
	clearTestDb,
	createAdmin,
	createGateways,
	createMerchantWithTeam,
	createPayment,
	installFakeGateways,
	restoreGateways,
	useTestDb,
} = require('../../../tests/helpers');
const config = require('../../config.js');
const ApiError = require('../../core/ApiError.js');
const ActivityLog = require('../../database/models/activityLog.js');
const IdempotencyKey = require('../../database/models/idempotencyKey.js');
const Job = require('../../database/models/job.js');
const Merchant = require('../../database/models/merchant.js');
const Payment = require('../../database/models/payment.js');
const PaymentAttempt = require('../../database/models/paymentAttempt.js');
const PaymentEvent = require('../../database/models/paymentEvent.js');
const Refund = require('../../database/models/refund.js');
const { queue } = require('../../shared/queue/index.js');
const { systemContext } = require('../../shared/utils/context.js');
const { ok } = require('../../shared/utils/serviceResult.js');
const { sleep } = require('../../shared/utils/sleep.js');
const { JobNames } = require('../../types/jobNames.js');
const { PaymentStatus } = require('../../types/paymentStatus.js');
const { StepStatus } = require('../../types/stepStatus.js');
const ledgerService = require('../ledger/service.js');
const refundService = require('../refund/service.js');
const routingService = require('../routing/service.js');
const webhookService = require('../webhook/service.js');

// Load the app first: it registers the real gateway clients and the job handlers on load, which
// must happen BEFORE installFakeGateways() replaces the clients.
require('../../app.js');

/** A RoutingDecision ranking `codes` in that order. */
function decision(codes) {
	return ok({
		strategy: 'PRIORITY',
		source: 'MERCHANT_PRIORITY',
		ruleId: null,
		ruleName: null,
		selected: codes[0] ?? null,
		candidates: codes.map((gatewayCode, index) => ({
			gatewayCode,
			rank: index + 1,
			score: Number((0.95 - index * 0.05).toFixed(4)),
			successRate: 0.9,
			sampleSize: 0,
			avgLatencyMs: 100,
			estimatedFee: 10000,
			costBps: 200,
			priority: index + 1,
			healthStatus: 'UP',
			circuitState: 'CLOSED',
			reasons: [],
		})),
		rejected: [],
		decidedAt: new Date().toISOString(),
		evaluationMs: 1,
	});
}

const CARD = {
	amount: 500000,
	currency: 'INR',
	method: 'card',
	methodDetails: { cardNetwork: 'visa', cardLast4: '4242' },
};

describe('payments', () => {
	useTestDb('payment');
	beforeAll(() => registerSimulatedGateways());
	let team;
	let gateways;
	let mocks;

	beforeEach(async () => {
		await clearTestDb();
		team = await createMerchantWithTeam();
		await createGateways();
		gateways = installFakeGateways();
		mocks = {
			rank: jest
				.spyOn(routingService, 'rankGateways')
				.mockResolvedValue(decision(['sim_bravo', 'sim_alpha', 'sim_charlie'])),
			report: jest
				.spyOn(routingService, 'reportOutcome')
				.mockResolvedValue(ok({ gatewayCode: 'x', circuitState: 'CLOSED', healthStatus: 'UP' })),
			postCapture: jest.spyOn(ledgerService, 'postCapture').mockResolvedValue(ok({ capture: {}, fee: null })),
			postRefund: jest.spyOn(ledgerService, 'postRefund').mockResolvedValue(ok({ transaction: {} })),
			dispatch: jest
				.spyOn(webhookService, 'dispatchEvent')
				.mockResolvedValue(ok({ eventId: 'evt_x', deliveryIds: [] })),
		};
	});

	afterAll(() => restoreGateways());

	const api = () => asMerchantStored(team.merchant._id, team.apiKeySecret);
	const webhookTypes = () => mocks.dispatch.mock.calls.map(([input]) => input.type);

	describe('POST /api/v1/payments', () => {
		it('captures on the primary gateway (auto capture) and posts the ledger in the same step', async () => {
			const res = await api()
				.post('/api/v1/payments')
				.send({ ...CARD, orderId: 'order-1' });

			expect(res.status).toBe(200);
			expect(res.body.status).toBe(true);
			expect(res.body.message).toBe('Order created');
			expect(res.body.data).toMatchObject({
				status: 'CAPTURED',
				amount: 500000,
				amountAuthorized: 500000,
				amountCaptured: 500000,
				gatewayCode: 'sim_bravo',
				attemptCount: 1,
				source: 'api',
				createdBy: { type: 'api_key', id: team.apiKey._id },
				// fake fee 2.00 % = 10000, platform fee 25 bps = 1250
				fees: { gatewayFee: 10000, platformFee: 1250, totalFee: 11250 },
				failure: null,
			});
			expect(res.body.data.id).toMatch(/^pay_/);
			expect(res.body.data.routing).toMatchObject({ selected: 'sim_bravo', strategy: 'PRIORITY' });

			expect(mocks.postCapture).toHaveBeenCalledTimes(1);
			const [ledgerInput, ledgerOpts] = mocks.postCapture.mock.calls[0];
			expect(ledgerInput).toMatchObject({
				paymentId: res.body.data.id,
				merchantId: team.merchant._id,
				gatewayCode: 'sim_bravo',
				currency: 'INR',
				amount: 500000,
				gatewayFee: 10000,
				platformFee: 1250,
			});
			expect(ledgerOpts.session).toBeDefined();
			expect(gateways.sim_bravo.calls.authorize[0]).toMatchObject({ capture: true, amount: 500000, simulate: null });
			expect(webhookTypes()).toEqual(['payment.captured']);
			expect(mocks.report).toHaveBeenCalledWith(
				expect.objectContaining({ gatewayCode: 'sim_bravo', outcome: 'SUCCESS' })
			);

			const events = await PaymentEvent.find({ paymentId: res.body.data.id }).sort({ createdAt: 1, _id: 1 }).lean();
			expect(events.map((event) => event.type)).toEqual([
				StepStatus.PAYMENT_CREATED,
				StepStatus.ROUTING_DECIDED,
				StepStatus.ATTEMPT_STARTED,
				StepStatus.ATTEMPT_SUCCEEDED,
				StepStatus.PAYMENT_CAPTURED,
			]);
			expect(events[4]).toMatchObject({ fromStatus: 'CREATED', toStatus: 'CAPTURED' });
		});

		it('authorizes only with captureMode manual (no ledger posting)', async () => {
			const res = await api()
				.post('/api/v1/payments')
				.send({ ...CARD, captureMode: 'manual' });
			expect(res.status).toBe(200);
			expect(res.body.data).toMatchObject({ status: 'AUTHORIZED', amountAuthorized: 500000, amountCaptured: 0 });
			expect(gateways.sim_bravo.calls.authorize[0]).toMatchObject({ capture: false, amount: 500000 });
			expect(mocks.postCapture).not.toHaveBeenCalled();
			expect(webhookTypes()).toEqual(['payment.authorized']);
		});

		it('falls back to the second gateway when the first fails with a retryable error', async () => {
			gateways.sim_bravo.script('authorize', {
				outcome: 'FAILED',
				retryable: true,
				error: { code: 'GATEWAY_UNAVAILABLE', message: 'down' },
			});

			const res = await api().post('/api/v1/payments').send(CARD);

			expect(res.status).toBe(200);
			expect(res.body.data).toMatchObject({ status: 'CAPTURED', gatewayCode: 'sim_alpha', attemptCount: 2 });
			const attempts = await PaymentAttempt.find({ paymentId: res.body.data.id }).sort({ sequence: 1 }).lean();
			expect(attempts).toHaveLength(2);
			expect(attempts[0]).toMatchObject({
				sequence: 1,
				gatewayCode: 'sim_bravo',
				status: 'FAILED',
				isFallback: false,
				error: { code: 'GATEWAY_UNAVAILABLE', retryable: true },
			});
			expect(attempts[0].latencyMs).toEqual(expect.any(Number));
			expect(attempts[1]).toMatchObject({ sequence: 2, gatewayCode: 'sim_alpha', status: 'SUCCESS', isFallback: true });
			expect(mocks.report).toHaveBeenCalledTimes(2);
			const types = (await PaymentEvent.find({ paymentId: res.body.data.id }).lean()).map((event) => event.type);
			expect(types).toEqual(expect.arrayContaining([StepStatus.ATTEMPT_FAILED, StepStatus.FALLBACK_TRIGGERED]));
		});

		it('falls back after a timeout and enqueues the resolution of the timed-out attempt', async () => {
			gateways.sim_bravo.script('authorize', { outcome: 'TIMEOUT' });
			const res = await api().post('/api/v1/payments').send(CARD);

			expect(res.body.data).toMatchObject({ status: 'CAPTURED', gatewayCode: 'sim_alpha', attemptCount: 2 });
			const [first] = await PaymentAttempt.find({ paymentId: res.body.data.id }).sort({ sequence: 1 }).lean();
			expect(first).toMatchObject({ status: 'TIMEOUT', resolution: null });
			const Job = require('../../database/models/job.js');
			const job = await Job.findOne({ name: 'payment.resolve_timeout' }).lean();
			expect(job.payload).toEqual({ paymentId: res.body.data.id, attemptId: first._id });
		});

		it('ends FAILED with every attempt recorded when all gateways fail', async () => {
			for (const code of ['sim_bravo', 'sim_alpha', 'sim_charlie']) {
				gateways[code].script('authorize', {
					outcome: 'FAILED',
					retryable: true,
					error: { code: 'GATEWAY_ERROR', message: `${code} broke` },
				});
			}
			const res = await api().post('/api/v1/payments').send(CARD);

			expect(res.status).toBe(200);
			expect(res.body.message).toBe(res.body.data.failure.message);
			expect(res.body.data).toMatchObject({
				status: 'FAILED',
				attemptCount: 3,
				failure: { code: 'ALL_GATEWAYS_FAILED', gatewayCode: 'sim_charlie', retryable: true },
			});
			expect(res.body.data.failedAt).toBeTruthy();
			const attempts = await PaymentAttempt.find({ paymentId: res.body.data.id }).sort({ sequence: 1 }).lean();
			expect(attempts.map((attempt) => [attempt.gatewayCode, attempt.status])).toEqual([
				['sim_bravo', 'FAILED'],
				['sim_alpha', 'FAILED'],
				['sim_charlie', 'FAILED'],
			]);
			expect(webhookTypes()).toEqual(['payment.failed']);
			expect(mocks.postCapture).not.toHaveBeenCalled();
		});

		it('never retries a decline on another gateway', async () => {
			gateways.sim_bravo.script('authorize', {
				outcome: 'FAILED',
				retryable: false,
				gatewayRef: 'fake_declined',
				error: { code: 'CARD_DECLINED', message: 'The card was declined' },
			});
			const res = await api().post('/api/v1/payments').send(CARD);

			expect(res.body.data).toMatchObject({
				status: 'FAILED',
				attemptCount: 1,
				failure: { code: 'CARD_DECLINED', gatewayCode: 'sim_bravo', retryable: false },
			});
			expect(gateways.sim_alpha.calls.authorize).toHaveLength(0);
		});

		it('respects the merchant setting fallbackEnabled = false', async () => {
			await require('../../database/models/merchantSettings.js').updateOne(
				{ merchantId: team.merchant._id },
				{ $set: { 'routing.fallbackEnabled': false } }
			);
			gateways.sim_bravo.script('authorize', {
				outcome: 'FAILED',
				retryable: true,
				error: { code: 'GATEWAY_ERROR', message: 'broke' },
			});
			const res = await api().post('/api/v1/payments').send(CARD);
			// One attempt: the failure carries that attempt's own error code.
			expect(res.body.data).toMatchObject({ status: 'FAILED', attemptCount: 1, failure: { code: 'GATEWAY_ERROR' } });
			expect(gateways.sim_alpha.calls.authorize).toHaveLength(0);
		});

		it('fails with NO_GATEWAY_AVAILABLE when routing has no candidate', async () => {
			mocks.rank.mockResolvedValue(decision([]));
			const res = await api().post('/api/v1/payments').send(CARD);
			expect(res.status).toBe(200);
			expect(res.body.data).toMatchObject({
				status: 'FAILED',
				attemptCount: 0,
				failure: { code: 'NO_GATEWAY_AVAILABLE', gatewayCode: null, retryable: true },
			});
		});

		it('leaves a payment PENDING and lets the poll job finish it', async () => {
			gateways.sim_bravo.script('authorize', {
				outcome: 'PENDING',
				gatewayRef: 'fake_pending_1',
				gatewayStatus: 'PENDING',
			});
			const res = await api().post('/api/v1/payments').send(CARD);
			expect(res.body.data).toMatchObject({
				status: 'PENDING',
				gatewayCode: 'sim_bravo',
				gatewayRef: 'fake_pending_1',
			});
			expect(gateways.sim_alpha.calls.authorize).toHaveLength(0);

			gateways.sim_bravo.script(
				'fetchStatus',
				{ outcome: 'PENDING', gatewayStatus: 'PENDING', gatewayRef: 'fake_pending_1' },
				{ outcome: 'SUCCESS', gatewayStatus: 'CAPTURED', gatewayRef: 'fake_pending_1', amount: 500000, fee: 9000 }
			);
			const { queue } = require('../../shared/queue/index.js');
			await queue.runUntilIdle({ ignoreRunAt: true, names: ['payment.poll_status'] });
			await queue.runUntilIdle({ ignoreRunAt: true, names: ['payment.poll_status'] });

			const payment = await Payment.findById(res.body.data.id).lean();
			expect(payment).toMatchObject({ status: 'CAPTURED', amountCaptured: 500000, fees: { gatewayFee: 9000 } });
			expect(mocks.postCapture).toHaveBeenCalledTimes(1);
			const attempt = await PaymentAttempt.findOne({ paymentId: payment._id }).lean();
			expect(attempt).toMatchObject({ status: 'PENDING', resolution: 'SUCCESS' });
		});

		it('rejects an amount outside the merchant limits without storing anything', async () => {
			const res = await api()
				.post('/api/v1/payments')
				.send({ ...CARD, amount: 50 });
			expect(res.status).toBe(422);
			expect(res.body.error).toMatchObject({
				code: 'AMOUNT_OUT_OF_RANGE',
				details: { minAmount: 100, maxAmount: 50000000 },
			});
			expect(await Payment.countDocuments()).toBe(0);
		});

		it.each([
			[{ ...CARD, amount: 10.5 }, 'amount'],
			[{ ...CARD, amount: '500000' }, 'amount'],
			[{ ...CARD, method: 'cash' }, 'method'],
			[{ ...CARD, methodDetails: { cardLast4: '4242424242424242' } }, 'methodDetails.cardLast4'],
			[{ ...CARD, unexpected: true }, 'unexpected'],
			[{ ...CARD, routing: { preferredGateway: 'nope_sim' } }, 'routing.preferredGateway'],
			// Routing is manual: a request can no longer pick a strategy.
			[{ ...CARD, routing: { strategy: 'PRIORITY' } }, 'routing.strategy'],
		])('validates the body (%#)', async (body, path) => {
			const res = await api().post('/api/v1/payments').send(body);
			expect(res.status).toBe(400);
			expect(res.body.error.code).toBe('VALIDATION_ERROR');
			expect(res.body.error.details.issues.map((issue) => issue.path)).toContain(path);
		});

		it('requires an API key', async () => {
			const res = await require('supertest')(require('../../app.js')).post('/api/v1/payments').send(CARD);
			expect(res.status).toBe(401);
		});

		it('replays an idempotent request: same payment, charged once', async () => {
			const first = await api().post('/api/v1/payments').set('Idempotency-Key', 'order-7-try').send(CARD);
			const second = await api().post('/api/v1/payments').set('Idempotency-Key', 'order-7-try').send(CARD);

			expect(first.status).toBe(200);
			expect(second.status).toBe(200);
			expect(second.headers['idempotent-replayed']).toBe('true');
			expect(second.body.data.id).toBe(first.body.data.id);
			expect(first.body.data.idempotencyKey).toBe('order-7-try');
			expect(await Payment.countDocuments()).toBe(1);
			expect(gateways.sim_bravo.calls.authorize).toHaveLength(1);

			const reused = await api()
				.post('/api/v1/payments')
				.set('Idempotency-Key', 'order-7-try')
				.send({ ...CARD, amount: 1000 });
			expect(reused.status).toBe(422);
			expect(reused.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
		});

		it('creates exactly one payment for 20 concurrent identical requests', async () => {
			const responses = await Promise.all(
				Array.from({ length: 20 }, () => api().post('/api/v1/payments').set('Idempotency-Key', 'burst-1').send(CARD))
			);

			const statuses = responses.map((res) => res.status);
			expect(statuses.every((status) => status === 200 || status === 409)).toBe(true);
			for (const res of responses.filter((item) => item.status === 409)) {
				expect(res.body.error.code).toBe('IDEMPOTENCY_IN_PROGRESS');
			}
			const ids = new Set(responses.filter((res) => res.status === 200).map((res) => res.body.data.id));
			expect(ids.size).toBe(1);
			expect(await Payment.countDocuments()).toBe(1);
			expect(gateways.sim_bravo.calls.authorize).toHaveLength(1);
		});

		it('refuses a suspended merchant before anything is stored, also for staff', async () => {
			await Merchant.updateOne({ _id: team.merchant._id }, { $set: { status: 'SUSPENDED' } });
			const admin = await createAdmin();
			const pay = () =>
				asUser(admin, { merchantId: team.merchant._id })
					.post('/core/payments')
					.set('Idempotency-Key', 'panel-try-1')
					.send(CARD);
			const res = await pay();
			expect(res.status).toBe(403);
			expect(res.body.error.code).toBe('MERCHANT_SUSPENDED');
			expect(await Payment.countDocuments()).toBe(0);
			expect(gateways.sim_bravo.calls.authorize).toHaveLength(0);

			// The refusal is not kept: the same try works once the merchant is active again.
			await Merchant.updateOne({ _id: team.merchant._id }, { $set: { status: 'ACTIVE' } });
			expect((await pay()).status).toBe(201);
		});

		describe('a retried Idempotency-Key without a stored answer', () => {
			const KEY = 'order-9-try';
			const pay = (body = CARD) => api().post('/api/v1/payments').set('Idempotency-Key', KEY).send(body);

			/** Makes the next authorize wait until `open()` is called. */
			function holdAuthorize() {
				const client = gateways.sim_bravo;
				const authorize = client.authorize.bind(client);
				const hold = {};
				const gate = new Promise((resolve) => (hold.open = resolve));
				hold.reached = new Promise((resolve) => {
					client.authorize = async (...args) => {
						resolve();
						await gate;
						return authorize(...args);
					};
				});
				return hold;
			}

			it('returns the payment of the first request, whatever became of it', async () => {
				const first = await pay({ ...CARD, orderId: 'order-9' });
				await IdempotencyKey.deleteMany({});
				const retry = await pay({ ...CARD, orderId: 'order-9' });
				expect(retry.status).toBe(200);
				expect(retry.headers['idempotent-replayed']).toBeUndefined();
				expect(retry.wire).toEqual(first.wire);
				expect(await Payment.countDocuments()).toBe(1);
				expect(gateways.sim_bravo.calls.authorize).toHaveLength(1);
			});

			it.each([{ amount: 1000 }, { currency: 'USD' }, { method: 'upi', methodDetails: {} }, { orderId: 'other' }])(
				'answers 422 IDEMPOTENCY_KEY_REUSED for another payment (%j)',
				async (change) => {
					await pay();
					await IdempotencyKey.deleteMany({});
					const res = await pay({ ...CARD, ...change });
					expect(res.status).toBe(422);
					expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
					expect(await Payment.countDocuments()).toBe(1);
				}
			);

			it('answers 409 while the payment is CREATED, and does not keep that answer', async () => {
				const stuck = await createPayment(team.merchant._id, { ...CARD, status: 'CREATED', idempotencyKey: KEY });
				const during = await pay();
				expect(during.status).toBe(409);
				expect(during.body.error.code).toBe('IDEMPOTENCY_IN_PROGRESS');
				expect(during.headers['retry-after']).toBe('1');

				const failure = { code: 'GATEWAY_TIMEOUT', message: 'No answer', gatewayCode: 'sim_bravo' };
				await Payment.updateOne({ _id: stuck._id }, { $set: { status: 'FAILED', failure } });
				const after = await pay();
				expect(after.status).toBe(200);
				expect(after.wire).toMatchObject({ status: false, transaction_id: stuck._id, error_code: 'GATEWAY_TIMEOUT' });
				expect(await Payment.countDocuments()).toBe(1);
			});

			it('a key older than its lifetime, or of another merchant, creates a new payment', async () => {
				const createdAt = new Date(Date.now() - config.idempotency.ttlMs - 1000);
				await createPayment(team.merchant._id, { ...CARD, idempotencyKey: KEY, createdAt });
				await createPayment('mer_other', { ...CARD, idempotencyKey: KEY });
				expect((await pay()).status).toBe(200);
				expect(await Payment.countDocuments()).toBe(3);
			});

			it('two concurrent creations with one key insert one payment', async () => {
				const paymentService = require('./service.js');
				const ctx = { ...systemContext('req_race', 'test'), idempotencyKey: KEY };
				const results = await Promise.allSettled(
					Array.from({ length: 5 }, () => paymentService.createPayment(team.merchant._id, CARD, ctx))
				);
				expect(await Payment.countDocuments()).toBe(1);
				const ids = results.filter((item) => item.status === 'fulfilled').map((item) => item.value.data._id);
				expect(new Set(ids).size).toBe(1);
				for (const { reason } of results.filter((item) => item.status === 'rejected')) {
					expect(reason.code).toBe('IDEMPOTENCY_IN_PROGRESS');
				}
				expect(gateways.sim_bravo.calls.authorize).toHaveLength(1);
			});

			it('a client that disconnects during authorize: 409, then the replay, one payment', async () => {
				const hold = holdAuthorize();
				const server = require('../../app.js').listen(0);
				const client = new AbortController();
				const aborted = fetch(`http://127.0.0.1:${server.address().port}/api/v1/payments`, {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						'X-Merchant-Id': team.merchant._id,
						'X-Merchant-Secret': team.apiKeySecret,
						'Idempotency-Key': KEY,
					},
					body: JSON.stringify(CARD),
					signal: client.signal,
				}).catch((error) => error.name);
				await hold.reached;
				client.abort();
				expect(await aborted).toBe('AbortError');
				// Resolves when the server has seen the connection close.
				await new Promise((resolve) => server.close(resolve));
				const during = await pay();
				expect(during.status).toBe(409);
				expect(during.body.error.code).toBe('IDEMPOTENCY_IN_PROGRESS');

				hold.open();
				for (let i = 0; i < 400 && (await IdempotencyKey.countDocuments({ state: 'COMPLETED' })) === 0; i++) {
					await sleep(5);
				}
				const replay = await pay();
				expect(replay.status).toBe(200);
				expect(replay.headers['idempotent-replayed']).toBe('true');
				expect(await Payment.countDocuments()).toBe(1);
				expect(gateways.sim_bravo.calls.authorize).toHaveLength(1);
			});
		});
	});

	describe('acquirer session timeout (sessionTimeout of the merchant acquirer entry)', () => {
		const config = require('../../config.js');
		const credentialDBO = require('../../database/dbo/merchantGatewayCredentialDBO.js');
		const Job = require('../../database/models/job.js');
		const asyncResolution = require('./asyncResolution.js');
		const { systemContext } = require('../../shared/utils/context.js');

		const HOSTED = { outcome: 'PENDING', gatewayStatus: 'PENDING', nextAction: { type: 'hosted_checkout' } };
		const setTimeoutOf = (gatewayCode, minutes) =>
			credentialDBO.updateFields(team.merchant._id, gatewayCode, { sessionTimeout: minutes });
		const tokenExpirySec = (url) => Number(new URL(url).searchParams.get('token').split('.')[0]);
		const pollJobOf = (paymentId) =>
			Job.findOne({ name: 'payment.poll_status', 'payload.paymentId': paymentId }).lean();

		it('the checkout link and the PENDING payment expire at the entry timeout of the gateway', async () => {
			await setTimeoutOf('sim_bravo', 2);
			gateways.sim_bravo.script('authorize', { ...HOSTED, gatewayRef: 'fake_st_1' });
			const res = await api().post('/api/v1/payments').send(CARD);
			expect(res.body.data).toMatchObject({ status: 'PENDING', gatewayCode: 'sim_bravo', sessionTimeoutSec: 120 });

			const payment = await Payment.findById(res.body.data.id).lean();
			const expiresAt = payment.createdAt.getTime() + 120000;
			expect(payment.pendingExpiresAt.getTime()).toBe(expiresAt);
			// The link ends with the payment (token expiry in whole seconds).
			expect(tokenExpirySec(payment.nextAction.url)).toBe(Math.floor(expiresAt / 1000));
			expect(new Date(payment.nextAction.expiresAt).getTime()).toBe(Math.floor(expiresAt / 1000) * 1000);
			// The poll budget covers twice the payment's own max age.
			const job = await pollJobOf(payment._id);
			expect(job.maxAttempts).toBe(Math.ceil((2 * 120000) / config.payments.pendingPollMs) + 5);
			const event = await PaymentEvent.findOne({ paymentId: payment._id, type: StepStatus.PAYMENT_PENDING }).lean();
			expect(event.data).toMatchObject({ sessionTimeoutSec: 120 });
		});

		it('0 = PayFlow default: link now + tokenTtlSec, PENDING createdAt + pendingMaxAgeMs (unchanged)', async () => {
			await setTimeoutOf('sim_bravo', 0);
			gateways.sim_bravo.script('authorize', { ...HOSTED, gatewayRef: 'fake_st_0' });
			const before = Math.floor(Date.now() / 1000);
			const res = await api().post('/api/v1/payments').send(CARD);
			const after = Math.floor(Date.now() / 1000);

			const payment = await Payment.findById(res.body.data.id).lean();
			expect(payment.sessionTimeoutSec).toBeNull();
			expect(payment.pendingExpiresAt.getTime()).toBe(payment.createdAt.getTime() + config.payments.pendingMaxAgeMs);
			const linkExpiry = tokenExpirySec(payment.nextAction.url);
			expect(linkExpiry).toBeGreaterThanOrEqual(before + config.checkout.tokenTtlSec);
			expect(linkExpiry).toBeLessThanOrEqual(after + config.checkout.tokenTtlSec);
			const job = await pollJobOf(payment._id);
			expect(job.maxAttempts).toBe(
				Math.ceil((2 * config.payments.pendingMaxAgeMs) / config.payments.pendingPollMs) + 5
			);
		});

		it('after a fallback, the timeout is the one of the gateway the payment is PENDING on', async () => {
			await setTimeoutOf('sim_bravo', 2);
			await setTimeoutOf('sim_alpha', 60);
			gateways.sim_bravo.script('authorize', {
				outcome: 'FAILED',
				retryable: true,
				error: { code: 'GATEWAY_ERROR', message: 'broke' },
			});
			gateways.sim_alpha.script('authorize', { ...HOSTED, gatewayRef: 'fake_st_fb' });
			const res = await api().post('/api/v1/payments').send(CARD);
			expect(res.body.data).toMatchObject({ status: 'PENDING', gatewayCode: 'sim_alpha', sessionTimeoutSec: 3600 });
			const payment = await Payment.findById(res.body.data.id).lean();
			expect(payment.pendingExpiresAt.getTime()).toBe(payment.createdAt.getTime() + 3600000);
			expect(tokenExpirySec(payment.nextAction.url)).toBe(Math.floor((payment.createdAt.getTime() + 3600000) / 1000));
		});

		it('an entry that cannot be read gives the default: the payment is still recorded PENDING, with a warning', async () => {
			await setTimeoutOf('sim_bravo', 2);
			const warn = jest.spyOn(require('../../shared/loggers/AppLogger.js'), 'warn');
			const realFindOne = credentialDBO.findOne;
			// Only the session-timeout read fails (it asks without the secret); the client lookup works.
			const read = jest
				.spyOn(credentialDBO, 'findOne')
				.mockImplementation((merchantId, gatewayCode, options) =>
					options?.withSecret ? realFindOne(merchantId, gatewayCode, options) : Promise.reject(new Error('db down'))
				);
			gateways.sim_bravo.script('authorize', { ...HOSTED, gatewayRef: 'fake_st_err' });
			const before = Math.floor(Date.now() / 1000);
			let readCalls;
			let warnCalls;
			try {
				const res = await api().post('/api/v1/payments').send(CARD);
				expect(res.status).toBe(200);
				expect(res.body.data).toMatchObject({ status: 'PENDING', gatewayCode: 'sim_bravo', sessionTimeoutSec: null });
			} finally {
				// mockRestore() clears the recorded calls: keep them first.
				readCalls = [...read.mock.calls];
				warnCalls = [...warn.mock.calls];
				read.mockRestore();
				warn.mockRestore();
			}
			expect(readCalls).toContainEqual([team.merchant._id, 'sim_bravo']);

			const payment = (await Payment.find({ gatewayRef: 'fake_st_err' }).lean())[0];
			expect(payment).toMatchObject({ status: 'PENDING', sessionTimeoutSec: null });
			expect(payment.pendingExpiresAt.getTime()).toBe(payment.createdAt.getTime() + config.payments.pendingMaxAgeMs);
			expect(tokenExpirySec(payment.nextAction.url)).toBeGreaterThanOrEqual(before + config.checkout.tokenTtlSec);
			expect(warnCalls).toContainEqual([
				expect.objectContaining({ paymentId: payment._id, step: StepStatus.PAYMENT_PENDING }),
				expect.objectContaining({
					message: 'acquirer session timeout could not be read; the default applies',
					gatewayCode: 'sim_bravo',
				}),
			]);
		});

		it('a later edit of the entry does not change a payment in flight; it expires at its own 2 minutes', async () => {
			await setTimeoutOf('sim_bravo', 2);
			gateways.sim_bravo.script('authorize', { ...HOSTED, gatewayRef: 'fake_st_edit' });
			const res = await api().post('/api/v1/payments').send(CARD);
			const created = await Payment.findById(res.body.data.id).lean();

			await setTimeoutOf('sim_bravo', 30);
			const unchanged = await Payment.findById(created._id).lean();
			expect(unchanged).toMatchObject({ sessionTimeoutSec: 120, pendingExpiresAt: created.pendingExpiresAt });
			expect(unchanged.nextAction.url).toBe(created.nextAction.url);

			// 3 minutes old: past its own 2-minute timeout (the entry now says 30).
			await Payment.collection.updateOne(
				{ _id: created._id },
				{ $set: { createdAt: new Date(Date.now() - 3 * 60000) } }
			);
			gateways.sim_bravo.script('fetchStatus', {
				outcome: 'PENDING',
				gatewayStatus: 'PENDING',
				gatewayRef: 'fake_st_edit',
			});
			const outcome = await asyncResolution.pollPendingPayment(created._id, systemContext('test', 'test'));
			expect(outcome).toEqual({ resolved: true, status: 'FAILED' });
			const failed = await Payment.findById(created._id).lean();
			expect(failed.failure).toMatchObject({ code: 'PENDING_EXPIRED' });
			expect(failed.failure.message).toContain('2-minute session timeout');
		});
	});

	describe('capture and cancel', () => {
		const authorized = () =>
			createPayment(team.merchant._id, { status: PaymentStatus.AUTHORIZED, captureMode: 'manual' });

		it('captures an authorized payment fully', async () => {
			const payment = await authorized();
			const res = await api().post(`/api/v1/payments/${payment._id}/capture`).send({});

			expect(res.status).toBe(200);
			expect(res.body.data).toMatchObject({ status: 'CAPTURED', amountCaptured: 500000, fees: { totalFee: 11250 } });
			expect(gateways.sim_bravo.calls.capture[0]).toMatchObject({ gatewayRef: payment.gatewayRef, amount: 500000 });
			expect(mocks.postCapture).toHaveBeenCalledWith(
				expect.objectContaining({ amount: 500000, gatewayFee: 10000, platformFee: 1250 }),
				expect.objectContaining({ session: expect.anything() })
			);
			expect(webhookTypes()).toEqual(['payment.captured']);
		});

		it('captures part of the authorization', async () => {
			const payment = await authorized();
			const res = await api().post(`/api/v1/payments/${payment._id}/capture`).send({ amount: 200000 });
			expect(res.body.data).toMatchObject({ status: 'CAPTURED', amountAuthorized: 500000, amountCaptured: 200000 });
		});

		it('books what the gateway reports as captured, not what was asked', async () => {
			const payment = await authorized();
			// The gateway answers from a capture that already happened in full (a retry, an account
			// that captures on its own).
			gateways.sim_bravo.script('capture', { amount: 500000, fee: 10000 });
			const res = await api().post(`/api/v1/payments/${payment._id}/capture`).send({ amount: 200000 });
			expect(res.status).toBe(200);
			expect(res.body.data).toMatchObject({ status: 'CAPTURED', amountCaptured: 500000 });
			expect(mocks.postCapture).toHaveBeenCalledWith(
				expect.objectContaining({ amount: 500000, gatewayFee: 10000 }),
				expect.objectContaining({ session: expect.anything() })
			);
		});

		it('refuses a partial capture before the call when the gateway only captures in full', async () => {
			const payment = await authorized();
			Object.defineProperty(gateways.sim_bravo, 'supportsPartialCapture', { value: false, configurable: true });
			try {
				const partial = await api().post(`/api/v1/payments/${payment._id}/capture`).send({ amount: 200000 });
				expect(partial.status).toBe(422);
				expect(partial.body.error).toMatchObject({
					code: 'CAPTURE_AMOUNT_INVALID',
					details: { amount: 200000, amountAuthorized: 500000, partialCaptureSupported: false },
				});
				expect(gateways.sim_bravo.calls.capture).toHaveLength(0);
				expect((await Payment.findById(payment._id).lean()).status).toBe('AUTHORIZED');

				const full = await api().post(`/api/v1/payments/${payment._id}/capture`).send({ amount: 500000 });
				expect(full.status).toBe(200);
				expect(full.body.data).toMatchObject({ status: 'CAPTURED', amountCaptured: 500000 });
			} finally {
				delete gateways.sim_bravo.supportsPartialCapture;
			}
		});

		it('rejects a capture above the authorized amount', async () => {
			const payment = await authorized();
			const res = await api().post(`/api/v1/payments/${payment._id}/capture`).send({ amount: 500001 });
			expect(res.status).toBe(422);
			expect(res.body.error.code).toBe('CAPTURE_AMOUNT_INVALID');
			expect(gateways.sim_bravo.calls.capture).toHaveLength(0);
		});

		it('rejects capturing twice (also when both requests race)', async () => {
			const payment = await authorized();
			const [a, b] = await Promise.all([
				api().post(`/api/v1/payments/${payment._id}/capture`).send({}),
				api().post(`/api/v1/payments/${payment._id}/capture`).send({}),
			]);
			expect([a.status, b.status].sort()).toEqual([200, 409]);
			const conflict = a.status === 409 ? a : b;
			expect(conflict.body.error).toMatchObject({ code: 'INVALID_PAYMENT_STATE', details: { status: 'CAPTURED' } });
			expect(gateways.sim_bravo.calls.capture).toHaveLength(1);
			expect(mocks.postCapture).toHaveBeenCalledTimes(1);

			const again = await api().post(`/api/v1/payments/${payment._id}/capture`).send({});
			expect(again.status).toBe(409);
		});

		it('answers 502 and keeps the payment AUTHORIZED when the gateway refuses the capture', async () => {
			const payment = await authorized();
			gateways.sim_bravo.script('capture', {
				outcome: 'FAILED',
				retryable: true,
				error: { code: 'GATEWAY_ERROR', message: 'try later' },
			});
			const res = await api().post(`/api/v1/payments/${payment._id}/capture`).send({});
			expect(res.status).toBe(502);
			expect(res.body.error).toMatchObject({
				code: 'GATEWAY_ERROR',
				details: { gatewayCode: 'sim_bravo', errorCode: 'GATEWAY_ERROR' },
			});
			expect((await Payment.findById(payment._id).lean()).status).toBe('AUTHORIZED');
			const types = (await PaymentEvent.find({ paymentId: payment._id }).lean()).map((event) => event.type);
			expect(types).toContain(StepStatus.CAPTURE_FAILED);
		});

		it('cancels the payment (no booking) when the capture finds the authorization released', async () => {
			const payment = await authorized();
			const released = {
				outcome: 'FAILED',
				gatewayStatus: 'VOIDED',
				retryable: false,
				error: { code: 'INVALID_STATE', message: 'released without a capture' },
			};
			gateways.sim_bravo.script('capture', released).script('fetchStatus', released);

			const res = await api().post(`/api/v1/payments/${payment._id}/capture`).send({});

			expect(res.status).toBe(409);
			expect(res.body.error).toMatchObject({
				code: 'INVALID_PAYMENT_STATE',
				details: { status: 'CANCELLED', reason: 'AUTHORIZATION_RELEASED' },
			});
			const current = await Payment.findById(payment._id).lean();
			expect(current).toMatchObject({ status: 'CANCELLED', amountCaptured: 0 });
			expect(mocks.postCapture).not.toHaveBeenCalled();
			expect(webhookTypes()).toEqual(['payment.cancelled']);
			const types = (await PaymentEvent.find({ paymentId: payment._id }).lean()).map((event) => event.type);
			expect(types).toEqual(expect.arrayContaining([StepStatus.CAPTURE_FAILED, StepStatus.PAYMENT_CANCELLED]));
		});

		it('keeps the payment AUTHORIZED when only the capture (not a status read) says released', async () => {
			const payment = await authorized();
			gateways.sim_bravo
				.script('capture', {
					outcome: 'FAILED',
					gatewayStatus: 'VOIDED',
					retryable: false,
					error: { code: 'INVALID_STATE', message: 'released' },
				})
				.script('fetchStatus', { outcome: 'TIMEOUT' });
			const res = await api().post(`/api/v1/payments/${payment._id}/capture`).send({});
			expect(res.status).toBe(502);
			expect((await Payment.findById(payment._id).lean()).status).toBe('AUTHORIZED');
			expect(webhookTypes()).toEqual([]);
		});

		it('voids an authorized payment', async () => {
			const payment = await authorized();
			const res = await api().post(`/api/v1/payments/${payment._id}/cancel`).send({ reason: 'customer left' });
			expect(res.status).toBe(200);
			expect(res.body.data.status).toBe('CANCELLED');
			expect(res.body.data.cancelledAt).toBeTruthy();
			expect(gateways.sim_bravo.calls.voidPayment).toHaveLength(1);
			expect(mocks.postCapture).not.toHaveBeenCalled();
			expect(webhookTypes()).toEqual(['payment.cancelled']);
		});

		it.each([PaymentStatus.PENDING, PaymentStatus.AUTHORIZED])(
			'cancelling a %s payment clears the last acquirer answer, also in the webhook',
			async (status) => {
				const cleared = { acquirerCode: null, statusCode: null, statusMessage: null, supplierMessage: null };
				const payment = await createPayment(team.merchant._id, {
					status,
					captureMode: 'manual',
					gatewayRef: 'fake_cleared',
					acquirerCode: 'held_00',
					statusCode: status,
					statusMessage: 'The amount is held.',
					supplierMessage: 'Approved',
				});
				const res = await api().post(`/api/v1/payments/${payment._id}/cancel`).send({});
				expect(res.body.data).toMatchObject({ status: 'CANCELLED', ...cleared });
				expect(await Payment.findById(payment._id).lean()).toMatchObject(cleared);
				expect(mocks.dispatch.mock.calls[0][0].data.payment).toMatchObject({ status: 'CANCELLED', ...cleared });
			}
		);

		it('refuses to void a captured payment', async () => {
			const payment = await createPayment(team.merchant._id);
			const res = await api().post(`/api/v1/payments/${payment._id}/cancel`).send({});
			expect(res.status).toBe(409);
			expect(res.body.error).toMatchObject({ code: 'INVALID_PAYMENT_STATE', details: { status: 'CAPTURED' } });
			expect(gateways.sim_bravo.calls.voidPayment).toHaveLength(0);
		});

		it("answers 404 for another merchant's payment", async () => {
			const other = await createMerchantWithTeam();
			const payment = await createPayment(other.merchant._id, { status: PaymentStatus.AUTHORIZED });
			for (const action of ['capture', 'cancel']) {
				const res = await api().post(`/api/v1/payments/${payment._id}/${action}`).send({});
				expect(res.status).toBe(404);
				expect(res.body.error).toMatchObject({ code: 'NOT_FOUND', details: { resource: 'Payment', id: payment._id } });
			}
			expect((await api().get(`/api/v1/payments/${payment._id}`)).status).toBe(404);
		});
	});

	describe('applyGatewayEvent', () => {
		const paymentService = require('./service.js');

		it('finishes a PENDING payment once, however often the event arrives', async () => {
			const payment = await createPayment(team.merchant._id, {
				status: PaymentStatus.PENDING,
				gatewayRef: 'fake_ref_1',
			});
			const event = {
				gatewayCode: 'sim_bravo',
				eventId: 'fake_ref_1:payment.captured',
				type: 'payment.captured',
				gatewayRef: 'fake_ref_1',
				paymentId: null,
				amount: 500000,
				fee: 10000,
			};

			const first = await paymentService.applyGatewayEvent(event);
			const second = await paymentService.applyGatewayEvent(event);

			expect(first.data).toEqual({ applied: true, paymentId: payment._id, refundId: null, reason: null });
			expect(second.data).toMatchObject({ applied: false, reason: 'ALREADY_FINAL' });
			expect((await Payment.findById(payment._id).lean()).status).toBe('CAPTURED');
			expect(mocks.postCapture).toHaveBeenCalledTimes(1);
			const timeline = await PaymentEvent.find({ paymentId: payment._id }).lean();
			expect(timeline.map((item) => item.type)).toEqual([
				StepStatus.GATEWAY_CALLBACK_RECEIVED,
				StepStatus.PAYMENT_CAPTURED,
			]);
			expect(timeline[1].actor).toEqual({ type: 'gateway', id: 'sim_bravo' });
		});

		it('reports unknown payments, gateway mismatches and unsupported events without failing', async () => {
			const payment = await createPayment(team.merchant._id, {
				status: PaymentStatus.PENDING,
				gatewayRef: 'fake_ref_2',
			});
			const notFound = await paymentService.applyGatewayEvent({
				gatewayCode: 'sim_bravo',
				type: 'payment.failed',
				gatewayRef: 'unknown',
			});
			const mismatch = await paymentService.applyGatewayEvent({
				gatewayCode: 'sim_alpha',
				type: 'payment.failed',
				gatewayRef: 'fake_ref_2',
				paymentId: payment._id,
			});
			const unsupported = await paymentService.applyGatewayEvent({
				gatewayCode: 'sim_bravo',
				type: 'refund.processed',
			});
			expect(notFound.data.reason).toBe('PAYMENT_NOT_FOUND');
			expect(mismatch.data.reason).toBe('GATEWAY_MISMATCH');
			expect(unsupported.data.reason).toBe('UNSUPPORTED_EVENT');
			expect((await Payment.findById(payment._id).lean()).status).toBe('PENDING');
		});

		it('fails a PENDING payment on payment.failed', async () => {
			const payment = await createPayment(team.merchant._id, {
				status: PaymentStatus.PENDING,
				gatewayRef: 'fake_ref_3',
			});
			const result = await paymentService.applyGatewayEvent({
				gatewayCode: 'sim_bravo',
				type: 'payment.failed',
				gatewayRef: 'fake_ref_3',
				paymentId: payment._id,
				error: { code: 'AUTHENTICATION_FAILED', message: '3DS failed' },
			});
			expect(result.data.applied).toBe(true);
			expect(await Payment.findById(payment._id).lean()).toMatchObject({
				status: 'FAILED',
				failure: { code: 'AUTHENTICATION_FAILED', retryable: false },
			});
			expect(webhookTypes()).toEqual(['payment.failed']);
		});
	});

	describe('GET /api/v1/payments', () => {
		it("lists only the key's merchant with filters and pagination", async () => {
			const other = await createMerchantWithTeam();
			await createPayment(other.merchant._id);
			await createPayment(team.merchant._id, { amount: 1000, orderId: 'A-1' });
			await createPayment(team.merchant._id, { amount: 2000, method: 'upi', status: PaymentStatus.FAILED });
			await createPayment(team.merchant._id, { amount: 3000 });

			const all = await api().get('/api/v1/payments?limit=2&sort=amount');
			expect(all.status).toBe(200);
			expect(all.body.data.map((item) => item.amount)).toEqual([1000, 2000]);
			expect(all.body.pagination).toEqual({ currentPage: 1, limit: 2, totalPages: 2, totalItems: 3 });

			const failed = await api().get('/api/v1/payments?status=FAILED,CANCELLED');
			expect(failed.body.data).toHaveLength(1);
			const byOrder = await api().get('/api/v1/payments?orderId=A-1');
			expect(byOrder.body.data.map((item) => item.amount)).toEqual([1000]);

			expect((await api().get('/api/v1/payments?sort=status')).status).toBe(400);
			expect((await api().get('/api/v1/payments?status=NOPE')).status).toBe(400);
		});
	});

	describe('panel /core/payments', () => {
		it('lists with every filter and searches by id, order id, gateway ref and email', async () => {
			const a = await createPayment(team.merchant._id, {
				amount: 1000,
				orderId: 'ORD-9',
				customer: { email: 'asha@example.com' },
				source: 'panel',
			});
			await createPayment(team.merchant._id, { amount: 5000, gatewayCode: 'sim_alpha', method: 'upi' });
			await createPayment(team.merchant._id, { amount: 9000, currency: 'USD', gatewayCode: 'sim_charlie' });
			const client = asUser(team.user2);

			const check = async (query, expected) => {
				const res = await client.get(`/core/payments?${query}`);
				expect(res.status).toBe(200);
				expect(res.body.data.map((item) => item.amount).sort((x, y) => x - y)).toEqual(expected);
			};
			await check('', [1000, 5000, 9000]);
			await check('gatewayCode=sim_alpha,sim_charlie', [5000, 9000]);
			await check('method=upi', [5000]);
			await check('currency=usd', [9000]);
			await check('source=panel', [1000]);
			await check('amountMin=2000&amountMax=9000', [5000, 9000]);
			await check(`q=${a._id}`, [1000]);
			await check('q=ORD-9', [1000]);
			await check(`q=${a.gatewayRef}`, [1000]);
			await check('q=ASHA@', [1000]);
			await check(`from=${new Date(Date.now() + 60000).toISOString()}`, []);

			expect((await client.get('/core/payments?amountMin=5&amountMax=1')).status).toBe(400);
			expect((await client.get('/core/payments?sort=-status')).status).toBe(200);
		});

		it('returns the detail with attempts, events, refunds and the routing decision', async () => {
			const created = await api().post('/api/v1/payments').send(CARD);
			const res = await asUser(team.user).get(`/core/payments/${created.body.data.id}`);

			expect(res.status).toBe(200);
			expect(res.body.data).toMatchObject({ id: created.body.data.id, status: 'CAPTURED', refunds: [] });
			expect(res.body.data.attempts).toHaveLength(1);
			expect(res.body.data.events.map((event) => event.type)[0]).toBe(StepStatus.PAYMENT_CREATED);
			expect(res.body.data.routing.candidates).toHaveLength(3);

			const attempts = await asUser(team.user).get(`/core/payments/${created.body.data.id}/attempts`);
			expect(attempts.body.data[0]).toMatchObject({ sequence: 1, gatewayCode: 'sim_bravo' });
			const events = await asUser(team.user).get(`/core/payments/${created.body.data.id}/events`);
			expect(events.body.data).toHaveLength(5);
		});

		it('creates a test payment from the panel (source panel, created by the user, activity logged)', async () => {
			const res = await asUser(team.user2).post('/core/payments').set('Idempotency-Key', 'panel-1').send(CARD);
			expect(res.status).toBe(201);
			expect(res.body.data).toMatchObject({
				status: 'CAPTURED',
				source: 'panel',
				createdBy: { type: 'user', id: team.user2._id },
			});
			const activity = await ActivityLog.findOne({ action: 'payment.created' }).lean();
			expect(activity).toMatchObject({ resourceId: res.body.data.id, merchantId: team.merchant._id });
		});

		it('requires an admin to pick a merchant before creating a payment', async () => {
			const admin = await createAdmin();
			const res = await asUser(admin).post('/core/payments').send(CARD);
			expect(res.status).toBe(400);
			expect(res.body.error.code).toBe('MERCHANT_REQUIRED');

			const scoped = await asUser(admin, { merchantId: team.merchant._id }).post('/core/payments').send(CARD);
			expect(scoped.status).toBe(201);
			expect(scoped.body.data.merchantId).toBe(team.merchant._id);
		});

		it('lets an unscoped admin see every merchant', async () => {
			const other = await createMerchantWithTeam();
			await createPayment(other.merchant._id);
			await createPayment(team.merchant._id);
			const admin = await createAdmin();
			const res = await asUser(admin).get('/core/payments');
			expect(res.body.pagination.totalItems).toBe(2);
			const scoped = await asUser(admin, { merchantId: other.merchant._id }).get('/core/payments');
			expect(scoped.body.pagination.totalItems).toBe(1);
		});

		it("refuses another merchant's payment to everybody", async () => {
			const payment = await createPayment(team.merchant._id, { status: PaymentStatus.AUTHORIZED });

			const other = await createMerchantWithTeam();
			const foreign = await asUser(other.user).get(`/core/payments/${payment._id}`);
			expect(foreign.status).toBe(404);
			const foreignCapture = await asUser(other.user).post(`/core/payments/${payment._id}/capture`).send({});
			expect(foreignCapture.status).toBe(404);
			const sneaky = await asUser(other.user, { merchantId: team.merchant._id }).get(`/core/payments/${payment._id}`);
			expect(sneaky.status).toBe(403);
			expect((await asUser(team.user).get('/core/payments/not-an-id')).status).toBe(400);
		});

		it('captures and cancels from the panel with activity entries', async () => {
			const first = await createPayment(team.merchant._id, { status: PaymentStatus.AUTHORIZED });
			const second = await createPayment(team.merchant._id, { status: PaymentStatus.AUTHORIZED });
			expect((await asUser(team.user).post(`/core/payments/${first._id}/capture`).send({})).status).toBe(200);
			expect((await asUser(team.user).post(`/core/payments/${second._id}/cancel`).send({})).status).toBe(200);
			const actions = (await ActivityLog.find({}).lean()).map((item) => item.action).sort();
			expect(actions).toEqual(['payment.cancelled', 'payment.captured']);
		});

		it('syncs a PENDING payment with the gateway', async () => {
			const payment = await createPayment(team.merchant._id, {
				status: PaymentStatus.PENDING,
				gatewayRef: 'fake_sync',
			});
			gateways.sim_bravo.script('fetchStatus', {
				outcome: 'SUCCESS',
				gatewayStatus: 'AUTHORIZED',
				gatewayRef: 'fake_sync',
				amount: 500000,
			});
			const res = await asUser(team.user2).post(`/core/payments/${payment._id}/sync`).send();
			expect(res.status).toBe(200);
			expect(res.body.data.status).toBe('AUTHORIZED');
			const synced = await PaymentEvent.findOne({ paymentId: payment._id, type: StepStatus.STATUS_SYNCED }).lean();
			expect(synced.data).toMatchObject({ gatewayStatus: 'AUTHORIZED', changed: true });

			const created = await createPayment(team.merchant._id, { status: PaymentStatus.CREATED, gatewayCode: null });
			const refused = await asUser(team.user2).post(`/core/payments/${created._id}/sync`).send();
			expect(refused.status).toBe(409);
		});

		it('sync cancels an AUTHORIZED payment whose authorization the gateway released', async () => {
			const payment = await createPayment(team.merchant._id, {
				status: PaymentStatus.AUTHORIZED,
				captureMode: 'manual',
			});
			gateways.sim_bravo.script('fetchStatus', {
				outcome: 'FAILED',
				gatewayStatus: 'VOIDED',
				retryable: false,
				error: { code: 'INVALID_STATE', message: 'released without a capture' },
			});
			const res = await asUser(team.user2).post(`/core/payments/${payment._id}/sync`).send();
			expect(res.status).toBe(200);
			expect(res.body.data.status).toBe('CANCELLED');
			expect(webhookTypes()).toEqual(['payment.cancelled']);
			const synced = await PaymentEvent.findOne({ paymentId: payment._id, type: StepStatus.STATUS_SYNCED }).lean();
			expect(synced).toMatchObject({
				fromStatus: 'AUTHORIZED',
				toStatus: 'CANCELLED',
				data: { gatewayStatus: 'VOIDED', changed: true },
			});
		});

		const sync = (payment) => asUser(team.user2).post(`/core/payments/${payment._id}/sync`).send();

		it('sync books an AUTHORIZED payment the gateway captured, at the amount it reports, once', async () => {
			const payment = await createPayment(team.merchant._id, {
				status: PaymentStatus.AUTHORIZED,
				captureMode: 'manual',
			});
			const partial = { outcome: 'SUCCESS', gatewayStatus: 'CAPTURED', amount: 200000, fee: 4000 };
			gateways.sim_bravo.script('fetchStatus', partial, partial);

			const res = await sync(payment);
			expect(res.status).toBe(200);
			expect(res.body.data).toMatchObject({ status: 'CAPTURED', amountCaptured: 200000, fees: { gatewayFee: 4000 } });
			expect((await sync(payment)).body.message).toBe('Payment is up to date');

			expect(mocks.postCapture.mock.calls.map(([input]) => input.amount)).toEqual([200000]);
			expect(webhookTypes()).toEqual(['payment.captured']);
			const captured = await PaymentEvent.findOne({ paymentId: payment._id, type: StepStatus.PAYMENT_CAPTURED }).lean();
			expect(captured.data).toMatchObject({ reportedAmount: 200000, amountAuthorized: 500000 });
		});

		describe('sync of a FAILED or CANCELLED payment', () => {
			const closed = (status) => createPayment(team.merchant._id, { status, gatewayRef: 'fake_closed' });
			const CAPTURED = { outcome: 'SUCCESS', gatewayStatus: 'CAPTURED', amount: 500000 };
			const reversals = () => Job.find({ name: JobNames.PAYMENT_REVERSE_LATE_CHARGE }).lean();

			it.each([PaymentStatus.FAILED, PaymentStatus.CANCELLED])(
				'queues one reversal of a charge found on a %s payment, and starts a dead one again',
				async (status) => {
					const payment = await closed(status);
					gateways.sim_bravo.script('fetchStatus', CAPTURED, CAPTURED, CAPTURED, CAPTURED);

					const res = await sync(payment);
					expect(res.status).toBe(200);
					expect(res.body.data.status).toBe(status);
					expect(res.body.message).toContain('Its reversal is queued');
					const synced = await PaymentEvent.findOne({ type: StepStatus.STATUS_SYNCED }).lean();
					expect(synced.data).toMatchObject({ changed: false, lateCharge: true });
					await sync(payment);
					expect(await reversals()).toMatchObject([{ status: 'QUEUED' }]);

					await Job.updateOne({ name: JobNames.PAYMENT_REVERSE_LATE_CHARGE }, { $set: { status: 'DEAD' } });
					expect((await sync(payment)).body.message).toContain('Its reversal is queued');
					expect(await reversals()).toMatchObject([{ status: 'QUEUED' }]);

					await queue.runUntilIdle({ ignoreRunAt: true, names: [JobNames.PAYMENT_REVERSE_LATE_CHARGE] });
					expect(gateways.sim_bravo.calls.voidPayment).toHaveLength(1);
					expect((await sync(payment)).body.message).toContain('It was already reversed');
					expect(mocks.postCapture).not.toHaveBeenCalled();
					expect(mocks.dispatch).not.toHaveBeenCalled();
				}
			);

			it('does nothing when the gateway only holds an authorization', async () => {
				const payment = await closed(PaymentStatus.CANCELLED);
				gateways.sim_bravo.script('fetchStatus', { outcome: 'SUCCESS', gatewayStatus: 'AUTHORIZED', amount: 500000 });
				const res = await sync(payment);
				expect(res.body).toMatchObject({ message: 'Payment is up to date', data: { status: 'CANCELLED' } });
				expect(await reversals()).toEqual([]);
			});
		});

		describe('sync and PENDING refunds', () => {
			const withPendingRefunds = async (count) => {
				const payment = await createPayment(team.merchant._id);
				gateways.sim_bravo.script('refund', ...Array(count).fill({ outcome: 'PENDING', gatewayStatus: 'PENDING' }));
				for (let index = 0; index < count; index++) {
					const res = await api().post(`/api/v1/payments/${payment._id}/refunds`).send({ amount: 100000 });
					expect(res.body.data.status).toBe('PENDING');
				}
				return payment;
			};

			it('finishes a pending refund and answers the payment as it is afterwards', async () => {
				const payment = await withPendingRefunds(1);
				const res = await sync(payment);
				expect(res.status).toBe(200);
				expect(res.body.message).toBe('Payment is up to date. Pending refunds: 1 of 1 finished');
				expect(res.body.data).toMatchObject({ status: 'PARTIALLY_REFUNDED', amountRefunded: 100000 });
				expect(await Refund.findOne({ paymentId: payment._id }).lean()).toMatchObject({ status: 'PROCESSED' });
				expect(mocks.postRefund).toHaveBeenCalledTimes(1);

				expect((await sync(payment)).body.message).toBe('Payment is up to date');
				expect(mocks.postRefund).toHaveBeenCalledTimes(1);
			});

			it('one refund that cannot be asked about stops neither the sync nor the other refund', async () => {
				const payment = await withPendingRefunds(2);
				jest.spyOn(gateways.sim_bravo, 'fetchRefundStatus').mockRejectedValueOnce(new Error('no answer'));
				const res = await sync(payment);
				expect(res.status).toBe(200);
				expect(res.body.message).toContain('Pending refunds: 1 of 2 finished');
				expect(await Refund.countDocuments({ paymentId: payment._id, status: 'PENDING' })).toBe(1);
			});

			it('a refund whose payment is locked meanwhile is left to its poll job', async () => {
				const payment = await withPendingRefunds(1);
				jest
					.spyOn(refundService, 'pollRefundStatus')
					.mockRejectedValue(new ApiError(409, 'The payment is busy', 'RESOURCE_LOCKED'));
				const res = await sync(payment);
				expect(res.status).toBe(200);
				expect(res.body.message).toContain('Pending refunds: 0 of 1 finished');
			});
		});
	});
});
