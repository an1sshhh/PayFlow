/**
 * Cross-module scenario: one merchant's whole life on the platform, through the public HTTP
 * surfaces only, with the REAL modules and the REAL simulated gateways (no fakes, no spies).
 *
 *   register -> login -> API key -> webhook endpoint -> routing rule
 *   -> payments (routing decision, idempotent replay, fallback on a forced-down gateway and on a
 *      timeout, a pending payment resolved by the asynchronous gateway callback)
 *   -> manual capture -> partial refund x2 -> refund of the remainder
 *   -> signed webhook deliveries, retried after a failure
 *   -> ledger trial balance and merchant balance -> settlement -> clean reconciliation
 *   -> injected discrepancy found by the next reconciliation.
 *
 * The steps share state and run in order (one database for the file).
 */
const { registerSimulatedGateways, setSimulatorSettings, SIM_CALLBACK_JOB } = require('./fixtures/simulatedGateway');
const { api, asUser, createAdmin, createGateways, startWebhookReceiver, useTestDb } = require('./helpers');
const GatewayTransaction = require('../src/database/models/gatewayTransaction.js');
const InboundGatewayEvent = require('../src/database/models/inboundGatewayEvent.js');
const LedgerTransaction = require('../src/database/models/ledgerTransaction.js');
const Payment = require('../src/database/models/payment.js');
const PaymentAttempt = require('../src/database/models/paymentAttempt.js');
const WebhookDelivery = require('../src/database/models/webhookDelivery.js');
const { queue } = require('../src/shared/queue/index.js');
const { verifySignature } = require('../src/shared/utils/crypto.js');
const { sleep } = require('../src/shared/utils/sleep.js');
const { JobNames } = require('../src/types/jobNames.js');

const PASSWORD = 'Flow@Test123';
const EMAIL = 'founder@lifecycle.example';
const CARD = { method: 'card', methodDetails: { cardNetwork: 'visa', cardLast4: '4242' } };

/** Runs webhook.deliver jobs (waiting out the short test retry delays) until no delivery is open. */
async function deliverAllWebhooks(maxRounds = 60) {
	for (let round = 0; round < maxRounds; round++) {
		await queue.runUntilIdle({ names: [JobNames.WEBHOOK_DELIVER] });
		const open = await WebhookDelivery.find({ status: { $in: ['PENDING', 'RETRYING', 'DELIVERING'] } }).lean();
		if (open.length === 0) return;
		const nextAt = Math.min(...open.map((delivery) => new Date(delivery.nextAttemptAt || Date.now()).getTime()));
		await sleep(Math.max(10, nextAt - Date.now() + 10));
	}
	throw new Error('webhook deliveries did not finish');
}

