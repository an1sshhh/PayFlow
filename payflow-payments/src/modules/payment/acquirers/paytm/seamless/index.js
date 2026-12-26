const config = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { StepStatus } = require('../../../../../types/stepStatus.js');
const { FAILURE_SOURCES, FAILURE_STEPS, normalizeFailure, toStatusFailureFields } = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');
const PaytmChecksum = require('../paytm_helper/PaytmChecksum.js');
const crypto = require('crypto');

// Paytm RESPCODEs that indicate the customer abandoned/cancelled the payment.
const PAYTM_USER_CANCELLED_CODES = ['141', '1509'];

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * Paytm seamless createOrder response. Prefers the transaction-level
 * `txnInfo` (RESPCODE/RESPMSG — a genuine acquirer decline, or USER when
 * Paytm indicates customer cancellation), falls back to the API-level
 * `resultInfo` (resultCode/resultMsg), and classifies as OUR_END when there
 * is no acquirer response body at all (exception / network error). Paytm
 * codes are proprietary (not ISO 8583), so the human message is always
 * passed explicitly. Step is '3DS' for authentication/OTP-related failures,
 * otherwise CREATE_ORDER.
 * @param {object|null|undefined} responseData - Raw Paytm response ({ body: { txnInfo, resultInfo } })
 * @param {string} fallbackMessage - Message to use when Paytm sent no message
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyPaytmCreateOrderFailure(responseData, fallbackMessage) {
	const txnInfo = responseData?.body?.txnInfo;
	const resultInfo = responseData?.body?.resultInfo;
	let code = null;
	if (txnInfo?.RESPCODE != null) {
		code = String(txnInfo.RESPCODE);
	} else if (resultInfo?.resultCode != null) {
		code = String(resultInfo.resultCode);
	}
	const acquirerMessage = txnInfo?.RESPMSG || resultInfo?.resultMsg || null;
	const message = acquirerMessage || fallbackMessage || 'Paytm order creation failed';
	const isUserCancelled = PAYTM_USER_CANCELLED_CODES.includes(code) || /cancel/i.test(acquirerMessage || '');
	const is3dsFailure = /3-?d(s|\s?secure)|authenticat|otp/i.test(acquirerMessage || '');
	let source = FAILURE_SOURCES.OUR_END;
	if (txnInfo || resultInfo) {
		source = isUserCancelled ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER;
	}
	return {
		source,
		code,
		message,
		step: is3dsFailure ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.CREATE_ORDER,
	};
}

/**
 * Persists failure classification directly — some createOrder callers do not
 * persist the flat failure_* fields from the return object.
 * @param {string} orderId - Order document _id
 * @param {{ source: string, code: string|null, message: string, step: string }} failureInput - Partial failure details
 */
async function persistCreateOrderFailure(orderId, failureInput) {
	try {
		await Order.updateOne({ _id: orderId }, { failure_reason: normalizeFailure(failureInput) });
	} catch (_dbErr) {
		console.error('Failed to persist Paytm createOrder failure_reason to DB:', _dbErr);
	}
}

class PaytmSeamlessClient extends IAcquirerClient {

	async createOrder(order, merchantInfo, credential) {
		try {
			const paymentType = order.payment_method_details.type;

			// Build initial parameters
			const params = this._buildOrderParams(order, credential);

			// Handle wallet payments separately
			if (paymentType === 'WL') {
				return await this._processWalletPayment(params, order, credential);
			}

			// Generate hash for other payment types
			const hashData = await this._generateHash(params, credential);

			if (!hashData?.status) {
				const failureInput = classifyPaytmCreateOrderFailure(
					hashData?.data,
					hashData?.error || 'Failed to generate transaction token'
				);
				await persistCreateOrderFailure(order._id, failureInput);
				return {
					status: false,
					step: Steps.createOrder,
					stepStatus: StepStatus.FAILED,
					message: 'Failed to generate transaction token',
					...toStatusFailureFields(failureInput),
				};
			}

			// Build payment request
			const paymentReq = this._buildPaymentRequest(order, paymentType, merchantInfo, credential);

			// Process payment with Paytm
			const paymentResponse = await this._processPayment(paymentReq, hashData, credential);

			if (!paymentResponse.status) {
				const failureInput = classifyPaytmCreateOrderFailure(
					paymentResponse.data,
					paymentResponse.error || 'Acquirer issue'
				);
				await persistCreateOrderFailure(order._id, failureInput);
				return {
					status: false,
					step: Steps.createOrder,
					stepStatus: StepStatus.FAILED,
					type: viewTypes.ERROR_FORM,
					form: {
						message: paymentResponse.data?.body?.txnInfo?.RESPMSG || 'Acquirer issue',
						action_url: `${config.appUrl}/core/payment/response/${order._id}`,
					},
					...toStatusFailureFields(failureInput),
				};
			}

			// Build form data from payment response
			const formData = this._buildFormData(paymentResponse);

			return {
				status: true,
				step: Steps.createOrder,
				stepStatus: StepStatus.SUCCESS,
				type: viewTypes.POST_FORM,
				form: formData.form,
				action_url: formData.action_url,
				raw_response: paymentResponse,
			};
		} catch (error) {
			console.error('Error in Paytm Seamless createOrder:', error);
			const failureInput = {
				source: FAILURE_SOURCES.OUR_END,
				code: 'CREATE_ORDER_EXCEPTION',
				message: error.message || 'Paytm order creation failed',
				step: FAILURE_STEPS.CREATE_ORDER,
			};
			await persistCreateOrderFailure(order._id, failureInput);
			return {
				status: false,
				step: Steps.createOrder,
				stepStatus: StepStatus.FAILED,
				message: error.message,
				...toStatusFailureFields(failureInput),
			};
		}
	}

