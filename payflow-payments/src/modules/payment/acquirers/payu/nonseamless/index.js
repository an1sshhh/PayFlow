const crypto = require('crypto');

const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { StepStatus } = require('../../../../../types/stepStatus.js');
const { FAILURE_SOURCES, FAILURE_STEPS, normalizeFailure, toStatusFailureFields } = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

// PayU terminal failure statuses (lower-cased `unmappedstatus` / `status` values).
const PAYU_FAILURE_STATUSES = ['failed', 'failure', 'bounced', 'dropped', 'usercancelled', 'cancelled'];
// Subset of failure statuses that are customer-side (user abandoned/cancelled).
const PAYU_USER_FAILURE_STATUSES = ['usercancelled', 'cancelled', 'dropped'];

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * PayU transaction. PayU `error_code` values are proprietary (not ISO 8583),
 * so an explicit message is always passed — `error_Message` first, then the
 * bank/gateway message in `field9`. `unmappedstatus` of userCancelled/dropped
 * means the customer abandoned the payment (USER); anything else is a genuine
 * acquirer/bank decline (ACQUIRER). Step is '3DS' when the decline is
 * authentication-related, otherwise `defaultStep`.
 * @param {object} txn - PayU transaction details (verify_payment entry or webhook payload)
 * @param {string} [defaultStep] - Step to use when the failure is not 3DS-related
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyPayUFailure(txn = {}, defaultStep = FAILURE_STEPS.AUTHORIZATION) {
	const normalizedStatus = String(txn.unmappedstatus || txn.status || '').toLowerCase();
	const code = txn.error_code || txn.error || null;
	const message = txn.error_Message || txn.field9 || null;
	const is3dsFailure = /3-?d(s|\s?secure)|authenticat|otp/i.test(message || '');
	return {
		source: PAYU_USER_FAILURE_STATUSES.includes(normalizedStatus) ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
		code,
		message: message || `PayU payment ${normalizedStatus || 'failed'}`,
		step: is3dsFailure ? FAILURE_STEPS.THREE_DS : defaultStep,
	};
}

class PayUNonSeamlessClient extends IAcquirerClient {

