# Add Seamless Acquirer Integration

## When to Use

Use this skill when adding a new **seamless** (server-to-server) payment gateway integration. Seamless means PayFlow collects the card data on its own checkout page, encrypts it, sends it S2S to the acquirer, and handles 3DS/redirect flows.

## Prerequisites

Before starting, you need from the acquirer:
1. **API documentation** — endpoints for create payment (S2S with card), status check, refund, webhook format
2. **Test credentials** — API keys, merchant IDs, secrets for sandbox
3. **3DS handling** — how the acquirer returns 3DS challenge URLs (redirect vs iframe vs SDK)
4. **Status mapping** — which response codes mean success/failure/pending/3DS

## Architecture Overview

```
1. GET /core/capture/:orderId
   → captureOrder() detects SEAMLESS mode
   → Renders PayFlow checkout page (seamless.ejs)

2. Customer fills card on PayFlow's page
   → checkout.js encrypts payload (AES-CBC via CryptoUtils)
   → POST /api/payment/seamless/:orderId with { payload: encrypted }

3. Backend decrypts → calls YOUR_ACQUIRER.createOrder() S2S
   → Three possible outcomes:
     a) Direct success → redirect to merchant success_url
     b) 3DS challenge → return redirect URL or render 3DS page
     c) Failure → redirect to merchant fail_url

4. If 3DS needed:
   → Response includes { action_url } or { view_name: 'ngenius_3ds', ... }
   → Customer completes 3DS authentication
   → Acquirer redirects to /core/payment/response/:id
   → PayFlow calls statusCheck() to confirm

5. Final redirect to merchant success_url or fail_url
```

## Files You Will Create/Modify

| Action | File | Purpose |
|--------|------|---------|
| CREATE | `src/modules/payment/acquirers/<name>/seamless/index.js` | Client implementation |
| CREATE | `src/modules/payment/acquirers/<name>/seamless/<name>SL.test.js` | Jest tests |
| MODIFY | `src/modules/payment/acquirers/acqNames.js` | Add to AcqName enum (if new acquirer) |
| MODIFY | `src/modules/payment/acquirers/RegisterAcquirers.js` | Import + register seamless client |

## Step-by-Step Instructions

### Step 1: Add AcqName Enum (if new acquirer)

If the acquirer doesn't already exist in `acqNames.js`, add it alphabetically:

```js
const AcqName = Object.freeze({
    // ... existing entries ...
    yourname: 'YOURNAME',
    // ...
});
```

If the acquirer already has a non-seamless entry, skip this — the same `AcqName` is shared.

### Step 2: Create the Client Directory

```bash
mkdir -p src/modules/payment/acquirers/<name>/seamless
```

### Step 3: Implement the Client

Create `src/modules/payment/acquirers/<name>/seamless/index.js`.

**Key difference from non-seamless:** In seamless mode, `createOrder` receives card data in `order.payment_method_details.card_details` and must send it S2S to the acquirer. The response must handle 3DS redirects.


#### Complete Client Template

