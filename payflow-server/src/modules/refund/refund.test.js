const { registerSimulatedGateways } = require('../../../tests/fixtures/simulatedGateway');
const {
	asMerchant,
	asUser,
	clearTestDb,
	createAcquirer,
	createAdmin,
	createGateways,
	createMerchantWithTeam,
	createPayment,
	installFakeGateways,
	restoreGateways,
	useTestDb,
} = require('../../../tests/helpers');
const ActivityLog = require('../../database/models/activityLog.js');
const Job = require('../../database/models/job.js');
const MerchantSettings = require('../../database/models/merchantSettings.js');
const Payment = require('../../database/models/payment.js');
const PaymentEvent = require('../../database/models/paymentEvent.js');
const Refund = require('../../database/models/refund.js');
const { queue } = require('../../shared/queue/index.js');
const { ok } = require('../../shared/utils/serviceResult.js');
const { PaymentStatus } = require('../../types/paymentStatus.js');
const { StepStatus } = require('../../types/stepStatus.js');
const ledgerService = require('../ledger/service.js');
const webhookService = require('../webhook/service.js');

// Load the app first: it registers the real gateway clients and the job handlers on load, which
// must happen BEFORE installFakeGateways() replaces the clients.
require('../../app.js');

describe('refunds', () => {
	useTestDb('refund');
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
			postRefund: jest.spyOn(ledgerService, 'postRefund').mockResolvedValue(ok({ transaction: {} })),
			dispatch: jest
				.spyOn(webhookService, 'dispatchEvent')
				.mockResolvedValue(ok({ eventId: 'evt_x', deliveryIds: [] })),
		};
	});

	afterAll(() => restoreGateways());

	const api = () => asMerchant(team.merchant._id, team.apiKeySecret);
	const refundOf = (payment, body = {}, key) => {
		const request = api().post(`/api/v1/payments/${payment._id}/refunds`);
		if (key) request.set('Idempotency-Key', key);
		return request.send(body);
	};
	const webhookTypes = () => mocks.dispatch.mock.calls.map(([input]) => input.type);

	describe('POST /api/v1/payments/:paymentId/refunds', () => {
		it('refunds the whole payment by default', async () => {
			const payment = await createPayment(team.merchant._id);
			const res = await refundOf(payment, { reason: 'Customer returned the item' });

			expect(res.status).toBe(201);
			expect(res.body.data.failure).toBeNull();
			expect(res.body.message).toBe('Refund processed');
			expect(res.body.data).toMatchObject({
				paymentId: payment._id,
				amount: 500000,
				currency: 'INR',
				status: 'PROCESSED',
				gatewayCode: 'sim_bravo',
				gatewayRef: payment.gatewayRef,
				reason: 'Customer returned the item',
				createdBy: { type: 'api_key', id: team.apiKey._id },
			});
			expect(res.body.data.id).toMatch(/^ref_/);
			expect(res.body.data.gatewayRefundRef).toMatch(/^fake_rf_/);
			expect(await Payment.findById(payment._id).lean()).toMatchObject({
				status: 'REFUNDED',
				amountRefunded: 500000,
				amountRefundPending: 0,
			});
			expect(gateways.sim_bravo.calls.refund[0]).toMatchObject({ refundId: res.body.data.id, amount: 500000 });
			const [ledgerInput, ledgerOpts] = mocks.postRefund.mock.calls[0];
			expect(ledgerInput).toMatchObject({ refundId: res.body.data.id, paymentId: payment._id, amount: 500000 });
			expect(ledgerOpts.session).toBeDefined();
			expect(webhookTypes()).toEqual(['refund.processed']);
			expect(mocks.dispatch.mock.calls[0][0]).toMatchObject({ refundId: res.body.data.id, paymentId: payment._id });
			expect(mocks.dispatch.mock.calls[0][0].data.refund.id).toBe(res.body.data.id);

			const types = (await PaymentEvent.find({ paymentId: payment._id }).lean()).map((event) => event.type);
			expect(types).toEqual([StepStatus.REFUND_CREATED, StepStatus.REFUND_PROCESSED]);
		});

		it('handles several partial refunds and refuses to exceed the captured amount', async () => {
			const payment = await createPayment(team.merchant._id);

			expect((await refundOf(payment, { amount: 100000 })).body.data.status).toBe('PROCESSED');
			expect((await Payment.findById(payment._id).lean()).status).toBe('PARTIALLY_REFUNDED');
			expect((await refundOf(payment, { amount: 300000 })).status).toBe(201);

			const tooMuch = await refundOf(payment, { amount: 100001 });
			expect(tooMuch.status).toBe(422);
			expect(tooMuch.body.error).toMatchObject({
				code: 'REFUND_AMOUNT_EXCEEDS_AVAILABLE',
				details: { available: 100000 },
			});

			const rest = await refundOf(payment);
			expect(rest.body.data.amount).toBe(100000);
			expect(await Payment.findById(payment._id).lean()).toMatchObject({ status: 'REFUNDED', amountRefunded: 500000 });

			const nothingLeft = await refundOf(payment);
			expect(nothingLeft.status).toBe(409);
			expect(nothingLeft.body.error.code).toBe('REFUND_NOT_ALLOWED');
		});

		it('never refunds more than was captured under concurrent requests', async () => {
			const payment = await createPayment(team.merchant._id, { amount: 100000 });
			const responses = await Promise.all(Array.from({ length: 8 }, () => refundOf(payment, { amount: 30000 })));

			const accepted = responses.filter((res) => res.status === 201);
			const locked = responses.filter((res) => res.body.error?.code === 'RESOURCE_LOCKED');
			const exceeded = responses.filter((res) => res.body.error?.code === 'REFUND_AMOUNT_EXCEEDS_AVAILABLE');
			expect(accepted.length + locked.length + exceeded.length).toBe(8);
			// 3 x 30000 fit into 100000, a 4th never does; a request that timed out waiting for the
			// payment lock (409 RESOURCE_LOCKED, retryable) is the only reason for fewer than 3.
			expect(accepted.length).toBe(Math.min(3, 8 - locked.length));
			expect(exceeded.length).toBeGreaterThanOrEqual(1);
			for (const res of exceeded) expect(res.status).toBe(422);

			const stored = await Payment.findById(payment._id).lean();
			expect(stored).toMatchObject({ amountRefunded: 30000 * accepted.length, amountRefundPending: 0 });
			expect(stored.amountRefunded).toBeLessThanOrEqual(stored.amountCaptured);
			expect(await Refund.countDocuments({ paymentId: payment._id, status: 'PROCESSED' })).toBe(accepted.length);
			expect(gateways.sim_bravo.calls.refund).toHaveLength(accepted.length);
			expect(mocks.postRefund).toHaveBeenCalledTimes(accepted.length);
		});

		it('replays a refund with the same Idempotency-Key instead of refunding twice', async () => {
			const payment = await createPayment(team.merchant._id);
			const first = await refundOf(payment, { amount: 50000 }, 'refund-key-1');
			const second = await refundOf(payment, { amount: 50000 }, 'refund-key-1');

			expect(second.status).toBe(201);
			expect(second.headers['idempotent-replayed']).toBe('true');
			expect(second.body.data.id).toBe(first.body.data.id);
			expect(first.body.data.idempotencyKey).toBe('refund-key-1');
			expect(await Refund.countDocuments()).toBe(1);
			expect(gateways.sim_bravo.calls.refund).toHaveLength(1);
		});

		it('refuses to refund a payment that was not captured', async () => {
			for (const status of [PaymentStatus.AUTHORIZED, PaymentStatus.PENDING, PaymentStatus.FAILED]) {
				const payment = await createPayment(team.merchant._id, { status });
				const res = await refundOf(payment, { amount: 100 });
				expect(res.status).toBe(409);
				expect(res.body.error).toMatchObject({ code: 'REFUND_NOT_ALLOWED', details: { status } });
			}
			expect(gateways.sim_bravo.calls.refund).toHaveLength(0);
		});

		it('records a refund the gateway rejects as FAILED and releases the reservation', async () => {
			const payment = await createPayment(team.merchant._id);
			gateways.sim_bravo.script('refund', {
				outcome: 'FAILED',
				retryable: false,
				error: { code: 'REFUND_EXCEEDS_CAPTURED', message: 'no' },
			});
			const res = await refundOf(payment, { amount: 100000 });

			expect(res.status).toBe(201);
			expect(res.body.data).toMatchObject({
				status: 'FAILED',
				failure: { code: 'REFUND_EXCEEDS_CAPTURED', retryable: false },
			});
			expect(await Payment.findById(payment._id).lean()).toMatchObject({
				status: 'CAPTURED',
				amountRefunded: 0,
				amountRefundPending: 0,
			});
			expect(mocks.postRefund).not.toHaveBeenCalled();
			expect(webhookTypes()).toEqual(['refund.failed']);
		});

		it('keeps a refund PENDING with its reservation and lets the poll job finish it', async () => {
			const payment = await createPayment(team.merchant._id);
			gateways.sim_bravo.script('refund', { outcome: 'TIMEOUT' });
			const res = await refundOf(payment, { amount: 200000 });

			expect(res.body.data.status).toBe('PENDING');
			expect(await Payment.findById(payment._id).lean()).toMatchObject({ amountRefundPending: 200000 });
			const blocked = await refundOf(payment, { amount: 300001 });
			expect(blocked.status).toBe(422);
			expect(webhookTypes()).toEqual(['refund.pending']);

			// The first call never reached the gateway: the poll job sends it again with the same refund id.
			gateways.sim_bravo.script('fetchRefundStatus', {
				outcome: 'FAILED',
				error: { code: 'TRANSACTION_NOT_FOUND', message: 'unknown' },
			});
			await queue.runUntilIdle({ ignoreRunAt: true, names: ['refund.poll_status'] });

			expect(gateways.sim_bravo.calls.refund.map((call) => call.refundId)).toEqual([
				res.body.data.id,
				res.body.data.id,
			]);
			expect((await Refund.findById(res.body.data.id).lean()).status).toBe('PROCESSED');
			expect(await Payment.findById(payment._id).lean()).toMatchObject({
				status: 'PARTIALLY_REFUNDED',
				amountRefunded: 200000,
				amountRefundPending: 0,
			});
			expect(await Job.countDocuments({ name: 'refund.poll_status', status: 'COMPLETED' })).toBe(1);
		});

		it("never fails a refund the gateway still holds pending, not even on the poll job's last attempt", async () => {
			const payment = await createPayment(team.merchant._id);
			gateways.sim_bravo.script('refund', { outcome: 'PENDING', gatewayRefundRef: 'fake_rf_wait' });
			const res = await refundOf(payment, { amount: 100000 });
			expect(res.body.data).toMatchObject({ status: 'PENDING', gatewayRefundRef: 'fake_rf_wait' });

			await Job.updateOne({ name: 'refund.poll_status' }, { $set: { maxAttempts: 1 } });
			gateways.sim_bravo.script('fetchRefundStatus', { outcome: 'PENDING', gatewayStatus: 'PENDING' });
			await queue.runUntilIdle({ ignoreRunAt: true, names: ['refund.poll_status'] });

			expect(gateways.sim_bravo.calls.fetchRefundStatus[0]).toMatchObject({ gatewayRefundRef: 'fake_rf_wait' });
			// The refund and its reservation stay until the gateway decides (no double refund).
			expect(await Refund.findById(res.body.data.id).lean()).toMatchObject({ status: 'PENDING', failure: null });
			expect(await Payment.findById(payment._id).lean()).toMatchObject({
				status: 'CAPTURED',
				amountRefundPending: 100000,
			});
			expect(webhookTypes()).toEqual(['refund.pending']);
			expect(await Job.countDocuments({ name: 'refund.poll_status', status: 'DEAD' })).toBe(1);

			// The gateway's later answer still finishes it.
			const done = await require('./service.js').applyGatewayEvent({
				gatewayCode: 'sim_bravo',
				type: 'refund.processed',
				refundId: res.body.data.id,
			});
			expect(done.data.applied).toBe(true);
			expect(await Payment.findById(payment._id).lean()).toMatchObject({
				amountRefundPending: 0,
				amountRefunded: 100000,
			});
		});

		it('a refund still PENDING after its poll job ended is picked up again by the refund sweep, without end', async () => {
			const payment = await createPayment(team.merchant._id);
			gateways.sim_bravo.script('refund', { outcome: 'PENDING', gatewayRefundRef: 'fake_rf_stuck' });
			const res = await refundOf(payment, { amount: 100000 });
			await Job.updateOne({ name: 'refund.poll_status' }, { $set: { maxAttempts: 1 } });
			gateways.sim_bravo.script('fetchRefundStatus', { outcome: 'PENDING', gatewayStatus: 'PENDING' });
			await queue.runUntilIdle({ ignoreRunAt: true, names: ['refund.poll_status'] });
			expect(await Job.countDocuments({ name: 'refund.poll_status', status: 'DEAD' })).toBe(1);
			// The DEAD job document is purged after deadRetentionMs; the sweep never depends on it.
			await Job.deleteMany({ name: 'refund.poll_status' });

			// A second refund whose poll job is still alive is left to that job.
			gateways.sim_bravo.script('refund', { outcome: 'PENDING', gatewayRefundRef: 'fake_rf_polled' });
			const polled = await refundOf(payment, { amount: 50000 });
			const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
			await Refund.collection.updateMany({}, { $set: { updatedAt: old, createdAt: old } });

			const sweep = async () => {
				await queue.enqueue('refund.sweep_pending', {});
				await queue.runUntilIdle({ ignoreRunAt: true, names: ['refund.sweep_pending'] });
				await Job.deleteMany({ name: 'refund.sweep_pending' });
			};
			const callsBefore = gateways.sim_bravo.calls.fetchRefundStatus.length;
			gateways.sim_bravo.script('fetchRefundStatus', { outcome: 'PENDING', gatewayStatus: 'PENDING' });
			await sweep();
			expect(gateways.sim_bravo.calls.fetchRefundStatus.slice(callsBefore)).toEqual([
				expect.objectContaining({ refundId: res.body.data.id, gatewayRefundRef: 'fake_rf_stuck' }),
			]);
			expect(await Refund.findById(res.body.data.id).lean()).toMatchObject({ status: 'PENDING' });

			// Asked again on a later run: this time the gateway has processed it.
			await Refund.collection.updateOne({ _id: res.body.data.id }, { $set: { updatedAt: old } });
			gateways.sim_bravo.script('fetchRefundStatus', {
				outcome: 'SUCCESS',
				gatewayStatus: 'PROCESSED',
				gatewayRefundRef: 'fake_rf_stuck',
			});
			await sweep();
			expect(await Refund.findById(res.body.data.id).lean()).toMatchObject({ status: 'PROCESSED' });
			expect(await Refund.findById(polled.body.data.id).lean()).toMatchObject({ status: 'PENDING' });
			expect(await Payment.findById(payment._id).lean()).toMatchObject({
				amountRefunded: 100000,
				amountRefundPending: 50000,
			});
		});

		it('a payment lock busy on the last poll attempt still reports the refund as unresolved', async () => {
			const { lockManager, lockKey } = require('../../shared/lock/index.js');
			const AppLogger = require('../../shared/loggers/AppLogger.js');
			const config = require('../../config.js');
			jest.replaceProperty(config.payments, 'lockWaitMs', 20);
			const payment = await createPayment(team.merchant._id);
			gateways.sim_bravo.script('refund', { outcome: 'PENDING', gatewayRefundRef: 'fake_rf_busy' });
			const res = await refundOf(payment, { amount: 100000 });
			await Job.updateOne({ name: 'refund.poll_status' }, { $set: { maxAttempts: 1 } });

			const errors = [];
			const spy = jest.spyOn(AppLogger, 'error').mockImplementation((data, message) => errors.push({ data, message }));
			const lock = await lockManager.acquire(lockKey.payment(payment._id), { ttlMs: 20000 });
			try {
				await queue.runUntilIdle({ ignoreRunAt: true, names: ['refund.poll_status'] });
			} finally {
				await lockManager.release(lock);
				spy.mockRestore();
			}
			expect(await Job.countDocuments({ name: 'refund.poll_status', status: 'DEAD' })).toBe(1);
			expect(await Refund.findById(res.body.data.id).lean()).toMatchObject({ status: 'PENDING' });
			expect(errors.some((entry) => JSON.stringify(entry).includes('REFUND_UNRESOLVED'))).toBe(true);
		});

		it('a gateway poll that keeps failing re-sends a lost refund once per run and never fails it', async () => {
			const payment = await createPayment(team.merchant._id);
			gateways.sim_bravo.script('refund', { outcome: 'TIMEOUT' }, { outcome: 'TIMEOUT' });
			const res = await refundOf(payment, { amount: 100000 });
			await Job.updateOne({ name: 'refund.poll_status' }, { $set: { maxAttempts: 1 } });
			gateways.sim_bravo.script('fetchRefundStatus', {
				outcome: 'FAILED',
				error: { code: 'TRANSACTION_NOT_FOUND', message: 'unknown' },
			});
			await queue.runUntilIdle({ ignoreRunAt: true, names: ['refund.poll_status'] });

			expect(gateways.sim_bravo.calls.refund).toHaveLength(2);
			expect(await Refund.findById(res.body.data.id).lean()).toMatchObject({ status: 'PENDING' });
			expect(await Payment.findById(payment._id).lean()).toMatchObject({ amountRefundPending: 100000 });
		});

		it("answers 404 for another merchant's payment and validates the body", async () => {
			const other = await createMerchantWithTeam();
			const foreign = await createPayment(other.merchant._id);
			const res = await refundOf(foreign, { amount: 100 });
			expect(res.status).toBe(404);
			expect(res.body.error).toMatchObject({ code: 'NOT_FOUND', details: { resource: 'Payment' } });

			const own = await createPayment(team.merchant._id);
			for (const body of [{ amount: 0 }, { amount: 1.5 }, { paymentId: own._id }, { reason: 'x'.repeat(201) }]) {
				const invalid = await refundOf(own, body);
				expect(invalid.status).toBe(400);
				expect(invalid.body.error.code).toBe('VALIDATION_ERROR');
			}
		});
	});

	describe("the merchant acquirer's Allow Refund permission", () => {
		it('Allow Refund off: 409 REFUND_NOT_ALLOWED on /api/v1 and /core, nothing reserved, no acquirer call', async () => {
			await createAcquirer(team.merchant._id, 'sim_bravo', { priority: 1, allowRefund: false });
			const payment = await createPayment(team.merchant._id);

			const viaApi = await refundOf(payment, { amount: 1000 });
			expect(viaApi.status).toBe(409);
			expect(viaApi.body.error).toMatchObject({
				code: 'REFUND_NOT_ALLOWED',
				details: { gatewayCode: 'sim_bravo', reason: 'ACQUIRER_REFUND_DISABLED' },
			});

			const viaPanel = await asUser(team.user)
				.post(`/core/payments/${payment._id}/refunds`)
				.set('Idempotency-Key', 'panel-refund-blocked')
				.send({ amount: 1000 });
			expect(viaPanel.status).toBe(409);
			expect(viaPanel.body.error.details.reason).toBe('ACQUIRER_REFUND_DISABLED');

			expect(await Refund.countDocuments()).toBe(0);
			expect(await Payment.findById(payment._id).lean()).toMatchObject({ status: 'CAPTURED', amountRefundPending: 0 });
			expect(gateways.sim_bravo.calls.refund).toHaveLength(0);
		});

		it("another acquirer's permission does not matter", async () => {
			await createAcquirer(team.merchant._id, 'sim_alpha', { priority: 3, allowRefund: false });
			const payment = await createPayment(team.merchant._id);
			expect((await refundOf(payment, { amount: 1000 })).status).toBe(201);
		});

		it("a removed entry refuses the refund (503 GATEWAY_UNAVAILABLE): no other account's credentials, nothing reserved", async () => {
			const other = await createMerchantWithTeam({ acquirers: [] });
			const orphan = await createPayment(other.merchant._id);
			const res = await asMerchant(other.merchant._id, other.apiKeySecret)
				.post(`/api/v1/payments/${orphan._id}/refunds`)
				.send({ amount: 1000 });
			expect(res.status).toBe(503);
			expect(res.body.error.code).toBe('GATEWAY_UNAVAILABLE');
			expect(await Refund.countDocuments({ paymentId: orphan._id })).toBe(0);
			expect(await Payment.findById(orphan._id).lean()).toMatchObject({ amountRefunded: 0, amountRefundPending: 0 });
			expect(mocks.postRefund).not.toHaveBeenCalled();
		});
	});

	describe("the merchant's Allow Refund permission", () => {
		const refundsOff = () =>
			MerchantSettings.updateOne({ merchantId: team.merchant._id }, { $set: { 'permissions.allowRefund': false } });

		it('Allow Refund off: 409 MERCHANT_REFUND_DISABLED on /api/v1 and /core, nothing reserved, no acquirer call', async () => {
			const payment = await createPayment(team.merchant._id);
			await refundsOff();

			const viaApi = await refundOf(payment, { amount: 1000 });
			expect(viaApi.status).toBe(409);
			expect(viaApi.body.error).toMatchObject({
				code: 'REFUND_NOT_ALLOWED',
				details: { reason: 'MERCHANT_REFUND_DISABLED' },
			});

			const viaPanel = await asUser(team.user)
				.post(`/core/payments/${payment._id}/refunds`)
				.set('Idempotency-Key', 'panel-merchant-off')
				.send({ amount: 1000 });
			expect(viaPanel.status).toBe(409);
			expect(viaPanel.body.error.details.reason).toBe('MERCHANT_REFUND_DISABLED');

			expect(await Refund.countDocuments({ paymentId: payment._id })).toBe(0);
			expect(await Payment.findById(payment._id).lean()).toMatchObject({ status: 'CAPTURED', amountRefundPending: 0 });
			expect(gateways.sim_bravo.calls.refund).toHaveLength(0);
		});

		it('is checked before the acquirer entry', async () => {
			await createAcquirer(team.merchant._id, 'sim_bravo', { priority: 1, allowRefund: false });
			const payment = await createPayment(team.merchant._id);
			await refundsOff();

			const res = await refundOf(payment, { amount: 1000 });
			expect(res.body.error.details.reason).toBe('MERCHANT_REFUND_DISABLED');
		});

		it('replays an earlier refund after the switch is turned off', async () => {
			const payment = await createPayment(team.merchant._id);
			const first = await refundOf(payment, { amount: 1000 }, 'replay-key');
			expect(first.status).toBe(201);
			await refundsOff();

			const again = await refundOf(payment, { amount: 1000 }, 'replay-key');
			expect(again.status).toBe(201);
			expect(again.body.data.id).toBe(first.body.data.id);
		});
	});

	describe('refundService.applyGatewayEvent', () => {
		const refundService = require('./service.js');

		async function pendingRefund() {
			const payment = await createPayment(team.merchant._id);
			gateways.sim_bravo.script('refund', { outcome: 'PENDING', gatewayRefundRef: 'fake_rf_cb' });
			const res = await refundOf(payment, { amount: 150000 });
			mocks.dispatch.mockClear();
			return { payment, refund: res.body.data };
		}

		it('processes a pending refund once, however often the callback arrives', async () => {
			const { payment, refund } = await pendingRefund();
			const event = {
				gatewayCode: 'sim_bravo',
				type: 'refund.processed',
				gatewayRef: payment.gatewayRef,
				gatewayRefundRef: 'fake_rf_cb',
				amount: 150000,
			};
			const first = await refundService.applyGatewayEvent(event);
			const second = await refundService.applyGatewayEvent(event);

			expect(first.data).toEqual({ applied: true, paymentId: payment._id, refundId: refund.id, reason: null });
			expect(second.data).toMatchObject({ applied: false, reason: 'ALREADY_FINAL' });
			expect(mocks.postRefund).toHaveBeenCalledTimes(1);
			expect(await Payment.findById(payment._id).lean()).toMatchObject({ amountRefunded: 150000 });
			expect(webhookTypes()).toEqual(['refund.processed']);
		});

		it('releases the reservation on refund.failed and ignores unknown refunds', async () => {
			const { payment, refund } = await pendingRefund();
			const failed = await refundService.applyGatewayEvent({
				gatewayCode: 'sim_bravo',
				type: 'refund.failed',
				refundId: refund.id,
				error: { code: 'GATEWAY_ERROR', message: 'bank refused' },
			});
			expect(failed.data.applied).toBe(true);
			expect(await Payment.findById(payment._id).lean()).toMatchObject({ amountRefundPending: 0, amountRefunded: 0 });

			const unknown = await refundService.applyGatewayEvent({
				gatewayCode: 'sim_bravo',
				type: 'refund.processed',
				gatewayRefundRef: 'nope',
			});
			expect(unknown.data.reason).toBe('REFUND_NOT_FOUND');
			const mismatch = await refundService.applyGatewayEvent({
				gatewayCode: 'sim_alpha',
				type: 'refund.processed',
				refundId: refund.id,
			});
			expect(mismatch.data.reason).toBe('GATEWAY_MISMATCH');
		});
	});

	describe('listing and detail', () => {
		it("lists refunds of the key's merchant with filters (merchant API)", async () => {
			const p1 = await createPayment(team.merchant._id);
			const p2 = await createPayment(team.merchant._id);
			await refundOf(p1, { amount: 1000 });
			await refundOf(p2, { amount: 2000 });
			const other = await createMerchantWithTeam();
			const foreign = await createPayment(other.merchant._id);
			await asMerchant(other.merchant._id, other.apiKeySecret)
				.post(`/api/v1/payments/${foreign._id}/refunds`)
				.send({ amount: 3000 });

			const all = await api().get('/api/v1/refunds?sort=amount');
			expect(all.status).toBe(200);
			expect(all.body.data.map((item) => item.amount)).toEqual([1000, 2000]);
			expect(all.body.pagination.totalItems).toBe(2);
			const byPayment = await api().get(`/api/v1/refunds?paymentId=${p2._id}&status=PROCESSED`);
			expect(byPayment.body.data.map((item) => item.amount)).toEqual([2000]);

			const ofPayment = await api().get(`/api/v1/payments/${p1._id}/refunds`);
			expect(ofPayment.body.data).toHaveLength(1);
			expect(ofPayment.body.pagination).toBeUndefined();
			expect((await api().get(`/api/v1/payments/${foreign._id}/refunds`)).status).toBe(404);

			const one = await api().get(`/api/v1/refunds/${all.body.data[0].id}`);
			expect(one.body.data).toMatchObject({ amount: 1000 });
			expect(one.body.data.payment).toBeUndefined();
			const foreignRefund = await Refund.findOne({ merchantId: other.merchant._id }).lean();
			expect((await api().get(`/api/v1/refunds/${foreignRefund._id}`)).status).toBe(404);
		});

		it('serves the panel: list, detail with payment, refund from the panel with activity', async () => {
			const payment = await createPayment(team.merchant._id);
			const created = await asUser(team.user2)
				.post(`/core/payments/${payment._id}/refunds`)
				.set('Idempotency-Key', 'panel-refund-1')
				.send({ amount: 5000, metadata: { ticket: 'T-1' } });
			expect(created.status).toBe(201);
			expect(created.body.data.createdBy).toEqual({ type: 'user', id: team.user2._id });
			expect(await ActivityLog.countDocuments({ action: 'refund.created' })).toBe(1);

			const list = await asUser(team.user2).get('/core/refunds?gatewayCode=sim_bravo&status=PROCESSED');
			expect(list.body.data).toHaveLength(1);
			const detail = await asUser(team.user2).get(`/core/refunds/${created.body.data.id}`);
			expect(detail.body.data).toMatchObject({ id: created.body.data.id, payment: { id: payment._id } });
			const ofPayment = await asUser(team.user2).get(`/core/payments/${payment._id}/refunds`);
			expect(ofPayment.body.data).toHaveLength(1);

			const other = await createMerchantWithTeam();
			expect((await asUser(other.user).get(`/core/refunds/${created.body.data.id}`)).status).toBe(404);
			expect((await asUser(other.user).get('/core/refunds')).body.data).toHaveLength(0);
			const admin = await createAdmin();
			expect((await asUser(admin).get('/core/refunds')).body.data).toHaveLength(1);
			expect((await asUser(team.user).get('/core/refunds?sort=status')).status).toBe(400);
		});
	});
});
