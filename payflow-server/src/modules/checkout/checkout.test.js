const { createCheckoutToken } = require('./token.js');
const { registerRazorpayMock } = require('../../../tests/fixtures/razorpayMock');
const {
	useTestDb,
	clearTestDb,
	api,
	asMerchantStored,
	createMerchantWithTeam,
	createRazorpayGateway,
	restoreGateways,
} = require('../../../tests/helpers');
const GatewayTransaction = require('../../database/models/gatewayTransaction.js');
const LedgerTransaction = require('../../database/models/ledgerTransaction.js');
const MerchantGatewayCredential = require('../../database/models/merchantGatewayCredential.js');
const Payment = require('../../database/models/payment.js');
const PaymentEvent = require('../../database/models/paymentEvent.js');
const { queue } = require('../../shared/queue/index.js');
const { invalidateMerchantClient } = require('../payment/gateways/merchantClients.js');

/**
 * The hosted checkout page with Razorpay: create -> page -> Razorpay Checkout (mocked) ->
 * complete. The browser is never trusted: signature, order, amount and currency are checked
 * against Razorpay before the state machine moves.
 */

const CARD = {
	amount: 150000,
	currency: 'INR',
	method: 'card',
	methodDetails: { cardNetwork: 'visa', cardLast4: '4242' },
};