describe('payment lifecycle across every module', () => {
	useTestDb('lifecycle');
	beforeAll(() => registerSimulatedGateways());

	let admin;
	let receiver;
	const state = {};

	/** Panel client with the merchant owner's access token. */
	const owner = () => ({
		get: (url) => api().get(url).set('Authorization', `Bearer ${state.accessToken}`),
		post: (url) => api().post(url).set('Authorization', `Bearer ${state.accessToken}`),
		patch: (url) => api().patch(url).set('Authorization', `Bearer ${state.accessToken}`),
	});
	/** Merchant server client with the API key created in the flow. */
	const merchantApi = (method, url) => api()[method](url).set('X-API-Key', state.apiKeySecret);

	beforeAll(async () => {
		await createGateways();
		admin = await createAdmin();
		// The merchant's endpoint refuses the first delivery of every event, then accepts it.
		const seenEvents = new Set();
		receiver = await startWebhookReceiver((request) => {
			const eventId = request.headers['x-payflow-event-id'];
			if (!seenEvents.has(eventId)) {
				seenEvents.add(eventId);
				return { status: 503, body: 'try again' };
			}
			return { status: 200, body: 'ok' };
		});
	});

	afterAll(async () => {
		if (receiver) await receiver.close();
	});

	it('registers a merchant and signs its owner in', async () => {
		const register = await api()
			.post('/core/auth/register')
			.send({ merchantName: 'Lifecycle Traders', email: EMAIL, password: PASSWORD, name: 'Lifecycle Founder' });
		expect(register.status).toBe(201);
		expect(register.body.data.user.role).toBe('owner');
		state.merchantId = register.body.data.user.merchantId;
		expect(state.merchantId).toMatch(/^mer_/);

		const login = await api().post('/core/auth/login').send({ email: EMAIL, password: PASSWORD });
		expect(login.status).toBe(200);
		expect(login.body.data.merchant.id).toBe(state.merchantId);
		state.accessToken = login.body.data.tokens.accessToken;

		const me = await owner().get('/core/auth/me');
		expect(me.status).toBe(200);
		expect(me.body.data.user.email).toBe(EMAIL);
	});

	it('creates an API key whose secret is shown once', async () => {
		const res = await owner().post('/core/api-keys').send({ name: 'Checkout backend' });
		expect(res.status).toBe(201);
		expect(res.body.data.secret).toMatch(/^pf_sk_/);
		state.apiKeySecret = res.body.data.secret;

		const list = await owner().get('/core/api-keys');
		expect(list.body.data).toHaveLength(1);
		expect(list.body.data[0].secret).toBeUndefined();
	});

	it('registers a webhook endpoint for every event', async () => {
		const res = await owner()
			.post('/core/webhooks/endpoints')
			.send({ url: receiver.url, events: ['*'] });
		expect(res.status).toBe(201);
		expect(res.body.data.secret).toMatch(/^whsec_/);
		state.webhookSecret = res.body.data.secret;
	});

	it('configures a routing rule and previews it in the simulator', async () => {
		const res = await owner()
			.post('/core/routing/rules')
			.send({
				name: 'Cards prefer sim_charlie',
				priority: 10,
				conditions: { methods: ['card'] },
				strategy: 'PRIORITY',
				preferredGateways: ['sim_charlie', 'sim_bravo', 'sim_alpha'],
			});
		expect(res.status).toBe(201);
		state.ruleId = res.body.data.id;

		const simulate = await owner().post('/core/routing/simulate').send({ amount: 500000, method: 'card' });
		expect(simulate.status).toBe(200);
		expect(simulate.body.data).toMatchObject({ strategy: 'PRIORITY', source: 'RULE', selected: 'sim_charlie' });
		expect(simulate.body.data.candidates.map((candidate) => candidate.gatewayCode)).toEqual([
			'sim_charlie',
			'sim_bravo',
			'sim_alpha',
		]);
	});

	it('creates a payment with the API key: routing decision recorded, idempotent replay', async () => {
		const body = {
			amount: 500000,
			currency: 'INR',
			...CARD,
			captureMode: 'manual',
			orderId: 'order-1',
			simulate: { outcome: 'SUCCESS' },
		};
		const res = await merchantApi('post', '/api/v1/payments').set('Idempotency-Key', 'order-1-create').send(body);
		expect(res.status).toBe(201);
		expect(res.body.data).toMatchObject({ status: 'AUTHORIZED', gatewayCode: 'sim_charlie', attemptCount: 1 });
		expect(res.body.data.routing).toMatchObject({
			strategy: 'PRIORITY',
			source: 'RULE',
			ruleId: state.ruleId,
			selected: 'sim_charlie',
		});
		state.manualPaymentId = res.body.data.id;

		const replay = await merchantApi('post', '/api/v1/payments').set('Idempotency-Key', 'order-1-create').send(body);
		expect(replay.status).toBe(201);
		expect(replay.headers['idempotent-replayed']).toBe('true');
		expect(replay.body.data.id).toBe(state.manualPaymentId);
		expect(await Payment.countDocuments({ orderId: 'order-1' })).toBe(1);

		const events = await owner().get(`/core/payments/${state.manualPaymentId}/events`);
		expect(events.body.data.map((event) => event.type)).toEqual(
			expect.arrayContaining(['PAYMENT_CREATED', 'ROUTING_DECIDED', 'ATTEMPT_STARTED', 'PAYMENT_AUTHORIZED'])
		);
	});

	it('falls back to the next gateway when the primary is forced down', async () => {
		// The simulated gateways are a test fixture: their behaviour is set through the fixture.
		await setSimulatorSettings('sim_charlie', { forcedDown: true });

		const res = await merchantApi('post', '/api/v1/payments')
			.set('Idempotency-Key', 'order-2-create')
			.send({ amount: 250000, ...CARD, orderId: 'order-2', simulate: { outcome: 'SUCCESS' } });
		expect(res.status).toBe(201);
		expect(res.body.data).toMatchObject({ status: 'CAPTURED', gatewayCode: 'sim_bravo', attemptCount: 2 });
		state.fallbackPaymentId = res.body.data.id;

		const attempts = await PaymentAttempt.find({ paymentId: state.fallbackPaymentId }).sort({ sequence: 1 }).lean();
		expect(attempts.map((attempt) => [attempt.gatewayCode, attempt.status, attempt.isFallback])).toEqual([
			['sim_charlie', 'FAILED', false],
			['sim_bravo', 'SUCCESS', true],
		]);
		expect(attempts[0].error.code).toBe('GATEWAY_UNAVAILABLE');

		await setSimulatorSettings('sim_charlie', { forcedDown: false });
	});

	it('falls back to the next gateway when the primary times out', async () => {
		const res = await merchantApi('post', '/api/v1/payments')
			.set('Idempotency-Key', 'order-3-create')
			.send({
				amount: 120000,
				...CARD,
				orderId: 'order-3',
				simulate: { gateways: { sim_charlie: 'TIMEOUT' }, outcome: 'SUCCESS' },
			});
		expect(res.status).toBe(201);
		expect(res.body.data).toMatchObject({ status: 'CAPTURED', gatewayCode: 'sim_bravo', attemptCount: 2 });

		const attempts = await PaymentAttempt.find({ paymentId: res.body.data.id }).sort({ sequence: 1 }).lean();
		expect(attempts.map((attempt) => attempt.status)).toEqual(['TIMEOUT', 'SUCCESS']);
		// The timed-out attempt is investigated later; the gateway never kept it (no late success).
		await queue.runUntilIdle({ names: [JobNames.PAYMENT_RESOLVE_TIMEOUT], ignoreRunAt: true });
		const resolved = await PaymentAttempt.findById(attempts[0]._id).lean();
		expect(resolved.resolution).toBe('FAILED');
	});

	it('resolves a pending payment through the asynchronous gateway callback', async () => {
		const res = await merchantApi('post', '/api/v1/payments')
			.set('Idempotency-Key', 'order-4-create')
			.send({
				amount: 80000,
				...CARD,
				orderId: 'order-4',
				simulate: { outcome: 'PENDING', pendingResolution: 'SUCCESS' },
			});
		expect(res.status).toBe(201);
		expect(res.body.data.status).toBe('PENDING');
		const paymentId = res.body.data.id;

		// Only the simulator's callback job: the poll job must not be what resolves it.
		await queue.runUntilIdle({ names: [SIM_CALLBACK_JOB], ignoreRunAt: true });

		const payment = await merchantApi('get', `/api/v1/payments/${paymentId}`);
		expect(payment.body.data).toMatchObject({ status: 'CAPTURED', amountCaptured: 80000 });
		const inbound = await InboundGatewayEvent.find({ paymentId }).lean();
		expect(inbound).toHaveLength(1);
		expect(inbound[0]).toMatchObject({ status: 'PROCESSED', type: 'payment.captured' });

		// The poll job that was queued at creation now finds a final payment and does nothing.
		await queue.runUntilIdle({ names: [JobNames.PAYMENT_POLL_STATUS], ignoreRunAt: true });
		expect((await Payment.findById(paymentId).lean()).status).toBe('CAPTURED');
	});

	it('captures the authorized payment manually', async () => {
		const res = await merchantApi('post', `/api/v1/payments/${state.manualPaymentId}/capture`)
			.set('Idempotency-Key', 'order-1-capture')
			.send({});
		expect(res.status).toBe(200);
		expect(res.body.data).toMatchObject({ status: 'CAPTURED', amountCaptured: 500000 });
		expect(res.body.data.fees.gatewayFee).toBeGreaterThan(0);
	});

	it('refunds part, part again, then the remainder', async () => {
		const refund = (key, body) =>
			merchantApi('post', `/api/v1/payments/${state.manualPaymentId}/refunds`)
				.set('Idempotency-Key', key)
				.send({ ...body, simulate: { outcome: 'SUCCESS' } });

		const first = await refund('order-1-refund-1', { amount: 100000, reason: 'one item returned' });
		expect(first.status).toBe(201);
		expect(first.body.data).toMatchObject({ status: 'PROCESSED', amount: 100000 });

		const second = await refund('order-1-refund-2', { amount: 150000 });
		expect(second.body.data).toMatchObject({ status: 'PROCESSED', amount: 150000 });
		let payment = await merchantApi('get', `/api/v1/payments/${state.manualPaymentId}`);
		expect(payment.body.data).toMatchObject({ status: 'PARTIALLY_REFUNDED', amountRefunded: 250000 });

		const rest = await refund('order-1-refund-3', {});
		expect(rest.body.data).toMatchObject({ status: 'PROCESSED', amount: 250000 });
		payment = await merchantApi('get', `/api/v1/payments/${state.manualPaymentId}`);
		expect(payment.body.data).toMatchObject({ status: 'REFUNDED', amountRefunded: 500000, amountRefundPending: 0 });

		const tooMuch = await refund('order-1-refund-4', { amount: 1 });
		expect(tooMuch.status).toBe(409);
		expect(tooMuch.body.error.code).toBe('REFUND_NOT_ALLOWED');
	});

	it('delivers every merchant webhook with a valid signature, retrying the failed first attempt', async () => {
		await deliverAllWebhooks();

		const deliveries = await WebhookDelivery.find({ merchantId: state.merchantId }).lean();
		const types = deliveries.map((delivery) => delivery.eventType);
		expect(types).toEqual(
			expect.arrayContaining(['payment.authorized', 'payment.captured', 'payment.pending', 'refund.processed'])
		);
		expect(types.filter((type) => type === 'refund.processed')).toHaveLength(3);
		for (const delivery of deliveries) {
			expect(delivery.status).toBe('SUCCEEDED');
			expect(delivery.attemptCount).toBe(2);
			expect(delivery.attempts.map((attempt) => attempt.statusCode)).toEqual([503, 200]);
		}

		expect(receiver.requests).toHaveLength(deliveries.length * 2);
		for (const request of receiver.requests) {
			const check = verifySignature(state.webhookSecret, request.rawBody, request.headers['x-payflow-signature']);
			expect(check.valid).toBe(true);
			expect(request.body.merchantId).toBe(state.merchantId);
			expect(request.headers['x-payflow-event-id']).toBe(request.body.id);
		}
		expect(
			verifySignature(
				'whsec_wrongsecret',
				receiver.requests[0].rawBody,
				receiver.requests[0].headers['x-payflow-signature']
			).valid
		).toBe(false);
	});

	it('keeps the ledger balanced and the merchant balance equal to what the payments say', async () => {
		const trial = await asUser(admin).get('/core/ledger/trial-balance');
		expect(trial.status).toBe(200);
		expect(trial.body.data.balanced).toBe(true);
		expect(trial.body.data.totalDebits).toBe(trial.body.data.totalCredits);

		const payments = await Payment.find({ merchantId: state.merchantId }).lean();
		const expected = payments.reduce(
			(sum, payment) => sum + payment.amountCaptured - payment.fees.totalFee - payment.amountRefunded,
			0
		);
		const balance = await owner().get('/core/ledger/balance');
		expect(balance.status).toBe(200);
		expect(balance.body.data.balance).toBe(expected);
		expect(expected).toBeGreaterThan(0);
	});

	it('generates settlements that empty the gateway receivables', async () => {
		for (const gatewayCode of ['sim_charlie', 'sim_bravo']) {
			const rows = await GatewayTransaction.find({ gatewayCode, settlementId: null }).lean();
			const expectedNet = rows.reduce((sum, row) => {
				if (row.kind === 'PAYMENT' && row.status === 'CAPTURED') return sum + row.amountCaptured - row.fee;
				if (row.kind === 'REFUND' && row.status === 'PROCESSED') return sum - row.amount;
				return sum;
			}, 0);

			const res = await asUser(admin).post('/core/settlements/generate').send({ gatewayCode });
			expect(res.status).toBe(201);
			expect(res.body.data).toMatchObject({ status: 'POSTED', gatewayCode, netAmount: expectedNet });
		}

		const trial = await asUser(admin).get('/core/ledger/trial-balance');
		expect(trial.body.data.balanced).toBe(true);
		const receivables = trial.body.data.accounts.filter((account) => account.kind === 'GATEWAY_RECEIVABLE');
		expect(receivables.length).toBeGreaterThan(0);
		for (const account of receivables) expect(account.balance).toBe(0);

		const again = await asUser(admin).post('/core/settlements/generate').send({ gatewayCode: 'sim_charlie' });
		expect(again.status).toBe(422);
		expect(again.body.error.code).toBe('NOTHING_TO_SETTLE');
	});

	/** Starts a reconciliation of every gateway, runs the job and returns the finished report. */
	async function reconcile() {
		const start = await asUser(admin).post('/core/reconciliation/run').send({});
		expect(start.status).toBe(202);
		await queue.runUntilIdle({ names: [JobNames.RECONCILIATION_RUN] });
		const report = await asUser(admin).get(`/core/reconciliation/reports/${start.body.data.id}`);
		expect(report.body.data.status).toBe('COMPLETED');
		return report.body.data;
	}

	it('reconciles cleanly', async () => {
		const report = await reconcile();
		expect(report.summary.totals.discrepancies).toBe(0);
		expect(report.summary.totals.matched).toBeGreaterThan(0);
		expect(report.summary.ledger.balanced).toBe(true);
	});

	it('reports a discrepancy injected on the gateway side', async () => {
		const inject = await asUser(admin)
			.post('/core/reconciliation/inject-discrepancy')
			.send({ type: 'AMOUNT_MISMATCH', paymentId: state.fallbackPaymentId, delta: 700 });
		expect(inject.status).toBe(201);

		const report = await reconcile();
		expect(report.summary.totals.discrepancies).toBe(1);
		const found = await asUser(admin).get(`/core/reconciliation/reports/${report.id}/discrepancies`);
		expect(found.body.data).toHaveLength(1);
		expect(found.body.data[0]).toMatchObject({
			type: 'AMOUNT_MISMATCH',
			paymentId: state.fallbackPaymentId,
			gatewayCode: 'sim_bravo',
			differenceAmount: -700,
			status: 'OPEN',
		});
	});

	it('shows the activity on the dashboard', async () => {
		const overview = await owner().get('/core/dashboard/overview');
		expect(overview.status).toBe(200);
		expect(overview.body.data.payments).toMatchObject({ total: 4 });
		expect(overview.body.data.routing.fallbackPayments).toBe(2);
		expect(overview.body.data.routing.fallbackRecovered).toBe(2);
		expect(await LedgerTransaction.countDocuments({ merchantId: state.merchantId, type: 'REFUND' })).toBe(3);
	});
});
