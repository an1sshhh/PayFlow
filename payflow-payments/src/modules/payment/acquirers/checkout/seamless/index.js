// src/modules/payment/acquirers/checkout/seamless/index.js

const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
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

class CheckoutSeamlessClient extends IAcquirerClient {
	/**
	 * Create order for Checkout seamless.
	 * Returns a redirect URL for hosted form.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		//NOSONAR
		try {
			const pt = order.payment_method_details.type;
			let source;

			if (pt === 'UPI') {
				source = { type: 'id', id: order.payment_method_details.upi_id };
			} else if (pt === 'NETBANKING') {
				source = { type: 'netbanking', code: order.payment_method_details.bank_code };
			} else if (pt === 'WL') {
				source = { type: 'wallet', wallet: order.payment_method_details.wallet_code };
			} else {
				// CARD or fallback: build raw card object
				const cd = order.payment_method_details.card_details;
				const [m, ys] = cd.exp_date.replace(/\s+/g, '').split('/');

				let expiry_year;
				if (ys.length === 2) {
					const currentYear = new Date().getFullYear();
					const currentCentury = Math.floor(currentYear / 100) * 100;
					const twoDigitYear = parseInt(ys, 10);
					const fullYear = currentCentury + twoDigitYear;
					// If the year is more than 20 years in the past, assume it's next century
					expiry_year = fullYear < currentYear - 20 ? fullYear + 100 : fullYear;
				} else {
					expiry_year = parseInt(ys, 10);
				}

				source = {
					type: 'card',
					number: cd.card_number,
					expiry_month: parseInt(m, 10),
					expiry_year,
					name: cd.card_holder_name,
					cvv: cd.card_cvv,
				};
				console.log('CheckoutSeamlessClient createOrder using raw card:', source);
			}

			const paymentData = {
				source,
				amount: Number(order.amount) * 100, // in cents
				currency: order.curr_code.toUpperCase(),
				reference: order.trans_id,
				description: order.desc || 'Checkout Payment',
				capture: true,
				customer: {
					email: order.customer_email,
					name: `${order.customer_first_name} ${order.customer_last_name}`,
					phone: { country_code: '+91', number: order.customer_mobile },
				},
				'3ds': { enabled: true, attempt_n3d: true },
				processing_channel_id: credential.CHANNEL_ID,
				success_url: `${appUrl}/core/payment/response/${order._id}`,
				failure_url: `${appUrl}/core/payment/response/${order._id}`,
			};

			// 1) get OAuth token
			const access_token = await this.getAccessToken(credential);
			if (!access_token) throw new Error('Token generation failed');

			// 2) if it's a card, swap raw card for a token
			if (pt === 'CARD' && source.type === 'card') {
				const cardTokenResp = await this.createCardToken(source, credential);
				if (!cardTokenResp.token) throw new Error('Card token generation failed');
				paymentData.source = { type: 'token', token: cardTokenResp.token };
			}

			// 3) create the payment
			const paymentResp = await this.createPayment(paymentData, access_token, credential, order.trans_id);

			// 4) redirect the user to the hosted form
			if (paymentResp._links?.redirect) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: paymentResp.id });
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: paymentResp._links.redirect.href,
				};
			}

			// fallback error — Checkout answered but gave no redirect link, i.e. a
			// synchronous decline (approved:false / response_code) or malformed response
			const isAcquirerDecline = paymentResp?.approved === false || !!paymentResp?.response_code;
			let rawDecline = null;
			if (paymentResp) {
				rawDecline = {
					id: paymentResp.id,
					status: paymentResp.status,
					response_code: paymentResp.response_code,
					response_summary: paymentResp.response_summary,
				};
			}
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							source: isAcquirerDecline ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
							code: paymentResp?.response_code || paymentResp?.status || null,
							// Checkout response codes are proprietary (not ISO 8583) — always pass an explicit message
							message: paymentResp?.response_summary || 'Checkout payment failed',
							step: FAILURE_STEPS.CREATE_ORDER,
							raw: rawDecline,
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist createOrder failure_reason to DB:', _dbErr);
			}
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: { view_name: 'error', message: 'Checkout payment failed' },
			};
		} catch (e) {
			console.error('CheckoutSeamlessClient createOrder error:', e);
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
								'Checkout payment failed',
							step: FAILURE_STEPS.CREATE_ORDER,
							raw: ckoErr ? { error_type: ckoErr.error_type, error_codes: ckoErr.error_codes } : null,
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist createOrder failure_reason to DB:', _dbErr);
			}
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: { view_name: 'error', message: e.message || 'Checkout payment failed' },
			};
		}
	}

	/**
	 * Status check for Checkout seamless.
	 */
	async statusCheck(reqId, order, credential) {
		try {
			if (!order.temp_order_id) throw new Error('Missing temp_order_id for status check');
			const access_token = await this.getAccessToken(credential);
			if (!access_token) throw new Error('Token generation failed');

			const url = credential.STATUS_URL + order.temp_order_id;
			const resp = await axios.get(url, {
				headers: { Authorization: `Bearer ${access_token}` },
				metadata: { reqId, order, name: AcqName.checkout, type: Type.seamless, steps: Steps.statusCheck },
			});

			const s = resp.data;

			// Terminal failure states from Checkout.com GET /payments/{id}.
			// Pending / Authorized / Captured / Refunded etc. never produce failure_* fields —
			// the generic layer clears failure_reason on terminal success.
			const CHECKOUT_FAILURE_STATES = ['Declined', 'Expired', 'Failed'];
			let failureDetails = {};
			if (CHECKOUT_FAILURE_STATES.includes(s.status)) {
				// 3DS info: three_ds.authentication_response — 'Y' (authenticated) and
				// 'A' (attempted) are success; anything else on a failed payment is a 3DS failure.
				const threeDsAuth = s.three_ds?.authentication_response || null;
				const is3dsFailure = !!threeDsAuth && !['Y', 'A'].includes(threeDsAuth);
				failureDetails = toStatusFailureFields({
					source: FAILURE_SOURCES.ACQUIRER,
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
			console.error('CheckoutSeamlessClient statusCheck error:', err);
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

	async refund(reqId, order, credential, refundAmount) {
		try {
			// 1) get OAuth token
			const accessToken = await this.getAccessToken(credential);
			if (!accessToken) throw new Error('Token generation failed');

			// Always convert refundAmount to cents for Checkout.com
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.checkout, Type.seamless);

			// 2) call Refunds endpoint
			const paymentId = order.temp_order_id;
			const url = `${credential.ORDER_URL}/${paymentId}/refunds`;
			const payload = { amount: convertedAmount };
			const idempotencyKey = `refund_${order.trans_id}_${Date.now()}`;

			const headers = {
				Authorization: `Bearer ${accessToken}`,
				'Content-Type': 'application/json',
				'Cko-Idempotency-Key': idempotencyKey,
			};

			const resp = await axios.post(url, payload, {
				headers,
				metadata: {
					name: AcqName.checkout,
					type: Type.seamless,
					steps: Steps.refund,
				},
			});

			return {
				success: true,
				status_code: resp.data.status, // e.g. "Pending"
				refundid: resp.data.id, // the refund id
				raw_response: resp.data,
			};
		} catch (err) {
			console.error('CheckoutSeamlessClient refund error:', err.response?.data || err.message);
			return {
				success: false,
				message: err.response?.data?.message || err.message,
				error_code: err.response?.status,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	/** Helper: OAuth2 client‑credentials for Checkout.com */
	async getAccessToken(credential) {
		const auth = 'Basic ' + Buffer.from(`${credential.ACCESS_KEY_ID}:${credential.ACCESS_VALUE}`).toString('base64');

		const params = new URLSearchParams({
			grant_type: 'client_credentials',
			scope: 'gateway',
		});

		const resp = await axios.post(credential.TOKEN_URL, params, {
			headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: auth },
			metadata: {
				name: AcqName.checkout,
				type: Type.seamless,
				steps: Steps.getAccessToken,
			},
		});

		return resp.data.access_token;
	}

	/**
	 * Helper: tokenize a card (public key auth)
	 * uses the correct sandbox endpoint POST /tokens
	 * Docs: https://www.checkout.com/docs/developer-resources/testing/payments-testing
	 */
	async createCardToken(source, credential) {
		try {
			// ensure we're pointing at /tokens, not /tokens/card
			const tokenUrl = credential.CARD_TOKEN_URL || 'https://api.sandbox.checkout.com/tokens';

			const tokenPayload = {
				type: 'card',
				number: source.number,
				expiry_month: source.expiry_month,
				expiry_year: source.expiry_year,
				name: source.name,
				cvv: source.cvv,
			};

			const resp = await axios.post(tokenUrl, tokenPayload, {
				headers: {
					Authorization: credential.PUBLIC_API_KEY,
					'Content-Type': 'application/json',
				},
				metadata: {
					name: AcqName.checkout,
					type: Type.seamless,
					steps: Steps.createCardToken,
				},
			});
			return resp.data;
		} catch (error) {
			console.error('ERROR creating card token:', error.response?.data || error.message);
			return {};
		}
	}

	/**
	 * Helper: create the payment order (bearer auth)
	 * includes an idempotency key
	 */
	async createPayment(data, accessToken, credential, idempotencyKey) {
		const headers = {
			Authorization: `Bearer ${accessToken}`,
			'Content-Type': 'application/json',
			'Cko-Idempotency-Key': idempotencyKey,
		};
		const resp = await axios.post(credential.ORDER_URL, data, {
			headers,
			metadata: { name: AcqName.checkout, type: Type.seamless, steps: Steps.createPayment },
		});
		return resp.data;
	}

	/** Refund not implemented for Checkout */
	// async refund() {
	// 	return { status: false, message: 'Refund not implemented for Checkout' };
	// }

	/** Charge not implemented for Checkout */
	async charge() {
		return { status: false, message: 'Charge not implemented for Checkout' };
	}
}

module.exports = { CheckoutSeamlessClient };
