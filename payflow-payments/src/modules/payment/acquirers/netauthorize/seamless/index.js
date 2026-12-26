const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { HttpStatus } = require('../../../../../types/enums/httpStatusCode.js');
const { StepStatus } = require('../../../../../types/stepStatus.js');
const { FAILURE_SOURCES, FAILURE_STEPS, normalizeFailure, toStatusFailureFields } = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

// Authorize.Net `responseCode` values: 1 = Approved, 2 = Declined, 3 = Error,
// 4 = Held for Review. Only 2 and 3 are terminal failures — 4 (held) and
// missing codes are treated as pending and never produce failure_* fields.
const NETAUTHORIZE_FAILURE_RESPONSE_CODES = ['2', '3'];

// Authorize.Net error/reason codes 65 and 78 are card-code (CVV) authentication declines.
const NETAUTHORIZE_AUTH_FAILURE_CODES = ['65', '78'];

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * Authorize.Net transaction. Authorize.Net codes are proprietary (not ISO
 * 8583), so an explicit message is always passed. Step is '3DS' when the
 * failure is CVV/authentication-related, otherwise the supplied default step.
 * @param {string|number|null|undefined} code - Authorize.Net error/reason code
 * @param {string|null|undefined} message - Authorize.Net error/reason text
 * @param {string} defaultStep - Step to use when the failure is not authentication-related
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyNetauthorizeFailure(code, message, defaultStep) {
	const resolvedMessage = message || 'Authorize.Net transaction failed';
	const is3dsFailure =
		NETAUTHORIZE_AUTH_FAILURE_CODES.includes(String(code)) ||
		/cvv|card code|cavv|3-?d(s|\s?secure)|authenticat/i.test(resolvedMessage);
	return {
		source: FAILURE_SOURCES.ACQUIRER,
		code: code != null ? String(code) : null,
		message: resolvedMessage,
		step: is3dsFailure ? FAILURE_STEPS.THREE_DS : defaultStep,
	};
}

class NetauthorizeSeamlessClient extends IAcquirerClient {

	// corresponds to createTransaction
	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			// Validate inputs
			if (!order?.payment_method_details?.card_details) {
				const failure = {
					source: FAILURE_SOURCES.OUR_END,
					code: 'CARD_DETAILS_MISSING',
					message: 'Card details not found in order',
					step: FAILURE_STEPS.CREATE_ORDER,
				};
				await this._persistCreateOrderFailure(order, failure);
				return {
					status: false,
					status_code: 'ERROR',
					message: 'Card details not found in order',
					raw_response: { error: 'Missing card details' },
					...toStatusFailureFields(failure),
				};
			}

			if (!credential?.YOUR_API_LOGIN_ID || !credential?.YOUR_TRANSACTION_KEY || !credential?.['API Endpoint']) {
				const failure = {
					source: FAILURE_SOURCES.OUR_END,
					code: 'CREDENTIALS_MISSING',
					message: 'Invalid credentials provided',
					step: FAILURE_STEPS.CREATE_ORDER,
				};
				await this._persistCreateOrderFailure(order, failure);
				return {
					status: false,
					status_code: 'ERROR',
					message: 'Invalid credentials provided',
					raw_response: { error: 'Missing credential information' },
					...toStatusFailureFields(failure),
				};
			}

			const cardDetails = order.payment_method_details.card_details;
			const initialStatus = order.status;

			// Process auth capture transaction
			const authCaptureResponse = await this.authCaptureTransactionApi(reqId, cardDetails, order, credential);

			if (!authCaptureResponse.status) {
				const failure = {
					source: FAILURE_SOURCES.OUR_END,
					code: 'AUTH_CAPTURE_FAILED',
					message: authCaptureResponse.message || 'Failed to process transaction',
					step: FAILURE_STEPS.CREATE_ORDER,
				};
				await this._persistCreateOrderFailure(order, failure);
				return {
					status: false,
					status_code: 'ERROR',
					message: 'Failed to process transaction',
					raw_response: authCaptureResponse,
					...toStatusFailureFields(failure),
				};
			}

