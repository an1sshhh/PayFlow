const RazorpayClient = require('./index.js');
const mapper = require('./mapper.js');
const { resolveRazorpaySettings, describe: describeSettings } = require('./settings.js');
const signature = require('./signature.js');
const { RazorpayTransport } = require('./transport.js');
const { createRazorpayMock, MOCK_CREDENTIALS } = require('../../../../../tests/fixtures/razorpayMock');
const { useTestDb, clearTestDb, restoreGateways } = require('../../../../../tests/helpers');
const GatewayTransaction = require('../../../../database/models/gatewayTransaction.js');
const AppLogger = require('../../../../shared/loggers/AppLogger.js');
const { newId } = require('../../../../shared/utils/ids.js');
const { GatewayCallbackTypes } = require('../../../../types/webhookTypes.js');
const { callGateway } = require('../../gatewayCall.js');
const { GatewayFactory } = require('../GatewayFactory.js');
const IGatewayClient = require('../IGatewayClient.js');

/**
 * Unit tests of the Razorpay client: every mapping, both signatures, error classification,
 * retries / timeouts, and each operation against the in-memory Razorpay mock (no network).
 */

function makeClient(mock, overrides = {}) {
	return new RazorpayClient({
		...mock.credentials,
		requestTimeoutMs: 100,
		maxRetries: 1,
		retryBaseMs: 0,
		fetchImpl: mock.fetch,
		...overrides,
	});
}

function authorizeRequest(fields = {}) {
	return {
		paymentId: newId('payment'),
		attemptId: newId('paymentAttempt'),
		merchantId: 'mer_test0000000000000000001',
		amount: 150000,
		currency: 'INR',
		method: 'card',
		capture: true,
		simulate: null,
		...fields,
	};
}

describe('razorpay settings', () => {
	it('is "not configured" without keys and never exposes a secret in its description', () => {
		const settings = resolveRazorpaySettings({ keyId: '', keySecret: '' });
		expect(settings).toMatchObject({ configured: false, status: 'not configured', mode: 'test' });
		const shown = describeSettings(resolveRazorpaySettings({ ...MOCK_CREDENTIALS }));
		expect(shown).toEqual({
			configured: true,
			status: 'configured',
			mode: 'test',
			reason: null,
			webhookSecretSet: true,
		});
		expect(JSON.stringify(shown)).not.toContain(MOCK_CREDENTIALS.keySecret);
		expect(JSON.stringify(shown)).not.toContain(MOCK_CREDENTIALS.keyId);
	});

	it('declares its credential fields: a public key id and two secrets (IGatewayClient default: none)', () => {
		expect(IGatewayClient.credentialFields).toEqual([]);
		const fields = RazorpayClient.credentialFields;
		expect(fields.map(({ key, label, secret, required }) => ({ key, label, secret, required }))).toEqual([
			{ key: 'keyId', label: 'Key ID', secret: false, required: true },
			{ key: 'keySecret', label: 'Key secret', secret: true, required: true },
			{ key: 'webhookSecret', label: 'Webhook secret', secret: true, required: true },
		]);
		const keyIdPattern = new RegExp(fields[0].pattern);
		expect(fields[0].pattern).toBe('^rzp_(test|live)_[A-Za-z0-9]+$');
		expect(keyIdPattern.test('rzp_test_Abc123')).toBe(true);
		expect(keyIdPattern.test('rzp_live_Abc123')).toBe(true);
		expect(keyIdPattern.test('pk_test_Abc123')).toBe(false);
		expect(Object.isFrozen(fields)).toBe(true);
		expect(JSON.parse(JSON.stringify(fields))).toEqual(fields);
	});

	it('refuses live keys and live mode unless explicitly allowed', () => {
		const live = resolveRazorpaySettings({ keyId: 'rzp_live_Abc123', keySecret: 'x' });
		expect(live.configured).toBe(false);
		expect(live.status).toMatch(/^refused: a live key/);
		const liveMode = resolveRazorpaySettings({ ...MOCK_CREDENTIALS, mode: 'live' });
		expect(liveMode).toMatchObject({ configured: false, status: expect.stringMatching(/RAZORPAY_MODE/) });
		const allowed = resolveRazorpaySettings({ keyId: 'rzp_live_Abc123', keySecret: 'x', allowLive: true });
		expect(allowed.configured).toBe(true);
	});

	it('a client without keys refuses every call without touching the network', async () => {
		const fetchImpl = jest.fn();
		const client = new RazorpayClient({ keyId: '', keySecret: '', fetchImpl });
		expect(client.isConfigured()).toBe(false);
		const result = await client.authorize('req_test', authorizeRequest());
		expect(result).toMatchObject({ outcome: 'FAILED', retryable: true, error: { code: 'GATEWAY_UNAVAILABLE' } });
		expect(await client.healthCheck('req_test')).toMatchObject({ healthy: false, error: 'Razorpay is not configured' });
		expect(client.verifyCallback('{"a":1}', 'abc')).toBe(false);
		expect(fetchImpl).not.toHaveBeenCalled();
	});
});

