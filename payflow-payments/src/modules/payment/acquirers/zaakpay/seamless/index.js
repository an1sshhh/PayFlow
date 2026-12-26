const crypto = require('crypto');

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

// Zaakpay proprietary responseCode: '100' = success, anything else is a failure.
const ZAAKPAY_SUCCESS_CODE = '100';

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * Zaakpay response. Zaakpay `responseCode` is proprietary (non-ISO 8583), so
 * the human `responseDescription` is always passed as the explicit message.
 * Customer-cancelled responses map to USER; authentication/OTP/3DS failures
 * get step '3DS', everything else stays at CREATE_ORDER for this client.
 * @param {object} responseData - Zaakpay response body ({ responseCode, responseDescription, ... })
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyZaakpayFailure(responseData = {}) {
	const code = responseData.responseCode != null ? String(responseData.responseCode) : null;
	const message = responseData.responseDescription || 'Zaakpay transaction failed';
	const isUserCancelled = /cancel/i.test(message);
	const is3dsFailure = /3-?d(s|\s?secure)|authenticat|otp/i.test(message);
	return {
		source: isUserCancelled ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
		code,
		message,
		step: is3dsFailure ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.CREATE_ORDER,
	};
}

class ZaakpaySeamlessClient extends IAcquirerClient {
	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			const paymentType = order.payment_method_details.type;
			let data = {};

			switch (paymentType) {
				case 'UPI':
					data = {
						merchantIdentifier: credential.IDENTIFIER,
						showMobile: true,
						mode: 0,
						returnUrl: `${process.env.APP_URL || 'https://secure.vernostpayuat.com'}/core/payment/response/${order._id}`,
						orderDetail: {
							orderId: order.trans_id,
							amount: Number(order.amount),
							currency: order.curr_code.toUpperCase(),
							purpose: 1,
							productDescription: order.desc,
							email: order.customer_email,
						},
						paymentInstrument: {
							paymentMode: 'UPI',
							netbanking: {
								bankid: order.payment_method_details.upi?.vpa || '',
							},
						},
						debitorcredit: 'upi',
					};
					break;
				case 'NETBANKING': {
					// Add NETBANKING logic here if needed
					const failure = {
						source: FAILURE_SOURCES.OUR_END,
						code: 'UNSUPPORTED_PAYMENT_TYPE',
						message: 'NETBANKING not implemented',
						step: FAILURE_STEPS.CREATE_ORDER,
					};
					await this.persistCreateOrderFailure(order._id, failure);
					return {
						status: false,
						type: viewTypes.RENDER,
						render_data: {
							view_name: 'error',
							message: 'NETBANKING not implemented',
						},
						...toStatusFailureFields(failure),
					};
				}
				case 'WL': {
					// Add WL logic here if needed
					const failure = {
						source: FAILURE_SOURCES.OUR_END,
						code: 'UNSUPPORTED_PAYMENT_TYPE',
						message: 'WL not implemented',
						step: FAILURE_STEPS.CREATE_ORDER,
					};
					await this.persistCreateOrderFailure(order._id, failure);
					return {
						status: false,
						type: viewTypes.RENDER,
						render_data: {
							view_name: 'error',
							message: 'WL not implemented',
						},
						...toStatusFailureFields(failure),
					};
				}
				default: {
					const failure = {
						source: FAILURE_SOURCES.OUR_END,
						code: 'UNSUPPORTED_PAYMENT_TYPE',
						message: 'Unsupported payment type',
						step: FAILURE_STEPS.CREATE_ORDER,
					};
					await this.persistCreateOrderFailure(order._id, failure);
					return {
						status: false,
						type: viewTypes.RENDER,
						render_data: {
							view_name: 'error',
							message: 'Unsupported payment type',
						},
						...toStatusFailureFields(failure),
					};
				}
			}

			const checksum = await this.generateChecksum(JSON.stringify(data), credential);