```js
const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { StepStatus } = require('../../../../../types/stepStatus.js');
const {
	FAILURE_SOURCES,
	FAILURE_STEPS,
	normalizeFailure,
	toStatusFailureFields,
} = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

// ─── Acquirer-specific status arrays ───────────────────────────────────────
const SUCCESS_STATUSES = ['captured', 'paid', 'completed', 'success', 'approved'];
const PENDING_STATUSES = ['pending', 'processing', 'in_progress', 'requires_action'];
const THREE_DS_STATUSES = ['3ds_required', 'requires_action', 'awaiting_3ds', 'challenge'];
const FAILURE_STATUSES = ['failed', 'declined', 'expired', 'error', 'rejected'];

/**
 * Classifies an acquirer failure into the standard failure shape.
 */
function classifyAcquirerFailure(responseData = {}, defaultStep = FAILURE_STEPS.AUTHORIZATION) {
	const status = String(responseData.status || '').toLowerCase();
	const code = responseData.error_code || responseData.response_code || responseData.code || null;
	const message = responseData.error_message || responseData.message || `Payment ${status || 'failed'}`;
	const is3dsFailure = /3-?d(s|\s?secure)|authenticat|otp/i.test(message || '');

	return {
		source: FAILURE_SOURCES.ACQUIRER,
		code,
		message,
		step: is3dsFailure ? FAILURE_STEPS.THREE_DS : defaultStep,
	};
}

class YournameSeamlessClient extends IAcquirerClient {
	// ═══════════════════════════════════════════════════════════════════════════
	// createOrder — Collect card S2S, handle 3DS redirect
	// ═══════════════════════════════════════════════════════════════════════════
	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			const pt = order.payment_method_details?.type;

			// ── 1. Validate payment type ─────────────────────────────────────
			if (pt !== 'CARD') {
				return {
					status: false,
					type: viewTypes.RENDER,
					render_data: { view_name: 'error', message: `Seamless supports CARD only, got ${pt}` },
				};
			}

			// ── 2. Extract card details ──────────────────────────────────────
			const cd = order.payment_method_details.card_details;
			const [expMonth, expYearRaw] = cd.exp_date.replace(/\s+/g, '').split('/');
			let expYear = parseInt(expYearRaw, 10);
			if (expYearRaw.length === 2) {
				const currentCentury = Math.floor(new Date().getFullYear() / 100) * 100;
				expYear = currentCentury + expYear;
			}

			// ── 3. Build the S2S payment payload ─────────────────────────────
			const payload = {
				amount: Number(order.amount),             // adjust per acquirer (minor/major units)
				currency: (order.curr_code || '').toUpperCase(),
				reference: order.trans_id,
				description: order.desc || '',
				card: {
					number: String(cd.card_number || '').replace(/\s+/g, ''),
					expiry_month: parseInt(expMonth, 10),
					expiry_year: expYear,
					cvv: cd.card_cvv,
					holder_name: cd.card_holder_name || `${order.customer_first_name} ${order.customer_last_name}`.trim(),
				},
				customer: {
					email: order.customer_email,
					phone: order.customer_mobile,
					name: `${order.customer_first_name} ${order.customer_last_name}`.trim(),
				},
				// 3DS must be enabled for card payments
				three_ds: { enabled: true },
				// Callback URL for 3DS redirect completion
				return_url: `${appUrl}/core/payment/response/${order._id}`,
			};

			// ── 4. Call the acquirer API (S2S) ───────────────────────────────
			const response = await axios.post(
				`${credential.BASE_URL}/payments`,
				payload,
				{
					headers: {
						'Content-Type': 'application/json',
						Authorization: `Bearer ${credential.API_KEY}`,
					},
					metadata: {
						reqId,
						order,
						name: AcqName.yourname,
						type: Type.seamless,
						steps: Steps.createOrder,
						evaluateResponse: (responseData) => {
							const status = String(responseData?.status || '').toLowerCase();
							if (SUCCESS_STATUSES.includes(status)) {
								return { customStatusCode: StepStatus.SUCCESS };
							} else if (THREE_DS_STATUSES.includes(status)) {
								return { customStatusCode: StepStatus.THREE_DS_REQUIRED };
							}
							return { customStatusCode: StepStatus.FAIL };
						},
					},
				}
			);

			const resp = response.data;
			const status = String(resp.status || '').toLowerCase();

			// ── 5. Store acquirer reference ──────────────────────────────────
			await Order.updateOne(
				{ _id: order._id },
				{ temp_order_id: resp.payment_id || resp.id }
			);

			// ── 6a. Direct success (no 3DS needed) ──────────────────────────
			if (SUCCESS_STATUSES.includes(status)) {
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: `${appUrl}/core/payment/response/${order._id}`,
				};
			}

			// ── 6b. 3DS required — return redirect URL ──────────────────────
			const redirectUrl = resp.redirect_url || resp.three_ds_url || resp._links?.redirect?.href;
			if (redirectUrl) {
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: redirectUrl,
				};
			}

			// ── 6c. Failure — no redirect and not success ────────────────────
			const failureInput = classifyAcquirerFailure(resp, FAILURE_STEPS.CREATE_ORDER);
			try {
				await Order.updateOne(
					{ _id: order._id },
					{ failure_reason: normalizeFailure(failureInput) }
				);
			} catch (_dbErr) {
				console.error('Failed to persist failure_reason:', _dbErr);
			}

			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: { view_name: 'error', message: failureInput.message },
			};
		} catch (err) {
			console.error('YournameSeamlessClient createOrder error:', err);
			const acquirerDown = Boolean(err.isAxiosError && !err.response);
			const message = err.response?.data?.message || err.message || 'Payment failed';

			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							source: acquirerDown ? FAILURE_SOURCES.OUR_END : FAILURE_SOURCES.ACQUIRER,
							code: String(err.response?.status || 'CREATE_ORDER_EXCEPTION'),
							message,
							step: FAILURE_STEPS.CREATE_ORDER,
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist failure_reason:', _dbErr);
			}

			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: { view_name: 'error', message },
				acquirer_down: acquirerDown,
			};
		}
	}
```