describe('razorpay signatures', () => {
	const secret = 'key_secret_for_signature_tests';

	it('checkout signature = hex HMAC_SHA256(order_id|payment_id, key_secret)', () => {
		const expected = require('crypto').createHmac('sha256', secret).update('order_ABC|pay_XYZ').digest('hex');
		expect(signature.checkoutSignature('order_ABC', 'pay_XYZ', secret)).toBe(expected);
		expect(
			signature.verifyCheckoutSignature({ orderId: 'order_ABC', paymentId: 'pay_XYZ', signature: expected }, secret)
		).toBe(true);
	});

	it.each([
		['tampered signature', { orderId: 'order_ABC', paymentId: 'pay_XYZ', signature: 'f'.repeat(64) }],
		['other order', { orderId: 'order_OTHER', paymentId: 'pay_XYZ', signature: 'VALID' }],
		['missing signature', { orderId: 'order_ABC', paymentId: 'pay_XYZ', signature: '' }],
		['missing payment id', { orderId: 'order_ABC', paymentId: undefined, signature: 'VALID' }],
		['short signature', { orderId: 'order_ABC', paymentId: 'pay_XYZ', signature: 'abc' }],
	])('rejects a checkout answer with %s', (_label, input) => {
		const valid = signature.checkoutSignature('order_ABC', 'pay_XYZ', secret);
		const candidate = { ...input, signature: input.signature === 'VALID' ? valid : input.signature };
		expect(signature.verifyCheckoutSignature(candidate, secret)).toBe(false);
		expect(
			signature.verifyCheckoutSignature({ orderId: 'order_ABC', paymentId: 'pay_XYZ', signature: valid }, '')
		).toBe(false);
	});

	it('webhook signature = hex HMAC_SHA256(raw body, webhook_secret); tampered / missing are rejected', () => {
		const raw = '{"event":"payment.captured"}';
		const good = signature.webhookSignature(raw, secret);
		expect(signature.verifyWebhookSignature(raw, good, secret)).toBe(true);
		expect(signature.verifyWebhookSignature(raw, good.toUpperCase(), secret)).toBe(true);
		expect(signature.verifyWebhookSignature(`${raw} `, good, secret)).toBe(false);
		expect(signature.verifyWebhookSignature(raw, 'a'.repeat(64), secret)).toBe(false);
		expect(signature.verifyWebhookSignature(raw, undefined, secret)).toBe(false);
		expect(signature.verifyWebhookSignature(raw, good, '')).toBe(false);
		expect(signature.verifyWebhookSignature('', good, secret)).toBe(false);
	});
});

