// src/modules/payment/acquirers/checkout/nonseamless/index.js
//
// Checkout.com non-seamless / hosted integration via the Hosted Payments Page.
// PayFlow creates a Hosted Payments session and redirects the shopper to
// Checkout's hosted page; the result returns via the success/failure/cancel
// URLs and the payment webhook.
//
// NB: Built against Checkout.com's Hosted Payments Page documentation.
// Endpoints, processing-channel-id, and webhook signature verification MUST be
// verified against the live merchant configuration before go-live. Checkout
// response codes are proprietary (not ISO 8583) — an explicit message is always
// passed to the failure classifier.

const { success } = require('zod/v4');
const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const jwt = require('jsonwebtoken');
const {
	FAILURE_SOURCES,
	FAILURE_STEPS,
	normalizeFailure,
	toStatusFailureFields,
} = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

// Terminal failure states from Checkout.com GET /payments/{id}.
// Pending / Authorized / Captured / Refunded etc. never produce failure_* fields —
// the generic layer clears failure_reason on terminal success.
const CHECKOUT_FAILURE_STATES = ['Declined', 'Expired', 'Failed'];

// Checkout webhook event types that represent a failed payment.
const WEBHOOK_FAILURE_EVENTS = ['payment_declined', 'payment_expired', 'payment_canceled'];