```js (continued)
	// ═══════════════════════════════════════════════════════════════════════════
	// statusCheck — Verify payment status after 3DS redirect back
	// ═══════════════════════════════════════════════════════════════════════════
	async statusCheck(reqId, order, credential) {
		const paymentRef = order.temp_order_id || order.acquirer_transaction_id;

		if (!paymentRef) {
			return {
				success: false,
				data: {
					status_code: 'FAILED',
					payment_ref: order._id,
					message: 'No payment reference for status check',
					...toStatusFailureFields({
						source: FAILURE_SOURCES.OUR_END,
						code: 'NO_PAYMENT_REF',
						message: 'Missing acquirer transaction reference',
						step: FAILURE_STEPS.STATUS_CHECK,
					}),
				},
			};
		}

		try {
			const response = await axios.get(
				`${credential.BASE_URL}/payments/${paymentRef}`,
				{
					headers: {
						'Content-Type': 'application/json',
						Authorization: `Bearer ${credential.API_KEY}`,
					},
					metadata: {
						reqId,
						order,
						name: AcqName.yourname,
						type: Type.seamless,
						steps: Steps.statusCheck,
						evaluateResponse: (responseData) => {
							const status = String(responseData?.status || '').toLowerCase();
							if (SUCCESS_STATUSES.includes(status)) {
								return { customStatusCode: StepStatus.STATUS_SUCCESS };
							} else if (FAILURE_STATUSES.includes(status)) {
								return { customStatusCode: StepStatus.STATUS_FAIL };
							}
							return { customStatusCode: StepStatus.STATUS_PENDING };
						},
					},
				}
			);

			const resp = response.data;
			const status = String(resp.status || '').toLowerCase();

			// Build failure details only for terminal failure states
			let failureDetails = {};
			if (FAILURE_STATUSES.includes(status)) {
				failureDetails = toStatusFailureFields(classifyAcquirerFailure(resp));
			}

			return {
				success: true,
				data: {
					status_code: resp.status,
					payment_ref: order._id,
					payment_id: resp.payment_id || paymentRef,
					payment_type: resp.payment_method || resp.card_type || '',
					acquirer_transaction_id: resp.payment_id || paymentRef,
					message: resp.message || `Payment ${resp.status}`,
					raw_response: resp,
					...failureDetails,
				},
			};
		} catch (err) {
			console.error('YournameSeamlessClient statusCheck error:', err);
			return {
				success: false,
				data: {
					status_code: 'STATUS_CHECK_ERROR',
					message: err.message || 'Status check failed',
					raw_response: err.response?.data || { error: err.message },
				},
			};
		}
	}

	// ═══════════════════════════════════════════════════════════════════════════
	// refund — Process full or partial refund
	// ═══════════════════════════════════════════════════════════════════════════
	async refund(reqId, order, credential, refundAmount) {
		try {
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.yourname, Type.seamless);
			const paymentId = order.temp_order_id || order.acquirer_transaction_id;

			if (!paymentId) {
				return {
					success: false,
					status_code: 'REFUND_FAILED',
					message: 'No acquirer transaction ID for refund',
				};
			}

			const response = await axios.post(
				`${credential.BASE_URL}/payments/${paymentId}/refunds`,
				{ amount: convertedAmount },
				{
					headers: {
						'Content-Type': 'application/json',
						Authorization: `Bearer ${credential.API_KEY}`,
					},
					metadata: {
						reqId,
						order,
						name: AcqName.yourname,
						type: Type.seamless,
						steps: Steps.refundOrder,
						evaluateResponse: (responseData) => {
							const st = String(responseData?.status || '').toLowerCase();
							if (st === 'processed' || st === 'refunded' || st === 'succeeded') {
								return { customStatusCode: StepStatus.REFUND_SUCCESS };
							} else if (st === 'pending') {
								return { customStatusCode: StepStatus.REFUND_PENDING };
							}
							return { customStatusCode: StepStatus.REFUND_FAIL };
						},
					},
				}
			);

			const resp = response.data;
			const refundStatus = String(resp.status || '').toLowerCase();

			if (['processed', 'refunded', 'succeeded'].includes(refundStatus)) {
				return { success: true, status_code: 'REFUNDED', refundid: resp.refund_id || resp.id, raw_response: resp };
			} else if (refundStatus === 'pending') {
				return { success: true, status_code: 'REFUND_PENDING', refundid: resp.refund_id || resp.id, raw_response: resp };
			}

			return { success: false, status_code: 'REFUND_FAILED', message: resp.message || 'Refund failed', raw_response: resp };
		} catch (err) {
			console.error('YournameSeamlessClient refund error:', err);
			return {
				success: false,
				status_code: 'REFUND_FAILED',
				message: err.response?.data?.message || err.message,
				raw_response: err.response?.data || null,
			};
		}
	}

	// ═══════════════════════════════════════════════════════════════════════════
	// webhook — Handle async notifications from acquirer
	// ═══════════════════════════════════════════════════════════════════════════
	async webhook(webhookData) {
		const acquirerName = `${AcqName.yourname}_${Type.seamless}`;
		try {
			const event = webhookData?.event || webhookData?.type;
			const paymentEntity = webhookData?.data || webhookData?.payload;

			if (!event || !paymentEntity) {
				return {
					status: false,
					message: 'Invalid webhook data received',
					raw_response: webhookData,
					acqName: acquirerName,
				};
			}

			let status_code = '';
			switch (event) {
				case 'payment.captured':
				case 'payment.success':
					status_code = 'CAPTURED';
					break;
				case 'payment.authorized':
					status_code = 'AUTHORIZED';
					break;
				case 'payment.failed':
					status_code = 'FAIL';
					break;
				case 'payment.cancelled':
					status_code = 'CANCEL';
					break;
				case 'refund.success':
				case 'refund.processed':
					status_code = 'REFUNDED';
					break;
				default:
					status_code = 'PENDING';
			}

			const transactionId = paymentEntity.order_id || paymentEntity.reference;
			const paymentId = paymentEntity.payment_id || paymentEntity.id;

			const updateFields = { status: status_code };
			if (status_code === 'FAIL' || status_code === 'CANCEL') {
				updateFields.failure_reason = normalizeFailure({
					source: status_code === 'CANCEL' ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
					code: paymentEntity.error_code || event,
					message: paymentEntity.error_message || `Payment ${event}`,
					step: FAILURE_STEPS.WEBHOOK,
				});
			}

			const order = await Order.findOneAndUpdate(
				{
					$or: [
						{ trans_id: transactionId },
						{ acquirer_transaction_id: paymentId },
						{ temp_order_id: paymentId },
					],
				},
				{ $set: updateFields },
				{ new: true, lean: true }
			);

			if (!order) {
				return { status: false, message: 'Order not found', acqName: acquirerName, req_body: webhookData };
			}

			return {
				status: true,
				order,
				status_code,
				amount: paymentEntity.amount || '',
				transaction_id: order.trans_id || '',
				pay_id: paymentId || '',
				req_body: webhookData,
				acqName: acquirerName,
			};
		} catch (error) {
			return { status: false, message: error.message, raw_response: webhookData, acqName: acquirerName };
		}
	}
}

module.exports = { YournameSeamlessClient };
```


