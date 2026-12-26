// src/modules/payment/acquirers/paypal/seamless/index.js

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

// PayPal Advanced Card Payments (ACDC) seamless client.
//
// Card data is collected on the PayFlow host page and sent server-to-server to
// PayPal via the Orders v2 `payment_source.card` field; PayFlow drives the 3DS
// redirect (the `payer-action` link returned when the issuer requires SCA).
//
// Flow: authenticate (client_credentials → Bearer access_token) → create a
// CAPTURE-intent Order with the card in `payment_source` → branch on status:
//   - COMPLETED                → funds already captured, success.
//   - PAYER_ACTION_REQUIRED    → 3DS: redirect the buyer to the `payer-action`
//                                link; the buyer returns to our response URL.
//   - CREATED / APPROVED       → capture (POST /capture) then re-check status.
//   - DECLINED / VOIDED / else → decline (classify + persist failure_reason).
//
// TODO(go-live): confirm against the merchant's PayPal app / account:
//   - **ACDC (Advanced Card Payments) requires PayPal account approval and is
//     region-limited** — the merchant account must be explicitly enabled for
//     card processing (`payment_source.card`) or every createOrder is rejected.
//   - BASE_URL: sandbox `https://api-m.sandbox.paypal.com`, prod
//     `https://api-m.paypal.com`.
//   - Credential names: CLIENT_ID / CLIENT_SECRET (OAuth Basic auth), WEBHOOK_ID
//     (webhook signature verification).
//   - Intent is CAPTURE (funds captured on approval / return). If AUTHORIZE is
//     wanted instead, change `intent` and the capture endpoint to `/authorize`.
//   - 3DS is requested via `payment_source.card.attributes.verification.method`
//     = SCA_WHEN_REQUIRED; when the issuer challenges, PayPal returns
//     PAYER_ACTION_REQUIRED + a `payer-action` link and captures on return.
//   - `amount.value` MUST be a MAJOR-units string with 2 decimals (e.g. '10.00').
//   - `PayPal-Request-Id` is set to `order.trans_id` for idempotency.
//   - Refunds hit POST /v2/payments/captures/{captureId}/refund where captureId
//     is the stored `acquirer_transaction_id`; `amount.value` is a major-units
//     string. `PAYPAL_SL` is not registered in `convertRefundAmount`, so it
//     falls through to the decimal (major-units) default — verify at go-live.
//   - Webhook verification uses POST /v1/notifications/verify-webhook-signature
//     with the PAYPAL-* transmission headers + WEBHOOK_ID; expects
//     verification_status === 'SUCCESS'.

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
 * Converts a "MM/YY" (or "MM/YYYY") card expiry into PayPal's required
 * `YYYY-MM` format. A 2-digit year is expanded against the current century,
 * rolling forward a century for years that would otherwise be far in the past.
 * @param {string} expDate - Card expiry in "MM/YY" or "MM/YYYY" form
 * @returns {string} Expiry as "YYYY-MM"
 */
function toPaypalExpiry(expDate) {
	const [month, yearStr] = String(expDate).replace(/\s+/g, '').split('/');
	let year = yearStr;
	if (yearStr && yearStr.length === 2) {
		const currentYear = new Date().getFullYear();
		const currentCentury = Math.floor(currentYear / 100) * 100;
		const twoDigitYear = parseInt(yearStr, 10);
		const fullYear = currentCentury + twoDigitYear;
		year = String(fullYear < currentYear - 20 ? fullYear + 100 : fullYear);
	}
	return `${year}-${String(month).padStart(2, '0')}`;
}

