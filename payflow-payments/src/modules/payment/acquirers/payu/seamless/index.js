const crypto = require('crypto');

const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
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

class PayUSeamlessClient extends IAcquirerClient {

	/**
	 * createOrder step for PayU seamless.
	 * Builds the payment request and returns form data for POST submission.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			const payment_type = order.payment_method_details.type;
			const data = {
				key: credential.MID,
				txnid: order.trans_id,
				amount: Number(order.amount),
				productinfo: order.customer_first_name,
				firstname: order.customer_first_name,
				email: order.customer_email,
				lastname: order.customer_last_name,
				phone: order.customer_mobile,
				surl: `${appUrl}/core/payment/response/${order._id}`,
				furl: `${appUrl}/core/payment/response/${order._id}`,
			};

			switch (payment_type) {
				case 'UPI':
					data.pg = 'UPI';
					data.bankcode = 'UPI';
					data.vpa = order.payment_method_details.upi.vpa;
					break;
				case 'NETBANKING':
					data.pg = 'NB';
					data.bankcode = order.merchant_info.services.banks.methods[order.payment_method_details.bank_code].mopcode;
					break;
				case 'WL':
					data.pg = 'CASH';
					data.bankcode = order.merchant_info.services.wallets.methods[order.payment_method_details.bank_code].mopcode;
					break;
				default: {
					const card_bin_detail = await this.getBinDetails(reqId, order, credential);
					data.pg = card_bin_detail.cardCategory;
					data.bankcode = card_bin_detail.cardType;
					data.ccnum = order.payment_method_details.card_details.card_number;
					data.ccname = order.payment_method_details.card_details.card_holder_name;
					data.ccvv = order.payment_method_details.card_details.card_cvv;
					data.ccexpmon = order.payment_method_details.card_details.exp_date.split('/')[0].trim();
					data.ccexpyr = '20' + order.payment_method_details.card_details.exp_date.split('/')[1].trim();
				}
			}

			const hashdata = this.getOrder(data, credential);

			return {
				success: true,
				render_type: viewTypes.RENDER,
				type: 'post_form',
				action_url: credential.PAYMENT_URL,
				form: hashdata,
				method: 'post',
			};
		} catch (e) {
			console.error('--PAYU SL error :', e);
			// Persist failure classification: our exception / network error while
			// building the payment form (additive — the error return is unchanged).
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							source: FAILURE_SOURCES.OUR_END,
							code: String(e.response?.status || 'CREATE_ORDER_EXCEPTION'),
							message: e.response?.data?.message || e.message || 'PayU payment failed',
							step: FAILURE_STEPS.CREATE_ORDER,
							raw: e.response?.data ? { message: e.response.data.message } : null,
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist PayU createOrder failure_reason to DB:', _dbErr);
			}
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					message: e.response?.data?.message || 'PayU payment failed',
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
				metadata: { reqId, order, name: AcqName.payu, type: Type.nonseamless, steps: Steps.statusCheck },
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
				metadata: { reqId, order, name: AcqName.payu, type: Type.nonseamless, steps: Steps.statusCheck },
			});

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
					kind: 'payment',
					status_code: txn.unmappedstatus,
					acquirer_transaction_id: txn.mihpayid,
					payment_method: txn.mode,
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
				key: credential.MID, // Merchant ID
				command: 'cancel_refund_transaction', // Command for refund
				txnid: order.acquirer_transaction_id,
				amount: refundAmount, // Amount to be refunded
				var1: order.acquirer_transaction_id, // Original transaction ID
				var2: `refund_${order.trans_id}_${new Date().getTime()}`,
				var3: convertRefundAmount(refundAmount, AcqName.payu, Type.seamless),
			};

			// Generate the hash for the refund request
			const hashData = await this.generateRefundHash(data, credential);
			data.hash = hashData; // Attach the generated hash

			// Send the refund request to PayU
			const response = await axios.post(refundUrl, data, {
				headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
				metadata: { reqId, order, name: AcqName.payu, type: Type.nonseamless, steps: Steps.refund },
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
						raw_response: refundResp,
					};
				} else {
					return {
						success: true,
						message: 'Refund processed successfully',
						refund_id: refundResp.refund_txnid,
						raw_response: refundResp,
					};
				}
			} else {
				return {
					success: false,
					message: refundResp.msg || 'Refund failed',
					raw_response: refundResp,
				};
			}
		} catch (error) {
			console.error('Error processing refund:', error);
			return {
				success: false,
				message: error.message || 'Refund request failed',
				raw_response: error.response?.data || error,
			};
		}
	}

	async generateRefundHash(data, credential) {
		const hashString = credential.MID + '|' + data.command + '|' + data.var1 + '|' + credential.SALT;

		return crypto.createHash('sha512').update(hashString).digest('hex');
	}

	getOrder(data, credential) {
		try {
			const hash = this.generateHash(data, credential);
			return { ...data, hash };
		} catch (e) {
			console.error('Error in getOrder:', e);
			throw e;
		}
	}

	generateHash(data, credential) {
		let hash_string =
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
		const hash = this.generateSHA512Hash(hash_string);
		return hash;
	}

	generateSHA512Hash(data) {
		return crypto.createHash('sha512').update(data).digest('hex');
	}

	async getBinDetails(reqId, order, credential) {
		try {
			const hash_string = credential.MID + '|check_isDomestic|512345|' + credential.SALT;

			const status_request = {
				key: credential.MID,
				command: 'check_isDomestic',
				var1: 512345,
				hash: this.generateSHA512Hash(hash_string),
			};

			const response = await axios.post(credential.STATUS_URL, status_request, {
				headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
				metadata: {
					reqId: reqId,
					order: order,
					name: AcqName.payu,
					type: Type.seamless,
					steps: Steps.createOrder,
				},
			});

			return response.data;
		} catch (error) {
			console.error('Error in getBinDetails:', error);
			return { status: false };
		}
	}
}

module.exports = { PayUSeamlessClient };