describe('razorpay mapper', () => {
	it.each([
		[{ status: 'created' }, 'PENDING'],
		[{ status: 'authorized' }, 'AUTHORIZED'],
		[{ status: 'captured', captured: true }, 'CAPTURED'],
		[{ status: 'refunded', captured: true }, 'CAPTURED'],
		[{ status: 'refunded', captured: false }, 'VOIDED'],
		[{ status: 'failed' }, 'FAILED'],
		[{ status: 'something_new' }, 'PENDING'],
	])('payment %j -> %s', (entity, status) => {
		expect(mapper.paymentTxnStatus(entity)).toBe(status);
	});

	it.each([
		['pending', 'PENDING'],
		['processed', 'PROCESSED'],
		['failed', 'FAILED'],
		['created', 'PENDING'],
	])('refund %s -> %s', (status, expected) => {
		expect(mapper.refundTxnStatus({ status })).toBe(expected);
	});

	it.each([
		['payment_declined', 'customer', 'CARD_DECLINED'],
		['insufficient_funds', 'customer', 'INSUFFICIENT_FUNDS'],
		['card_expired', 'customer', 'EXPIRED_CARD'],
		['incorrect_card_details', 'customer', 'INVALID_CARD'],
		['invalid_otp', 'customer', 'AUTHENTICATION_FAILED'],
		['payment_cancelled', 'customer', 'AUTHENTICATION_FAILED'],
		['payment_risk_check_failed', 'business', 'FRAUD_SUSPECTED'],
		['transaction_limit_exceeded', 'bank', 'LIMIT_EXCEEDED'],
		['bank_technical_error', 'bank', 'GATEWAY_ERROR'],
		['some_new_reason', 'bank', 'CARD_DECLINED'],
		['some_new_reason', 'internal', 'CARD_DECLINED'],
	])('failure reason %s (%s) -> %s', (reason, source, code) => {
		expect(mapper.codeFromReason(reason, source)).toBe(code);
	});

	it.each([
		[{ networkError: true, status: 0, error: 'ECONNRESET' }, 'GATEWAY_UNAVAILABLE', true],
		[
			{ status: 401, body: { error: { code: 'BAD_REQUEST_ERROR', description: 'Authentication failed' } } },
			'GATEWAY_UNAVAILABLE',
			true,
		],
		[
			{ status: 429, body: { error: { code: 'BAD_REQUEST_ERROR', description: 'Too many requests' } } },
			'RATE_LIMITED',
			true,
		],
		[{ status: 500, body: { error: { code: 'SERVER_ERROR', description: 'boom' } } }, 'GATEWAY_ERROR', true],
		[{ status: 502, body: null }, 'GATEWAY_ERROR', true],
		[{ status: 503, body: null }, 'GATEWAY_UNAVAILABLE', true],
		[{ status: 400, body: { error: { code: 'GATEWAY_ERROR', description: 'issuer down' } } }, 'GATEWAY_ERROR', true],
		[
			{ status: 400, body: { error: { code: 'BAD_REQUEST_ERROR', reason: 'insufficient_funds' } } },
			'INSUFFICIENT_FUNDS',
			false,
		],
		[
			{
				status: 400,
				body: {
					error: { code: 'BAD_REQUEST_ERROR', description: 'This payment has already been captured', reason: 'NA' },
				},
			},
			'INVALID_STATE',
			false,
		],
		[
			{
				status: 400,
				body: { error: { code: 'BAD_REQUEST_ERROR', description: 'The id provided does not exist', reason: 'NA' } },
			},
			'TRANSACTION_NOT_FOUND',
			false,
		],
		[
			{
				status: 400,
				body: {
					error: {
						code: 'BAD_REQUEST_ERROR',
						description: 'The refund amount provided is greater than amount captured',
					},
				},
			},
			'REFUND_EXCEEDS_CAPTURED',
			false,
		],
		[
			{
				status: 400,
				body: {
					error: {
						code: 'BAD_REQUEST_ERROR',
						description: 'The refund amount provided is greater than amount captured',
						reason: 'input_validation_failed',
					},
				},
			},
			'REFUND_EXCEEDS_CAPTURED',
			false,
		],
		[
			{
				status: 400,
				body: {
					error: { code: 'BAD_REQUEST_ERROR', description: 'Capture amount must be equal to the amount authorized' },
				},
			},
			'INVALID_REQUEST',
			false,
		],
		[
			{
				status: 400,
				body: {
					error: {
						code: 'BAD_REQUEST_ERROR',
						description: 'The amount must be atleast INR 1.00',
						reason: 'input_validation_failed',
					},
				},
			},
			'INVALID_REQUEST',
			false,
		],
		[
			{ status: 404, body: { error: { code: 'BAD_REQUEST_ERROR', description: 'URL not found' } } },
			'TRANSACTION_NOT_FOUND',
			false,
		],
	])('classifies %j as %s (retryable %s)', (reply, code, retryable) => {
		const error = mapper.errorFromResponse(reply);
		expect(error.code).toBe(code);
		expect(error.retryable).toBe(retryable);
		expect(typeof error.message).toBe('string');
	});

	it('picks the payment that decides an order: captured > authorized > released > in progress > failed', () => {
		const failed = { id: 'pay_1', status: 'failed', created_at: 3 };
		const authorized = { id: 'pay_2', status: 'authorized', created_at: 1 };
		const captured = { id: 'pay_3', status: 'captured', captured: true, created_at: 0 };
		expect(mapper.pickPrimaryPayment([failed, authorized]).id).toBe('pay_2');
		expect(mapper.pickPrimaryPayment([failed, authorized, captured]).id).toBe('pay_3');
		expect(mapper.pickPrimaryPayment([failed, { id: 'pay_4', status: 'failed', created_at: 9 }]).id).toBe('pay_4');
		expect(mapper.pickPrimaryPayment([])).toBeNull();
	});

	it('normalizes payment results per operation', () => {
		const authorized = { id: 'pay_1', order_id: 'order_1', status: 'authorized', amount: 5000 };
		const captured = { ...authorized, status: 'captured', captured: true, fee: 118, tax: 18 };
		expect(mapper.resultFromPayment('FETCH_STATUS', authorized)).toMatchObject({
			outcome: 'SUCCESS',
			gatewayStatus: 'AUTHORIZED',
			gatewayRef: 'order_1',
			fee: null,
		});
		expect(mapper.resultFromPayment('CAPTURE', authorized)).toMatchObject({
			outcome: 'FAILED',
			retryable: false,
			error: { code: 'INVALID_STATE' },
		});
		expect(mapper.resultFromPayment('CAPTURE', captured)).toMatchObject({ outcome: 'SUCCESS', fee: 118, amount: 5000 });
		expect(mapper.resultFromPayment('FETCH_STATUS', null, { orderId: 'order_1' })).toMatchObject({
			outcome: 'PENDING',
			gatewayRef: 'order_1',
			gatewayStatus: 'PENDING',
		});
		const failed = mapper.resultFromPayment('FETCH_STATUS', {
			...authorized,
			status: 'failed',
			error_reason: 'insufficient_funds',
			error_source: 'customer',
			error_description: 'Not enough money',
		});
		expect(failed).toMatchObject({ outcome: 'FAILED', retryable: false, gatewayStatus: 'FAILED' });
		expect(failed.error).toEqual({ code: 'INSUFFICIENT_FUNDS', message: 'Not enough money' });
		expect(
			mapper.resultFromPayment('FETCH_STATUS', { ...authorized, status: 'refunded', captured: false })
		).toMatchObject({ outcome: 'FAILED', gatewayStatus: 'VOIDED' });
	});

	it('normalizes refund results', () => {
		const base = { id: 'rfnd_1', amount: 2000 };
		expect(mapper.resultFromRefund('REFUND', { ...base, status: 'processed' })).toMatchObject({
			outcome: 'SUCCESS',
			gatewayRefundRef: 'rfnd_1',
			gatewayStatus: 'PROCESSED',
			fee: 0,
		});
		expect(mapper.resultFromRefund('REFUND', { ...base, status: 'pending' }).outcome).toBe('PENDING');
		expect(mapper.resultFromRefund('REFUND', { ...base, status: 'failed' })).toMatchObject({
			outcome: 'FAILED',
			retryable: false,
		});
	});

	it('maps records for gateway_transactions (paise, fee and tax, PayFlow ids from notes)', () => {
		const record = mapper.paymentRecord(
			{
				id: 'pay_1',
				order_id: 'order_1',
				status: 'captured',
				captured: true,
				amount: 10000,
				amount_refunded: 2000,
				currency: 'INR',
				fee: 236,
				tax: 36,
				method: 'upi',
				notes: { payflow_payment_id: 'pay_PF1', demo: 'true' },
			},
			{ source: 'WEBHOOK' }
		);
		expect(record).toMatchObject({
			gatewayRef: 'order_1',
			gatewayPaymentRef: 'pay_1',
			paymentId: 'pay_PF1',
			amountCaptured: 10000,
			amountRefunded: 2000,
			fee: 236,
			tax: 36,
			status: 'CAPTURED',
			gatewayStatus: 'captured',
			source: 'WEBHOOK',
			demo: true,
		});
		const refund = mapper.refundRecord(
			{
				id: 'rfnd_1',
				payment_id: 'pay_1',
				amount: 2000,
				currency: 'INR',
				status: 'processed',
				receipt: 'demo_ref_ABC',
				notes: {},
			},
			{ source: 'SYNC' }
		);
		expect(refund).toMatchObject({ refundId: 'ref_ABC', status: 'PROCESSED', gatewayRefundRef: 'rfnd_1', demo: false });
	});

	it.each([
		['payment.authorized', GatewayCallbackTypes.PAYMENT_AUTHORIZED],
		['payment.captured', GatewayCallbackTypes.PAYMENT_CAPTURED],
		['payment.failed', GatewayCallbackTypes.PAYMENT_FAILED],
		['order.paid', GatewayCallbackTypes.PAYMENT_CAPTURED],
	])('webhook %s -> %s', (event, type) => {
		const payment = {
			id: 'pay_1',
			order_id: 'order_1',
			status: event === 'payment.failed' ? 'failed' : 'captured',
			captured: event !== 'payment.failed',
			amount: 5000,
			fee: 118,
			error_reason: event === 'payment.failed' ? 'incorrect_otp' : null,
			error_description: event === 'payment.failed' ? 'Wrong OTP' : null,
			notes: { payflow_payment_id: 'pay_PF1' },
		};
		const body = {
			event,
			payload: { payment: { entity: payment }, order: { entity: { id: 'order_1' } } },
			created_at: 1769851800,
		};
		const parsed = mapper.eventFromWebhook(body, JSON.stringify(body), { eventId: 'evt_A' });
		expect(parsed).toMatchObject({
			gatewayCode: 'razorpay',
			eventId: 'evt_A',
			type,
			gatewayRef: 'order_1',
			paymentId: 'pay_PF1',
			amount: 5000,
			occurredAt: '2026-01-31T09:30:00.000Z',
		});
		if (type === GatewayCallbackTypes.PAYMENT_CAPTURED) expect(parsed.fee).toBe(118);
		if (type === GatewayCallbackTypes.PAYMENT_FAILED) {
			expect(parsed.error).toEqual({ code: 'AUTHENTICATION_FAILED', message: 'Wrong OTP' });
		}
	});

	it('parses refund webhooks, keeps unsupported events ignorable and derives a stable id without the header', () => {
		const refund = {
			id: 'rfnd_1',
			payment_id: 'pay_1',
			amount: 3000,
			status: 'processed',
			notes: { payflow_refund_id: 'ref_PF1' },
		};
		const body = {
			event: 'refund.processed',
			payload: { refund: { entity: refund }, payment: { entity: { id: 'pay_1', order_id: 'order_1' } } },
		};
		const raw = JSON.stringify(body);
		const parsed = mapper.eventFromWebhook(body, raw, {});
		expect(parsed).toMatchObject({
			type: 'refund.processed',
			refundId: 'ref_PF1',
			gatewayRefundRef: 'rfnd_1',
			gatewayRef: 'order_1',
			amount: 3000,
		});
		expect(parsed.eventId).toMatch(/^sha256:[0-9a-f]{64}$/);
		expect(mapper.eventFromWebhook(body, raw, {}).eventId).toBe(parsed.eventId);
		expect(mapper.eventFromWebhook({ ...body, event: 'refund.failed' }, raw, { eventId: 'e' })).toMatchObject({
			type: 'refund.failed',
			error: { code: 'GATEWAY_ERROR' },
		});

		const dispute = mapper.eventFromWebhook({ event: 'payment.dispute.created', payload: {} }, '{}', { eventId: 'e2' });
		expect(dispute.type).toBe('razorpay.payment.dispute.created');
		expect(() => mapper.eventFromWebhook({ event: 'payment.captured', payload: {} }, '{}', {})).toThrow(
			/without a payment/
		);
		expect(() => mapper.eventFromWebhook([], '[]', {})).toThrow(/not a Razorpay event/);
	});
});

