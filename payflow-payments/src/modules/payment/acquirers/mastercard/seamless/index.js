const config = require('../../../../../config.js');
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

class MastercardSeamlessClient extends IAcquirerClient {
	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			// Step 1: Initiate checkout
			const auth = 'Basic ' + Buffer.from('merchant.' + credential.MID + ':' + credential.PASSWORD).toString('base64');
			const formData = new URLSearchParams({
				apiOperation: 'INITIATE_CHECKOUT',
				apiPassword: credential.PASSWORD,
				apiUsername: 'merchant.' + credential.MID,
				merchant: credential.MID,
				'interaction.operation': 'PURCHASE',
				'interaction.returnUrl': config.location + '/core/payment/response/' + order._id,
				'order.id': order.trans_id,
				'order.amount': Number(order.amount).toFixed(2),
				'order.currency': order.curr_code.toUpperCase(),
			}).toString();

			const checkoutResp = await axios.post(credential.ORDER_URL, formData, {
				headers: {
					'Content-Type': 'application/x-www-form-urlencoded',
				},
				metadata: { reqId, order, name: AcqName.mastercard, type: Type.seamless, steps: Steps.createOrder },
			});
			console.log('[MastercardSeamlessClient][createOrder] checkout response:', checkoutResp.data);

			const result = this.parseOrder(checkoutResp.data)[0];
			result.sessionid = result['session.id'];
			result.name = credential.NAME;

			// Step 2: Generate card token
			const cardDetails = order.payment_method_details.card_details;
			const [month, year] = cardDetails.exp_date.split('/');
			const tokenPayload = {
				sourceOfFunds: {
					type: 'CARD',
					provided: {
						card: {
							expiry: { month, year },
							number: cardDetails.card_number,
							nameOnCard: cardDetails.card_holder_name,
						},
					},
				},
			};
			const tokenResp = await axios.post(`${credential.STATUS_URL}/merchant/${credential.MID}/token`, tokenPayload, {
				headers: {
					Authorization: auth,
					'Content-Type': 'application/json',
				},
				metadata: { name: AcqName.mastercard, type: Type.seamless, steps: Steps.createOrder },
			});
			console.log('[MastercardSeamlessClient][createOrder] card token response:', tokenResp.data);