			const statusData = authCaptureResponse.statusData;

			// Validate transaction response
			if (!statusData?.transactionResponse?.transId) {
				// Genuine acquirer decline/error body (errors[] or an Error result)
				// classifies as ACQUIRER; no acquirer error body means OUR_END.
				const txnError = statusData?.transactionResponse?.errors?.[0];
				const apiMessage = statusData?.messages?.message?.[0];
				let failure;
				if (txnError) {
					failure = classifyNetauthorizeFailure(txnError.errorCode, txnError.errorText, FAILURE_STEPS.CREATE_ORDER);
				} else if (statusData?.messages?.resultCode === 'Error' && apiMessage) {
					failure = {
						source: FAILURE_SOURCES.ACQUIRER,
						code: apiMessage.code || null,
						message: apiMessage.text || 'Authorize.Net transaction failed',
						step: FAILURE_STEPS.CREATE_ORDER,
					};
				} else {
					failure = {
						source: FAILURE_SOURCES.OUR_END,
						code: 'TRANSACTION_ID_MISSING',
						message: 'Transaction ID not received from payment gateway',
						step: FAILURE_STEPS.CREATE_ORDER,
					};
				}
				await this._persistCreateOrderFailure(order, failure);
				return {
					status: false,
					status_code: 'ERROR',
					message: 'Transaction ID not received from payment gateway',
					raw_response: statusData,
					...toStatusFailureFields(failure),
				};
			}

			const transactionId = statusData.transactionResponse.transId;

			// Update order with transaction details
			const updateResult = await Order.updateOne(
				{ _id: order._id },
				{
					acquirer_transaction_id: transactionId,
					status: initialStatus === 'PENDING' ? 'PROCESSING' : initialStatus,
				}
			);

			if (updateResult.matchedCount === 0) {
				console.warn('Order not found for update:', order._id);
			}