	/**
	 * Checks the status of a transaction (delegates to non-seamless)
	 */
	async statusCheck(order, credential, args = {}) {
		try {
			// Handle timeout scenario
			if (args.req?.query?.timeout === 'true') {
				return {
					status: true,
					step: Steps.statusCheck,
					stepStatus: StepStatus.FAILED,
					status_code: 'TXN_FAILURE',
					amount: order.amount.toFixed(2),
					payment_ref: order.trans_id,
					payment_type: '',
					payment_id: this._generateRandomId(),
					message: 'Timeout',
					raw_response: '',
					// Terminal failure: the customer did not complete the payment
					// before the host-page session timed out.
					...toStatusFailureFields({
						source: FAILURE_SOURCES.USER,
						code: 'TIMEOUT',
						message: 'Transaction timed out before the customer completed the payment',
						step: FAILURE_STEPS.AUTHORIZATION,
					}),
				};
			}

			// Delegate to non-seamless status check
			const { PaytmNonSeamlessClient } = require('../nonseamless/index.js');
			const nonSeamlessClient = new PaytmNonSeamlessClient();
			return await nonSeamlessClient.statusCheck(order, credential);
		} catch (error) {
			console.error('Error in Paytm Seamless statusCheck:', error);
			return {
				status: false,
				step: Steps.statusCheck,
				stepStatus: StepStatus.FAILED,
				message: error.message,
			};
		}
	}

	/**
	 * Handles webhook notifications (delegates to non-seamless)
	 */
	async webhook(webhookData, credential) {
		try {
			// Delegate to non-seamless webhook handling
			const { PaytmNonSeamlessClient } = require('../nonseamless/index.js');
			const nonSeamlessClient = new PaytmNonSeamlessClient();
			return await nonSeamlessClient.webhook(webhookData, credential);
		} catch (error) {
			console.error('Error in Paytm Seamless webhook:', error);
			return {
				status: false,
				step: Steps.webhook,
				stepStatus: StepStatus.FAILED,
				message: error.message,
			};
		}
	}

	/**
	 * Creates QR transaction (delegates to non-seamless)
	 */
	async createQRTransaction(order, merchantInfo, credential) {
		try {
			// Delegate to non-seamless QR creation
			const { PaytmNonSeamlessClient } = require('../nonseamless/index.js');
			const nonSeamlessClient = new PaytmNonSeamlessClient();
			return await nonSeamlessClient.createQRTransaction(order, merchantInfo, credential);
		} catch (error) {
			console.error('Error in Paytm Seamless createQRTransaction:', error);
			return {
				status: false,
				step: Steps.createOrder,
				stepStatus: StepStatus.FAILED,
				message: error.message,
			};
		}
	}

	// Private helper methods
	_buildOrderParams(order, credential) {
		return {
			requestType: 'Payment',
			mid: credential.MID,
			websiteName: credential.Website,
			orderId: order.trans_id,
			callbackUrl: `${config.appUrl}/core/payment/response/${order._id}`,
			txnAmount: {
				value: Number(order.amount).toFixed(2),
				currency: order.curr_code.toUpperCase(),
			},
			userInfo: {
				custId: order.customer_first_name,
				mobile: order.customer_mobile,
				email: order.customer_email,
			},
		};
	}

