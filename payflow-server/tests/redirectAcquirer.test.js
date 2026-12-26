const { REDIRECT_GATEWAY_CODE, registerRedirectGateway } = require('./fixtures/redirectGateway');
const { useTestDb, clearTestDb, api, asMerchantStored, createMerchantWithTeam, restoreGateways } = require('./helpers');
const LedgerTransaction = require('../src/database/models/ledgerTransaction.js');
const Merchant = require('../src/database/models/merchant.js');
const Payment = require('../src/database/models/payment.js');
const PaymentAttempt = require('../src/database/models/paymentAttempt.js');
const PaymentEvent = require('../src/database/models/paymentEvent.js');
const { RETURN_TOKEN_TTL_SEC, createCheckoutToken } = require('../src/modules/checkout/token.js');
const { lockManager, lockKey } = require('../src/shared/lock/index.js');
const AppLogger = require('../src/shared/loggers/AppLogger.js');
const { queue } = require('../src/shared/queue/index.js');

/**
 * An acquirer with its own payment page (docs/ACQUIRERS.md section 7.2), end to end: create ->
 * redirect -> the customer comes back to /checkout/:paymentId/return -> only the acquirer's own
 * answer decides.
 */

const CARD = { amount: 150000, currency: 'INR', method: 'card' };

