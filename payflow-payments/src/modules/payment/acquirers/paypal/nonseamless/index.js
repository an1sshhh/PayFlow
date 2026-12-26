const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const Refund = require('../../../../../database/models/refundModel.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const {
	FAILURE_SOURCES,
	FAILURE_STEPS,
	normalizeFailure,
	toStatusFailureFields,
} = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

// PayPal (Orders v2) hosted-checkout non-seamless client.
//
// Flow: authenticate (client_credentials → Bearer access_token) → create a
// CAPTURE-intent Order → redirect the customer to the PayPal-hosted approve
// page (the `approve` / `payer-action` link). PayPal redirects back to our
// response URL with `?token=<orderId>&PayerID=...`; statusCheck reads the order
// and, when it is APPROVED, CAPTURES it. Webhooks are verified server-side via
// the verify-webhook-signature API.
//
// TODO(go-live): confirm against the merchant's PayPal app / account:
//   - BASE_URL: sandbox `https://api-m.sandbox.paypal.com`, prod
//     `https://api-m.paypal.com`.
//   - Credential names: CLIENT_ID / CLIENT_SECRET (OAuth Basic auth), WEBHOOK_ID
//     (webhook signature verification).
//   - Intent is CAPTURE (funds captured on customer return). If AUTHORIZE is
//     wanted instead, change `intent` and the capture endpoint to `/authorize`.
//   - Capture-on-return: statusCheck triggers the capture when the order is
//     APPROVED — there is no separate capture endpoint wired in.
//   - `amount.value` MUST be a MAJOR-units string with 2 decimals (e.g. '10.00').
//   - Webhook verification uses POST /v1/notifications/verify-webhook-signature
//     with the PAYPAL-* transmission headers + WEBHOOK_ID; expects
//     verification_status === 'SUCCESS'.
//   - Return param name is `token` (the PayPal order id), with `PayerID` set
//     once the buyer approves.

const DEFAULT_BASE_URL = 'https://api-m.sandbox.paypal.com';

// PayPal Orders v2 statuses.
const PAYPAL_SUCCESS_STATUSES = ['COMPLETED'];
const PAYPAL_FAILURE_STATUSES = ['VOIDED', 'DECLINED', 'FAILED'];
// Buyer has not approved yet (never approved / cancelled back to us).
const PAYPAL_NOT_APPROVED_STATUSES = ['CREATED', 'SAVED', 'PAYER_ACTION_REQUIRED'];

/**
 * Maps a PayPal native refund status to a PayFlow internal status code.
 * PayPal refund statuses (from docs): CANCELLED, COMPLETED, FAILED, PENDING.
 * @param {string} nativeStatus - PayPal refund status
 * @param {boolean} isPartial - Whether total refunded < order amount
 */
function mapPaypalRefundStatus(nativeStatus, isPartial) {
	switch (String(nativeStatus || '').toUpperCase()) {
		case 'COMPLETED':
			return isPartial ? 'PARTIAL_REFUNDED' : 'REFUNDED';
		case 'PENDING':
			return 'REFUND_PENDING';
		case 'FAILED':
		case 'CANCELLED':
			return 'REFUND_FAILED';
		default:
			return nativeStatus;
	}
}

/**
 * Classifies a non-success PayPal order / capture error. PayPal surfaces decline
 * detail under `details[0].issue` / `details[0].description` (e.g.
 * INSTRUMENT_DECLINED) and a capture `status`. A buyer who never approved (order
 * stays CREATED / PAYER_ACTION_REQUIRED, or cancelled back to us) is a USER
 * failure; anything else is treated as an acquirer decline, marked 3DS when the
 * message is authentication-related.
 * @param {object} data - PayPal order object or capture error body
 * @returns {{ source: string, code: string|null, message: string|null, step: string }}
 */
function classifyPaypalFailure(data = {}) {
	const details = Array.isArray(data.details) ? data.details : [];
	const issue = details[0]?.issue || null;
	const description = details[0]?.description || null;
	const captureStatus = data.purchase_units?.[0]?.payments?.captures?.[0]?.status || null;
	const status = data.status || null;
	const name = data.name || null;

	const notApproved = !issue && PAYPAL_NOT_APPROVED_STATUSES.includes(status);
	const message = description || issue || name || captureStatus || status || 'Payment failed at PayPal';
	const is3ds = /3-?d(s|secure)|authenticat|otp/i.test(message);

	return {
		source: notApproved ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
		code: issue || captureStatus || name || status || null,
		message: notApproved ? 'Payment not approved by customer' : message,
		step: is3ds ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.AUTHORIZATION,
	};
}

class PaypalNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.paypal, Type.nonseamless);
	}

	/**
	 * Authenticates with PayPal (OAuth2 client_credentials) and returns a Bearer
	 * access token.
	 */
	async generateToken(reqId, order, credential) {
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
		const basic = Buffer.from(`${credential.CLIENT_ID}:${credential.CLIENT_SECRET}`).toString('base64');
		const response = await axios.post(`${baseUrl}/v1/oauth2/token`, 'grant_type=client_credentials', {
			headers: {
				Authorization: `Basic ${basic}`,
				'Content-Type': 'application/x-www-form-urlencoded',
			},
			metadata: { reqId, order, name: AcqName.paypal, type: Type.nonseamless, steps: Steps.generateToken },
		});
		return response.data?.access_token;
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const { CLIENT_ID, CLIENT_SECRET } = credential;
		const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

		if (!CLIENT_ID || !CLIENT_SECRET) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required PayPal credentials');
			return this._createErrorResponse('PayPal configuration error');
		}

		try {
			const token = await this.generateToken(reqId, order, credential);
			if (!token) {
				await this._persistCreateOrderFailure(order, 'TOKEN_FAILED', 'PayPal authentication failed', {
					source: FAILURE_SOURCES.ACQUIRER,
				});
				return this._createErrorResponse('Payment processing error');
			}

			const returnUrl = `${appUrl}/core/payment/response/${order._id}`;
			const payload = {
				intent: 'CAPTURE',
				purchase_units: [
					{
						reference_id: order.trans_id,
						amount: {
							currency_code: (order.curr_code || '').toUpperCase(),
							value: Number(order.amount).toFixed(2),
						},
					},
				],
				application_context: {
					return_url: returnUrl,
					cancel_url: returnUrl,
					user_action: 'PAY_NOW',
					brand_name: merchantInfo?.name || 'PayFlow',
				},
			};
			const response = await axios.post(`${baseUrl}/v2/checkout/orders`, payload, {
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.paypal, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const ppOrder = response.data || {};
			const links = Array.isArray(ppOrder.links) ? ppOrder.links : [];
			const approveLink = links.find((link) => link.rel === 'approve' || link.rel === 'payer-action');

			if (ppOrder.id && approveLink?.href) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: ppOrder.id });

				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: approveLink.href,
						form_fields: { token: ppOrder.id },
						method: 'GET',
					},
					acquirer_type: `${AcqName.paypal}_${Type.nonseamless}`,
				};
			}

			const message = ppOrder.details?.[0]?.description || ppOrder.message || 'PayPal order creation failed';
			await this._persistCreateOrderFailure(order, ppOrder.name || 'NO_APPROVE_LINK', message, {
				source: FAILURE_SOURCES.ACQUIRER,
			});
			return this._createErrorResponse('Payment processing error');
		} catch (e) {
			const apiError =
				e.response?.data?.details?.[0]?.description ||
				e.response?.data?.message ||
				e.message ||
				'PayPal transaction creation failed';
			console.error('Error in createOrder paypal_nonseamless', apiError);
			await this._persistCreateOrderFailure(order, e.response?.data?.name || 'CREATE_ORDER_EXCEPTION', apiError, {
				source: e.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
			});
			return this._createErrorResponse('Payment processing error');
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const orderId = order.callbackdata?.token || order.callbackdata?.orderId || order.temp_order_id;
			if (!orderId) {
				return this._statusFailure('FAILED', 'No PayPal order reference received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No PayPal order id received',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const token = await this.generateToken(reqId, order, credential);
			const authHeader = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

			let ppOrder =
				(
					await axios.get(`${baseUrl}/v2/checkout/orders/${orderId}`, {
						headers: authHeader,
						metadata: { reqId, order, name: AcqName.paypal, type: Type.nonseamless, steps: Steps.statusCheck },
					})
				).data || {};

			// Capture once the buyer has approved on the PayPal-hosted page.
			if (ppOrder.status === 'APPROVED') {
				try {
					ppOrder =
						(
							await axios.post(
								`${baseUrl}/v2/checkout/orders/${orderId}/capture`,
								{},
								{
									headers: authHeader,
									metadata: { reqId, order, name: AcqName.paypal, type: Type.nonseamless, steps: Steps.captureOrder },
								}
							)
						).data || ppOrder;
				} catch (captureErr) {
					const errData = captureErr.response?.data || {};
					const failure = classifyPaypalFailure(errData);
					return this._statusFailure(
						errData.details?.[0]?.issue || errData.name || 'CAPTURE_FAILED',
						failure.message,
						order,
						{ ...failure, step: failure.step || FAILURE_STEPS.CAPTURE }
					);
				}
			}

			const capture = ppOrder.purchase_units?.[0]?.payments?.captures?.[0] || {};
			if (capture.id) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: capture.id });
			}

			const isSuccess = PAYPAL_SUCCESS_STATUSES.includes(ppOrder.status);
			const failureDetails = isSuccess ? {} : toStatusFailureFields(classifyPaypalFailure(ppOrder));

			const paymentStatusData = {
				status: true,
				status_code: ppOrder.status,
				payment_ref: ppOrder.purchase_units?.[0]?.reference_id || order.trans_id,
				payment_id: capture.id || ppOrder.id || '',
				raw_response: ppOrder,
				...failureDetails,
			};

			// 2) Always fetch the refund status too (optional — present only when
			//    PayPal has refunds for the order).
			const refundStatus = await this.fetchRefundStatus(reqId, order, credential);

			// 3) Compose the response — refund status wins when a refund exists.
			const data = {
				...paymentStatusData,
				payment_status: paymentStatusData,
			};
			if (refundStatus) {
				data.refund_status = refundStatus;
				data.status_code = refundStatus.status_code;
				data.payment_type = 'refund';
				data.message = refundStatus.message;
			}

			return {
				success: isSuccess,
				data,
			};
		} catch (error) {
			console.error('PayPal statusCheck error:', error.message);
			return this._statusFailure('ERROR', error.message, order, {
				source: error.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'PayPal status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	/**
	 * Fetch refund status for an order by querying all refund records from the
	 * refund model and calling PayPal's GET /v2/payments/refunds/{id} for each
	 * one (PayPal has no list-refunds-for-order endpoint). Returns a normalized
	 * refund status object — or null when no refunds exist or the API fails (so
	 * statusCheck falls back to the payment status). status_code is the mapped
	 * PayFlow internal code via mapPaypalRefundStatus().
	 */
	async fetchRefundStatus(reqId, order, credential) {
		try {
			const refundRecords = await Refund.find({ trans_id: order.trans_id }).lean();
			if (!refundRecords || refundRecords.length === 0) {
				return null;
			}

			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;

			// For each refund record with an acq_refund_id, call PayPal's
			// GET /v2/payments/refunds/{id} to get its current status from PayPal.
			// Skip the OAuth round-trip when no record carries a refund id.
			const refundsWithIds = refundRecords.filter((r) => r.acq_refund_id);
			if (refundsWithIds.length === 0) {
				return null;
			}

			const token = await this.generateToken(reqId, order, credential);
			if (!token) {
				return null;
			}
			const authHeader = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

			const results = await Promise.all(
				refundsWithIds.map(async (refund) => {
					try {
						const resp = await axios.get(`${baseUrl}/v2/payments/refunds/${refund.acq_refund_id}`, {
							headers: authHeader,
							metadata: {
								reqId,
								name: AcqName.paypal,
								type: Type.nonseamless,
								steps: Steps.fetchRefunds,
							},
						});
						// GET /refunds/{id} returns the refund object directly
						// ({ id, status, amount, ... }). Skip error bodies
						// ({ name: 'RESOURCE_NOT_FOUND', ... }) which carry no id/status.
						const refundData = resp.data || {};
						if (!refundData.id || !refundData.status) {
							return null;
						}
						return refundData;
					} catch (err) {
						return null;
					}
				})
			);

			const ppRefunds = results.filter(Boolean);
			if (ppRefunds.length === 0) {
				return null;
			}

			// Use the latest refund's status as the aggregate status.
			const latest = ppRefunds[ppRefunds.length - 1];
			const nativeStatus = String(latest.status || '').toUpperCase();

			// Determine partial vs full refund. PayPal refund amounts come back in
			// MAJOR units (amount.value string like '10.99'), while order.amount is
			// stored in MINOR units — compare in the same (major) units.
			const totalRefunded = ppRefunds.reduce((sum, r) => sum + Number(r.amount?.value || 0), 0);
			const isPartial = totalRefunded < Number(order.amount) / 100;
			const mappedStatus = mapPaypalRefundStatus(nativeStatus, isPartial);

			return {
				status_code: mappedStatus,
				payment_ref: String(latest.id ?? ''),
				payment_id: String(latest.id ?? ''),
				refund_id: String(latest.id ?? ''),
				payment_type: 'refund',
				message: latest.status_details?.reason || `PayPal refund ${mappedStatus}`,
				// Complete PayPal refund status data for all refunds.
				raw_response: ppRefunds,
			};
		} catch (error) {
			console.error('Error in PayPal refund status check:', error);
			return null;
		}
	}

	/**
	 * Verifies a PayPal webhook via POST /v1/notifications/verify-webhook-signature
	 * (PAYPAL-* transmission headers + WEBHOOK_ID + event body). Expects
	 * `verification_status === 'SUCCESS'`.
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const { WEBHOOK_ID } = credential;
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const { headers = {}, body = {} } = webhookData || {};

			const token = await this.generateToken(reqId, {}, credential);
			const verifyPayload = {
				auth_algo: headers['paypal-auth-algo'],
				cert_url: headers['paypal-cert-url'],
				transmission_id: headers['paypal-transmission-id'],
				transmission_sig: headers['paypal-transmission-sig'],
				transmission_time: headers['paypal-transmission-time'],
				webhook_id: WEBHOOK_ID,
				webhook_event: body,
			};

			const response = await axios.post(`${baseUrl}/v1/notifications/verify-webhook-signature`, verifyPayload, {
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				metadata: { reqId, order: {}, name: AcqName.paypal, type: Type.nonseamless, steps: Steps.webhook },
			});

			const verified = response.data?.verification_status === 'SUCCESS';
			const resource = body.resource || {};
			const status = resource.status || '';
			const isSuccess = PAYPAL_SUCCESS_STATUSES.includes(status);

			return {
				success: verified && isSuccess,
				verified,
				data: {
					status_code: status,
					payment_ref: resource.purchase_units?.[0]?.reference_id || resource.custom_id || resource.invoice_id,
					payment_id: resource.id,
					raw_response: body,
					...(verified && !isSuccess && PAYPAL_FAILURE_STATUSES.includes(status)
						? toStatusFailureFields(classifyPaypalFailure(resource))
						: {}),
				},
			};
		} catch (error) {
			console.error('PayPal webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	/**
	 * Refund a captured payment (full or partial) via
	 * POST /v2/payments/captures/{captureId}/refund. `captureId` is the capture
	 * id stored on the order as `acquirer_transaction_id`; `amount.value` is a
	 * major-units string.
	 */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const captureId = order.acquirer_transaction_id;
			if (!captureId) {
				return {
					success: false,
					message: 'Missing capture id (acquirer_transaction_id) for PayPal refund',
					raw_response: { error: 'NO_CAPTURE_ID' },
				};
			}

			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const token = await this.generateToken(reqId, order, credential);
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.paypal, Type.nonseamless);
			const payload = {
				amount: {
					value: Number(convertedAmount).toFixed(2),
					currency_code: (order.curr_code || '').toUpperCase(),
				},
			};

			const response = await axios.post(`${baseUrl}/v2/payments/captures/${captureId}/refund`, payload, {
				headers: {
					Authorization: `Bearer ${token}`,
					'Content-Type': 'application/json',
					'PayPal-Request-Id': `refund_${order.trans_id}_${Date.now()}`,
				},
				metadata: { reqId, order, name: AcqName.paypal, type: Type.nonseamless, steps: Steps.refundOrder },
			});
			let refundStatus = '';
			switch (response.data.status) {
				case 'COMPLETED':
					refundStatus = 'REFUNDED';
					break;
				case 'PENDING':
					refundStatus = 'REFUND_PENDING';
					break;
				default:
					console.warn(`Unexpected refund status for order ${order._id}:`, response.data);
			}

			return {
				success: true,
				status_code: refundStatus || response.data?.status, // e.g. "COMPLETED" | "PENDING"
				refundid: response.data?.id,
				raw_response: response.data,
			};
		} catch (err) {
			console.error('PaypalNonSeamlessClient refund error:', err.response?.data || err.message);
			return {
				success: false,
				message: err.response?.data?.details?.[0]?.description || err.response?.data?.message || err.message,
				error_code: err.response?.status,
				raw_response: err.response?.data || { error: err.message },
			};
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
			console.error('Failed to persist PayPal createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { PaypalNonSeamlessClient };
