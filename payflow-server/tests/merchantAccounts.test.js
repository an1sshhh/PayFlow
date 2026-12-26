/**
 * Payments use EACH MERCHANT'S OWN acquirer account (docs/ACQUIRERS.md 3.1, docs/CONTRACT.md 8.7):
 * two merchants with different Razorpay keys on the Razorpay mock, the registered client holding
 * no platform keys. Every call is checked against the key id the mock saw; nothing falls back to
 * another merchant's keys or to platform keys.
 */
const { registerRazorpayMock } = require('./fixtures/razorpayMock');
const {
	useTestDb,
	clearTestDb,
	api,
	asMerchantStored,
	asUser,
	createAcquirer,
	createSuperAdmin,
	createMerchantWithTeam,
	createRazorpayGateway,
	RAZORPAY_TEST_FIELDS,
	restoreGateways,
} = require('./helpers');
const config = require('../src/config.js');
const Gateway = require('../src/database/models/gateway.js');
const GatewayTransaction = require('../src/database/models/gatewayTransaction.js');
const MerchantGatewayCredential = require('../src/database/models/merchantGatewayCredential.js');
const Payment = require('../src/database/models/payment.js');
const PaymentAttempt = require('../src/database/models/paymentAttempt.js');
const PaymentEvent = require('../src/database/models/paymentEvent.js');
const Refund = require('../src/database/models/refund.js');
const {
	MERCHANT_CLIENT_TTL_MS,
	UnavailableReason,
	resolveMerchantClient,
	invalidateMerchantClient,
	clearMerchantClients,
	cachedMerchantClientCount,
	accountFingerprint,
} = require('../src/modules/payment/gateways/merchantClients.js');
const refundService = require('../src/modules/refund/service.js');
const { syncGatewayTransactions } = require('../src/modules/settlement/transactionSync.js');
const { queue } = require('../src/shared/queue/index.js');
const { systemContext } = require('../src/shared/utils/context.js');
const { JobNames } = require('../src/types/jobNames.js');

const CARD = { amount: 300000, currency: 'INR', method: 'card' };

// Throwaway key pairs: they authenticate against the mock only.
const ALPHA = Object.freeze({
	keyId: 'rzp_test_MerchantAlpha001',
	keySecret: 'alpha_key_secret_for_the_mock_only_0001',
	account: 'acc_alpha',
});
// A rotated key pair of the same account as ALPHA.
const ALPHA_ROTATED = Object.freeze({
	keyId: 'rzp_test_MerchantAlpha002',
	keySecret: 'alpha_rotated_key_secret_mock_only_0002',
	account: 'acc_alpha',
});
const BRAVO = Object.freeze({
	keyId: 'rzp_test_MerchantBravo001',
	keySecret: 'bravo_key_secret_for_the_mock_only_0001',
	account: 'acc_bravo',
});

const entryOf = (keys) => ({
	publicValues: { keyId: keys.keyId },
	secrets: { keySecret: keys.keySecret },
});

