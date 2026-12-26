const { JuspayNonSeamlessClient } = require('./index.js');
const { appUrl } = require('../../../../../config.js');
const offerApiLogs = require('../../../../../database/models/offerApiLogs.js');
const Order = require('../../../../../database/models/order.js');
const refund_model = require('../../../../../database/models/refundModel.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { extractMethods } = require('../../../util.js');

jest.mock('../../../../../shared/axios/axiosLogger.js');
jest.mock('../../../../../database/models/order.js');
jest.mock('../../../../../database/models/refundModel.js');
jest.mock('../../../util.js');
jest.mock('../../../../../database/models/offerApiLogs.js');

describe('JuspayNonSeamlessClient', () => {
	let client;
	let reqId, order, merchantInfo, credential;

	beforeEach(() => {
		client = new JuspayNonSeamlessClient();
		reqId = 'REQ123';
		order = {
			_id: 'OID1',
			trans_id: 'T123',
			amount: 1000,
			curr_code: 'INR',
			customer_email: 'a@b.com',
			customer_mobile: '9999999999',
			customer_first_name: 'Test',
			customer_last_name: 'User',
			additional_info: {},
		};
		merchantInfo = { services: ['card', 'upi'] };
		credential = {
			CLIENT_ID: 'CID',
			API_KEY: 'KEY',
			MERCHANT_ID: 'MID',
			ORDER_URL: 'https://api.juspay.com/',
			STATUS_URL: 'https://api.juspay.com/',
			PAYLINK_EXPIRY: 30,
		};
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('should create and return redirect form on success', async () => {
			extractMethods.mockReturnValue(['card']);
			const sessionDetail = {
				SessionGUID: 'SGUID',
				sdk_payload: { field: 'value' },
				payment_links: { web: 'https://pay.link' },
			};
			axios.post.mockResolvedValue({ data: sessionDetail });
			Order.updateOne.mockResolvedValue({});

			const res = await client.createOrder(reqId, order, merchantInfo, credential);

			expect(axios.post).toHaveBeenCalledWith(
				'https://api.juspay.com/session',
				expect.objectContaining({ order_id: 'T123' }),
				expect.objectContaining({
					headers: expect.objectContaining({ Authorization: expect.stringContaining('Basic') }),
				})
			);
			expect(res.success).toBe(true);
			expect(res.render_type).toBe('redirect');
			expect(res.render_data.redirect_url).toBe('https://pay.link');
			expect(res.render_data.form_fields).toEqual(sessionDetail.sdk_payload);
		});

		describe('return_url / metadata.webhook_url base', () => {
			const sessionDetail = { payment_links: { web: 'https://pay.link' }, sdk_payload: {} };

			beforeEach(() => {
				extractMethods.mockReturnValue(['card']);
				axios.post.mockResolvedValue({ data: sessionDetail });
				Order.updateOne.mockResolvedValue({});
			});

			const sentPayload = () => axios.post.mock.calls[0][1];

			it('uses merchant.domain_name when set', async () => {
				merchantInfo.domain_name = 'https://pay-uat.merchant.test';

				await client.createOrder(reqId, order, merchantInfo, credential);

				expect(sentPayload().return_url).toBe('https://pay-uat.merchant.test/core/payment/response/OID1');
				expect(sentPayload()['metadata.webhook_url']).toBe('https://pay-uat.merchant.test/core/acquirer_webhook/juspay');
			});

			it('trims whitespace and trailing slashes from merchant.domain_name', async () => {
				merchantInfo.domain_name = '  https://pay-uat.merchant.test//  ';

				await client.createOrder(reqId, order, merchantInfo, credential);

				expect(sentPayload().return_url).toBe('https://pay-uat.merchant.test/core/payment/response/OID1');
				expect(sentPayload()['metadata.webhook_url']).toBe('https://pay-uat.merchant.test/core/acquirer_webhook/juspay');
			});

			it.each([
				['missing', undefined],
				['empty', ''],
				['whitespace only', '   '],
				['null', null],
			])('falls back to appUrl when merchant.domain_name is %s', async (_label, value) => {
				if (value !== undefined) merchantInfo.domain_name = value;

				await client.createOrder(reqId, order, merchantInfo, credential);

				expect(sentPayload().return_url).toBe(`${appUrl}/core/payment/response/OID1`);
				expect(sentPayload()['metadata.webhook_url']).toBe(`${appUrl}/core/acquirer_webhook/juspay`);
			});
		});

		it('should handle API errors gracefully', async () => {
			const error = new Error('Network');
			error.response = { data: { error_message: 'ErrMsg' } };
			error.isAxiosError = true;
			axios.post.mockRejectedValue(error);

			const res = await client.createOrder(reqId, order, merchantInfo, credential);

			expect(res.success).toBe(false);
			expect(res.render_data.view_name).toBe('error');
			expect(res.render_data.errormsg).toBe('ErrMsg');
		});

		it('persists failure_reason and returns flat failure fields when the session response is invalid', async () => {
			extractMethods.mockReturnValue(['card']);
			// Session came back but without a web payment link — synchronous decline path.
			axios.post.mockResolvedValue({ data: { id: 'S1' } });
			Order.updateOne.mockResolvedValue({});

			const res = await client.createOrder(reqId, order, merchantInfo, credential);

			expect(res.success).toBe(false);
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_message).toContain('Missing payment_links');
			expect(res.failure_step).toBe('CREATE_ORDER');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: 'OID1' },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						step: 'CREATE_ORDER',
						message: expect.stringContaining('Missing payment_links'),
					}),
				}
			);
		});

		it('classifies acquirer errors and persists failure_reason on createOrder exception', async () => {
			extractMethods.mockReturnValue(['card']);
			const error = new Error('Request failed with status code 400');
			error.response = { data: { error_code: 'invalid.session', error_message: 'Session creation failed' } };
			error.isAxiosError = true;
			axios.post.mockRejectedValue(error);
			Order.updateOne.mockResolvedValue({});

			const res = await client.createOrder(reqId, order, merchantInfo, credential);

			expect(res.success).toBe(false);
			expect(res.failure_source).toBe('ACQUIRER');
			expect(res.failure_code).toBe('invalid.session');
			expect(res.failure_message).toBe('Session creation failed');
			expect(res.failure_step).toBe('CREATE_ORDER');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: 'OID1' },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'invalid.session',
						message: 'Session creation failed',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('classifies network errors without a response body as OUR_END', async () => {
			extractMethods.mockReturnValue(['card']);
			const error = new Error('socket hang up');
			error.isAxiosError = true;
			axios.post.mockRejectedValue(error);
			Order.updateOne.mockResolvedValue({});

			const res = await client.createOrder(reqId, order, merchantInfo, credential);

			expect(res.success).toBe(false);
			expect(res.failure_source).toBe('OUR_END');
			expect(res.failure_code).toBe(null);
			expect(res.failure_message).toBe('socket hang up');
			expect(res.failure_step).toBe('CREATE_ORDER');
		});
	});

	describe('refund', () => {
		it('should return success on completed refund', async () => {
			const body = {
				status: 'SUCCESS',
				id: 'R1',
				txn_id: 'T1',
				refunds: [{ unique_request_id: 'U1', created: '2025-08-01', status: 'SUCCESS' }],
			};
			axios.post.mockResolvedValue({ data: body });

			const res = await client.refund(reqId, order, credential, 500);

			expect(axios.post).toHaveBeenCalledWith(
				'https://api.juspay.com/orders/T123/refunds',
				expect.any(String), // formData.toString()
				expect.objectContaining({
					headers: expect.objectContaining({
						'Content-Type': 'application/x-www-form-urlencoded',
						'x-merchantid': credential.MERCHANT_ID,
						Authorization: expect.stringMatching(/^Basic /),
					}),
				})
			);

			expect(res.success).toBe(true);
			// With a SUCCESS refund present, the client maps to REFUNDED (and acquirer_status_code is SUCCESS)
			expect(res.status_code).toBe('REFUNDED');
			expect(res.acquirer_status_code).toBe('SUCCESS');
			expect(res.payment_ref).toBe('R1'); // id from top-level response
			expect(res.refundid).toBe('U1'); // latest refund unique_request_id
		});

		it('should indicate pending when refund is pending', async () => {
			const body = {
				status: 'PENDING',
				txn_id: 'T2',
				refunds: [{ unique_request_id: 'U2', created: '2025-08-02', status: 'PENDING' }],
			};
			axios.post.mockResolvedValue({ data: body });

			const res = await client.refund(reqId, order, credential, 200);

			// The implementation does NOT call statusCheck here; it returns its own mapped payload.
			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUND_PENDING');
			expect(res.acquirer_status_code).toBe('PENDING');
			expect(res.refundid).toBe('U2');
			expect(res.raw_response).toEqual(body);
		});

		it('should handle refund errors', async () => {
			const error = new Error('Fail');
			error.response = { data: { message: 'Bad' }, status: 400 };
			error.isAxiosError = true;
			axios.post.mockRejectedValue(error);

			const res = await client.refund(reqId, order, credential, 100);

			expect(res.success).toBe(false);
			expect(res.message).toBe('Bad');
			expect(res.acquirer_down).toBe(false);
			// Implementation returns error_code as a STRING
			expect(res.error_code).toBe('400');
		});
	});

	describe('statusCheck', () => {
		it('should normalize and update refund statuses', async () => {
			const statusResponse = {
				id: 'T123',
				order_id: 'O123',
				status: 'SUCCESS',
				payment_method_type: 'CARD',
				payment_method: 'VISA',
				payment_gateway_response: { epg_txn_id: 'E1', created: '2025-08-03' },
				txn_detail: { gateway: 'JUSPAY' },
				refunds: [
					{
						unique_request_id: 'U3',
						created: '2025-08-03',
						status: 'SUCCESS',
						refund_type: 'X',
						refund_source: 'Y',
						error_message: '',
						amount: 100,
					},
				],
				offers: [],
				effective_amount: 1000,
			};
			refund_model.find.mockResolvedValue([{ unique_request_id: 'U3' }]);
			axios.get.mockResolvedValue({ data: statusResponse });
			refund_model.updateOne.mockResolvedValue({});

			const res = await client.statusCheck(reqId, { trans_id: 'T123' }, credential);

			expect(axios.get).toHaveBeenCalledWith(
				'https://api.juspay.com/orders/T123',
				expect.objectContaining({
					headers: expect.objectContaining({ Authorization: expect.stringContaining('Basic') }),
				})
			);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('REFUNDED');
		});

		it('should handle statusCheck errors', async () => {
			axios.get.mockRejectedValue(new Error('Err'));
			const res = await client.statusCheck(reqId, { trans_id: 'T999' }, credential);

			expect(res.success).toBe(false);
			expect(res.render_data.view_name).toBe('error');
		});

		it('emits ACQUIRER failure fields with bank error details on AUTHORIZATION_FAILED', async () => {
			const statusResponse = {
				id: 'T123',
				order_id: 'O123',
				status: 'AUTHORIZATION_FAILED',
				payment_method_type: 'CARD',
				payment_method: 'VISA',
				payment_gateway_response: { bank_error_code: '51', bank_error_message: 'Insufficient funds' },
				txn_detail: { gateway: 'JUSPAY' },
			};
			refund_model.find.mockResolvedValue([]);
			axios.get.mockResolvedValue({ data: statusResponse });

			const res = await client.statusCheck(reqId, { trans_id: 'T123' }, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('AUTHORIZATION_FAILED');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('51');
			expect(res.data.failure_message).toBe('Insufficient funds');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it("maps AUTHENTICATION_FAILED to step '3DS'", async () => {
			const statusResponse = {
				id: 'T123',
				order_id: 'O123',
				status: 'AUTHENTICATION_FAILED',
				payment_gateway_response: {},
				error_code: 'AUTHENTICATION_FAILED',
				error_message: '3DS authentication failed',
				txn_detail: { gateway: 'JUSPAY' },
			};
			refund_model.find.mockResolvedValue([]);
			axios.get.mockResolvedValue({ data: statusResponse });

			const res = await client.statusCheck(reqId, { trans_id: 'T123' }, credential);

			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_message).toBe('3DS authentication failed');
			expect(res.data.failure_step).toBe('3DS');
		});

		it('maps user-aborted payments to USER source', async () => {
			const statusResponse = {
				id: 'T123',
				order_id: 'O123',
				status: 'JUSPAY_DECLINED',
				payment_gateway_response: {},
				error_message: 'Payment cancelled by customer',
				txn_detail: { gateway: 'JUSPAY' },
			};
			refund_model.find.mockResolvedValue([]);
			axios.get.mockResolvedValue({ data: statusResponse });

			const res = await client.statusCheck(reqId, { trans_id: 'T123' }, credential);

			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_message).toBe('Payment cancelled by customer');
		});

		it('does not emit failure fields on successful status', async () => {
			const statusResponse = {
				id: 'T123',
				order_id: 'O123',
				status: 'CHARGED',
				payment_gateway_response: { epg_txn_id: 'E1' },
				txn_detail: { gateway: 'JUSPAY' },
			};
			refund_model.find.mockResolvedValue([]);
			axios.get.mockResolvedValue({ data: statusResponse });

			const res = await client.statusCheck(reqId, { trans_id: 'T123' }, credential);

			expect(res.data.status_code).toBe('CHARGED');
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
		});
	});

	describe('getFinalRefundStatus', () => {
		it('should return correct aggregate status', () => {
			expect(client.getFinalRefundStatus([], 'DEF')).toBe('DEF');
			expect(client.getFinalRefundStatus([{ status: 'PENDING' }], 'DEF')).toBe('REFUND_PENDING');
			expect(client.getFinalRefundStatus([{ status: 'FAILURE' }], 'DEF')).toBe('REFUND_FAILED');
			expect(client.getFinalRefundStatus([{ status: 'SUCCESS' }], 'DEF')).toBe('REFUNDED');
		});
	});

	describe('parseRewardDetails', () => {
		it('returns an empty voucher_info when the new schema sends voucher_info: null', () => {
			const parsed = client.parseRewardDetails(
				'{"redemption_id":"yuqAI4","points_redeemed":"10000","voucher_info":null}'
			);
			expect(parsed).toEqual({ redemption_id: 'yuqAI4', points_redeemed: '10000', voucher_info: [] });
		});

		it('keeps new-schema vouchers and drops entries with no value', () => {
			const parsed = client.parseRewardDetails({
				redemption_id: 'R1',
				voucher_info: [
					{ voucher_value: 500, voucher_code: 'ABC123', bank_name: 'HDFC' },
					{ voucher_value: null, voucher_code: null },
					null,
				],
			});
			expect(parsed.voucher_info).toEqual([
				{
					voucher_value: 500,
					voucher_code: 'ABC123',
					voucher_redemption_id: null,
					bank_name: 'HDFC',
					bank_code: null,
				},
			]);
		});

		it('lifts old flat-schema voucher fields into voucher_info', () => {
			const parsed = client.parseRewardDetails(
				'{"redemption_id":"R2","points_redeemed":"200","voucher_value":"200","voucher_code":"V9","voucher_redemption_id":"VR9","bank_name":"AXIS","bank_code":"UTIB"}'
			);
			expect(parsed).toEqual({
				redemption_id: 'R2',
				points_redeemed: '200',
				voucher_info: [
					{
						voucher_value: '200',
						voucher_code: 'V9',
						voucher_redemption_id: 'VR9',
						bank_name: 'AXIS',
						bank_code: 'UTIB',
					},
				],
			});
		});

		it('returns an empty voucher_info for an old flat schema without voucher fields', () => {
			expect(client.parseRewardDetails('{"redemption_id":"R3","points_redeemed":"50"}').voucher_info).toEqual([]);
		});

		it('returns null for missing or unparseable input', () => {
			expect(client.parseRewardDetails(undefined)).toBeNull();
			expect(client.parseRewardDetails('{not json')).toBeNull();
			expect(client.parseRewardDetails('"text"')).toBeNull();
		});
	});

	describe('webhook', () => {
		it('should map payment_succeeded to CAPTURED', async () => {
			const webhookData = {
				event_name: 'payment_succeeded',
				content: { order: { status: 'SUCCESS', order_id: 'T123', id: 'T123', amount: 500, txn_id: 'TX1' } },
			};
			Order.findOneAndUpdate.mockResolvedValue({ status: 'CAPTURED' });

			const res = await client.webhook(webhookData);

			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ trans_id: 'T123' },
				{ status: 'CAPTURED', acquirer_transaction_id: 'T123' },
				{ new: true, lean: true }
			);
			expect(res.success).toBe(true);
			expect(res.status_code).toBe('CAPTURED');
		});

		it('should handle webhook errors', async () => {
			Order.findOneAndUpdate.mockRejectedValue(new Error('DBERR'));
			const res = await client.webhook({});

			expect(res.success).toBe(false);
			expect(res.message).toBe('DBERR');
		});

		it('adds failure_reason to the order update on payment_failed', async () => {
			const webhookData = {
				event_name: 'payment_failed',
				content: {
					order: {
						status: 'AUTHORIZATION_FAILED',
						order_id: 'T123',
						id: 'A1',
						amount: 500,
						txn_id: 'TX1',
						bank_error_code: '51',
						bank_error_message: 'Insufficient funds',
					},
				},
			};
			Order.findOneAndUpdate.mockResolvedValue({ status: 'FAIL' });

			const res = await client.webhook(webhookData);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('FAIL');
			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ trans_id: 'T123' },
				expect.objectContaining({
					status: 'FAIL',
					acquirer_transaction_id: 'A1',
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '51',
						message: 'Insufficient funds',
						step: 'AUTHORIZATION',
					}),
				}),
				{ new: true, lean: true }
			);
		});

		it('maps payment_cancelled to a USER failure_reason', async () => {
			const webhookData = {
				event_name: 'payment_cancelled',
				content: { order: { status: 'CANCELLED', order_id: 'T123', id: 'A2', amount: 500, txn_id: 'TX2' } },
			};
			Order.findOneAndUpdate.mockResolvedValue({ status: 'CANCELLED' });

			const res = await client.webhook(webhookData);

			expect(res.status_code).toBe('CANCELLED');
			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ trans_id: 'T123' },
				expect.objectContaining({
					status: 'CANCELLED',
					failure_reason: expect.objectContaining({ source: 'USER' }),
				}),
				{ new: true, lean: true }
			);
		});

		it('does not add failure_reason on success events', async () => {
			const webhookData = {
				event_name: 'payment_succeeded',
				content: { order: { status: 'CHARGED', order_id: 'T123', id: 'A3', amount: 500, txn_id: 'TX3' } },
			};
			Order.findOneAndUpdate.mockResolvedValue({ status: 'CAPTURED' });

			await client.webhook(webhookData);

			const updateArg = Order.findOneAndUpdate.mock.calls[0][1];
			expect(updateArg.failure_reason).toBeUndefined();
		});
	});
});