describe('redirect acquirer', () => {
	useTestDb('redirect_acquirer');
	let team;
	let gateway;

	beforeEach(async () => {
		await clearTestDb();
		team = await createMerchantWithTeam({ acquirers: [{ gatewayCode: REDIRECT_GATEWAY_CODE, priority: 1 }] });
		gateway = await registerRedirectGateway();
	});
	afterEach(() => restoreGateways());

	async function createPayment(fields = {}) {
		const res = await asMerchantStored(team.merchant._id, team.apiKeySecret)
			.post('/api/v1/payments')
			.send({ ...CARD, returnUrl: 'https://shop.example/thanks', ...fields });
		expect(res.status).toBe(200);
		const payment = res.body.data;
		const request = gateway.payments.get(payment.gatewayRef)?.request;
		return { payment, request, returnPath: request?.returnUrl.replace('http://localhost:4000', '') };
	}
	const statusOf = async (paymentId) => (await Payment.findById(paymentId).lean()).status;
	const queryOf = (res) => Object.fromEntries(new URL(res.headers.location).searchParams);

	it("authorize gets PayFlow's own return URL and the customer data; the merchant gets the acquirer's page", async () => {
		const { payment, request } = await createPayment({
			orderId: 'order-9',
			description: 'Two shirts',
			customer: { name: 'Asha Rao', email: 'asha@example.com', phone: '+919999999999' },
		});
		expect(payment).toMatchObject({
			status: 'PENDING',
			nextAction: { type: 'redirect', url: `https://acquirer.example/pay/${payment.gatewayRef}` },
		});
		expect(request).toMatchObject({
			orderId: 'order-9',
			description: 'Two shirts',
			customer: { name: 'Asha Rao', email: 'asha@example.com', phone: '+919999999999' },
		});
		const url = new URL(request.returnUrl);
		expect(url.origin + url.pathname).toBe(`http://localhost:4000/checkout/${payment.id}/return`);
		const expiresAt = Number(url.searchParams.get('token').split('.')[0]) * 1000;
		expect(expiresAt).toBeGreaterThan(Date.now() + 2 * 24 * 3600 * 1000);
		expect(request.returnUrl).not.toContain('shop.example');
	});

	it.each(['get', 'post'])('success (%s): captured once, then to the merchant with the order id', async (method) => {
		const { payment, returnPath } = await createPayment({ orderId: 'order-9' });
		gateway.finish(payment.gatewayRef, 'AUTHORIZED');
		const res = await api()[method](returnPath);
		expect(res.status).toBe(303);
		expect(res.headers.location).toMatch(/^https:\/\/shop\.example\/thanks\?/);
		expect(queryOf(res)).toEqual({ payflow_payment_id: payment.id, payflow_order_id: 'order-9', status: 'CAPTURED' });
		expect(await statusOf(payment.id)).toBe('CAPTURED');
		expect(gateway.callsTo('capture')).toBe(1);
	});

	it('manual capture stops at AUTHORIZED', async () => {
		const { payment, returnPath } = await createPayment({ captureMode: 'manual' });
		gateway.finish(payment.gatewayRef, 'AUTHORIZED');
		expect(queryOf(await api().get(returnPath)).status).toBe('AUTHORIZED');
		expect(gateway.callsTo('capture')).toBe(0);
	});

	it.each(['FAILED', 'VOIDED'])('%s on the acquirer page: the payment fails', async (status) => {
		const { payment, returnPath } = await createPayment();
		gateway.finish(payment.gatewayRef, status);
		expect(queryOf(await api().get(returnPath)).status).toBe('FAILED');
		expect(await statusOf(payment.id)).toBe('FAILED');
	});

	it('still pending, unreachable or busy: the being-confirmed page (202), and nothing is decided', async () => {
		const { payment, returnPath } = await createPayment({ orderId: 'order-9' });
		const pending = await api().get(returnPath);
		expect(pending.status).toBe(202);
		expect(pending.text).toContain('being confirmed');
		// The link back to the merchant says which payment it was.
		expect(pending.text).toContain(`payflow_payment_id=${payment.id}&amp;payflow_order_id=order-9&amp;status=PENDING`);

		gateway.finish(payment.gatewayRef, 'CAPTURED');
		gateway.reachable = false;
		expect((await api().get(returnPath)).status).toBe(202);
		gateway.reachable = true;
		jest.replaceProperty(require('../src/config.js').payments, 'lockWaitMs', 50);
		await lockManager.withLock(lockKey.payment(payment.id), async () => {
			expect((await api().get(returnPath)).status).toBe(202);
		});
		expect(await statusOf(payment.id)).toBe('PENDING');
		expect((await api().get(returnPath)).status).toBe(303);
	});

	it('a status forged in the query or the body is ignored', async () => {
		const { payment, returnPath } = await createPayment();
		const forged = { status: 'CAPTURED', result: 'success', amount: '150000', token: 'x' };
		expect((await api().get(`${returnPath}&status=CAPTURED&token=EC-1`)).status).toBe(202);
		expect((await api().post(returnPath).type('form').send(forged)).status).toBe(202);
		expect(await statusOf(payment.id)).toBe('PENDING');

		gateway.finish(payment.gatewayRef, 'FAILED');
		const res = await api().post(`${returnPath}&status=CAPTURED`).type('form').send(forged);
		expect(queryOf(res).status).toBe('FAILED');
	});

	it('a duplicate or simultaneous return changes nothing more', async () => {
		const { payment, returnPath } = await createPayment();
		gateway.finish(payment.gatewayRef, 'AUTHORIZED');
		await Promise.all([api().get(returnPath), api().post(returnPath)]);
		await queue.runUntilIdle({ ignoreRunAt: true, names: ['payment.auto_capture'] });
		const again = await api().get(returnPath);
		expect(queryOf(again).status).toBe('CAPTURED');
		expect(gateway.callsTo('capture')).toBe(1);
		expect(await PaymentEvent.countDocuments({ paymentId: payment.id, type: 'PAYMENT_CAPTURED' })).toBe(1);
		expect(await LedgerTransaction.countDocuments({ paymentId: payment.id, type: 'PAYMENT_CAPTURE' })).toBe(1);
	});

	it('only a return token opens the return route, and it opens nothing else', async () => {
		const { payment, returnPath } = await createPayment();
		const other = await createPayment();
		gateway.finish(payment.gatewayRef, 'AUTHORIZED');
		const asked = gateway.callsTo('fetchStatus');
		const open = (token) => api().get(`/checkout/${payment.id}/return`).query({ token });

		const otherToken = new URL(other.request.returnUrl).searchParams.get('token');
		const payToken = createCheckoutToken(payment.id).token;
		const resultToken = createCheckoutToken(payment.id, { scope: 'result' }).token;
		for (const token of [undefined, 'x', otherToken, payToken, resultToken]) {
			const res = await open(token);
			expect(res.status).toBe(401);
			expect(res.text).not.toContain('shop.example');
		}
		const expired = await open(createCheckoutToken(payment.id, { scope: 'return', ttlSec: -1 }).token);
		expect(expired.status).toBe(401);
		expect(expired.text).toContain('This payment link has expired');
		expect(expired.text).toContain(`https://shop.example/thanks?payflow_payment_id=${payment.id}`);
		expect(gateway.callsTo('fetchStatus')).toBe(asked);

		const token = new URLSearchParams(returnPath.split('?')[1]).get('token');
		expect((await api().get(`/checkout/${payment.id}`).query({ token })).status).toBe(401);
		expect((await api().get(`/checkout/${payment.id}/result`).query({ token })).status).toBe(401);
		expect((await api().post(`/checkout/${payment.id}/cancel`).type('form').send({ token })).status).toBe(401);
		expect((await api().post(`/checkout/${payment.id}/complete`).type('form').send({ token })).status).toBe(401);
		expect(await statusOf(payment.id)).toBe('PENDING');
	});

	it('the return link outlives the payment: a late customer still reaches the merchant', async () => {
		expect(RETURN_TOKEN_TTL_SEC).toBeGreaterThan(2 * 24 * 3600);
		const { payment, returnPath } = await createPayment();
		gateway.finish(payment.gatewayRef, 'FAILED');
		await queue.runUntilIdle({ ignoreRunAt: true, names: ['payment.poll_status'] });
		const realNow = Date.now.bind(Date);
		const clock = jest.spyOn(Date, 'now').mockImplementation(() => realNow() + 24 * 3600 * 1000);
		try {
			expect(queryOf(await api().get(returnPath)).status).toBe('FAILED');
		} finally {
			clock.mockRestore();
		}
	});

	it('works for a merchant that was suspended while its customer was paying', async () => {
		const { payment, returnPath } = await createPayment();
		gateway.finish(payment.gatewayRef, 'AUTHORIZED');
		await Merchant.updateOne({ _id: team.merchant._id }, { $set: { status: 'SUSPENDED' } });
		expect(queryOf(await api().get(returnPath)).status).toBe('CAPTURED');
	});

	it('an authorize that throws after the acquirer took the payment is resolved by the job, not forgotten', async () => {
		const authorize = gateway.authorize.bind(gateway);
		jest.spyOn(gateway, 'authorize').mockImplementationOnce(async (...args) => {
			await authorize(...args);
			throw new Error('the answer could not be read');
		});
		const { payment } = await createPayment();
		expect(payment).toMatchObject({ status: 'FAILED', failure: { code: 'GATEWAY_TIMEOUT', retryable: true } });
		const attemptOf = () => PaymentAttempt.findOne({ paymentId: payment.id }).lean();
		expect(await attemptOf()).toMatchObject({ status: 'TIMEOUT', resolution: null });

		gateway.finish('rdr_1', 'CAPTURED');
		await queue.runUntilIdle({ ignoreRunAt: true, names: ['payment.resolve_timeout'] });
		expect(gateway.payments.get('rdr_1').status).toBe('VOIDED');
		expect(await attemptOf()).toMatchObject({ resolution: 'VOIDED', gatewayRef: 'rdr_1' });
		expect(await statusOf(payment.id)).toBe('FAILED');
		expect(await LedgerTransaction.countDocuments({ paymentId: payment.id })).toBe(0);
	});

	describe('a next action PayFlow does not know', () => {
		it.each([[{ type: 'form_post', url: 'https://acquirer.example' }], [{ type: 'redirect' }]])(
			'%j: logged, reversed and FAILED - never a PENDING payment nobody can pay',
			async (nextAction) => {
				const log = jest.spyOn(AppLogger, 'error');
				gateway.nextAction = nextAction;
				const { payment } = await createPayment();
				expect(payment).toMatchObject({
					status: 'FAILED',
					attemptCount: 1,
					failure: { code: 'GATEWAY_ERROR', gatewayCode: REDIRECT_GATEWAY_CODE, retryable: false },
				});
				expect(gateway.payments.get('rdr_1').status).toBe('VOIDED');
				expect(await PaymentAttempt.findOne({ paymentId: payment.id }).lean()).toMatchObject({ resolution: 'VOIDED' });
				expect(JSON.stringify(log.mock.calls)).toContain('next action PayFlow cannot use');
			}
		);

		it('a customer who approves it anyway gets the money back (late-charge watch)', async () => {
			gateway.nextAction = { type: 'await_approval' };
			const { payment } = await createPayment();
			expect(payment).toMatchObject({ status: 'FAILED', gatewayCode: REDIRECT_GATEWAY_CODE, gatewayRef: 'rdr_1' });
			gateway.finish('rdr_1', 'CAPTURED');
			await queue.runUntilIdle({ ignoreRunAt: true, names: ['payment.poll_status'] });
			await queue.runUntilIdle({ ignoreRunAt: true, names: ['payment.reverse_late_charge'] });
			expect(gateway.payments.get('rdr_1').status).toBe('VOIDED');
			expect(await statusOf(payment.id)).toBe('FAILED');
		});

		it('a reversal that does not work right now is finished by the resolve job', async () => {
			gateway.nextAction = { type: 'form_post' };
			jest
				.spyOn(gateway, 'voidPayment')
				.mockResolvedValueOnce({ outcome: 'TIMEOUT', retryable: true, error: { code: 'GATEWAY_TIMEOUT' } });
			const { payment } = await createPayment();
			expect(payment.status).toBe('FAILED');
			expect(gateway.payments.get('rdr_1').status).toBe('PENDING');
			await queue.runUntilIdle({ ignoreRunAt: true, names: ['payment.resolve_timeout'] });
			expect(gateway.payments.get('rdr_1').status).toBe('VOIDED');
		});
	});
});
