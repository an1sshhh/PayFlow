const crypto = require('crypto');

const { CybersourceNonSeamlessClient, CybersourceWebhookError } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const Refund = require('../../../../../database/models/refundModel.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');

// Mock Order model (DB writes)
jest.mock('../../../../../database/models/order.js', () => ({
	updateOne: jest.fn(),
	findOne: jest.fn(() => ({ lean: () => Promise.resolve(null) })),
}));
// Refund records the refund-status lookup reads. Default: no refunds, so a
// status check reports the payment only.
jest.mock('../../../../../database/models/refundModel.js', () => ({
	find: jest.fn(() => ({ lean: () => Promise.resolve([]) })),
}));

// Mock config used by index.js (appUrl)
jest.mock('../../../../../config.js', () => ({
	appUrl: 'https://merchant.example.com',
}));

// The client's signed REST transport (Transaction Details lookups, refunds)
// goes through the shared axios logger; mocked here (the real one boots the
// Winston loggers from config). Tests assert on the HTTP call itself.
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({
	post: jest.fn(),
	get: jest.fn(),
}));
jest.mock('../../../../../shared/utils/common.js', () => ({
	convertRefundAmount: jest.fn(),
}));

// Independent signature implementation to verify the client's output rather than
// trusting its own helper. Mirrors Secure Acceptance: base64 of the raw
// HMAC-SHA256 digest over `f1=v1,...` from signed_field_names, in listed order.
function signSecureAcceptance(fields, secretKey) {
	const dataToSign = fields.signed_field_names
		.split(',')
		.map((f) => `${f}=${fields[f]}`)
		.join(',');
	return crypto.createHmac('sha256', secretKey).update(dataToSign).digest('base64');
}

// Recomputes the REST HTTP Signature from a captured axios call and checks it
// was keyed with `secretB64` — proves which key pair signed the request.
function expectRestSignature(config, method, path, merchantId, keyId, secretB64) {
	const { headers } = config;
	const lines = [`host: ${headers.Host}`, `date: ${headers.Date}`, `(request-target): ${method} ${path}`];
	if (headers.Digest) {
		lines.push(`digest: ${headers.Digest}`);
	}
	lines.push(`v-c-merchant-id: ${merchantId}`);
	const expected = crypto
		.createHmac('sha256', Buffer.from(secretB64, 'base64'))
		.update(lines.join('\n'))
		.digest('base64');
	expect(headers['v-c-merchant-id']).toBe(merchantId);
	expect(headers.Signature).toContain(`keyid="${keyId}"`);
	expect(headers.Signature).toContain(`signature="${expected}"`);
}