			return {
				status: true,
				type: viewTypes.REDIRECT,
				acquirer_transaction_id: transactionId,
				action_url: `${appUrl}/core/payment/response/${order._id}`,
				message: 'Transaction processed successfully',
			};
		} catch (error) {
			console.error('Error in createOrder:', error);

			// Log error for debugging
			if (typeof console.orderlog === 'function') {
				console.orderlog(order?._id || 'unknown', `CreateOrder Error: ${new Date().toISOString()}`, {
					error: error.message,
					stack: error.stack,
					reqId: reqId,
				});
			}

			const failure = {
				source: FAILURE_SOURCES.OUR_END,
				code: 'CREATE_ORDER_EXCEPTION',
				message: error.message || 'Order creation failed',
				step: FAILURE_STEPS.CREATE_ORDER,
			};
			await this._persistCreateOrderFailure(order, failure);

			return {
				status: false,
				status_code: 'ERROR',
				message: `Order creation failed: ${error.message}`,
				raw_response: {
					error: error.message,
					timestamp: new Date().toISOString(),
				},
				...toStatusFailureFields(failure),
			};
		}
	}

	// Persist failure classification directly — some createOrder callers do not
	// persist the flat failure_* fields from the return object.
	async _persistCreateOrderFailure(order, failure) {
		if (!order?._id) {
			return;
		}
		try {
			await Order.updateOne({ _id: order._id }, { failure_reason: normalizeFailure(failure) });
		} catch (dbErr) {
			console.error('Failed to persist Netauthorize createOrder failure_reason to DB:', dbErr);
		}
	}

	// corresponds to processTransaction
	async processTransaction(order, merchantInfo, credential) {
		return { status: true };
	}

	//status check function
	async statusCheck(reqId, order, credential) {
		try {
			//get transaction id from order
			const transactionId = order.acquirer_transaction_id;

			const statusResp = await this.callStatusApi(reqId, order, transactionId, credential);
			if (!statusResp.status) {
				return {
					status: false,
					status_code: 'ERROR',
					raw_response: statusResp,
					...toStatusFailureFields({
						source: FAILURE_SOURCES.OUR_END,
						code: 'STATUS_API_ERROR',
						message: statusResp.message || 'Authorize.Net status API call failed',
						step: FAILURE_STEPS.PAYMENT_RESPONSE,
					}),
				};
			}
			const sd = statusResp.statusData;

			if (sd.transaction && sd.transaction.responseCode === 1) {
				return {
					success: true,
					data: {
						status: true,
						status_code: sd.messages?.message[0].code || '',
						payment_ref: transactionId,
						acquirer_transaction_id: transactionId,
						payment_id: order.trans_id,
						raw_response: sd,
						message: sd.messages?.message[0].text || '',
						payment_gateway_response: {
							supplier_id: transactionId,
							sub_supplier_id: '',
						},
					},
				};
			} else {
				let status = 'PENDING';
				const respCode = sd.transaction?.responseCode;
				if (!respCode) status = sd.messages?.message[0].code || '';
				else if (respCode === 2) status = 'DECLINED';
				else if (respCode === 3) status = 'ERROR';
				else if (respCode === 4) status = 'Held for Review';
				// Acquirer-wise failure classification (additive — status mapping
				// above is unchanged): only terminal failure response codes
				// (2 = declined, 3 = error) or an explicit API error result produce
				// failure_* fields. Pending / held-for-review states never do.
				let failureDetails = {};
				if (NETAUTHORIZE_FAILURE_RESPONSE_CODES.includes(String(respCode))) {
					failureDetails = toStatusFailureFields(
						classifyNetauthorizeFailure(
							sd.transaction.responseReasonCode ?? respCode,
							sd.transaction.responseReasonDescription || sd.messages?.message?.[0]?.text,
							FAILURE_STEPS.AUTHORIZATION
						)
					);
				} else if (respCode == null && sd.messages?.resultCode === 'Error') {
					failureDetails = toStatusFailureFields({
						source: FAILURE_SOURCES.ACQUIRER,
						code: sd.messages?.message?.[0]?.code || null,
						message: sd.messages?.message?.[0]?.text || 'Authorize.Net status check returned an error',
						step: FAILURE_STEPS.PAYMENT_RESPONSE,
					});
				}
				return { status: false, status_code: status, raw_response: sd, ...failureDetails };
			}
		} catch (err) {
			console.error('Error in statusCheck:', err);
			return {
				status: false,
				error: err,
				...toStatusFailureFields({
					source: FAILURE_SOURCES.OUR_END,
					code: 'STATUS_CHECK_EXCEPTION',
					message: err.message || 'Authorize.Net status check failed',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				}),
			};
		}
	}

	/* Internal helpers */

	async callStatusApi(reqId, order, transactionId, credential) {
		try {
			const payload = {
				getTransactionDetailsRequest: {
					merchantAuthentication: {
						name: credential.YOUR_API_LOGIN_ID,
						transactionKey: credential.YOUR_TRANSACTION_KEY,
					},
					transId: transactionId,
				},
			};

			const response = await axios.post(credential['API Endpoint'], payload, {
				// Fixed: using bracket notation
				headers: { 'Content-Type': 'application/json' },
				metadata: {
					reqId,
					order,
					name: AcqName.netauthorize,
					type: Type.seamless, // Changed from nonseamless to seamless
					steps: Steps.statusCheck,
				},
			});

			const statusData = response.data;
			return {
				status: true,
				statusData: statusData,
			};
		} catch (error) {
			console.error('Error in callStatusApi:', error);
			return {
				status: false,
				message: `Error in call status API: ${error.message}`,
				statusData: null,
			};
		}
	}

	// Function to accept transaction
	async authCaptureTransactionApi(reqId, cardDetails, order, credential) {
		const expDateClean = cardDetails.exp_date.replace(/\s+/g, '');
		const [month, yearSuffix] = expDateClean.split('/');
		const year = '20' + yearSuffix;
		const formattedExpDate = year + '-' + month.padStart(2, '0');

		try {
			const body = {
				createTransactionRequest: {
					merchantAuthentication: {
						name: credential.YOUR_API_LOGIN_ID, // Using credential parameter
						transactionKey: credential.YOUR_TRANSACTION_KEY, // Using credential parameter
					},
					transactionRequest: {
						transactionType: 'authCaptureTransaction',
						amount: order.amount / 100,
						payment: {
							creditCard: {
								cardNumber: cardDetails.card_number, // Fixed: was 'expDateClean'
								expirationDate: formattedExpDate, // Fixed: was 'year-month'
							},
						},
					},
				},
			};

			const response = await axios.post(credential['API Endpoint'], body, {
				// Using credential parameter
				headers: { 'Content-Type': 'application/json' },
				metadata: {
					reqId,
					order,
					name: AcqName.netauthorize,
					type: Type.seamless, // Changed from nonseamless to seamless
					steps: Steps.processTransaction,
					evaluateResponse: (responseData) => {
						const isSuccess = responseData?.transactionResponse?.transId;
						return {
							customStatusCode: isSuccess ? StepStatus.SUCCESS : StepStatus.FAIL,
						};
					},
				},
			});

			const data = response.data;
			return { status: true, statusData: data };
		} catch (error) {
			console.error('Error in acceptTransactionApi:', error);
			return { status: false, message: error.message, statusData: null };
		}
	}

	//function to process refund

	async callRefundApi(reqId, order, amount, paymentMethod, last4Digits) {
		try {
			const payload = {
				createTransactionRequest: {
					merchantAuthentication: {
						name: order.acquirer_info.YOUR_API_LOGIN_ID,
						transactionKey: order.acquirer_info.YOUR_TRANSACTION_KEY,
					},
					transactionRequest: {
						transactionType: 'refundTransaction',
						amount: amount,
						payment: {
							creditCard: {
								cardNumber: last4Digits,
								expirationDate: 'XXXX',
							},
						},
						refTransId: order.acquirer_transaction_id,
					},
				},
			};

			const response = await axios.post(order.acquirer_info['API Endpoint'], payload, {
				headers: { 'Content-Type': 'application/json' },
				metadata: {
					reqId,
					order,
					name: AcqName.netauthorize,
					type: Type.seamless, // Changed from nonseamless to seamless
					steps: Steps.refundOrder,
				},
			});

			const refundData = response.data;

			const responseCode = refundData?.transactionResponse?.responseCode;
			let refundStatus;

			switch (responseCode) {
				case '1':
					refundStatus = 'REFUNDED';
					break;
				case '4':
					refundStatus = 'REFUND_PENDING';
					break;
				default:
					refundStatus = 'REFUND_FAILED';
			}

			return {
				success: true,
				status_code: refundStatus,
				payment_ref: refundData?.transactionResponse?.refTransID || '',
				refundid: refundData?.transactionResponse?.refTransID || '',
				payment_id: order.trans_id,
				raw_response: refundData,
			};
		} catch (error) {
			console.error('Error in callRefundApi:', error);

			return {
				status: false,
				message: `Error in refund API: ${error.message}`,
				statusData: null,
			};
		}
	}

	// Add this method to the NetauthorizeNonSeamlessClient class

	async refund(reqId, order, acquirer_info, refundAmount) {
		try {
			order.acquirer_info = acquirer_info;
			// Validate inputs
			if (!order?._id || !refundAmount) {
				return {
					status: false,
					message: 'Invalid order or refund amount provided',
				};
			}

			const amount = convertRefundAmount(refundAmount, AcqName.netauthorize, Type.seamless);

			// Get order details
			const orderDetails = await Order.findOne(
				{ _id: order._id },
				{ payment_method_details: 1, acquirer_transaction_id: 1, amount: 1 }
			);

			if (!orderDetails) {
				return {
					status: false,
					message: 'Order not found',
				};
			}

			const { acquirer_transaction_id: transactionId, payment_method_details, amount: orderAmount } = orderDetails;

			if (!transactionId) {
				return {
					status: false,
					message: 'Transaction ID not found in order',
				};
			}

			// Check transaction status
			const statusResp = await this.callStatusApi(reqId, order, transactionId, acquirer_info);

			if (!statusResp.status) {
				return {
					status: false,
					message: 'Failed to check transaction status',
					raw_response: statusResp,
				};
			}

			const statusData = statusResp.statusData;
			const transactionStatus = statusData?.transaction?.transactionStatus;

			// Parse payment method details
			let paymentMethod;
			try {
				paymentMethod = payment_method_details;
			} catch (parseError) {
				console.error('Error parsing payment method details:', parseError);
				return {
					status: false,
					message: 'Invalid payment method details',
				};
			}

			// Extract last 4 digits of card number
			const last4Digits = paymentMethod?.card_details?.mask_card_number?.slice(-4) || '';

			if (!last4Digits) {
				return {
					status: false,
					message: 'Card number not found in payment details',
				};
			}

			// Process refund based on transaction status
			switch (transactionStatus) {
				case 'settledSuccessfully':
					return await this.callRefundApi(reqId, order, amount, paymentMethod, last4Digits);

				case 'capturedPendingSettlement':
					// For pending settlement, only allow full refund (void)
					if (orderAmount === refundAmount) {
						return await this.callVoidApi(reqId, order, amount, paymentMethod, last4Digits);
					} else {
						return {
							status: false,
							message: 'Only full refund allowed for pending settlement transactions',
						};
					}

				default:
					return {
						status: false,
						message: `Refund not allowed for transaction status: ${transactionStatus}`,
					};
			}
		} catch (error) {
			console.error('Error in processRefund:', error);

			return {
				status: false,
				message: `Refund processing failed: ${error.message}`,
			};
		}
	}

	// Add the void API method for pending settlement transactions
	// Replace the existing callVoidApi method in the NetauthorizeNonSeamlessClient class

	async callVoidApi(reqId, order, amount, paymentMethod, last4Digits) {
		try {
			const payload = {
				createTransactionRequest: {
					merchantAuthentication: {
						name: order.acquirer_info.YOUR_API_LOGIN_ID,
						transactionKey: order.acquirer_info.YOUR_TRANSACTION_KEY,
					},
					transactionRequest: {
						transactionType: 'voidTransaction',
						refTransId: order.acquirer_transaction_id,
					},
				},
			};

			const response = await axios.post(order.acquirer_info['API Endpoint'], payload, {
				// Fixed: using bracket notation
				headers: { 'Content-Type': 'application/json' },
				metadata: {
					reqId,
					order,
					name: AcqName.netauthorize,
					type: Type.seamless, // Changed from nonseamless to seamless
					steps: Steps.void,
				},
			});

			const voidData = response.data;

			const responseCode = voidData?.transactionResponse?.responseCode;
			let voidStatus;

			switch (responseCode) {
				case '1':
					voidStatus = 'REFUNDED';
					break;
				case '4':
					voidStatus = 'REFUND_PENDING';
					break;
				default:
					voidStatus = 'REFUND_FAILED';
			}
			return {
				success: true,
				status_code: voidStatus,
				payment_ref: voidData?.transactionResponse?.refTransID || voidData?.transactionResponse?.transId || '',
				refundid: voidData?.transactionResponse?.refTransID || voidData?.transactionResponse?.transId || '',
				payment_id: order.trans_id,
				raw_response: voidData,
			};
		} catch (error) {
			console.error('Error in callVoidApi:', error);

			return {
				status: false,
				message: `Error in void API: ${error.message}`,
				statusData: null,
			};
		}
	}
}

module.exports = { NetauthorizeSeamlessClient };
