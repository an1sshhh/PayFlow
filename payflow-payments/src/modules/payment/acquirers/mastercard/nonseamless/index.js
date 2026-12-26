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
const crypto = require('crypto');

// MPGS gateway codes that indicate the payer abandoned/cancelled the payment.
const MASTERCARD_USER_CODES = ['ABORTED', 'CANCELLED'];

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * MPGS transaction/payment response (`result === 'FAILURE'`).
 * `response.gatewayCode` is MPGS's proprietary decline code, so an explicit
 * message is always passed; `response.acquirerCode` is often a bank ISO 8583
 * code the shared classifier map can describe. Step is '3DS' when the failure
 * is authentication-related, otherwise 'AUTHORIZATION'.
 * @param {object} txn - MPGS transaction/payment object ({ result, response, error, transaction })
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyMastercardFailure(txn = {}) {
	const response = txn.response || {};
	const gatewayCode = response.gatewayCode || null;
	const code = gatewayCode || response.acquirerCode || txn.result || null;
	const acquirerText = response.acquirerMessage || txn.error?.explanation || null;
	const message = acquirerText || describeIso8583(response.acquirerCode).message || `Mastercard payment failed (${code || 'FAILURE'})`;
	const is3dsFailure =
		/AUTHENTICATION/i.test(String(gatewayCode || '')) ||
		String(txn.transaction?.type || '').toUpperCase() === 'AUTHENTICATION' ||
		/3-?d(s|\s?secure)|authenticat/i.test(acquirerText || '');
	return {
		source: MASTERCARD_USER_CODES.includes(gatewayCode) ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
		code,
		message,
		step: is3dsFailure ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.AUTHORIZATION,
	};
}

