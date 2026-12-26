const crypto = require('crypto');

const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const {
	FAILURE_SOURCES,
	FAILURE_STEPS,
	describeIso8583,
	normalizeFailure,
	toStatusFailureFields,
} = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

// SabPaisa terminal failure statuses (enquiry `status`/`sabPaisaRespCode`).
const SABPAISA_FAILURE_STATUSES = ['FAILED', 'FAIL', 'ABORTED', 'NOTPAID', 'NOT_PAID'];

/**
 * True when a SabPaisa enquiry/webhook payload reports a terminal failure
 * state. Exact-matches the known failure keywords so pending/success
 * responses (and free-text message fields) never classify as failures.
 * @param {object} spresp - SabPaisa response payload
 * @returns {boolean}
 */
function isSabpaisaFailure(spresp = {}) {
	return [spresp.status, spresp.sabpaisaTxnStatus, spresp.sabPaisaRespCode, spresp.statusCode].some((value) =>
		SABPAISA_FAILURE_STATUSES.includes(
			String(value || '')
				.trim()
				.toUpperCase()
		)
	);
}

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * SabPaisa response. ABORTED means the customer abandoned/cancelled the
 * payment (USER); FAILED/NOTPAID are acquirer/bank declines (ACQUIRER).
 * SabPaisa bank codes may be ISO 8583, so the shared classifier backfills a
 * description when SabPaisa sends no message; proprietary codes always get an
 * explicit message. Step is '3DS' for authentication-related declines,
 * otherwise 'AUTHORIZATION'.
 * @param {object} spresp - SabPaisa response payload
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifySabpaisaFailure(spresp = {}) {
	const statusText = String(spresp.status || spresp.sabpaisaTxnStatus || spresp.sabPaisaRespCode || '')
		.trim()
		.toUpperCase();
	const code =
		spresp.bankErrorCode || spresp.sabpaisaErrorCode || spresp.statusCode || spresp.sabPaisaRespCode || null;
	const acquirerMessage = spresp.bankMessage || spresp.sabpaisaMessage || null;
	const message = acquirerMessage || describeIso8583(code).message || spresp.status || 'SabPaisa transaction failed';
	const is3dsFailure =
		['T0', 'T2'].includes(String(code)) || /3-?d(s|\s?secure)|authenticat|otp/i.test(acquirerMessage || '');
	return {
		source: statusText === 'ABORTED' ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
		code,
		message,
		step: is3dsFailure ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.AUTHORIZATION,
	};
}

class SabpaisaSeamlessClient extends IAcquirerClient {