### Step 4: Register the Acquirer

In `src/modules/payment/acquirers/RegisterAcquirers.js`:

**4a. Add the import (alphabetical order):**

```js
const { YournameSeamlessClient } = require('./yourname/seamless/index.js');
```

**4b. Add the register call inside `registerAcquirers()`:**

```js
AcquirerFactory.register('YOURNAME_SEAMLESS', new YournameSeamlessClient());
```

**Registry key format:** `<UPPERCASE_ACQNAME>_SEAMLESS`

### Step 5: Write the Jest Test

Create `src/modules/payment/acquirers/<name>/seamless/<name>SL.test.js`.

#### Test Template

```js
const { YournameSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({
	updateOne: jest.fn(),
	findOneAndUpdate: jest.fn(),
}));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://test.payflow.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({ convertRefundAmount: jest.fn((amt) => amt) }));

describe('YournameSeamlessClient', () => {
	let client;
	const reqId = 'REQ-SL-001';
	const credential = {
		API_KEY: 'test_api_key',
		BASE_URL: 'https://sandbox.yourname.com/api',
	};
	const order = {
		_id: 'ORDER-001',
		trans_id: 'TXN-001',
		curr_code: 'USD',
		amount: 10000,
		desc: 'Test order',
		customer_email: 'test@example.com',
		customer_mobile: '+1234567890',
		customer_first_name: 'John',
		customer_last_name: 'Doe',
		temp_order_id: 'ACQ-PAY-001',
		acquirer_transaction_id: 'ACQ-PAY-001',
		payment_method_details: {
			type: 'CARD',
			card_details: {
				card_number: '4242424242424242',
				exp_date: '12/26',
				card_cvv: '123',
				card_holder_name: 'John Doe',
			},
		},
	};

	beforeEach(() => {
		client = new YournameSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('rejects non-CARD payment types', async () => {
			const upiOrder = { ...order, payment_method_details: { type: 'UPI' } };

			const res = await client.createOrder(reqId, upiOrder, null, credential);

			expect(res.status).toBe(false);
			expect(res.render_data.message).toMatch(/CARD only/);
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('returns redirect to response handler on direct success', async () => {
			axios.post.mockResolvedValueOnce({
				data: { status: 'captured', payment_id: 'PAY-001' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(true);
			expect(res.action_url).toBe('https://test.payflow.com/core/payment/response/ORDER-001');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{ temp_order_id: 'PAY-001' }
			);
		});

		it('returns 3DS redirect URL when acquirer requires authentication', async () => {
			axios.post.mockResolvedValueOnce({
				data: {
					status: '3ds_required',
					payment_id: 'PAY-002',
					redirect_url: 'https://acs.bank.com/3ds/challenge',
				},
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(true);
			expect(res.action_url).toBe('https://acs.bank.com/3ds/challenge');
		});

		it('persists failure_reason and returns error on decline', async () => {
			axios.post.mockResolvedValueOnce({
				data: { status: 'declined', error_code: 'INSUFFICIENT_FUNDS', message: 'Not enough balance' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(false);
			expect(res.render_data.view_name).toBe('error');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{ failure_reason: expect.objectContaining({ source: 'ACQUIRER' }) }
			);
		});

		it('detects acquirer_down on network error', async () => {
			const err = new Error('ECONNREFUSED');
			err.isAxiosError = true;
			err.response = undefined;
			axios.post.mockRejectedValueOnce(err);

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.status).toBe(false);
			expect(res.acquirer_down).toBe(true);
		});
	});

	describe('statusCheck', () => {
		it('returns success with payment details for captured status', async () => {
			axios.get.mockResolvedValueOnce({
				data: { status: 'captured', payment_id: 'PAY-001', payment_method: 'visa' },
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('captured');
			expect(res.data.payment_id).toBe('PAY-001');
		});

		it('includes failure classification for declined payments', async () => {
			axios.get.mockResolvedValueOnce({
				data: { status: 'declined', error_code: 'CARD_DECLINED', message: 'Declined by issuer' },
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(true);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('CARD_DECLINED');
		});

		it('returns OUR_END failure when no payment ref exists', async () => {
			const orderNoRef = { ...order, temp_order_id: undefined, acquirer_transaction_id: undefined };

			const res = await client.statusCheck(reqId, orderNoRef, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('OUR_END');
			expect(axios.get).not.toHaveBeenCalled();
		});
	});

	describe('refund', () => {
		it('returns REFUNDED for successful refund', async () => {
			axios.post.mockResolvedValueOnce({
				data: { status: 'processed', refund_id: 'RF-001' },
			});

			const res = await client.refund(reqId, order, credential, 5000);

			expect(res.success).toBe(true);
			expect(res.status_code).toBe('REFUNDED');
			expect(res.refundid).toBe('RF-001');
			expect(convertRefundAmount).toHaveBeenCalledWith(5000, 'YOURNAME', 'SL');
		});

		it('fails without payment reference', async () => {
			const orderNoId = { ...order, temp_order_id: undefined, acquirer_transaction_id: undefined };

			const res = await client.refund(reqId, orderNoId, credential, 5000);

			expect(res.success).toBe(false);
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('webhook', () => {
		it('processes payment.captured webhook and updates order', async () => {
			Order.findOneAndUpdate.mockResolvedValueOnce({ _id: 'ORDER-001', trans_id: 'TXN-001' });

			const res = await client.webhook({
				event: 'payment.captured',
				data: { order_id: 'TXN-001', payment_id: 'PAY-001', amount: 10000 },
			});

			expect(res.status).toBe(true);
			expect(res.status_code).toBe('CAPTURED');
		});

		it('returns false for invalid webhook structure', async () => {
			const res = await client.webhook({});

			expect(res.status).toBe(false);
		});

		it('persists failure_reason for payment.failed webhooks', async () => {
			Order.findOneAndUpdate.mockResolvedValueOnce({ _id: 'ORDER-001', trans_id: 'TXN-001' });

			await client.webhook({
				event: 'payment.failed',
				data: { order_id: 'TXN-001', payment_id: 'PAY-001', error_code: 'DECLINED' },
			});

			const updateCall = Order.findOneAndUpdate.mock.calls[0];
			expect(updateCall[1].$set.failure_reason).toEqual(
				expect.objectContaining({ source: 'ACQUIRER', step: 'WEBHOOK' })
			);
		});
	});
});
```

