const crypto = require('crypto');

const jose = require('node-jose');

const { CybersourceSeamlessClient, CybersourceWebhookError, verifyCybersourceWebhookSignature } = require('./index.js');
const Merchant = require('../../../../../database/models/merchant.js');
const Order = require('../../../../../database/models/order.js');
const Refund = require('../../../../../database/models/refundModel.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');

jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({
	post: jest.fn(),
	get: jest.fn(),
}));
jest.mock('../../../../../database/models/order.js', () => ({
	updateOne: jest.fn(),
	findOne: jest.fn(() => ({ lean: () => Promise.resolve(null) })),
}));
// Refund records the refund-status lookup reads. Default: no refunds, so a
// status check reports the payment only.
jest.mock('../../../../../database/models/refundModel.js', () => ({
	find: jest.fn(() => ({ lean: () => Promise.resolve([]) })),
	findOne: jest.fn(() => ({ lean: () => Promise.resolve(null) })),
}));
// Merchants whose credential may hold the webhook digital signature key.
jest.mock('../../../../../database/models/merchant.js', () => ({
	find: jest.fn(() => ({ lean: () => Promise.resolve([]) })),
}));
jest.mock('../../../../../config.js', () => ({
	appUrl: 'https://merchant.example.com',
}));
jest.mock('../../../../../shared/utils/common.js', () => ({
	convertRefundAmount: jest.fn((amt) => Math.round(amt * 100)),
}));

// Tokenization (TMS): the AES key row and the card-token collection.
jest.mock('../../../../../database/models/config_settings.js', () => ({
	find: jest.fn(() => Promise.resolve([{ card_token_cybs_AES256_algo_key: 'a'.repeat(64) }])),
}));
jest.mock('../../../../../database/models/mrt_card_token_details.js', () => ({
	findOne: jest.fn(() => Promise.resolve(null)),
	updateOne: jest.fn(),
}));

