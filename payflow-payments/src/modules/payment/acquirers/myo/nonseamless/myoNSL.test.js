// MyoNonSeamelessClient.test.js
const { MyoNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { FAILURE_SOURCES, FAILURE_STEPS, toStatusFailureFields } = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type } = require('../../acqNames.js');

jest.mock('../../../../../shared/axios/axiosLogger.js');
jest.mock('../../../../../database/models/order.js');
jest.mock('../../../../../shared/utils/common.js', () => ({
	convertRefundAmount: jest.fn((amt) => amt),
}));

describe('MyoNonSeamlessClient', () => {
	let client;
	let reqId;
	let order;
	let credential;

	beforeEach(() => {
		client = new MyoNonSeamlessClient();
		reqId = 'REQ123';
		order = { _id: 'orderId', amount: 100, payment_method_details: { method: 'card' } };
		credential = {
			'Merchant password': 'pass', //NOSONAR
			'API Version': '1',
			sid: 'sid123',
			lang: 'en',
			'Server URL': 'https://api.myo.com',
		};
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('returns error when QR order creation fails', async () => {
			jest.spyOn(client, '_createQROrder').mockResolvedValue({
				success: false,
				message: 'QR failed',
				acquirerDown: true,
			});
			const res = await client.createOrder(reqId, order, credential);
			expect(res.success).toBe(false);
			expect(res.message).toBe('QR failed');
			expect(res.acquirer_down).toBe(true);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('error');
		});

		it('returns error when QR code not generated', async () => {
			jest.spyOn(client, '_createQROrder').mockResolvedValue({
				success: true,
				data: { data: {} },
			});
			const res = await client.createOrder(reqId, order, credential);
			expect(res.success).toBe(false);
			expect(res.message).toBe('QR code not generated');
			expect(res.render_data.view_name).toBe('error');
		});

		it('persists OUR_END failure_reason and returns flat failure fields when QR order creation fails', async () => {
			jest.spyOn(client, '_createQROrder').mockResolvedValue({
				success: false,
				message: 'QR failed',
			});
			Order.updateOne.mockResolvedValue({});
			const res = await client.createOrder(reqId, order, {}, credential);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: FAILURE_SOURCES.OUR_END,
						code: 'CREATE_ORDER_FAILED',
						message: 'QR failed',
						step: FAILURE_STEPS.CREATE_ORDER,
					}),
				}
			);
			expect(res.success).toBe(false);
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_code).toBe('CREATE_ORDER_FAILED');
			expect(res.failure_message).toBe('QR failed');
			expect(res.failure_step).toBe('CREATE_ORDER');
		});

		it('persists ACQUIRER failure_reason and returns flat failure fields when QR code not generated', async () => {
			jest.spyOn(client, '_createQROrder').mockResolvedValue({
				success: true,
				data: { data: {}, error_reason: 'Invoice rejected' },
			});
			Order.updateOne.mockResolvedValue({});
			const res = await client.createOrder(reqId, order, {}, credential);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: FAILURE_SOURCES.ACQUIRER,
						code: 'QR_NOT_GENERATED',
						message: 'Invoice rejected',
						step: FAILURE_STEPS.CREATE_ORDER,
					}),
				}
			);
			expect(res.success).toBe(false);
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('QR_NOT_GENERATED');
			expect(res.failure_message).toBe('Invoice rejected');
			expect(res.failure_step).toBe('CREATE_ORDER');
		});

		it('persists OUR_END failure_reason and returns flat failure fields on createOrder exception', async () => {
			jest.spyOn(client, '_createQROrder').mockRejectedValue(new Error('boom'));
			Order.updateOne.mockResolvedValue({});
			const res = await client.createOrder(reqId, order, {}, credential);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: FAILURE_SOURCES.OUR_END,
						code: 'CREATE_ORDER_EXCEPTION',
						message: 'boom',
						step: FAILURE_STEPS.CREATE_ORDER,
					}),
				}
			);
			expect(res.success).toBe(false);
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_code).toBe('CREATE_ORDER_EXCEPTION');
			expect(res.failure_message).toBe('boom');
			expect(res.failure_step).toBe('CREATE_ORDER');
		});

		it('returns success with QR code', async () => {
			const qrData = { qr: 'https://qr.code', invoice_id: 'inv123' };
			jest.spyOn(client, '_createQROrder').mockResolvedValue({
				success: true,
				data: { data: qrData },
			});
			Order.updateOne.mockResolvedValue({});
			const res = await client.createOrder(reqId, order, credential);
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { acquirer_invoice_id: qrData.invoice_id });
			expect(res.success).toBe(true);
			expect(res.render_data.view_name).toBe('o_qrcode');
			expect(res.render_data.action_url).toBe(qrData.qr);
			expect(res.render_data.acquirer_invoice_id).toBe(qrData.invoice_id);
		});
	});

	describe('failure classification (statusCheck)', () => {
		// NOTE: statusCheck cannot be exercised end-to-end here — it has a
		// pre-existing self-reference bug (`reqJson` referenced inside its own
		// initializer for `hash`) that throws a ReferenceError before the API
		// call. The classification helpers it uses are tested directly instead.
		it('yields ACQUIRER flat failure fields for a simulated FAILED status response', () => {
			const failureDetails = toStatusFailureFields(client.classifyMyoFailure('fail', 'Insufficient balance'));
			expect(failureDetails).toEqual({
				failure_source: 'ACQUIRER',
				failure_code: 'fail',
				failure_message: 'Insufficient balance',
				failure_action: null,
				failure_step: 'AUTHORIZATION',
			});
		});

		it('classifies cancelled and expired statuses as USER', () => {
			expect(client.classifyMyoFailure('canceled').source).toBe(FAILURE_SOURCES.USER);
			expect(client.classifyMyoFailure('cancelled').source).toBe(FAILURE_SOURCES.USER);
			expect(client.classifyMyoFailure('expired').source).toBe(FAILURE_SOURCES.USER);
			expect(client.classifyMyoFailure('declined').source).toBe(FAILURE_SOURCES.ACQUIRER);
		});

		it('always passes an explicit message for proprietary MYO codes', () => {
			const failure = client.classifyMyoFailure('rejected');
			expect(failure.code).toBe('rejected');
			expect(failure.message).toBe('MYO payment failed with status: rejected');
		});

		it('maps authentication-flavoured error reasons to step 3DS', () => {
			expect(client.classifyMyoFailure('fail', '3DS authentication failed').step).toBe(FAILURE_STEPS.THREE_DS);
			expect(client.classifyMyoFailure('fail', 'Customer authentication error').step).toBe(FAILURE_STEPS.THREE_DS);
			expect(client.classifyMyoFailure('fail', 'Wallet declined').step).toBe(FAILURE_STEPS.AUTHORIZATION);
		});

		it('never treats pending/new/processing/success statuses as failures', () => {
			expect(client.isMyoFailureStatus('pending')).toBe(false);
			expect(client.isMyoFailureStatus('new')).toBe(false);
			expect(client.isMyoFailureStatus('process')).toBe(false);
			expect(client.isMyoFailureStatus('success')).toBe(false);
			expect(client.isMyoFailureStatus(undefined)).toBe(false);
			expect(client.isMyoFailureStatus('fail')).toBe(true);
			expect(client.isMyoFailureStatus('expired')).toBe(true);
			expect(client.isMyoFailureStatus('canceled')).toBe(true);
		});
	});

	describe('refund', () => {
		it('returns error when refund unsuccessful', async () => {
			axios.post.mockResolvedValue({ data: { data: { success: false, message: 'Refund failed' } } });
			const res = await client.refund(reqId, order, 50, credential);
			expect(convertRefundAmount).toHaveBeenCalledWith(50, AcqName.myo, Type.nonseamless);
			expect(res.success).toBe(false);
			expect(res.message).toBe('Refund failed');
			expect(res.render_data.view_name).toBe('error');
		});

		it('returns success for full refund', async () => {
			axios.post.mockResolvedValue({ data: { data: { success: true, trans_id: 'r123' } } });
			const res = await client.refund(reqId, order, 100, credential);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('REFUNDED');
			expect(res.data.acquirer_transaction_id).toBe('r123');
		});

		it('returns success for partial refund', async () => {
			axios.post.mockResolvedValue({ data: { data: { success: true, trans_id: 'r456' } } });
			const res = await client.refund(reqId, order, 50, credential);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('PARTIAL_REFUNDED');
			expect(res.data.refund_id).toBe('r456');
		});

		it('handles exception with acquirer down', async () => {
			const err = new Error('Conn refused');
			err.code = 'ECONNREFUSED';
			axios.post.mockRejectedValue(err);
			const res = await client.refund(reqId, order, 50, credential);
			expect(res.success).toBe(false);
			expect(res.acquirer_down).toBe(true);
			expect(res.message).toBe('Conn refused');
		});
	});

	describe('webhook', () => {
		it('returns success and default message', async () => {
			const res = await client.webhook({ event: 'test' }, credential);
			expect(res).toEqual({
				success: true,
				message: 'Webhook received, processing not yet implemented',
			});
		});
	});
});