### Step 6: Verify

```bash
# Run your test
npx jest src/modules/payment/acquirers/<name>/seamless/<name>SL.test.js

# Lint
npm run lintfix && npm run lint
```


---

## Key Differences from Non-Seamless

| Aspect | Non-Seamless | Seamless |
|--------|-------------|----------|
| Card collection | On acquirer's hosted page | On PayFlow's checkout page |
| `createOrder` receives | Order details only | Order + `payment_method_details.card_details` |
| `createOrder` returns | Redirect URL or POST form | 3DS redirect URL or direct success |
| 3DS handling | Handled by acquirer page | PayFlow must parse + redirect to ACS URL |
| Return shape | `{ success, render_type, render_data }` | `{ status, type, action_url }` or `{ status, type, render_data }` |
| Registry key suffix | `_NONSEAMLESS` | `_SEAMLESS` |
| Type enum | `Type.nonseamless` ("NSL") | `Type.seamless` ("SL") |

### createOrder Return Shape (Seamless-specific)

```js
// Direct success → redirect to PayFlow's response handler
{
    status: true,
    type: viewTypes.POST_FORM,
    form: '',
    method: 'get',
    action_url: `${appUrl}/core/payment/response/${order._id}`,
}

// 3DS required → redirect to acquirer's 3DS page
{
    status: true,
    type: viewTypes.POST_FORM,
    form: '',
    method: 'get',
    action_url: 'https://acs.bank.com/3ds/authenticate?session=xxx',
}

// Failure → render error page
{
    status: false,
    type: viewTypes.RENDER,
    render_data: { view_name: 'error', message: 'Payment declined' },
}
```