describe('CybersourceNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-CYS-NSL';

	const credential = {
		PROFILE_ID: 'profile_123',
		ACCESS_KEY: 'access_abc',
		SECRET_KEY: 'secret_key_xyz',
		URL: 'https://testsecureacceptance.cybersource.com/pay',
	};

	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'usd',
		amount: 499.0,
		merchant_order_token: 'MORD-1',
		callbackdata: {},
	};

	beforeEach(() => {
		client = new CybersourceNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('emits bill_to_* fields and keeps them inside the signature', async () => {
			const billingOrder = {
				...order,
				customer_country: 'US',
				billing_details: {
					address: {
						line1: '1 Market St',
						city: 'San Francisco',
						state: 'CA',
						postal_code: '94105',
						country: 'US',
					},
				},
				customer_first_name: 'Hrishikesh',
				customer_last_name: 'Atole',
				customer_email: 'h@example.com',
				customer_mobile: '7045215685',
			};

			const res = await client.createOrder(reqId, billingOrder, null, credential);
			const f = res.render_data.form_fields;

			expect(f.bill_to_forename).toBe('Hrishikesh');
			expect(f.bill_to_surname).toBe('Atole');
			expect(f.bill_to_email).toBe('h@example.com');
			expect(f.bill_to_address_line1).toBe('1 Market St');
			expect(f.bill_to_address_city).toBe('San Francisco');
			expect(f.bill_to_address_state).toBe('CA');
			expect(f.bill_to_address_postal_code).toBe('94105');
			expect(f.bill_to_address_country).toBe('US');

			// The billing fields are signed, not merely posted.
			expect(f.signed_field_names).toContain('bill_to_address_line1');
			expect(signSecureAcceptance(f, credential.SECRET_KEY)).toBe(f.signature);
		});

		it('emits empty strings for absent billing values so the signature still verifies', async () => {
			const res = await client.createOrder(reqId, order, null, credential);
			const f = res.render_data.form_fields;

			// Every signed name must exist as a key, otherwise dataToSign contains
			// 'undefined' and Cybersource's recomputed signature will not match.
			for (const name of f.signed_field_names.split(',')) {
				expect(f).toHaveProperty(name);
				expect(f[name]).not.toBeUndefined();
			}
			expect(f.bill_to_address_line1).toBe('');
			expect(signSecureAcceptance(f, credential.SECRET_KEY)).toBe(f.signature);
		});

		it('sources the billing address from additional_info.billing_address', async () => {
			const infoOrder = {
				...order,
				customer_first_name: 'Hrishikesh',
				customer_last_name: 'Atole',
				customer_email: 'h@example.com',
				customer_mobile: '7045215685',
				additional_info: {
					cust_id: 'cust_1',
					billing_address: {
						line1: '350 Mission St',
						city: 'San Francisco',
						state: 'CA',
						postal_code: '94105',
						country: 'US',
					},
				},
			};

			const res = await client.createOrder(reqId, infoOrder, null, credential);
			const f = res.render_data.form_fields;

			expect(f.bill_to_address_line1).toBe('350 Mission St');
			expect(f.bill_to_address_city).toBe('San Francisco');
			expect(f.bill_to_address_state).toBe('CA');
			expect(f.bill_to_address_postal_code).toBe('94105');
			expect(f.bill_to_address_country).toBe('US');
			expect(f.bill_to_forename).toBe('Hrishikesh');
			expect(signSecureAcceptance(f, credential.SECRET_KEY)).toBe(f.signature);
		});

		it('prefers billing_details over additional_info when both are present', async () => {
			const bothOrder = {
				...order,
				billing_details: { address: { line1: 'FROM_BILLING', city: 'Mumbai', country: 'IN' } },
				additional_info: { billing_address: { line1: 'FROM_INFO', city: 'SF', country: 'US' } },
			};

			const res = await client.createOrder(reqId, bothOrder, null, credential);
			const f = res.render_data.form_fields;

			expect(f.bill_to_address_line1).toBe('FROM_BILLING');
			expect(f.bill_to_address_city).toBe('Mumbai');
			// Empty in billing_details -> falls through to additional_info.
			expect(f.bill_to_address_postal_code).toBe('');
		});

		it('returns a signed POST_FORM whose signature verifies against dataToSign', async () => {
			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.orderCreated).toBe(true);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.render_data.type).toBe('POST_FORM');
			expect(res.render_data.view_name).toBe('post_form');
			expect(res.render_data.action_url).toBe(credential.URL);
			expect(res.render_data.method).toBe('POST');
			expect(res.acquirer_type).toBe('CYBERSOURCE_NSL');

			const fields = res.render_data.form_fields;
			// Core signed fields present and correctly shaped.
			expect(fields.access_key).toBe(credential.ACCESS_KEY);
			expect(fields.profile_id).toBe(credential.PROFILE_ID);
			expect(fields.transaction_type).toBe('sale');
			expect(fields.reference_number).toBe(order.trans_id);
			expect(fields.amount).toBe('499.00');
			expect(fields.currency).toBe('USD');
			expect(fields.override_custom_receipt_page).toBe('https://merchant.example.com/core/payment/response/OID-1');
			expect(fields.signed_date_time).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
			// signed_field_names must list itself and unsigned_field_names.
			expect(fields.signed_field_names.split(',')).toEqual(
				expect.arrayContaining(['signed_field_names', 'unsigned_field_names'])
			);
			expect(typeof fields.transaction_uuid).toBe('string');
			expect(fields.transaction_uuid.length).toBeGreaterThan(0);

			// Recompute the signature independently and confirm it matches.
			const expected = signSecureAcceptance(fields, credential.SECRET_KEY);
			expect(fields.signature).toBe(expected);
		});

		it('asks Secure Acceptance to send its merchant POST to our webhook, as a signed field', async () => {
			const res = await client.createOrder(reqId, order, null, credential);
			const f = res.render_data.form_fields;

			expect(f.override_backoffice_post_url).toBe('https://merchant.example.com/core/acquirer_webhook/cybersourcensl');
			expect(f.signed_field_names.split(',')).toContain('override_backoffice_post_url');
			expect(signSecureAcceptance(f, credential.SECRET_KEY)).toBe(f.signature);
		});

		it('omits the merchant POST URL when appUrl is not HTTPS (Secure Acceptance requires HTTPS)', async () => {
			// A fresh copy of the client with a non-HTTPS appUrl (read at load time).
			jest.resetModules();
			jest.doMock('../../../../../config.js', () => ({ appUrl: 'http://localhost:3000' }));
			const { CybersourceNonSeamlessClient: LocalClient } = require('./index.js');
			jest.doMock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));

			const res = await new LocalClient().createOrder(reqId, order, null, credential);
			const f = res.render_data.form_fields;

			expect(f).not.toHaveProperty('override_backoffice_post_url');
			expect(f.signed_field_names).not.toContain('override_backoffice_post_url');
			expect(signSecureAcceptance(f, credential.SECRET_KEY)).toBe(f.signature);
		});

		it('fails with configuration error if creds are missing and persists OUR_END failure_reason', async () => {
			const badCreds = { PROFILE_ID: '', ACCESS_KEY: '', SECRET_KEY: '' };
			const res = await client.createOrder(reqId, order, null, badCreds);

			expect(res.success).toBe(false);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('error');
			expect(res.render_data.errormsg).toMatch(/Cybersource configuration error/i);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'MISSING_CREDENTIALS',
						message: 'Missing required Cybersource credentials',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('does not break the failure response if the failure_reason DB write throws', async () => {
			Order.updateOne.mockRejectedValueOnce(new Error('db down'));
			const badCreds = { PROFILE_ID: '', ACCESS_KEY: '', SECRET_KEY: '' };

			const res = await client.createOrder(reqId, order, null, badCreds);
			expect(res.success).toBe(false);
			expect(res.render_data.errormsg).toMatch(/Cybersource configuration error/i);
		});
	});

	describe('statusCheck', () => {
		function buildSignedResponse(overrides = {}) {
			const resp = {
				decision: 'ACCEPT',
				reason_code: '100',
				req_reference_number: order.trans_id,
				transaction_id: 'CS-TXN-123',
				message: 'Request was processed successfully',
				signed_field_names: 'decision,reason_code,req_reference_number,transaction_id,message',
				...overrides,
			};
			resp.signature = signSecureAcceptance(resp, credential.SECRET_KEY);
			return resp;
		}

		it('verifies a valid ACCEPT POST-back and returns success while updating acquirer_transaction_id', async () => {
			const callbackdata = buildSignedResponse();
			const ord = { ...order, callbackdata };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'CS-TXN-123' });
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('ACCEPT');
			expect(res.data.payment_ref).toBe(order.trans_id);
			expect(res.data.payment_id).toBe('CS-TXN-123');
			expect(res.data.raw_response).toBeDefined();
			// Success must never emit failure classification fields.
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
			expect(res.data.failure_message).toBeUndefined();
			expect(res.data.failure_step).toBeUndefined();
		});

		it('classifies a DECLINE POST-back as ACQUIRER with reason_code and AUTHORIZATION step', async () => {
			const callbackdata = buildSignedResponse({
				decision: 'DECLINE',
				reason_code: '204',
				transaction_id: 'CS-TXN-999',
				message: 'Insufficient funds in the account',
			});
			const ord = { ...order, callbackdata };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('DECLINE');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('204');
			expect(res.data.failure_message).toMatch(/Insufficient funds/i);
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('rejects a tampered signature as OUR_END / PAYMENT_RESPONSE', async () => {
			const callbackdata = buildSignedResponse();
			// Flip the last char (same length) to force a timingSafeEqual mismatch.
			const last = callbackdata.signature.slice(-1);
			callbackdata.signature = callbackdata.signature.slice(0, -1) + (last === 'A' ? 'B' : 'A');
			const ord = { ...order, callbackdata };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('SIGNATURE_MISMATCH');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('SIGNATURE_MISMATCH');
			expect(res.data.failure_step).toBe('PAYMENT_RESPONSE');
			// A tampered response must never update acquirer_transaction_id.
			expect(Order.updateOne).not.toHaveBeenCalled();
		});

		it('returns FAILED with OUR_END failure fields when no signed response present', async () => {
			const ord = { ...order, callbackdata: {} };
			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('STATUS_CHECK_ERROR');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('NO_RESPONSE_DATA');
			expect(res.data.failure_step).toBe('PAYMENT_RESPONSE');
		});

		describe('without a POST-back (merchant-initiated status check)', () => {
			const restCredential = {
				...credential,
				REST_MERCHANT_ID: 'payflow_test',
				REST_API_KEY_ID: 'rest-key-id',
				REST_SECRET_KEY: Buffer.from('rest-secret').toString('base64'),
			};
			const paidOrder = { ...order, trans_id: 'draga191f435', acquirer_transaction_id: '7894452381076160503007' };

			// Trimmed from a real sandbox GET /tss/v2/transactions/{id} for a
			// successful Secure Acceptance sale.
			const tssAccepted = {
				id: '7894452381076160503007',
				clientReferenceInformation: { code: 'draga191f435' },
				applicationInformation: {
					status: 'PENDING',
					reasonCode: '100',
					applications: [
						{ name: 'ics_auth', reasonCode: '100', rCode: '1', rFlag: 'SOK' },
						{ name: 'ics_bill', status: 'PENDING', reasonCode: '100', rCode: '1', rFlag: 'SOK' },
					],
				},
			};

			beforeEach(() => {
				// Drop any queued responses a previous test left unconsumed.
				axios.get.mockReset();
			});

			it('looks the transaction up via TSS and maps it to ACCEPT with the raw record', async () => {
				axios.get.mockResolvedValueOnce({ data: tssAccepted });

				const res = await client.statusCheck(reqId, { ...paidOrder, callbackdata: {} }, restCredential);

				const [url, config] = axios.get.mock.calls[0];
				expect(url).toBe('https://apitest.cybersource.com/tss/v2/transactions/7894452381076160503007');
				// Signs with the REST key pair, never the Secure Acceptance profile key.
				expectRestSignature(
					config,
					'get',
					'/tss/v2/transactions/7894452381076160503007',
					'payflow_test',
					'rest-key-id',
					restCredential.REST_SECRET_KEY
				);
				expect(config.headers.Accept).toBe('application/hal+json;charset=utf-8');

				expect(res.success).toBe(true);
				expect(res.data.status_code).toBe('ACCEPT');
				expect(res.data.payment_id).toBe('7894452381076160503007');
				expect(res.data.source).toBe('TRANSACTION_DETAILS_API');
				expect(res.data.raw_response).toEqual(tssAccepted);
			});

			describe('refund status (refund status wins once a refund exists)', () => {
				// Trimmed from a real sandbox GET /tss/v2/transactions/{refundId}.
				const tssRefund = (status, amount = '41', rCode = '1') => ({
					id: '7894598212946313904807',
					clientReferenceInformation: { code: 'draga191f435' },
					applicationInformation: {
						status,
						reasonCode: '100',
						applications: [
							{ name: 'ics_credit', status, reasonCode: '100', rCode },
							{ name: 'ics_credit_auth', rCode: '1' },
						],
					},
					orderInformation: { amountDetails: { totalAmount: amount, currency: 'USD' } },
				});
				const refundRecord = { acq_refund_id: '7894598212946313904807', total_amount: 4100 };

				it.each([
					// PENDING means Cybersource accepted the refund into the settlement
					// batch, and refund() already counted it — reporting REFUND_PENDING
					// here would drag an already-REFUNDED order backwards.
					['PENDING', '41', 'REFUNDED'],
					['PENDING', '20', 'PARTIAL_REFUNDED'],
					['TRANSMITTED', '41', 'REFUNDED'],
					['TRANSMITTED', '20', 'PARTIAL_REFUNDED'],
					['VOIDED', '41', 'REFUND_FAILED'],
				])('refund %s of $%s maps to %s', async (status, amount, expected) => {
					Refund.find.mockReturnValueOnce({ lean: () => Promise.resolve([refundRecord]) });
					axios.get
						.mockResolvedValueOnce({ data: tssAccepted })
						.mockResolvedValueOnce({ data: tssRefund(status, amount) });

					const res = await client.statusCheck(reqId, { ...paidOrder, callbackdata: {} }, restCredential);

					expect(res.success).toBe(true);
					expect(res.data.status_code).toBe(expected);
					expect(res.data.payment_type).toBe('refund');
					expect(res.data.refund_status.refund_id).toBe('7894598212946313904807');
					// The payment's own result is kept alongside.
					expect(res.data.payment_status.status_code).toBe('ACCEPT');
					// Looked up by the refund's own Cybersource id, logged as a refund fetch.
					const [url, config] = axios.get.mock.calls[1];
					expect(url).toBe('https://apitest.cybersource.com/tss/v2/transactions/7894598212946313904807');
					expect(config.metadata.steps).toBe(Steps.fetchRefunds);
					expect(config.metadata.type).toBe(Type.nonseamless);
				});

				it('maps an ics_credit decline (rCode 0) to REFUND_FAILED', async () => {
					Refund.find.mockReturnValueOnce({ lean: () => Promise.resolve([refundRecord]) });
					axios.get
						.mockResolvedValueOnce({ data: tssAccepted })
						.mockResolvedValueOnce({ data: tssRefund('PENDING', '41', '0') });

					const res = await client.statusCheck(reqId, { ...paidOrder, callbackdata: {} }, restCredential);

					expect(res.data.status_code).toBe('REFUND_FAILED');
				});

				it('falls back to the payment status when the refund lookup fails', async () => {
					Refund.find.mockReturnValueOnce({ lean: () => Promise.resolve([refundRecord]) });
					const notIndexed = new Error('Request failed with status code 404');
					notIndexed.response = { status: 404, data: {} };
					axios.get.mockResolvedValueOnce({ data: tssAccepted }).mockRejectedValueOnce(notIndexed);

					const res = await client.statusCheck(reqId, { ...paidOrder, callbackdata: {} }, restCredential);

					expect(res.success).toBe(true);
					expect(res.data.status_code).toBe('ACCEPT');
					expect(res.data).not.toHaveProperty('refund_status');
				});

				it('skips refund records without a Cybersource refund id', async () => {
					Refund.find.mockReturnValueOnce({ lean: () => Promise.resolve([{ acq_refund_id: '' }]) });
					axios.get.mockResolvedValueOnce({ data: tssAccepted });

					const res = await client.statusCheck(reqId, { ...paidOrder, callbackdata: {} }, restCredential);

					expect(axios.get).toHaveBeenCalledTimes(1);
					expect(res.data.status_code).toBe('ACCEPT');
				});

				it('does not look up refunds when the payment lookup itself failed', async () => {
					const err = new Error('Request failed with status code 401');
					err.response = { status: 401, data: {} };
					axios.get.mockRejectedValueOnce(err);

					const res = await client.statusCheck(reqId, { ...paidOrder, callbackdata: {} }, restCredential);

					expect(res.success).toBe(false);
					expect(Refund.find).not.toHaveBeenCalled();
				});
			});

			it.each([
				['0', 'DECLINE'],
				['-1', 'ERROR'],
			])('maps ics_auth rCode %s to %s as a failure', async (rCode, decision) => {
				axios.get.mockResolvedValueOnce({
					data: {
						...tssAccepted,
						applicationInformation: {
							reasonCode: '203',
							applications: [{ name: 'ics_auth', reasonCode: '203', rCode }],
						},
					},
				});

				const res = await client.statusCheck(reqId, { ...paidOrder, callbackdata: {} }, restCredential);

				expect(res.success).toBe(false);
				expect(res.data.status_code).toBe(decision);
				expect(res.data.failure_code).toBe('203');
				expect(res.data.raw_response).toBeTruthy();
			});

			it('maps reason 480 to REVIEW', async () => {
				axios.get.mockResolvedValueOnce({
					data: { ...tssAccepted, applicationInformation: { reasonCode: '480', applications: [] } },
				});

				const res = await client.statusCheck(reqId, { ...paidOrder, callbackdata: {} }, restCredential);

				expect(res.data.status_code).toBe('REVIEW');
			});

			it('refuses a TSS record that belongs to a different order', async () => {
				axios.get.mockResolvedValueOnce({
					data: { ...tssAccepted, clientReferenceInformation: { code: 'someone_else' } },
				});

				const res = await client.statusCheck(reqId, { ...paidOrder, callbackdata: {} }, restCredential);

				expect(res.success).toBe(false);
				expect(res.data.status_code).toBe('REFERENCE_MISMATCH');
				expect(res.data.raw_response.clientReferenceInformation.code).toBe('someone_else');
			});

			it('reports missing REST credentials instead of calling Cybersource', async () => {
				const res = await client.statusCheck(reqId, { ...paidOrder, callbackdata: {} }, credential);

				expect(axios.get).not.toHaveBeenCalled();
				expect(res.success).toBe(false);
				// "Couldn't check" is not a failed payment.
				expect(res.data.status_code).toBe('STATUS_CHECK_ERROR');
				expect(res.data.failure_code).toBe('MISSING_REST_CREDENTIALS');
				expect(res.data.acquirer_transaction_id).toBe('7894452381076160503007');
			});

			it('reports a TSS 404 as not-yet-indexed (retry), with the raw body', async () => {
				// Documented: a 404 for a real request ID means retry in 5 minutes.
				const err = new Error('Request failed with status code 404');
				err.response = { status: 404, data: { message: 'The requested resource does not exist' } };
				axios.get.mockRejectedValueOnce(err);

				const res = await client.statusCheck(reqId, { ...paidOrder, callbackdata: {} }, restCredential);

				expect(res.success).toBe(false);
				expect(res.data.status_code).toBe('STATUS_CHECK_ERROR');
				expect(res.data.failure_code).toBe('TSS_NOT_YET_AVAILABLE');
				expect(res.data.message).toMatch(/retry in 5 minutes/);
				expect(res.data.raw_response).toEqual({ message: 'The requested resource does not exist' });
			});

			it('surfaces other lookup errors with their HTTP status and raw body', async () => {
				const err = new Error('Request failed with status code 401');
				err.response = { status: 401, data: { response: { rmsg: 'Authentication Failed' } } };
				axios.get.mockRejectedValueOnce(err);

				const res = await client.statusCheck(reqId, { ...paidOrder, callbackdata: {} }, restCredential);

				expect(res.data.failure_code).toBe('401');
				expect(res.data.raw_response).toEqual({ response: { rmsg: 'Authentication Failed' } });
			});

			describe('stored merchant POST notification (webhook) as the fallback', () => {
				const stored = (overrides = {}) => ({
					decision: 'ACCEPT',
					reason_code: '100',
					message: 'Request was processed successfully',
					transaction_id: '7894452381076160503007',
					req_reference_number: 'draga191f435',
					auth_code: '831000',
					...overrides,
				});
				const withNotification = (n, overrides = {}) => ({
					...paidOrder,
					callbackdata: {},
					acquirer_info: { ...credential, cybersource_notification: n },
					...overrides,
				});
				const notIndexed = () => {
					const err = new Error('Request failed with status code 404');
					err.response = { status: 404, data: {} };
					return err;
				};

				it('answers while Transaction Details has not indexed the transaction (404)', async () => {
					axios.get.mockRejectedValueOnce(notIndexed());

					const res = await client.statusCheck(reqId, withNotification(stored()), restCredential);

					expect(res.success).toBe(true);
					expect(res.data.status_code).toBe('ACCEPT');
					expect(res.data.payment_id).toBe('7894452381076160503007');
					expect(res.data.source).toBe('MERCHANT_POST_NOTIFICATION');
				});

				it('answers without REST credentials, instead of STATUS_CHECK_ERROR', async () => {
					const res = await client.statusCheck(reqId, withNotification(stored()), credential);

					expect(axios.get).not.toHaveBeenCalled();
					expect(res.data.status_code).toBe('ACCEPT');
				});

				it('looks up the notification transaction id when the order has none; a DECLINE carries failure fields', async () => {
					axios.get.mockRejectedValueOnce(notIndexed());

					const res = await client.statusCheck(
						reqId,
						withNotification(stored({ decision: 'DECLINE', reason_code: '203', message: 'General decline' }), {
							acquirer_transaction_id: undefined,
						}),
						restCredential
					);

					expect(axios.get.mock.calls[0][0]).toBe(
						'https://apitest.cybersource.com/tss/v2/transactions/7894452381076160503007'
					);
					expect(res.success).toBe(false);
					expect(res.data.status_code).toBe('DECLINE');
					expect(res.data.failure_source).toBe('ACQUIRER');
					expect(res.data.failure_code).toBe('203');
				});

				it('reports a CANCEL notification that has no transaction id at all', async () => {
					const res = await client.statusCheck(
						reqId,
						withNotification(stored({ decision: 'CANCEL', reason_code: '', transaction_id: null }), {
							acquirer_transaction_id: undefined,
						}),
						restCredential
					);

					expect(axios.get).not.toHaveBeenCalled();
					expect(res.success).toBe(false);
					expect(res.data.status_code).toBe('CANCEL');
					expect(res.data.failure_source).toBe('USER');
				});

				it('ignores a notification for another transaction', async () => {
					axios.get.mockRejectedValueOnce(notIndexed());

					const res = await client.statusCheck(
						reqId,
						withNotification(stored({ transaction_id: 'some-other-transaction' })),
						restCredential
					);

					expect(res.data.status_code).toBe('STATUS_CHECK_ERROR');
					expect(res.data.failure_code).toBe('TSS_NOT_YET_AVAILABLE');
				});

				it('prefers Transaction Details once it has indexed the transaction', async () => {
					axios.get.mockResolvedValueOnce({ data: tssAccepted });

					const res = await client.statusCheck(reqId, withNotification(stored({ decision: 'REVIEW' })), restCredential);

					expect(res.data.status_code).toBe('ACCEPT');
					expect(res.data.source).toBe('TRANSACTION_DETAILS_API');
				});
			});
		});

		it('classifies a CANCEL POST-back as USER', async () => {
			const callbackdata = buildSignedResponse({ decision: 'CANCEL', reason_code: '', message: '' });
			const ord = { ...order, callbackdata };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('CANCEL');
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_message).toMatch(/cancelled by customer/i);
		});
	});

	describe('refund', () => {
		const restCredential = {
			...credential,
			REST_MERCHANT_ID: 'payflow_test',
			REST_API_KEY_ID: 'rest-key-id',
			REST_SECRET_KEY: Buffer.from('rest-secret').toString('base64'),
		};
		const paidOrder = {
			...order,
			trans_id: 'dragbe165001',
			curr_code: 'usd',
			acquirer_transaction_id: '7894496726776124503012',
		};

		beforeEach(() => {
			axios.post.mockReset();
		});

		it('posts a follow-on REST refund against the transaction_id with the REST key pair', async () => {
			// 4100 minor units -> 41 major, sent as a 2-decimal string.
			convertRefundAmount.mockReturnValueOnce(41);
			axios.post.mockResolvedValueOnce({ data: { id: 'rf_777', status: 'PENDING' } });

			const res = await client.refund(reqId, paidOrder, restCredential, 4100);

			expect(convertRefundAmount).toHaveBeenCalledWith(4100, AcqName.cybersource, Type.nonseamless);
			const [url, bodyString, config] = axios.post.mock.calls[0];
			expect(url).toBe('https://apitest.cybersource.com/pts/v2/payments/7894496726776124503012/refunds');
			// Logged as a non-seamless refund.
			expect(config.metadata.steps).toBe(Steps.refundOrder);
			expect(config.metadata.type).toBe(Type.nonseamless);
			expect(JSON.parse(bodyString)).toEqual({
				clientReferenceInformation: { code: 'dragbe165001' },
				orderInformation: { amountDetails: { totalAmount: '41.00', currency: 'USD' } },
			});
			// The digest covers the exact body sent, and the REST key pair signed it,
			// never the Secure Acceptance profile key.
			expect(config.headers.Digest).toBe(`SHA-256=${crypto.createHash('sha256').update(bodyString).digest('base64')}`);
			expectRestSignature(
				config,
				'post',
				'/pts/v2/payments/7894496726776124503012/refunds',
				'payflow_test',
				'rest-key-id',
				restCredential.REST_SECRET_KEY
			);

			// PENDING is Cybersource's successful refund answer, so the order stays
			// refundable for the next partial refund (§2.5).
			expect(res).toEqual({
				success: true,
				status_code: 'REFUND_SUCCESS',
				acquirer_status_code: 'PENDING',
				refundid: 'rf_777',
				raw_response: { id: 'rf_777', status: 'PENDING' },
			});
		});

		it('refuses without a transaction_id instead of calling Cybersource', async () => {
			const res = await client.refund(
				reqId,
				{ ...paidOrder, acquirer_transaction_id: undefined },
				restCredential,
				4100
			);

			expect(axios.post).not.toHaveBeenCalled();
			expect(res.success).toBe(false);
			expect(res.error_code).toBe('MISSING_TRANSACTION_ID');
		});

		it('refuses without REST credentials instead of calling Cybersource', async () => {
			const res = await client.refund(reqId, paidOrder, credential, 4100);

			expect(axios.post).not.toHaveBeenCalled();
			expect(res.success).toBe(false);
			expect(res.error_code).toBe('MISSING_REST_CREDENTIALS');
		});

		it('surfaces a Cybersource rejection with its HTTP status and raw body', async () => {
			convertRefundAmount.mockReturnValueOnce(41);
			const err = new Error('Request failed with status code 400');
			err.response = {
				status: 400,
				data: {
					status: 'INVALID_REQUEST',
					message: 'Declined - One or more fields in the request contains invalid data',
				},
			};
			axios.post.mockRejectedValueOnce(err);

			const res = await client.refund(reqId, paidOrder, restCredential, 4100);

			expect(res.success).toBe(false);
			expect(res.error_code).toBe(400);
			expect(res.message).toMatch(/invalid data/);
			expect(res.raw_response.status).toBe('INVALID_REQUEST');
		});
	});

	describe('webhook (Secure Acceptance merchant POST)', () => {
		const signedPost = (overrides = {}) => {
			const fields = {
				decision: 'ACCEPT',
				reason_code: '100',
				req_reference_number: order.trans_id,
				transaction_id: 'CS-TXN-777',
				auth_code: '831000',
				message: 'Request was processed successfully',
				req_bill_to_email: 'h@example.com',
				signed_field_names:
					'decision,reason_code,req_reference_number,transaction_id,auth_code,message,req_bill_to_email',
				...overrides,
			};
			fields.signature = signSecureAcceptance(fields, credential.SECRET_KEY);
			return fields;
		};
		// The envelope handleAcquirerWebHook builds: the form fields spread at the
		// top level and under `body`.
		const envelope = (fields) => ({ ...fields, body: fields, headers: {}, rawBody: '' });
		const orderFound = (o) => Order.findOne.mockReturnValueOnce({ lean: () => Promise.resolve(o) });

		it('returns the order so the webhook is logged against the transaction', async () => {
			// The controller reads `data.order` for enrichLogWithOrder (payflowTxnId,
			// merchantId, amount, ...) and strips it from the body sent back to
			// Cybersource. Without it those log fields are blank.
			const found = {
				_id: 'OID-1',
				trans_id: order.trans_id,
				merchant_order_token: 'Pin-1',
				merchant: { mid: 'MID-1' },
				amount: 4100,
				curr_code: 'USD',
			};
			orderFound(found);
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.webhook(reqId, envelope(signedPost()), credential);

			expect(res.order).toEqual(found);
			// The one query asked for those fields.
			const [, projection] = Order.findOne.mock.calls[0];
			expect(projection).toEqual(
				expect.objectContaining({ merchant_order_token: 1, merchant: 1, amount: 1, curr_code: 1 })
			);
			expect(Order.findOne).toHaveBeenCalledTimes(1);
		});

		it('verifies the POST, stores transaction_id and a decision summary, and returns our trans_id', async () => {
			orderFound({ _id: 'OID-1', trans_id: order.trans_id });
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.webhook(reqId, envelope(signedPost()), credential);

			// Looked up by our reference only — never with an undefined filter.
			expect(Order.findOne).toHaveBeenCalledWith(
				{ trans_id: order.trans_id },
				expect.objectContaining({ trans_id: 1, acquirer_transaction_id: 1 })
			);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: 'OID-1', acquirer_transaction_id: { $in: [null, ''] } },
				{ $set: { acquirer_transaction_id: 'CS-TXN-777' } }
			);
			const [filter, update] = Order.updateOne.mock.calls[1];
			expect(filter).toEqual({ _id: 'OID-1' });
			const summary = update.$set['acquirer_info.cybersource_notification'];
			expect(summary).toEqual(
				expect.objectContaining({
					decision: 'ACCEPT',
					reason_code: '100',
					transaction_id: 'CS-TXN-777',
					req_reference_number: order.trans_id,
					auth_code: '831000',
				})
			);
			// No billing / card data in what is kept on the order.
			expect(JSON.stringify(summary)).not.toContain('h@example.com');

			expect(res).toEqual(
				expect.objectContaining({
					success: true,
					transaction_id: order.trans_id,
					status_code: 'ACCEPT',
					pay_id: 'CS-TXN-777',
				})
			);
			expect(res.data.source).toBe('MERCHANT_POST_NOTIFICATION');
			expect(res.data).not.toHaveProperty('failure_source');
		});

		it('does not overwrite a transaction_id the browser POST-back already set', async () => {
			orderFound({ _id: 'OID-1', trans_id: order.trans_id, acquirer_transaction_id: 'CS-TXN-777' });
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			await client.webhook(reqId, envelope(signedPost()), credential);

			expect(Order.updateOne).toHaveBeenCalledTimes(1);
			expect(Order.updateOne.mock.calls[0][1].$set).toHaveProperty(['acquirer_info.cybersource_notification']);
		});

		// Refusals throw: handleAcquirerWebHook then answers 500 and processes
		// nothing. A returned result would let it fall back to the unverified
		// req_reference_number and run the status check anyway.
		it('refuses a tampered POST without touching the database', async () => {
			const fields = signedPost();
			fields.decision = 'ACCEPT';
			fields.reason_code = '100';
			fields.signature = signedPost({ decision: 'DECLINE' }).signature;

			await expect(client.webhook(reqId, envelope(fields), credential)).rejects.toThrow(CybersourceWebhookError);
			expect(Order.findOne).not.toHaveBeenCalled();
			expect(Order.updateOne).not.toHaveBeenCalled();
		});

		it('refuses when no credential could be resolved for the order', async () => {
			await expect(client.webhook(reqId, envelope(signedPost()), undefined)).rejects.toThrow(
				'signature verification failed'
			);
			expect(Order.findOne).not.toHaveBeenCalled();
		});

		it('refuses a body that is not a signed Secure Acceptance notification', async () => {
			await expect(client.webhook(reqId, envelope({ decision: 'ACCEPT' }), credential)).rejects.toThrow(
				'Not a signed Secure Acceptance notification'
			);
		});

		it('ignores fields that are not signed', async () => {
			orderFound({ _id: 'OID-1', trans_id: order.trans_id });
			Order.updateOne.mockResolvedValue({ acknowledged: true });
			const fields = { ...signedPost({ decision: 'DECLINE', reason_code: '203' }), injected: 'x' };

			const res = await client.webhook(reqId, envelope(fields), credential);

			expect(res.data.raw_response).not.toHaveProperty('injected');
			expect(res.data.raw_response).not.toHaveProperty('signature');
			expect(res.status_code).toBe('DECLINE');
			expect(res.data).toEqual(expect.objectContaining({ failure_source: 'ACQUIRER', failure_code: '203' }));
		});

		it('acknowledges a verified POST for an order PayFlow does not have', async () => {
			const res = await client.webhook(reqId, envelope(signedPost()), credential);

			// handleAcquirerWebHook answers isTestWebhook with 200 and no processing.
			expect(res).toEqual(expect.objectContaining({ success: true, isTestWebhook: true }));
			expect(res).not.toHaveProperty('transaction_id');
			expect(Order.updateOne).not.toHaveBeenCalled();
		});

		it('acknowledges without querying when the signed fields carry no reference', async () => {
			const fields = signedPost({
				req_reference_number: undefined,
				signed_field_names: 'decision,reason_code,transaction_id,message',
			});
			delete fields.req_reference_number;
			fields.signature = signSecureAcceptance(fields, credential.SECRET_KEY);

			const res = await client.webhook(reqId, envelope(fields), credential);

			expect(Order.findOne).not.toHaveBeenCalled();
			expect(res.isTestWebhook).toBe(true);
		});
	});
});