describe('each merchant pays through its own Razorpay account', () => {
	useTestDb('merchant_accounts');
	let alpha;
	let bravo;
	let superAdmin;
	let mock;

	beforeEach(async () => {
		await clearTestDb();
		clearMerchantClients();
		[alpha, bravo, superAdmin] = await Promise.all([
			createMerchantWithTeam({ acquirers: [] }),
			createMerchantWithTeam({ acquirers: [] }),
			createSuperAdmin(),
		]);
		await createRazorpayGateway({ extraCredentialFields: RAZORPAY_TEST_FIELDS });
		await createAcquirer(alpha.merchant._id, 'razorpay', entryOf(ALPHA));
		await createAcquirer(bravo.merchant._id, 'razorpay', entryOf(BRAVO));
		({ mock } = registerRazorpayMock({}, { accounts: [ALPHA, ALPHA_ROTATED, BRAVO] }));
	});
	afterEach(() => {
		restoreGateways();
		clearMerchantClients();
		jest.restoreAllMocks();
	});

	const merchant = (team) => asMerchantStored(team.merchant._id, team.apiKeySecret);
	const keyIdsOf = (calls) => [...new Set(calls.map((call) => call.keyId))];

	async function createPending(team, fields = {}) {
		const created = await merchant(team)
			.post('/api/v1/payments')
			.send({ ...CARD, ...fields });
		expect(created.status).toBe(200);
		const payment = created.body.data;
		return { payment, token: new URL(payment.nextAction.url).searchParams.get('token') };
	}

	async function pay(team, fields = {}) {
		const { payment, token } = await createPending(team, fields);
		const { checkout } = mock.customerPays(payment.gatewayRef);
		const done = await api()
			.post(`/checkout/${payment.id}/complete`)
			.type('form')
			.send({ token, ...checkout });
		expect(done.status).toBe(303);
		return Payment.findById(payment.id).lean();
	}

	it('authorize, checkout, capture and refund each use the merchant own key id', async () => {
		const a = await pay(alpha, { captureMode: 'manual' });
		const b = await pay(bravo, { captureMode: 'manual' });
		expect(mock.ownerOf(a.gatewayRef)).toBe(ALPHA.keyId);
		expect(mock.ownerOf(b.gatewayRef)).toBe(BRAVO.keyId);

		// The hosted page shows the merchant's own key id (public), never the other one.
		const { payment: pendingA, token } = await createPending(alpha);
		const page = await api().get(`/checkout/${pendingA.id}`).query({ token });
		expect(page.status).toBe(200);
		expect(page.text).toContain(ALPHA.keyId);
		expect(page.text).not.toContain(BRAVO.keyId);
		for (const secret of [ALPHA.keySecret, BRAVO.keySecret]) {
			expect(page.text).not.toContain(secret);
		}

		mock.calls.length = 0;
		expect((await merchant(alpha).post(`/api/v1/payments/${a._id}/capture`).send({})).status).toBe(200);
		expect(keyIdsOf(mock.calls)).toEqual([ALPHA.keyId]);
		mock.calls.length = 0;
		expect((await merchant(bravo).post(`/api/v1/payments/${b._id}/capture`).send({})).status).toBe(200);
		expect(keyIdsOf(mock.calls)).toEqual([BRAVO.keyId]);

		mock.calls.length = 0;
		const refundA = await merchant(alpha).post(`/api/v1/payments/${a._id}/refunds`).send({ amount: 1000 });
		expect(refundA.status).toBe(200);
		expect(keyIdsOf(mock.calls)).toEqual([ALPHA.keyId]);
		mock.calls.length = 0;
		const refundB = await merchant(bravo).post(`/api/v1/payments/${b._id}/refunds`).send({ amount: 1000 });
		expect(refundB.status).toBe(200);
		expect(keyIdsOf(mock.calls)).toEqual([BRAVO.keyId]);

		// The non-secret account reference is kept on the payment, its attempt and its refund.
		const reference = {
			credentialId: expect.stringMatching(/^mgc_/),
			fingerprint: accountFingerprint('razorpay', { keyId: ALPHA.keyId }),
		};
		expect((await Payment.findById(a._id).lean()).acquirerAccount).toEqual(reference);
		expect((await PaymentAttempt.findOne({ paymentId: a._id }).lean()).acquirerAccount).toEqual(reference);
		expect((await Refund.findById(refundA.body.data.id).lean()).acquirerAccount).toEqual(reference);
		expect((await Payment.findById(b._id).lean()).acquirerAccount.fingerprint).toBe(
			accountFingerprint('razorpay', { keyId: BRAVO.keyId })
		);
		expect(reference.fingerprint).toMatch(/^fp_[0-9a-f]{16}$/);
		expect(JSON.stringify(await Payment.find().lean())).not.toContain(ALPHA.keySecret);
	});

	it('polls, sync and refund polls use the merchant own key id', async () => {
		const { payment: pendingA } = await createPending(alpha);
		const { payment: pendingB } = await createPending(bravo);
		mock.customerPays(pendingA.gatewayRef);
		mock.customerPays(pendingB.gatewayRef);
		mock.calls.length = 0;
		await queue.runUntilIdle({ ignoreRunAt: true, names: [JobNames.PAYMENT_POLL_STATUS] });
		expect((await Payment.findById(pendingA.id).lean()).status).toBe('AUTHORIZED');
		expect((await Payment.findById(pendingB.id).lean()).status).toBe('AUTHORIZED');
		const reads = mock.calls.filter((call) => call.method === 'GET');
		expect(reads.filter((call) => call.path.includes(pendingA.gatewayRef)).map((call) => call.keyId)).toEqual(
			expect.arrayContaining([ALPHA.keyId])
		);
		expect(keyIdsOf(reads.filter((call) => call.path.includes(pendingA.gatewayRef)))).toEqual([ALPHA.keyId]);
		expect(keyIdsOf(reads.filter((call) => call.path.includes(pendingB.gatewayRef)))).toEqual([BRAVO.keyId]);

		const { payment: syncB } = await createPending(bravo);
		mock.calls.length = 0;
		const synced = await asUser(bravo.user).post(`/core/payments/${syncB.id}/sync`);
		expect(synced.status).toBe(200);
		expect(keyIdsOf(mock.calls)).toEqual([BRAVO.keyId]);

		const captured = await pay(alpha);
		mock.nextRefunds('pending');
		const refund = await merchant(alpha).post(`/api/v1/payments/${captured._id}/refunds`).send({ amount: 5000 });
		expect(refund.body.data.status).toBe('PENDING');
		mock.calls.length = 0;
		await queue.runUntilIdle({ ignoreRunAt: true, names: [JobNames.REFUND_POLL_STATUS] });
		expect(mock.calls.length).toBeGreaterThan(0);
		expect(keyIdsOf(mock.calls)).toEqual([ALPHA.keyId]);
	});

	it('a changed acquirer list takes effect at once: the cached client is dropped after PUT', async () => {
		await pay(alpha);
		const before = await resolveMerchantClient('razorpay', alpha.merchant._id);
		expect(before.ok).toBe(true);
		expect(cachedMerchantClientCount()).toBeGreaterThan(0);

		const saved = await asUser(superAdmin)
			.put(`/core/merchants/${alpha.merchant._id}/acquirers`)
			.send({
				acquirers: [
					{
						title: 'Razorpay',
						gatewayCode: 'razorpay',
						priority: 1,
						credentials: {
							keyId: ALPHA_ROTATED.keyId,
							keySecret: ALPHA_ROTATED.keySecret,
						},
					},
				],
			});
		expect(saved.status).toBe(200);
		expect(saved.body.data.acquirers[0].webhookUrl).toBeNull();

		const after = await resolveMerchantClient('razorpay', alpha.merchant._id);
		expect(after.ok).toBe(true);
		expect(after.client).not.toBe(before.client);
		expect(after.account.fingerprint).toBe(accountFingerprint('razorpay', { keyId: ALPHA_ROTATED.keyId }));

		mock.calls.length = 0;
		const { payment } = await createPending(alpha);
		expect(keyIdsOf(mock.calls)).toEqual([ALPHA_ROTATED.keyId]);
		expect(mock.ownerOf(payment.gatewayRef)).toBe(ALPHA_ROTATED.keyId);
	});

	it('a follow-up after the key id changed uses the current keys and records the account change once', async () => {
		const payment = await pay(alpha, { captureMode: 'manual' });
		const recorded = payment.acquirerAccount;
		await createAcquirer(alpha.merchant._id, 'razorpay', entryOf(ALPHA_ROTATED)); // a direct write
		invalidateMerchantClient(alpha.merchant._id, 'razorpay');

		mock.calls.length = 0;
		const captured = await merchant(alpha).post(`/api/v1/payments/${payment._id}/capture`).send({});
		expect(captured.status).toBe(200);
		expect(captured.body.data.status).toBe('CAPTURED');
		expect(keyIdsOf(mock.calls)).toEqual([ALPHA_ROTATED.keyId]);

		const refund = await merchant(alpha).post(`/api/v1/payments/${payment._id}/refunds`).send({ amount: 1000 });
		expect(refund.status).toBe(200);

		const events = await PaymentEvent.find({ paymentId: payment._id, type: 'ACQUIRER_ACCOUNT_CHANGED' }).lean();
		expect(events).toHaveLength(1);
		expect(events[0].data).toMatchObject({
			gatewayCode: 'razorpay',
			recordedFingerprint: recorded.fingerprint,
			currentFingerprint: accountFingerprint('razorpay', { keyId: ALPHA_ROTATED.keyId }),
		});
		expect(JSON.stringify(events)).not.toContain(ALPHA_ROTATED.keySecret);
		// The payment keeps the account it was made with; the new refund records the current one.
		expect((await Payment.findById(payment._id).lean()).acquirerAccount).toEqual(recorded);
		expect((await Refund.findById(refund.body.data.id).lean()).acquirerAccount.fingerprint).toBe(
			accountFingerprint('razorpay', { keyId: ALPHA_ROTATED.keyId })
		);
	});

	it('keys of another account: "not found" never cancels, expires or captures the payment', async () => {
		const pending = await createPending(alpha);
		mock.customerPays(pending.payment.gatewayRef); // money is held on ALPHA's account
		const authorized = await pay(alpha, { captureMode: 'manual' });
		await createAcquirer(alpha.merchant._id, 'razorpay', entryOf(BRAVO)); // a direct write
		invalidateMerchantClient(alpha.merchant._id, 'razorpay');

		for (const id of [pending.payment.id, authorized._id]) {
			const cancelled = await asUser(superAdmin).post(`/core/payments/${id}/cancel`).send({});
			expect(cancelled.status).toBe(502);
			expect(cancelled.body.error.details).toMatchObject({ errorCode: 'GATEWAY_UNAVAILABLE', retryable: true });
		}
		const captured = await merchant(alpha).post(`/api/v1/payments/${authorized._id}/capture`).send({});
		expect(captured.status).toBe(502);
		await asUser(superAdmin).post(`/core/payments/${authorized._id}/sync`).expect(200);

		// Past its limit the PENDING payment is still not expired.
		const longAgo = new Date(Date.now() - 10 * config.payments.pendingMaxAgeMs);
		await Payment.updateOne({ _id: pending.payment.id }, { $set: { createdAt: longAgo, pendingExpiresAt: longAgo } });
		await queue.enqueue(JobNames.PAYMENT_SWEEP_STUCK, {});
		await queue.runUntilIdle({ ignoreRunAt: true, names: [JobNames.PAYMENT_SWEEP_STUCK] });
		expect(await Payment.findById(pending.payment.id).lean()).toMatchObject({ status: 'PENDING', failure: null });
		expect((await Payment.findById(authorized._id).lean()).status).toBe('AUTHORIZED');

		// The old account is back: the payment the customer made is found.
		await createAcquirer(alpha.merchant._id, 'razorpay', entryOf(ALPHA));
		invalidateMerchantClient(alpha.merchant._id, 'razorpay');
		await asUser(superAdmin).post(`/core/payments/${pending.payment.id}/sync`).expect(200);
		expect((await Payment.findById(pending.payment.id).lean()).status).toBe('AUTHORIZED');
	});

	it('keys of another account: a pending refund is neither failed nor given back', async () => {
		const payment = await pay(alpha);
		mock.failNext({ method: 'POST', path: /\/refund$/ }, 'timeout', { applyFirst: true, times: 5 });
		const refund = await merchant(alpha).post(`/api/v1/payments/${payment._id}/refunds`).send({ amount: 1000 });
		expect(refund.body.data).toMatchObject({ status: 'PENDING', gatewayRefundRef: null });
		mock.clearFaults();
		await createAcquirer(alpha.merchant._id, 'razorpay', entryOf(BRAVO)); // a direct write
		invalidateMerchantClient(alpha.merchant._id, 'razorpay');

		const poll = () => refundService.pollRefundStatus(refund.body.data.id, systemContext('test', 'test'));
		expect((await poll()).data).toEqual({ resolved: false, status: 'PENDING' });
		expect(await Payment.findById(payment._id).lean()).toMatchObject({ amountRefundPending: 1000 });

		// The old account is back: the refund it made is found.
		await createAcquirer(alpha.merchant._id, 'razorpay', entryOf(ALPHA));
		invalidateMerchantClient(alpha.merchant._id, 'razorpay');
		expect((await poll()).data).toEqual({ resolved: true, status: 'PROCESSED' });
		expect(mock.state.refunds.size).toBe(1);
	});

	it('disabled credentials: polls leave the payment PENDING, nothing is called with any other keys', async () => {
		const { payment } = await createPending(alpha);
		mock.customerPays(payment.gatewayRef);
		await MerchantGatewayCredential.updateOne(
			{ merchantId: alpha.merchant._id, gatewayCode: 'razorpay' },
			{ $set: { status: 'DISABLED' } }
		);
		invalidateMerchantClient(alpha.merchant._id, 'razorpay');
		// Even past the pending deadline the poll cannot decide anything without the merchant's keys.
		await Payment.updateOne(
			{ _id: payment.id },
			{ $set: { createdAt: new Date(Date.now() - 10 * config.payments.pendingMaxAgeMs) } }
		);

		mock.calls.length = 0;
		// The poll cannot decide anything: it keeps asking (later) instead of failing the payment.
		await expect(
			queue.runUntilIdle({ ignoreRunAt: true, names: [JobNames.PAYMENT_POLL_STATUS], maxJobs: 3 })
		).rejects.toThrow('exceeded maxJobs');
		await queue.enqueue(JobNames.PAYMENT_SWEEP_STUCK, {});
		await queue.runUntilIdle({ ignoreRunAt: true, names: [JobNames.PAYMENT_SWEEP_STUCK] });
		expect(mock.calls).toEqual([]);
		expect(await Payment.findById(payment.id).lean()).toMatchObject({ status: 'PENDING', failure: null });

		const sync = await asUser(alpha.user).post(`/core/payments/${payment.id}/sync`);
		expect(sync.status).toBe(200); // checked: no change (GATEWAY_UNAVAILABLE recorded on the event)
		expect((await Payment.findById(payment.id).lean()).status).toBe('PENDING');
		expect(mock.calls).toEqual([]);
		expect(JSON.stringify(sync.body)).not.toContain(BRAVO.keyId);

		const resolution = await resolveMerchantClient('razorpay', alpha.merchant._id);
		expect(resolution).toEqual({ ok: false, reason: UnavailableReason.DISABLED, message: expect.any(String) });

		// Enabled again: the next poll finds the authorization with the merchant's own keys.
		await MerchantGatewayCredential.updateOne(
			{ merchantId: alpha.merchant._id, gatewayCode: 'razorpay' },
			{ $set: { status: 'ACTIVE' } }
		);
		invalidateMerchantClient(alpha.merchant._id, 'razorpay');
		await queue.enqueue(JobNames.PAYMENT_POLL_STATUS, { paymentId: payment.id });
		await queue.runUntilIdle({ ignoreRunAt: true, names: [JobNames.PAYMENT_POLL_STATUS] });
		expect((await Payment.findById(payment.id).lean()).status).toBe('AUTHORIZED');
		expect(keyIdsOf(mock.calls)).toEqual([ALPHA.keyId]);
	});

	it('a payment for a merchant whose only Razorpay entry is disabled is not routed to it', async () => {
		await MerchantGatewayCredential.updateOne(
			{ merchantId: bravo.merchant._id, gatewayCode: 'razorpay' },
			{ $set: { status: 'DISABLED' } }
		);
		invalidateMerchantClient(bravo.merchant._id, 'razorpay');
		mock.calls.length = 0;
		const res = await merchant(bravo).post('/api/v1/payments').send(CARD);
		expect(res.status).toBe(200);
		expect(res.body.data.status).toBe('FAILED');
		expect(mock.calls).toEqual([]);
	});

	describe('platform checks', () => {
		it('the health probe uses a merchant account (no platform keys) and reveals no key', async () => {
			mock.calls.length = 0;
			const probe = await asUser(superAdmin).post('/core/gateways/razorpay/health-check');
			expect(probe.status).toBe(200);
			expect(probe.body.data.probe).toMatchObject({ healthy: true });
			expect(mock.callsTo('GET', '/orders')).toHaveLength(1);
			expect([ALPHA.keyId, BRAVO.keyId]).toContain(mock.callsTo('GET', '/orders')[0].keyId);

			const health = await api().get('/health');
			const text = JSON.stringify(health.body);
			for (const value of [ALPHA.keyId, ALPHA.keySecret, BRAVO.keyId, BRAVO.keySecret]) {
				expect(text).not.toContain(value);
			}
			expect(health.body.data.checks.gateways.razorpay).toMatchObject({
				configured: true,
				status: 'merchant credentials',
				platformKeys: 'not configured',
			});
		});

		it('without merchant credentials the probe is skipped and the gateway is not taken DOWN', async () => {
			await MerchantGatewayCredential.deleteMany({ gatewayCode: 'razorpay' });
			clearMerchantClients();
			for (let round = 0; round < 3; round++) {
				const probe = await asUser(superAdmin).post('/core/gateways/razorpay/health-check');
				expect(probe.body.data.probe).toMatchObject({ healthy: false, error: 'no merchant credentials' });
			}
			expect((await Gateway.findOne({ code: 'razorpay' }).lean()).health.status).toBe('UP');
			expect(mock.calls).toEqual([]);
		});

		it("a merchant's refused keys are not an outage: the probe tries another merchant, else health is unchanged", async () => {
			// BRAVO's keys are revoked at the gateway; ALPHA's still work.
			({ mock } = registerRazorpayMock({}, { accounts: [ALPHA] }));
			for (let round = 0; round < 3; round++) {
				const probe = await asUser(superAdmin).post('/core/gateways/razorpay/health-check');
				expect(probe.body.data.probe).toMatchObject({ healthy: true });
			}

			// Every merchant's keys revoked: skipped, never DOWN.
			({ mock } = registerRazorpayMock(
				{},
				{ accounts: [{ keyId: 'rzp_test_SomeoneElse01', keySecret: 'unrelated_secret_mock_only_000001' }] }
			));
			for (let round = 0; round < 3; round++) {
				const probe = await asUser(superAdmin).post('/core/gateways/razorpay/health-check');
				expect(probe.body.data.probe).toMatchObject({ healthy: false, error: 'no merchant credentials' });
			}
			expect((await Gateway.findOne({ code: 'razorpay' }).lean()).health.status).toBe('UP');
			expect(mock.callsTo('GET', '/orders').length).toBeGreaterThan(0);
		});

		it('transaction sync runs per merchant with its own keys and tags the records with the merchant', async () => {
			const a = await pay(alpha);
			const b = await pay(bravo);
			mock.calls.length = 0;
			await GatewayTransaction.deleteMany({});

			const res = await syncGatewayTransactions({ gatewayCodes: ['razorpay'] });
			expect(res.success).toBe(true);
			const [result] = res.data.results;
			expect(result).toMatchObject({ gatewayCode: 'razorpay', status: 'SYNCED' });
			expect(result.merchants).toEqual(
				expect.arrayContaining([
					expect.objectContaining({ merchantId: alpha.merchant._id, status: 'SYNCED' }),
					expect.objectContaining({ merchantId: bravo.merchant._id, status: 'SYNCED' }),
				])
			);
			expect(keyIdsOf(mock.calls).sort()).toEqual([ALPHA.keyId, BRAVO.keyId].sort());

			const records = await GatewayTransaction.find({ gatewayCode: 'razorpay' }).lean();
			const ofA = records.filter((record) => record.paymentId === a._id);
			const ofB = records.filter((record) => record.paymentId === b._id);
			expect(ofA.length).toBeGreaterThan(0);
			expect(ofB.length).toBeGreaterThan(0);
			expect(ofA.every((record) => record.merchantId === alpha.merchant._id)).toBe(true);
			expect(ofB.every((record) => record.merchantId === bravo.merchant._id)).toBe(true);
		});

		it('one merchant account that cannot be read fails the sync of that merchant only', async () => {
			mock.failNext(
				{ method: 'GET', path: '/payments' },
				{ status: 500, body: { error: { code: 'SERVER_ERROR' } } },
				{
					times: 10,
				}
			);
			const res = await syncGatewayTransactions({ gatewayCodes: ['razorpay'] });
			expect(res.success).toBe(true);
			expect(res.data.results[0]).toMatchObject({ gatewayCode: 'razorpay', status: 'FAILED' });
			expect(res.data.results[0].merchants).toHaveLength(2);
		});
	});

	describe('the resolver', () => {
		it('caches per merchant and gateway for MERCHANT_CLIENT_TTL_MS, then reads the store again', async () => {
			const first = await resolveMerchantClient('razorpay', alpha.merchant._id);
			const again = await resolveMerchantClient('razorpay', alpha.merchant._id);
			expect(again.client).toBe(first.client);
			const other = await resolveMerchantClient('razorpay', bravo.merchant._id);
			expect(other.client).not.toBe(first.client);
			expect(cachedMerchantClientCount()).toBe(2);

			const now = Date.now();
			jest.spyOn(Date, 'now').mockReturnValue(now + MERCHANT_CLIENT_TTL_MS + 1);
			const expired = await resolveMerchantClient('razorpay', alpha.merchant._id);
			expect(expired.ok).toBe(true);
			expect(expired.client).not.toBe(first.client);
		});

		it('a client registered later makes cached clients stale; failures are not cached', async () => {
			const first = await resolveMerchantClient('razorpay', alpha.merchant._id);
			({ mock } = registerRazorpayMock({}, { accounts: [ALPHA, BRAVO] }));
			const second = await resolveMerchantClient('razorpay', alpha.merchant._id);
			expect(second.client).not.toBe(first.client);

			const missing = await resolveMerchantClient('razorpay', 'mer_unknown000000000000001');
			expect(missing).toMatchObject({ ok: false, reason: UnavailableReason.NO_ENTRY });
			expect(await resolveMerchantClient('razorpay', '')).toMatchObject({ reason: UnavailableReason.NO_MERCHANT });
			expect(await resolveMerchantClient('nope', alpha.merchant._id)).toMatchObject({
				reason: UnavailableReason.NO_CLIENT,
			});
			await createAcquirer('mer_unknown000000000000001', 'razorpay', entryOf(BRAVO));
			expect((await resolveMerchantClient('razorpay', 'mer_unknown000000000000001')).ok).toBe(true);
		});

		it('an entry that was never verified is not usable', async () => {
			await createAcquirer(alpha.merchant._id, 'razorpay', { ...entryOf(ALPHA), verifiedAt: null });
			invalidateMerchantClient(alpha.merchant._id);
			expect(await resolveMerchantClient('razorpay', alpha.merchant._id)).toMatchObject({
				ok: false,
				reason: UnavailableReason.NOT_VERIFIED,
			});
		});

		it('a merchant client holds its secrets out of sight: not enumerable, not serialized', async () => {
			const { client } = await resolveMerchantClient('razorpay', alpha.merchant._id);
			const text = JSON.stringify(client) + JSON.stringify(Object.keys(client)) + require('util').inspect(client);
			for (const secret of [ALPHA.keySecret]) expect(text).not.toContain(secret);
		});
	});
});