---

## Key Conventions & Rules

### Card Data Access

Card details arrive decrypted in the order object:

```js
const cd = order.payment_method_details.card_details;
// cd.card_number    → "4242424242424242"
// cd.exp_date       → "12/26" or "12/2026"
// cd.card_cvv       → "123"
// cd.card_holder_name → "John Doe"
```

**NEVER log raw card data.** Only use in-memory for the S2S API call.

### Expiry Date Parsing

Always handle both 2-digit and 4-digit year:

```js
const [expMonth, expYearRaw] = cd.exp_date.replace(/\s+/g, '').split('/');
let expYear = parseInt(expYearRaw, 10);
if (expYearRaw.length === 2) {
    const currentCentury = Math.floor(new Date().getFullYear() / 100) * 100;
    expYear = currentCentury + expYear;
}
```

### 3DS Redirect Detection

Check multiple possible fields for the redirect URL:

```js
const redirectUrl = resp.redirect_url
    || resp.three_ds_url
    || resp._links?.redirect?.href
    || resp.next_action?.redirect_to_url?.url;
```

### Axios Metadata (MANDATORY)

```js
metadata: {
    reqId,
    order,
    name: AcqName.yourname,
    type: Type.seamless,         // ← "SL" not "NSL"
    steps: Steps.createOrder,
    evaluateResponse: (responseData) => {
        // Return { customStatusCode: StepStatus.XXX }
    },
}
```