describe('razorpay transport', () => {
	it('sends HTTP Basic auth, retries a GET after 503 but never a POST, and never logs the secret', async () => {
		const mock = createRazorpayMock();
		const logged = [];
		for (const level of ['info', 'warn', 'debug', 'error']) {
			jest.spyOn(AppLogger, level).mockImplementation((data, message) => logged.push(JSON.stringify([data, message])));
		}
		const transport = new RazorpayTransport({
			baseUrl: 'https://api.razorpay.com/v1',
			...mock.credentials,
			timeoutMs: 100,
			maxRetries: 2,
			retryBaseMs: 0,
			fetchImpl: mock.fetch,
		});
		mock.failNext({ method: 'GET', path: '/orders' }, { status: 503, body: { error: { code: 'SERVER_ERROR' } } });
		const list = await transport.request({ method: 'GET', path: '/orders', reqId: 'req_t' });
		expect(list).toMatchObject({ ok: true, status: 200, attempts: 2 });

		mock.failNext({ method: 'POST', path: '/orders' }, { status: 502, body: {} });
		const create = await transport.request({
			method: 'POST',
			path: '/orders',
			body: { amount: 100, currency: 'INR' },
			reqId: 'req_t',
		});
		expect(create).toMatchObject({ ok: false, status: 502, attempts: 1 });
		expect(mock.callsTo('POST', '/orders')).toHaveLength(1);

		const all = logged.join('\n');
		const basic = Buffer.from(`${mock.credentials.keyId}:${mock.credentials.keySecret}`).toString('base64');
		expect(all).not.toContain(mock.credentials.keySecret);
		expect(all).not.toContain(basic);
		expect(all).toContain('/orders');

		const wrong = new RazorpayTransport({
			baseUrl: 'https://api.razorpay.com/v1',
			keyId: mock.credentials.keyId,
			keySecret: 'wrong',
			timeoutMs: 100,
			fetchImpl: mock.fetch,
		});
		expect(await wrong.request({ method: 'GET', path: '/orders' })).toMatchObject({ ok: false, status: 401 });
	});

	it('reports a timeout (outcome unknown) and a network error separately', async () => {
		const mock = createRazorpayMock();
		const transport = new RazorpayTransport({
			baseUrl: 'https://api.razorpay.com/v1',
			...mock.credentials,
			timeoutMs: 30,
			maxRetries: 0,
			fetchImpl: mock.fetch,
		});
		mock.failNext({ method: 'POST', path: '/orders' }, 'timeout');
		expect(
			await transport.request({ method: 'POST', path: '/orders', body: { amount: 100, currency: 'INR' } })
		).toMatchObject({
			ok: false,
			timedOut: true,
			networkError: false,
		});
		mock.failNext({ method: 'GET', path: '/orders' }, 'network');
		expect(await transport.request({ method: 'GET', path: '/orders' })).toMatchObject({
			ok: false,
			timedOut: false,
			networkError: true,
		});
	});
});

