const crypto = require('crypto');

const { BilldeskNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));

function checksum(message, key) {
	return crypto.createHmac('sha256', key).update(message).digest('hex').toUpperCase();
}

// Builds a valid classic BillDesk response message with a trailing checksum.
// AuthStatus sits at index 14, TxnReferenceNo at index 2.
function buildResponseMsg(authStatus, txnRef, key) {
	const parts = new Array(23).fill('NA');
	parts[0] = 'MID123';
	parts[1] = 'TXN-1';
	parts[2] = txnRef;
	parts[14] = authStatus;
	const signed = parts.join('|');
	return `${signed}|${checksum(signed, key)}`;
}

describe('BilldeskNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-BD-NSL';
	const credential = {
		MERCHANT_ID: 'MID123',
		SECURITY_ID: 'SEC123',
		CHECKSUM_KEY: 'chk_key_abc',
		URL: 'https://uat.billdesk.com/pgidsk/PGIMerchantPayment',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'INR',
		amount: 499.0,
		merchant_order_token: 'MORD-1',
		callbackdata: {},
	};

	beforeEach(() => {
		client = new BilldeskNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('returns a POST_FORM with a checksummed msg', async () => {
			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('post_form');
			expect(res.render_data.action_url).toBe(credential.URL);
			expect(res.render_data.form_fields.msg).toBeDefined();

			// The trailing checksum must verify against the signed portion.
			const parts = res.render_data.form_fields.msg.split('|');
			const signed = parts.slice(0, -1).join('|');
			expect(parts[parts.length - 1]).toBe(checksum(signed, credential.CHECKSUM_KEY));
		});

		it('fails with OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { MERCHANT_ID: '', CHECKSUM_KEY: '' });
			expect(res.success).toBe(false);
			expect(res.render_data.view_name).toBe('error');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'MISSING_CREDENTIALS',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('returns success for AuthStatus 0300 and records TxnReferenceNo', async () => {
			const msg = buildResponseMsg('0300', 'BDTXN-1', credential.CHECKSUM_KEY);
			const res = await client.statusCheck(reqId, { ...order, callbackdata: { msg } }, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('0300');
			expect(res.data.payment_id).toBe('BDTXN-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { acquirer_transaction_id: 'BDTXN-1' });
		});

		it('classifies AuthStatus 0399 as an ACQUIRER failure', async () => {
			const msg = buildResponseMsg('0399', 'BDTXN-2', credential.CHECKSUM_KEY);
			const res = await client.statusCheck(reqId, { ...order, callbackdata: { msg } }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('0399');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('0399');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('rejects a tampered checksum as OUR_END', async () => {
			const msg = buildResponseMsg('0300', 'BDTXN-3', 'wrong_key');
			const res = await client.statusCheck(reqId, { ...order, callbackdata: { msg } }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('TAMPERED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('CHECKSUM_MISMATCH');
		});

		it('returns OUR_END failure when no msg is present', async () => {
			const res = await client.statusCheck(reqId, { ...order, callbackdata: {} }, credential);
			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
		});
	});

	describe('refund', () => {
		it('returns REFUND_NOT_SUPPORTED', async () => {
			const res = await client.refund(reqId, order, credential, 100);
			expect(res.success).toBe(false);
			expect(res.status_code).toBe('REFUND_NOT_SUPPORTED');
		});
	});
});
