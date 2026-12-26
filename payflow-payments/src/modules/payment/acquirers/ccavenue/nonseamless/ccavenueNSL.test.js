const { CcavenueNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const Refund = require('../../../../../database/models/refundModel.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const Refund = require('../../../../../database/models/refundModel.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');

// Mock Order model (DB writes)
jest.mock('../../../../../database/models/order.js', () => ({
	updateOne: jest.fn(),
}));

jest.mock('../../../../../database/models/refundModel.js', () => ({
	find: jest.fn(),
	updateOne: jest.fn(),
}));

jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({
	post: jest.fn(),
}));

jest.mock('../../../../../shared/utils/common.js', () => ({
	convertRefundAmount: jest.fn((amount) => amount),
}));

// Mock config used by index.js (appUrl)
jest.mock('../../../../../config.js', () => ({
	appUrl: 'https://merchant.example.com',
}));

describe('CcavenueNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-CCA-NSL';

	const credential = {
		MERCHANT_ID: 'MID123',
		WORKING_KEY: 'work_key_abc',
		ACCESS_CODE: 'ACCXYZ',
		URL: 'https://test.ccavenue.com/transaction/transaction.do?command=initiateTransaction',
	};

	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'INR',
		amount: 499.0,
		merchant_order_token: 'MORD-1',
		coupon_code: 'DISC10',
		desc: 'desc',
		ord_title: 'title',
		billing_details: {
			name: 'John D',
			email: 'jd@example.com',
			phone: '9999999999',
			address: {
				line1: 'Street 1',
				line2: 'Area',
				city: 'Mumbai',
				country: 'IN',
			},
		},
		callbackdata: {},
	};

	// ---------------------------------------------------------------------------
	// Observed sandbox fixtures (2026-08-06). These are the real shapes, not
	// invented ones, and they are why this suite exists:
	//
	//  * THREE vocabularies name a captured payment. The browser callback says
	//    'Success', orderStatusTracker says 'Successful', orderLookup says
	//    'Shipped' (verified 5/5 by reference_no: lookup 'Shipped' ⇔ tracker
	//    'Successful'). This client's status path is the TRACKER, so the main
	//    fixture below is a tracker reply and says 'Successful'.
	//  * the tracker reply has NO `tracking_id`, NO `order_id` and NO
	//    `order_capt_amt` (that last one is an orderLookup field). CCAvenue's own
	//    reference is `reference_no` (a NUMBER) and ours comes back as `order_no`.
	//  * the tracker's field set is STATE-DEPENDENT — an Initiated order omits
	//    order_bank_ref_no/order_gtw_id/order_fraud_status/order_delivery_details —
	//    so the pending fixture is built separately rather than spread from a paid
	//    one, and nothing may assume a field is present.
	// ---------------------------------------------------------------------------
	const REFERENCE_NO = 315014681950;

	// orderStatusTracker, paid order. 'Successful' is the tracker's captured word.
	const successfulStatusResult = {
		order_no: 'MORD-1',
		order_status: 'Successful',
		order_amt: 499.0,
		order_gross_amt: 499.0,
		order_tax: 0.0,
		order_discount: 0.0,
		order_fee_flat: 0.0,
		order_currncy: 'INR',
		order_date_time: '06-08-2026 11:41:02',
		order_status_date_time: '06-08-2026 11:42:35',
		order_bank_response: 'Transaction is Successful',
		order_bank_ref_no: '221900531',
		order_card_name: 'Visa',
		order_option_type: 'OPTCRDC',
		order_device_type: 'DESKTOP',
		order_ip: '203.0.113.10',
		order_gtw_id: 'AVEN01',
		order_fraud_status: 'APPROVED',
		order_delivery_details: '',
		error_desc: '',
		reference_no: REFERENCE_NO,
		status: 0,
		order_bill_name: 'John D',
		order_bill_address: 'Street 1 Area',
		order_bill_city: 'Mumbai',
		order_bill_state: '',
		order_bill_zip: '',
		order_bill_country: 'IN',
		order_bill_tel: '9999999999',
		order_bill_email: 'jd@example.com',
	};

	// orderStatusTracker, unpaid order. Note the fields a paid reply carries that
	// this one simply does not have.
	const pendingStatusResult = (orderStatus) => ({
		order_no: 'MORD-1',
		order_status: orderStatus,
		order_amt: 499.0,
		order_gross_amt: 499.0,
		order_tax: 0.0,
		order_discount: 0.0,
		order_fee_flat: 0.0,
		order_currncy: 'INR',
		order_date_time: '06-08-2026 11:41:02',
		order_status_date_time: '06-08-2026 11:41:02',
		order_bank_response: '',
		order_card_name: '',
		order_option_type: '',
		order_device_type: 'DESKTOP',
		order_ip: '203.0.113.10',
		error_desc: '',
		reference_no: REFERENCE_NO,
		status: 0,
	});

	// orderLookup's word for the very same captured state as 'Successful' above.
	// It reaches this client only if a caller feeds an orderLookup row in, but it
	// must be honoured as captured and must never be read as a refund.
	const lookupShippedResult = {
		order_no: 'MORD-1',
		order_status: 'Shipped',
		order_amt: 499.0,
		// order_capt_amt exists on orderLookup ONLY — never on the tracker.
		order_capt_amt: 499.0,
		order_bank_response: 'Transaction is Successful',
		reference_no: REFERENCE_NO,
		status: 0,
	};

	const notFoundStatusResult = { error_desc: 'No Record Found', status: 1 };

	beforeEach(() => {
		client = new CcavenueNonSeamlessClient();
		jest.clearAllMocks();
		Refund.find.mockResolvedValue([]);
		Refund.updateOne.mockResolvedValue({ modifiedCount: 1 });
		convertRefundAmount.mockImplementation((amount) => amount);
	});

	/**
	 * Builds a DoWebTrans HTTP body: a query string whose enc_response is the
	 * AES-encrypted JSON result envelope.
	 */
	const buildApiResponse = (envelopeKey, result, status = '0') => {
		const encoded = client._encryptAES(JSON.stringify({ [envelopeKey]: result }), credential.WORKING_KEY);
		return `status=${status}&enc_response=${encoded}`;
	};

	/** Decrypts the checkout blob a createOrder render would POST to CCAvenue. */
	const readCheckoutPayload = (res) =>
		client._queryStringToObject(client._decryptAES(res.render_data.form_fields.encRequest, credential.WORKING_KEY));

	/** Decrypts the JSON payload sent on the Nth DoWebTrans call. */
	const readSentApiPayload = (callIndex = 0) => {
		const form = new URLSearchParams(axios.post.mock.calls[callIndex][1]);
		return JSON.parse(client._decryptAES(form.get('enc_request'), credential.WORKING_KEY));
	};

	describe('createOrder', () => {
		it('returns a post_form render with encRequest and access_code when creds are present', async () => {
			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('post_form');
			expect(res.render_data.action_url).toBe(credential.URL);
			expect(res.render_data.method).toBe('POST');

			// form_fields should include encRequest and access_code
			expect(res.render_data.form_fields).toHaveProperty('encRequest');
			expect(typeof res.render_data.form_fields.encRequest).toBe('string');
			expect(res.render_data.form_fields.encRequest.length).toBeGreaterThan(0);
			expect(res.render_data.form_fields.access_code).toBe(credential.ACCESS_CODE);
		});

		it('posts the amount in MAJOR units, unconverted', async () => {
			// PROVEN against the sandbox: `amount: 499` renders "Amount 499.0" and
			// `amount: 49900` renders "Amount 49900.0" — CCAvenue takes rupees. Posting
			// minor units would overcharge 100x.
			const res = await client.createOrder(reqId, order, null, credential);

			expect(readCheckoutPayload(res).amount).toBe('499');
		});

		it('escapes & and = in values so a billing field cannot corrupt the payload', async () => {
			// The checkout plaintext is `key=value&key=value`. An unescaped '&' or '='
			// in a merchant- or shopper-supplied value silently splits into extra
			// fields, so a coupon code carrying `&amount=1` injects an `amount` field
			// into the request and which one CCAvenue's parser honours is not ours to
			// decide. Escaped, every value survives a round-trip intact.
			const hostileOrder = {
				...order,
				coupon_code: 'HACK&amount=1',
				billing_details: {
					...order.billing_details,
					name: 'A&B=C',
					address: { ...order.billing_details.address, line1: 'Flat 1 & 2', line2: 'Cross=Road' },
				},
			};

			const res = await client.createOrder(reqId, hostileOrder, null, credential);
			const parsed = readCheckoutPayload(res);

			expect(parsed.amount).toBe('499');
			expect(parsed.promo_code).toBe('HACK&amount=1');
			expect(parsed.billing_name).toBe('A&B=C');
			expect(parsed.billing_address).toBe('Flat 1 & 2 Cross=Road');
		});

		it('never serialises a missing optional field as the literal string "undefined"', async () => {
			const sparseOrder = {
				...order,
				desc: undefined,
				billing_details: { ...order.billing_details, address: { city: 'Mumbai', country: 'IN' } },
			};

			const parsed = readCheckoutPayload(await client.createOrder(reqId, sparseOrder, null, credential));

			expect(parsed.merchant_param1).toBe('');
			expect(parsed.billing_address).toBe('');
		});

		it('fails with configuration error if required creds are missing and persists OUR_END failure_reason', async () => {
			const badCreds = { MERCHANT_ID: '', WORKING_KEY: '', ACCESS_CODE: '' };
			const res = await client.createOrder(reqId, order, null, badCreds);

			expect(res.success).toBe(false);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('error');
			expect(res.render_data.errormsg).toMatch(/CCAvenue configuration error/i);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'MISSING_CREDENTIALS',
						message: 'Missing required CCAvenue credentials',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('refuses to render a form with no action_url instead of POSTing the payload at ourselves', async () => {
			const res = await client.createOrder(reqId, order, null, { ...credential, URL: '' });

			expect(res.success).toBe(false);
			expect(res.render_data.view_name).toBe('error');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{ failure_reason: expect.objectContaining({ code: 'MISSING_TRANSACTION_URL', source: 'OUR_END' }) }
			);
		});

		it('fails when encryption returns null and persists OUR_END failure_reason', async () => {
			jest.spyOn(client, '_encryptAES').mockReturnValueOnce(null);

			const res = await client.createOrder(reqId, order, null, credential);
			expect(res.success).toBe(false);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.render_data.view_name).toBe('error');
			expect(res.render_data.errormsg).toMatch(/Payment processing error/i);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'ENCRYPTION_FAILED',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('does not break the failure response if the failure_reason DB write throws', async () => {
			jest.spyOn(client, '_encryptAES').mockReturnValueOnce(null);
			Order.updateOne.mockRejectedValueOnce(new Error('db down'));

			const res = await client.createOrder(reqId, order, null, credential);
			expect(res.success).toBe(false);
			expect(res.render_data.errormsg).toMatch(/Payment processing error/i);
		});
	});

	describe('statusCheck — API status vocabulary', () => {
		it("reports a real tracker 'Successful' order as a captured payment", async () => {
			// THE defect this suite exists for: orderStatusTracker answers 'Successful',
			// not the callback's 'Success', so `order_status === 'Success'` read every
			// genuinely paid order as unpaid.
			axios.post.mockResolvedValueOnce({ data: buildApiResponse('Order_Status_Result', successfulStatusResult) });

			const res = await client.statusCheck(reqId, { ...order, callbackdata: {} }, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('Successful');
			// raw_response holds CCAvenue's own fields FLAT — the Order_Status_Result
			// envelope is unwrapped and nothing of ours is mixed in.
			expect(res.data.raw_response.Order_Status_Result).toBeUndefined();
			expect(res.data.raw_response.order_bank_response).toBe('Transaction is Successful');
			// order_capt_amt is an orderLookup field — it is never on a tracker reply, so
			// nothing here may depend on it.
			expect(res.data.raw_response.order_capt_amt).toBeUndefined();
			// A captured payment must never carry failure classification.
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
			expect(res.data.failure_message).toBeUndefined();
			expect(res.data.failure_step).toBeUndefined();
		});

		it("honours orderLookup's 'Shipped' as the same captured state", async () => {
			// 'Shipped' is orderLookup's word for exactly what the tracker calls
			// 'Successful' (cross-checked 5/5 by reference_no). This is NOT a claim that
			// the tracker ever emits it — the tracker envelope is reused only because
			// statusCheck has a single status path — it is a claim that whichever word
			// arrives, a captured payment reads as captured.
			axios.post.mockResolvedValueOnce({ data: buildApiResponse('Order_Status_Result', lookupShippedResult) });

			const res = await client.statusCheck(reqId, { ...order, callbackdata: {} }, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('Shipped');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('persists reference_no as a String acquirer_transaction_id when there is no tracking_id', async () => {
			// The API response has no tracking_id at all, and reference_no is a NUMBER.
			// Reading only tracking_id persisted nothing, which left refundOrder — keyed
			// on reference_no — permanently unable to run.
			axios.post.mockResolvedValueOnce({ data: buildApiResponse('Order_Status_Result', successfulStatusResult) });

			const res = await client.statusCheck(reqId, { ...order, callbackdata: {} }, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{ acquirer_transaction_id: String(REFERENCE_NO) }
			);
			expect(res.data.payment_id).toBe('315014681950');
			expect(typeof res.data.payment_id).toBe('string');
			expect(res.data.acquirer_transaction_id).toBe('315014681950');
			// The API calls our reference `order_no`, not `order_id`.
			expect(res.data.payment_ref).toBe('MORD-1');
		});

		it.each(['Initiated', 'Awaited'])('treats %s as pending — not a failure, no failure_* fields', async (status) => {
			// Built from the sparse pending shape on purpose: an unpaid tracker reply has
			// no order_bank_ref_no/order_gtw_id/order_fraud_status at all, so this also
			// proves nothing in the pending path depends on a field that is absent.
			axios.post.mockResolvedValueOnce({
				data: buildApiResponse('Order_Status_Result', pendingStatusResult(status)),
			});

			const res = await client.statusCheck(reqId, { ...order, callbackdata: {} }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe(status);
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
			expect(res.data.failure_message).toBeUndefined();
			expect(res.data.failure_step).toBeUndefined();
		});

		it('classifies Timeout as a terminal acquirer failure', async () => {
			axios.post.mockResolvedValueOnce({
				data: buildApiResponse('Order_Status_Result', pendingStatusResult('Timeout')),
			});

			const res = await client.statusCheck(reqId, { ...order, callbackdata: {} }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('Timeout');
			expect(res.data.failure_source).toBe('ACQUIRER');
		});

		it('handles "No Record Found" as ERROR, never FAILED', async () => {
			// status:1 inside the envelope means CCAvenue has no such order. An order it
			// has not registered yet must not be failed: FAIL outranks CAPTURED in
			// STATUS_PRIORITY and cannot be reversed.
			axios.post.mockResolvedValueOnce({ data: buildApiResponse('Order_Status_Result', notFoundStatusResult) });

			const res = await client.statusCheck(reqId, { ...order, callbackdata: {} }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('ERROR');
			expect(res.data.failure_code).toBe('ORDER_STATUS_NOT_FOUND');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.message).toMatch(/No Record Found/i);
			expect(Order.updateOne).not.toHaveBeenCalled();
		});

		it('surfaces an "Invalid command name" rejection as plaintext, never decrypted', async () => {
			// status=1 means enc_response is PLAINTEXT. Feeding it to the decipher would
			// bury the real reason under a DECRYPT_FAILED.
			const plaintext = 'Invalid command name please refer API document for valid command.';
			axios.post.mockResolvedValueOnce({ data: `status=1&enc_response=${encodeURIComponent(plaintext)}` });

			const res = await client.statusCheck(reqId, { ...order, callbackdata: {} }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('ERROR');
			expect(res.data.message).toBe(plaintext);
			expect(res.data.failure_code).toBe('API_STATUS_1');
			expect(res.data.failure_source).toBe('ACQUIRER');
		});
	});

	describe('statusCheck', () => {
		it('verifies with orderStatusTracker and lets the API override a conflicting callback blob', async () => {
			// The browser-POSTed payload claims Success; CCAvenue says Aborted. The
			// redirect blob is unauthenticated (AES-CBC, no MAC, fixed IV), so the API
			// must win — otherwise a customer can bit-flip themselves a paid order.
			const forged = client._encryptAES(
				client._generateString({
					order_status: 'Success',
					order_id: order.merchant_order_token,
					tracking_id: 'FORGED',
				}),
				credential.WORKING_KEY
			);
			axios.post.mockResolvedValueOnce({
				data: buildApiResponse('Order_Status_Result', {
					order_status: 'Aborted',
					order_id: order.merchant_order_token,
					tracking_id: 'TRK-REAL',
				}),
			});

			const res = await client.statusCheck(reqId, { ...order, callbackdata: { encResp: forged } }, credential);

			expect(axios.post).toHaveBeenCalled();
			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('Aborted');
			expect(res.data.payment_id).toBe('TRK-REAL');
		});

		it('posts status commands to the derived API host, not the checkout host', async () => {
			axios.post.mockResolvedValueOnce({
				data: buildApiResponse('Order_Status_Result', successfulStatusResult),
			});

			await client.statusCheck(reqId, { ...order, acquirer_transaction_id: 'TRK-9', callbackdata: {} }, credential);

			expect(axios.post).toHaveBeenCalledWith(
				'https://apitest.ccavenue.com/apis/servlet/DoWebTrans',
				expect.any(String),
				expect.any(Object)
			);
		});

		it('always sends reference_no when known, because order_no is not unique', async () => {
			// A retry allocates a fresh reference_no under the SAME order_no, and querying
			// by order_no alone was observed answering about a different attempt
			// ('Successful' for an order whose attempt was 'Awaited') — i.e. reporting an
			// unpaid attempt as paid.
			axios.post.mockResolvedValueOnce({
				data: buildApiResponse('Order_Status_Result', successfulStatusResult),
			});

			await client.statusCheck(
				reqId,
				{ ...order, acquirer_transaction_id: String(REFERENCE_NO), callbackdata: {} },
				credential
			);

			const sent = readSentApiPayload();
			expect(sent.reference_no).toBe('315014681950');
			// ALONE, not paired with order_no: CCAvenue answers "No Record Found" when
			// the two disagree, and they can (resolveReferenceNo falls back to
			// temp_order_id, another acquirer's id namespace). A mismatched pair made a
			// genuinely captured payment read as ERROR.
			expect(sent.order_no).toBeUndefined();
			expect(axios.post).toHaveBeenCalledTimes(1);
		});

		it('marks an API-verified reply as coming from DoWebTrans, not the callback', async () => {
			// raw_response is the orderStatusTracker payload here, and status_source says
			// so explicitly. The two payloads are distinguishable by schema too — the API
			// sends order_no/order_amt/order_currncy/reference_no, the callback sends
			// order_id/tracking_id/amount — but a consumer should not have to infer it.
			axios.post.mockResolvedValueOnce({
				data: buildApiResponse('Order_Status_Result', successfulStatusResult),
			});

			const res = await client.statusCheck(
				reqId,
				{ ...order, acquirer_transaction_id: String(REFERENCE_NO), callbackdata: {} },
				credential
			);

			expect(res.data.status_source).toBe('DOWEBTRANS_API');
			// CCAvenue's fields only: no envelope key, and none of ours leaking in.
			expect(res.data.raw_response.Order_Status_Result).toBeUndefined();
			expect(res.data.raw_response.status_source).toBeUndefined();
			expect(res.data.raw_response.status_code).toBeUndefined();
			expect(res.data.raw_response.order_no).toBeDefined();
			expect(res.data.raw_response.reference_no).toBe(REFERENCE_NO);
			expect(res.data.raw_response.tracking_id).toBeUndefined();
			// Every key must be one CCAvenue sent.
			expect(Object.keys(res.data.raw_response).sort()).toEqual(Object.keys(successfulStatusResult).sort());
		});

		it('reports the callback payload unwrapped on the fallback path — there is no envelope', async () => {
			// The callback is a flat key=value blob with no DoWebTrans envelope, so
			// raw_response is that object as-is. status_source is what distinguishes the
			// two; the shape difference is a consequence, not the contract.
			const encResp = client._encryptAES(
				client._generateString({ order_status: 'Success', order_id: 'MORD-1', tracking_id: 'TRK-9' }),
				credential.WORKING_KEY
			);
			axios.post.mockRejectedValueOnce(new Error('ccavenue unreachable'));

			const res = await client.statusCheck(reqId, { ...order, callbackdata: { encResp } }, credential);

			expect(res.data.status_source).toBe('BROWSER_CALLBACK');
			expect(res.data.raw_response.Order_Status_Result).toBeUndefined();
			expect(res.data.raw_response.order_status).toBe('Success');
		});

		it('falls back to an order_no lookup when the stored reference finds nothing', async () => {
			// reference_no is tried first but can be stale or foreign; the order_no keys
			// are the fallback, so a captured payment is still found.
			axios.post
				.mockResolvedValueOnce({ data: buildApiResponse('Order_Status_Result', notFoundStatusResult) })
				.mockResolvedValueOnce({ data: buildApiResponse('Order_Status_Result', successfulStatusResult) });

			const res = await client.statusCheck(
				reqId,
				{ ...order, acquirer_transaction_id: 'FOREIGN-ID-FROM-ANOTHER-ACQUIRER', callbackdata: {} },
				credential
			);

			expect(readSentApiPayload(0)).toEqual({ reference_no: 'FOREIGN-ID-FROM-ANOTHER-ACQUIRER' });
			expect(readSentApiPayload(1)).toEqual({ order_no: order.trans_id });
			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('Successful');
		});

		it("reports the authoritative key's verdict, not a fallback key's transport blip", async () => {
			// Both keys miss: the first (reference_no) verdict is what gets reported, so a
			// definitive "No Record Found" is not masked by a later network error.
			axios.post
				.mockResolvedValueOnce({ data: buildApiResponse('Order_Status_Result', notFoundStatusResult) })
				.mockRejectedValueOnce(new Error('socket hang up'));

			const res = await client.statusCheck(
				reqId,
				{ ...order, acquirer_transaction_id: String(REFERENCE_NO), callbackdata: {} },
				credential
			);

			expect(res.data.status_code).toBe('ERROR');
			expect(res.data.failure_code).toBe('ORDER_STATUS_NOT_FOUND');
			expect(res.data.message).toMatch(/No Record Found/i);
		});

		it('falls back to the stored callback blob when CCAvenue is unreachable', async () => {
			// Build a fake decrypted payload and encrypt it with the same working key
			const plainObj = {
				order_status: 'Success',
				order_id: order.merchant_order_token,
				tracking_id: 'TRK-123',
				status_message: 'Captured successfully',
			};
			const plain = client._generateString(plainObj);
			const encResp = client._encryptAES(plain, credential.WORKING_KEY);

			const ord = {
				...order,
				callbackdata: { encResp },
			};

			const res = await client.statusCheck(reqId, ord, credential);

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'TRK-123' });

			expect(res.success).toBe(true);
			// The consumer must be able to tell this apart from an API-verified reply:
			// the callback blob has no MAC and a fixed IV, so a customer can bit-flip
			// fields in their own copy. Both payloads carry an `order_status`, which makes
			// them easy to confuse by eye.
			expect(res.data.status_source).toBe('BROWSER_CALLBACK');
			expect(res.data).toEqual(
				expect.objectContaining({
					status_code: 'Success',
					payment_ref: plainObj.order_id,
					payment_id: 'TRK-123',
				})
			);
			expect(res.data.raw_response).toBeDefined();
			// Success must never emit failure classification fields.
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_code).toBeUndefined();
			expect(res.data.failure_message).toBeUndefined();
			expect(res.data.failure_step).toBeUndefined();
		});

		it('falls back to the orderStatusTracker API when there is no callback payload', async () => {
			axios.post.mockResolvedValueOnce({
				data: buildApiResponse('Order_Status_Result', {
					status: 0,
					order_status: 'Success',
					order_no: order.merchant_order_token,
					order_id: order.merchant_order_token,
					reference_no: 'TRK-API-1',
					tracking_id: 'TRK-API-1',
				}),
			});

			const res = await client.statusCheck(reqId, { ...order, callbackdata: {} }, credential);

			// Posts the DoWebTrans envelope as urlencoded form fields.
			const [url, bodyStr, config] = axios.post.mock.calls[0];
			expect(url).toMatch(/DoWebTrans$/);
			const form = new URLSearchParams(bodyStr);
			expect(form.get('command')).toBe('orderStatusTracker');
			expect(form.get('access_code')).toBe(credential.ACCESS_CODE);
			expect(form.get('request_type')).toBe('JSON');
			expect(form.get('enc_request')).toBeTruthy();
			expect(config.headers['Content-Type']).toBe('application/x-www-form-urlencoded');

			// With no CCAvenue reference stored yet, the order_no keys are all we have.
			// `trans_id` is tried first because that is what createOrder registers as
			// CCAvenue's order_no; `merchant_order_token` is the legacy fallback for
			// orders created before that change.
			expect(readSentApiPayload()).toEqual({ order_no: order.trans_id });

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('Success');
			expect(res.data.payment_id).toBe('TRK-API-1');
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: order._id }, { acquirer_transaction_id: 'TRK-API-1' });
		});

		it('classifies an API-reported Failure with acquirer failure fields', async () => {
			axios.post.mockResolvedValueOnce({
				data: buildApiResponse('Order_Status_Result', {
					status: 0,
					order_status: 'Failure',
					order_id: order.merchant_order_token,
					status_code: '51',
				}),
			});

			const res = await client.statusCheck(reqId, { ...order, callbackdata: {} }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('Failure');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('51');
		});

		it('reports an ACQUIRER failure when the API rejects the status request, without marking the order FAILED', async () => {
			axios.post.mockResolvedValueOnce({ data: 'status=1&enc_response=Invalid%20access%20code' });

			const res = await client.statusCheck(reqId, { ...order, callbackdata: {} }, credential);

			expect(res.success).toBe(false);
			// 'ERROR', not 'FAILED': FAIL outranks CAPTURED in STATUS_PRIORITY and cannot
			// be reversed, so a rejected status request must never fail a paid order.
			expect(res.data.status_code).toBe('ERROR');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.message).toMatch(/Invalid access code/i);
		});

		it('returns ERROR with MISSING_REFERENCE when neither a callback nor any order reference exists', async () => {
			const ord = { _id: 'OID-2', amount: 100, callbackdata: {} };
			const res = await client.statusCheck(reqId, ord, credential);

			expect(axios.post).not.toHaveBeenCalled();
			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('ERROR');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('MISSING_REFERENCE');
			expect(res.data.failure_step).toBe('PAYMENT_RESPONSE');
		});

		it('catches decryption error and returns ERROR status with OUR_END failure fields', async () => {
			// Provide invalid hex to force decrypt error
			const ord = { ...order, callbackdata: { encResp: 'zzzzzz' } };
			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('ERROR');
			expect(res.data.message).toBeTruthy();
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('STATUS_CHECK_EXCEPTION');
			expect(res.data.failure_step).toBe('PAYMENT_RESPONSE');
		});

		it('classifies Failure as ACQUIRER, keeps status_code untouched and backfills ISO 8583 message', async () => {
			const plainObj = {
				order_status: 'Failure',
				order_id: order.merchant_order_token,
				tracking_id: 'TRK-456',
				status_code: '51',
				status_message: '',
				failure_message: '',
			};
			const encResp = client._encryptAES(client._generateString(plainObj), credential.WORKING_KEY);
			const ord = { ...order, callbackdata: { encResp } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('Failure');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('51');
			expect(res.data.failure_message).toMatch(/Insufficient funds/i);
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('prefers failure_message over ISO backfill for a Failure with an acquirer message', async () => {
			const plainObj = {
				order_status: 'Failure',
				order_id: order.merchant_order_token,
				tracking_id: 'TRK-457',
				status_code: '05',
				failure_message: 'Transaction declined by issuing bank',
			};
			const encResp = client._encryptAES(client._generateString(plainObj), credential.WORKING_KEY);
			const ord = { ...order, callbackdata: { encResp } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('05');
			expect(res.data.failure_message).toBe('Transaction declined by issuing bank');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('classifies Aborted as USER with a customer-abandonment message', async () => {
			const plainObj = {
				order_status: 'Aborted',
				order_id: order.merchant_order_token,
				tracking_id: 'TRK-458',
			};
			const encResp = client._encryptAES(client._generateString(plainObj), credential.WORKING_KEY);
			const ord = { ...order, callbackdata: { encResp } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('Aborted');
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_message).toMatch(/aborted by customer/i);
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('detects 3DS/authentication failure and sets failure_step 3DS', async () => {
			const plainObj = {
				order_status: 'Failure',
				order_id: order.merchant_order_token,
				tracking_id: 'TRK-459',
				failure_message: '3D Secure authentication failed',
			};
			const encResp = client._encryptAES(client._generateString(plainObj), credential.WORKING_KEY);
			const ord = { ...order, callbackdata: { encResp } };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_message).toBe('3D Secure authentication failed');
			expect(res.data.failure_step).toBe('3DS');
		});
	});

	describe('refund', () => {
		const refundableOrder = { ...order, acquirer_transaction_id: 'TRK-999' };

		it('posts refundOrder with reference_no, amount and a unique refund_ref_no', async () => {
			axios.post.mockResolvedValueOnce({
				data: buildApiResponse('Refund_Order_Result', { refund_status: 0, reason: '' }),
			});

			const res = await client.refund(reqId, refundableOrder, credential, 100);

			const form = new URLSearchParams(axios.post.mock.calls[0][1]);
			expect(form.get('command')).toBe('refundOrder');
			const sentPayload = readSentApiPayload();
			expect(sentPayload.reference_no).toBe('TRK-999');
			expect(sentPayload.refund_amount).toBe('100');

			expect(res.success).toBe(true);
			expect(res.refundid).toBe(sentPayload.refund_ref_no);
			expect(res.payment_id).toBe('TRK-999');
		});

		it('never sends a refund_ref_no containing - or _, however the trans_id is shaped', async () => {
			// THE defect that broke every refund: '-' and '_' are both rejected with
			// "Refund reference number should be alphanumeric.", and every one of our
			// trans_ids carries a separator. The old generator embedded trans_id verbatim.
			axios.post.mockResolvedValue({
				data: buildApiResponse('Refund_Order_Result', { refund_status: 0 }),
			});

			for (const transId of ['TXN-1', 'ORD_2026_08_06', 'VTL-PAY-9/7', 'ref#42', '----']) {
				axios.post.mockClear();
				await client.refund(reqId, { ...refundableOrder, trans_id: transId }, credential, 100);

				const sent = readSentApiPayload().refund_ref_no;
				expect(sent).toMatch(/^[A-Za-z0-9]+$/);
				expect(sent).not.toContain('-');
				expect(sent).not.toContain('_');
			}
		});

		it('keeps the refund reference traceable to the order and unique per attempt', async () => {
			axios.post.mockResolvedValue({
				data: buildApiResponse('Refund_Order_Result', { refund_status: 0 }),
			});

			const first = await client.refund(reqId, refundableOrder, credential, 100);
			const second = await client.refund(reqId, refundableOrder, credential, 100);

			// 'TXN-1' → 'TXN1': the separators are stripped, the order stays recognisable.
			expect(first.refundid.startsWith('TXN1')).toBe(true);
			expect(first.refundid).not.toBe(second.refundid);
			expect(first.refundid.length).toBeLessThanOrEqual(30);
		});

		it('accepts a refundOrder reply that has refund_status but no status field', async () => {
			// The observed reply is `{reason, refund_status}` — there is no `status` key,
			// so testing `status === '0'` declined even accepted refunds.
			axios.post.mockResolvedValueOnce({
				data: buildApiResponse('Refund_Order_Result', { refund_status: 0, reason: '' }),
			});

			const res = await client.refund(reqId, refundableOrder, credential, 100);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUND_PENDING');
		});

		it('surfaces the alphanumeric-reference rejection as a failure', async () => {
			axios.post.mockResolvedValueOnce({
				data: buildApiResponse('Refund_Order_Result', {
					reason: 'Refund reference number should be alphanumeric.',
					refund_status: 1,
				}),
			});

			const res = await client.refund(reqId, refundableOrder, credential, 100);

			expect(res.success).toBe(false);
			expect(res.message).toBe('Refund reference number should be alphanumeric.');
			expect(res.error_code).toBe('1');
		});

		it('surfaces a refund_status:1 business rejection as a failure', async () => {
			axios.post.mockResolvedValueOnce({
				data: buildApiResponse('Refund_Order_Result', {
					reason: 'Error in processing request.Reason: Refund not allowed.',
					refund_status: 1,
				}),
			});

			const res = await client.refund(reqId, refundableOrder, credential, 100);

			expect(res.success).toBe(false);
			expect(res.message).toMatch(/Refund not allowed/i);
		});

		it('sends the refund amount in the same units the order was charged in', async () => {
			axios.post.mockResolvedValueOnce({
				data: buildApiResponse('Refund_Order_Result', { status: 0, refund_status: 0 }),
			});

			await client.refund(reqId, refundableOrder, credential, 250.5);

			// Raw path — CCAvenue charges order.amount unconverted (MAJOR units), so
			// refunds must match.
			expect(convertRefundAmount).toHaveBeenCalledWith(250.5, 'CCAVENUE', 'NSL');
		});

		it('reports an unsettled refund as REFUND_PENDING rather than a success', async () => {
			axios.post.mockResolvedValueOnce({
				data: buildApiResponse('Refund_Order_Result', { status: 0, refund_status: 'Initiated' }),
			});

			const res = await client.refund(reqId, refundableOrder, credential, 100);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUND_PENDING');
		});

		it('fails without contacting CCAvenue when the tracking reference is unknown', async () => {
			const res = await client.refund(reqId, { ...order, acquirer_transaction_id: '' }, credential, 100);

			expect(axios.post).not.toHaveBeenCalled();
			expect(res.success).toBe(false);
			expect(res.error_code).toBe('MISSING_REFERENCE');
		});

		it('refunds against a numeric reference_no persisted by a status check', async () => {
			axios.post.mockResolvedValueOnce({
				data: buildApiResponse('Refund_Order_Result', { refund_status: 0 }),
			});

			const res = await client.refund(
				reqId,
				{ ...order, acquirer_transaction_id: String(REFERENCE_NO) },
				credential,
				100
			);

			expect(readSentApiPayload().reference_no).toBe('315014681950');
			expect(res.success).toBe(true);
		});

		it('surfaces a declined refund as a failure', async () => {
			axios.post.mockResolvedValueOnce({
				data: buildApiResponse('Refund_Order_Result', { status: 1, reason: 'Refund amount exceeds balance' }),
			});

			const res = await client.refund(reqId, refundableOrder, credential, 100);

			expect(res.success).toBe(false);
			expect(res.message).toMatch(/exceeds balance/i);
		});

		it('marks the acquirer down only when CCAvenue never answered', async () => {
			const netErr = new Error('socket hang up');
			netErr.isAxiosError = true;
			axios.post.mockRejectedValueOnce(netErr);

			const res = await client.refund(reqId, refundableOrder, credential, 100);

			expect(res.success).toBe(false);
			expect(res.acquirer_down).toBe(true);
		});
	});

	describe('refundStatus', () => {
		it('maps a refunded order to REFUNDED', async () => {
			axios.post.mockResolvedValueOnce({
				data: buildApiResponse('Order_Status_Result', { status: 0, order_status: 'Refunded' }),
			});

			const res = await client.refundStatus(reqId, order, credential, 'RFD-1');

			expect(res.success).toBe(true);
			expect(res.pending).toBe(false);
			expect(res.data.status).toBe('REFUNDED');
			expect(res.data.status_code).toBe('Refunded');
		});

		it("never reads the tracker's 'Successful' as a refund — it is a captured payment", async () => {
			axios.post.mockResolvedValueOnce({ data: buildApiResponse('Order_Status_Result', successfulStatusResult) });

			const res = await client.refundStatus(reqId, order, credential, 'RFD-1');

			expect(res.data.status).toBe('REFUND_PENDING');
			expect(res.pending).toBe(true);
		});

		it("never reads orderLookup's 'Shipped' as a refund either", async () => {
			axios.post.mockResolvedValueOnce({ data: buildApiResponse('Order_Status_Result', lookupShippedResult) });

			const res = await client.refundStatus(reqId, order, credential, 'RFD-1');

			expect(res.data.status).toBe('REFUND_PENDING');
			expect(res.pending).toBe(true);
		});

		it('treats an unknown status as pending, never failed', async () => {
			axios.post.mockResolvedValueOnce({
				data: buildApiResponse('Order_Status_Result', { status: 0, order_status: 'Some New Status' }),
			});

			const res = await client.refundStatus(reqId, order, credential, 'RFD-1');
			expect(res.data.status).toBe('REFUND_PENDING');
		});

		it('treats a lookup failure as pending, never failed', async () => {
			axios.post.mockRejectedValueOnce(new Error('gateway timeout'));

			const res = await client.refundStatus(reqId, order, credential, 'RFD-1');

			expect(res.success).toBe(false);
			expect(res.pending).toBe(true);
			expect(res.data.status).toBe('REFUND_PENDING');
		});

		it('derives refund state from orderStatusTracker, the only refund-visible command', async () => {
			// There is NO per-refund endpoint: refundStatus / orderRefundStatus /
			// getRefundStatus / refundStatusTracker all answer 'Invalid command name'.
			axios.post.mockResolvedValueOnce({
				data: buildApiResponse('Order_Status_Result', { status: 0, order_status: 'Refunded' }),
			});

			await client.refundStatus(reqId, order, credential, 'RFD-1');

			expect(new URLSearchParams(axios.post.mock.calls[0][1]).get('command')).toBe('orderStatusTracker');
		});
	});

	describe('fetchAndUpdateRefunds', () => {
		const pendingRecord = {
			_id: 'RF-1',
			trans_id: order.trans_id,
			amount: 499,
			status: 'REFUND_PENDING',
			remaining_amnt: 499,
		};

		it('settles a pending record once and increments refunded_amount from the record', async () => {
			Refund.find.mockResolvedValueOnce([{ ...pendingRecord }]);

			const res = await client.fetchAndUpdateRefunds(reqId, order, credential, {
				status: 0,
				order_status: 'Refunded',
			});

			expect(res.success).toBe(true);
			expect(res.refunds[0].status).toBe('REFUNDED');
			// The filter must be a true compare-and-set on REFUND_PENDING. Widening it to
			// $in: ['REFUND_PENDING', 'REFUND_FAILED'] (the Airwallex pattern) stops it
			// being a lock at all — see the resurrection test below.
			expect(Refund.updateOne).toHaveBeenCalledWith(
				{ _id: 'RF-1', status: 'REFUND_PENDING' },
				{ status: 'REFUNDED', remaining_amnt: 0 }
			);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{ status: 'REFUNDED', $inc: { refunded_amount: 499 } }
			);
		});

		it('does not increment refunded_amount when another poll already settled the record', async () => {
			Refund.find.mockResolvedValueOnce([{ ...pendingRecord }]);
			Refund.updateOne.mockResolvedValueOnce({ modifiedCount: 0 });

			await client.fetchAndUpdateRefunds(reqId, order, credential, { status: 0, order_status: 'Refunded' });

			expect(Order.updateOne).not.toHaveBeenCalled();
		});

		it('never resurrects a declined refund when a second refund turns the order Refunded', async () => {
			// CCAvenue reports refunds only at ORDER level. Refund A was declined; the
			// merchant retried with refund B, which settled. The order-level 'Refunded'
			// belongs to B alone — crediting A as well would double-count refunded_amount
			// and leave two REFUNDED rows for one refund.
			const declined = {
				_id: 'RF-A',
				trans_id: order.trans_id,
				amount: 499,
				status: 'REFUND_FAILED',
				remaining_amnt: 499,
			};
			Refund.find.mockResolvedValueOnce([declined, { ...pendingRecord, _id: 'RF-B' }]);

			await client.fetchAndUpdateRefunds(reqId, order, credential, { status: 0, order_status: 'Refunded' });

			expect(Refund.updateOne).toHaveBeenCalledTimes(1);
			expect(Refund.updateOne).toHaveBeenCalledWith(
				{ _id: 'RF-B', status: 'REFUND_PENDING' },
				{ status: 'REFUNDED', remaining_amnt: 0 }
			);
			expect(Order.updateOne).toHaveBeenCalledTimes(1);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{ status: 'REFUNDED', $inc: { refunded_amount: 499 } }
			);
		});

		it('keeps a record pending on an order-level partial refund instead of failing it', async () => {
			// An order-level partial state does not say which record the money belongs
			// to. Marking the record REFUND_FAILED would be worse than useless: the
			// money HAS left the merchant, and a REFUND_FAILED order is refundable
			// again, so support would refund the same amount twice.
			Refund.find.mockResolvedValueOnce([{ ...pendingRecord }]);

			const res = await client.fetchAndUpdateRefunds(reqId, order, credential, {
				status: 0,
				order_status: 'Partially Refunded',
			});

			expect(res.refunds[0].status).toBe('REFUND_PENDING');
			expect(Refund.updateOne).not.toHaveBeenCalled();
			expect(Order.updateOne).not.toHaveBeenCalled();
		});

		it.each(['Successful', 'Shipped', 'Success'])(
			'never treats %s as a refund — every one of them means the payment settled',
			async (orderStatus) => {
				// All three vocabularies' captured word. Counting any of them as a refund
				// would credit refunded_amount for a capture and fabricate a completed
				// refund out of a payment.
				Refund.find.mockResolvedValueOnce([{ ...pendingRecord }]);

				const res = await client.fetchAndUpdateRefunds(reqId, order, credential, {
					status: 0,
					order_status: orderStatus,
				});

				expect(res.refunds[0].status).toBe('REFUND_PENDING');
				expect(Order.updateOne).not.toHaveBeenCalled();
			}
		);

		it("reports CCAvenue's status_code with its casing intact, so status_mapping can match it", async () => {
			// The bug this guards: acquirer_status was upper-cased, so a captured order
			// with a pending refund reported status_code 'SUCCESSFUL'. order/service.js
			// resolves order status via status_mapping.find(e => e.aqcode === status_code),
			// an EXACT compare, so nothing matched — the live API confirmed the payment
			// and the order still never left its previous status. Observed end to end
			// against the sandbox on order SR_AB964.
			Refund.find.mockResolvedValueOnce([{ ...pendingRecord }]);

			const res = await client.fetchAndUpdateRefunds(reqId, order, credential, {
				status: 0,
				order_status: 'Successful',
			});

			expect(res.refunds[0].acquirer_status).toBe('Successful');
			expect(res.refunds[0].acquirer_status).not.toBe('SUCCESSFUL');
		});

		it('surfaces that untouched casing as the order status_code on a refund poll', async () => {
			// The full chain statusCheck -> _resolveRefundFinalStatus -> status_code.
			axios.post.mockResolvedValueOnce({
				data: buildApiResponse('Order_Status_Result', successfulStatusResult),
			});
			Refund.find.mockResolvedValue([{ ...pendingRecord }]);

			const res = await client.statusCheck(
				reqId,
				{ ...order, acquirer_transaction_id: String(REFERENCE_NO), refundCheck: true, callbackdata: {} },
				credential
			);

			expect(res.data.status_code).toBe('Successful');
		});
	});

	describe('webhook', () => {
		const buildNotification = (fields, workingKey = credential.WORKING_KEY) => ({
			body: { encResp: client._encryptAES(client._generateString(fields), workingKey) },
			headers: {},
		});

		it('verifies and normalises a successful notification', async () => {
			const res = await client.webhook(
				reqId,
				buildNotification({ order_status: 'Success', order_id: 'MORD-1', tracking_id: 'TRK-777' }),
				credential
			);

			expect(res.verified).toBe(true);
			expect(res.success).toBe(true);
			expect(res.transaction_id).toBe('TRK-777');
			expect(res.data.status_code).toBe('Success');
			expect(res.data.payment_ref).toBe('MORD-1');
		});

		it.each(['Successful', 'Shipped'])(
			'tolerates an API-vocabulary notification (%s) if one arrives shaped that way',
			async (orderStatus) => {
				// The webhook payload shape is UNVERIFIED — no sandbox webhook could be
				// triggered without a completed card payment. It is treated as the callback
				// vocabulary, but an API word plus a reference_no must still resolve rather
				// than read as an unpaid order.
				const res = await client.webhook(
					reqId,
					buildNotification({ order_status: orderStatus, order_no: 'MORD-1', reference_no: REFERENCE_NO }),
					credential
				);

				expect(res.verified).toBe(true);
				expect(res.success).toBe(true);
				expect(res.transaction_id).toBe('315014681950');
				expect(res.data.payment_ref).toBe('MORD-1');
			}
		);

		it('classifies a failed notification without reporting success', async () => {
			const res = await client.webhook(
				reqId,
				buildNotification({ order_status: 'Failure', order_id: 'MORD-1', tracking_id: 'TRK-778', status_code: '05' }),
				credential
			);

			expect(res.verified).toBe(true);
			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('05');
		});

		it('does not classify a pending notification as a failure', async () => {
			const res = await client.webhook(
				reqId,
				buildNotification({ order_status: 'Initiated', order_id: 'MORD-1', tracking_id: 'TRK-780' }),
				credential
			);

			expect(res.verified).toBe(true);
			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_message).toBeUndefined();
		});

		it('rejects a payload that does not decrypt under the merchant key', async () => {
			const res = await client.webhook(
				reqId,
				buildNotification({ order_status: 'Success' }, 'a_different_key'),
				credential
			);

			expect(res.verified).toBe(false);
			expect(res.success).toBe(false);
			expect(res.message).toMatch(/failed verification/i);
		});

		it('resolves the merchant from the dispatcher-supplied candidate keys', async () => {
			const envelope = buildNotification({ order_status: 'Success', order_id: 'MORD-1', tracking_id: 'TRK-779' });
			envelope.WORKING_KEYS = ['wrong_key_1', credential.WORKING_KEY];

			const res = await client.webhook(reqId, envelope, undefined);

			expect(res.verified).toBe(true);
			expect(res.transaction_id).toBe('TRK-779');
		});

		it('reports unverified when no working key is available at all', async () => {
			const res = await client.webhook(reqId, buildNotification({ order_status: 'Success' }), undefined);

			expect(res.verified).toBe(false);
			expect(res.message).toMatch(/working key unavailable/i);
		});

		it('reports unverified when no payload is present', async () => {
			const res = await client.webhook(reqId, { body: {}, headers: {} }, credential);

			expect(res.verified).toBe(false);
			expect(res.message).toMatch(/No CCAvenue payload/i);
		});
	});

	describe('_resolveApiUrl', () => {
		it('prefers the STATUS_URL credential over everything else', () => {
			expect(
				client._resolveApiUrl({
					...credential,
					STATUS_URL: 'https://apitest.ccavenue.com/apis/servlet/DoWebTrans',
					API_URL: 'https://wrong.example/api',
				})
			).toBe('https://apitest.ccavenue.com/apis/servlet/DoWebTrans');
		});

		it('falls back to API_URL for merchants configured before STATUS_URL existed', () => {
			expect(
				client._resolveApiUrl({ ...credential, API_URL: 'https://api.ccavenue.com/apis/servlet/DoWebTrans' })
			).toBe('https://api.ccavenue.com/apis/servlet/DoWebTrans');
		});

		it('derives the sandbox API host from a test checkout URL', () => {
			// The API host is NOT the checkout host — posting a command to
			// test.ccavenue.com 404s.
			expect(client._resolveApiUrl(credential)).toBe('https://apitest.ccavenue.com/apis/servlet/DoWebTrans');
		});

		it('derives the production API host from a secure checkout URL', () => {
			expect(
				client._resolveApiUrl({ ...credential, URL: 'https://secure.ccavenue.com/transaction/transaction.do' })
			).toBe('https://api.ccavenue.com/apis/servlet/DoWebTrans');
		});

		it('preserves a non-India checkout domain instead of defaulting to India production', () => {
			expect(client._resolveApiUrl({ ...credential, URL: 'https://test.ccavenue.ae/transaction/transaction.do' })).toBe(
				'https://apitest.ccavenue.ae/apis/servlet/DoWebTrans'
			);
		});

		it('returns an empty endpoint rather than guessing when no URL is usable', () => {
			expect(client._resolveApiUrl({})).toBe('');
			expect(client._resolveApiUrl({ URL: 'not a url' })).toBe('');
		});
	});

	describe('DoWebTrans envelope', () => {
		it('sends exactly the five documented fields and no version', async () => {
			axios.post.mockResolvedValueOnce({
				data: buildApiResponse('Order_Status_Result', successfulStatusResult),
			});

			await client.statusCheck(reqId, { ...order, acquirer_transaction_id: 'TRK-9', callbackdata: {} }, credential);

			const posted = new URLSearchParams(axios.post.mock.calls[0][1]);
			expect([...posted.keys()].sort()).toEqual([
				'access_code',
				'command',
				'enc_request',
				'request_type',
				'response_type',
			]);
			expect(posted.get('command')).toBe('orderStatusTracker');
			// `version=1.2` is not rejected — it silently drops the result envelope.
			expect(posted.has('version')).toBe(false);
		});
	});
});