### Failure Classification

Same as non-seamless — use `normalizeFailure()` + `toStatusFailureFields()` from `failureClassifier.js`.

### acquirer_down Detection

```js
const acquirerDown = Boolean(err.isAxiosError && !err.response);
```

---

## Checklist Before PR

- [ ] `AcqName` added to `acqNames.js` (if new acquirer, alphabetical)
- [ ] Client class extends `IAcquirerClient`
- [ ] `createOrder` validates `payment_method_details.type === 'CARD'`
- [ ] `createOrder` correctly parses card number, expiry (MM/YY and MM/YYYY), CVV
- [ ] `createOrder` sends card data S2S to acquirer (never redirects with raw card)
- [ ] `createOrder` handles 3 outcomes: direct success, 3DS redirect, failure
- [ ] `createOrder` persists `failure_reason` to DB on failure
- [ ] `createOrder` stores `temp_order_id` on success/3DS
- [ ] `statusCheck` handles success/pending/failure branches
- [ ] `statusCheck` returns `toStatusFailureFields(...)` on failures
- [ ] `webhook` maps acquirer events to internal status codes
- [ ] `webhook` persists `failure_reason` for FAIL/CANCEL events
- [ ] Every axios call has `metadata` with `reqId, order, name, type, steps, evaluateResponse`
- [ ] `acquirer_down` correctly detected
- [ ] `refund` uses `convertRefundAmount()`
- [ ] **No raw card data in logs** (card_number, cvv are NEVER logged)
- [ ] Registered in `RegisterAcquirers.js` (import + `AcquirerFactory.register`)
- [ ] Test file covers: non-CARD rejection, direct success, 3DS redirect, decline, network error, statusCheck, refund, webhook
- [ ] `npx jest <test-file>` passes
- [ ] `npm run lintfix && npm run lint` passes

---

## Common Variations

### Token-first flow (Checkout.com, Stripe)
Some acquirers require tokenizing the card first, then using the token in the payment:
```js
// 1. Tokenize card
const tokenResp = await axios.post(`${credential.TOKEN_URL}`, {
    number: cd.card_number, expiry_month: expMonth, expiry_year: expYear, cvv: cd.card_cvv,
}, { headers: { Authorization: credential.PUBLIC_KEY } });

// 2. Use token in payment
const paymentResp = await axios.post(`${credential.PAYMENT_URL}`, {
    source: { type: 'token', token: tokenResp.data.token },
    amount, currency, ...
}, { headers: { Authorization: `Bearer ${accessToken}` } });
```

### Form-encoded body (Stripe pattern)
```js
const payload = new URLSearchParams();
payload.append('amount', amount);
payload.append('currency', currency);
payload.append('payment_method_data[type]', 'card');
payload.append('payment_method_data[card][number]', cd.card_number);
// etc.

const resp = await axios.post(url, payload, {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: `Bearer ${key}` },
});
```

### OAuth2 token flow (Checkout.com, NGenius)
```js
async getAccessToken(credential) {
    const auth = 'Basic ' + Buffer.from(`${credential.KEY}:${credential.SECRET}`).toString('base64');
    const resp = await axios.post(credential.TOKEN_URL, 'grant_type=client_credentials', {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: auth },
    });
    return resp.data.access_token;
}
```

### Amount handling
- PayFlow stores `order.amount` in **minor units** (×100). So 100.00 USD = `10000`.
- Some acquirers expect major units: `Number(order.amount) / 100`
- Some expect minor units as-is: `Number(order.amount)`
- Some expect cents (×100 of minor): `Number(order.amount) * 100`
- Always check the acquirer's API docs.

### 3DS via iframe (NGenius SDK pattern)
If the acquirer uses an SDK rather than a redirect:
```js
return {
    status: true,
    type: viewTypes.RENDER,
    render_data: {
        view_name: 'ngenius_3ds',  // custom EJS template
        action_url: `${appUrl}/core/payment/response/${order._id}`,
        form_fields: { result: resp.data, sdkUrl: credential.SDK_URL },
    },
};
```
