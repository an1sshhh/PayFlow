const QRCode = require('qrcode');

const config = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { StepStatus } = require('../../../../../types/stepStatus.js');
const { FAILURE_SOURCES, FAILURE_STEPS, normalizeFailure, toStatusFailureFields } = require('../../../failureClassifier.js');
const { Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');
const paytmChecksum = require('../paytm_helper/checksum.js');
const PaytmChecksum = require('../paytm_helper/PaytmChecksum.js');

// Paytm RESPCODEs that indicate the customer abandoned/cancelled the payment.
const PAYTM_USER_CANCELLED_CODES = ['141', '1509'];

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * (TXN_FAILURE) Paytm transaction response. Paytm's RESPCODE is proprietary
 * (not ISO 8583), so the human RESPMSG is always passed explicitly as the
 * message. Source is USER when Paytm indicates customer cancellation,
 * otherwise ACQUIRER. Step is '3DS' when the failure is
 * authentication/OTP-related, otherwise the provided default.
 * @param {object} txn - Paytm transaction response ({ STATUS, RESPCODE, RESPMSG, ... })
 * @param {string} [defaultStep] - Step to use when the failure is not 3DS-related
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyPaytmFailure(txn = {}, defaultStep = FAILURE_STEPS.AUTHORIZATION) {
	const code = txn.RESPCODE != null ? String(txn.RESPCODE) : null;
	const message = txn.RESPMSG || `Paytm payment failed (${code || 'TXN_FAILURE'})`;
	const isUserCancelled = PAYTM_USER_CANCELLED_CODES.includes(code) || /cancel/i.test(txn.RESPMSG || '');
	const is3dsFailure = /3-?d(s|\s?secure)|authenticat|otp/i.test(txn.RESPMSG || '');
	return {
		source: isUserCancelled ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
		code,
		message,
		step: is3dsFailure ? FAILURE_STEPS.THREE_DS : defaultStep,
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

class PaytmNonSeamlessClient extends IAcquirerClient {

	async createOrder(order, merchantInfo, credential) {
		try {
			const params = this._buildOrderParams(order, credential);
			const hashData = await this._generateOrderHash(params, order, merchantInfo);

			if (hashData && hashData !== '') {
				return {
					status: true,
					step: Steps.createOrder,
					stepStatus: StepStatus.SUCCESS,
					type: 'POST_FORM',
					form: hashData,
					action_url: `${credential.API_HOST}/theia/processTransaction`,
					raw_response: hashData,
				};
			} else {
				const failureInput = {
					source: FAILURE_SOURCES.OUR_END,
					code: 'CHECKSUM_GENERATION_FAILED',
					message: 'Failed to generate order hash',
					step: FAILURE_STEPS.CREATE_ORDER,
				};
				await persistCreateOrderFailure(order._id, failureInput);
				return {
					status: false,
					step: Steps.createOrder,
					stepStatus: StepStatus.FAILED,
					message: 'Failed to generate order hash',
					...toStatusFailureFields(failureInput),
				};
			}
		} catch (error) {
			console.error('Error in Paytm createOrder:', error);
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
	 * Checks the status of a transaction
	 */
	async statusCheck(order, credential) {
	try {
		const params = {
			MID: order.acquirer_info.MID,
			ORDERID: order.trans_id,
		};

		// If no API host, return directly
		if (!order.acquirer_info.API_HOST) {
			return {
				status: true,
				step: Steps.statusCheck,
				stepStatus: StepStatus.SUCCESS,
				status_code: order.status,
				payment_ref: order._id,
				payment_type: order.payment_method_details,
				payment_id: order.trans_id,
				message: '',
				raw_response: {},
			};
		}

		// Convert callback API to Promise
		const checksum = await new Promise((resolve, reject) => {
			paytmChecksum.genchecksum(params, order.acquirer_info.SECRET_KEY, (err, hash) => {
				if (err) return reject(err); //NOSONAR
				resolve(hash);
			});
		});

		params.CHECKSUMHASH = checksum;
		const postData = "JsonData=" + JSON.stringify(params);

		// Call API
		const response = await axios.post(
			`https://${order.acquirer_info.API_HOST}/merchant-status/getTxnStatus`,
			postData,
			{ headers: { "Content-Type": "application/x-www-form-urlencoded" } }
		);

		const result = response.data;

		// Acquirer-wise failure classification: only for the terminal TXN_FAILURE
		// state. TXN_SUCCESS / PENDING never produce failure_* fields, so the
		// generic clear-on-success in the persistence layer keeps working.
		let failureDetails = {};
		if (result.STATUS === 'TXN_FAILURE') {
			failureDetails = toStatusFailureFields(classifyPaytmFailure(result));
		}

		return {
			status: true,
			step: Steps.statusCheck,
			stepStatus: StepStatus.SUCCESS,
			status_code: result.STATUS,
			payment_ref: result.ORDERID,
			payment_type: result.PAYMENTMODE,
			payment_id: result.TXNID,
			message: result.RESPMSG,
			raw_response: result,
			...failureDetails,
		};

	} catch (err) {
		// Fallback in case of checksum or API failure
		return {
			status: true,
			step: Steps.statusCheck,
			stepStatus: StepStatus.SUCCESS,
			status_code: order.status,
			payment_ref: order._id,
			payment_type: order.payment_method_details,
			payment_id: order.trans_id,
			message: '',
			raw_response: {},
		};
	}
}


	/**
	 * Handles webhook notifications
	 */
	async webhook(webhookData, credential) {
		try {
			// Implement webhook verification logic here
			const isValid = this._verifyWebhook(webhookData, credential);

			if (!isValid) {
				return {
					status: false,
					step: Steps.webhook,
					stepStatus: StepStatus.FAILED,
					message: 'Invalid webhook signature',
				};
			}

			return {
				status: true,
				step: Steps.webhook,
				stepStatus: StepStatus.SUCCESS,
				data: webhookData,
				raw_response: webhookData,
			};
		} catch (error) {
			console.error('Error in Paytm webhook:', error);
			return {
				status: false,
				step: Steps.webhook,
				stepStatus: StepStatus.FAILED,
				message: error.message,
			};
		}
	}

	/**
	 * Creates QR transaction
	 */
	async createQRTransaction(order, merchantInfo, credential) {
		try {
			const params = {
				mid: credential.MID,
				orderId: order.trans_id,
				amount: Number(order.amount).toFixed(2),
				businessType: 'UPI_QR_CODE',
				posId: 'S12_123',
			};

			const qrResult = await this._getPaytmQRData(params, credential);

			if (qrResult.status) {
				const qrData = await this._generateQRCode(qrResult.data.body.qrData, order.trans_id);

				return {
					status: true,
					step: Steps.createOrder,
					stepStatus: StepStatus.SUCCESS,
					form: qrData,
					_id: order._id,
					raw_response: qrResult,
				};
			} else {
				return {
					status: false,
					step: Steps.createOrder,
					stepStatus: StepStatus.FAILED,
					message: 'QR generation failed',
					raw_response: qrResult,
				};
			}
		} catch (error) {
			console.error('Error in Paytm createQRTransaction:', error);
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
			MID: credential.MID,
			WEBSITE: 'DEFAULT',
			CHANNEL_ID: 'WEB',
			INDUSTRY_TYPE_ID: 'Retail',
			ORDER_ID: order.trans_id,
			CUST_ID: order.customer_first_name,
			TXN_AMOUNT: Number(order.amount),
			CALLBACK_URL: `${config.appUrl}/core/payment/response/${order._id}`,
			EMAIL: order.customer_email,
			MOBILE_NO: order.customer_mobile,
			SALT: credential.SECRET_KEY,
		};
	}

	async _generateOrderHash(params, order, merchantInfo) {
		try {
			const hash = await this._generateHash(params, order, merchantInfo);
			delete params.REQ_TYPE;
			delete params.SALT;

			return Object.assign(params, {
				CHECKSUMHASH: hash,
			});
		} catch (error) {
			console.error('Error generating order hash:', error);
			return '';
		}
	}

	_generateHash(params, order, merchantInfo) {
		return new Promise((resolve, reject) => {
			const salt = params.SALT;
			delete params.SALT;

			paytmChecksum.genchecksum(params, salt, (err, checksum) => {
				if (err) {
    			reject(err instanceof Error ? err : new Error(err));
				} else {
    			resolve(checksum);
			}
			});
		});
	}

	_verifyWebhook(webhookData, credential) {
		// Implement webhook signature verification
		try {
			if (!webhookData.CHECKSUMHASH) {
				return false;
			}

			return paytmChecksum.verifychecksum(webhookData, credential.SECRET_KEY, webhookData.CHECKSUMHASH);
		} catch (error) {
			console.error('Webhook verification error:', error);
			return false;
		}
	}

	async _getPaytmQRData(params, credential) {
		try {
			const paytmParams = {
				body: {
					mid: params.mid,
					orderId: params.orderId,
					amount: params.amount,
					businessType: params.businessType,
					posId: params.posId,
				},
			};

			const checksum = await PaytmChecksum.generateSignature(JSON.stringify(paytmParams.body), credential.SECRET_KEY);

			paytmParams.head = {
				clientId: 'C11',
				version: 'v1',
				signature: checksum,
			};

			const response = await axios.post(`https://${credential.API_HOST}/paymentservices/qr/create`, paytmParams, {
				headers: {
					'Content-Type': 'application/json',
				},
			});

			const result = response.data;
			if (result.body.resultInfo.resultStatus === 'SUCCESS') {
				return {
					status: true,
					data: result,
				};
			} else {
				return {
					status: false,
					data: result,
				};
			}
		} catch (error) {
			return {
				status: false,
				error: error.message,
			};
		}
	}

	_generateQRCode(data, transId) {
		return new Promise((resolve, reject) => {
			QRCode.toDataURL(data, (err, url) => {
				if (err) {
					reject(new Error('QR code generation failed: ' + err.message));
				} else {
					resolve({
						src: url,
						data: data,
						query: '',
						id: transId,
					});
				}
			});
		});
	}
}

module.exports = { PaytmNonSeamlessClient };