describe('hosted checkout (Razorpay)', () => {
	useTestDb('checkout');
	let team;
	let mock;

	beforeEach(async () => {
		await clearTestDb();
		team = await createMerchantWithTeam();
		await createRazorpayGateway();
		({ mock } = registerRazorpayMock());
	});
	afterEach(() => restoreGateways());

	async function createPayment(fields = {}) {
		const res = await asMerchantStored(team.merchant._id, team.apiKeySecret)
			.post('/api/v1/payments')
			.send({ ...CARD, ...fields });
		expect(res.status).toBe(200);
		const url = new URL(res.body.data.nextAction.url);
		return { payment: res.body.data, token: url.searchParams.get('token'), path: url.pathname };
	}

	const complete = (paymentId, body) => api().post(`/checkout/${paymentId}/complete`).type('form').send(body);

	describe('creating a Razorpay payment', () => {
		it('answers PENDING with the order as gatewayRef and a short-lived hosted checkout link', async () => {
			const { payment, token } = await createPayment({ customer: { name: 'Asha Rao', email: 'asha@example.com' } });
			expect(payment).toMatchObject({ status: 'PENDING', gatewayCode: 'razorpay', attemptCount: 1 });
			expect(payment.gatewayRef).toMatch(/^order_/);
			expect(payment.nextAction).toMatchObject({ type: 'redirect', expiresAt: expect.any(String) });
			expect(payment.nextAction.url).toBe(
				`http://localhost:4000/checkout/${payment.id}?token=${encodeURIComponent(token)}`
			);
			expect(new Date(payment.nextAction.expiresAt).getTime()).toBeGreaterThan(Date.now());
			const [order] = mock.state.orders.values();
			expect(order).toMatchObject({ amount: 150000, currency: 'INR', notes: { payflow_payment_id: payment.id } });
		});
	});

	describe('GET /checkout/:paymentId', () => {
		it('renders Razorpay Checkout for the order, with a CSP that allows Razorpay only', async () => {
			const { payment, token } = await createPayment({ description: 'Order #77' });
			const res = await api().get(`/checkout/${payment.id}`).query({ token });
			expect(res.status).toBe(200);
			expect(res.headers['content-type']).toMatch(/text\/html/);
			expect(res.headers['cache-control']).toBe('no-store');
			expect(res.text).toContain(payment.gatewayRef);
			expect(res.text).toContain(mock.credentials.keyId);
			expect(res.text).toContain('INR 1500.00');
			expect(res.text).toContain('https://checkout.razorpay.com/v1/checkout.js');
			expect(res.text).toContain('"retry":{"enabled":false}');
			expect(res.text).not.toContain(mock.credentials.keySecret);

			const csp = res.headers['content-security-policy'];
			const nonce = /'nonce-([^']+)'/.exec(csp)[1];
			expect(res.text).toContain(`nonce="${nonce}"`);
			expect(csp).toContain("default-src 'none'");
			expect(csp).toMatch(/script-src 'nonce-[^']+' https:\/\/checkout\.razorpay\.com;/);
			expect(csp).toContain('frame-src https://api.razorpay.com https://checkout.razorpay.com');
			const hosts = csp.match(/https:\/\/[a-z0-9.-]+/g);
			expect(hosts.every((host) => host.endsWith('.razorpay.com'))).toBe(true);
			expect(res.headers['cross-origin-opener-policy']).toBe('same-origin-allow-popups');
		});

		it('404 for an unknown or malformed payment id, 401 for a missing, tampered or expired token', async () => {
			const { payment, token } = await createPayment();
			const unknown = await api().get('/checkout/pay_DoesNotExist0000000001').query({ token });
			expect(unknown.status).toBe(404);
			expect(unknown.text).toContain('Payment not found');
			expect((await api().get('/checkout/not-a-payment')).status).toBe(404);

			const missing = await api().get(`/checkout/${payment.id}`);
			expect(missing.status).toBe(401);
			expect(missing.text).toContain('CHECKOUT_TOKEN_INVALID');
			const [expires, mac] = token.split('.');
			const tampered = await api()
				.get(`/checkout/${payment.id}`)
				.query({ token: `${Number(expires) + 60}.${mac}` });
			expect(tampered.status).toBe(401);
			const otherPayment = await createPayment();
			const foreign = await api().get(`/checkout/${payment.id}`).query({ token: otherPayment.token });
			expect(foreign.status).toBe(401);

			const expired = createCheckoutToken(payment.id, { now: Date.now() - 2 * 3600 * 1000 }).token;
			const old = await api().get(`/checkout/${payment.id}`).query({ token: expired });
			expect(old.status).toBe(401);
			expect(old.text).toContain('This payment link has expired');
		});

		describe("the link follows the session timeout of the merchant's Razorpay entry", () => {
			const setSessionTimeout = (minutes) =>
				MerchantGatewayCredential.updateOne(
					{ merchantId: team.merchant._id, gatewayCode: 'razorpay' },
					{ $set: { sessionTimeout: minutes } }
				);
			/** Opens the page as if `offsetMs` had passed (the token is checked against Date.now()). */
			async function openAfter(paymentId, token, offsetMs) {
				const realNow = Date.now.bind(Date);
				const clock = jest.spyOn(Date, 'now').mockImplementation(() => realNow() + offsetMs);
				try {
					return await api().get(`/checkout/${paymentId}`).query({ token });
				} finally {
					clock.mockRestore();
				}
			}

			it('a 2-minute timeout: the page opens at 1 minute and says the link expired after 2 minutes', async () => {
				await setSessionTimeout(2);
				const { payment, token } = await createPayment();
				expect(payment.sessionTimeoutSec).toBe(120);

				const early = await openAfter(payment.id, token, 60 * 1000);
				expect(early.status).toBe(200);
				expect(early.text).toContain(payment.gatewayRef);

				const late = await openAfter(payment.id, token, 2 * 60 * 1000 + 1000);
				expect(late.status).toBe(401);
				expect(late.text).toContain('This payment link has expired');
			});

			it('a 60-minute timeout: the page still opens after the default 15 minutes', async () => {
				await setSessionTimeout(60);
				const { payment, token } = await createPayment();

				const res = await openAfter(payment.id, token, 20 * 60 * 1000);
				expect(res.status).toBe(200);
				expect(res.text).toContain(payment.gatewayRef);
				const gone = await openAfter(payment.id, token, 61 * 60 * 1000);
				expect(gone.status).toBe(401);
			});

			it('0 = default: the page expires after CHECKOUT_TOKEN_TTL_SEC as before', async () => {
				await setSessionTimeout(0);
				const { payment, token } = await createPayment();
				const ttlMs = require('../../config.js').checkout.tokenTtlSec * 1000;

				expect((await openAfter(payment.id, token, ttlMs - 5000)).status).toBe(200);
				const late = await openAfter(payment.id, token, ttlMs + 1000);
				expect(late.status).toBe(401);
				expect(late.text).toContain('This payment link has expired');
			});
		});
	});

	describe('POST /checkout/:paymentId/complete', () => {
		it('valid answer: verifies, reads back, AUTHORIZED then CAPTURED (auto capture), redirects to the result', async () => {
			const { payment, token } = await createPayment();
			const { checkout, payment: razorpayPayment } = mock.customerPays(payment.gatewayRef);
			const res = await complete(payment.id, { token, ...checkout });
			expect(res.status).toBe(303);
			expect(res.headers.location).toMatch(new RegExp(`^/checkout/${payment.id}/result\\?token=`));

			const stored = await Payment.findById(payment.id).lean();
			const { fee } = mock.feeOf(150000);
			expect(stored).toMatchObject({
				status: 'CAPTURED',
				amountAuthorized: 150000,
				amountCaptured: 150000,
				fees: { gatewayFee: fee },
				nextAction: null,
			});
			const types = (await PaymentEvent.find({ paymentId: payment.id }).sort({ createdAt: 1 }).lean()).map(
				(e) => e.type
			);
			expect(types.indexOf('PAYMENT_AUTHORIZED')).toBeGreaterThan(-1);
			expect(types.indexOf('PAYMENT_CAPTURED')).toBeGreaterThan(types.indexOf('PAYMENT_AUTHORIZED'));
			expect(mock.callsTo('GET', `/payments/${razorpayPayment.id}`)).toHaveLength(1);
			expect(mock.callsTo('POST', `/payments/${razorpayPayment.id}/capture`)).toHaveLength(1);
			expect(await LedgerTransaction.countDocuments({ paymentId: payment.id, type: 'PAYMENT_CAPTURE' })).toBe(1);
			expect(await GatewayTransaction.findOne({ gatewayPaymentRef: razorpayPayment.id }).lean()).toMatchObject({
				status: 'CAPTURED',
				fee,
				paymentId: payment.id,
			});

			const result = await api().get(res.headers.location);
			expect(result.status).toBe(200);
			expect(result.text).toContain('Payment successful');

			// The auto-capture job enqueued with the authorization finds nothing left to do.
			await queue.runUntilIdle({ ignoreRunAt: true, names: ['payment.auto_capture'] });
			expect(mock.callsTo('POST', /\/capture$/)).toHaveLength(1);
		});

		it('sends the customer to the merchant returnUrl with the outcome', async () => {
			const { payment, token } = await createPayment({ returnUrl: 'https://shop.example/thanks?order=9' });
			const { checkout } = mock.customerPays(payment.gatewayRef);
			const page = await api().get(`/checkout/${payment.id}`).query({ token });
			expect(page.headers['content-security-policy']).toContain("form-action 'self' https://shop.example");
			const res = await complete(payment.id, { token, ...checkout });
			expect(res.status).toBe(303);
			const location = new URL(res.headers.location);
			expect(location.origin + location.pathname).toBe('https://shop.example/thanks');
			expect(Object.fromEntries(location.searchParams)).toEqual({
				order: '9',
				payflow_payment_id: payment.id,
				status: 'CAPTURED',
			});
		});

		it('manual capture mode stops at AUTHORIZED; the merchant captures through the API', async () => {
			const { payment, token } = await createPayment({ captureMode: 'manual' });
			const { checkout } = mock.customerPays(payment.gatewayRef);
			await complete(payment.id, { token, ...checkout });
			expect((await Payment.findById(payment.id).lean()).status).toBe('AUTHORIZED');
			expect(mock.callsTo('POST', /\/capture$/)).toHaveLength(0);

			const captured = await asMerchantStored(team.merchant._id, team.apiKeySecret)
				.post(`/api/v1/payments/${payment.id}/capture`)
				.send({});
			expect(captured.status).toBe(200);
			expect(captured.body.data).toMatchObject({ status: 'CAPTURED', amountCaptured: 150000 });
			expect(mock.callsTo('POST', /\/capture$/)).toHaveLength(1);
		});

		it.each([
			[
				'a tampered signature',
				(checkout) => ({ ...checkout, razorpay_signature: 'f'.repeat(64) }),
				'CHECKOUT_SIGNATURE_INVALID',
			],
			['no signature', (checkout) => ({ ...checkout, razorpay_signature: '' }), 'CHECKOUT_SIGNATURE_INVALID'],
			[
				'another payment id',
				(checkout) => ({ ...checkout, razorpay_payment_id: 'pay_Forged0000000001' }),
				'CHECKOUT_SIGNATURE_INVALID',
			],
		])('rejects %s (400) and changes nothing', async (_label, tamper, code) => {
			const { payment, token } = await createPayment();
			const { checkout } = mock.customerPays(payment.gatewayRef);
			const res = await complete(payment.id, { token, ...tamper(checkout) });
			expect(res.status).toBe(400);
			expect(res.text).toContain(code);
			expect((await Payment.findById(payment.id).lean()).status).toBe('PENDING');
			expect(mock.callsTo('POST', /\/capture$/)).toHaveLength(0);
		});

		it('rejects a validly signed answer for another order (400 CHECKOUT_MISMATCH)', async () => {
			const first = await createPayment();
			const second = await createPayment();
			const { checkout } = mock.customerPays(second.payment.gatewayRef);
			const res = await complete(first.payment.id, { token: first.token, ...checkout });
			expect(res.status).toBe(400);
			expect(res.text).toContain('CHECKOUT_MISMATCH');
			expect((await Payment.findById(first.payment.id).lean()).status).toBe('PENDING');
		});

		it('rejects an amount that does not match the payment after reading it back from Razorpay', async () => {
			const { payment, token } = await createPayment();
			const { checkout } = mock.customerPays(payment.gatewayRef, { amount: 100 });
			const res = await complete(payment.id, { token, ...checkout });
			expect(res.status).toBe(400);
			expect(res.text).toContain('CHECKOUT_MISMATCH');
			expect((await Payment.findById(payment.id).lean()).status).toBe('PENDING');
			expect(mock.callsTo('POST', /\/capture$/)).toHaveLength(0);
		});

		it('a replayed completion changes nothing (one capture, one ledger posting)', async () => {
			const { payment, token } = await createPayment();
			const { checkout } = mock.customerPays(payment.gatewayRef);
			const first = await complete(payment.id, { token, ...checkout });
			const replay = await complete(payment.id, { token, ...checkout });
			expect(first.status).toBe(303);
			expect(replay.status).toBe(303);
			expect(mock.callsTo('POST', /\/capture$/)).toHaveLength(1);
			expect(await PaymentEvent.countDocuments({ paymentId: payment.id, type: 'PAYMENT_CAPTURED' })).toBe(1);
			expect(await LedgerTransaction.countDocuments({ paymentId: payment.id, type: 'PAYMENT_CAPTURE' })).toBe(1);
		});

		it('an expired link proves nothing by itself, but a payment Razorpay confirms is still completed', async () => {
			const { payment } = await createPayment();
			const { checkout } = mock.customerPays(payment.gatewayRef);
			const expired = createCheckoutToken(payment.id, { now: Date.now() - 2 * 3600 * 1000 }).token;

			// Without a valid Razorpay signature nothing changes.
			const forged = await complete(payment.id, { token: expired, ...checkout, razorpay_signature: 'f'.repeat(64) });
			expect(forged.status).toBe(400);
			expect((await Payment.findById(payment.id).lean()).status).toBe('PENDING');
			// A link that is not PayFlow's (wrong signature) is refused outright.
			const wrongLink = createCheckoutToken('pay_someoneElse000000000001').token;
			expect((await complete(payment.id, { token: wrongLink, ...checkout })).status).toBe(401);

			// The customer paid after the link expired: Razorpay's signature and read-back prove it.
			const res = await complete(payment.id, { token: expired, ...checkout });
			expect(res.status).toBe(303);
			expect((await Payment.findById(payment.id).lean()).status).not.toBe('PENDING');
		});

		it('an expired link cannot be renewed: a reported failure needs a valid link, and no answer hands out a checkout link', async () => {
			const { payment } = await createPayment({
				captureMode: 'manual',
				customer: { name: 'Asha Rao', email: 'asha@example.com', phone: '+919999999999' },
			});
			const expired = createCheckoutToken(payment.id, { now: Date.now() - 2 * 3600 * 1000 }).token;

			// Without a Razorpay signature an expired link is refused, as on every other route.
			const renewed = await complete(payment.id, { token: expired, status: 'failed' });
			expect(renewed.status).toBe(401);
			expect(renewed.headers.location).toBeUndefined();
			expect(renewed.text).toContain('This payment link has expired');
			expect(renewed.text).not.toContain('asha@example.com');
			expect((await Payment.findById(payment.id).lean()).status).toBe('PENDING');

			// A payment Razorpay confirms is still completed; the result link it gets opens the result
			// page only, never the pay page and never a cancellation.
			const { checkout } = mock.customerPays(payment.gatewayRef);
			const done = await complete(payment.id, { token: expired, ...checkout });
			expect(done.status).toBe(303);
			const resultToken = new URL(done.headers.location, 'http://localhost').searchParams.get('token');
			expect((await api().get(done.headers.location)).status).toBe(200);
			expect((await api().get(`/checkout/${payment.id}`).query({ token: resultToken })).status).toBe(401);
			expect((await complete(payment.id, { token: resultToken, status: 'failed' })).status).toBe(401);
			const cancel = await api().post(`/checkout/${payment.id}/cancel`).type('form').send({ token: resultToken });
			expect(cancel.status).toBe(401);
			expect((await Payment.findById(payment.id).lean()).status).toBe('AUTHORIZED');
		});

		it('a failure reported by Checkout is confirmed with Razorpay: the payment fails with the decline', async () => {
			const { payment, token } = await createPayment();
			mock.customerPays(payment.gatewayRef, { outcome: 'failed', errorReason: 'insufficient_funds' });
			const res = await complete(payment.id, { token, status: 'failed' });
			expect(res.status).toBe(303);
			const stored = await Payment.findById(payment.id).lean();
			expect(stored).toMatchObject({
				status: 'FAILED',
				failure: { code: 'INSUFFICIENT_FUNDS', gatewayCode: 'razorpay', retryable: false },
				nextAction: null,
			});
		});

		it('when Razorpay cannot be read back the page says so (202) and the payment stays PENDING', async () => {
			const { payment, token } = await createPayment();
			const { checkout, payment: razorpayPayment } = mock.customerPays(payment.gatewayRef);
			mock.failNext({ method: 'GET', path: `/payments/${razorpayPayment.id}` }, 'network', { times: 2 });
			const res = await complete(payment.id, { token, ...checkout });
			expect(res.status).toBe(202);
			expect(res.text).toContain('being confirmed');
			expect((await Payment.findById(payment.id).lean()).status).toBe('PENDING');
		});
	});

	describe('POST /checkout/:paymentId/cancel', () => {
		it('cancels a payment nobody paid (PayFlow-side, no Razorpay money movement)', async () => {
			const { payment, token } = await createPayment();
			const res = await api().post(`/checkout/${payment.id}/cancel`).type('form').send({ token });
			expect(res.status).toBe(303);
			expect(await Payment.findById(payment.id).lean()).toMatchObject({ status: 'CANCELLED', nextAction: null });
			expect(mock.callsTo('POST', /\/(capture|refund)$/)).toHaveLength(0);
		});

		it('does not cancel a payment Razorpay already authorized: it completes it instead', async () => {
			const { payment, token } = await createPayment();
			mock.customerPays(payment.gatewayRef);
			const res = await api().post(`/checkout/${payment.id}/cancel`).type('form').send({ token });
			expect(res.status).toBe(303);
			expect((await Payment.findById(payment.id).lean()).status).toBe('CAPTURED');
		});

		it('the page of a finished payment shows its result instead of Checkout', async () => {
			const { payment, token } = await createPayment();
			await api().post(`/checkout/${payment.id}/cancel`).type('form').send({ token });
			const page = await api().get(`/checkout/${payment.id}`).query({ token });
			expect(page.status).toBe(200);
			expect(page.text).toContain('Payment cancelled');
			expect(page.text).not.toContain('checkout.razorpay.com/v1/checkout.js');
		});
	});

	it("the page and the completion answer 503 when the merchant's Razorpay credentials are disabled", async () => {
		const { payment, token } = await createPayment();
		await MerchantGatewayCredential.updateOne(
			{ merchantId: team.merchant._id, gatewayCode: 'razorpay' },
			{ $set: { status: 'DISABLED' } }
		);
		invalidateMerchantClient(team.merchant._id, 'razorpay'); // a direct write: no change listener
		const callsBefore = mock.calls.length;

		const res = await api().get(`/checkout/${payment.id}`).query({ token });
		expect(res.status).toBe(503);
		expect(res.text).toContain('GATEWAY_NOT_CONFIGURED');
		expect(res.text).not.toContain(mock.credentials.keyId);

		const { checkout } = mock.customerPays(payment.gatewayRef);
		const callsAfterPaying = mock.calls.length; // the customer paying is the mock's own work
		const done = await complete(payment.id, { token, ...checkout });
		expect(done.status).toBe(503);
		expect(callsAfterPaying).toBe(callsBefore);
		expect(mock.calls.length).toBe(callsBefore); // no call, with any account's keys
		expect(await Payment.findById(payment.id).lean()).toMatchObject({ status: 'PENDING' });
	});
});