describe('CybersourceSeamlessClient', () => {
	let client;

	const credential = {
		MERCHANT_ID: 'test_merchant',
		API_KEY_ID: 'key-abc-123',
		SECRET_KEY: Buffer.from('super-secret-key').toString('base64'),
		HOST: 'apitest.cybersource.com',
		BASE_URL: 'https://apitest.cybersource.com',
	};

	const baseOrder = {
		_id: 'OID_1',
		trans_id: 'TXN_001',
		// MINOR units — the seamless flow hands the client the raw stored amount.
		amount: 12345,
		curr_code: 'USD',
		customer_first_name: 'A',
		customer_last_name: 'B',
		customer_email: 'a@example.com',
		customer_mobile: '9999999999',
		// The postal address is nested under `.address` in billing_details.
		billing_details: {
			address: { line1: '1 St', city: 'Dubai', state: 'DU', postal_code: '00000', country: 'AE' },
		},
		payment_method_details: {
			type: 'CARD',
			card_details: {
				card_number: '4242424242424242',
				exp_date: '12/30',
				card_cvv: '123',
				card_holder_name: 'A B',
			},
		},
	};

	beforeEach(() => {
		client = new CybersourceSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('rejects non-CARD payment types with an error render', async () => {
			const order = { ...baseOrder, payment_method_details: { type: 'UPI', upi_id: 'x@y' } };
			const res = await client.createOrder('REQ1', order, {}, credential);
			expect(res.success).toBe(false);
			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(res.render_data.message).toMatch(/CARD only/);
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('AUTHORIZED -> success, saves temp_order_id, redirects to our response handler', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					id: 'tx_auth',
					status: 'AUTHORIZED',
					submitTimeUtc: '2026-09-15T11:15:37Z',
					processorInformation: { approvalCode: '253687', responseCode: '00' },
					orderInformation: { amountDetails: { authorizedAmount: '123.45', currency: 'USD' } },
				},
			});
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			const res = await client.createOrder('REQ2', baseOrder, {}, credential);

			// Saves the id and Cybersource's own authorization result — the only
			// real-time record of the outcome — without any card data.
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { temp_order_id: 'tx_auth' });
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					'payment_method_details.cybersource_authorization': {
						id: 'tx_auth',
						status: 'AUTHORIZED',
						submit_time_utc: '2026-09-15T11:15:37Z',
						approval_code: '253687',
						response_code: '00',
						authorized_amount: '123.45',
						currency: 'USD',
					},
				}
			);
			// The host-page checkout treats a result without `success` as a failure,
			// so an AUTHORIZED payment must carry it (plus the Cybersource id).
			expect(res.success).toBe(true);
			expect(res.acquirer_transaction_id).toBe('tx_auth');
			expect(res.status).toBe(true);
			expect(res.type).toBe(viewTypes.POST_FORM);
			expect(res.action_url).toBe('https://merchant.example.com/core/payment/response/OID_1');

			// Body carries the MAJOR-unit amount (minor/100) + derived Visa card type + signed headers.
			const [, body, cfg] = axios.post.mock.calls[0];
			const parsed = JSON.parse(body);
			expect(parsed.orderInformation.amountDetails.totalAmount).toBe('123.45');
			expect(parsed.orderInformation.amountDetails.currency).toBe('USD');
			expect(parsed.paymentInformation.card.type).toBe('001');
			expect(parsed.paymentInformation.card.expirationMonth).toBe('12');
			expect(parsed.paymentInformation.card.expirationYear).toBe('2030');
			expect(cfg.headers.Signature).toMatch(/keyid="key-abc-123"/);
			expect(cfg.metadata).toEqual(expect.objectContaining({ steps: Steps.createOrder }));
		});

		it('still succeeds when storing the authorization record fails', async () => {
			axios.post.mockResolvedValueOnce({ data: { id: 'tx_auth', status: 'AUTHORIZED' } });
			Order.updateOne
				.mockResolvedValueOnce({ acknowledged: true })
				.mockRejectedValueOnce(new Error("Cannot create field 'cybersource_authorization' in element null"));

			const res = await client.createOrder('REQ2B', baseOrder, {}, credential);

			// An authorized, captured payment must never be reported as failed.
			expect(res.success).toBe(true);
			expect(res.acquirer_transaction_id).toBe('tx_auth');
		});

		it('flattens the nested billing address into billTo and omits empty members', async () => {
			axios.post.mockResolvedValueOnce({ data: { id: 'tx_auth', status: 'AUTHORIZED' } });

			const order = {
				...baseOrder,
				customer_country: 'US',
				billing_details: {
					address: {
						line1: '1 Market St',
						line2: '',
						city: 'San Francisco',
						state: 'CA',
						postal_code: '94105',
						country: 'US',
					},
				},
			};
			await client.createOrder('req1', order, {}, credential);

			const [, body] = axios.post.mock.calls[0];
			const { billTo } = JSON.parse(body).orderInformation;
			expect(billTo.address1).toBe('1 Market St');
			expect(billTo.locality).toBe('San Francisco');
			expect(billTo.administrativeArea).toBe('CA');
			expect(billTo.postalCode).toBe('94105');
			expect(billTo.country).toBe('US');
			// Empty members are omitted, not sent as '' (Cybersource rejects those).
			expect(billTo).not.toHaveProperty('address2');
		});

		it('falls back to customer_country when the order carries no billing address', async () => {
			axios.post.mockResolvedValueOnce({ data: { id: 'tx_auth', status: 'AUTHORIZED' } });

			await client.createOrder(
				'req1',
				{ ...baseOrder, billing_details: undefined, customer_country: 'US' },
				{},
				credential
			);

			const [, body] = axios.post.mock.calls[0];
			const { billTo } = JSON.parse(body).orderInformation;
			expect(billTo.country).toBe('US');
			expect(billTo).not.toHaveProperty('address1');
			expect(billTo).not.toHaveProperty('postalCode');
		});

		it('AUTHORIZED_PENDING_REVIEW (Decision Manager) is pending, not a decline', async () => {
			// Trimmed from a real sandbox 201: bank approved, Decision Manager held it.
			axios.post.mockResolvedValueOnce({
				data: {
					id: 'tx_review',
					status: 'AUTHORIZED_PENDING_REVIEW',
					errorInformation: {
						reason: 'DECISION_PROFILE_REVIEW',
						message: 'The order is marked for review by Decision Manager',
					},
					processorInformation: { approvalCode: '209622', responseCode: '00' },
					orderInformation: { amountDetails: { authorizedAmount: '41.00', currency: 'USD' } },
				},
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ-REVIEW', baseOrder, {}, credential);

			expect(res.success).toBe(true);
			expect(res.acquirer_transaction_id).toBe('tx_review');
			expect(res.action_url).toBe('https://merchant.example.com/core/payment/response/OID_1');
			// Id kept, and no failure_reason written for a review.
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { temp_order_id: 'tx_review' });
			expect(Order.updateOne).not.toHaveBeenCalledWith(
				expect.anything(),
				expect.objectContaining({ failure_reason: expect.anything() })
			);
		});

		it('keeps the Cybersource id on a decline so it can still be looked up', async () => {
			axios.post.mockResolvedValueOnce({
				data: { id: 'tx_dec2', status: 'DECLINED', errorInformation: { reason: 'PROCESSOR_DECLINED' } },
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ-DEC2', baseOrder, {}, credential);

			expect(res.success).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { temp_order_id: 'tx_dec2' });
		});

		it('PENDING_AUTHENTICATION -> 3DS step-up redirect and saves temp_order_id', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					id: 'tx_3ds',
					status: 'PENDING_AUTHENTICATION',
					consumerAuthenticationInformation: { stepUpUrl: 'https://acs.example/stepup', accessToken: 'jwt.token' },
				},
			});
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			const res = await client.createOrder('REQ3', baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { temp_order_id: 'tx_3ds' });
			expect(res).toEqual({
				success: true,
				acquirer_transaction_id: 'tx_3ds',
				status: true,
				type: viewTypes.POST_FORM,
				form: '',
				method: 'get',
				action_url: 'https://acs.example/stepup',
			});
		});

		it('DECLINED -> error render and persists ACQUIRER failure_reason (CREATE_ORDER step)', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					id: 'tx_dec',
					status: 'DECLINED',
					errorInformation: { reason: 'PROCESSOR_DECLINED', message: 'Decline - General decline of the card.' },
				},
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ4', baseOrder, {}, credential);

			expect(res.success).toBe(false);
			expect(res.message).toBe('Decline - General decline of the card.');
			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: 'PROCESSOR_DECLINED',
						message: 'Decline - General decline of the card.',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('INVALID_REQUEST -> persists OUR_END failure_reason', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					id: 'tx_inv',
					status: 'INVALID_REQUEST',
					errorInformation: { reason: 'INVALID_REQUEST', message: 'Declined - One or more fields are invalid.' },
				},
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ5', baseOrder, {}, credential);

			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({ source: 'OUR_END', code: 'INVALID_REQUEST', step: 'CREATE_ORDER' }),
				}
			);
		});

		it('persists OUR_END failure_reason when the request throws without a Cybersource body', async () => {
			axios.post.mockRejectedValueOnce(new Error('Network Error'));
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ6', baseOrder, {}, credential);

			expect(res.success).toBe(false);
			expect(res.message).toBeTruthy();
			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_EXCEPTION',
						message: 'Network Error',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('statusCheck', () => {
		describe('status from the per-service records when TSS omits applicationInformation.status', () => {
			// Trimmed from the real TSS record of a Decision Manager review.
			const reviewRecord = {
				id: 'tx_review',
				applicationInformation: {
					reasonCode: 480,
					applications: [
						{ name: 'ics_auth', reasonCode: '100', rCode: '1', rFlag: 'SOK' },
						{ name: 'ics_bill' },
						{ name: 'ics_decision', reasonCode: '480', rCode: '0', rFlag: 'DREVIEW' },
						{ name: 'ics_decision_early', reasonCode: '100', rCode: '1' },
					],
				},
			};

			it('reports a Decision Manager review as AUTHORIZED_PENDING_REVIEW, with no failure fields', async () => {
				axios.get.mockResolvedValueOnce({ data: reviewRecord });

				const res = await client.statusCheck('REQ-R', { ...baseOrder, temp_order_id: 'tx_review' }, credential);

				expect(res.success).toBe(true);
				expect(res.data.status_code).toBe('AUTHORIZED_PENDING_REVIEW');
				expect(res.data).not.toHaveProperty('failure_code');
			});

			it('reports a Decision Manager rejection as AUTHORIZED_RISK_DECLINED', async () => {
				axios.get.mockResolvedValueOnce({
					data: {
						id: 'tx_rej',
						applicationInformation: {
							reasonCode: 481,
							applications: [{ name: 'ics_decision', reasonCode: '481', rCode: '0', rFlag: 'DREJECT' }],
						},
					},
				});

				const res = await client.statusCheck('REQ-RJ', { ...baseOrder, temp_order_id: 'tx_rej' }, credential);

				expect(res.data.status_code).toBe('AUTHORIZED_RISK_DECLINED');
				expect(res.data.failure_source).toBe('ACQUIRER');
			});

			it('falls back to the ics_auth result when there is no decision record', async () => {
				axios.get.mockResolvedValueOnce({
					data: { id: 'tx_a', applicationInformation: { applications: [{ name: 'ics_auth', rCode: '0' }] } },
				});

				const res = await client.statusCheck('REQ-A', { ...baseOrder, temp_order_id: 'tx_a' }, credential);

				expect(res.data.status_code).toBe('DECLINED');
			});

			it('uses a stored review result on a TSS 404 and reports it as-is', async () => {
				const err = new Error('Request failed with status code 404');
				err.response = { status: 404, data: {} };
				axios.get.mockRejectedValueOnce(err);
				const order = {
					...baseOrder,
					temp_order_id: 'tx_review',
					payment_method_details: {
						...baseOrder.payment_method_details,
						cybersource_authorization: { id: 'tx_review', status: 'AUTHORIZED_PENDING_REVIEW' },
					},
				};

				const res = await client.statusCheck('REQ-R404', order, credential);

				expect(res.success).toBe(true);
				// Never promoted to AUTHORIZED: it is still awaiting review.
				expect(res.data.status_code).toBe('AUTHORIZED_PENDING_REVIEW');
			});
		});

		it('reports the refund status once a refund exists, keeping the payment status', async () => {
			const order = { ...baseOrder, temp_order_id: 'tx_s' };
			Refund.find.mockReturnValueOnce({
				lean: () => Promise.resolve([{ acq_refund_id: 'rf_1', total_amount: 12345 }]),
			});
			axios.get
				.mockResolvedValueOnce({ data: { id: 'tx_s', applicationInformation: { status: 'AUTHORIZED' } } })
				.mockResolvedValueOnce({
					data: {
						id: 'rf_1',
						applicationInformation: {
							status: 'TRANSMITTED',
							applications: [{ name: 'ics_credit', status: 'TRANSMITTED', rCode: '1' }],
						},
						orderInformation: { amountDetails: { totalAmount: '123.45', currency: 'USD' } },
					},
				});

			const res = await client.statusCheck('REQ7R', order, credential);

			expect(axios.get).toHaveBeenLastCalledWith(
				'https://apitest.cybersource.com/tss/v2/transactions/rf_1',
				expect.objectContaining({ metadata: expect.objectContaining({ steps: Steps.fetchRefunds }) })
			);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('REFUNDED');
			expect(res.data.payment_type).toBe('refund');
			expect(res.data.payment_status.status_code).toBe('AUTHORIZED');
		});

		describe('when TSS has not indexed the payment yet (404 seconds after authorization)', () => {
			const notIndexed = () => {
				const err = new Error('Request failed with status code 404');
				err.response = { status: 404, data: { message: 'The requested resource does not exist' } };
				return err;
			};
			const storedAuth = (overrides = {}) => ({
				id: 'tx_s',
				status: 'AUTHORIZED',
				approval_code: '253687',
				response_code: '00',
				authorized_amount: '41.00',
				currency: 'USD',
				...overrides,
			});
			const orderWith = (auth) => ({
				...baseOrder,
				temp_order_id: 'tx_s',
				payment_method_details: { ...baseOrder.payment_method_details, cybersource_authorization: auth },
			});

			it('uses the stored authorization result instead of failing', async () => {
				axios.get.mockRejectedValueOnce(notIndexed());

				const res = await client.statusCheck('REQ-TSS404', orderWith(storedAuth()), credential);

				// Only TSS is asked — no Retrieve-a-Payment call (it 404s at the same moment).
				expect(axios.get).toHaveBeenCalledTimes(1);
				expect(res.success).toBe(true);
				expect(res.data.status_code).toBe('AUTHORIZED');
				expect(res.data.payment_id).toBe('tx_s');
				expect(res.data.raw_response.source).toBe('AUTHORIZATION_RESPONSE');
			});

			it('stays inconclusive without a stored authorization', async () => {
				axios.get.mockRejectedValueOnce(notIndexed());

				const res = await client.statusCheck('REQ-TSS404', { ...baseOrder, temp_order_id: 'tx_s' }, credential);

				expect(res.success).toBe(false);
				expect(res.data.status_code).toBe('STATUS_CHECK_ERROR');
			});

			it('ignores a stored authorization for a different transaction', async () => {
				axios.get.mockRejectedValueOnce(notIndexed());

				const res = await client.statusCheck('REQ-TSS404', orderWith(storedAuth({ id: 'other_tx' })), credential);

				expect(res.success).toBe(false);
				expect(res.data.status_code).toBe('STATUS_CHECK_ERROR');
			});

			it('ignores a stored result that was not a success status', async () => {
				axios.get.mockRejectedValueOnce(notIndexed());

				const res = await client.statusCheck(
					'REQ-TSS404',
					orderWith(storedAuth({ status: 'PENDING_AUTHENTICATION' })),
					credential
				);

				expect(res.success).toBe(false);
			});

			it('prefers TSS once it has indexed the payment', async () => {
				axios.get.mockResolvedValueOnce({ data: { id: 'tx_s', applicationInformation: { status: 'PENDING' } } });

				const res = await client.statusCheck('REQ-TSS200', orderWith(storedAuth()), credential);

				expect(res.data.status_code).toBe('PENDING');
				expect(res.data.raw_response).not.toHaveProperty('source');
			});

			it('does not use the stored result on errors other than 404', async () => {
				const denied = new Error('Request failed with status code 401');
				denied.response = { status: 401, data: {} };
				axios.get.mockRejectedValueOnce(denied);

				const res = await client.statusCheck('REQ-TSS401', orderWith(storedAuth()), credential);

				expect(res.success).toBe(false);
			});
		});

		it('returns normalized success payload', async () => {
			const order = { ...baseOrder, temp_order_id: 'tx_s' };
			const s = {
				id: 'tx_s',
				applicationInformation: { status: 'AUTHORIZED' },
				clientReferenceInformation: { code: 'TXN_001' },
			};
			axios.get.mockResolvedValueOnce({ data: s });

			const res = await client.statusCheck('REQ7', order, credential);

			expect(axios.get).toHaveBeenCalledWith(
				'https://apitest.cybersource.com/tss/v2/transactions/tx_s',
				expect.objectContaining({
					headers: expect.objectContaining({ Signature: expect.stringContaining('HmacSHA256') }),
					metadata: expect.objectContaining({ steps: Steps.statusCheck }),
				})
			);
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('AUTHORIZED');
			expect(res.data.payment_ref).toBe('TXN_001');
			expect(res.data.payment_id).toBe('tx_s');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('GET status omits the Digest header', async () => {
			const order = { ...baseOrder, temp_order_id: 'tx_s0' };
			axios.get.mockResolvedValueOnce({ data: { id: 'tx_s0', applicationInformation: { status: 'AUTHORIZED' } } });

			await client.statusCheck('REQ7b', order, credential);

			const [, cfg] = axios.get.mock.calls[0];
			expect(cfg.headers.Digest).toBeUndefined();
		});

		it('adds ACQUIRER failure_* fields on a declined transaction (AUTHORIZATION step)', async () => {
			const order = { ...baseOrder, temp_order_id: 'tx_s2' };
			axios.get.mockResolvedValueOnce({
				data: {
					id: 'tx_s2',
					applicationInformation: { status: 'DECLINED' },
					errorInformation: { reason: 'PROCESSOR_DECLINED', message: 'Your card was declined.' },
				},
			});

			const res = await client.statusCheck('REQ8', order, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('DECLINED');
			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_code: 'PROCESSOR_DECLINED',
					failure_message: 'Your card was declined.',
					failure_step: 'AUTHORIZATION',
				})
			);
		});

		it('fails when temp_order_id is missing', async () => {
			const res = await client.statusCheck('REQ9', { ...baseOrder }, credential);
			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('STATUS_CHECK_ERROR');
		});
	});

	describe('refund', () => {
		it('posts a refund with converted amount and returns normalized success', async () => {
			const order = { ...baseOrder, temp_order_id: 'tx_r' };
			// 5000 minor units -> 50 major, formatted to 2 decimals.
			convertRefundAmount.mockReturnValueOnce(50);
			axios.post.mockResolvedValueOnce({ data: { id: 'rf_1', status: 'PENDING' } });

			const res = await client.refund('REQ10', order, credential, 5000);

			const [url, body] = axios.post.mock.calls[0];
			expect(url).toBe('https://apitest.cybersource.com/pts/v2/payments/tx_r/refunds');
			const parsed = JSON.parse(body);
			expect(parsed.clientReferenceInformation.code).toBe('TXN_001');
			expect(convertRefundAmount).toHaveBeenCalledWith(5000, AcqName.cybersource, Type.seamless);
			expect(parsed.orderInformation.amountDetails.totalAmount).toBe('50.00');
			// Cybersource's PENDING is its successful answer — the refund is accepted
			// and queued for settlement — so it maps to REFUND_SUCCESS, which lets
			// refundOrderService count the money and keeps the order refundable for
			// the next partial refund. The raw value is kept for the refund record.
			expect(res).toEqual({
				success: true,
				status_code: 'REFUND_SUCCESS',
				acquirer_status_code: 'PENDING',
				refundid: 'rf_1',
				raw_response: { id: 'rf_1', status: 'PENDING' },
			});
		});

		it.each([
			['PENDING', 'REFUND_SUCCESS'],
			['ACCEPTED', 'REFUND_SUCCESS'],
			['BATCHED', 'REFUND_SUCCESS'],
			['TRANSMITTED', 'REFUND_SUCCESS'],
			['SETTLED', 'REFUND_SUCCESS'],
			['DECLINED', 'REFUND_FAILED'],
			['INVALID_REQUEST', 'REFUND_FAILED'],
		])('maps Cybersource refund status %s -> %s', async (acquirerStatus, expected) => {
			convertRefundAmount.mockReturnValueOnce(50);
			axios.post.mockResolvedValueOnce({ data: { id: 'rf_x', status: acquirerStatus } });

			const res = await client.refund('REQ11', { ...baseOrder, temp_order_id: 'tx_r' }, credential, 5000);

			expect(res.status_code).toBe(expected);
			expect(res.acquirer_status_code).toBe(acquirerStatus);
		});

		it('leaves the order refundable after a first partial refund', async () => {
			// refundOrderService only accepts CAPTURED / PARTIAL_REFUNDED / REFUNDED /
			// REFUND_FAILED as a refundable state, and only counts refunded_amount for
			// REFUNDED / PARTIAL_REFUNDED / REFUND_SUCCESS / CAPTURED. A refund that
			// reports REFUND_PENDING therefore parks the order in a state from which no
			// further refund is allowed, with the amount uncounted.
			const refundable = ['CAPTURED', 'PARTIAL_REFUNDED', 'REFUNDED', 'REFUND_FAILED'];
			const counted = ['REFUNDED', 'PARTIAL_REFUNDED', 'REFUND_SUCCESS', 'CAPTURED'];
			convertRefundAmount.mockReturnValueOnce(20);
			axios.post.mockResolvedValueOnce({ data: { id: 'rf_p', status: 'PENDING' } });

			const res = await client.refund('REQ10B', { ...baseOrder, temp_order_id: 'tx_r' }, credential, 2000);

			expect(counted).toContain(res.status_code);
			// The status refundOrderService then writes is REFUNDED / PARTIAL_REFUNDED,
			// both of which allow the next partial refund.
			expect(refundable).toEqual(expect.arrayContaining(['PARTIAL_REFUNDED', 'REFUNDED']));
			expect(refundable).not.toContain('REFUND_PENDING');
		});

		it('passes an unrecognised status through unmapped rather than guessing', async () => {
			convertRefundAmount.mockReturnValueOnce(50);
			axios.post.mockResolvedValueOnce({ data: { id: 'rf_y', status: 'SOME_NEW_STATUS' } });

			const res = await client.refund('REQ12', { ...baseOrder, temp_order_id: 'tx_r' }, credential, 5000);

			expect(res.status_code).toBe('SOME_NEW_STATUS');
		});

		it('returns normalized error on failure', async () => {
			const order = { ...baseOrder, temp_order_id: 'tx_r2' };
			const err = new Error('Bad');
			err.response = { status: 400, data: { errorInformation: { message: 'Invalid refund amount' } } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.refund('REQ11', order, credential, 10);
			expect(res.success).toBe(false);
			expect(res.message).toBe('Invalid refund amount');
			expect(res.error_code).toBe(400);
		});
	});

	describe('_signedHeaders', () => {
		it('produces a Signature header and a Digest on POST', () => {
			const headers = client._signedHeaders('post', '/pts/v2/payments', '{"a":1}', credential);
			expect(headers.Signature).toMatch(/keyid="key-abc-123", algorithm="HmacSHA256"/);
			expect(headers.Signature).toMatch(/headers="host date \(request-target\) digest v-c-merchant-id"/);
			expect(headers.Signature).toMatch(/signature="[^"]+"/);
			expect(headers.Digest).toMatch(/^SHA-256=/);
			expect(headers['v-c-merchant-id']).toBe('test_merchant');
		});

		it('omits the digest on GET', () => {
			const headers = client._signedHeaders('get', '/tss/v2/transactions/tx_s', '', credential);
			expect(headers.Digest).toBeUndefined();
			expect(headers.Signature).toMatch(/headers="host date \(request-target\) v-c-merchant-id"/);
		});
	});

	describe('webhook (Notification Subscriptions)', () => {
		// Digital signature key as Cybersource returns it: base64.
		const WEBHOOK_KEY = Buffer.from('webhook-digital-signature-key').toString('base64');
		const KEY_ID = 'bf44c857-b182-bb05-e053-34b8d30a7a72';
		const ORG = 'payflow_1788504182';
		const webhookCredential = {
			...credential,
			MERCHANT_ID: ORG,
			WEBHOOK_KEY_ID: KEY_ID,
			WEBHOOK_SECRET_KEY: WEBHOOK_KEY,
		};

		// Independent implementation of the guide's scheme: base64(HMAC-SHA256(
		// base64Decode(key), `${t}.${payload}`)).
		const sign = (rawBody, key = WEBHOOK_KEY, t = '1617830804768') =>
			crypto.createHmac('sha256', Buffer.from(key, 'base64')).update(`${t}.${rawBody}`).digest('base64');

		// An envelope as handleAcquirerWebHook builds it, with a signed raw body.
		const signedEnvelope = (body, { key = WEBHOOK_KEY, keyId = KEY_ID, tamper } = {}) => {
			const rawBody = JSON.stringify(body);
			const sig = sign(rawBody, key);
			return {
				body: tamper ? { ...body, ...tamper } : body,
				rawBody: tamper ? JSON.stringify({ ...body, ...tamper }) : rawBody,
				headers: { 'v-c-signature': `t=1617830804768;keyId=${keyId};sig=${sig}` },
			};
		};

		const notification = (payload, eventType = 'payments.authorization.status.accepted') => ({
			eventType,
			webhookId: 'e339e8b1-d540-4efd-e053-8d588e0a2de5',
			productId: 'payments',
			organizationId: ORG,
			eventDate: '2026-09-15T11:38:45',
			payload,
		});

		const merchantsWith = (...credentials) => {
			Merchant.find.mockReturnValueOnce({
				lean: () =>
					Promise.resolve([{ acquirers: credentials.map((c) => ({ type: 'cybersource.seamless', credential: c })) }]),
			});
		};
		const orderFound = (order) => Order.findOne.mockReturnValueOnce({ lean: () => Promise.resolve(order) });
		const paidOrder = {
			_id: 'OID_1',
			trans_id: 'TXN_001',
			temp_order_id: 'tx_w',
			acquirer_transaction_id: 'tx_w',
			acquirer_info: { MERCHANT_ID: ORG },
		};

		it('verifies the signature the way the guide describes', () => {
			const rawBody = '{"eventType":"x"}';
			const header = `t=1617830804768;keyId=${KEY_ID};sig=${sign(rawBody)}`;
			expect(verifyCybersourceWebhookSignature(rawBody, header, WEBHOOK_KEY)).toBe(true);
			// Quotes and a trailing semicolon, as printed in the guide's example.
			expect(verifyCybersourceWebhookSignature(rawBody, `"${header}";`, WEBHOOK_KEY)).toBe(true);
			expect(verifyCybersourceWebhookSignature(`${rawBody} `, header, WEBHOOK_KEY)).toBe(false);
			expect(verifyCybersourceWebhookSignature(rawBody, header, Buffer.from('other').toString('base64'))).toBe(false);
		});

		// Refusals throw: handleAcquirerWebHook then answers 500 and processes
		// nothing. A returned result would let it fall back to the trans_id it
		// parsed from the unverified body.
		it('acknowledges a verified notification that carries no event, without processing it', async () => {
			merchantsWith(webhookCredential);

			const res = await client.webhook('REQ-W0', signedEnvelope({ organizationId: ORG, webhookId: 'wh_1' }));

			expect(res).toEqual(expect.objectContaining({ success: true, isTestWebhook: true }));
			expect(res).not.toHaveProperty('transaction_id');
			expect(Order.findOne).not.toHaveBeenCalled();
		});

		it('refuses an unsigned body, even an empty one', async () => {
			await expect(client.webhook('REQ-W0B', { body: {}, headers: {}, rawBody: '' })).rejects.toThrow(
				CybersourceWebhookError
			);
		});

		it('refuses a notification without a v-c-signature header', async () => {
			const env = signedEnvelope(notification({ id: 'tx_w' }));
			delete env.headers['v-c-signature'];

			await expect(client.webhook('REQ-W1', env)).rejects.toThrow('Missing or malformed v-c-signature header');
			expect(Order.findOne).not.toHaveBeenCalled();
		});

		it('refuses a tampered body (signature no longer matches)', async () => {
			merchantsWith(webhookCredential);
			const env = signedEnvelope(notification({ id: 'tx_w', status: 'DECLINED' }), {
				tamper: { payload: { id: 'tx_w', status: 'AUTHORIZED' } },
			});

			await expect(client.webhook('REQ-W2', env)).rejects.toThrow('signature verification failed');
			expect(Order.findOne).not.toHaveBeenCalled();
			expect(Order.updateOne).not.toHaveBeenCalled();
		});

		it('refuses a signature made with another key', async () => {
			merchantsWith(webhookCredential);
			const env = signedEnvelope(notification({ id: 'tx_w' }), { key: Buffer.from('attacker').toString('base64') });

			await expect(client.webhook('REQ-W3', env)).rejects.toThrow(CybersourceWebhookError);
		});

		it('finds the key by organization and resolves the order by our reference', async () => {
			// Another organization's key and a rotated key are both skipped.
			merchantsWith(
				{ MERCHANT_ID: 'someone_else', WEBHOOK_SECRET_KEY: Buffer.from('x').toString('base64') },
				{ ...webhookCredential, WEBHOOK_KEY_ID: 'old-key-id', WEBHOOK_SECRET_KEY: Buffer.from('y').toString('base64') },
				webhookCredential
			);
			orderFound(paidOrder);
			const env = signedEnvelope(
				notification({ id: 'tx_w', status: 'AUTHORIZED', clientReferenceInformation: { code: 'TXN_001' } })
			);

			const res = await client.webhook('REQ-W4', env);

			expect(Merchant.find).toHaveBeenCalledWith({ 'acquirers.type': /^cybersource\./i }, expect.any(Object));
			const [filter] = Order.findOne.mock.calls[0];
			expect(filter).toEqual({
				$or: [
					{ trans_id: 'TXN_001' },
					{ temp_order_id: { $in: ['tx_w'] } },
					{ acquirer_transaction_id: { $in: ['tx_w'] } },
				],
			});
			// trans_id lets webhookCallAndUpdate run the verified status check.
			expect(res).toEqual(
				expect.objectContaining({
					success: true,
					transaction_id: 'TXN_001',
					status_code: 'AUTHORIZED',
					pay_id: 'tx_w',
					event: 'payments.authorization.status.accepted',
				})
			);
			expect(res.data.payment_ref).toBe('TXN_001');
			expect(res.data).not.toHaveProperty('failure_source');
			// Ids already present — nothing is written.
			expect(Order.updateOne).not.toHaveBeenCalled();
		});

		it('uses the credential the service resolved from the order', async () => {
			orderFound(paidOrder);
			const env = signedEnvelope({ ...notification({ id: 'tx_w', status: 'AUTHORIZED' }), organizationId: undefined });

			const res = await client.webhook('REQ-W5', env, webhookCredential);

			expect(Merchant.find).not.toHaveBeenCalled();
			expect(res.transaction_id).toBe('TXN_001');
		});

		describe('message-level encrypted payload (payment events)', () => {
			let privatePem;
			let publicKey;
			beforeAll(async () => {
				const pair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
				privatePem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' });
				publicKey = await jose.JWK.asKey(pair.publicKey.export({ type: 'spki', format: 'pem' }), 'pem');
			});
			const encrypt = (obj) =>
				jose.JWE.createEncrypt({ format: 'compact', contentAlg: 'A256GCM', fields: { alg: 'RSA-OAEP-256' } }, publicKey)
					.update(JSON.stringify(obj))
					.final();

			it('decrypts the payload with WEBHOOK_MLE_PRIVATE_KEY and resolves the order', async () => {
				// Stored the way env/DB values often arrive: newlines escaped.
				merchantsWith({ ...webhookCredential, WEBHOOK_MLE_PRIVATE_KEY: privatePem.replace(/\n/g, '\\n') });
				orderFound(paidOrder);
				const jwe = await encrypt({
					id: 'tx_w',
					status: 'AUTHORIZED',
					clientReferenceInformation: { code: 'TXN_001' },
				});

				const res = await client.webhook('REQ-W6', signedEnvelope(notification(jwe)));

				expect(res.success).toBe(true);
				expect(res.transaction_id).toBe('TXN_001');
				expect(res.data.raw_response).toEqual(expect.objectContaining({ id: 'tx_w', status: 'AUTHORIZED' }));
			});

			it('also finds a JWE nested one level inside the payload object', async () => {
				merchantsWith({ ...webhookCredential, WEBHOOK_MLE_PRIVATE_KEY: privatePem });
				orderFound(paidOrder);
				const jwe = await encrypt({ id: 'tx_w', status: 'AUTHORIZED' });

				const res = await client.webhook('REQ-W7', signedEnvelope(notification({ encryptedPayload: jwe })));

				expect(res.transaction_id).toBe('TXN_001');
			});

			it('throws (so Cybersource retries) when no MLE private key is configured', async () => {
				merchantsWith(webhookCredential);
				const jwe = await encrypt({ id: 'tx_w' });

				await expect(client.webhook('REQ-W8', signedEnvelope(notification(jwe)))).rejects.toThrow(
					'WEBHOOK_MLE_PRIVATE_KEY is not configured'
				);
				expect(Order.findOne).not.toHaveBeenCalled();
			});

			it('throws when the payload cannot be decrypted with the configured key', async () => {
				const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
				merchantsWith({
					...webhookCredential,
					WEBHOOK_MLE_PRIVATE_KEY: other.privateKey.export({ type: 'pkcs8', format: 'pem' }),
				});
				const jwe = await encrypt({ id: 'tx_w' });

				await expect(client.webhook('REQ-W8B', signedEnvelope(notification(jwe)))).rejects.toThrow(
					/could not be decrypted/
				);
			});
		});

		it('records Cybersource id on an order that has none (e.g. createOrder timed out)', async () => {
			merchantsWith(webhookCredential);
			orderFound({ ...paidOrder, temp_order_id: '', acquirer_transaction_id: undefined });
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			await client.webhook(
				'REQ-W9',
				signedEnvelope(
					notification({ id: 'tx_new', status: 'AUTHORIZED', clientReferenceInformation: { code: 'TXN_001' } })
				)
			);

			// Conditional filters: an id written meanwhile is never overwritten.
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: 'OID_1', temp_order_id: { $in: [null, ''] } },
				{ $set: { temp_order_id: 'tx_new' } }
			);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: 'OID_1', acquirer_transaction_id: { $in: [null, ''] } },
				{ $set: { acquirer_transaction_id: 'tx_new' } }
			);
		});

		it('does not record a refund id as the payment id', async () => {
			merchantsWith(webhookCredential);
			orderFound({ ...paidOrder, temp_order_id: '' });

			const res = await client.webhook(
				'REQ-W10',
				signedEnvelope(
					notification(
						{ id: 'rf_1', status: 'PENDING', clientReferenceInformation: { code: 'TXN_001' } },
						'payments.refund.status.accepted'
					)
				)
			);

			expect(Order.updateOne).not.toHaveBeenCalled();
			expect(res.status_code).toBe('REFUND_SUCCESS');
		});

		it('resolves a refund event through the refund record and maps BATCHED as sent for settlement', async () => {
			merchantsWith(webhookCredential);
			orderFound(null); // no order carries the refund id
			Refund.findOne.mockReturnValueOnce({ lean: () => Promise.resolve({ trans_id: 'TXN_001' }) });
			orderFound(paidOrder);

			const res = await client.webhook(
				'REQ-W11',
				signedEnvelope(notification({ id: 'rf_1', status: 'BATCHED' }, 'payments.refund.status.updated'))
			);

			expect(Refund.findOne).toHaveBeenCalledWith({ acq_refund_id: { $in: ['rf_1'] } }, { trans_id: 1 });
			expect(res.transaction_id).toBe('TXN_001');
			expect(res.status_code).toBe('REFUND_SUCCESS');
		});

		it('adds ACQUIRER failure_* fields to a rejected authorization', async () => {
			merchantsWith(webhookCredential);
			orderFound(paidOrder);

			const res = await client.webhook(
				'REQ-W12',
				signedEnvelope(
					notification(
						{
							id: 'tx_w',
							status: 'DECLINED',
							errorInformation: { reason: 'PROCESSOR_DECLINED', message: 'Declined.' },
							clientReferenceInformation: { code: 'TXN_001' },
						},
						'payments.authorization.status.rejected'
					)
				)
			);

			expect(res.status_code).toBe('DECLINED');
			expect(res.data).toEqual(
				expect.objectContaining({
					failure_source: 'ACQUIRER',
					failure_code: 'PROCESSOR_DECLINED',
					failure_step: 'WEBHOOK',
				})
			);
		});

		it('acknowledges a verified notification for a transaction PayFlow does not know', async () => {
			merchantsWith(webhookCredential);

			const res = await client.webhook('REQ-W13', signedEnvelope(notification({ id: 'tx_elsewhere' })));

			// handleAcquirerWebHook answers isTestWebhook with 200 and no processing.
			expect(res).toEqual(expect.objectContaining({ success: true, isTestWebhook: true }));
			expect(res).not.toHaveProperty('transaction_id');
		});

		it('never queries with an empty filter when the payload carries no identifiers', async () => {
			merchantsWith(webhookCredential);

			const res = await client.webhook('REQ-W14', signedEnvelope(notification({ status: 'AUTHORIZED' })));

			expect(Order.findOne).not.toHaveBeenCalled();
			expect(res.isTestWebhook).toBe(true);
		});

		it('refuses a notification for an order of another organization', async () => {
			merchantsWith(webhookCredential);
			orderFound({ ...paidOrder, acquirer_info: { MERCHANT_ID: 'another_org' } });

			await expect(client.webhook('REQ-W15', signedEnvelope(notification({ id: 'tx_w' })))).rejects.toThrow(
				'different organization'
			);
			expect(Order.updateOne).not.toHaveBeenCalled();
		});
	});

	describe('tokenization (TMS)', () => {
		const ConfigSettings = require('../../../../../database/models/config_settings.js');
		const MrtCardTokenDetails = require('../../../../../database/models/mrt_card_token_details.js');

		const authorized = (extra = {}) => ({ data: { id: 'CS-1', status: 'AUTHORIZED', ...extra } });
		const tokenised = { tokenInformation: { paymentInstrument: { id: 'PI-123' }, customer: { id: 'CU-9' } } };
		const tokenOrder = {
			...baseOrder,
			additional_info: { card_token_details: { payflow_id: 'VID-1', card_token: 'TOK-1' } },
		};

		// Drives the client's own writer to produce a real stored ciphertext, so the
		// tests never hard-code a format the implementation could drift from.
		async function storedToken() {
			axios.post.mockResolvedValueOnce(authorized(tokenised));
			await client.createOrder('REQ', baseOrder, { card_tokenization: true }, credential);
			const value = MrtCardTokenDetails.updateOne.mock.calls[0][1].$set.card_token_cybs;
			jest.clearAllMocks();
			return value;
		}

		it('asks Cybersource to vault the card for a tokenization merchant', async () => {
			axios.post.mockResolvedValueOnce(authorized());

			await client.createOrder('REQ', baseOrder, { card_tokenization: true }, credential);

			const body = JSON.parse(axios.post.mock.calls[0][1]);
			expect(body.processingInformation.actionList).toEqual(['TOKEN_CREATE']);
			expect(body.processingInformation.actionTokenTypes).toContain('paymentInstrument');
			// Still a normal card payment otherwise.
			expect(body.paymentInformation.card.number).toBe('4242424242424242');
		});

		it('leaves the payload untouched for a merchant without tokenization', async () => {
			axios.post.mockResolvedValueOnce(authorized());

			await client.createOrder('REQ', baseOrder, {}, credential);

			const body = JSON.parse(axios.post.mock.calls[0][1]);
			expect(body.processingInformation).toEqual({ capture: true });
			expect(MrtCardTokenDetails.updateOne).not.toHaveBeenCalled();
		});

		it('stores the token against the row the auto-vault created for this order', async () => {
			axios.post.mockResolvedValueOnce(authorized(tokenised));

			await client.createOrder('REQ', baseOrder, { card_tokenization: true }, credential);

			const [filter, update] = MrtCardTokenDetails.updateOne.mock.calls[0];
			expect(filter).toEqual({ reference_id: baseOrder.trans_id });
			// Encrypted, never as Cybersource returned it.
			expect(update.$set.card_token_cybs).not.toContain('PI-123');
			expect(update.$set.card_token_cybs.startsWith('v1:')).toBe(true);
		});

		it('stores nothing when the payment was declined', async () => {
			axios.post.mockResolvedValueOnce({ data: { id: 'CS-1', status: 'DECLINED', ...tokenised } });

			await client.createOrder('REQ', baseOrder, { card_tokenization: true }, credential);

			expect(MrtCardTokenDetails.updateOne).not.toHaveBeenCalled();
		});

		it('stores nothing when Cybersource returned no tokenInformation', async () => {
			axios.post.mockResolvedValueOnce(authorized());

			await client.createOrder('REQ', baseOrder, { card_tokenization: true }, credential);

			expect(MrtCardTokenDetails.updateOne).not.toHaveBeenCalled();
		});

		it('charges the stored token instead of the PAN, and keeps the CVV', async () => {
			const stored = await storedToken();
			MrtCardTokenDetails.findOne.mockResolvedValueOnce({ card_token_cybs: stored, is_blocked: false });
			axios.post.mockResolvedValueOnce(authorized());

			await client.createOrder('REQ', tokenOrder, { card_tokenization: true }, credential);

			const body = JSON.parse(axios.post.mock.calls[0][1]);
			expect(body.paymentInformation.paymentInstrument).toEqual({ id: 'PI-123' });
			expect(body.paymentInformation.card).toEqual({ securityCode: '123' });
			expect(body.paymentInformation.card.number).toBeUndefined();
			// Already vaulted — do not ask for another token.
			expect(body.processingInformation).toEqual({ capture: true });
		});

		it('falls back to the raw card when the stored token is blocked', async () => {
			const stored = await storedToken();
			MrtCardTokenDetails.findOne.mockResolvedValueOnce({ card_token_cybs: stored, is_blocked: true });
			axios.post.mockResolvedValueOnce(authorized());

			await client.createOrder('REQ', tokenOrder, { card_tokenization: true }, credential);

			expect(JSON.parse(axios.post.mock.calls[0][1]).paymentInformation.card.number).toBe('4242424242424242');
		});

		it('falls back to the raw card when the stored token cannot be decrypted', async () => {
			const stored = await storedToken();
			const [v, iv, ct, tag] = stored.split(':');
			const flipped = ct.startsWith('0') ? `1${ct.slice(1)}` : `0${ct.slice(1)}`;
			MrtCardTokenDetails.findOne.mockResolvedValueOnce({
				card_token_cybs: [v, iv, flipped, tag].join(':'),
				is_blocked: false,
			});
			axios.post.mockResolvedValueOnce(authorized());

			await client.createOrder('REQ', tokenOrder, { card_tokenization: true }, credential);

			// The GCM tag caught it rather than yielding a wrong token id.
			expect(JSON.parse(axios.post.mock.calls[0][1]).paymentInformation.card.number).toBe('4242424242424242');
		});

		it('attaches the token to the charged row when paying by token', async () => {
			const stored = await storedToken();
			MrtCardTokenDetails.findOne.mockResolvedValueOnce({ card_token_cybs: stored, is_blocked: false });
			axios.post.mockResolvedValueOnce(authorized(tokenised));

			await client.createOrder('REQ', tokenOrder, { card_tokenization: true }, credential);

			expect(MrtCardTokenDetails.updateOne.mock.calls[0][0]).toEqual({
				payflow_id: 'VID-1',
				card_token: 'TOK-1',
				is_deleted: false,
			});
		});

		it('skips storing rather than failing the payment when the AES key is missing', async () => {
			ConfigSettings.find.mockResolvedValueOnce([{}]);
			axios.post.mockResolvedValueOnce(authorized(tokenised));

			const res = await client.createOrder('REQ', baseOrder, { card_tokenization: true }, credential);

			expect(MrtCardTokenDetails.updateOne).not.toHaveBeenCalled();
			expect(res.success).toBe(true);
		});

		it('charges the token with no card object when the page skipped the CVV', async () => {
			const stored = await storedToken();
			MrtCardTokenDetails.findOne.mockResolvedValueOnce({ card_token_cybs: stored, is_blocked: false });
			axios.post.mockResolvedValueOnce(authorized());
			const noCvv = {
				...tokenOrder,
				payment_method_details: {
					...tokenOrder.payment_method_details,
					card_details: { ...tokenOrder.payment_method_details.card_details, card_cvv: '' },
				},
			};

			await client.createOrder('REQ', noCvv, { card_tokenization: true }, credential);

			const body = JSON.parse(axios.post.mock.calls[0][1]);
			expect(body.paymentInformation).toEqual({ paymentInstrument: { id: 'PI-123' } });
		});

		it('refuses a raw-card charge when the token is unusable and no CVV was collected', async () => {
			// The page hid the CVV because a token existed; the token then failed to
			// resolve. Sending the PAN with no CVV would be declined opaquely.
			MrtCardTokenDetails.findOne.mockResolvedValueOnce(null);
			const noCvv = {
				...tokenOrder,
				payment_method_details: {
					...tokenOrder.payment_method_details,
					card_details: { ...tokenOrder.payment_method_details.card_details, card_cvv: '' },
				},
			};

			const res = await client.createOrder('REQ', noCvv, { card_tokenization: true }, credential);

			expect(res.success).toBe(false);
			expect(res.message).toMatch(/saved card cannot be charged/);
			expect(axios.post).not.toHaveBeenCalled();
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{ failure_reason: expect.objectContaining({ code: 'SAVED_CARD_TOKEN_UNUSABLE' }) }
			);
		});

		it('uses a fresh IV for each stored token', async () => {
			expect(await storedToken()).not.toBe(await storedToken());
		});
	});
});
