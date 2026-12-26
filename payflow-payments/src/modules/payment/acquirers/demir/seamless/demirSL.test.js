// DemirBankSeamlessClient.test.js
const xml2js = require('xml2js');

const { DemirBankSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const utils = require('../utils.js');

jest.mock('../../../../../shared/axios/axiosLogger.js');
jest.mock('../../../../../database/models/order.js');
jest.mock('xml2js', () => ({
	parseStringPromise: jest.fn(),
}));
jest.mock('../utils.js', () => ({
	init: jest.fn(),
}));

describe('DemirBankSeamlessClient', () => {
	let client;
	const reqId = 'REQ-DB';
	const credential = {
		API_USER: 'apiuser',
		PASSWORD: 'apipass',
		CLIENT_ID: 'client123',
		API_URL: 'https://demir.example.com/api',
		CURRENCY: '417',
		ISLEMTIPI: 'Auth',
		STORETYPE: '3d',
		STOREKEY: 'sk',
		CLIENT_ID_2: 'unused-but-ok',
		'3D_URL': 'https://demir.example.com/3dsecure',
	};

	const order = {
		_id: 'OID1',
		trans_id: 'TXN1',
		amount: 12345, // paise
		status: 'INPROGRESS',
		acquirer_info: { ...credential }, // used by paymentCapture
		payment_method_details: {
			card_details: {
				card_holder_name: 'John Test',
				card_number: '4111111111111111',
				exp_date: '08/30', // MM/YY
				card_cvv: '123',
			},
		},
		callbackdata: {
			cavv: 'cavv',
			md: 'md',
			xid: 'xid',
			eci: '05',
			ErrMsg: '',
			mdStatus: '1', // not in ['0','6']
		},
	};

	beforeEach(() => {
		client = new DemirBankSeamlessClient();
		jest.clearAllMocks();
		Order.updateOne.mockResolvedValue({});
	});

	describe('generateRandomString', () => {
		it('generates a string of requested length with allowed chars', () => {
			const s = client.generateRandomString(10);
			expect(s).toHaveLength(10);
			expect(/^[A-Za-z0-9]+$/.test(s)).toBe(true);
		});
	});

	describe('createOrder', () => {
		it('returns hidden_form_submit render with filtered form', async () => {
			utils.init.mockResolvedValue({ filtered: 'ok' });

			const res = await client.createOrder(reqId, order, {}, credential);

			expect(utils.init).toHaveBeenCalledWith(
				expect.objectContaining({
					clientId: credential.CLIENT_ID,
					storeType: credential.STORETYPE,
					storeKey: credential.STOREKEY,
					oid: order.trans_id,
					amount: order.amount / 100,
					currency: credential.CURRENCY,
				})
			);
			expect(res).toEqual({
				success: true,
				render_type: viewTypes.RENDER,
				type: 'hidden_form_submit',
				action_url: credential['3D_URL'],
				form: { filtered: 'ok' },
				method: 'post',
			});
			expect(Order.updateOne).not.toHaveBeenCalled();
		});

		it('persists OUR_END failure_reason and rethrows on exception', async () => {
			utils.init.mockRejectedValue(new Error('hash init failed'));

			await expect(client.createOrder(reqId, order, {}, credential)).rejects.toThrow('hash init failed');

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_EXCEPTION',
						message: 'hash init failed',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		it('calls paymentCapture then statusCheckUtil when 3DS data present and ok', async () => {
			const scUtilResp = { success: true, data: { status_code: 'Approved' } };
			const capResp = { status: true, transaction_id: 'TRX', auth_code: 'AUTH' };
			jest.spyOn(client, 'paymentCapture').mockResolvedValue(capResp);
			jest.spyOn(client, 'statusCheckUtil').mockResolvedValue(scUtilResp);

			const res = await client.statusCheck(reqId, order, credential);

			expect(client.paymentCapture).toHaveBeenCalledWith(reqId, order, order.callbackdata, order.acquirer_info);
			expect(client.statusCheckUtil).toHaveBeenCalledWith(reqId, order);
			expect(res).toEqual(scUtilResp);
		});

		it('returns failure with ACQUIRER classification when paymentCapture declines', async () => {
			const declined = { status: false, status_code: 'Declined', message: 'Declined by bank' };
			jest.spyOn(client, 'paymentCapture').mockResolvedValue(declined);

			const res = await client.statusCheck(reqId, order, credential);

			expect(res).toEqual({
				status: false,
				message: 'Declined by bank',
				status_code: 'Declined',
				failure_source: 'ACQUIRER',
				failure_code: 'Declined',
				failure_message: 'Declined by bank',
				failure_action: null,
				failure_step: 'CAPTURE',
			});
		});

		it('classifies capture decline from CC5Response with ISO 8583 ProcReturnCode backfill', async () => {
			const declined = {
				status: false,
				response_code: 'Declined',
				message: 'paymentCapture failed',
				raw_response: {
					CC5Response: {
						Response: ['Declined'],
						ProcReturnCode: ['51'],
						ErrMsg: [''],
					},
				},
			};
			jest.spyOn(client, 'paymentCapture').mockResolvedValue(declined);

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.status).toBe(false);
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('51');
			expect(res.failure_message).toMatch(/Insufficient funds/);
			expect(res.failure_step).toBe('CAPTURE');
		});

		it('classifies capture network error as OUR_END', async () => {
			const netFail = { status: false, message: 'Network error during paymentCapture' };
			jest.spyOn(client, 'paymentCapture').mockResolvedValue(netFail);

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.status).toBe(false);
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_message).toBe('Network error during paymentCapture');
			expect(res.failure_step).toBe('CAPTURE');
		});

		it('falls back to statusCheckUtil when 3DS condition not met', async () => {
			const ord = { ...order, callbackdata: { ErrMsg: 'error' } }; // breaks the condition
			const scUtilResp = { success: true, data: { status_code: 'Approved' } };
			jest.spyOn(client, 'statusCheckUtil').mockResolvedValue(scUtilResp);

			const res = await client.statusCheck(reqId, ord, credential);

			expect(client.statusCheckUtil).toHaveBeenCalledWith(reqId, ord);
			expect(res).toEqual(scUtilResp);
		});

		it('retags a confirmed failure as step 3DS when the callback mdStatus reports failed authentication', async () => {
			const ord = {
				...order,
				callbackdata: {
					mdStatus: '0',
					mdErrorMsg: 'Not authenticated',
					ErrMsg: 'Authentication failed',
				},
			};
			jest.spyOn(client, 'statusCheckUtil').mockResolvedValue({
				success: true,
				data: {
					status_code: 'Declined',
					failure_source: 'ACQUIRER',
					failure_code: '05',
					failure_message: 'Do not honour',
					failure_action: null,
					failure_step: 'AUTHORIZATION',
				},
			});

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.data.failure_step).toBe('3DS');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_message).toBe('Not authenticated');
			expect(res.data.failure_code).toBe('05');
		});

		it('does not retag to 3DS when the status query reported no failure', async () => {
			const ord = { ...order, callbackdata: { mdStatus: '0', mdErrorMsg: 'Not authenticated' } };
			const scUtilResp = { success: true, data: { status_code: 'Approved' } };
			jest.spyOn(client, 'statusCheckUtil').mockResolvedValue(scUtilResp);

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res).toEqual(scUtilResp);
			expect(res.data.failure_step).toBeUndefined();
		});
	});

	describe('statusCheckUtil', () => {
		it('fails fast on invalid order', async () => {
			const res = await client.statusCheckUtil(reqId, { trans_id: null });
			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.message).toMatch(/Invalid order data/);
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('INVALID_ORDER_DATA');
			expect(res.data.failure_step).toBe('STATUS_CHECK');
		});

		it('fails fast on missing acquirer config', async () => {
			const badOrder = { ...order, acquirer_info: { API_USER: null } };
			const res = await client.statusCheckUtil(reqId, badOrder);
			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.message).toMatch(/Missing acquirer configuration/);
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('MISSING_ACQUIRER_CONFIG');
			expect(res.data.failure_step).toBe('STATUS_CHECK');
		});

		it('parses Approved response and returns success', async () => {
			const xml = '<xml>ignored by mock</xml>';
			axios.post.mockResolvedValue({ data: xml });
			xml2js.parseStringPromise.mockResolvedValue({
				CC5Response: {
					Response: ['Approved'],
					TransId: ['TRX123'],
					ErrMsg: [''],
				},
			});

			const res = await client.statusCheckUtil(reqId, order);

			expect(axios.post).toHaveBeenCalledWith(
				credential.API_URL,
				expect.stringContaining('<CC5Request>'),
				expect.objectContaining({
					headers: { 'Content-Type': 'application/xml' },
					metadata: expect.objectContaining({
						reqId,
						order,
						name: AcqName.demir,
						type: Type.seamless,
						steps: Steps.statusCheck,
					}),
				})
			);
			expect(xml2js.parseStringPromise).toHaveBeenCalledWith(xml);
			expect(res.success).toBe(true);
			expect(res.data).toEqual(
				expect.objectContaining({
					status_code: 'Approved',
					payment_id: 'TRX123',
					payment_type: 'CARD',
				})
			);
			// Success responses never emit failure_* fields (generic layer
			// clears any stale failure_reason on terminal success).
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
		});

		it('classifies a Declined query response as ACQUIRER with ISO 8583 backfill', async () => {
			axios.post.mockResolvedValue({ data: '<xml>' });
			xml2js.parseStringPromise.mockResolvedValue({
				CC5Response: {
					Response: ['Declined'],
					ProcReturnCode: ['05'],
					TransId: ['TRX-D'],
					ErrMsg: [''],
				},
			});

			const res = await client.statusCheckUtil(reqId, order);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('Declined');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('05');
			expect(res.data.failure_message).toMatch(/Do not honour/);
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('classifies an Error query response with its ErrMsg', async () => {
			axios.post.mockResolvedValue({ data: '<xml>' });
			xml2js.parseStringPromise.mockResolvedValue({
				CC5Response: {
					Response: ['Error'],
					ProcReturnCode: ['99'],
					TransId: [''],
					ErrMsg: ['No record found for order'],
				},
			});

			const res = await client.statusCheckUtil(reqId, order);

			expect(res.data.status_code).toBe('Error');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('99');
			expect(res.data.failure_message).toBe('No record found for order');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('handles network/axios error with FAILED and OUR_END classification', async () => {
			axios.post.mockRejectedValue(new Error('net err'));
			const res = await client.statusCheckUtil(reqId, order);
			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('FAILED');
			expect(res.data.message).toMatch(/Network error/);
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('STATUS_CHECK_EXCEPTION');
			expect(res.data.failure_message).toBe('net err');
			expect(res.data.failure_step).toBe('STATUS_CHECK');
		});
	});

	describe('paymentCapture', () => {
		it('returns status true on Approved', async () => {
			const xml = '<xml>';
			axios.post.mockResolvedValue({ data: xml });
			xml2js.parseStringPromise.mockResolvedValue({
				CC5Response: {
					Response: ['Approved'],
					TransId: ['TRX-CAP'],
					AuthCode: ['AUTH1'],
					ErrMsg: [''],
				},
			});

			const res = await client.paymentCapture(reqId, order, order.callbackdata, credential);

			expect(axios.post).toHaveBeenCalledWith(
				credential.API_URL,
				expect.any(String),
				expect.objectContaining({
					headers: { 'Content-Type': 'application/xml' },
					metadata: expect.objectContaining({
						steps: Steps.captureOrder,
						name: AcqName.demir,
						type: Type.seamless,
						reqId,
						order,
					}),
				})
			);
			expect(res).toEqual({
				status: true,
				message: 'paymentCapture successful',
				transaction_id: 'TRX-CAP',
				auth_code: 'AUTH1',
				raw_response: expect.any(Object),
			});
		});

		it('returns status false with Declined code', async () => {
			axios.post.mockResolvedValue({ data: '<xml>' });
			xml2js.parseStringPromise.mockResolvedValue({
				CC5Response: {
					Response: ['Declined'],
					ErrMsg: ['Insufficient funds'],
					TransId: ['TRX-DECL'],
				},
			});

			const res = await client.paymentCapture(reqId, order, order.callbackdata, credential);
			expect(res.status).toBe(false);
			expect(res.message).toBe('Insufficient funds');
			expect(res.response_code).toBe('Declined');
		});

		it('returns invalid format when CC5Response missing', async () => {
			axios.post.mockResolvedValue({ data: '<xml>' });
			xml2js.parseStringPromise.mockResolvedValue({}); // no CC5Response

			const res = await client.paymentCapture(reqId, order, order.callbackdata, credential);
			expect(res.status).toBe(false);
			expect(res.message).toMatch(/Invalid response format/);
		});

		it('returns network error path', async () => {
			console.orderlog = jest.fn(); // Prevent undefined error in catch
			axios.post.mockRejectedValue(new Error('down'));

			const res = await client.paymentCapture(reqId, order, order.callbackdata, credential);
			expect(res.status).toBe(false);
			expect(res.message).toBe('Network error during paymentCapture'); // match exact string
		});
	});

	describe('refund', () => {
		it('maps Approved => REFUNDED', async () => {
			axios.post.mockResolvedValue({ data: '<xml>' });
			xml2js.parseStringPromise.mockResolvedValue({
				CC5Response: {
					Response: ['Approved'],
					ErrMsg: [''],
					TransId: ['TRX-RF'],
				},
			});

			const res = await client.refund(reqId, order, credential);

			expect(axios.post).toHaveBeenCalledWith(
				credential.API_URL,
				expect.any(String),
				expect.objectContaining({
					headers: { 'Content-Type': 'application/xml' },
					metadata: expect.objectContaining({
						reqId,
						order,
						name: AcqName.demir,
						type: Type.seamless,
						steps: Steps.refundOrder,
					}),
				})
			);
			expect(res).toEqual({
				success: true,
				status_code: 'REFUNDED',
				err_message: '',
				payment_ref: 'TRX-RF',
				payment_id: order.trans_id,
				raw_response: expect.any(Object),
			});
		});

		it('maps Declined => REFUND_FAILED', async () => {
			axios.post.mockResolvedValue({ data: '<xml>' });
			xml2js.parseStringPromise.mockResolvedValue({
				CC5Response: {
					Response: ['Declined'],
					ErrMsg: ['Not allowed'],
					TransId: ['TRX-RF2'],
				},
			});

			const res = await client.refund(reqId, order, credential);
			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUND_FAILED');
			expect(res.err_message).toBe('Not allowed');
		});

		it('other response => REFUND_PENDING', async () => {
			axios.post.mockResolvedValue({ data: '<xml>' });
			xml2js.parseStringPromise.mockResolvedValue({
				CC5Response: {
					Response: ['Queued'],
					ErrMsg: ['Processing'],
					TransId: ['TRX-RFP'],
				},
			});

			const res = await client.refund(reqId, order, credential);
			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUND_PENDING');
			expect(res.err_message).toBe('Processing');
		});

		it('handles refund API error', async () => {
			axios.post.mockRejectedValue(new Error('refund fail'));

			const res = await client.refund(reqId, order, credential);
			expect(res.success).toBe(false);
			expect(res.status_code).toBe('REFUND_FAILED');
			expect(res.err_message).toMatch(/refund fail/i);
		});
	});

	describe('webhook', () => {
		it('returns JSON render payload', () => {
			const res = client.webhook(reqId, order, credential);
			expect(res).toEqual({
				success: true,
				render_type: viewTypes.JSON,
				render_data: {
					status: 'webhook received',
					message: 'Webhook processed successfully',
				},
			});
		});
	});
});
