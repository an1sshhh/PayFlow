// modules/payment/acquirers/netauthorize/nonseamless/index.js

const mongoose = require('mongoose');

const { encrypt_password } = require('../../../../../config.js'); // Import encryption password from config
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { buildGA4OrderContext } = require('../../../../../shared/utils/ga4OrderContext.js');
const { HttpStatus } = require('../../../../../types/enums/httpStatusCode.js');
const { StepStatus } = require('../../../../../types/stepStatus.js');
const { FAILURE_SOURCES, FAILURE_STEPS, toStatusFailureFields } = require('../../../failureClassifier.js');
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

class NetauthorizeNonSeamlessClient extends IAcquirerClient {
	// corresponds to createTransaction
	async createOrder(reqId, order, merchantInfo, credential) {
		const initial_status = order.status;

		return {
			success: true,
			statusCode: HttpStatus.OK,
			// Pass render_type and render_data directly from acquirerResponse
			render_type: viewTypes.RENDER,
			render_data: {
				view_name: merchantInfo.template || 'hostpage_curacao',

				order: {
					...buildGA4OrderContext(order),
					// Fields needed by curacao.js page logic:
					initial_status: initial_status,
				},
				merchant: {
					_id:
						merchantInfo._id instanceof mongoose.Types.ObjectId
							? merchantInfo._id.toString()
							: String(merchantInfo._id),
					name: merchantInfo.name,
					services: merchantInfo.services,
					logo: merchantInfo.logo,
					ga4Tags: merchantInfo.ga4Tags || [],
				},
				acquirer: credential,
				isNetauthorize: true,
				credential: credential,
				stepStatus: StepStatus.CAPTURE_CREATED,
				dec_key: encrypt_password, // Use the encryption password from config
			},
		};
	}

	// corresponds to processTransaction
	async processTransaction(order, merchantInfo, credential) {
		return { status: true };
	}

