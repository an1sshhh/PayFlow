const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { FAILURE_SOURCES, FAILURE_STEPS, normalizeFailure, toStatusFailureFields } = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

// MyFatoorah terminal failure states: per-transaction TransactionStatus 'Failed',
// invoice-level InvoiceStatus 'Failed' / 'Expired' (Paid/Pending are not failures).
const MYFATOORAH_FAILURE_TRANSACTION_STATUSES = ['Failed'];
const MYFATOORAH_FAILURE_INVOICE_STATUSES = ['Failed', 'Expired'];

/**
 * Builds the partial failure input (source/code/message/step) for a failed or
 * expired MyFatoorah payment. MyFatoorah `ErrorCode` values are proprietary
 * (non-ISO), so the explicit `Error` message is always passed. Expired invoices
 * (customer never completed the payment session) map to USER; genuine gateway
 * declines map to ACQUIRER. Step is '3DS' when the error is
 * authentication-related, otherwise the caller-supplied default.
 * @param {object} transaction - MyFatoorah transaction-level fields ({ Error, ErrorCode })
 * @param {string|null} invoiceStatus - MyFatoorah `InvoiceStatus` (Paid/Pending/Failed/Expired)
 * @param {string} defaultStep - Step to use when the failure is not 3DS-related
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyMyfatoorahFailure(transaction = {}, invoiceStatus, defaultStep) {
	const code = transaction.ErrorCode || null;
	const isExpired = invoiceStatus === 'Expired';
	const message =
		transaction.Error ||
		(isExpired ? 'Myfatoorah invoice expired before the payment was completed' : 'Myfatoorah payment failed');
	const is3dsFailure = /3-?d(s|\s?secure)|authenticat/i.test(transaction.Error || '');
	return {
		source: isExpired ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
		code,
		message,
		step: is3dsFailure ? FAILURE_STEPS.THREE_DS : defaultStep,
	};
}

class MyfatoorahSeamlessClient extends IAcquirerClient {

	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			const currency = order.curr_code.toUpperCase();
			const currencies_Exchange_list = await axios.post(
				`${credential.API_URL}v2/InitiatePayment`,
				{
					InvoiceAmount: order.amount,
					CurrencyIso: currency,
				},
				{
					headers: {
						'content-type': 'application/json',
						Authorization: `Bearer ${credential.API_KEY}`,
					},
					metadata: {
						reqId: reqId,
						order: order,
						name: AcqName.myfatoorah,
						type: Type.seamless,
						steps: Steps.createOrder,
					},
				}
			);
			const paymentMethods = currencies_Exchange_list.data.Data.PaymentMethods;
			const method = paymentMethods.find((m) => m.CurrencyIso === currency);
			let exchange_rate;

			if (!method) {
				exchange_rate = 1; //NOSONAR
			} else {
				const invoiceAmt = Number(order.amount);
				const totalAmt = Number(method.TotalAmount);
				exchange_rate = invoiceAmt > 0 ? totalAmt / invoiceAmt : 1; //NOSONAR
			}
			let auto_capture = true;
			if (order.payment_method && order.payment_method == 'manual') {
				auto_capture = false;
			}

			const execute_payment = await axios.post(
				`${credential.API_URL}/v2/ExecutePayment`,
				{
					PaymentMethodId: credential.PAYMENT_METHOD_ID,
					CustomerReference: order.trans_id,
					CustomerName: order.customer_first_name + ' ' + order.customer_last_name,
					InvoiceValue: Number(order.amount) * 100,
					CallBackUrl: appUrl + '/core/payment/response/' + order._id,
					ErrorUrl: appUrl + '/core/payment/response/' + order._id,
					Language: 'EN',
					ProcessingDetails: {
						AutoCapture: auto_capture,
					},
				},
				{
					headers: {
						'content-type': 'application/json',
						Authorization: `Bearer ${credential.API_KEY}`,
					},
					metadata: {
						reqId: reqId,
						order: order,
						name: AcqName.myfatoorah,
						type: Type.seamless,
						steps: Steps.createOrder,
					},
				}
			);

			const payment_intent = await axios.post(
				execute_payment.data.Data.PaymentURL,
				{
					PaymentType: 'card',
					SaveToken: false,
					Card: {
						Number: order.payment_method_details.card_details.card_number,
						ExpiryMonth: order.payment_method_details.card_details.exp_date.split('/')[0].trim(),
						ExpiryYear: order.payment_method_details.card_details.exp_date.split('/')[1].trim(),
						SecurityCode: order.payment_method_details.card_details.card_cvv,
						HolderName: order.payment_method_details.card_details.card_holder_name || '',
					},
					Bypass3DS: false,
				},
				{
					headers: {
						'content-type': 'application/json',
						Authorization: `Bearer ${credential.API_KEY}`,
					},
					metadata: {
						reqId: reqId,
						order: order,
						name: AcqName.myfatoorah,
						type: Type.seamless,
						steps: Steps.createOrder,
					},
				}
			);

			return {
				status: true,
				type: viewTypes.REDIRECT,
				acquirer_transaction_id: payment_intent.data?.Data?.PaymentId,
				action_url: payment_intent.data?.Data?.PaymentURL,
				form: {
					_id: order._id,
				},
			};
		} catch (error) {
			// Persist failure classification: a genuine MyFatoorah gateway decline
			// (transaction-level Error/ErrorCode on the error body) is ACQUIRER;
			// validation/network/exception errors are OUR_END.
			const errData = error.response?.data;
			const mfError = errData?.Data?.Error || null;
			const mfErrorCode = errData?.Data?.ErrorCode || null;
			const failureInput =
				mfError || mfErrorCode
					? classifyMyfatoorahFailure(
							{ Error: mfError, ErrorCode: mfErrorCode },
							errData?.Data?.InvoiceStatus,
							FAILURE_STEPS.CREATE_ORDER
						)
					: {
							source: FAILURE_SOURCES.OUR_END,
							code: String(error.response?.status || 'CREATE_ORDER_EXCEPTION'),
							message: errData?.Message || errData?.message || error.message || 'Myfatoorah payment failed',
							step: FAILURE_STEPS.CREATE_ORDER,
						};
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							...failureInput,
							raw: errData
								? {
										ErrorCode: mfErrorCode,
										Error: mfError,
										Message: errData?.Message || errData?.message || null,
									}
								: null,
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist Myfatoorah createOrder failure_reason to DB:', _dbErr);
			}

			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					message: error.response?.data?.message || 'Myfatoorah payment failed',
				},
				...toStatusFailureFields(failureInput),
			};
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			const payment_status = await axios.post(
				`${credential.API_URL}v2/GetPaymentStatus`,
				{
					Key: order.acquirer_transaction_id,
					KeyType: 'PaymentId',
				},
				{
					headers: {
						'content-type': 'application/json',
						Authorization: `Bearer ${credential.API_KEY}`,
					},
					metadata: {
						reqId: reqId,
						order: order,
						name: AcqName.myfatoorah,
						type: Type.seamless,
						steps: Steps.statusCheck,
					},
				}
			);

			const invoice_status = payment_status.data.Data.InvoiceStatus;
			const transaction_data = payment_status.data.Data.InvoiceTransactions;
			const last_transaction = transaction_data[transaction_data.length - 1];

			// Acquirer-wise failure classification: only for terminal failure states
			// (transaction Failed, or invoice Failed/Expired). Pending/success states
			// never produce failure_* fields.
			let failureDetails = {};
			if (
				MYFATOORAH_FAILURE_TRANSACTION_STATUSES.includes(last_transaction.TransactionStatus) ||
				MYFATOORAH_FAILURE_INVOICE_STATUSES.includes(invoice_status)
			) {
				failureDetails = toStatusFailureFields(
					classifyMyfatoorahFailure(last_transaction, invoice_status, FAILURE_STEPS.AUTHORIZATION)
				);
			}

			return {
				success: true,
				data: {
					status_code: last_transaction.TransactionStatus,
					payment_ref: order._id,
					payment_type: order.payment_method_details,
					payment_id: last_transaction.PaymentId,
					message: '',
					acquirer_transaction_id: order.acquirer_transaction_id,
					raw_response: payment_status.data,
					...failureDetails,
				},
			};
		} catch (error) {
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

	async refund(reqId, order, credential, refundAmount) {
		try {
			const response = await axios.post(
				`${credential.API_URL}v2/MakeRefund`,
				{
					Key: order.acquirer_transaction_id,
					KeyType: 'PaymentId',
					Amount: refundAmount,
					Comment: 'Refund',
				},
				{
					headers: {
						'content-type': 'application/json',
						Authorization: `Bearer ${credential.API_KEY}`,
					},
					metadata: {
						reqId: reqId,
						order: order,
						name: AcqName.myfatoorah,
						type: Type.seamless,
						steps: Steps.refundOrder,
					},
				}
			);
			const resp = response.data;
			return {
				success: true,
				status: true,
				status_code: 'REFUND_PENDING',
				payment_ref: resp.Data.RefundId,
				payment_id: order.trans_id,
				raw_response: response.data,
				payment_gateway_response: {
					supplier_id: resp.order_id || '',
					sub_supplier_id: '',
					created: resp.completed || '',
				},
			};
		} catch (e) {
			const error_message = e.response ? (e.response.data ? e.response.data.message || '' : '') : ''; //NOSONAR
			if (error_message) {
				return {
					status: false,
					message: error_message,
				};
			}
			return {
				status: false,
			};
		}
	}
}

module.exports = { MyfatoorahSeamlessClient };