describe('razorpay client against the Razorpay mock', () => {
	useTestDb('razorpay_client');
	let mock;
	let client;

	beforeEach(async () => {
		await clearTestDb();
		mock = createRazorpayMock();
		client = makeClient(mock);
	});

	describe('authorize (create the order)', () => {
		it('creates an order in paise with the attempt as receipt and PayFlow ids in notes; records it', async () => {
			const request = authorizeRequest();
			const result = await client.authorize('req_test', request);
			expect(result).toMatchObject({
				outcome: 'PENDING',
				operation: 'AUTHORIZE',
				gatewayCode: 'razorpay',
				gatewayStatus: 'PENDING',
				amount: 150000,
				retryable: false,
				nextAction: { type: 'hosted_checkout' },
			});
			expect(result.gatewayRef).toMatch(/^order_/);
			const [call] = mock.callsTo('POST', '/orders');
			expect(call.body).toEqual({
				amount: 150000,
				currency: 'INR',
				receipt: request.attemptId,
				notes: {
					payflow_payment_id: request.paymentId,
					payflow_attempt_id: request.attemptId,
					payflow_merchant_id: request.merchantId,
				},
			});
			const row = await GatewayTransaction.findOne({ attemptId: request.attemptId }).lean();
			expect(row).toMatchObject({
				gatewayCode: 'razorpay',
				gatewayRef: result.gatewayRef,
				gatewayPaymentRef: null,
				paymentId: request.paymentId,
				status: 'PENDING',
				gatewayStatus: 'created',
				source: 'API',
				amount: 150000,
			});
		});

		it('is idempotent on attemptId: a repeated call answers from the existing order', async () => {
			const request = authorizeRequest();
			const first = await client.authorize('req_test', request);
			const second = await client.authorize('req_test', request);
			expect(second).toMatchObject({ outcome: 'PENDING', gatewayRef: first.gatewayRef });
			expect(mock.callsTo('POST', '/orders')).toHaveLength(1);
		});

		it('classifies failures: 5xx retryable (not retried), 400 a hard refusal, wrong keys retryable', async () => {
			mock.failNext({ method: 'POST', path: '/orders' }, { status: 500, body: { error: { code: 'SERVER_ERROR' } } });
			const server = await client.authorize('req_test', authorizeRequest());
			expect(server).toMatchObject({
				outcome: 'FAILED',
				retryable: true,
				error: { code: 'GATEWAY_ERROR' },
				gatewayRef: null,
			});
			expect(mock.callsTo('POST', '/orders')).toHaveLength(1);

			const refused = await client.authorize('req_test', authorizeRequest({ amount: 50 }));
			expect(refused).toMatchObject({ outcome: 'FAILED', retryable: false, error: { code: 'INVALID_REQUEST' } });

			const wrongKeys = makeClient(mock, { keySecret: 'not-the-secret' });
			const auth = await wrongKeys.authorize('req_test', authorizeRequest());
			expect(auth).toMatchObject({ outcome: 'FAILED', retryable: true, error: { code: 'GATEWAY_UNAVAILABLE' } });
			expect(auth.error.message).toMatch(/credentials/);
		});

		it('a timeout is TIMEOUT (unknown), and fetchStatus by attemptId finds the order by receipt', async () => {
			const request = authorizeRequest();
			mock.failNext({ method: 'POST', path: '/orders' }, 'timeout', { applyFirst: true });
			const timedOut = await client.authorize('req_test', request);
			expect(timedOut).toMatchObject({ outcome: 'TIMEOUT', retryable: true, error: { code: 'GATEWAY_TIMEOUT' } });
			expect(await GatewayTransaction.countDocuments()).toBe(0);

			const status = await client.fetchStatus('req_test', { attemptId: request.attemptId });
			expect(status).toMatchObject({ outcome: 'PENDING', gatewayStatus: 'PENDING' });
			expect(mock.callsTo('GET', '/orders')[0].query).toMatchObject({ receipt: request.attemptId });

			const none = await client.fetchStatus('req_test', { attemptId: newId('paymentAttempt') });
			expect(none).toMatchObject({ outcome: 'FAILED', error: { code: 'TRANSACTION_NOT_FOUND' } });
		});
	});

	describe('fetchStatus (GET /orders/:id/payments)', () => {
		it('reports the state of the order and records every payment with fee and tax', async () => {
			const created = await client.authorize('req_test', authorizeRequest());
			const orderId = created.gatewayRef;
			expect(await client.fetchStatus('req_test', { gatewayRef: orderId })).toMatchObject({ outcome: 'PENDING' });

			const { payment } = mock.customerPays(orderId);
			expect(await client.fetchStatus('req_test', { gatewayRef: orderId })).toMatchObject({
				outcome: 'SUCCESS',
				gatewayStatus: 'AUTHORIZED',
				amount: 150000,
			});
			await client.capture('req_test', { gatewayRef: orderId, amount: 150000, currency: 'INR' });
			const captured = await client.fetchStatus('req_test', { gatewayRef: orderId });
			const { fee, tax } = mock.feeOf(150000);
			expect(captured).toMatchObject({ outcome: 'SUCCESS', gatewayStatus: 'CAPTURED', fee });
			const row = await GatewayTransaction.findOne({ gatewayPaymentRef: payment.id }).lean();
			expect(row).toMatchObject({ status: 'CAPTURED', fee, tax, amountCaptured: 150000, gatewayRef: orderId });

			const unknown = await client.fetchStatus('req_test', { gatewayRef: 'order_DoesNotExist01' });
			expect(unknown).toMatchObject({ outcome: 'FAILED', retryable: false, error: { code: 'TRANSACTION_NOT_FOUND' } });
		});

		it('a failed payment is a decline; a 503 on the read is retried once', async () => {
			const created = await client.authorize('req_test', authorizeRequest());
			mock.customerPays(created.gatewayRef, { outcome: 'failed', errorReason: 'insufficient_funds' });
			mock.failNext({ method: 'GET', path: /\/payments$/ }, { status: 503, body: {} });
			const result = await client.fetchStatus('req_test', { gatewayRef: created.gatewayRef });
			expect(result).toMatchObject({
				outcome: 'FAILED',
				gatewayStatus: 'FAILED',
				error: { code: 'INSUFFICIENT_FUNDS' },
			});
			expect(mock.callsTo('GET', /\/orders\/.+\/payments$/)).toHaveLength(2);
		});
	});

	describe('capture', () => {
		let orderId;

		beforeEach(async () => {
			orderId = (await client.authorize('req_test', authorizeRequest())).gatewayRef;
			mock.customerPays(orderId);
		});

		it('captures the authorized payment of the order', async () => {
			const result = await client.capture('req_test', { gatewayRef: orderId, amount: 150000, currency: 'INR' });
			expect(result).toMatchObject({ outcome: 'SUCCESS', gatewayStatus: 'CAPTURED', fee: mock.feeOf(150000).fee });
			expect(mock.callsTo('POST', /\/capture$/)[0].body).toEqual({ amount: 150000, currency: 'INR' });
		});

		it('an already captured payment is answered from its state (no second capture)', async () => {
			await client.capture('req_test', { gatewayRef: orderId, amount: 150000, currency: 'INR' });
			const again = await client.capture('req_test', { gatewayRef: orderId, amount: 150000, currency: 'INR' });
			expect(again).toMatchObject({ outcome: 'SUCCESS', gatewayStatus: 'CAPTURED' });
			expect(mock.callsTo('POST', /\/capture$/)).toHaveLength(1);
		});

		it('a capture that times out is TIMEOUT; the status check then finds it captured - never a double charge', async () => {
			mock.failNext({ method: 'POST', path: /\/capture$/ }, 'timeout', { applyFirst: true });
			const result = await client.capture('req_test', { gatewayRef: orderId, amount: 150000, currency: 'INR' });
			expect(result.outcome).toBe('TIMEOUT');
			const truth = await client.fetchStatus('req_test', { gatewayRef: orderId });
			expect(truth).toMatchObject({ outcome: 'SUCCESS', gatewayStatus: 'CAPTURED' });
			const retry = await client.capture('req_test', { gatewayRef: orderId, amount: 150000, currency: 'INR' });
			expect(retry.outcome).toBe('SUCCESS');
			expect(mock.callsTo('POST', /\/capture$/)).toHaveLength(1);
			const [payment] = mock.paymentsOf(orderId);
			expect(payment).toMatchObject({ status: 'captured', amount: 150000 });
		});

		it('Razorpay captures the full amount only; nothing to capture is INVALID_STATE', async () => {
			const partial = await client.capture('req_test', { gatewayRef: orderId, amount: 100000, currency: 'INR' });
			expect(partial).toMatchObject({ outcome: 'FAILED', retryable: false, error: { code: 'INVALID_REQUEST' } });
			const empty = await client.authorize('req_test', authorizeRequest());
			const nothing = await client.capture('req_test', {
				gatewayRef: empty.gatewayRef,
				amount: 150000,
				currency: 'INR',
			});
			expect(nothing).toMatchObject({ outcome: 'FAILED', error: { code: 'INVALID_STATE' } });
		});
	});

	describe('refunds', () => {
		let orderId;

		beforeEach(async () => {
			orderId = (await client.authorize('req_test', authorizeRequest())).gatewayRef;
			mock.customerPays(orderId);
			await client.capture('req_test', { gatewayRef: orderId, amount: 150000, currency: 'INR' });
		});

		it('refunds with X-Refund-Idempotency = refundId; partial then the rest; over-refund is refused', async () => {
			const refundId = newId('refund');
			const result = await client.refund('req_test', {
				paymentId: 'pay_PF1',
				refundId,
				gatewayRef: orderId,
				amount: 50000,
				currency: 'INR',
				reason: 'returned',
			});
			expect(result).toMatchObject({
				outcome: 'SUCCESS',
				gatewayStatus: 'PROCESSED',
				amount: 50000,
				gatewayRef: orderId,
			});
			expect(result.gatewayRefundRef).toMatch(/^rfnd_/);
			const [call] = mock.callsTo('POST', /\/refund$/);
			expect(call.headers['x-refund-idempotency']).toBe(refundId);
			expect(call.body).toMatchObject({
				amount: 50000,
				speed: 'normal',
				receipt: refundId,
				notes: { payflow_refund_id: refundId },
			});
			expect(await GatewayTransaction.findOne({ kind: 'REFUND', refundId }).lean()).toMatchObject({
				status: 'PROCESSED',
				gatewayRefundRef: result.gatewayRefundRef,
				gatewayRef: orderId,
				amount: 50000,
			});

			const rest = await client.refund('req_test', {
				refundId: newId('refund'),
				gatewayRef: orderId,
				amount: 100000,
				currency: 'INR',
			});
			expect(rest.outcome).toBe('SUCCESS');
			const over = await client.refund('req_test', {
				refundId: newId('refund'),
				gatewayRef: orderId,
				amount: 100,
				currency: 'INR',
			});
			expect(over).toMatchObject({ outcome: 'FAILED', retryable: false });
		});

		it('a retried refund (503 first) carries the same key and refunds once', async () => {
			const refundId = newId('refund');
			mock.failNext({ method: 'POST', path: /\/refund$/ }, { status: 503, body: {} }, { applyFirst: true });
			const result = await client.refund('req_test', { refundId, gatewayRef: orderId, amount: 20000, currency: 'INR' });
			expect(result.outcome).toBe('SUCCESS');
			const calls = mock.callsTo('POST', /\/refund$/);
			expect(calls).toHaveLength(2);
			expect(calls.map((call) => call.headers['x-refund-idempotency'])).toEqual([refundId, refundId]);
			expect(mock.state.refunds.size).toBe(1);
		});

		it.each([
			[
				'5xx on every try',
				[
					{ status: 500, body: {} },
					{ status: 500, body: {} },
				],
			],
			['a broken connection on every try', ['network', 'network']],
			['a timeout, then 429 on the retry', ['timeout', { status: 429, body: {} }]],
			['a timeout, then 503 on the retry', ['timeout', { status: 503, body: {} }]],
		])('a refund call Razorpay may have processed (%s) is TIMEOUT, never FAILED', async (_label, faults) => {
			const refundId = newId('refund');
			const [first, second] = faults;
			mock.failNext({ method: 'POST', path: /\/refund$/ }, first, { applyFirst: true });
			mock.failNext({ method: 'POST', path: /\/refund$/ }, second);
			const result = await client.refund('req_test', { refundId, gatewayRef: orderId, amount: 20000, currency: 'INR' });
			expect(mock.callsTo('POST', /\/refund$/)).toHaveLength(2);
			expect(mock.state.refunds.size).toBe(1);
			expect(result).toMatchObject({ outcome: 'TIMEOUT', retryable: true });
		});

		it('a refund call Razorpay refused before processing it stays a FAILED answer', async () => {
			mock.failNext({ method: 'POST', path: /\/refund$/ }, { status: 429, body: {} }, { times: 2 });
			const limited = await client.refund('req_test', {
				refundId: newId('refund'),
				gatewayRef: orderId,
				amount: 20000,
				currency: 'INR',
			});
			expect(limited).toMatchObject({ outcome: 'FAILED', retryable: true, error: { code: 'RATE_LIMITED' } });
			expect(mock.state.refunds.size).toBe(0);
		});

		it('a pending refund is PENDING; fetchRefundStatus finds it by refundId through the payment', async () => {
			mock.nextRefunds('pending');
			const refundId = newId('refund');
			const pending = await client.refund('req_test', {
				refundId,
				gatewayRef: orderId,
				amount: 30000,
				currency: 'INR',
			});
			expect(pending).toMatchObject({ outcome: 'PENDING', gatewayStatus: 'PENDING' });
			mock.settleRefund(pending.gatewayRefundRef, 'processed');
			await GatewayTransaction.deleteMany({ kind: 'REFUND' });
			const found = await client.fetchRefundStatus('req_test', { refundId, gatewayRef: orderId });
			expect(found).toMatchObject({ outcome: 'SUCCESS', gatewayRefundRef: pending.gatewayRefundRef });
			const byRef = await client.fetchRefundStatus('req_test', { gatewayRefundRef: pending.gatewayRefundRef });
			expect(byRef.outcome).toBe('SUCCESS');
			const missing = await client.fetchRefundStatus('req_test', { refundId: newId('refund'), gatewayRef: orderId });
			expect(missing).toMatchObject({ outcome: 'FAILED', error: { code: 'TRANSACTION_NOT_FOUND' } });
		});
	});

	describe('voidPayment (PayFlow-side cancellation: Razorpay has no void)', () => {
		it('an authorized payment is left to Razorpay to release: no capture, no refund', async () => {
			const orderId = (await client.authorize('req_test', authorizeRequest())).gatewayRef;
			const { payment } = mock.customerPays(orderId);
			const result = await client.voidPayment('req_test', { gatewayRef: orderId, currency: 'INR' });
			expect(result).toMatchObject({ outcome: 'SUCCESS', gatewayStatus: 'VOIDED' });
			expect(result.raw).toMatchObject({ payflowSideCancellation: true, released: [payment.id], reversed: [] });
			expect(mock.callsTo('POST', /\/(capture|refund)$/)).toHaveLength(0);
			expect(mock.payment(payment.id).status).toBe('authorized');
		});

		it('a payment Razorpay captured on its own is reversed with a full refund, once', async () => {
			const orderId = (await client.authorize('req_test', authorizeRequest())).gatewayRef;
			mock.customerPays(orderId, { outcome: 'captured' });
			const first = await client.voidPayment('req_test', {
				gatewayRef: orderId,
				paymentId: 'pay_PF1',
				currency: 'INR',
			});
			expect(first.raw.reversed).toHaveLength(1);
			const second = await client.voidPayment('req_test', {
				gatewayRef: orderId,
				paymentId: 'pay_PF1',
				currency: 'INR',
			});
			expect(second.raw.reversed).toHaveLength(0);
			expect(mock.state.refunds.size).toBe(1);
			expect(mock.paymentsOf(orderId)[0]).toMatchObject({ status: 'refunded', amount_refunded: 150000 });
		});

		it('sends nothing after the operation deadline: a slow Razorpay cannot refund behind a reported TIMEOUT', async () => {
			const slow = makeClient(mock, { requestTimeoutMs: 100, maxRetries: 2, retryBaseMs: 0 });
			GatewayFactory.register('razorpay', slow);
			try {
				const orderId = (await slow.authorize('req_test', authorizeRequest())).gatewayRef;
				mock.customerPays(orderId, { outcome: 'captured' });
				// Razorpay is overloaded: every first try answers 503 with Retry-After: 1 s.
				const busy = {
					status: 503,
					body: { error: { code: 'SERVER_ERROR', description: 'busy' } },
					headers: { 'Retry-After': '1' },
				};
				mock.failNext({ method: 'GET', path: /\/orders\/[^/]+\/payments$/ }, busy, { times: 2 });
				mock.failNext({ method: 'POST', path: /\/refund$/ }, busy, { times: 2 });

				const result = await callGateway('razorpay', 'VOID', 'req_test', (gateway) =>
					gateway.voidPayment('req_test', { gatewayRef: orderId, paymentId: 'pay_PF1', currency: 'INR' })
				);
				const callsAtAnswer = mock.calls.length;
				await new Promise((resolve) => setTimeout(resolve, 2500));

				expect(mock.calls.length).toBe(callsAtAnswer);
				// Whatever the answer, it matches what Razorpay did: no refund behind a TIMEOUT.
				if (result.outcome !== 'SUCCESS') expect(mock.state.refunds.size).toBe(0);
				else expect(result.raw.reversed).toHaveLength(mock.state.refunds.size);
			} finally {
				restoreGateways();
			}
		});

		it('an order nobody paid, or no order at all, is cancelled without any Razorpay call that moves money', async () => {
			const orderId = (await client.authorize('req_test', authorizeRequest())).gatewayRef;
			expect((await client.voidPayment('req_test', { gatewayRef: orderId })).outcome).toBe('SUCCESS');
			expect((await client.voidPayment('req_test', { gatewayRef: 'order_Unknown0000001' })).outcome).toBe('SUCCESS');
			expect((await client.voidPayment('req_test', { gatewayRef: null })).outcome).toBe('SUCCESS');
		});
	});

	describe('health, callbacks and sync', () => {
		it('health check: an authenticated GET; wrong keys are unhealthy', async () => {
			expect(await client.healthCheck('req_test')).toMatchObject({ healthy: true, error: null });
			const wrong = makeClient(mock, { keySecret: 'nope' });
			expect(await wrong.healthCheck('req_test')).toMatchObject({
				healthy: false,
				error: expect.stringMatching(/credentials/),
			});
		});

		it('verifies and parses webhooks, and records the entities they carry', async () => {
			const orderId = (await client.authorize('req_test', authorizeRequest())).gatewayRef;
			const { payment } = mock.customerPays(orderId, { outcome: 'captured' });
			const hook = mock.webhook('payment.captured', { payment: mock.payment(payment.id) });
			expect(client.verifyCallback(hook.rawBody, hook.signature)).toBe(true);
			expect(client.verifyCallback(hook.rawBody.replace('captured', 'failed'), hook.signature)).toBe(false);
			expect(client.callbackHeaders).toEqual({ signature: 'x-razorpay-signature', eventId: 'x-razorpay-event-id' });
			// Razorpay captures the full authorized amount only: the payment service refuses a partial
			// capture before calling it.
			expect(client.supportsPartialCapture).toBe(false);
			const event = client.parseCallback(hook.rawBody, { eventId: hook.eventId });
			expect(event).toMatchObject({ eventId: hook.eventId, type: 'payment.captured', gatewayRef: orderId });
			await client.recordCallback(event);
			expect(await GatewayTransaction.findOne({ gatewayPaymentRef: payment.id }).lean()).toMatchObject({
				status: 'CAPTURED',
				source: 'WEBHOOK',
				fee: mock.feeOf(150000).fee,
			});
			expect(() => client.parseCallback('not json')).toThrow(/not valid JSON/);
		});

		it('syncTransactions pulls every payment and refund of the period, 100 per page', async () => {
			for (let i = 0; i < 105; i++) {
				const orderId = (await client.authorize('req_test', authorizeRequest({ amount: 1000 + i }))).gatewayRef;
				mock.customerPays(orderId, { outcome: i % 2 ? 'captured' : 'authorized' });
			}
			const capturedPayment = [...mock.state.payments.values()].find((item) => item.captured);
			await client.refund('req_test', {
				refundId: newId('refund'),
				gatewayRef: capturedPayment.order_id,
				amount: 500,
				currency: 'INR',
			});
			await GatewayTransaction.updateMany({}, { $set: { status: 'PENDING', fee: 0, gatewayPaymentRef: null } });
			await GatewayTransaction.deleteMany({ kind: 'REFUND' });

			const summary = await client.syncTransactions('req_sync', {
				from: new Date(Date.now() - 3600 * 1000),
				to: new Date(Date.now() + 1000),
			});
			expect(summary).toEqual({ payments: 105, refunds: 1, requests: 3 });
			expect(await GatewayTransaction.countDocuments({ kind: 'PAYMENT', status: 'CAPTURED' })).toBe(52);
			expect(await GatewayTransaction.countDocuments({ kind: 'PAYMENT', status: 'AUTHORIZED' })).toBe(53);
			expect(await GatewayTransaction.countDocuments({ kind: 'REFUND', source: 'SYNC' })).toBe(1);
			expect(await GatewayTransaction.countDocuments({ kind: 'PAYMENT' })).toBe(105);
		});
	});
});

