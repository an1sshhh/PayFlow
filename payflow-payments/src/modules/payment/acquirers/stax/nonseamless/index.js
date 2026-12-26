const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const {
	FAILURE_SOURCES,
	FAILURE_STEPS,
	normalizeFailure,
	toStatusFailureFields,
} = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

// Stax (formerly Fattmerchant) hosted non-seamless client.
//
// Flow: create a Stax customer → create an invoice (`POST /invoice`) → redirect
// the customer to the Stax hosted invoice/bill page where they pay. statusCheck
// re-reads the invoice (`GET /invoice/:id`); refunds go against the underlying
// transaction (`POST /transaction/:id/refund`).
//
// Seamless (S2S raw-card) is intentionally NOT implemented: Stax is
// tokenization-first — its charge API (`POST /charge`) only accepts a
// `payment_method_id` created client-side via Stax.js. There is no raw-PAN
// server-side endpoint, so a seamless client would be dead code in a PCI path.
//
// TODO(go-live) — built from public API docs, NOT merchant specs. Verify:
// - BASE_URL: prod `https://apiprod.fattlabs.com` (a.k.a.
//   `https://api.staxpayments.com`) — confirm which host the merchant's API
//   key is scoped to; sandbox uses `https://apidemo.fattlabs.com`.
// - Auth: `Authorization: Bearer <API_KEY>` (Stax API key / JWT). Credential
//   field name assumed `API_KEY`.
// - CRITICAL — hosted payment-link mechanism is UNVERIFIED: we assume the
//   invoice is payable at `<PAY_URL_BASE><invoice.id>` (default
//   `https://app.staxpayments.com/#/bill/`), which is the `url` field Stax
//   requires on invoice creation. Confirm the exact pay-link format (invoice
//   id vs payment-attempt token) with Stax before go-live.
// - Amounts are MAJOR units (dollars) — `total`/`price` are decimal dollars.
//   USD only (invoices carry no currency field); reject/verify non-USD
//   merchants upstream. `convertRefundAmount` has no `STAX_NSL` entry — it
//   hits the default branch; verify the units the refund caller passes.
// - Invoice statuses assumed: PAID = success; ATTEMPTED/VOID/DELETED =
//   failure; DRAFT/SENT/VIEWED/PARTIALLY APPLIED = pending.
// - Refund shape: `POST /transaction/:id/refund` `{ total }` against the last
//   successful child transaction — confirm partial-refund behaviour.
// - Webhooks: Stax webhook payloads have no publicly documented signature —
//   confirm whether the merchant account signs them and add verification if so.

const DEFAULT_BASE_URL = 'https://apiprod.fattlabs.com';
const DEFAULT_PAY_URL_BASE = 'https://app.staxpayments.com/#/bill/';

// Stax invoice statuses that are terminal failures. ATTEMPTED = a payment
// attempt was made and declined; VOID/DELETED = the invoice was cancelled.
const STAX_FAILURE_STATUSES = ['ATTEMPTED', 'VOID', 'DELETED'];

/**
 * Returns the most relevant transaction from a Stax invoice — the last failed
 * child transaction if any, otherwise the last transaction overall.
 * @param {object} invoice - Stax invoice
 * @returns {object} transaction (possibly empty object)
 */
function lastStaxTransaction(invoice = {}) {
	const transactions = Array.isArray(invoice.child_transactions) ? invoice.child_transactions : [];
	const lastFailed = [...transactions].reverse().find((t) => t && t.success === false);
	return lastFailed || transactions[transactions.length - 1] || {};
}