	//status check function
	async statusCheck(reqId, order, merchantInfo) {
		try {
			const txnResp = order?.callbackdata || {};
			const transactionId = await this._getTransactionId(reqId, order, txnResp);

			if (!transactionId) {
				return {
					status: false,
					status_code: 'ERROR',
					raw_response: txnResp,
					payment_gateway_response: { payment_details: {} },
					...toStatusFailureFields({
						source: FAILURE_SOURCES.OUR_END,
						code: 'TRANSACTION_ID_MISSING',
						message: 'Unable to resolve Authorize.Net transaction ID for status check',
						step: FAILURE_STEPS.PAYMENT_RESPONSE,
					}),
				};
			}

			const statusResp = await this.callStatusApi(reqId, order, transactionId);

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
			await this._updateOrderDetails(order, transactionId, sd);

			return this._processStatusResponse(order, transactionId, sd);
		} catch (err) {
			console.error('Error in statusCheck:', err);
			return {
				success: false,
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

	// Helper method to get transaction ID
	async _getTransactionId(reqId, order, txnResp) {
		if (txnResp.verifySupplier || order?.acquirer_transaction_id) {
			const od = await Order.findOne({ _id: order._id }, { acquirer_transaction_id: 1 });
			return od.acquirer_transaction_id;
		}
		if (txnResp.dataDescriptor && txnResp.dataValue) {
			const acceptResp = await this.acceptTransactionApi(reqId, order, txnResp);
			if (!acceptResp.status) {
				return null;
			}
			return acceptResp.statusData.transactionResponse.transId;
		}

		return null;
	}

	// Helper method to update order details
	async _updateOrderDetails(order, transactionId, statusData) {
		let formattedPaymentDetails = {
			type: 'CARD',
			card_details: {
				mask_card_number: statusData.transaction.payment.creditCard.cardNumber,
				card_type: 'CC',
				card_number: statusData.transaction.payment.creditCard.cardNumber,
			},
		};
		await Order.updateOne(
			{ _id: order._id },
			{
				acquirer_transaction_id: transactionId,
				payment_method_details: JSON.stringify(formattedPaymentDetails),
			}
		);
	}

	// Helper method to process status response
	_processStatusResponse(order, transactionId, statusData) {
		if (statusData.transaction?.transactionStatus && statusData.transaction.responseCode === 1) {
			let formattedPaymentDetails = {
				type: 'CARD',
				card_details: {
					mask_card_number: statusData.transaction.payment.creditCard.cardNumber,
					card_type: 'CC',
					card_number: statusData.transaction.payment.creditCard.cardNumber,
				},
			};
			return {
				success: true,
				data: {
					status: true,
					status_code: statusData.messages?.message[0].code || '',
					payment_ref: transactionId,
					acquirer_transaction_id: transactionId,
					payment_type: 'card',
					payment_id: order.trans_id,
					raw_response: statusData,
					message: statusData.messages?.message[0].text || '',
					payment_gateway_response: {
						payment_details: formattedPaymentDetails,
						authCode: statusData.transaction.authCode,
					},
				},
			};
		}

		const status = this._getFailureStatus(statusData);
		// Acquirer-wise failure classification (additive — status mapping above is
		// unchanged): only terminal failure response codes (2 = declined,
		// 3 = error) or an explicit API error result produce failure_* fields.
		// Pending / held-for-review states never do.
		let failureDetails = {};
		const respCode = statusData.transaction?.responseCode;
		if (NETAUTHORIZE_FAILURE_RESPONSE_CODES.includes(String(respCode))) {
			failureDetails = toStatusFailureFields(
				classifyNetauthorizeFailure(
					statusData.transaction.responseReasonCode ?? respCode,
					statusData.transaction.responseReasonDescription || statusData.messages?.message?.[0]?.text,
					FAILURE_STEPS.AUTHORIZATION
				)
			);
		} else if (respCode == null && statusData.messages?.resultCode === 'Error') {
			failureDetails = toStatusFailureFields({
				source: FAILURE_SOURCES.ACQUIRER,
				code: statusData.messages?.message?.[0]?.code || null,
				message: statusData.messages?.message?.[0]?.text || 'Authorize.Net status check returned an error',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
		return {
			success: false,
			data: { status: false, status_code: status, raw_response: statusData, ...failureDetails },
		};
	}

	// Helper method to determine failure status
	_getFailureStatus(statusData) {
		const respCode = statusData.transaction?.responseCode;
		if (!respCode) return statusData.messages?.message[0].code || '';
		if (respCode === 2) return 'DECLINED';
		if (respCode === 3) return 'ERROR';
		if (respCode === 4) return 'Held for Review';
		return 'PENDING';
	}

	/* Internal helpers */

	async callStatusApi(reqId, order, transactionId) {
		try {
			const payload = {
				getTransactionDetailsRequest: {
					merchantAuthentication: {
						name: order.acquirer_info.YOUR_API_LOGIN_ID,
						transactionKey: order.acquirer_info.YOUR_TRANSACTION_KEY,
					},
					transId: transactionId,
				},
			};

			const response = await axios.post(order.acquirer_info.API_URL, payload, {
				headers: { 'Content-Type': 'application/json' },
				metadata: {
					reqId: reqId,
					order,
					name: AcqName.netauthorize,
					type: Type.nonseamless,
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
	async acceptTransactionApi(reqId, order, txnResp) {
		try {
			const body = {
				createTransactionRequest: {
					merchantAuthentication: {
						name: order.acquirer_info.YOUR_API_LOGIN_ID,
						transactionKey: order.acquirer_info.YOUR_TRANSACTION_KEY,
					},
					transactionRequest: {
						transactionType: 'authCaptureTransaction',
						amount: order.amount / 100,
						payment: {
							opaqueData: {
								dataDescriptor: txnResp.dataDescriptor,
								dataValue: txnResp.dataValue,
							},
						},
						billTo: {
							firstName: order.customer_first_name || '',
							lastName: order.customer_last_name || '',
							address: order.callbackdata.billing_address || '',
							city: order.callbackdata.billing_city || '',
							state: order.callbackdata.billing_state || '',
							zip: order.callbackdata.billing_zip || '',
						},
					},
				},
			};

			const response = await axios.post(order.acquirer_info.API_URL, body, {
				headers: { 'Content-Type': 'application/json' },
				metadata: {
					order,
					name: AcqName.netauthorize,
					type: Type.nonseamless,
					steps: Steps.processTransaction,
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

			const response = await axios.post(order.acquirer_info.API_URL, payload, {
				headers: { 'Content-Type': 'application/json' },
				metadata: {
					reqId: reqId,
					order,
					name: AcqName.netauthorize,
					type: Type.nonseamless,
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
			// Validate inputs
			if (!order?._id || !refundAmount) {
				return {
					status: false,
					message: 'Invalid order or refund amount provided',
				};
			}
			const amount = (Number(refundAmount) / 100).toFixed(2).toString();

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
			const statusResp = await this.callStatusApi(reqId, order, transactionId);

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
				// Check if payment_method_details is already an object or a string
				if (typeof payment_method_details === 'string') {
					paymentMethod = JSON.parse(payment_method_details);
				} else if (typeof payment_method_details === 'object' && payment_method_details !== null) {
					paymentMethod = payment_method_details;
				} else {
					throw new Error('Invalid payment method details format');
				}
			} catch (parseError) {
				console.error('Error parsing payment method details:', parseError);
				return {
					status: false,
					message: 'Invalid payment method details',
				};
			}
			// Extract last 4 digits of card number
			const last4Digits = paymentMethod?.card_details?.card_number?.slice(-4) || '';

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
						return await this.callVoidApi(order, amount, paymentMethod, last4Digits);
					} else {
						return {
							status: false,
							message: 'Only full refund allowed for pending settlement transactions',
						};
					}

				default:
					return {
						status: false,
						error_code: HttpStatus.BAD_REQUEST,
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

	async callVoidApi(order, amount, paymentMethod, last4Digits) {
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

			const response = await axios.post(order.acquirer_info.API_URL, payload, {
				headers: { 'Content-Type': 'application/json' },
				metadata: {
					order,
					name: AcqName.netauthorize,
					type: Type.nonseamless,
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

module.exports = { NetauthorizeNonSeamlessClient };