describe('razorpay credentials of a merchant: checkCredentials and verifyCredentials', () => {
	const OTHER = Object.freeze({ keyId: 'rzp_test_OtherMerchant02', keySecret: 'other_merchant_key_secret_02' });

	it('checkCredentials refuses a live key id unless RAZORPAY_ALLOW_LIVE (IGatewayClient default: no issue)', () => {
		expect(IGatewayClient.checkCredentials({ keyId: 'anything' })).toEqual([]);
		expect(RazorpayClient.checkCredentials({ ...MOCK_CREDENTIALS })).toEqual([]);
		const issues = RazorpayClient.checkCredentials({ ...MOCK_CREDENTIALS, keyId: 'rzp_live_Abc123' });
		expect(issues).toEqual([{ path: 'keyId', message: expect.stringMatching(/rzp_test_/) }]);
		expect(JSON.stringify(issues)).not.toContain(MOCK_CREDENTIALS.keySecret);
	});

	it('verifyCredentials makes one GET /payments?count=1 with the given keys, even on an unconfigured client', async () => {
		const mock = createRazorpayMock({ accounts: [{ ...MOCK_CREDENTIALS }, OTHER] });
		const client = makeClient(mock, { keyId: '', keySecret: '' });
		expect(client.isConfigured()).toBe(false);

		expect(await client.verifyCredentials('req_test', { ...OTHER, webhookSecret: 'w' })).toEqual({ ok: true });
		expect(await client.verifyCredentials('req_test', { ...MOCK_CREDENTIALS })).toEqual({ ok: true });
		expect(mock.calls.map(({ method, path, query, keyId }) => ({ method, path, query, keyId }))).toEqual([
			{ method: 'GET', path: '/payments', query: { count: '1' }, keyId: OTHER.keyId },
			{ method: 'GET', path: '/payments', query: { count: '1' }, keyId: MOCK_CREDENTIALS.keyId },
		]);
	});

	it('401 / 403 -> REJECTED; network error, timeout, 5xx -> UNREACHABLE; never a secret in the message', async () => {
		const mock = createRazorpayMock();
		const client = makeClient(mock);
		const results = [];
		results.push(
			await client.verifyCredentials('req_test', { ...MOCK_CREDENTIALS, keySecret: 'wrong_secret_value_x' })
		);
		mock.failNext(
			{ method: 'GET', path: '/payments' },
			{ status: 403, body: { error: { code: 'BAD_REQUEST_ERROR' } } }
		);
		results.push(await client.verifyCredentials('req_test', { ...MOCK_CREDENTIALS }));
		mock.failNext({ method: 'GET', path: '/payments' }, 'network');
		results.push(await client.verifyCredentials('req_test', { ...MOCK_CREDENTIALS }));
		mock.failNext({ method: 'GET', path: '/payments' }, 'timeout');
		results.push(await client.verifyCredentials('req_test', { ...MOCK_CREDENTIALS }));
		mock.failNext({ method: 'GET', path: '/payments' }, { status: 500, body: { error: { code: 'SERVER_ERROR' } } });
		results.push(await client.verifyCredentials('req_test', { ...MOCK_CREDENTIALS }));

		expect(results.map((result) => [result.ok, result.reason])).toEqual([
			[false, 'REJECTED'],
			[false, 'REJECTED'],
			[false, 'UNREACHABLE'],
			[false, 'UNREACHABLE'],
			[false, 'UNREACHABLE'],
		]);
		for (const result of results) expect(result.message).toEqual(expect.any(String));
		expect(JSON.stringify(results)).not.toContain('wrong_secret_value_x');
		expect(JSON.stringify(results)).not.toContain(MOCK_CREDENTIALS.keySecret);
		// No retries: one request per verification.
		expect(mock.callsTo('GET', '/payments')).toHaveLength(5);
	});

	it('the mock answers 401 for an unknown key pair and records the key id of every request', async () => {
		const mock = createRazorpayMock({ accounts: [OTHER] });
		const own = makeClient(mock); // the default account is not among `accounts`
		const other = makeClient(mock, { ...OTHER });
		expect((await own.healthCheck('req_test')).healthy).toBe(false);
		expect((await other.healthCheck('req_test')).healthy).toBe(true);
		expect(mock.calls.map((call) => call.keyId)).toEqual([MOCK_CREDENTIALS.keyId, OTHER.keyId]);
		expect(JSON.stringify(mock.calls)).not.toContain(OTHER.keySecret);
	});
});