			if (!checksum) {
				const failure = {
					source: FAILURE_SOURCES.OUR_END,
					code: 'CHECKSUM_GENERATION_FAILED',
					message: 'Checksum generation failed',
					step: FAILURE_STEPS.CREATE_ORDER,
				};
				await this.persistCreateOrderFailure(order._id, failure);
				return {
					status: false,
					type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						message: 'Checksum generation failed',
					},
					...toStatusFailureFields(failure),
				};
			}

			const response = await this.createOrderRequest(reqId, data, checksum, credential);

			// Zaakpay responds synchronously with a proprietary responseCode ('100' =
			// success). On an immediate decline, persist the classification directly —
			// the existing redirect flow below is unchanged (additive only).
			if (response?.responseCode != null && String(response.responseCode) !== ZAAKPAY_SUCCESS_CODE) {
				await this.persistCreateOrderFailure(order._id, {
					...classifyZaakpayFailure(response),
					raw: {
						responseCode: String(response.responseCode),
						responseDescription: response.responseDescription || null,
					},
				});
			}

			return {
				status: true,
				type: viewTypes.REDIRECT,
				acquirer_transaction_id: response?.transactionId || '',
				action_url:
					response?.paymentUrl ||
					`${process.env.APP_URL || 'https://secure.vernostpayuat.com'}/core/payment/response/${order._id}`,
				raw_response: response,
			};
		} catch (error) {
			console.error('Zaakpay seamless error:', error);
			// Genuine Zaakpay decline body (responseCode present) is ACQUIRER/USER;
			// exceptions and network errors without one are OUR_END.
			const errorData = error.response?.data;
			let failure;
			if (errorData?.responseCode != null && String(errorData.responseCode) !== ZAAKPAY_SUCCESS_CODE) {
				failure = {
					...classifyZaakpayFailure(errorData),
					raw: {
						responseCode: String(errorData.responseCode),
						responseDescription: errorData.responseDescription || null,
					},
				};
			} else {
				failure = {
					source: FAILURE_SOURCES.OUR_END,
					code: String(error.response?.status || 'CREATE_ORDER_EXCEPTION'),
					message: error.message || 'Zaakpay payment failed',
					step: FAILURE_STEPS.CREATE_ORDER,
				};
			}
			await this.persistCreateOrderFailure(order._id, failure);
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					message: error.message || 'Zaakpay payment failed',
				},
				...toStatusFailureFields(failure),
			};
		}
	}

	/**
	 * Persists `failure_reason` directly on the order via `Order.updateOne`.
	 * Several createOrder callers do not persist the flat failure_* fields from
	 * the return object, so the write must happen here. Never throws — DB
	 * errors are logged and swallowed so the payment flow is unaffected.
	 * @param {string|object} orderId - Order `_id`
	 * @param {{ source: string, code?: string|null, message?: string, step?: string, raw?: object }} failure - Partial failure input for normalizeFailure
	 * @returns {Promise<void>}
	 */
	async persistCreateOrderFailure(orderId, failure) {
		try {
			await Order.updateOne({ _id: orderId }, { failure_reason: normalizeFailure(failure) });
		} catch (_dbErr) {
			console.error('Failed to persist Zaakpay createOrder failure_reason to DB:', _dbErr);
		}
	}

	async generateChecksum(data, credential) {
		const hmac = crypto.createHmac('sha256', credential.SECRET_KEY);
		hmac.update(data);
		return hmac.digest('hex');
	}

	async createOrderRequest(reqId, data, checksum, credential) {
		try {
			const payload = new URLSearchParams();
			payload.append('data', JSON.stringify(data));
			payload.append('checksum', checksum);

			const response = await axios.post(credential.ORDER_URL, payload, {
				headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
				metadata: {
					reqId: reqId,
					order: data,
					name: AcqName.zaakpay,
					type: Type.seamless,
					steps: Steps.createOrder,
				},
			});
			return response.data;
		} catch (error) {
			console.error('Zaakpay createOrderRequest error:', error);
			throw error;
		}
	}

	async createQRTransaction(reqId, order, credential) {
		try {
			const data = {
				merchantIdentifier: credential.IDENTIFIER,
				showMobile: true,
				mode: 0,
				returnUrl: `${process.env.APP_URL || 'https://secure.vernostpayuat.com'}/core/payment/response/${order._id}`,
				orderDetail: {
					orderId: order.trans_id,
					amount: Number(order.amount),
					currency: order.curr_code.toUpperCase(),
					productDescription: 'Test Automation',
					email: order.customer_email,
					phone: order.customer_mobile,
					extra1: 'udf1',
					extra2: 'udf2',
					extra3: 'udf3',
					extra4: 'udf4',
					extra5: 'udf5',
					// productDescription: 'pd',
					product1Description: 'pd1',
					product2Description: 'pd2',
					product3Description: 'pd3',
					product4Description: 'pd4',
					firstName: 'Test_Fir',
					lastName: 'Test_Las',
				},
				paymentInstrument: {
					paymentMode: 'UPIAPP',
					netbanking: {
						bankid: '',
					},
				},
				billingAddress: {
					city: 'Gurgaon',
				},
				shippingAddress: {
					city: 'Gurgaon',
				},
			};

			const checksum = await this.generateChecksum(JSON.stringify(data), credential);

			if (!checksum) {
				return { status: false };
			}

			const response = await this.createOrderRequest(reqId, data, checksum, credential);

			return {
				status: true,
				type: viewTypes.REDIRECT,
				acquirer_transaction_id: response?.transactionId || '',
				action_url:
					response?.paymentUrl ||
					`${process.env.APP_URL || 'https://secure.vernostpayuat.com'}/core/payment/response/${order._id}`,
				raw_response: response,
			};
		} catch (err) {
			return { status: false, error: err.message };
		}
	}
}

module.exports = { ZaakpaySeamlessClient };