	/**
	 * Creates a Sabpaisa seamless transaction
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			let forChecksumString = Buffer.from(
				'Add' +
					'mumbai' +
					'Email' +
					order.customer_email +
					'amountTypechannelIdcontactNo' +
					order.customer_mobile +
					'failureURL' +
					appUrl +
					'/core/payment/response/' +
					order._id +
					'firstName' +
					order.customer_first_name +
					'grNumberlstName' +
					order.customer_last_name +
					'midNameparam1param2param3param4pass' +
					credential.Password +
					'programIdru' +
					appUrl +
					'/core/payment/response/' +
					order._id +
					'semstudentUintxnId' +
					order.trans_id +
					'udf10udf11udf12udf13udf14udf15udf16udf17udf18udf19udf20udf5udf6udf7udf8udf9usern' +
					credential.Username,
				'utf8'
			).toString();

			while (forChecksumString.includes('â')) {
				forChecksumString = forChecksumString.replace('â', '');
			}

			const checksumString = this.checksum(credential.Authentication_Key, forChecksumString);

			let spURL = Buffer.from(
				'?clientName=' +
					credential.Client_Code +
					'​&prodCode=&usern=' +
					credential.Username +
					'​&pass=' +
					credential.Password +
					'&amt=​' +
					Number(order.amount) +
					'​&txnId=' +
					order.trans_id +
					'​&firstName=' +
					order.customer_first_name +
					'​&lstName=' +
					order.customer_last_name +
					'&contactNo=' +
					order.customer_mobile +
					'​&Email=' +
					order.customer_email +
					'​&Add=' +
					'mumbai' +
					'​&ru=' +
					appUrl +
					'/core/payment/response/' +
					order._id +
					'​&failureURL=' +
					appUrl +
					'/core/payment/response/' +
					order._id +
					'&checkSum=' +
					checksumString,
				'utf8'
			).toString();

			while (spURL.includes('â')) {
				spURL = spURL.replace('â', '');
			}

			spURL = credential.URL + spURL;

			while (spURL.includes('+')) {
				spURL = spURL.replace('+', '%2B');
			}

			if (spURL) {
				return {
					status: true,
					type: viewTypes.REDIRECT,
					action_url: spURL.replace(/\s/g, ''),
				};
			} else {
				const failure = {
					source: FAILURE_SOURCES.OUR_END,
					code: 'CREATE_ORDER_FAILED',
					message: 'Failed to create Sabpaisa URL',
					step: FAILURE_STEPS.CREATE_ORDER,
				};
				// Persist failure classification directly — some createOrder callers
				// do not persist the flat failure_* fields from the return object.
				try {
					await Order.updateOne({ _id: order._id }, { failure_reason: normalizeFailure(failure) });
				} catch (_dbErr) {
					console.error('Failed to persist Sabpaisa createOrder failure_reason to DB:', _dbErr);
				}
				return {
					status: false,
					type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						message: 'Failed to create Sabpaisa URL',
					},
					...toStatusFailureFields(failure),
				};
			}
		} catch (e) {
			console.error('--SABPAISA SL error :', e);
			// SabPaisa createOrder builds a redirect URL locally (no acquirer call),
			// so any exception here is on our end.
			const failure = {
				source: FAILURE_SOURCES.OUR_END,
				code: 'CREATE_ORDER_EXCEPTION',
				message: e.message || 'Sabpaisa payment failed',
				step: FAILURE_STEPS.CREATE_ORDER,
			};
			// Persist failure classification directly — some createOrder callers
			// do not persist the flat failure_* fields from the return object.
			try {
				await Order.updateOne({ _id: order._id }, { failure_reason: normalizeFailure(failure) });
			} catch (_dbErr) {
				console.error('Failed to persist Sabpaisa createOrder failure_reason to DB:', _dbErr);
			}
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					message: e.message || 'Sabpaisa payment failed',
				},
				...toStatusFailureFields(failure),
			};
		}
	}

	/**
	 * Checks Sabpaisa payment status
	 */
	async statusCheck(reqId, order, credential) {
		try {
			const url =
				credential.status_check_url +
				'?clientCode=' +
				credential.Client_Code +
				'&clientXtnId=' +
				order.trans_id +
				'&resultType=json';

			const response = await axios.get(url, {
				metadata: {
					reqId: reqId,
					order: order,
					name: AcqName.sabpaisa,
					type: Type.seamless,
					steps: Steps.statusCheck,
				},
			});

			const spresp = response.data;

			// Acquirer-wise failure classification: only for terminal failure
			// states — pending/success responses never emit failure_* fields.
			let failureDetails = {};
			if (isSabpaisaFailure(spresp)) {
				failureDetails = toStatusFailureFields(classifySabpaisaFailure(spresp));
			}

			return {
				success: true,
				data: {
					status_code: spresp.sabPaisaRespCode,
					payment_ref: spresp.clientTxnId,
					payment_type: spresp.paymentMode,
					payment_id: spresp.txnId,
					message: spresp.status,
					acquirer_transaction_id: spresp.txnId,
					raw_response: spresp,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('--SABPAISA statusCheck error :', error);
			return {
				success: false,
				data: {
					status_code: 'STATUS_CHECK_ERROR',
					message: error.response?.data?.message || 'Status check failed',
					acquirer_transaction_id: order.acquirer_transaction_id,
					payment_ref: order._id,
					payment_type: order.payment_method_details,
					payment_id: order.trans_id,
					raw_response: error.response?.data || { error: error.message },
				},
			};
		}
	}

	/**
	 * Webhook handler for Sabpaisa
	 */
	async webhook(webhookData) {
		let acquirerName = `${AcqName.sabpaisa}_${Type.seamless}`;
		try {
			const transactionId = webhookData.clientTxnId;
			const sabPaisaRespCode = webhookData.sabPaisaRespCode;

			let status_code = '';
			switch (sabPaisaRespCode) {
				case 'SUCCESS':
					status_code = '0000';
					break;
				case '0001':
					status_code = 'PENDING';
					break;
				default:
					status_code = 'FAIL';
			}

			// Acquirer-wise failure classification for failed payments (additive —
			// the status mapping above is unchanged). Gated on an explicit SabPaisa
			// failure state, never on the catch-all default status mapping.
			const updateSet = {
				status: status_code,
				acquirer_transaction_id: webhookData.txnId || '',
			};
			if (isSabpaisaFailure(webhookData)) {
				updateSet.failure_reason = normalizeFailure({
					...classifySabpaisaFailure(webhookData),
					raw: {
						status: webhookData.status || null,
						sabPaisaRespCode: webhookData.sabPaisaRespCode || null,
						statusCode: webhookData.statusCode || null,
						bankErrorCode: webhookData.bankErrorCode || null,
						bankMessage: webhookData.bankMessage || null,
						sabpaisaMessage: webhookData.sabpaisaMessage || null,
					},
				});
			}

			let order = await Order.findOneAndUpdate(
				{
					trans_id: transactionId,
				},
				{
					$set: updateSet,
				},
				{
					new: true,
					lean: true,
				}
			);

			if (!order) {
				return {
					status: false,
					message: 'Order not found for webhook update',
					status_code,
					amount: webhookData.amount || '',
					transaction_id: '',
					pay_id: webhookData.txnId || '',
					req_body: webhookData,
					acqName: acquirerName,
				};
			}

			return {
				status: true,
				order,
				status_code,
				amount: webhookData.amount || '',
				transaction_id: order.trans_id || '',
				pay_id: webhookData.txnId || '',
				req_body: webhookData,
				acqName: acquirerName,
			};
		} catch (error) {
			console.error('Error in Sabpaisa webhook response:', error);
			return {
				status: false,
				message: 'Error processing Sabpaisa webhook',
				error: error.message || 'Unknown error',
				raw_response: webhookData,
				acqName: acquirerName,
			};
		}
	}

	checksum(secretKey, postData) {
		const hmac = crypto.createHmac('sha256', secretKey);
		const data = hmac.update(postData);
		const gen_hmac = data.digest('base64');
		return gen_hmac;
	}
}

module.exports = { SabpaisaSeamlessClient };