	/**
	 * Creates a PayU non-seamless payment form without using extractMethods.
	 * @param {object} order – Order details from database.
	 * @param {object} merchantInfo – Merchant’s available services and config.
	 * @param {object} credential – PayU credentials: { MID, SALT, PAYMENT_URL }.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			let data = {
				key: credential.MID,
				txnid: order.trans_id,
				amount: Number(order.amount),
				productinfo: 'Payment',
				firstname: order.customer_first_name,
				lastname: order.customer_last_name,
				email: order.customer_email,
				phone: order.customer_mobile,
				surl: appUrl + '/core/payment/response/' + order._id,
				furl: appUrl + '/core/payment/response/' + order._id,
				notify_url: `${appUrl}/core/acquirer_webhook/payunsl`,
				enforce_paymethod: 'creditcard|debitcard',
			};

			const hashString =
				credential.MID +
				'|' +
				data.txnid +
				'|' +
				data.amount +
				'|' +
				data.productinfo +
				'|' +
				data.firstname +
				'|' +
				data.email +
				'|||||||||||' +
				credential.SALT;
			data.hash = crypto.createHash('sha512').update(hashString).digest('hex');

			const services = merchantInfo.services;
			let enforce_paymethod = '';
			if (services.creditcards?.selected) {
				enforce_paymethod += 'creditcard|';
			}
			if (services.debitcards?.selected) {
				enforce_paymethod += 'debitcard|';
			}
			if (services.upis?.selected) {
				enforce_paymethod += 'upi|';
			}
			if (services.banks?.selected) {
				enforce_paymethod += 'netbanking|';
			}
			if (services.wallets?.selected) {
				enforce_paymethod += 'cashcard|';
			}
			enforce_paymethod = enforce_paymethod.substring(0, enforce_paymethod.length - 1);
			data.enforce_paymethod = enforce_paymethod;
			return {
				success: true,
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'post_form',
					type: 'POST_FORM',
					action_url: credential.PAYMENT_URL,
					form_fields: data,
					method: '',
				},
			};
		} catch (error) {
			console.error('PayU NonSeamless createOrder error:', error);
			const acquirerDown = error.isAxiosError && !error.response;
			// Persist failure classification: our exception / network error while
			// building the payment form (additive — the error return is unchanged).
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							source: FAILURE_SOURCES.OUR_END,
							code: String(error.response?.status || 'CREATE_ORDER_EXCEPTION'),
							message: error.response?.data?.message || error.message || 'Unknown error with PayU',
							step: FAILURE_STEPS.CREATE_ORDER,
							raw: error.response?.data ? { message: error.response.data.message } : null,
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist PayU createOrder failure_reason to DB:', _dbErr);
			}
			return {
				success: false,
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					type: 'ERROR',
					errormsg: error.message ?? 'Unknown error with PayU',
					acquirer_down: acquirerDown ?? true,
				},
			};
		}
	}

	async statusCheck(reqId, order, credentials) {
		const { MID, SALT, STATUS_URL } = credentials;
		const payuid = order.trans_id; // use PayU's mihpayid
		const baseData = { payment_ref: order._id };

		if (order.refundCheck) {
			const cmd = 'getAllRefundsFromTxnIds';
			const refundHash = crypto.createHash('sha512').update(`${MID}|${cmd}|${payuid}|${SALT}`).digest('hex');

			const params = new URLSearchParams({
				key: MID,
				command: cmd,
				var1: payuid,
				hash: refundHash,
			}).toString();

			const resp = await axios.post(STATUS_URL, params, {
				headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
				metadata: {
					reqId,
					order,
					name: AcqName.payu,
					type: Type.nonseamless,
					steps: Steps.statusCheck,
					evaluateResponse: (responseData) => {
						let refundObj = responseData['Refund Details'];
						const isSuccess = Object.values(refundObj).flat().length > 0;

						return {
							customStatusCode: isSuccess ? StepStatus.STATUS_REFUND_SUCCESS : StepStatus.STATUS_REFUND_FAIL,
						};
					},
				},
			});

			const refundsObj = resp.data['Refund Details'] || {};
			const refundDetails = Object.values(refundsObj).flat();

			if (refundDetails.length) {
				const latest = refundDetails[refundDetails.length - 1];

				return {
					success: true,
					data: {
						...baseData,
						payment_type: 'refund',
						payment_id: latest.RequestID,
						status: latest.Status.toLowerCase() === 'success',
						status_code: latest.Status,
						acquirer_transaction_id: latest.RefundToken,
						payment_method: latest.PaymentGateway,
						message: resp.data.msg,
						refund_details: refundDetails,
						raw_response: resp.data,
					},
				};
			} else {
				return {
					success: true,
					data: {
						...baseData,
						payment_type: 'refund',
						payment_id: '',
						status: false,
						status_code: 'NO_REFUNDS',
						acquirer_transaction_id: payuid,
						payment_method: '',
						message: 'No refunds found for this transaction on PayU.',
						raw_response: resp.data,
					},
				};
			}
		} else {
			// 2️⃣ NO REFUNDS → FALLBACK to normal verify_payment
			const payCmd = 'verify_payment';

			const payHash = crypto.createHash('sha512').update(`${MID}|${payCmd}|${order.trans_id}|${SALT}`).digest('hex');

			const payParams = new URLSearchParams({
				key: MID,
				command: payCmd,
				var1: order.trans_id,
				hash: payHash,
			}).toString();

			const payResp = await axios.post(STATUS_URL, payParams, {
				headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
				metadata: {
					reqId,
					order,
					name: AcqName.payu,
					type: Type.nonseamless,
					steps: Steps.statusCheck,
					evaluateResponse: (responseData) => {
						const isSuccess = responseData.transaction_details?.[order.trans_id];
						return {
							customStatusCode: isSuccess ? StepStatus.STATUS_SUCCESS : StepStatus.STATUS_FAIL,
						};
					},
				},
			});

			if (!payResp?.data?.transaction_details?.[order.trans_id]) {
				return {
					success: false,
					message: `Transaction details not found for transaction ID: ${order.trans_id}`,
					acquirer_down: false,
					data: {
						status: false,
						payment_ref: order._id,
						status_code: 'TRANSACTION_NOT_FOUND',
						message: 'Transaction details not found in PayU response',
						raw_response: payResp?.data || null,
					},
				};
			}
			const txn = payResp.data.transaction_details?.[order.trans_id] || {};

			// Acquirer-wise failure classification: only for terminal failure
			// statuses. Pending/captured states never produce failure_* fields, so
			// the generic layer's clear-on-success keeps working.
			const normalizedTxnStatus = String(txn.unmappedstatus || '').toLowerCase();
			let failureDetails = {};
			if (PAYU_FAILURE_STATUSES.includes(normalizedTxnStatus) || String(txn.status || '').toLowerCase() === 'failure') {
				failureDetails = toStatusFailureFields(classifyPayUFailure(txn));
			}

			return {
				success: true,
				data: {
					status: true,
					kind: 'payment',
					status_code: txn.unmappedstatus,
					acquirer_transaction_id: txn.mihpayid,
					payment_method: txn.mode,
					payment_ref: payResp.data.transaction_details[order.trans_id].bank_ref_num,
					payment_type: payResp.data.transaction_details[order.trans_id].mode,
					payment_id: payResp.data.transaction_details[order.trans_id].mihpayid,
					raw_response: payResp.data,
					...failureDetails,
				},
			};
		}
	}

	async refund(reqId, order, credential, refundAmount) {
		try {
			const refundUrl = 'https://test.payu.in/merchant/postservice.php?form=2';
			const data = {
				key: credential.MID,
				command: 'cancel_refund_transaction',
				txnid: order.acquirer_transaction_id,
				var1: order.acquirer_transaction_id, // Original transaction ID
				var2: `refund_${order.trans_id}_${new Date().getTime()}`,
				var3: convertRefundAmount(refundAmount, AcqName.payu, Type.nonseamless),
			};

			// Generate the hash for the refund request
			const hashData = await this.generateRefundHash(data, credential);
			data.hash = hashData; // Attach the generated hash

			// Send the refund request to PayU
			const response = await axios.post(refundUrl, data, {
				headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
				metadata: {
					reqId,
					order,
					name: AcqName.payu,
					type: Type.nonseamless,
					steps: Steps.refund,
					evaluateResponse: (responseData) => {
						if (responseData.status === 0) {
							return {
								customStatusCode: StepStatus.REFUND_FAIL,
							};
						} else if (responseData.status === 1 && responseData.error_code === 102) {
							return {
								customStatusCode: StepStatus.REFUND_PENDING,
							};
						} else if (responseData.status === 1) {
							return {
								customStatusCode: StepStatus.REFUND_SUCCESS,
							};
						} else { //NOSONAR
							return {
								customStatusCode: StepStatus.REFUND_FAIL, //NOSONAR
							};
						}
					},
				},
			});

			const refundResp = response.data;

			// Return the result
			if (refundResp.status === 1) {
				// Check if error_code is 102 (Refund Request Queued)
				if (refundResp.error_code === 102) {
					return {
						success: true,
						status_code: 'REFUND_PENDING',
						message: refundResp.msg || 'Refund request queued',
						refund_id: refundResp.request_id,
						refundid: refundResp.request_id, // For compatibility
						raw_response: refundResp,
					};
				} else {
					// Refund processed successfully
					return {
						success: true,
						status_code: 'REFUNDED',
						message: refundResp.msg || 'Refund processed successfully',
						refund_id: refundResp.refund_txnid || refundResp.request_id,
						refundid: refundResp.refund_txnid || refundResp.request_id, // For compatibility
						raw_response: refundResp,
					};
				}
			} else if (refundResp.status === 0) {
				// Failure case
				return {
					success: false,
					status_code: 'REFUND_FAILED',
					message: refundResp.msg || 'Refund failed',
					error_code: refundResp.error_code,
					raw_response: refundResp,
				};
			} else {
				// Unknown status
				return {
					success: false,
					status_code: 'REFUND_FAILED',
					message: refundResp.msg || 'Unknown refund status',
					raw_response: refundResp,
				};
			}
		} catch (error) {
			console.error('Error processing refund:', error);
			return {
				success: false,
				status_code: 'REFUND_FAILED',
				message: error.message || 'Refund request failed',
				raw_response: error.response?.data || error,
			};
		}
	}

	async generateRefundHash(data, credential) {
		const hashString = credential.MID + '|' + data.command + '|' + data.var1 + '|' + credential.SALT;

		return crypto.createHash('sha512').update(hashString).digest('hex');
	}

	/**
	 * Handles PayU webhook notifications.
	 * @param {object} webhookData – Incoming webhook payload from PayU.
	 * 
	 * PayU sends webhooks with the following key parameters:
	 * - txnid: Merchant transaction ID
	 * - mihpayid: PayU's internal transaction ID (primary reference)
	 * - status: Transaction status from PayU's mapping ("success", "failure", "pending", etc.)
	 * - unmappedstatus: Raw gateway status before PayU's mapping
	 * - bank_ref_num: Bank reference number
	 * - mode: Payment mode (CC, DC, NB, UPI, etc.)
	 * - amount: Transaction amount
	 * - hash: Security hash for validation
	 * 
	 * PayU Status Mapping:
	 * - captured/success: Payment successfully captured
	 * - authorized: Payment authorized but not captured
	 * - pending/in progress: Payment is still pending
	 * - userCancelled/usercancelled: User cancelled the payment
	 * - bounced: Payment bounced back
	 * - dropped: Payment was dropped
	 * - failed/failure: Payment failed
	 * - refunded: Payment refunded
	 * 
	 * @returns {object} Standardized webhook response
	 */
	async webhook(webhookData) {
		const acquirerName = 'PAYU_NONSEAMLESS';
		try {
			// Validate required fields
			if (!webhookData || !webhookData.event_payload.txnid) {
				return {
					success: false,
					message: 'Invalid webhook data received - missing txnid',
					error: 'Invalid webhook structure',
					raw_response: webhookData,
					acqName: acquirerName,
				};
			}

			// Extract PayU webhook parameters
			const {
				txnid,
				mihpayid = '',
				status = '',
				unmappedstatus = '',
				bank_ref_num: bankRefNum = '',
				mode = '',
				amount = '',
				error_code: errorCode = '',
				error_Message: errorMessage = '',
				field9 = '',
			} = webhookData.event_payload;

			// Map PayU statuses to internal status codes
			// Priority: unmappedstatus > status (unmappedstatus is more accurate)
			let statusCode;
			const normalizedStatus = (status || unmappedstatus || '').toLowerCase();

			switch (normalizedStatus) {
				case 'captured':
				case 'success':
					statusCode = 'CAPTURED';
					break;

				case 'authorized':
					statusCode = 'AUTHORIZED';
					break;

				case 'pending':
				case 'in progress':
					statusCode = 'PENDING';
					break;

				case 'refunded':
					statusCode = 'REFUNDED';
					break;

				case 'usercancelled':
				case 'cancelled':
					statusCode = 'CANCELLED';
					break;

				case 'bounced':
				case 'dropped':
				case 'failed':
				case 'failure':
					statusCode = 'FAIL';
					break;

				default:
					// For unknown statuses, default to PENDING
					statusCode = 'PENDING';
			}

			// Acquirer-wise failure classification for terminal failed/cancelled
			// payments (additive — status mapping above is unchanged).
			const updateFields = {
				status: statusCode,
				acquirer_transaction_id: mihpayid || bankRefNum,
			};
			if (statusCode === 'FAIL' || statusCode === 'CANCELLED') {
				const failureInput = classifyPayUFailure(
					{ unmappedstatus, status, error_code: errorCode, error_Message: errorMessage, field9 },
					FAILURE_STEPS.WEBHOOK
				);
				updateFields.failure_reason = normalizeFailure({
					...failureInput,
					raw: {
						status: status || null,
						unmappedstatus: unmappedstatus || null,
						error_code: errorCode || null,
						error_Message: errorMessage || null,
						field9: field9 || null,
					},
				});
			}

			// Update order in database
			// PayU's mihpayid is the primary transaction reference
			const orderRecord = await Order.findOneAndUpdate({ trans_id: txnid }, updateFields, { new: true, lean: true });

			if (!orderRecord) {
				return {
					success: false,
					message: `Order not found for transaction ID: ${txnid}`,
					error: 'ORDER_NOT_FOUND',
					raw_response: webhookData,
					acqName: acquirerName,
				};
			}

			// Return standardized webhook response (matching Razorpay/Juspay pattern)
			return {
				success: true,
				order: orderRecord,
				status_code: statusCode,
				amount: amount,
				transaction_id: txnid,
				pay_id: mihpayid || bankRefNum,
				payment_method: mode,
				req_body: webhookData,
				acqName: acquirerName,
			};
		} catch (error) {
			console.error('Error processing PayU webhook:', error);
			return {
				success: false,
				message: error.message || 'Error processing PayU webhook',
				error: error.message || 'Unknown error',
				raw_response: webhookData,
				acqName: acquirerName,
			};
		}
	}
}

module.exports = { PayUNonSeamlessClient };
