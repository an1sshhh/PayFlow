const { registerRazorpayMock } = require('../../../tests/fixtures/razorpayMock');
const {
	useTestDb,
	clearTestDb,
	api,
	asMerchant,
	asUser,
	createMerchantWithTeam,
	createPaymentMethodMasters,
	createRazorpayGateway,
	createUser,
	restoreGateways,
} = require('../../../tests/helpers');
const ActivityLog = require('../../database/models/activityLog.js');
const GatewayServices = require('../../database/models/gatewayServices.js');
const MerchantSettings = require('../../database/models/merchantSettings.js');
const Payment = require('../../database/models/payment.js');
const PaymentEvent = require('../../database/models/paymentEvent.js');
const WebhookDelivery = require('../../database/models/webhookDelivery.js');
const WebhookEndpoint = require('../../database/models/webhookEndpoint.js');
const { Roles } = require('../../types/roles.js');
const { checkoutMethodConfig, paidMethodFromPayment } = require('../payment/gateways/razorpay/methods.js');
const statusResolution = require('../payment/statusResolution.js');

/**
 * The hosted checkout's method restriction and the paid method (docs/CONTRACT.md 8.8), on the
 * Razorpay mock: the options passed to Razorpay Checkout show only what the merchant, the
 * acquirer's services and the declared method allow; nothing allowed opens the page unrestricted
 * (with an event); the method actually paid is stored from Razorpay's answers, and a mismatch is
 * recorded without changing the outcome.
 */

const CARD = { amount: 150000, currency: 'INR', method: 'card' };

/** @returns {object|null} the options the page passes to Razorpay Checkout */
function checkoutOptionsOf(html) {
	const match = /<script type="application\/json" id="checkout-data"[^>]*>([\s\S]*?)<\/script>/.exec(html);
	return match ? JSON.parse(match[1]) : null;
}

