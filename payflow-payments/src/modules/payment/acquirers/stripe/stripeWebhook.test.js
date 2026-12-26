const crypto = require('crypto');

const { StripeNonSeamlessClient } = require('./nonseamless/index.js');
const { StripeSeamlessClient } = require('./seamless/index.js');
const { verifyStripeSignature } = require('./stripeWebhook.js');
const Order = require('../../../../database/models/order.js');

jest.mock('../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../database/models/order.js', () => ({ updateOne: jest.fn(), findOne: jest.fn() }));
jest.mock('../../../../config.js', () => ({ appUrl: 'https://merchant.example.com', environment: 'SIT' }));

const SECRET = 'whsec_test_not_a_real_secret';

const sign = (rawBody, secret = SECRET, t = Math.floor(Date.now() / 1000)) =>
	`t=${t},v1=${crypto.createHmac('sha256', secret).update(`${t}.${rawBody}`, 'utf8').digest('hex')}`;

// Mirrors the dispatcher's buildWebhookEnvelope: payload spread + body + headers + rawBody.
const envelope = (event, header) => {
	const rawBody = JSON.stringify(event);
	return {
		...event,
		body: event,
		rawBody,
		headers: { 'stripe-signature': header === undefined ? sign(rawBody) : header },
	};
};

describe('verifyStripeSignature', () => {
	const raw = '{"id":"evt_1"}';

	it('accepts a valid v1 signature', () => {
		expect(verifyStripeSignature(sign(raw), raw, [SECRET]).valid).toBe(true);
	});

	it('accepts when any configured secret matches (rotation)', () => {
		expect(verifyStripeSignature(sign(raw), raw, ['whsec_old', SECRET]).valid).toBe(true);
	});

	it('rejects a signature made with another secret', () => {
		expect(verifyStripeSignature(sign(raw, 'whsec_other'), raw, [SECRET])).toEqual({
			valid: false,
			reason: 'no matching signature',
		});
	});

	it('rejects a tampered body', () => {
		expect(verifyStripeSignature(sign(raw), '{"id":"evt_2"}', [SECRET]).valid).toBe(false);
	});

	it('rejects a stale timestamp (replay)', () => {
		const old = Math.floor(Date.now() / 1000) - 600;
		expect(verifyStripeSignature(sign(raw, SECRET, old), raw, [SECRET]).reason).toBe('timestamp outside tolerance');
	});

	it('rejects a missing or malformed header', () => {
		expect(verifyStripeSignature(undefined, raw, [SECRET]).valid).toBe(false);
		expect(verifyStripeSignature('garbage', raw, [SECRET]).reason).toBe('malformed Stripe-Signature header');
	});
});

describe.each([
	['NSL', StripeNonSeamlessClient, 'checkout.session.completed', { id: 'cs_1', payment_intent: 'pi_1' }],
	['SL', StripeSeamlessClient, 'payment_intent.succeeded', { id: 'pi_1' }],
])('Stripe %s webhook()', (_mode, Client, relevantType, objectBase) => {
	const client = new Client();
	const credential = { WEBHOOK_SECRET: SECRET };
	const relevantEvent = {
		id: 'evt_ok',
		type: relevantType,
		data: { object: { ...objectBase, status: 'complete', metadata: { trans_id: 'TXN_1' } } },
	};

	it('processes a correctly signed relevant event', async () => {
		const res = await client.webhook(envelope(relevantEvent), credential);
		expect(res.success).toBe(true);
		expect(res.isTestWebhook).toBeUndefined();
		expect(res.data.payment_ref).toBe('TXN_1');
	});

	it('throws (rejects) a forged signature so the event is never processed', async () => {
		await expect(client.webhook(envelope(relevantEvent, sign('{}', 'whsec_attacker')), credential)).rejects.toThrow(
			/signature verification failed/
		);
	});

	it('throws when the signature header is missing and a secret is configured', async () => {
		await expect(client.webhook(envelope(relevantEvent, ''), credential)).rejects.toThrow(/missing Stripe-Signature/);
	});

	it('acknowledges irrelevant events (e.g. charge.updated) without processing', async () => {
		const noise = {
			id: 'evt_noise',
			type: 'charge.updated',
			data: { object: { id: 'ch_1', status: 'succeeded', metadata: { trans_id: 'TXN_1' } } },
		};
		const res = await client.webhook(envelope(noise), credential);
		expect(res).toEqual(expect.objectContaining({ success: true, isTestWebhook: true }));
		expect(res.data).toBeUndefined();
	});

	it('still processes events when no WEBHOOK_SECRET is configured (rollout)', async () => {
		const res = await client.webhook(envelope(relevantEvent, ''), {});
		expect(res.data.payment_ref).toBe('TXN_1');
	});
});

describe('webhook log enrichment (payflowTxnId in Kibana)', () => {
	const logOrder = {
		_id: 'OID_9',
		trans_id: 'drag3bcebefe',
		merchant: { id: 'M1', mid: 'MID1', name: 'Drag' },
		amount: 4100,
		curr_code: 'USD',
		status: 'INPROGRESS',
	};
	const event = {
		id: 'evt_log',
		type: 'checkout.session.completed',
		data: {
			object: { id: 'cs_9', payment_intent: 'pi_9', status: 'complete', metadata: { trans_id: 'drag3bcebefe' } },
		},
	};

	beforeEach(() => Order.findOne.mockReset());

	it('returns the projected order + acqName so the controller logs payflowTxnId', async () => {
		Order.findOne.mockReturnValueOnce({ lean: () => Promise.resolve(logOrder) });

		const res = await new StripeNonSeamlessClient().webhook(envelope(event), { WEBHOOK_SECRET: SECRET });

		expect(res.order).toEqual(logOrder);
		expect(res.acqName).toBe('STRIPE_NONSEAMLESS');
		const [filter, projection] = Order.findOne.mock.calls[0];
		expect(filter.$or).toEqual(
			expect.arrayContaining([{ trans_id: 'drag3bcebefe' }, { temp_order_id: 'cs_9' }, { temp_order_id: 'pi_9' }])
		);
		// Never pull acquirer_info (SECRET_KEY / WEBHOOK_SECRET) into a logged, echoed result.
		expect(projection).not.toHaveProperty('acquirer_info');
		expect(Object.keys(projection)).toEqual(expect.arrayContaining(['trans_id', 'merchant_order_token', 'amount']));
	});

	it('also enriches ignored events so they are traceable', async () => {
		Order.findOne.mockReturnValueOnce({ lean: () => Promise.resolve(logOrder) });
		const noise = { ...event, type: 'charge.updated' };

		const res = await new StripeSeamlessClient().webhook(envelope(noise), { WEBHOOK_SECRET: SECRET });

		expect(res.isTestWebhook).toBe(true);
		expect(res.order.trans_id).toBe('drag3bcebefe');
		expect(res.acqName).toBe('STRIPE_SEAMLESS');
	});

	it('does not fail the webhook when the lookup errors', async () => {
		Order.findOne.mockReturnValueOnce({ lean: () => Promise.reject(new Error('db down')) });

		const res = await new StripeNonSeamlessClient().webhook(envelope(event), { WEBHOOK_SECRET: SECRET });

		expect(res.success).toBe(true);
		expect(res.order).toBeNull();
		expect(res.data.payment_ref).toBe('drag3bcebefe');
	});
});
