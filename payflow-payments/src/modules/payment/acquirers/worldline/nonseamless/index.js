const crypto = require('crypto');

const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { StepStatus } = require('../../../../../types/stepStatus.js');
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

// Worldline (Paynimo) transaction status codes: '0300'/'0200' = success,
// '0398' = initiated and '0396' = awaited (both pending — never a failure).
// Anything else (e.g. '0399' = failed, '0392' = aborted) is a terminal failure.
const WORLDLINE_SUCCESS_STATUS_CODES = ['0300', '0200'];
const WORLDLINE_PENDING_STATUS_CODES = ['0396', '0398'];

/**
 * Returns true only for terminal failure Worldline status codes — success and
 * pending/initiated codes never produce failure classification fields.
 * @param {string|number|null|undefined} statusCode - Worldline `statusCode` / callback `txn_status`
 * @returns {boolean}
 */
function isWorldlineFailureStatus(statusCode) {
	const code = String(statusCode ?? '').trim();
	return (
		code !== '' && !WORLDLINE_SUCCESS_STATUS_CODES.includes(code) && !WORLDLINE_PENDING_STATUS_CODES.includes(code)
	);
}

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * Worldline transaction. Worldline status codes ('0399', '0392', …) are
 * proprietary, but the callback `tpsl_bank_cd` is a bank ISO 8583 code, so it
 * is preferred as `code` and the shared classifier can backfill a description
 * when Worldline sends no error message. Customer-aborted transactions map to
 * USER; 3DS/OTP authentication failures map to step '3DS'.
 * @param {{ statusCode?: string, bankCode?: string, message?: string }} [input] - Worldline failure details
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyWorldlineFailure({ statusCode, bankCode, message } = {}) {
	const text = message || '';
	const isUserAborted = /abort|cancel/i.test(text);
	const is3dsFailure = /3-?d(s|\s?secure)|authenticat|\botp\b/i.test(text);
	const code = bankCode || statusCode || null;
	return {
		source: isUserAborted ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
		code,
		message: message || describeIso8583(code).message || 'Worldline transaction failed',
		step: is3dsFailure ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.AUTHORIZATION,
	};
}

class WorldlineNonSeamlessClient extends IAcquirerClient {