			if (!tokenResp.data.response || tokenResp.data.response.result !== 'SUCCESS') {
				// Synchronous acquirer decline of the tokenization call — persist
				// acquirer-wise failure classification (additive — status flow unchanged).
				const tokenError = tokenResp.data.error;
				const tokenFailureInput = {
					source: FAILURE_SOURCES.ACQUIRER,
					code: tokenResp.data.response?.gatewayCode || tokenError?.cause || 'TOKENIZATION_FAILED',
					message: tokenError?.explanation || 'Card tokenization failed',
					step: FAILURE_STEPS.CREATE_ORDER,
				};
				try {
					await Order.updateOne(
						{ _id: order._id },
						{
							failure_reason: normalizeFailure({
								...tokenFailureInput,
								raw: {
									gatewayCode: tokenResp.data.response?.gatewayCode || null,
									cause: tokenError?.cause || null,
									explanation: tokenError?.explanation || null,
								},
							}),
						}
					);
				} catch (_dbErr) {
					console.error('Failed to persist Mastercard createOrder failure_reason to DB:', _dbErr);
				}
				return {
					success: false,
					message: 'Card tokenization failed',
					...toStatusFailureFields(tokenFailureInput),
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: 'Card Tokenization Failed',
					},
				};
			}

			// Step 3: Payment order
			const payPayload = {
				apiOperation: 'PAY',
				session: { id: result.sessionid },
				authentication: {
					'3ds2': {
						protocolVersion: '2.1.0',
						statusReasonCode: '01',
						transactionStatus: credential.THREE_DS && credential.THREE_DS === 'YES' ? 'Y' : 'N',
					},
				},
				sourceOfFunds: {
					token: tokenResp.data.token,
					provided: {
						card: {
							securityCode: cardDetails.card_cvv,
						},
					},
				},
			};
			const payResp = await axios.put(
				`${credential.STATUS_URL}/merchant/${credential.MID}/order/${order.trans_id}/transaction/${order.trans_id}`,
				payPayload,
				{
					headers: {
						Authorization: auth,
						'Content-Type': 'application/json',
					},
					metadata: { name: AcqName.mastercard, type: Type.seamless, steps: Steps.createOrder },
				}
			);
			console.log('[MastercardSeamlessClient][createOrder] payment response:', payResp.data);

			// Synchronous PAY decline: persist acquirer-wise failure classification
			// (additive — the retry redirect below is unchanged, and a later terminal
			// success clears failure_reason via the generic persistence layer).
			if (payResp.data.result === 'FAILURE') {
				try {
					await Order.updateOne(
						{ _id: order._id },
						{
							failure_reason: normalizeFailure({
								...classifyMastercardFailure(payResp.data),
								raw: {
									result: payResp.data.result || null,
									gatewayCode: payResp.data.response?.gatewayCode || null,
									acquirerCode: payResp.data.response?.acquirerCode || null,
									acquirerMessage: payResp.data.response?.acquirerMessage || null,
								},
							}),
						}
					);
				} catch (_dbErr) {
					console.error('Failed to persist Mastercard createOrder failure_reason to DB:', _dbErr);
				}
			}

			return {
				status: true,
				type: viewTypes.REDIRECT,
				action_url:
					payResp.data.result === 'SUCCESS'
						? `${appUrl}/core/payment/response/${order._id}`
						: `${appUrl}/core/payment/retry/${order._id}`,
			};
		} catch (error) {
			console.error('[MastercardSeamlessClient][createOrder] error:', error);
			// Genuine MPGS error body (error.cause/error.explanation) is an acquirer
			// failure; exceptions/network errors with no acquirer error body are OUR_END.
			const mcError = error.response?.data?.error;
			const failureInput = {
				source: mcError ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code: mcError?.cause || String(error.response?.status || 'CREATE_ORDER_EXCEPTION'),
				message: mcError?.explanation || error.response?.data?.message || error.message || 'Mastercard payment failed',
				step: FAILURE_STEPS.CREATE_ORDER,
			};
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
				status: false,
				type: viewTypes.RENDER,
				...toStatusFailureFields(failureInput),
				render_data: {
					view_name: 'error',
					message: error.response?.data?.message || 'Mastercard payment failed',
				},
			};
		}
	}

	async checkstatusTransaction(reqId, order, merchantDetails, args = {}) {
		const { MastercardNonSeamlessClient } = require('../nonseamless/index');
		const client = new MastercardNonSeamlessClient();
		return await client.statusCheck(reqId, order, merchantDetails);
	}

	async refund(reqId, order, refundAmount) {
		const auth =
			'Basic ' +
			Buffer.from('merchant.' + order.acquirer_info.MID + ':' + order.acquirer_info.PASSWORD).toString('base64');
		// Use cryptographically secure random number generator for transaction ID
		const randomSuffix = crypto.randomInt(1000, 10000);
		const txnId = order.trans_id + randomSuffix;
		const payload = {
			apiOperation: 'REFUND',
			transaction: {
				amount: refundAmount / 100,
				currency: order.curr_code.toUpperCase(),
			},
		};
		try {
			const response = await axios.put(
				`${order.acquirer_info.URL}api/rest/version/66/merchant/${order.acquirer_info.MID}/order/${order.trans_id}/transaction/${txnId}`,
				payload,
				{
					headers: {
						Authorization: auth,
						'Content-Type': 'application/json',
					},
					metadata: { name: AcqName.mastercard, type: Type.seamless, steps: Steps.refund },
				}
			);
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
			console.error('[MastercardSeamlessClient][refund] error:', error);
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
				record[key] = value;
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

module.exports = { MastercardSeamlessClient };