class CheckoutNonSeamlessClient extends IAcquirerClient {
	/**
	 * Create a Checkout Hosted Payments session and redirect the shopper to it.
	 * The result returns via the success/failure/cancel URLs and the webhook.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			const access_token = await this.getAccessToken(credential);
			if (!access_token) throw new Error('Token generation failed');

			const returnUrl = `${appUrl}/core/payment/response/${order._id}`;
			const hostedData = {
				amount: Number(order.amount) * 100, // in minor units
				currency: order.curr_code.toUpperCase(),
				reference: order.trans_id,
				description: order.desc || 'Checkout Payment',
				customer: {
					email: order.customer_email,
					name: `${order.customer_first_name} ${order.customer_last_name}`,
				},
				billing: {
					address: { country: "AE" },
				},
				success_url: returnUrl,
				failure_url: returnUrl,
				cancel_url: returnUrl,
				processing_channel_id: credential.CHANNEL_ID,
				'3ds': { enabled: true },
			};

			const resp = await this.createHostedPayment(hostedData, access_token, credential, order.trans_id);

			if (resp._links?.redirect) {
				await Order.updateOne(
					{ _id: order._id },
					{ acquirer_transaction_id: resp.id, temp_order_id: resp.id }
				);

				return {
					success: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						action_url: resp._links.redirect.href,
					},
					action_url: resp._links.redirect.href,
				};
			}

			// Checkout answered without a hosted redirect link and without throwing —
			// persist failure classification (additive — status flow unchanged).
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							source: FAILURE_SOURCES.OUR_END,
							code: 'CREATE_ORDER_FAILED',
							message: 'Checkout hosted payment creation failed',
							step: FAILURE_STEPS.CREATE_ORDER,
							raw: resp ? { id: resp.id || null, status: resp.status || null } : null,
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist Checkout createOrder failure_reason to DB:', _dbErr);
			}
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: { view_name: 'error', message: 'Checkout hosted payment creation failed' },
			};
		} catch (e) {
			console.error('CheckoutNonSeamlessClient createOrder error:', e.response?.data || e.message);
			const ckoErr = e.response?.data;
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							source: FAILURE_SOURCES.OUR_END,
							code: String(e.response?.status || 'CREATE_ORDER_EXCEPTION'),
							message:
								(Array.isArray(ckoErr?.error_codes) && ckoErr.error_codes.join('; ')) ||
								ckoErr?.error_type ||
								e.message ||
								'Checkout hosted payment creation failed',
							step: FAILURE_STEPS.CREATE_ORDER,
							raw: ckoErr ? { error_type: ckoErr.error_type, error_codes: ckoErr.error_codes } : null,
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist Checkout createOrder failure_reason to DB:', _dbErr);
			}
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					message: e.response?.data?.error_type || e.message || 'Checkout hosted payment creation failed',
				},
			};
		}
	}

	/** Status check for Checkout non-seamless via GET /payments/{id}. */
	async statusCheck(reqId, order, credential) {
		try {
			if (!order.temp_order_id) throw new Error('Missing temp_order_id for status check');
			const access_token = await this.getAccessToken(credential);
			if (!access_token) throw new Error('Token generation failed');

			const url = credential.STATUS_URL + order.temp_order_id;
			const resp = await axios.get(url, {
				headers: { Authorization: `Bearer ${access_token}` },
				metadata: { reqId, order, name: AcqName.checkout, type: Type.nonseamless, steps: Steps.statusCheck },
			});

			const s = resp.data;
			await Order.updateOne(
				{ _id: order._id },
				{ $set: { acquirer_transaction_id: s.payment_id } }
			);
			let failureDetails = {};
			if (CHECKOUT_FAILURE_STATES.includes(s.status)) {
				// 3DS info: three_ds.authentication_response — 'Y' (authenticated) and
				// 'A' (attempted) are success; anything else on a failed payment is a 3DS failure.
				const threeDsAuth = s.three_ds?.authentication_response || null;
				const is3dsFailure = !!threeDsAuth && !['Y', 'A'].includes(threeDsAuth);
				// 'Expired' is a customer-side failure (shopper never completed payment).
				const source = s.status === 'Expired' ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER;
				failureDetails = toStatusFailureFields({
					source,
					code: s.response_code || s.status,
					// Checkout response codes are proprietary (not ISO 8583) — always pass an explicit message
					message: s.response_summary || `Checkout payment ${s.status}`,
					step: is3dsFailure ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.AUTHORIZATION,
				});
			}

			return {
				success: true,
				data: {
					status_code: s.status,
					payment_ref: s.reference,
					payment_id: s.id,
					raw_response: s,
					...failureDetails,
				},
			};
		} catch (err) {
			console.error('CheckoutNonSeamlessClient statusCheck error:', err.response?.data || err.message);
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

	/** Refund a payment via POST /payments/{id}/refunds. */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const accessToken = await this.getAccessToken(credential);
			if (!accessToken) throw new Error('Token generation failed');

			// Always convert refundAmount to minor units for Checkout.com
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.checkout, Type.nonseamless);
			const paymentId = order.acquirer_transaction_id;
			const url = `${credential.ORDER_URL}/${paymentId}/refunds`;
			const payload = { amount: convertedAmount };
			const idempotencyKey = `refund_${order.trans_id}_${Date.now()}`;

			const resp = await axios.post(url, payload, {
				headers: {
					Authorization: `Bearer ${accessToken}`,
					'Content-Type': 'application/json',
					'Cko-Idempotency-Key': idempotencyKey,
				},
				metadata: { name: AcqName.checkout, type: Type.nonseamless, steps: Steps.refundOrder },
			});

			return {
				success: true,
				status_code: resp.data.status, // e.g. "Pending"
				refundid: resp.data.action_id, // the refund id
				raw_response: resp.data,
			};
		} catch (err) {
			console.error('CheckoutNonSeamlessClient refund error:', err.response?.data || err.message);
			return {
				success: false,
				message: err.response?.data?.message || err.message,
				error_code: err.response?.status,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	/** Process an inbound Checkout webhook notification into the normalized shape. */
	async webhook(webhookData) {
		try {
			const body = webhookData?.body || webhookData || {};
			const data = body.data || {};

			let failureDetails = {};
			if (WEBHOOK_FAILURE_EVENTS.includes(body.type)) {
				// payment_expired / payment_canceled are customer-side; payment_declined
				// is an acquirer-side decline.
				const source = body.type === 'payment_declined' ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.USER;
				failureDetails = toStatusFailureFields({
					source,
					code: data.response_code || body.type,
					// Checkout response codes are proprietary — always pass an explicit message
					message: data.response_summary || `Checkout ${body.type}`,
					step: FAILURE_STEPS.AUTHORIZATION,
				});
			}

			return {
				success: true,
				data: {
					status_code: data.status,
					payment_id: data.id,
					payment_ref: data.reference,
					event_type: body.type,
					raw_response: body,
					...failureDetails,
				},
			};
		} catch (err) {
			console.error('CheckoutNonSeamlessClient webhook error:', err.message);
			return {
				success: false,
				data: { status_code: 'WEBHOOK_ERROR', message: err.message },
			};
		}
	}

	/** Helper: OAuth2 client-credentials for Checkout.com (Basic auth → TOKEN_URL). */
	// async getAccessToken(credential) {
	// 	const auth = 'Basic ' + Buffer.from(`${credential.ACCESS_KEY_ID}:${credential.ACCESS_VALUE}`).toString('base64');

	// 	const params = new URLSearchParams({
	// 		grant_type: 'client_credentials',
	// 		scope: 'gateway',
	// 	});

	// 	const resp = await axios.post(credential.TOKEN_URL, params, {
	// 		headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: auth },
	// 		metadata: { name: AcqName.checkout, type: Type.nonseamless, steps: Steps.generateToken },
	// 	});

	// 	return resp.data.access_token;
	// }
	async getAccessToken(credential) {
		try {
			// Secret API Key authentication
			if (credential.ACCESS_VALUE?.startsWith('sk_')) {
				return credential.ACCESS_VALUE;
			}

			// OAuth Access Key Pair authentication
			const auth =
				'Basic ' +
				Buffer.from(
					`${credential.ACCESS_KEY_ID}:${credential.ACCESS_VALUE}`
				).toString('base64');

			const params = new URLSearchParams({
				grant_type: 'client_credentials',
				scope: 'gateway',
			});

			const resp = await axios.post(credential.TOKEN_URL, params, {
				headers: {
					'Content-Type': 'application/x-www-form-urlencoded',
					Authorization: auth,
				},
				metadata: {
					name: AcqName.checkout,
					type: Type.nonseamless,
					steps: Steps.generateToken,
				},
			});

			if (resp.data.access_token) {
				const decoded = jwt.decode(resp.data.access_token);
			}

			return resp.data.access_token;
		} catch (err) {
			console.error('Checkout OAuth Error');
			console.error('STATUS:', err.response?.status);
			console.error(
				'DATA:',
				JSON.stringify(err.response?.data, null, 2)
			);
			throw err;
		}
	}

	/** Helper: create a Hosted Payments session (bearer auth, JSON, idempotent). */
	async createHostedPayment(data, accessToken, credential, idempotencyKey) {
		try {
			const url = credential.HOSTED_URL || 'https://api.sandbox.checkout.com/hosted-payments';
			const resp = await axios.post(url, data, {
				headers: {
					Authorization: `Bearer ${accessToken}`,
					'Content-Type': 'application/json',
					'Cko-Idempotency-Key': idempotencyKey,
				},
				metadata: { name: AcqName.checkout, type: Type.nonseamless, steps: Steps.createOrder },
			});
			return resp.data;
		} catch (err) {
			console.error('CheckoutNonSeamlessClient createHostedPayment error:', err.response?.data || err.message);
			console.error('STATUS:', err.response?.status);
			console.error('DATA:', JSON.stringify(err.response?.data, null, 2));
			console.error('HEADERS:', err.response?.headers);

			return {
				success: false,
				data: {
					status_code: 'CREATE_HOSTED_PAYMENT_ERROR',
					message: err.message,
					raw_response: err.response?.data
				}
			};
		}
	}

	/** Charge not implemented for Checkout */
	async charge() {
		return { status: false, message: 'Charge not implemented for Checkout' };
	}
}

module.exports = { CheckoutNonSeamlessClient };