describe('hosted checkout methods and the paid method (Razorpay)', () => {
	useTestDb('checkout_methods');
	let team;
	let mock;

	beforeEach(async () => {
		await clearTestDb();
		await createPaymentMethodMasters();
		team = await createMerchantWithTeam();
		await createRazorpayGateway();
		({ mock } = registerRazorpayMock());
	});
	afterEach(() => restoreGateways());

	async function createPayment(fields = {}) {
		const res = await asMerchant(team.merchant._id, team.apiKeySecret)
			.post('/api/v1/payments')
			.send({ ...CARD, ...fields });
		expect(res.status).toBe(201);
		const url = new URL(res.body.data.nextAction.url);
		return { payment: res.body.data, token: url.searchParams.get('token') };
	}

	async function openPage(payment, token) {
		const res = await api().get(`/checkout/${payment.id}`).query({ token });
		expect(res.status).toBe(200);
		return checkoutOptionsOf(res.text);
	}

	const setMerchantMethods = (paymentMethods) =>
		MerchantSettings.updateOne(
			{ merchantId: team.merchant._id },
			{ $set: { paymentMethods: { ...paymentMethods, updatedAt: new Date() } } },
			{ upsert: true }
		);

	const setServices = (fields) =>
		GatewayServices.updateOne({ gatewayCode: 'razorpay' }, { $set: fields }, { upsert: true });

	const complete = (paymentId, body) => api().post(`/checkout/${paymentId}/complete`).type('form').send(body);

	const eventsOf = async (paymentId, type) => PaymentEvent.find({ paymentId, type }).lean();

	describe('options passed to Razorpay Checkout', () => {
		it('a card payment shows the card block only; the payment options are untouched', async () => {
			const { payment, token } = await createPayment();
			const options = await openPage(payment, token);
			expect(options).toMatchObject({
				key: mock.credentials.keyId,
				order_id: payment.gatewayRef,
				amount: 150000,
				retry: { enabled: false },
				config: {
					display: {
						blocks: { payflow: { name: 'Pay with', instruments: [{ method: 'card' }] } },
						sequence: ['block.payflow'],
						preferences: { show_default_blocks: false },
					},
				},
			});
			expect(await eventsOf(payment.id, 'CHECKOUT_METHODS_UNRESTRICTED')).toHaveLength(0);
		});

		it('netbanking: merchant banks x selected, active gateway banks, in Razorpay codes', async () => {
			await setMerchantMethods({
				card: { enabled: true },
				upi: { enabled: true },
				netbanking: { enabled: true, banks: ['ICICI', 'HDFC', 'AXIS', 'SBI'] },
				wallet: { enabled: true, wallets: 'all' },
			});
			// HDFC not selected; AXIS with an explicit acquirer code; ICICI and SBI use Razorpay's defaults.
			await setServices({
				banks: [
					{ code: 'HDFC', selected: false, acquirerCode: '', description: '' },
					{ code: 'AXIS', selected: true, acquirerCode: 'UTIB_X', description: '' },
				],
			});
			const { payment, token } = await createPayment({ method: 'netbanking', methodDetails: { bankCode: 'ICICI' } });
			const options = await openPage(payment, token);
			const [instrument] = options.config.display.blocks.payflow.instruments;
			expect(options.config.display.blocks.payflow.instruments).toHaveLength(1);
			expect(instrument.method).toBe('netbanking');
			expect([...instrument.banks].sort()).toEqual(['ICIC', 'SBIN', 'UTIB_X']);
		});

		it('wallets: lower-case Razorpay codes, only the merchant-allowed ones', async () => {
			await setMerchantMethods({
				card: { enabled: true },
				upi: { enabled: true },
				netbanking: { enabled: true, banks: 'all' },
				wallet: { enabled: true, wallets: ['PHONEPE', 'MOBIKWIK'] },
			});
			const { payment, token } = await createPayment({ method: 'wallet' });
			const options = await openPage(payment, token);
			const [instrument] = options.config.display.blocks.payflow.instruments;
			expect(instrument.method).toBe('wallet');
			expect([...instrument.wallets].sort()).toEqual(['mobikwik', 'phonepe']);
		});

		it('nothing allowed: the page opens unrestricted, a warning event is recorded once', async () => {
			await setMerchantMethods({
				card: { enabled: true },
				upi: { enabled: true },
				netbanking: { enabled: false, banks: 'all' },
				wallet: { enabled: true, wallets: 'all' },
			});
			const { payment, token } = await createPayment({ method: 'netbanking' });
			const first = await openPage(payment, token);
			expect(first.config).toBeUndefined();
			expect(first.order_id).toBe(payment.gatewayRef);
			await openPage(payment, token);
			const events = await eventsOf(payment.id, 'CHECKOUT_METHODS_UNRESTRICTED');
			expect(events).toHaveLength(1);
			expect(events[0].data).toEqual({ declaredMethod: 'netbanking' });

			// The customer still pays, and the outcome stands.
			const { checkout } = mock.customerPays(payment.gatewayRef, { method: 'netbanking', bank: 'ICIC' });
			expect((await complete(payment.id, { token, ...checkout })).status).toBe(303);
			const stored = await Payment.findById(payment.id).lean();
			expect(stored.status).toBe('CAPTURED');
			expect(stored.paidMethod).toMatchObject({ method: 'netbanking', bankCode: 'ICICI' });
			// Unrestricted: only the declared method is checked, and it matches.
			expect(await eventsOf(payment.id, 'PAID_METHOD_MISMATCH')).toHaveLength(0);
		});

		it('a gateway with the service switched off for the declared method is not restricted either', async () => {
			await createRazorpayGateway({ supportedMethods: ['card', 'upi', 'netbanking', 'wallet'] });
			const { payment, token } = await createPayment({ method: 'upi' });
			await createRazorpayGateway({ supportedMethods: ['card'] });
			const options = await openPage(payment, token);
			expect(options.config).toBeUndefined();
			expect(await eventsOf(payment.id, 'CHECKOUT_METHODS_UNRESTRICTED')).toHaveLength(1);
		});
	});

	describe('the paid method', () => {
		it('checkout completion: recorded from the read-back (card expanded), exposed in the APIs and the webhook', async () => {
			await WebhookEndpoint.create({
				merchantId: team.merchant._id,
				url: 'https://merchant.example.com/payflow',
				events: ['*'],
				secret: 'whsec_test_secret_for_payloads_only',
				secretLast4: 'only',
			});
			const { payment, token } = await createPayment();
			const { checkout } = mock.customerPays(payment.gatewayRef, { card: { network: 'MasterCard', type: 'debit' } });
			expect((await complete(payment.id, { token, ...checkout })).status).toBe(303);
			expect(mock.callsTo('GET', /^\/payments\/pay_/).at(-1).query).toMatchObject({ 'expand[]': 'card' });

			const paidMethod = {
				method: 'card',
				acquirerMethod: 'card',
				bankCode: null,
				walletCode: null,
				cardNetwork: 'MASTERCARD',
				cardType: 'DEBIT',
			};
			const stored = await Payment.findById(payment.id).lean();
			expect(stored.status).toBe('CAPTURED');
			expect(stored.paidMethod).toEqual(paidMethod);
			expect(await eventsOf(payment.id, 'PAID_METHOD_MISMATCH')).toHaveLength(0);

			const merchantView = await asMerchant(team.merchant._id, team.apiKeySecret).get(`/api/v1/payments/${payment.id}`);
			expect(merchantView.body.data.paidMethod).toEqual(paidMethod);
			const admin = await createUser({ role: Roles.ADMIN });
			const staffView = await asUser(admin).get(`/core/payments/${payment.id}`);
			expect(staffView.body.data.paidMethod).toEqual(paidMethod);

			const authorized = await WebhookDelivery.findOne({
				merchantId: team.merchant._id,
				eventType: 'payment.authorized',
			}).lean();
			expect(authorized.payload.data.payment.paidMethod).toEqual(paidMethod);
			const captured = await WebhookDelivery.findOne({
				merchantId: team.merchant._id,
				eventType: 'payment.captured',
			}).lean();
			expect(captured.payload.data.payment.paidMethod).toEqual(paidMethod);
		});

		it('another method than declared: the outcome is kept, PAID_METHOD_MISMATCH + activity warning', async () => {
			const { payment, token } = await createPayment();
			const { checkout } = mock.customerPays(payment.gatewayRef, { method: 'netbanking', bank: 'ICIC' });
			expect((await complete(payment.id, { token, ...checkout })).status).toBe(303);

			const stored = await Payment.findById(payment.id).lean();
			expect(stored.status).toBe('CAPTURED');
			expect(stored.paidMethod).toMatchObject({ method: 'netbanking', bankCode: 'ICICI', cardNetwork: null });
			const [event] = await eventsOf(payment.id, 'PAID_METHOD_MISMATCH');
			expect(event.data).toMatchObject({
				declaredMethod: 'card',
				reasons: ['METHOD_DIFFERS', 'OUTSIDE_ALLOWED'],
				allowedMethods: ['card'],
				paidMethod: { method: 'netbanking', bankCode: 'ICICI' },
			});
			const activity = await ActivityLog.find({ action: 'payment.paid_method_mismatch' }).lean();
			expect(activity).toHaveLength(1);
			expect(activity[0]).toMatchObject({
				resourceType: 'Payment',
				resourceId: payment.id,
				merchantId: team.merchant._id,
			});
		});

		it('webhook: a bank outside the allowed ones is a mismatch, recorded once across redeliveries', async () => {
			await setServices({ banks: [{ code: 'HDFC', selected: false, acquirerCode: '', description: '' }] });
			const { payment } = await createPayment({ method: 'netbanking' });
			const { payment: entity } = mock.customerPays(payment.gatewayRef, {
				method: 'netbanking',
				bank: 'HDFC',
				outcome: 'captured',
			});
			const path = `/webhooks/razorpay/${team.merchant._id}`;
			const hook = mock.webhook('payment.captured', { payment: entity });
			expect((await api().post(path).set(hook.headers).send(hook.rawBody)).status).toBe(200);
			const again = mock.webhook('order.paid', { payment: entity });
			expect((await api().post(path).set(again.headers).send(again.rawBody)).status).toBe(200);

			const stored = await Payment.findById(payment.id).lean();
			expect(stored.status).toBe('CAPTURED');
			expect(stored.paidMethod).toMatchObject({ method: 'netbanking', bankCode: 'HDFC' });
			const events = await eventsOf(payment.id, 'PAID_METHOD_MISMATCH');
			expect(events).toHaveLength(1);
			expect(events[0].data.reasons).toEqual(['OUTSIDE_ALLOWED']);
		});

		it('status read (sync): recorded with the master code; a later answer without details keeps them', async () => {
			const { payment } = await createPayment({ method: 'wallet' });
			mock.customerPays(payment.gatewayRef, { method: 'wallet', wallet: 'phonepe' });
			const admin = await createUser({ role: Roles.ADMIN });
			const sync = await asUser(admin).post(`/core/payments/${payment.id}/sync`);
			expect(sync.status).toBe(200);
			const stored = await Payment.findById(payment.id).lean();
			expect(stored.status).not.toBe('PENDING');
			expect(stored.paidMethod).toEqual({
				method: 'wallet',
				acquirerMethod: 'wallet',
				bankCode: null,
				walletCode: 'PHONEPE',
				cardNetwork: null,
				cardType: null,
			});
			expect(await eventsOf(payment.id, 'PAID_METHOD_MISMATCH')).toHaveLength(0);
		});
	});

	describe('the paid method: only from the attempt that paid', () => {
		const webhookPath = () => `/webhooks/razorpay/${team.merchant._id}`;
		const postWebhook = async (type, entity) => {
			const hook = mock.webhook(type, { payment: entity });
			const res = await api().post(webhookPath()).set(hook.headers).send(hook.rawBody);
			expect(res.status).toBe(200);
		};
		const mismatchActivity = () => ActivityLog.countDocuments({ action: 'payment.paid_method_mismatch' });

		afterEach(() => jest.restoreAllMocks());

		it('a late payment.failed of an earlier attempt keeps the method that paid, no mismatch', async () => {
			const { payment, token } = await createPayment();
			const { payment: failedAttempt } = mock.customerPays(payment.gatewayRef, {
				method: 'netbanking',
				bank: 'HDFC',
				outcome: 'failed',
			});
			const { checkout } = mock.customerPays(payment.gatewayRef);
			expect((await complete(payment.id, { token, ...checkout })).status).toBe(303);
			const paid = (await Payment.findById(payment.id).lean()).paidMethod;
			expect(paid).toMatchObject({ method: 'card', cardNetwork: 'VISA', cardType: 'CREDIT' });

			await postWebhook('payment.failed', failedAttempt);
			const stored = await Payment.findById(payment.id).lean();
			expect(stored.status).toBe('CAPTURED');
			expect(stored.paidMethod).toEqual(paid);
			expect(await eventsOf(payment.id, 'PAID_METHOD_MISMATCH')).toHaveLength(0);
			expect(await mismatchActivity()).toBe(0);
		});

		it('a failed payment stores no paid method and no mismatch; a late charge on it neither', async () => {
			const { payment } = await createPayment();
			const { payment: failedAttempt } = mock.customerPays(payment.gatewayRef, {
				method: 'netbanking',
				bank: 'HDFC',
				outcome: 'failed',
			});
			await postWebhook('payment.failed', failedAttempt);
			let stored = await Payment.findById(payment.id).lean();
			expect(stored.status).toBe('FAILED');
			expect(stored.paidMethod).toBeNull();

			// A charge that lands after the payment failed is reversed, never recorded as paid.
			const { payment: lateCharge } = mock.customerPays(payment.gatewayRef, {
				method: 'wallet',
				wallet: 'phonepe',
				outcome: 'captured',
			});
			await postWebhook('payment.captured', lateCharge);
			stored = await Payment.findById(payment.id).lean();
			expect(stored.status).toBe('FAILED');
			expect(stored.paidMethod).toBeNull();
			expect(await eventsOf(payment.id, 'PAID_METHOD_MISMATCH')).toHaveLength(0);
			expect(await mismatchActivity()).toBe(0);
		});

		it('kept by the status mapping: a successful answer on a paid payment is recorded, a failed one is not', async () => {
			const { payment, token } = await createPayment();
			const { payment: entity, checkout } = mock.customerPays(payment.gatewayRef);
			expect((await complete(payment.id, { token, ...checkout })).status).toBe(303);
			await Payment.updateOne({ _id: payment.id }, { $set: { paidMethod: null } });

			jest.spyOn(statusResolution, 'resolvePaymentEvent').mockResolvedValue(null);
			const { payment: failedAttempt } = mock.customerPays(payment.gatewayRef, {
				method: 'netbanking',
				bank: 'HDFC',
				outcome: 'failed',
			});
			await postWebhook('payment.failed', failedAttempt);
			expect((await Payment.findById(payment.id).lean()).paidMethod).toBeNull();

			await postWebhook('payment.captured', { ...entity, status: 'captured', captured: true });
			const stored = await Payment.findById(payment.id).lean();
			expect(stored.status).toBe('CAPTURED');
			expect(stored.paidMethod).toMatchObject({ method: 'card', cardNetwork: 'VISA' });
			expect(await eventsOf(payment.id, 'PAID_METHOD_MISMATCH')).toHaveLength(0);
		});
	});

	describe('Razorpay mapping (pure)', () => {
		it('checkoutMethodConfig: null without instruments; netbanking upper, wallets lower, no duplicates', () => {
			expect(checkoutMethodConfig({ methods: [], banks: [], wallets: [] })).toBeNull();
			expect(checkoutMethodConfig({ methods: ['netbanking'], banks: [], wallets: [] })).toBeNull();
			const config = checkoutMethodConfig({
				methods: ['card', 'upi', 'netbanking', 'wallet'],
				banks: [
					{ code: 'ICICI', name: 'ICICI Bank', acquirerCode: 'icic' },
					{ code: 'ICICI2', name: 'ICICI Bank 2', acquirerCode: 'ICIC' },
				],
				wallets: [{ code: 'PHONEPE', name: 'PhonePe', acquirerCode: 'PHONEPE' }],
			});
			expect(config.config.display.blocks.payflow.instruments).toEqual([
				{ method: 'card' },
				{ method: 'upi' },
				{ method: 'netbanking', banks: ['ICIC'] },
				{ method: 'wallet', wallets: ['phonepe'] },
			]);
		});

		it('paidMethodFromPayment: normalises methods, networks and types', () => {
			expect(paidMethodFromPayment(null)).toBeNull();
			expect(paidMethodFromPayment({ method: 'emi', card: { network: 'American Express', type: 'credit' } })).toEqual({
				method: null,
				acquirerMethod: 'emi',
				bankCode: null,
				walletCode: null,
				cardNetwork: 'AMEX',
				cardType: 'CREDIT',
			});
			expect(paidMethodFromPayment({ method: 'card', card: { network: 'Unknown', type: 'unknown' } })).toMatchObject({
				method: 'card',
				cardNetwork: null,
				cardType: null,
			});
		});
	});
});
