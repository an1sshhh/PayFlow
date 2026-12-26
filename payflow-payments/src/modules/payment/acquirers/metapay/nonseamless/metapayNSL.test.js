const { MetapayNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { Steps } = require('../../acqNames.js');

jest.mock('../../../../../shared/axios/axiosLogger.js', () => jest.fn());
jest.mock('../../../../../database/models/order.js');

describe('MetapayNonSeamlessClient (NSL)', () => {
	let client;
	const reqId = 'REQ-META-1';

	const credential = {
		URL: 'https://metapay.example.com/api/',
		API_KEY: 'API123',
		SECRET: 'S-KEY',
		EWALLET: 'EW-1',
	};

	const order = {
		_id: 'OID1',
		trans_id: 'TXN001',
		amount: 12345,
		curr_code: 'kwd',
		customer_first_name: 'John',
		customer_last_name: 'Doe',
		customer_email: 'a@b.com',
		customer_mobile: '9999999999',
		acquirer_info: {
			STATUS_URL: 'https://metapay.example.com/status',
			SECRET: 'S-KEY',
		},
		temp_order_id: 'TMP-OLD',
	};

	beforeEach(() => {
		client = new MetapayNonSeamlessClient();
		jest.clearAllMocks();
	});

	// ----------------- createOrder -----------------
	describe('createOrder', () => {
		it('redirects when token + approval_url present', async () => {
			// 1st axios: getToken
			axios.mockResolvedValueOnce({ data: { token: 'TK-1' } });
			// Order.updateOne
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true, modifiedCount: 1 });
			// 2nd axios: createOrderCustom
			axios.mockResolvedValueOnce({ data: { data: { approval_url: 'https://go.meta/approve' } } });

			const res = await client.createOrder(reqId, order, null, credential);

			// assert first axios (getToken) call
			const getTokenCall = axios.mock.calls[0][0];
			expect(getTokenCall).toEqual(
				expect.objectContaining({
					method: 'POST',
					url: 'https://metapay.example.com/api/get_payment_token',
					headers: {
						'API-KEY': 'API123',
						SECRET: 'S-KEY',
						EWALLET: 'EW-1',
					},
					metadata: expect.objectContaining({
						reqId,
						order: expect.any(Object),
						name: expect.any(String),
						type: expect.any(String),
						steps: 'getToken',
					}),
				})
			);

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { temp_order_id: 'TK-1' });

			// assert second axios (createOrderCustom)
			const createOrderCall = axios.mock.calls[1][0];
			expect(createOrderCall).toEqual(
				expect.objectContaining({
					method: 'POST',
					url: 'https://metapay.example.com/api/create_order_custom',
					headers: {
						SECRET: 'S-KEY',
						token: 'TK-1',
						'Content-Type': 'application/json',
					},
					data: expect.objectContaining({
						order_id: 'TXN001',
						amount: 12345,
						currency: 'KWD',
						name: 'John Doe',
						cust_email: 'a@b.com',
						cust_phone: '9999999999',
					}),
					metadata: expect.objectContaining({
						steps: Steps.createOrder,
					}),
				})
			);

			// response
			expect(res.success).toBe(true);
			expect(res.render_type).toBe('redirect');
			expect(res.actionUrl).toBe('https://go.meta/approve');
			expect(res.render_data.action_url).toBe('https://go.meta/approve');
		});

		it('returns error render if token missing', async () => {
			axios.mockResolvedValueOnce({ data: {} }); // getToken -> no token

			const res = await client.createOrder(reqId, order, null, credential);
			expect(res.success).toBe(false);
			expect(res.render_type).toBe('render');
			expect(res.render_data.errormsg).toMatch(/Create Order Failed/i);
		});

		it('returns error render if approval_url missing', async () => {
			axios.mockResolvedValueOnce({ data: { token: 'TK-1' } }); // getToken
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true, modifiedCount: 1 });
			axios.mockResolvedValueOnce({ data: { data: {} } }); // createOrderCustom -> no approval_url

			const res = await client.createOrder(reqId, order, null, credential);
			expect(res.success).toBe(false);
			expect(res.render_type).toBe('render');
			expect(res.render_data.errormsg).toMatch(/Create Order Failed/i);
		});

		it('handles axios failure and sets acquirer_down', async () => {
			const err = new Error('net down');
			err.isAxiosError = true;
			axios.mockRejectedValueOnce(err); // getToken fails

			const res = await client.createOrder(reqId, order, null, credential);
			expect(res.success).toBe(false);
			expect(res.acquirer_down).toBe(true); // catch sets acquirer_down: acquirerDown || true
			expect(res.render_type).toBe('render');
		});
	});

	// ----------------- statusCheck -----------------
	describe('statusCheck', () => {
		it('returns success data when transaction_status present', async () => {
			// acquireStatusCall -> axios(options)
			axios.mockResolvedValueOnce({
				data: { data: { transaction_status: 'Completed', order_id: 'ORD1', pg_order_id: 'PG1', message: 'OK' } },
			});

			const res = await client.statusCheck(reqId, { ...order, temp_order_id: 'TK-1' }, credential);

			// verify axios called with proper options
			const call = axios.mock.calls[0][0];
			expect(call).toEqual(
				expect.objectContaining({
					method: 'POST',
					url: order.acquirer_info.STATUS_URL,
					headers: {
						SECRET: 'S-KEY',
						token: 'TK-1',
						'Content-Type': 'application/json',
					},
					data: { order_id: 'TXN001' },
					metadata: expect.objectContaining({
						reqId,
						steps: Steps.statusCheck,
					}),
				})
			);

			expect(res).toEqual({
				success: true,
				data: {
					status_code: 'Completed',
					payment_ref: 'ORD1',
					payment_id: 'PG1',
					message: 'OK',
					raw_response: {
						data: { transaction_status: 'Completed', order_id: 'ORD1', pg_order_id: 'PG1', message: 'OK' },
					},
				},
			});
		});

		it('returns error render when transaction_status missing', async () => {
			axios.mockResolvedValueOnce({ data: { data: {} } });

			const res = await client.statusCheck(reqId, { ...order, temp_order_id: 'TK-1' }, credential);
			expect(res.success).toBe(false);
			expect(res.render_type).toBe('render');
			expect(res.render_data.errormsg).toMatch(/Invalid response/i);
		});

		it('handles axios error path (no response) with acquirer_down', async () => {
			const err = new Error('timeout');
			err.isAxiosError = true; // no response -> network/down
			axios.mockRejectedValueOnce(err);

			const res = await client.statusCheck(reqId, { ...order, temp_order_id: 'TK-1' }, credential);
			expect(res.success).toBe(false);
			expect(res.acquirer_down).toBe(true);
			expect(res.render_type).toBe('render');
			expect(res.render_data.errormsg).toMatch(/Status Check Failed/i);
		});
	});

	// ----------------- webhook -----------------
	describe('webhook', () => {
		it('updates order as CAPTURED when transaction_status is Completed', async () => {
			const hook = { body: { data: { transaction_status: 'Completed', order_id: 'TXN001', pg_order_id: 'PG-1' } } };
			Order.findOneAndUpdate.mockResolvedValueOnce({ trans_id: 'TXN001', status: 'CAPTURED' });

			const res = await client.webhook(hook);

			expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
				{ trans_id: 'TXN001' },
				{
					$set: {
						status: 'CAPTURED',
						acquirer_transaction_id: 'PG-1',
					},
				},
				{ new: true, lean: true }
			);

			expect(res.status).toBe(true);
			expect(res.status_code).toBe('CAPTURED');
			expect(res.transaction_id).toBe('TXN001');
			expect(res.pay_id).toBe('PG-1');
		});

		it('sets FAIL when transaction_status is failure', async () => {
			const hook = { body: { data: { transaction_status: 'failure', order_id: 'TXN001', pg_order_id: 'PG-2' } } };
			Order.findOneAndUpdate.mockResolvedValueOnce({ trans_id: 'TXN001', status: 'FAIL' });

			const res = await client.webhook(hook);
			expect(res.status).toBe(true);
			expect(res.status_code).toBe('FAIL');
		});

		it('defaults to PENDING for other statuses', async () => {
			const hook = { body: { data: { transaction_status: 'processing', order_id: 'TXN001', pg_order_id: 'PG-3' } } };
			Order.findOneAndUpdate.mockResolvedValueOnce({ trans_id: 'TXN001', status: 'PENDING' });

			const res = await client.webhook(hook);
			expect(res.status).toBe(true);
			expect(res.status_code).toBe('PENDING');
		});

		it('returns status false when order not found', async () => {
			const hook = { body: { data: { transaction_status: 'Completed', order_id: 'UNKNOWN', pg_order_id: 'PG-X' } } };
			Order.findOneAndUpdate.mockResolvedValueOnce(null);

			const res = await client.webhook(hook);
			expect(res.status).toBe(false);
			expect(res.message).toMatch(/Order not found/i);
			expect(res.status_code).toBe('CAPTURED'); // derived from Completed
		});

		it('returns invalid webhook when structure missing', async () => {
			const bad = { foo: 'bar' };
			const res = await client.webhook(bad);
			expect(res.status).toBe(false);
			expect(res.message).toMatch(/Invalid webhook data/i);
		});

		it('handles DB error', async () => {
			const hook = { body: { data: { transaction_status: 'Completed', order_id: 'TXN001', pg_order_id: 'PG-9' } } };
			Order.findOneAndUpdate.mockRejectedValueOnce(new Error('DB fail'));

			const res = await client.webhook(hook);
			expect(res.status).toBe(false);
			expect(res.message).toMatch(/Error processing Metapay webhook/i);
			expect(res.error).toBe('DB fail');
		});
	});

	// ----------------- helper: getToken -----------------
	describe('getToken', () => {
		it('calls /get_payment_token with headers and metadata', async () => {
			axios.mockResolvedValueOnce({ data: { ok: true } });
			const out = await client.getToken(reqId, order, credential);

			const call = axios.mock.calls[0][0];
			expect(call).toEqual(
				expect.objectContaining({
					method: 'POST',
					url: 'https://metapay.example.com/api/get_payment_token',
					headers: {
						'API-KEY': 'API123',
						SECRET: 'S-KEY',
						EWALLET: 'EW-1',
					},
					metadata: expect.objectContaining({
						reqId,
						steps: 'getToken',
					}),
				})
			);

			expect(out).toEqual({ ok: true });
		});
	});

	// ----------------- helper: createOrderCustom -----------------
	describe('createOrderCustom', () => {
		it('calls /create_order_custom with payload and returns data', async () => {
			axios.mockResolvedValueOnce({ data: { data: { approval_url: 'A' } } });
			const out = await client.createOrderCustom(reqId, order, credential, 'TK-2');

			const call = axios.mock.calls[0][0];
			expect(call).toEqual(
				expect.objectContaining({
					method: 'POST',
					url: 'https://metapay.example.com/api/create_order_custom',
					headers: {
						SECRET: 'S-KEY',
						token: 'TK-2',
						'Content-Type': 'application/json',
					},
					data: expect.objectContaining({
						order_id: 'TXN001',
						amount: 12345,
						currency: 'KWD',
						merchant_success_url: expect.stringContaining(`/core/payment/response/${order._id}`),
						merchant_cancel_url: expect.stringContaining(`/core/payment/response/${order._id}`),
					}),
					metadata: expect.objectContaining({
						reqId,
						steps: Steps.createOrder,
					}),
				})
			);
			expect(out).toEqual({ data: { approval_url: 'A' } });
		});
	});

	// ----------------- helper: acquireStatusCall -----------------
	describe('acquireStatusCall', () => {
		it('posts to STATUS_URL with token + SECRET', async () => {
			axios.mockResolvedValueOnce({ data: { data: { transaction_status: 'Completed' } } });
			const out = await client.acquireStatusCall(reqId, { ...order, temp_order_id: 'TMP-1' });

			const call = axios.mock.calls[0][0];
			expect(call).toEqual(
				expect.objectContaining({
					method: 'POST',
					url: 'https://metapay.example.com/status',
					headers: {
						SECRET: 'S-KEY',
						token: 'TMP-1',
						'Content-Type': 'application/json',
					},
					data: { order_id: 'TXN001' },
					metadata: expect.objectContaining({
						reqId,
						steps: Steps.statusCheck,
					}),
				})
			);
			expect(out).toEqual({ data: { transaction_status: 'Completed' } });
		});
	});

	// ----------------- failure classification (failure_reason) -----------------
	describe('failure classification', () => {
		describe('statusCheck failure fields', () => {
			it('emits ACQUIRER failure fields on transaction_status failure', async () => {
				axios.mockResolvedValueOnce({
					data: {
						data: {
							transaction_status: 'failure',
							order_id: 'ORD1',
							pg_order_id: 'PG1',
							message: 'Insufficient funds',
						},
					},
				});

				const res = await client.statusCheck(reqId, { ...order, temp_order_id: 'TK-1' }, credential);

				expect(res.success).toBe(true);
				expect(res.data.status_code).toBe('failure'); // status mapping unchanged
				expect(res.data.failure_source).toBe('ACQUIRER');
				expect(res.data.failure_code).toBe('failure');
				expect(res.data.failure_message).toBe('Insufficient funds');
				expect(res.data.failure_step).toBe('AUTHORIZATION');
			});

			it('uses a generic message when the acquirer sends none', async () => {
				axios.mockResolvedValueOnce({
					data: { data: { transaction_status: 'failure', order_id: 'ORD1', pg_order_id: 'PG1' } },
				});

				const res = await client.statusCheck(reqId, { ...order, temp_order_id: 'TK-1' }, credential);
				expect(res.data.failure_source).toBe('ACQUIRER');
				expect(res.data.failure_message).toBe('Metapay payment failed');
			});

			it('sets step 3DS when message indicates authentication failure', async () => {
				axios.mockResolvedValueOnce({
					data: {
						data: {
							transaction_status: 'failure',
							order_id: 'ORD1',
							pg_order_id: 'PG1',
							message: '3DS authentication failed',
						},
					},
				});

				const res = await client.statusCheck(reqId, { ...order, temp_order_id: 'TK-1' }, credential);
				expect(res.data.failure_step).toBe('3DS');
				expect(res.data.failure_source).toBe('ACQUIRER');
			});

			it('maps customer cancellation to USER', async () => {
				axios.mockResolvedValueOnce({
					data: {
						data: {
							transaction_status: 'cancelled',
							order_id: 'ORD1',
							pg_order_id: 'PG1',
							message: 'Transaction cancelled by customer',
						},
					},
				});

				const res = await client.statusCheck(reqId, { ...order, temp_order_id: 'TK-1' }, credential);
				expect(res.data.failure_source).toBe('USER');
				expect(res.data.failure_code).toBe('cancelled');
			});

			it('does not emit failure fields on Completed or pending statuses', async () => {
				axios.mockResolvedValueOnce({
					data: { data: { transaction_status: 'processing', order_id: 'ORD1', pg_order_id: 'PG1', message: 'OK' } },
				});

				const res = await client.statusCheck(reqId, { ...order, temp_order_id: 'TK-1' }, credential);
				expect(res.data.failure_source).toBeUndefined();
				expect(res.data.failure_code).toBeUndefined();
				expect(res.data.failure_message).toBeUndefined();
			});
		});

		describe('createOrder failure_reason', () => {
			it('writes failure_reason and returns flat fields when token missing', async () => {
				axios.mockResolvedValueOnce({ data: { message: 'Invalid credentials' } }); // getToken -> no token

				const res = await client.createOrder(reqId, order, null, credential);

				expect(Order.updateOne).toHaveBeenCalledWith(
					{ _id: order._id },
					{
						failure_reason: expect.objectContaining({
							source: 'ACQUIRER',
							message: 'Invalid credentials',
							step: 'CREATE_ORDER',
						}),
					}
				);
				expect(res.success).toBe(false);
				expect(res.failure_source).toBe('ACQUIRER');
				expect(res.failure_message).toBe('Invalid credentials');
				expect(res.failure_step).toBe('CREATE_ORDER');
			});

			it('writes failure_reason when approval_url is missing', async () => {
				axios.mockResolvedValueOnce({ data: { token: 'TK-1' } }); // getToken
				Order.updateOne.mockResolvedValueOnce({ acknowledged: true, modifiedCount: 1 }); // temp_order_id write
				axios.mockResolvedValueOnce({ data: { data: {}, result: 'failure', message: 'Order rejected' } }); // createOrderCustom

				const res = await client.createOrder(reqId, order, null, credential);

				expect(Order.updateOne).toHaveBeenCalledWith(
					{ _id: order._id },
					{
						failure_reason: expect.objectContaining({
							source: 'ACQUIRER',
							code: 'failure',
							message: 'Order rejected',
							step: 'CREATE_ORDER',
						}),
					}
				);
				expect(res.failure_source).toBe('ACQUIRER');
				expect(res.failure_code).toBe('failure');
			});

			it('classifies a network exception as OUR_END', async () => {
				const err = new Error('net down');
				err.isAxiosError = true;
				axios.mockRejectedValueOnce(err); // getToken fails

				const res = await client.createOrder(reqId, order, null, credential);

				expect(Order.updateOne).toHaveBeenCalledWith(
					{ _id: order._id },
					{
						failure_reason: expect.objectContaining({
							source: 'OUR_END',
							code: 'CREATE_ORDER_EXCEPTION',
							message: 'net down',
							step: 'CREATE_ORDER',
						}),
					}
				);
				expect(res.failure_source).toBe('OUR_END');
				expect(res.failure_code).toBe('CREATE_ORDER_EXCEPTION');
			});

			it('classifies an acquirer error body in the catch as ACQUIRER', async () => {
				const err = new Error('Request failed with status code 400');
				err.isAxiosError = true;
				err.response = { status: 400, data: { result: 'failure', message: 'Order already exists' } };
				axios.mockRejectedValueOnce(err); // getToken fails with acquirer body

				const res = await client.createOrder(reqId, order, null, credential);

				expect(Order.updateOne).toHaveBeenCalledWith(
					{ _id: order._id },
					{
						failure_reason: expect.objectContaining({
							source: 'ACQUIRER',
							code: 'failure',
							message: 'Order already exists',
							step: 'CREATE_ORDER',
						}),
					}
				);
				expect(res.failure_source).toBe('ACQUIRER');
				expect(res.failure_message).toBe('Order already exists');
			});
		});

		describe('webhook failure_reason', () => {
			it('adds failure_reason to $set on failure event', async () => {
				const hook = {
					body: {
						data: {
							transaction_status: 'failure',
							order_id: 'TXN001',
							pg_order_id: 'PG-2',
							message: 'Payment declined',
						},
					},
				};
				Order.findOneAndUpdate.mockResolvedValueOnce({ trans_id: 'TXN001', status: 'FAIL' });

				const res = await client.webhook(hook);

				expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
					{ trans_id: 'TXN001' },
					{
						$set: expect.objectContaining({
							status: 'FAIL',
							failure_reason: expect.objectContaining({
								source: 'ACQUIRER',
								code: 'failure',
								message: 'Payment declined',
								step: 'WEBHOOK',
							}),
						}),
					},
					{ new: true, lean: true }
				);
				expect(res.status).toBe(true);
			});

			it('does not add failure_reason on non-failure events', async () => {
				const hook = { body: { data: { transaction_status: 'processing', order_id: 'TXN001', pg_order_id: 'PG-3' } } };
				Order.findOneAndUpdate.mockResolvedValueOnce({ trans_id: 'TXN001', status: 'PENDING' });

				await client.webhook(hook);

				const updateSet = Order.findOneAndUpdate.mock.calls[0][1].$set;
				expect(updateSet.failure_reason).toBeUndefined();
			});
		});
	});
});
