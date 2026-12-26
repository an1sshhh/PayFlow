# Add Non-Seamless Acquirer Integration

## When to Use

Use this skill when adding a new **non-seamless** (redirect-based) payment gateway integration. Non-seamless means the customer is redirected to the acquirer's hosted payment page, and PayFlow receives the result via callback URL or webhook.

## Prerequisites

Before starting, you need from the acquirer:
1. **API documentation** — endpoints for create order, status check, refund, webhook format
2. **Test credentials** — API keys, merchant IDs, secrets for sandbox
3. **Status mapping** — which acquirer response codes mean success/failure/pending

## Architecture Overview

```
Customer → PayFlow checkout → REDIRECT to acquirer hosted page
                                     ↓
                            Customer pays on acquirer page
                                     ↓
                            Acquirer redirects back to PayFlow callback URL
                                     ↓
                            PayFlow calls statusCheck() to confirm
                                     ↓
                            Order status updated → merchant notified
                                     ↓ (async)
                            Acquirer sends webhook → PayFlow processes
```

## Files You Will Create/Modify

| Action | File | Purpose |
|--------|------|---------|
| CREATE | `src/modules/payment/acquirers/<name>/nonseamless/index.js` | Client implementation |
| CREATE | `src/modules/payment/acquirers/<name>/nonseamless/<name>NSL.test.js` | Jest tests |
| MODIFY | `src/modules/payment/acquirers/acqNames.js` | Add to AcqName enum |
| MODIFY | `src/modules/payment/acquirers/RegisterAcquirers.js` | Import + register |

## Step-by-Step Instructions

### Step 1: Add AcqName Enum

In `src/modules/payment/acquirers/acqNames.js`, add your acquirer to the `AcqName` object (alphabetical order):

```js
const AcqName = Object.freeze({
    // ... existing entries ...
    yourname: 'YOURNAME',   // ← add here, alphabetically
    // ... existing entries ...
});
```

**Rules:**
- Key = lowercase acquirer name (used in code references)
- Value = UPPERCASE string (used in registry keys and logs)

### Step 2: Create the Client Directory

```bash
mkdir -p src/modules/payment/acquirers/<name>/nonseamless
```

### Step 3: Implement the Client

Create `src/modules/payment/acquirers/<name>/nonseamless/index.js`.

The file MUST:
- Extend `IAcquirerClient`
- Implement: `createOrder`, `statusCheck`, `webhook`, and optionally `refund`
- Use the project's axios logger (NOT raw axios)
- Pass `metadata` on every axios call for Kibana logging
- Handle `acquirer_down` detection (no response = acquirer down)
- Use `normalizeFailure()` + `toStatusFailureFields()` for failure classification
- Export as `{ <Name>NonSeamlessClient }`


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
// Adjust these to match the acquirer's actual response codes.
const SUCCESS_STATUSES = ['captured', 'paid', 'completed', 'success'];
const PENDING_STATUSES = ['pending', 'processing', 'awaiting_payment'];
const USER_CANCEL_STATUSES = ['cancelled', 'abandoned', 'user_cancelled'];
const FAILURE_STATUSES = ['failed', 'declined', 'expired', 'error'];