	/**
	 * Creates a hosted‑page payment request with Worldline.
	 * @param {object} order – The order document (MongoDB).
	 * @param {object} merchantInfo – Merchant details (unused here, but kept for signature).
	 * @param {object} credential – Worldline credentials: { 'Merchant Code', 'Encryption Key', PAYMENT_URL, STATUS_URL }.
	 * @returns {Promise<object>} – { success, render_details } or error object.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		if (!order || !order.trans_id || !order.amount || !order.customer_email) {
			// No acquirer call happened — our-end validation failure (additive — status flow unchanged).
			const failureInput = {
				...classifyWorldlineFailure({ message: 'Missing required order fields' }),
				source: FAILURE_SOURCES.OUR_END,
				step: FAILURE_STEPS.CREATE_ORDER,
			};
			if (order?._id) {
				try {
					await Order.updateOne({ _id: order._id }, { failure_reason: normalizeFailure(failureInput) });
				} catch (_dbErr) {
					console.error('Failed to persist Worldline createOrder failure_reason to DB:', _dbErr);
				}
			}
			return {
				success: false,
				message: 'Missing required order fields',
				acquirer_down: false,
				...toStatusFailureFields(failureInput),
			};
		}

		const { ['Merchant Code']: merchantCode, ['Encryption Key']: encryptionKey } = credential;
		if (!merchantCode || !encryptionKey) {
			// No acquirer call happened — our-end configuration failure (additive — status flow unchanged).
			const failureInput = {
				...classifyWorldlineFailure({ message: 'Missing required credentials' }),
				source: FAILURE_SOURCES.OUR_END,
				step: FAILURE_STEPS.CREATE_ORDER,
			};
			if (order?._id) {
				try {
					await Order.updateOne({ _id: order._id }, { failure_reason: normalizeFailure(failureInput) });
				} catch (_dbErr) {
					console.error('Failed to persist Worldline createOrder failure_reason to DB:', _dbErr);
				}
			}
			return {
				success: false,
				message: 'Missing required credentials',
				acquirer_down: false,
				...toStatusFailureFields(failureInput),
			};
		}
		try {
			const amount = Number(order.amount);
			const currency = (order.curr_code || 'INR').toUpperCase();

			const orderRequest = {
				amount,
				currency,
				receipt: order.trans_id,
				notes: { description: order.desc },
			};
			if (order.payment_method === 'manual') {
				orderRequest.payment = {
					capture: 'manual',
					capture_options: {
						automatic_expiry_period: 12,
						manual_expiry_period: 7200,
						refund_speed: 'optimum',
					},
				};
			}

			const tokenString =
				merchantCode +
				'|' +
				order.trans_id +
				'|' +
				order.amount +
				'|||' +
				order.customer_mobile +
				'|' +
				order.customer_email +
				'||||||||||' +
				encryptionKey;
			const token = crypto.createHash('sha256').update(tokenString).digest('hex');

			await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: token, temp_order_id: token });

			const formFields = {
				_id: order._id.toString(),
				merchantIdentifier: merchantCode,
				token,
				txnId: order.trans_id,
				amount,
				currency,
				customerEmail: order.customer_email,
				customerMobile: order.customer_mobile,
				description: order.desc,
			};

			return {
				success: true,
				orderCreated: true,
				render_type: viewTypes.RENDER,
				render_data: {
					type: 'process_nonseamless_form_worldline',
					view_name: 'process_nonseamless_form_worldline',
					credential: credential,
					form_fields: formFields,
					method: 'POST',
					APIpath: appUrl,
				},
				acquirer_type: AcqName.worldline + '_' + Type.nonseamless,
			};
		} catch (err) {
			console.error('Error in Worldline createOrder:', err);
			const message = err.response?.data?.message || err.message || 'Unknown error with Worldline';
			const acquirerDown = err.isAxiosError && !err.response;

			// Genuine Worldline error body (err.response.data) is an acquirer failure;
			// exceptions/network errors with no acquirer error body are OUR_END.
			const failureInput = {
				...classifyWorldlineFailure({ message }),
				source: err.response?.data ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				step: FAILURE_STEPS.CREATE_ORDER,
			};
			// Persist acquirer-wise failure classification (additive — status flow unchanged).
			if (order?._id) {
				try {
					await Order.updateOne({ _id: order._id }, { failure_reason: normalizeFailure(failureInput) });
				} catch (_dbErr) {
					console.error('Failed to persist Worldline createOrder failure_reason to DB:', _dbErr);
				}
			}

			return {
				success: false,
				message,
				acquirer_down: acquirerDown || true,
				...toStatusFailureFields(failureInput),
			};
		}
	}

	/**
	 * Checks payment status for a given Worldline transaction.
	 * @param {object} order – The order document (MongoDB).
	 * @param {object} credential – Worldline credentials: { 'Merchant Code', STATUS_URL }.
	 * @returns {Promise<object>} – { success, data } or { success: false, message }.
	 */
	async statusCheck(reqId, order, credential) {
		const { ['Merchant Code']: merchantCode, requestURL } = credential;
		const token = order.acquirer_transaction_id;

		if (order?.callbackdata?.msg) {
			// Parse callbackdata.msg and update order
			const ResponseString = this.formatWorldlineCallbackData(order.callbackdata.msg);
			if (ResponseString) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: ResponseString.tpsl_txn_id || '' });

				// Acquirer-wise failure classification: only for terminal failure
				// txn_status codes — success/pending callbacks never produce
				// failure_* fields, so the generic clear-on-success keeps working.
				// Worldline pads empty pipe fields with the literal 'NA'.
				let failureDetails = {};
				if (isWorldlineFailureStatus(ResponseString.txn_status)) {
					const bankCode =
						ResponseString.tpsl_bank_cd && ResponseString.tpsl_bank_cd.toUpperCase() !== 'NA'
							? ResponseString.tpsl_bank_cd
							: '';
					const errorMessage =
						ResponseString.txn_err_msg && ResponseString.txn_err_msg.toUpperCase() !== 'NA'
							? ResponseString.txn_err_msg
							: '';
					failureDetails = toStatusFailureFields(
						classifyWorldlineFailure({
							statusCode: ResponseString.txn_status,
							bankCode,
							message: errorMessage || ResponseString.txn_msg,
						})
					);
				}

