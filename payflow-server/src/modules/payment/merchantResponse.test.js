const { intentResponse, refundResponse, statusResponse } = require('./merchantResponse.js');
const { registerRazorpayMock } = require('../../../tests/fixtures/razorpayMock');
const {
	useTestDb,
	clearTestDb,
	api,
	asMerchant,
	createMerchantWithTeam,
	createRazorpayGateway,
	restoreGateways,
} = require('../../../tests/helpers');

/** The exact bodies of the merchant API's create, status check and refund (VePay's shapes). */

const INPUT = {
	amount: 500050,
	currency: 'INR',
	method: 'card',
	methodDetails: { cardNetwork: 'visa', cardLast4: '4242' },
	orderId: 'order-1001',
	customer: { name: 'Asha Rao', email: 'asha@example.com', phone: '+919800000099' },
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/;

describe('merchant API responses in the shape of VePay', () => {
	useTestDb('merchant_response');
	let team;
	let mock;

	beforeEach(async () => {
		await clearTestDb();
		team = await createMerchantWithTeam();
		await createRazorpayGateway();
		({ mock } = registerRazorpayMock());
	});
	afterEach(() => restoreGateways());

	const merchant = () => asMerchant(team.merchant._id, team.apiKeySecret);

	it('intent, status check, partial and full refund', async () => {
		const created = await merchant().post('/api/v1/payments').set('Idempotency-Key', 'k1').send(INPUT);
		expect(created.status).toBe(200);
		const id = created.body.transaction_id;
		expect(created.body).toEqual({
			status: true,
			data: id,
			transaction_id: expect.stringMatching(/^pay_/),
			message: 'Order created',
			status_code: 200,
			ref_link: expect.stringContaining(`/checkout/${id}?token=`),
			payment_status: 'PENDING',
			order_id: 'order-1001',
			amount_minor: 500050,
			currency: 'INR',
			expires_at: expect.stringMatching(ISO_DATE),
		});
		const replay = await merchant().post('/api/v1/payments').set('Idempotency-Key', 'k1').send(INPUT);
		expect(replay.headers['idempotent-replayed']).toBe('true');
		expect(replay.body).toEqual(created.body);

		const pending = await merchant().get(`/api/v1/payments/${id}`);
		expect(pending.status).toBe(200);
		expect(pending.body).toEqual({
			amount: 5000.5,
			currency: 'INR',
			transactionId: id,
			orderId: 'order-1001',
			refund_items: [],
			customer_details: { email: 'a***a@example.com', mobile: '***********99' },
			payment_details: {
				type: 'CARD',
				card_details: { card_type: 'VISA', card_number: '************4242' },
				payment_reference_id: expect.stringMatching(/^order_/),
			},
			status: 'PENDING',
			message: expect.any(String),
			payment_method_type: 'CARD',
			tabSelection: '',
			amount_captured: 0,
			amount_refunded: 0,
			failure_code: '',
			created_at: expect.stringMatching(ISO_DATE),
			expires_at: created.body.expires_at,
			ref_link: created.body.ref_link,
		});

		const { checkout } = mock.customerPays(pending.body.payment_details.payment_reference_id);
		const token = new URL(created.body.ref_link).searchParams.get('token');
		await api()
			.post(`/checkout/${id}/complete`)
			.type('form')
			.send({ token, ...checkout });
		const captured = (await merchant().get(`/api/v1/payments/${id}`)).body;
		expect(captured).toMatchObject({ status: 'CAPTURED', amount_captured: 500050, amount_refunded: 0 });
		expect(captured).not.toHaveProperty('ref_link');
		expect(captured).not.toHaveProperty('expires_at');

		const partial = await merchant()
			.post(`/api/v1/payments/${id}/refunds`)
			.send({ amount: 100050, reason: 'returned' });
		expect(partial.status).toBe(200);
		expect(partial.body).toEqual({
			id: expect.stringMatching(/^ref_/),
			status: true,
			status_code: 'PARTIAL_REFUNDED',
			acquirer_status_code: 'processed',
			txn_detail: {
				txn_id: id,
				refund_id: expect.stringMatching(/^rfnd_/),
				mrt_refund_id: '',
				cancel_points: 0,
				remaining_cancel_points: null,
				txn_amount: 500050,
				tax_amount: null,
				amount: 100050,
				surcharge_amount: null,
				status: 'PARTIAL_REFUNDED',
				order_id: id,
				net_amount: 500050,
				remaining_amnt: 400000,
				gateway: 'razorpay',
				error_message: '',
				error_code: '',
				currency: 'INR',
				created: expect.any(String),
			},
			refund_createdAt: expect.stringMatching(/^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}:\d{2}$/),
			message: 'Transaction has been partially refunded',
		});
		const rest = await merchant().post(`/api/v1/payments/${id}/refunds`).send({});
		expect(rest.body).toMatchObject({ status_code: 'REFUNDED', txn_detail: { amount: 400000, remaining_amnt: '' } });

		const after = (await merchant().get(`/api/v1/payments/${id}`)).body;
		expect(after).toMatchObject({ status: 'REFUNDED', amount_captured: 500050, amount_refunded: 500050 });
		expect(after.refund_items).toMatchObject([
			{ _id: partial.body.id, trans_id: id, amount: 100050, remaining_amnt: 400000, status: 'PARTIAL_REFUNDED' },
			{ _id: rest.body.id, trans_id: id, amount: 400000, remaining_amnt: 0, status: 'REFUNDED' },
		]);
	});

	const PAYMENT = { _id: 'pay_1', merchantId: 'mer_1', amount: 1000, amountCaptured: 1000, currency: 'INR' };
	const REFUND = { _id: 'ref_1', amount: 400, currency: 'INR', gatewayCode: 'razorpay', createdAt: new Date(0) };

	it('a declined payment has status false, the reason and no ref_link', () => {
		const failure = { code: 'CARD_DECLINED', message: 'The card was declined' };
		const payment = { ...PAYMENT, status: 'FAILED', failure, nextAction: null };
		expect(intentResponse(payment)).toEqual({
			status: false,
			data: 'pay_1',
			transaction_id: 'pay_1',
			message: 'The card was declined',
			status_code: 200,
			payment_status: 'FAIL',
			order_id: '',
			amount_minor: 1000,
			currency: 'INR',
			error_code: 'CARD_DECLINED',
		});
	});

	it('the status check says why a payment failed, and never leaves a cancelled one without a message', () => {
		const failure = { code: 'PENDING_EXPIRED', message: 'The customer did not pay in time' };
		const failed = { ...PAYMENT, status: 'FAILED', method: 'card', failure, statusMessage: 'Order created' };
		expect(statusResponse(failed, [])).toMatchObject({ failure_code: failure.code, message: failure.message });
		const cancelled = { ...PAYMENT, status: 'CANCELLED', method: 'card' };
		expect(statusResponse(cancelled, []).message).toBe('Payment cancelled');
		expect(statusResponse({ ...cancelled, statusMessage: 'Cancelled by the customer' }, []).message).toBe(
			'Cancelled by the customer'
		);
	});

	it('the status check gives the payment link only while the customer can use it', () => {
		const link = (status, expiresAt) => {
			const nextAction = { type: 'redirect', url: 'https://pay.example/1', expiresAt };
			const { ref_link, expires_at } = statusResponse({ ...PAYMENT, status, method: 'card', nextAction }, []);
			return { ref_link, expires_at };
		};
		const later = new Date(Date.now() + 60000);
		expect(link('PENDING', later)).toEqual({ ref_link: 'https://pay.example/1', expires_at: later });
		expect(link('PENDING', null)).toEqual({ ref_link: 'https://pay.example/1', expires_at: null });
		expect(link('PENDING', new Date(Date.now() - 1000))).toEqual({});
		expect(link('CAPTURED', later)).toEqual({});
	});

	it.each([
		['FAILED', 'FAIL'],
		['CANCELLED', 'CANCEL'],
		['PARTIALLY_REFUNDED', 'PARTIAL_REFUNDED'],
		['AUTHORIZED', 'AUTHORIZED'],
	])('status %s is reported as %s; missing customer data is empty', (status, expected) => {
		const body = statusResponse({ ...PAYMENT, status, method: 'upi', methodDetails: { upiVpa: 'customer@upi' } }, []);
		expect(body).toMatchObject({
			status: expected,
			customer_details: { email: '', mobile: '' },
			payment_details: { type: 'UPI', upi: { vpa: 'cus****er@upi' } },
		});
	});

	it('overlapping refunds: the status follows the processed amounts, the remaining amount also the pending ones', () => {
		const at = (seconds) => new Date(seconds * 1000);
		const first = { ...REFUND, status: 'PROCESSED', createdAt: at(1), processedAt: at(4) };
		const second = { ...REFUND, _id: 'ref_2', amount: 600, status: 'PENDING', createdAt: at(2) };
		const rows = (...refunds) =>
			statusResponse({ ...PAYMENT, status: 'PARTIALLY_REFUNDED', method: 'card' }, refunds).refund_items.map((row) => [
				row._id,
				row.status,
				row.remaining_amnt,
			]);
		expect(rows(second, first)).toEqual([
			['ref_1', 'PARTIAL_REFUNDED', 0],
			['ref_2', 'REFUND_PENDING', 0],
		]);
		// The refund created last finished first.
		expect(rows(first, { ...second, status: 'PROCESSED', processedAt: at(3) })).toEqual([
			['ref_1', 'REFUNDED', 0],
			['ref_2', 'PARTIAL_REFUNDED', 400],
		]);
	});

	it('a pending refund reserves its amount, a failed one leaves the remaining amount unchanged', () => {
		const pending = refundResponse(PAYMENT, [{ ...REFUND, status: 'PENDING' }], 'ref_1');
		expect(pending).toMatchObject({
			status: true,
			status_code: 'REFUND_PENDING',
			txn_detail: { remaining_amnt: 600 },
			refund_createdAt: '01/01/1970 00:00:00',
		});
		const failure = { code: 'REFUND_DECLINED', message: 'No balance' };
		const failed = refundResponse(PAYMENT, [{ ...REFUND, status: 'FAILED', failure }], 'ref_1');
		expect(failed).toMatchObject({
			status: false,
			status_code: 'REFUND_FAILED',
			txn_detail: { error_message: 'No balance', error_code: 'REFUND_DECLINED', remaining_amnt: 1000 },
		});
	});
});