/**
 * Classifies an acquirer failure into the standard failure shape.
 * @param {object} responseData - Raw acquirer response or error payload
 * @param {string} [defaultStep] - Pipeline step (CREATE_ORDER, AUTHORIZATION, etc.)
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyAcquirerFailure(responseData = {}, defaultStep = FAILURE_STEPS.AUTHORIZATION) {
	const status = String(responseData.status || '').toLowerCase();
	const code = responseData.error_code || responseData.code || null;
	const message = responseData.error_message || responseData.message || `Payment ${status || 'failed'}`;

	return {
		source: USER_CANCEL_STATUSES.includes(status) ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
		code,
		message,
		step: defaultStep,
	};
}

class YournameNonSeamlessClient extends IAcquirerClient {
	// ═══════════════════════════════════════════════════════════════════════════
	// createOrder — Initiate payment, return redirect URL or POST form
	// ═══════════════════════════════════════════════════════════════════════════
	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			// ── 1. Build the request payload ──────────────────────────────────
			const payload = {
				amount: Number(order.amount),               // amount in minor units (×100)
				currency: (order.curr_code || '').toUpperCase(),
				order_id: order.trans_id,
				description: order.desc || '',
				customer_email: order.customer_email || '',
				customer_phone: order.customer_mobile || '',
				// Callback URLs — acquirer redirects here after payment
				success_url: `${appUrl}/core/payment/response/${order._id}`,
				failure_url: `${appUrl}/core/payment/response/${order._id}`,
				// Webhook URL (if acquirer supports setting it per-order)
				webhook_url: `${appUrl}/core/acquirer_webhook/yourname_nsl`,
			};

			// ── 2. Call the acquirer API ──────────────────────────────────────
			const response = await axios.post(
				`${credential.BASE_URL}/payments/create`,
				payload,
				{
					headers: {
						'Content-Type': 'application/json',
						Authorization: `Bearer ${credential.API_KEY}`,
						// Or: 'X-Api-Key': credential.API_KEY,
					},
					metadata: {
						reqId,
						order,
						name: AcqName.yourname,
						type: Type.nonseamless,
						steps: Steps.createOrder,
						evaluateResponse: (responseData) => {
							const hasUrl = responseData?.payment_url || responseData?.redirect_url;
							return {
								customStatusCode: hasUrl ? StepStatus.SUCCESS : StepStatus.FAIL,
							};
						},
					},
				}
			);

			const { payment_id, payment_url } = response.data;

			// ── 3. Validate response ─────────────────────────────────────────
			if (!payment_url) {
				// Persist failure_reason to DB
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							source: FAILURE_SOURCES.ACQUIRER,
							code: response.data?.error_code || 'NO_PAYMENT_URL',
							message: response.data?.message || 'Acquirer did not return payment URL',
							step: FAILURE_STEPS.CREATE_ORDER,
						}),
					}
				);
				return {
					success: false,
					message: 'Failed to create payment session',
					acquirer_down: false,
					...toStatusFailureFields({
						source: FAILURE_SOURCES.ACQUIRER,
						code: 'NO_PAYMENT_URL',
						message: 'Acquirer did not return payment URL',
						step: FAILURE_STEPS.CREATE_ORDER,
					}),
				};
			}

			// ── 4. Store acquirer reference ──────────────────────────────────
			await Order.updateOne(
				{ _id: order._id },
				{ acquirer_transaction_id: payment_id, temp_order_id: payment_id }
			);

			// ── 5. Return redirect (most common for non-seamless) ────────────
			return {
				success: true,
				acquirer_transaction_id: payment_id,
				acquirer_type: `${AcqName.yourname}_${Type.nonseamless}`,
				render_type: viewTypes.REDIRECT,
				render_data: {
					type: 'REDIRECT',
					view_name: 'redirect',
					action_url: payment_url,
					method: 'GET',
					data: { action_url: payment_url },
				},
			};

			// ── ALT: Return POST form (use if acquirer needs form submission) ─
			// return {
			//     success: true,
			//     acquirer_type: `${AcqName.yourname}_${Type.nonseamless}`,
			//     render_type: viewTypes.RENDER,
			//     render_data: {
			//         type: 'POST_FORM',
			//         view_name: 'post_form',
			//         action_url: credential.PAYMENT_URL,
			//         form_fields: { key: 'value', hash: computedHash, ... },
			//         method: 'POST',
			//     },
			// };
		} catch (err) {
			const message = err.response?.data?.message || err.message || 'Unknown error';
			const acquirerDown = Boolean(err.isAxiosError && !err.response);

			// Persist failure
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
				success: false,
				message,
				acquirer_down: acquirerDown,
				...toStatusFailureFields({
					source: acquirerDown ? FAILURE_SOURCES.OUR_END : FAILURE_SOURCES.ACQUIRER,
					code: String(err.response?.status || 'CREATE_ORDER_EXCEPTION'),
					message,
					step: FAILURE_STEPS.CREATE_ORDER,
				}),
			};
		}
	}

	// ═══════════════════════════════════════════════════════════════════════════
	// statusCheck — Verify payment status after redirect back
	// ═══════════════════════════════════════════════════════════════════════════
	async statusCheck(reqId, order, credential) {
		const paymentRef = order.acquirer_transaction_id || order.temp_order_id;

		if (!paymentRef) {
			return {
				success: false,
				message: 'No payment reference found for status check',
				acquirer_down: false,
				data: {
					status_code: 'FAILED',
					payment_ref: order._id,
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
						type: Type.nonseamless,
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

			// ── Success ──────────────────────────────────────────────────────
			if (SUCCESS_STATUSES.includes(status)) {
				await Order.updateOne(
					{ _id: order._id },
					{ acquirer_transaction_id: resp.payment_id || paymentRef }
				);
				return {
					success: true,
					data: {
						status_code: resp.status,
						acquirer_transaction_id: resp.payment_id || paymentRef,
						payment_ref: order._id,
						payment_type: resp.payment_method || '',
						payment_id: resp.payment_id || paymentRef,
						message: resp.message || 'Payment successful',
						raw_response: resp,
					},
				};
			}

			// ── Pending ──────────────────────────────────────────────────────
			if (PENDING_STATUSES.includes(status)) {
				return {
					success: true,
					data: {
						status_code: resp.status,
						acquirer_transaction_id: paymentRef,
						payment_ref: order._id,
						payment_type: resp.payment_method || '',
						payment_id: paymentRef,
						message: resp.message || 'Payment pending',
						raw_response: resp,
					},
				};
			}

			// ── Failure / Cancelled ──────────────────────────────────────────
			const failureInput = classifyAcquirerFailure(resp);
			return {
				success: false,
				data: {
					status_code: resp.status,
					acquirer_transaction_id: paymentRef,
					payment_ref: order._id,
					payment_type: resp.payment_method || '',
					payment_id: resp.payment_id || paymentRef,
					message: failureInput.message,
					raw_response: resp,
					...toStatusFailureFields(failureInput),
				},
			};
		} catch (err) {
			const acquirerDown = Boolean(err.isAxiosError && !err.response);
			return {
				success: false,
				message: err.response?.data?.message || err.message || 'Status check failed',
				acquirer_down: acquirerDown,
				raw_response: err.response?.data || null,
			};
		}
	}

	// ═══════════════════════════════════════════════════════════════════════════
	// refund — Process full or partial refund
	// ═══════════════════════════════════════════════════════════════════════════
	async refund(reqId, order, credential, refundAmount) {
		try {
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.yourname, Type.nonseamless);
			const paymentId = order.acquirer_transaction_id;

			if (!paymentId) {
				return {
					success: false,
					status_code: 'REFUND_FAILED',
					message: 'No acquirer transaction ID for refund',
					failure_source: FAILURE_SOURCES.OUR_END,
					failure_code: 'NO_PAYMENT_ID',
					failure_message: 'Cannot refund without payment reference',
					failure_step: 'REFUND',
				};
			}

			const response = await axios.post(
				`${credential.BASE_URL}/payments/${paymentId}/refunds`,
				{ amount: convertedAmount, reason: 'Merchant initiated refund' },
				{
					headers: {
						'Content-Type': 'application/json',
						Authorization: `Bearer ${credential.API_KEY}`,
					},
					metadata: {
						reqId,
						order,
						name: AcqName.yourname,
						type: Type.nonseamless,
						steps: Steps.refundOrder,
						evaluateResponse: (responseData) => {
							const st = String(responseData?.status || '').toLowerCase();
							if (st === 'processed' || st === 'refunded') {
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

			if (refundStatus === 'processed' || refundStatus === 'refunded') {
				return {
					success: true,
					status_code: 'REFUNDED',
					refundid: resp.refund_id || resp.id,
					payment_ref: paymentId,
					payment_id: order.trans_id,
					raw_response: resp,
				};
			} else if (refundStatus === 'pending') {
				return {
					success: true,
					status_code: 'REFUND_PENDING',
					refundid: resp.refund_id || resp.id,
					payment_ref: paymentId,
					payment_id: order.trans_id,
					raw_response: resp,
				};
			}

			return {
				success: false,
				status_code: 'REFUND_FAILED',
				message: resp.message || 'Refund failed',
				raw_response: resp,
				failure_source: FAILURE_SOURCES.ACQUIRER,
				failure_code: resp.error_code || 'REFUND_DECLINED',
				failure_message: resp.message || 'Refund declined by acquirer',
				failure_step: 'REFUND',
			};
		} catch (err) {
			const acquirerDown = Boolean(err.isAxiosError && !err.response);
			return {
				success: false,
				status_code: 'REFUND_FAILED',
				message: err.response?.data?.message || err.message || 'Refund request failed',
				acquirer_down: acquirerDown,
				raw_response: err.response?.data || null,
				failure_source: acquirerDown ? FAILURE_SOURCES.OUR_END : FAILURE_SOURCES.ACQUIRER,
				failure_code: String(err.response?.status || 'REFUND_EXCEPTION'),
				failure_message: err.message || 'Refund exception',
				failure_step: 'REFUND',
			};
		}
	}

	// ═══════════════════════════════════════════════════════════════════════════
	// webhook — Handle async notifications from acquirer
	// ═══════════════════════════════════════════════════════════════════════════
	async webhook(webhookData) {
		const acquirerName = `${AcqName.yourname}_${Type.nonseamless}`;

		try {
			// ── 1. Extract event and payment entity ──────────────────────────
			// Adjust these field names based on the acquirer's webhook format
			const event = webhookData?.event || webhookData?.type;
			const paymentEntity = webhookData?.data || webhookData?.payload;

			if (!event || !paymentEntity) {
				return {
					status: false,
					message: 'Invalid webhook data received',
					error: 'Invalid webhook structure',
					raw_response: webhookData,
					acqName: acquirerName,
				};
			}

			// ── 2. Map acquirer event to internal status ─────────────────────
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
				case 'refund.failed':
					status_code = 'REFUND_FAILED';
					break;
				default:
					status_code = 'PENDING';
			}

			// ── 3. Find and update the order ─────────────────────────────────
			const transactionId = paymentEntity.order_id || paymentEntity.merchant_order_id;
			const paymentId = paymentEntity.payment_id || paymentEntity.transaction_id;

			const updateFields = { status: status_code };

			// Persist failure_reason for failed webhooks
			if (status_code === 'FAIL' || status_code === 'CANCEL') {
				updateFields.failure_reason = normalizeFailure({
					source: status_code === 'CANCEL' ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
					code: paymentEntity.error_code || event,
					message: paymentEntity.error_message || paymentEntity.message || `Payment ${event}`,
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
				return {
					status: false,
					message: 'Order not found for webhook',
					status_code,
					pay_id: paymentId || '',
					req_body: webhookData,
					acqName: acquirerName,
				};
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
			console.error('Error in webhook:', error);
			return {
				status: false,
				message: error.message || 'Error processing webhook',
				error: error.message,
				raw_response: webhookData,
				acqName: acquirerName,
			};
		}
	}
}

module.exports = { YournameNonSeamlessClient };
```


### Step 4: Register the Acquirer

In `src/modules/payment/acquirers/RegisterAcquirers.js`:

**4a. Add the import (alphabetical order in the imports block):**

```js
const { YournameNonSeamlessClient } = require('./yourname/nonseamless/index.js');
```

**4b. Add the register call inside `registerAcquirers()`:**

```js
AcquirerFactory.register('YOURNAME_NONSEAMLESS', new YournameNonSeamlessClient());
```

**Registry key format:** `<UPPERCASE_ACQNAME>_NONSEAMLESS`

### Step 5: Write the Jest Test

Create `src/modules/payment/acquirers/<name>/nonseamless/<name>NSL.test.js`.

#### Test Template

```js
const { YournameNonSeamlessClient } = require('./index.js');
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

describe('YournameNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-TEST-001';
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
		acquirer_transaction_id: 'ACQ-PAY-001',
		temp_order_id: 'ACQ-PAY-001',
	};

	beforeEach(() => {
		client = new YournameNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('returns redirect data on successful payment URL creation', async () => {
			axios.post.mockResolvedValueOnce({
				data: { payment_id: 'PAY-001', payment_url: 'https://pay.yourname.com/PAY-001' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.REDIRECT);
			expect(res.render_data.action_url).toBe('https://pay.yourname.com/PAY-001');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{ acquirer_transaction_id: 'PAY-001', temp_order_id: 'PAY-001' }
			);
		});

		it('returns failure when acquirer does not return payment URL', async () => {
			axios.post.mockResolvedValueOnce({
				data: { error_code: 'INVALID_AMOUNT', message: 'Amount too low' },
			});

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(res.failure_source).toBe('ACQUIRER');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{ failure_reason: expect.objectContaining({ source: 'ACQUIRER', step: 'CREATE_ORDER' }) }
			);
		});

		it('detects acquirer_down when no response received', async () => {
			const err = new Error('ECONNREFUSED');
			err.isAxiosError = true;
			err.response = undefined;
			axios.post.mockRejectedValueOnce(err);

			const res = await client.createOrder(reqId, order, null, credential);

			expect(res.success).toBe(false);
			expect(res.acquirer_down).toBe(true);
			expect(res.failure_source).toBe('OUR_END');
		});
	});

	describe('statusCheck', () => {
		it('returns success for captured payment', async () => {
			axios.get.mockResolvedValueOnce({
				data: { status: 'captured', payment_id: 'PAY-001', payment_method: 'card' },
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('captured');
			expect(res.data.payment_id).toBe('PAY-001');
		});

		it('returns failure classification for declined payment', async () => {
			axios.get.mockResolvedValueOnce({
				data: { status: 'declined', error_code: 'INSUFFICIENT_FUNDS', error_message: 'Not enough balance' },
			});

			const res = await client.statusCheck(reqId, order, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('INSUFFICIENT_FUNDS');
		});

		it('returns OUR_END when no payment reference exists', async () => {
			const orderNoRef = { ...order, acquirer_transaction_id: undefined, temp_order_id: undefined };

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
		});

		it('fails without acquirer_transaction_id', async () => {
			const orderNoId = { ...order, acquirer_transaction_id: undefined };

			const res = await client.refund(reqId, orderNoId, credential, 5000);

			expect(res.success).toBe(false);
			expect(res.failure_source).toBe('OUR_END');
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
			expect(Order.findOneAndUpdate).toHaveBeenCalled();
		});

		it('returns false for invalid webhook structure', async () => {
			const res = await client.webhook({});

			expect(res.status).toBe(false);
			expect(res.message).toContain('Invalid webhook');
		});

		it('persists failure_reason for failed payment webhooks', async () => {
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
npx jest src/modules/payment/acquirers/<name>/nonseamless/<name>NSL.test.js

# Lint
npm run lintfix && npm run lint
```

---

## Key Conventions & Rules

### Method Signatures

All methods receive `reqId` as the first parameter (UUID from `req.requestId`):

```js
async createOrder(reqId, order, merchantInfo, credential) { ... }
async statusCheck(reqId, order, credential) { ... }
async refund(reqId, order, credential, refundAmount) { ... }
async webhook(webhookData) { ... }  // webhook does NOT get reqId
```

### Axios Metadata (MANDATORY on every HTTP call)

```js
metadata: {
    reqId,                          // request UUID for Kibana tracing
    order,                          // order object for log enrichment
    name: AcqName.yourname,         // acquirer name enum
    type: Type.nonseamless,         // mode enum (NSL)
    steps: Steps.createOrder,       // pipeline step enum
    evaluateResponse: (responseData) => {
        // Return { customStatusCode: StepStatus.XXX }
        // This populates the Kibana log with step-level status
    },
}
```

### Failure Classification

Two functions from `failureClassifier.js`:

| Function | Where to use | What it does |
|----------|-------------|-------------|
| `normalizeFailure({source, code, message, step})` | `Order.updateOne({ failure_reason: ... })` | Builds the canonical DB shape |
| `toStatusFailureFields({source, code, message, step})` | Spread into return object `...toStatusFailureFields(...)` | Builds flat `failure_source`, `failure_code`, etc. for generic layer |

**FAILURE_SOURCES:** `ACQUIRER`, `OUR_END`, `RISK`, `USER`, `UNKNOWN`
**FAILURE_STEPS:** `CREATE_ORDER`, `AUTHORIZATION`, `3DS`, `CAPTURE`, `PAYMENT_RESPONSE`, `STATUS_CHECK`, `WEBHOOK`

### acquirer_down Detection

```js
// No response at all = acquirer is unreachable
const acquirerDown = Boolean(err.isAxiosError && !err.response);
```

When `acquirer_down: true` is returned, the generic layer (`tryAcquirer()`) will attempt failover to the next acquirer in priority.

### createOrder Return Shapes

**REDIRECT (most common for non-seamless):**
```js
{
    success: true,
    render_type: viewTypes.REDIRECT,
    render_data: {
        type: 'REDIRECT',
        view_name: 'redirect',
        action_url: 'https://acquirer.com/pay/...',
        method: 'GET',
        data: { action_url: '...' },
    },
    acquirer_type: 'YOURNAME_NSL',
}
```

**POST FORM (acquirer needs hidden form fields):**
```js
{
    success: true,
    render_type: viewTypes.RENDER,
    render_data: {
        type: 'POST_FORM',
        view_name: 'post_form',
        action_url: 'https://acquirer.com/pay',
        form_fields: { key1: 'val1', hash: '...', txnid: '...' },
        method: 'POST',
    },
}
```

### statusCheck Return Shape

```js
// Success
{ success: true, data: { status_code, payment_ref, payment_type, payment_id, acquirer_transaction_id, message, raw_response } }

// Failure (with classification)
{ success: false, data: { status_code, payment_ref, message, raw_response, failure_source, failure_code, failure_message, failure_step } }
```

### webhook Return Shape

```js
// Success
{ status: true, order, status_code, amount, transaction_id, pay_id, req_body, acqName }

// Failure
{ status: false, message, error, raw_response, acqName }
```

### Internal Status Codes (for webhook/statusCheck mapping)

| Internal Code | Meaning |
|---------------|---------|
| `CAPTURED` | Payment successful |
| `AUTHORIZED` | Authorized but not captured |
| `PENDING` | Still processing |
| `FAIL` | Payment failed |
| `CANCEL` | User cancelled |
| `REFUNDED` | Full refund processed |
| `PARTIAL_REFUNDED` | Partial refund |
| `REFUND_PENDING` | Refund in progress |
| `REFUND_FAILED` | Refund declined |

---

## Checklist Before PR

- [ ] `AcqName` added to `acqNames.js` (alphabetical)
- [ ] Client class extends `IAcquirerClient`
- [ ] `createOrder` persists `failure_reason` to DB on failure
- [ ] `createOrder` stores `acquirer_transaction_id` + `temp_order_id` on success
- [ ] `statusCheck` handles success/pending/failure branches
- [ ] `statusCheck` returns `toStatusFailureFields(...)` on failures
- [ ] `webhook` maps acquirer events to internal status codes
- [ ] `webhook` persists `failure_reason` for FAIL/CANCEL events
- [ ] `webhook` finds order via `$or` query (trans_id, acquirer_transaction_id, temp_order_id)
- [ ] Every axios call has `metadata` with `reqId, order, name, type, steps, evaluateResponse`
- [ ] `acquirer_down` correctly detected (axios error + no response)
- [ ] `refund` uses `convertRefundAmount()` for amount conversion
- [ ] Registered in `RegisterAcquirers.js` (import + `AcquirerFactory.register`)
- [ ] Test file covers: createOrder success/failure/down, statusCheck success/failure/no-ref, refund success/no-id, webhook captured/invalid/failed
- [ ] `npx jest <test-file>` passes
- [ ] `npm run lintfix && npm run lint` passes

---

## Common Variations

### Hash-based authentication (PayU pattern)
```js
const crypto = require('crypto');
const hashString = `${credential.MID}|${txnId}|${amount}|${credential.SALT}`;
const hash = crypto.createHash('sha512').update(hashString).digest('hex');
```

### Basic Auth (Razorpay pattern)
```js
const authHeader = 'Basic ' + Buffer.from(`${credential.MID}:${credential.PASSWORD}`).toString('base64');
```

### Bearer Token
```js
headers: { Authorization: `Bearer ${credential.API_KEY}` }
```

### Amount handling
- PayFlow stores `order.amount` in **minor units** (×100). So 100.00 USD = `10000`.
- Some acquirers expect major units (divide by 100): `Number(order.amount) / 100`
- Some expect minor units as-is: `Number(order.amount)`
- Some expect minor units ×100 again (Razorpay INR): `Number(order.amount) * 100`
- Always check the acquirer's API docs for expected amount format.

### Refund amount conversion
```js
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const convertedAmount = convertRefundAmount(refundAmount, AcqName.yourname, Type.nonseamless);
```
This function handles per-acquirer conversion rules. If your acquirer needs a special conversion, add it to `convertRefundAmount()` in `src/shared/utils/common.js`.