class MastercardNonSeamlessClient extends IAcquirerClient {
	async createOrder(reqId, order, merchantInfo, credential) {
		const formData = new URLSearchParams({
			apiOperation: 'INITIATE_CHECKOUT',
			apiPassword: credential.PASSWORD,
			apiUsername: 'merchant.' + credential.MID,
			merchant: credential.MID,
			'interaction.operation': 'PURCHASE',
			'interaction.returnUrl': appUrl + '/core/payment/response/' + order._id,
			'order.id': order.trans_id,
			'order.amount': Number(order.amount).toFixed(2),
			'order.currency': order.curr_code.toUpperCase(),
		}).toString();

		try {
			const response = await axios.post(credential.ORDER_URL, formData, {
				headers: {
					'Content-Type': 'application/x-www-form-urlencoded',
				},
				metadata: { reqId, order, name: AcqName.mastercard, type: Type.nonseamless, steps: Steps.createOrder },
			});
			console.log('[MastercardNonSeamlessClient][createOrder] response:', response.data);

			const result = this.parseOrder(response.data)[0];
			result.sessionid = result['session.id'];
			result.name = credential.NAME;
			return {
				success: true,
				statusCode: 200,
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'process_seamless_form_mastercard',
					action_url: credential.url,
					form_fields: result,
					method: 'POST',
				},
			};
		} catch (error) {
			console.error('[MastercardNonSeamlessClient][createOrder] error:', error);
			// Genuine MPGS error body (error.cause/error.explanation) is an acquirer
			// failure; exceptions/network errors with no acquirer error body are OUR_END.
			const mcError = error.response?.data?.error;
			const failureInput = {
				source: mcError ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code: mcError?.cause || String(error.response?.status || 'CREATE_ORDER_EXCEPTION'),
				message: mcError?.explanation || error.message || 'Mastercard order creation failed',
				step: FAILURE_STEPS.CREATE_ORDER,
			};
			// Persist acquirer-wise failure classification (additive — status flow unchanged).
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							...failureInput,
							raw: mcError ? { cause: mcError.cause || null, explanation: mcError.explanation || null } : null,
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist Mastercard createOrder failure_reason to DB:', _dbErr);
			}
			return {
				success: false,
				message: error.message,
				...toStatusFailureFields(failureInput),
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					action_url: '',
					form_fields: {},
					method: 'GET',
					errormsg: 'Create Order Failed',
				},
			};
		}
	}

	async statusCheck(reqId, order, credential) {
		const auth =
			'Basic ' +
			Buffer.from('merchant.' + order.acquirer_info.MID + ':' + order.acquirer_info.PASSWORD).toString('base64');
		const url = `${order.acquirer_info.STATUS_URL}/merchant/${order.acquirer_info.MID}/order/${order.trans_id}`;
		try {
			const response = await axios.get(url, {
				headers: {
					Authorization: auth,
				},
				metadata: { reqId, order, name: AcqName.mastercard, type: Type.nonseamless, steps: Steps.statusCheck },
			});
			console.log('[MastercardNonSeamlessClient][statusCheck] response:', response.data);

			const mcresponse = response.data;
			// Validation to prevent runtime errors
			if (!mcresponse.transaction || !Array.isArray(mcresponse.transaction) || mcresponse.transaction.length === 0) {
				return {
					success: false,
					message: 'Invalid transaction response format',
					raw_response: mcresponse,
				};
			}

			// Acquirer-wise failure classification: only for the terminal FAILURE
			// result. SUCCESS / PENDING / UNKNOWN never produce failure_* fields, so
			// the generic clear-on-success in the persistence layer keeps working.
			let failureDetails = {};
			if (mcresponse.transaction[0].result === 'FAILURE') {
				failureDetails = toStatusFailureFields(classifyMastercardFailure(mcresponse.transaction[0]));
			}

			return {
				success: true,
				status_code: mcresponse.transaction[0].result,
				payment_ref: mcresponse.transaction[0].transaction.receipt,
				payment_id: order.trans_id,
				raw_response: mcresponse,
				message: mcresponse.transaction[0].response.acquirerMessage,
				...failureDetails,
			};
		} catch (error) {
			console.error('[MastercardNonSeamlessClient][statusCheck] error:', error);
			return {
				success: false,
				message: error.message,
				raw_response: error.response?.data || {},
			};
		}
	}

	async refund(reqId, order, credential, refundAmount) {
		const auth =
			'Basic ' +
			Buffer.from('merchant.' + order.acquirer_info.MID + ':' + order.acquirer_info.PASSWORD).toString('base64');
		// Use cryptographically secure random number generator for transaction ID
		const randomSuffix = crypto.randomInt(1000, 10000);
		const txnId = order.trans_id + randomSuffix;
		const url = `${order.acquirer_info.URL}api/rest/version/66/merchant/${order.acquirer_info.MID}/order/${order.trans_id}/transaction/${txnId}`;
		const refundData = {
			apiOperation: 'REFUND',
			transaction: {
				amount: refundAmount / 100,
				currency: order.curr_code.toUpperCase(),
			},
		};
		try {
			const response = await axios.put(url, refundData, {
				headers: {
					Authorization: auth,
					'Content-Type': 'application/json',
				},
				metadata: { reqId, order, name: AcqName.mastercard, type: Type.nonseamless, steps: Steps.refund },
			});
			console.log('[MastercardNonSeamlessClient][refund] response:', response.data);

			const refund_result = response.data;
			if (refund_result.order) {
				return {
					success: true,
					status_code: refund_result.result,
					payment_ref: refund_result.transaction.receipt,
					payment_id: order.trans_id,
					raw_response: refund_result,
				};
			} else {
				return {
					success: false,
					message: refund_result,
					raw_response: refund_result,
				};
			}
		} catch (error) {
			console.error('[MastercardNonSeamlessClient][refund] error:', error);
			return {
				success: false,
				message: error.message,
				raw_response: error.response?.data || {},
			};
		}
	}

	parseOrder(input) {
		function parseSingle(input) {
			const parts = input.split('&');
			const record = {};
			for (const part of parts) {
				const [key, value] = part.split('=');
				// Add validation to prevent runtime errors
				if (key !== undefined && value !== undefined) {
					record[key] = value;
				}
			}
			return record;
		}
		const records = [];
		const parts = input.split('++');
		for (const part of parts) {
			records.push(parseSingle(part));
		}
		return records;
	}
}

module.exports = { MastercardNonSeamlessClient };
