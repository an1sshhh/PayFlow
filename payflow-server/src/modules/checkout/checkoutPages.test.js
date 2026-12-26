const service = require('./service.js');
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
const Merchant = require('../../database/models/merchant.js');
const Payment = require('../../database/models/payment.js');
const AppLogger = require('../../shared/loggers/AppLogger.js');
const { GatewayFactory } = require('../payment/gateways/GatewayFactory.js');

/**
 * What the checkout pages do around the acquirer: the way back to the merchant, the end of the
 * link, a suspended merchant, the core's own check of a completion, and error pages.
 */

describe('checkout pages', () => {
	useTestDb('checkout_pages');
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
			.send({ amount: 150000, currency: 'INR', method: 'card', ...fields });
		expect(res.status).toBe(200);
		return { payment: res.body.data, token: new URL(res.body.data.nextAction.url).searchParams.get('token') };
	}
	const open = (paymentId, token) => api().get(`/checkout/${paymentId}`).query({ token });
	const post = (paymentId, action, body) => api().post(`/checkout/${paymentId}/${action}`).type('form').send(body);
	const statusOf = async (paymentId) => (await Payment.findById(paymentId).lean()).status;

	describe('back to the merchant', () => {
		const back = (payment, status) =>
			`https://shop.example/thanks?a=1&payflow_payment_id=${payment.id}&payflow_order_id=order-9&status=${status}`;
		const MERCHANT = { returnUrl: 'https://shop.example/thanks?a=1', orderId: 'order-9' };

		it('the redirect names the payment and the order; without an orderId only the payment', async () => {
			const first = await createPayment(MERCHANT);
			const cancelled = await post(first.payment.id, 'cancel', { token: first.token });
			expect(cancelled.headers.location).toBe(back(first.payment, 'CANCELLED'));

			const second = await createPayment({ returnUrl: MERCHANT.returnUrl });
			const res = await post(second.payment.id, 'cancel', { token: second.token });
			expect(res.headers.location).not.toContain('payflow_order_id');
		});

		it('an expired link leads back to the merchant; a link that is not ours says nothing about the payment', async () => {
			const { payment } = await createPayment(MERCHANT);
			const expired = createCheckoutToken(payment.id, { now: Date.now() - 2 * 3600 * 1000 }).token;
			const page = await open(payment.id, expired);
			expect(page.status).toBe(401);
			expect(page.text).toContain(back(payment, 'PENDING').replaceAll('&', '&amp;'));

			const forged = await open(payment.id, `${expired}x`);
			expect(forged.status).toBe(401);
			expect(forged.text).not.toContain('shop.example');
		});
	});

	it('the page stops offering the payment when the link ends', async () => {
		const { payment, token } = await createPayment({ returnUrl: 'https://shop.example/thanks' });
		const { text } = await open(payment.id, token);
		const expiresInMs = Number(/Date\.now\(\) \+ (\d+);/.exec(text)[1]);
		const left = new Date(payment.nextAction.expiresAt).getTime() - Date.now();
		expect(Math.abs(expiresInMs - left)).toBeLessThan(5000);
		expect(text).toContain('id="expired"');
		expect(text).toContain('payButton.disabled = true');
	});

	it('a suspended merchant: an open payment is not offered any more, one already paid is still completed', async () => {
		const { payment, token } = await createPayment();
		const other = await createPayment();
		await Merchant.updateOne({ _id: team.merchant._id }, { $set: { status: 'SUSPENDED' } });

		const page = await open(payment.id, token);
		expect(page.status).toBe(403);
		expect(page.text).toContain('Payment cannot be taken');
		// The customer may have paid already: the page must not deny it.
		expect(page.text).not.toContain('Nothing was charged');
		expect(page.text).toContain('do not pay again');
		expect(page.text).not.toContain('checkout.razorpay.com');
		expect(await statusOf(payment.id)).toBe('PENDING');

		const { checkout } = mock.customerPays(payment.gatewayRef);
		expect((await post(payment.id, 'complete', { token, ...checkout })).status).toBe(303);
		expect(await statusOf(payment.id)).toBe('CAPTURED');
		expect((await open(payment.id, token)).text).toContain('Payment successful');

		await post(other.payment.id, 'cancel', { token: other.token });
		expect(await statusOf(other.payment.id)).toBe('CANCELLED');
	});

	it.each([
		['amount', { amount: 1 }],
		['currency', { currency: 'USD' }],
		['gatewayRef', { gatewayRef: 'order_other' }],
		['gatewayCode', { gatewayCode: 'other' }],
		['type', { type: 'payment.failed' }],
	])('the core compares the %s of a proven completion itself', async (_field, wrong) => {
		const { payment, token } = await createPayment();
		const { constructor: Client } = GatewayFactory.getClient('razorpay');
		jest.spyOn(Client.prototype, 'verifyCheckoutCompletion').mockResolvedValue({
			ok: true,
			event: {
				gatewayCode: 'razorpay',
				type: 'payment.captured',
				gatewayRef: payment.gatewayRef,
				amount: 150000,
				currency: 'INR',
				...wrong,
			},
		});
		const res = await post(payment.id, 'complete', { token });
		expect(res.status).toBe(400);
		expect(res.text).toContain('CHECKOUT_MISMATCH');
		expect(await statusOf(payment.id)).toBe('PENDING');
	});

	describe('errors are pages, never JSON', () => {
		const expectPage = (res, status, text) => {
			expect(res.status).toBe(status);
			expect(res.headers['content-type']).toMatch(/text\/html/);
			expect(res.headers['cache-control']).toBe('no-store');
			expect(res.headers['content-security-policy']).toContain("default-src 'none'");
			expect(res.text).toContain(text);
		};

		it('an unexpected error shows no detail', async () => {
			const { payment, token } = await createPayment();
			const { constructor: Client } = GatewayFactory.getClient('razorpay');
			jest.spyOn(Client.prototype, 'hostedCheckoutPage').mockImplementation(() => {
				throw new Error('secret detail');
			});
			const res = await open(payment.id, token);
			expectPage(res, 500, 'Something went wrong');
			expect(res.text).not.toContain('secret detail');
		});

		it('requests nobody could answer are 4xx, not a server error', async () => {
			const { payment, token } = await createPayment();
			const errors = jest.spyOn(AppLogger, 'error');
			expectPage(await api().get('/checkout/%ZZ'), 400, 'This page cannot be shown');
			const manyFields = Array.from({ length: 1001 }, (_, n) => `f${n}=1`).join('&');
			const tooMany = await api().post(`/checkout/${payment.id}/complete`).type('form').send(manyFields);
			expectPage(tooMany, 413, 'This page cannot be shown');
			const forged = `token=${token}&razorpay_order_id[toString]=x&razorpay_payment_id=pay_1&razorpay_signature=ab`;
			const object = await api().post(`/checkout/${payment.id}/complete`).type('form').send(forged);
			expect(object.status).toBe(400);
			expect(object.text).toContain('CHECKOUT_SIGNATURE_INVALID');
			expect(errors).not.toHaveBeenCalled();
		});

		it('an unreadable body and an unknown page', async () => {
			const { payment } = await createPayment();
			const bad = await api()
				.post(`/checkout/${payment.id}/complete`)
				.set('Content-Type', 'application/json')
				.send('{not json');
			expectPage(bad, 400, 'This page cannot be shown');
			expectPage(await api().get(`/checkout/${payment.id}/nothing/here`), 404, 'This page cannot be shown');
			// The JSON API keeps its envelope.
			expect((await api().get('/api/v1/nothing')).headers['content-type']).toMatch(/json/);
		});
	});

	it('pages without a payment form allow no foreign host', () => {
		const csp = service.contentSecurityPolicy('n');
		expect(csp).not.toMatch(/https?:/);
		expect(csp).toContain("frame-src 'none'");
	});
});