	async _processWalletPayment(params, order, credential) {
		try {
			params.enablePaymentMode = [
				{
					mode: 'BALANCE',
				},
			];

			const hashData = await this._generateHash(params, credential);

			if (!hashData?.status) {
				const failureInput = classifyPaytmCreateOrderFailure(
					hashData?.data,
					hashData?.error || 'Failed to generate wallet payment hash'
				);
				await persistCreateOrderFailure(order._id, failureInput);
				return {
					status: false,
					step: Steps.createOrder,
					stepStatus: StepStatus.FAILED,
					message: 'Failed to generate wallet payment hash',
					...toStatusFailureFields(failureInput),
				};
			}

			const formData = {
				mid: credential.MID,
				orderId: order.trans_id,
				txnToken: hashData.data.body.txnToken,
			};

			return {
				status: true,
				step: Steps.createOrder,
				stepStatus: StepStatus.SUCCESS,
				type: viewTypes.POST_FORM,
				form: formData,
				action_url: `https://${credential.API_HOST}/theia/api/v1/showPaymentPage?mid=${credential.MID}&orderId=${order.trans_id}`,
				raw_response: hashData,
			};
		} catch (error) {
			const failureInput = {
				source: FAILURE_SOURCES.OUR_END,
				code: 'CREATE_ORDER_EXCEPTION',
				message: error.message || 'Wallet payment processing failed',
				step: FAILURE_STEPS.CREATE_ORDER,
			};
			await persistCreateOrderFailure(order._id, failureInput);
			return {
				status: false,
				step: Steps.createOrder,
				stepStatus: StepStatus.FAILED,
				message: 'Wallet payment processing failed',
				...toStatusFailureFields(failureInput),
			};
		}
	}

	_buildPaymentRequest(order, paymentType, merchantInfo, credential) {
		const paymentReq = {
			requestType: 'NATIVE',
			mid: credential.MID,
			orderId: order.trans_id,
		};

		switch (paymentType) {
			case 'NETBANKING':
				paymentReq.paymentMode = 'NET_BANKING';
				paymentReq.channelCode = merchantInfo.services.banks.methods[order.payment_method_details.bank_code].mopcode;
				break;

			case 'UPI':
				paymentReq.paymentMode = 'UPI';
				paymentReq.payerAccount = order.payment_method_details.upi.vpa;
				break;

			default: // Card payments
				paymentReq.paymentMode =
					order.payment_method_details.card_details.card_type === 'DC' ? 'DEBIT_CARD' : 'CREDIT_CARD';
				paymentReq.cardInfo = `|${order.payment_method_details.card_details.card_number}|${order.payment_method_details.card_details.card_cvv}|${order.payment_method_details.card_details.exp_date.split('/')[0]}20${order.payment_method_details.card_details.exp_date.split('/')[1]}`;
				paymentReq.authMode = 'otp';
				break;
		}

		return paymentReq;
	}

	async _generateHash(parameters, credential) {
		try {
			const paytmParams = {
				body: parameters,
			};

			const checksum = await PaytmChecksum.generateSignature(JSON.stringify(paytmParams.body), credential.SECRET_KEY);

			paytmParams.head = {
				signature: checksum,
				channelId: 'WEB',
			};

			const response = await axios.post(
				`https://${credential.API_HOST}/theia/api/v1/initiateTransaction?mid=${parameters.mid}&orderId=${parameters.orderId}`,
				paytmParams,
				{
					headers: {
						'Content-Type': 'application/json',
					},
				}
			);

			if (response.data.body.resultInfo.resultCode === '0000') {
				return {
					status: true,
					data: response.data,
				};
			} else {
				return {
					status: false,
					data: response.data,
				};
			}
		} catch (error) {
			return {
				status: false,
				error: error.message,
			};
		}
	}

	async _processPayment(params, hashData, credential) {
		try {
			const paytmParams = {
				body: params,
				head: {
					txnToken: hashData.data.body.txnToken,
				},
			};

			const response = await axios.post(
				`https://${credential.API_HOST}/theia/api/v1/processTransaction?mid=${paytmParams.body.mid}&orderId=${paytmParams.body.orderId}`,
				paytmParams,
				{
					headers: {
						'Content-Type': 'application/json',
					},
				}
			);

			if (response.data.body.resultInfo.resultCode === '0000') {
				return {
					status: true,
					data: response.data,
				};
			} else {
				return {
					status: false,
					data: response.data,
				};
			}
		} catch (error) {
			return {
				status: false,
				error: error.message,
			};
		}
	}

	_buildFormData(paymentResponse) {
		const formData = {};
		let actionUrl = '';

		if (paymentResponse.data.body.bankForm.pageType === 'redirect') {
			formData.type = paymentResponse.data.body.bankForm.redirectForm.type;
			actionUrl = paymentResponse.data.body.bankForm.redirectForm.actionUrl;

			const content = paymentResponse.data.body.bankForm.redirectForm.content;
			if (content?.MERCHANT_VPA) {
				formData.MERCHANT_VPA = content.MERCHANT_VPA;
				formData.CHANNEL = content.CHANNEL;
				formData.externalSrNo = content.externalSrNo;
				formData.MCC = content.MCC;
				formData.payerVpa = content.payerVpa;
				formData.txnAmount = content.txnAmount;
				formData.txnToken = content.txnToken;
			}
		}

		return {
			form: formData,
			action_url: actionUrl,
		};
	}

	_generateRandomId() {
		// Use cryptographically secure random number generator
		const min = 1000000000;
		const max = 100000000000;
		return crypto.randomInt(min, max);
	}
}

module.exports = { PaytmSeamlessClient };