/**
 * Classifies a non-success PayPal order / capture error. PayPal surfaces decline
 * detail under `details[0].issue` / `details[0].description` (e.g.
 * INSTRUMENT_DECLINED) and a capture `status`. A buyer who never approved (order
 * stays CREATED / PAYER_ACTION_REQUIRED, or cancelled back to us) is a USER
 * failure; anything else is treated as an acquirer decline, marked 3DS when the
 * message is authentication-related. Mirrors the PayPal non-seamless classifier.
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

class PaypalSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.paypal, Type.seamless);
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
			metadata: { reqId, order, name: AcqName.paypal, type: Type.seamless, steps: Steps.generateToken },
		});

		return response.data?.access_token;
	}

	/**
	 * Create + capture a PayPal Order server-to-server with card details
	 * (Advanced Card Payments / ACDC). Card data is collected on the PayFlow host
	 * page; PayFlow drives the 3DS redirect via the `payer-action` link. Only CARD
	 * is supported in seamless mode.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			const pt = order.payment_method_details?.type;
			if (pt !== 'CARD') {
				return {
					status: false,
					type: viewTypes.RENDER,
					render_data: { view_name: 'error', message: `PayPal seamless supports CARD only, got ${pt}` },
				};
			}

			const { CLIENT_ID, CLIENT_SECRET } = credential;
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			if (!CLIENT_ID || !CLIENT_SECRET) {
				await this._persistFailure(order, FAILURE_STEPS.CREATE_ORDER, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'MISSING_CREDENTIALS',
					message: 'Missing required PayPal credentials',
				});
				return this._errorRender('PayPal configuration error');
			}

			const token = await this.generateToken(reqId, order, credential);
			if (!token) {
				await this._persistFailure(order, FAILURE_STEPS.CREATE_ORDER, {
					source: FAILURE_SOURCES.ACQUIRER,
					code: 'TOKEN_FAILED',
					message: 'PayPal authentication failed',
				});
				return this._errorRender('Payment processing error');
			}

			const cd = order.payment_method_details.card_details;

			// Build billing address; only include fields we have
			const billingAddress = {};
			if (order.customer_address || order.billing_address) {
				billingAddress.address_line_1 = order.customer_address || order.billing_address;
			}
			if (order.customer_city) {
				billingAddress.admin_area_2 = order.customer_city;
			}
			if (order.customer_state) {
				billingAddress.admin_area_1 = order.customer_state;
			}
			if (order.customer_zip || order.customer_postal_code) {
				billingAddress.postal_code = order.customer_zip || order.customer_postal_code;
			}

			// country_code is REQUIRED by PayPal; use order country or default to US
			const countryCode = (order.customer_country || 'US').toUpperCase().trim();
			if (countryCode && countryCode.length === 2) {
				billingAddress.country_code = countryCode;
			} else {
				billingAddress.country_code = 'US'; // PayPal default fallback
			}

			// Build card payment source
			const cardPaymentSource = {
				number: cd.card_number,
				expiry: toPaypalExpiry(cd.exp_date),
				security_code: cd.card_cvv,
				name: cd.card_holder_name || `${order.customer_first_name || ''} ${order.customer_last_name || ''}`.trim(),
				billing_address: billingAddress, // Always include; PayPal requires it
				attributes: {
					verification: { method: 'SCA_WHEN_REQUIRED' },
				},
			};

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
				payment_source: {
					card: cardPaymentSource,
				},
			};
			const response = await axios.post(`${baseUrl}/v2/checkout/orders`, payload, {
				headers: {
					Authorization: `Bearer ${token}`,
					'Content-Type': 'application/json',
					'PayPal-Request-Id': order.trans_id,
				},
				metadata: { reqId, order, name: AcqName.paypal, type: Type.seamless, steps: Steps.createOrder },
			});

			let ppOrder = response.data || {};
			await Order.updateOne({ _id: order._id }, { temp_order_id: ppOrder.id });

			// Issuer requires additional authentication (3DS) — redirect the buyer
			// to the payer-action link. This is a redirect, NOT a failure.
			if (ppOrder.status === 'PAYER_ACTION_REQUIRED') {
				const links = Array.isArray(ppOrder.links) ? ppOrder.links : [];
				const payerAction = links.find((link) => link.rel === 'payer-action');
				if (payerAction?.href) {
					return {
						status: true,
						type: viewTypes.POST_FORM,
						form: '',
						method: 'get',
						action_url: payerAction.href,
					};
				}
			}

			// Funds already captured on create.
			if (PAYPAL_SUCCESS_STATUSES.includes(ppOrder.status)) {
				return this._completedResponse(order, ppOrder);
			}

			// Card approved but not yet captured — capture then re-check.
			if (ppOrder.status === 'CREATED' || ppOrder.status === 'APPROVED') {
				try {
					const captureResp = await axios.post(
						`${baseUrl}/v2/checkout/orders/${ppOrder.id}/capture`,
						{},
						{
							headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
							metadata: { reqId, order, name: AcqName.paypal, type: Type.seamless, steps: Steps.captureOrder },
						}
					);
					ppOrder = captureResp.data || ppOrder;
				} catch (captureErr) {
					const errData = captureErr.response?.data || {};
					const failure = classifyPaypalFailure(errData);
					await this._persistFailure(order, failure.step || FAILURE_STEPS.CAPTURE, failure, errData);
					return this._errorRender(failure.message || 'Payment processing error');
				}

				if (PAYPAL_SUCCESS_STATUSES.includes(ppOrder.status)) {
					return this._completedResponse(order, ppOrder);
				}
			}

			// Terminal non-success (DECLINED / VOIDED / FAILED / unexpected).
			const failure = classifyPaypalFailure(ppOrder);
			await this._persistFailure(order, failure.step || FAILURE_STEPS.CREATE_ORDER, failure, ppOrder);
			return this._errorRender(failure.message || 'Payment processing error');
		} catch (e) {
			const apiError =
				e.response?.data?.details?.[0]?.description ||
				e.response?.data?.message ||
				e.message ||
				'PayPal transaction creation failed';
			const errorDetails = e.response?.data || {};
			console.error('Error in createOrder paypal_seamless', apiError);
			console.error('Full PayPal error response:', JSON.stringify(errorDetails, null, 2));
			await this._persistFailure(order, FAILURE_STEPS.CREATE_ORDER, {
				source: e.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code: e.response?.data?.name || 'CREATE_ORDER_EXCEPTION',
				message: apiError,
			});
			return this._errorRender('Payment processing error');
		}
	}

	/**
	 * Query a PayPal order's status; capture it when it is APPROVED. Maps
	 * COMPLETED → success, DECLINED / VOIDED / not-approved → failure.
	 */
	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = credential.BASE_URL || DEFAULT_BASE_URL;
			const orderId = order.temp_order_id || order.callbackdata?.token || order.callbackdata?.orderId;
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
						metadata: { reqId, order, name: AcqName.paypal, type: Type.seamless, steps: Steps.statusCheck },
					})
				).data || {};

			// Capture once the issuer has authenticated the buyer (3DS return).
			if (ppOrder.status === 'APPROVED') {
				try {
					ppOrder =
						(
							await axios.post(
								`${baseUrl}/v2/checkout/orders/${orderId}/capture`,
								{},
								{
									headers: authHeader,
									metadata: { reqId, order, name: AcqName.paypal, type: Type.seamless, steps: Steps.captureOrder },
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
								type: Type.seamless,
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
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.paypal, Type.seamless);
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
				metadata: { reqId, order, name: AcqName.paypal, type: Type.seamless, steps: Steps.refundOrder },
			});

			return {
				success: true,
				status_code: response.data?.status, // e.g. "COMPLETED" | "PENDING"
				refundid: response.data?.id,
				raw_response: response.data,
			};
		} catch (err) {
			console.error('PaypalSeamlessClient refund error:', err.response?.data || err.message);
			return {
				success: false,
				message: err.response?.data?.details?.[0]?.description || err.response?.data?.message || err.message,
				error_code: err.response?.status,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	/**
	 * Verifies a PayPal webhook via POST /v1/notifications/verify-webhook-signature
	 * (PAYPAL-* transmission headers + WEBHOOK_ID + event body). Expects
	 * `verification_status === 'SUCCESS'`. Mirrors the non-seamless client.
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
				metadata: { reqId, order: {}, name: AcqName.paypal, type: Type.seamless, steps: Steps.webhook },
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

	//------------------------------------------------------------------------------
	// Helpers

	/** Persist a captured order: save the capture id and return a success redirect. */
	async _completedResponse(order, ppOrder) {
		// When status is COMPLETED, the capture may be nested differently
		// Try both paths: captures array (after explicit capture) or payment_source (on create)
		let captureId = ppOrder.purchase_units?.[0]?.payments?.captures?.[0]?.id;

		// If not found in captures, try the order id as fallback
		if (!captureId) {
			captureId = ppOrder.id;
		}

		if (captureId) {
			await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: captureId });
		}

		// Return success data directly (pattern from HyperPay)
		// The payment response processor will handle the status mapping and redirect
		return {
			success: true,
			data: {
				status_code: ppOrder.status,
				acquirer_transaction_id: captureId || ppOrder.id || '',
				payment_ref: ppOrder.purchase_units?.[0]?.reference_id || order.trans_id,
				payment_id: captureId || ppOrder.id || '',
				message: 'Payment completed successfully',
				raw_response: ppOrder,
			},
		};
	}

	_errorRender(message) {
		return {
			status: false,
			type: viewTypes.RENDER,
			render_data: { view_name: 'error', message },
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

	async _persistFailure(order, step, failure, raw) {
		try {
			await Order.updateOne(
				{ _id: order._id },
				{
					failure_reason: normalizeFailure({
						source: failure.source || FAILURE_SOURCES.ACQUIRER,
						code: failure.code,
						message: failure.message,
						step: failure.step || step,
						raw: raw !== undefined ? raw : null,
					}),
				}
			);
		} catch (_dbErr) {
			console.error('Failed to persist PayPal createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { PaypalSeamlessClient };
