const crypto = require('crypto');

const { EasebuzzNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));

const UDF_KEYS = ['udf1', 'udf2', 'udf3', 'udf4', 'udf5', 'udf6', 'udf7', 'udf8', 'udf9', 'udf10'];

// Mirrors the client's reverse-hash sequence so tests can build valid callbacks.
function reverseHash(fields, key, salt) {
	const seq = [salt, fields.status]
		.concat(
			UDF_KEYS.slice()
				.reverse()
				.map((k) => fields[k] || '')
		)
		.concat([fields.email || '', fields.firstname || '', fields.productinfo || '', fields.amount, fields.txnid, key])
		.join('|');
	return crypto.createHash('sha512').update(seq).digest('hex');
}

describe('EasebuzzNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-EB-NSL';
	const credential = { KEY: 'key_abc', SALT: 'salt_123', BASE_URL: 'https://testpay.easebuzz.in' };
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'INR',
		amount: 499.0,
		ord_title: 'Order title',
		billing_details: { name: 'John D', email: 'jd@example.com', phone: '9999999999' },
		callbackdata: {},
	};

	beforeEach(() => {
		client = new EasebuzzNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('redirects to the pay URL when initiateLink succeeds', async () => {
			axios.post.mockResolvedValueOnce({ data: { status: 1, data: 'ACCESSKEY123' } });

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.action_url).toBe('https://testpay.easebuzz.in/pay/ACCESSKEY123');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'ACCESSKEY123' });
		});

		it('fails with OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { KEY: '', SALT: '' });
			expect(res.success).toBe(false);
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
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('classifies an initiateLink rejection as ACQUIRER', async () => {
			axios.post.mockResolvedValueOnce({ data: { status: 0, data: 'Invalid amount' } });
			const res = await client.createOrder(reqId, order, null, credential);
			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'INITIATE_LINK_REJECTED',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('accepts a valid success callback and records easepayid', async () => {
			const cb = {
				status: 'success',
				txnid: 'TXN-1',
				amount: '499.00',
				firstname: 'John D',
				email: 'jd@example.com',
				productinfo: 'Order title',
				easepayid: 'EB-1',
			};
			UDF_KEYS.forEach((k) => (cb[k] = ''));
			cb.hash = reverseHash(cb, credential.KEY, credential.SALT);

			const res = await client.statusCheck(reqId, { ...order, callbackdata: cb }, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('success');
			expect(res.data.payment_id).toBe('EB-1');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { acquirer_transaction_id: 'EB-1' });
		});

		it('rejects a tampered callback hash as OUR_END', async () => {
			const cb = { status: 'success', txnid: 'TXN-1', amount: '499.00', hash: 'deadbeef' };
			const res = await client.statusCheck(reqId, { ...order, callbackdata: cb }, credential);
			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('TAMPERED');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('HASH_MISMATCH');
		});

		it('classifies a failure callback as ACQUIRER', async () => {
			const cb = {
				status: 'failure',
				txnid: 'TXN-1',
				amount: '499.00',
				firstname: 'John D',
				email: 'jd@example.com',
				productinfo: 'Order title',
				error: 'E401',
				error_Message: 'Insufficient funds',
			};
			UDF_KEYS.forEach((k) => (cb[k] = ''));
			cb.hash = reverseHash(cb, credential.KEY, credential.SALT);

			const res = await client.statusCheck(reqId, { ...order, callbackdata: cb }, credential);
			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('E401');
			expect(res.data.failure_message).toBe('Insufficient funds');
		});

		it('classifies userCancelled as USER', async () => {
			const cb = {
				status: 'userCancelled',
				txnid: 'TXN-1',
				amount: '499.00',
				firstname: 'John D',
				email: 'jd@example.com',
				productinfo: 'Order title',
			};
			UDF_KEYS.forEach((k) => (cb[k] = ''));
			cb.hash = reverseHash(cb, credential.KEY, credential.SALT);

			const res = await client.statusCheck(reqId, { ...order, callbackdata: cb }, credential);
			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('USER');
		});

		it('falls back to the retrieve API when no callback is present', async () => {
			axios.post.mockResolvedValueOnce({ data: { status: true, msg: { status: 'success', easepayid: 'EB-9' } } });
			const res = await client.statusCheck(reqId, { ...order, callbackdata: {} }, credential);
			expect(axios.post).toHaveBeenCalled();
			expect(res.success).toBe(true);
			expect(res.data.payment_id).toBe('EB-9');
		});
	});
});