				return {
					success: true,
					data: {
						status: true,
						status_code: ResponseString.txn_status,
						payment_ref: order._id,
						payment_type: '',
						payment_id: ResponseString.tpsl_txn_id,
						acquirer_transaction_id: ResponseString.tpsl_txn_id,
						message: ResponseString.txn_msg || '',
						raw_response: ResponseString,
						...failureDetails,
					},
				};
			}
		}

		if (!merchantCode || typeof merchantCode !== 'string' || merchantCode.trim() === '') {
			return {
				success: false,
				message: 'Worldline merchant code is missing or invalid.',
				acquirer_down: false,
				data: {
					status: true,
					status_code: order.status,
					payment_ref: order._id,
					payment_type: order.payment_method_details,
					payment_id: order.trans_id,
					acquirer_transaction_id: order.trans_id,
					message: 'Worldline merchant code is missing or invalid.',
				},
			};
		}

		if (!requestURL || typeof requestURL !== 'string' || !/^https?:\/\//.test(requestURL)) {
			return {
				success: false,
				message: 'Worldline requestURL is missing or invalid.',
				acquirer_down: true,
				data: {
					status: true,
					status_code: order.status,
					payment_ref: order._id,
					payment_type: order.payment_method_details,
					payment_id: order.trans_id,
					acquirer_transaction_id: order.trans_id,
					message: 'Worldline requestURL is missing or invalid.',
				},
			};
		}

		try {
			const createdAtDate = new Date(order.createdAt);
			const day = String(createdAtDate.getDate()).padStart(2, '0');
			const month = String(createdAtDate.getMonth() + 1).padStart(2, '0');
			const year = createdAtDate.getFullYear();
			const trnDate = `${day}-${month}-${year}`;

			const payload = {
				merchant: { identifier: merchantCode },
				transaction: {
					deviceIdentifier: 'S',
					currency: (order.curr_code || 'INR').toUpperCase(),
					dateTime: trnDate,
					token: token,
					requestType: 'S',
				},
			};

			const response = await axios.post(requestURL, payload, {
				headers: {
					'Content-Type': 'application/json',
				},
				metadata: {
					reqId,
					order,
					name: AcqName.worldline,
					type: Type.nonseamless,
					steps: Steps.statusCheck,
					evaluateResponse: (responseData) => {
						if (!responseData?.paymentMethod?.paymentTransaction) {
							return {
								customStatusCode: StepStatus.STATUS_CHECK_FAILED,
							};
						}
						return {
							customStatusCode: StepStatus.STATUS_CHECK_SUCCESS,
						};
					},
				},
			});

			const statusResponse = response.data;

			if (statusResponse?.paymentMethod?.paymentTransaction.identifier) {
				const txn = statusResponse.paymentMethod.paymentTransaction;
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: txn.identifier });

				// Acquirer-wise failure classification: only for terminal failure
				// statusCode values — success ('0300'/'0200') and pending
				// ('0396'/'0398') never produce failure_* fields, so the generic
				// clear-on-success in the persistence layer keeps working.
				let failureDetails = {};
				if (isWorldlineFailureStatus(txn.statusCode)) {
					failureDetails = toStatusFailureFields(
						classifyWorldlineFailure({
							statusCode: txn.statusCode,
							message: txn.errorMessage || txn.statusMessage,
						})
					);
				}

				return {
					success: true,
					data: {
						payment_ref: order._id,
						payment_type: txn.paymentType || '',
						payment_id: txn.identifier,
						status: txn.statusCode === '0300' || txn.statusCode === '0200',
						status_code: txn.statusCode,
						acquirer_transaction_id: txn.identifier,
						payment_method: txn.paymentType || '',
						message: txn.errorMessage || 'Worldline NSL Successful Transaction',
						raw_response: statusResponse,
						...failureDetails,
					},
				};
			} else {
				return {
					success: false,
					message: 'Status check failed: Missing payment transaction identifier in response.',
					acquirer_down: false,
					raw_response: statusResponse,
				};
			}
		} catch (err) {
			console.error('Error in Worldline statusCheck:', err);
			let message;
			let acquirerDown = false;
			let rawResponse = null;

			if (err.response) {
				rawResponse = err.response.data;
				message = err.response.data?.message || `Worldline API Error: ${err.response.status}`;

				if (err.response.status === 404) {
					message = `Transaction ${token} not found on Worldline.`;
				}
			} else if (err.request) {
				message = 'No response from Worldline status check. Possible network issue or Worldline is down.';
				acquirerDown = true;
			} else {
				message = `Client-side error during Worldline status check: ${err.message}`;
			}

			return {
				success: false,
				message,
				acquirer_down: acquirerDown,
				raw_response: rawResponse,
			};
		}
	}

	/**
	 * Processes a refund for a Worldline transaction.
	 * @param {object} order – The order document (MongoDB).
	 * @param {object} acquirer_info – Worldline credentials: { 'Merchant Code', REFUND_URL }.
	 * @param {number} refundAmount – The amount to refund.
	 * @returns {Promise<object>} – { success, data } or { success: false, message }.
	 */
	async refund(reqId, order, acquirer_info, refundAmount) {
		const { ['Merchant Code']: merchantCode, REFUND_URL = 'https://www.paynimo.com/api/paynimoV2.req' } = acquirer_info;

		try {
			const createdAtDate = new Date(order.createdAt);
			const day = String(createdAtDate.getDate()).padStart(2, '0');
			const month = String(createdAtDate.getMonth() + 1).padStart(2, '0');
			const year = createdAtDate.getFullYear();
			const trnDate = `${day}-${month}-${year}`;

			refundAmount = convertRefundAmount(refundAmount, AcqName.worldline, Type.nonseamless);

			const refundRequest = {
				merchant: {
					identifier: merchantCode,
				},
				transaction: {
					deviceIdentifier: 'S',
					amount: refundAmount,
					currency: (order.curr_code || 'INR').toUpperCase(),
					dateTime: trnDate,
					token: order.acquirer_transaction_id,
					requestType: 'R',
				},
			};

			const response = await axios.post(REFUND_URL, refundRequest, {
				headers: { 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.worldline, type: Type.nonseamless, steps: Steps.refund },
			});

			const refundResult = response.data;

			return this.handleRefundResult(reqId, order, refundResult);
		} catch (err) {
			return this.handleRefundError(err);
		}
	}

	handleRefundResult(reqId, order, result) {
		if (result.status === 'processed' || result.paymentMethod?.paymentTransaction?.statusCode === '0200') {
			return {
				success: true,
				status_code: this.mapRefundStatus(result.status || 'processed'),
				refundid: result.paymentMethod?.paymentTransaction?.identifier || result.transaction_id,
				payment_ref: result.paymentMethod?.paymentTransaction?.identifier || order.acquirer_transaction_id,
				payment_id: order.trans_id,
				raw_response: result,
				payment_gateway_response: {
					supplier_id: result.paymentMethod?.paymentTransaction?.identifier || '',
					sub_supplier_id: '',
					created: result.paymentMethod?.paymentTransaction?.dateTime || '',
				},
			};
		} else {
			return {
				success: false,
				message: result.message || result.paymentMethod?.paymentTransaction?.errorMessage || 'Refund request failed',
				error_code: result.paymentMethod?.paymentTransaction?.statusCode || 'REFUND_FAILED',
				raw_response: result,
			};
		}
	}

	mapRefundStatus(status) {
		switch (status) {
			case 'failed':
				return 'REFUND_FAILED';
			case 'pending':
				return 'REFUND_PENDING';
			case 'processed':
				return 'REFUND_PROCESSED';
			default:
				return status;
		}
	}

	handleRefundError(err) {
		console.error('Worldline refund error:', err.response?.data || err.message);

		const msg = this.buildRefundErrorMessage(err);
		const already = /already\s*(been\s*)?processed|duplicate/i.test(msg);
		const isNetwork = Boolean(err.isAxiosError && !err.response);

		return {
			success: false,
			message: already ? 'Worldline Error: Refund has already been processed for this transaction' : msg,
			acquirer_down: isNetwork,
			error_code: err.response?.status || 'UNKNOWN_ERROR',
			raw_response: err.response?.data || {},
		};
	}

	buildRefundErrorMessage(err) {
		if (err.response?.data?.paymentMethod?.paymentTransaction?.errorMessage) {
			return `Worldline Error: ${err.response.data.paymentMethod.paymentTransaction.errorMessage}`;
		}
		if (err.response?.data?.message) {
			return `Worldline Error: ${err.response.data.message}`;
		}
		if (err.message) {
			return `Refund request failed: ${err.message}`;
		}
		return 'Unknown Worldline refund error';
	}

	/**
	 * Helper to parse Worldline callbackdata.msg string into an object
	 */
	formatWorldlineCallbackData(datastring) {
		const key =
			'txn_status|txn_msg|txn_err_msg|clnt_txn_ref|tpsl_bank_cd|tpsl_txn_id|txn_amt|clnt_rqst_meta|tpsl_txn_time|bal_amt|card_id|alias_name|BankTransactionID|mandate_reg_no|token|hash';
		const keys = key.split('|');
		const values = datastring.split('|');
		const jsonObject = {};
		for (let i = 0; i < keys.length; i++) {
			jsonObject[keys[i].trim()] = (values[i] || '').trim();
		}
		return jsonObject;
	}
}

module.exports = { WorldlineNonSeamlessClient };