/**
 * Classifies a non-paid Stax invoice. Stax surfaces the gateway decline text
 * on the child transaction's `message`; invoice `status` acts as the code
 * (Stax has no ISO 8583 codes — an explicit message is always passed).
 * VOID/DELETED invoices map to USER (cancelled); declines map to ACQUIRER.
 * Step is 3DS when the failure text is authentication-related, otherwise
 * AUTHORIZATION.
 * @param {object} invoice - Stax invoice ({ status, child_transactions })
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyStaxFailure(invoice = {}) {
	const status = String(invoice.status || '').toUpperCase();
	const transaction = lastStaxTransaction(invoice);
	const acquirerText = transaction.message || null;
	const is3dsFailure = /3-?d(s|\s?secure)|authenticat|otp/i.test(acquirerText || '');
	let source;
	let message;
	if (status === 'VOID' || status === 'DELETED') {
		source = FAILURE_SOURCES.USER;
		message = acquirerText || 'Stax invoice cancelled';
	} else {
		source = FAILURE_SOURCES.ACQUIRER;
		message = acquirerText || `Stax payment failed (${status || 'FAILED'})`;
	}
	let step;
	if (is3dsFailure) {
		step = FAILURE_STEPS.THREE_DS;
	} else {
		step = FAILURE_STEPS.AUTHORIZATION;
	}
	return { source, code: status || null, message, step };
}

class StaxNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.stax, Type.nonseamless);
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const { API_KEY } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
		const payUrlBase = credential.PAY_URL_BASE || DEFAULT_PAY_URL_BASE;

		if (!API_KEY) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Stax credentials');
			return this._createErrorResponse('Stax configuration error');
		}

		try {
			const headers = { Authorization: `Bearer ${API_KEY}`, 'Content-Type': 'application/json' };
			const billing = order.billing_details || {};

			// Stax invoices require a customer record.
			const customerPayload = {
				firstname: order.customer_first_name || billing.name || 'Customer',
				lastname: order.customer_last_name || '',
				email: order.customer_email || billing.email || undefined,
				phone: order.customer_mobile || billing.phone || undefined,
			};
			const customerResponse = await axios.post(`${baseUrl}/customer`, customerPayload, {
				headers,
				metadata: { reqId, order, name: AcqName.stax, type: Type.nonseamless, steps: Steps.createOrder },
			});
			const customerId = customerResponse.data?.id;
			if (!customerId) {
				await this._persistCreateOrderFailure(order, 'CUSTOMER_CREATE_FAILED', 'Stax customer creation failed', {
					source: FAILURE_SOURCES.ACQUIRER,
				});
				return this._createErrorResponse('Payment processing error');
			}

			const amount = Number(order.amount);
			const invoicePayload = {
				customer_id: customerId,
				total: amount,
				url: payUrlBase,
				send_now: false,
				meta: {
					reference: order.trans_id,
					return_url: `${appUrl}/core/payment/response/${order._id}`,
					subtotal: amount,
					tax: 0,
					lineItems: [
						{
							item: order.ord_title || order.desc || order.trans_id,
							details: order.desc || '',
							quantity: 1,
							price: amount,
						},
					],
				},
			};
			const response = await axios.post(`${baseUrl}/invoice`, invoicePayload, {
				headers,
				metadata: { reqId, order, name: AcqName.stax, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const invoice = response.data || {};
			if (invoice.id) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: invoice.id });

				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: `${payUrlBase}${invoice.id}`,
						form_fields: { invoice_id: invoice.id },
						method: 'GET',
					},
					acquirer_type: `${AcqName.stax}_${Type.nonseamless}`,
				};
			}

			const message = invoice.message || 'Stax invoice creation failed';
			await this._persistCreateOrderFailure(order, invoice.status || 'CREATE_INVOICE_FAILED', message, {
				source: FAILURE_SOURCES.ACQUIRER,
			});
			return this._createErrorResponse('Payment processing error');
		} catch (e) {
			const errBody = e.response?.data;
			const apiError = errBody?.message || errBody?.error || e.message || 'Stax transaction creation failed';
			console.error('Error in createOrder stax_nonseamless', apiError);
			let source;
			if (e.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			await this._persistCreateOrderFailure(order, String(e.response?.status || 'CREATE_ORDER_EXCEPTION'), apiError, {
				source,
			});
			return this._createErrorResponse('Payment processing error');
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const invoiceId = order.callbackdata?.invoice_id || order.temp_order_id;
			if (!invoiceId) {
				return this._statusFailure('FAILED', 'No payment reference received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No Stax invoice id received',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const response = await axios.get(`${baseUrl}/invoice/${invoiceId}`, {
				headers: { Authorization: `Bearer ${credential.API_KEY}` },
				metadata: { reqId, order, name: AcqName.stax, type: Type.nonseamless, steps: Steps.statusCheck },
			});

			const invoice = response.data || {};
			const status = String(invoice.status || '').toUpperCase();
			const transaction = lastStaxTransaction(invoice);
			if (transaction.id) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: transaction.id });
			}

			const isSuccess = status === 'PAID' || invoice.paid === true;
			let failureDetails = {};
			if (!isSuccess && STAX_FAILURE_STATUSES.includes(status)) {
				failureDetails = toStatusFailureFields(classifyStaxFailure(invoice));
			}

			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: status || 'UNKNOWN',
					payment_ref: invoice.meta?.reference || order.trans_id,
					payment_id: transaction.id || invoice.id || '',
					raw_response: invoice,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Stax statusCheck error:', error.message);
			let source;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			return this._statusFailure('ERROR', error.message, order, {
				source,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Stax status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	/**
	 * Refunds the underlying Stax transaction. `refundAmount` is passed through
	 * as MAJOR units (dollars) — Stax `total` is decimal dollars.
	 * TODO(go-live): confirm partial-refund support and whether the refund must
	 * target a capture child transaction instead of the auth transaction.
	 */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const transactionId = order.acquirer_transaction_id;
			if (!transactionId) {
				return { success: false, message: 'Missing Stax transaction id for refund' };
			}

			const response = await axios.post(
				`${baseUrl}/transaction/${transactionId}/refund`,
				{ total: Number(Number(refundAmount).toFixed(2)) },
				{
					headers: { Authorization: `Bearer ${credential.API_KEY}`, 'Content-Type': 'application/json' },
					metadata: { reqId, order, name: AcqName.stax, type: Type.nonseamless, steps: Steps.refundOrder },
				}
			);

			const result = response.data || {};
			if (result.id) {
				let statusCode;
				if (result.success === false) {
					statusCode = 'FAILED';
				} else {
					statusCode = 'REFUNDED';
				}
				return {
					success: result.success !== false,
					status_code: statusCode,
					payment_ref: result.id,
					payment_id: transactionId,
					raw_response: result,
				};
			}
			return { success: false, message: result.message || 'Stax refund failed', raw_response: result };
		} catch (error) {
			console.error('Stax refund error:', error.message);
			return { success: false, message: error.response?.data?.message || error.message };
		}
	}

	/**
	 * Handles a Stax webhook. Stax webhook payloads carry the invoice (or
	 * transaction with an embedded invoice); no signature is verified —
	 * TODO(go-live): confirm whether Stax signs webhooks for this merchant and
	 * add verification if so.
	 */
	async webhook(reqId, webhookData, _credential) {
		try {
			const body = webhookData?.body || webhookData || {};
			const invoice = body.invoice || body;
			const status = String(invoice.status || '').toUpperCase();
			const transaction = lastStaxTransaction(invoice);
			const isSuccess = status === 'PAID' || invoice.paid === true;

			let failureDetails = {};
			if (!isSuccess && STAX_FAILURE_STATUSES.includes(status)) {
				const failureInput = classifyStaxFailure(invoice);
				let step;
				if (failureInput.step === FAILURE_STEPS.THREE_DS) {
					step = FAILURE_STEPS.THREE_DS;
				} else {
					step = FAILURE_STEPS.WEBHOOK;
				}
				failureDetails = toStatusFailureFields({ ...failureInput, step });
			}

			return {
				success: isSuccess,
				data: {
					status_code: status || 'PENDING',
					payment_ref: invoice.meta?.reference || invoice.id || '',
					payment_id: transaction.id || invoice.id || '',
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Stax webhook error:', error.message);
			return { success: false, message: error.message, raw_response: webhookData };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	_createErrorResponse(errormsg) {
		return {
			success: false,
			message: errormsg,
			render_type: viewTypes.RENDER,
			render_data: { view_name: 'error', action_url: '', form_fields: {}, errormsg },
		};
	}

	_statusFailure(statusCode, message, order, failureInput) {
		return {
			success: false,
			data: {
				status_code: statusCode,
				message,
				payment_ref: order.trans_id,
				acquirer_transaction_id: '',
				...toStatusFailureFields(failureInput),
			},
		};
	}

	async _persistCreateOrderFailure(order, code, message, overrides = {}) {
		try {
			await Order.updateOne(
				{ _id: order._id },
				{
					failure_reason: normalizeFailure({
						source: overrides.source || FAILURE_SOURCES.OUR_END,
						code,
						message,
						step: FAILURE_STEPS.CREATE_ORDER,
					}),
				}
			);
		} catch (_dbErr) {
			console.error('Failed to persist Stax createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { StaxNonSeamlessClient };
