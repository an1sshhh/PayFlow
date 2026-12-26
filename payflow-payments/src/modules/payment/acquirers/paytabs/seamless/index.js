const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { HttpStatus } = require('../../../../../types/enums/httpStatusCode.js');
const { StepStatus } = require('../../../../../types/stepStatus.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

class PayTabsSeamlessClient extends IAcquirerClient {
	constructor() {
		super();
	}

	/**
	 * createOrder step for PayTabs seamless.
	 * Builds the payment request and calls PayTabs' /payment/request endpoint.
	 * @param {string} reqId - Request ID for tracking
	 * @param {object} order - The order document (MongoDB)
	 * @param {object} merchantInfo - Merchant details
	 * @param {object} credential - Contains { PROFILE_ID, SERVER_KEY, DOMAIN }
	 * @returns {Promise<object>} - { success, type, acquirer_transaction_id, action_url } or error object
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		// Extract from credential with correct property names matching seamless
		const { PROFILE_ID: profile_id, SERVER_KEY: server_key, DOMAIN: payTabsDomain } = credential;

		// Construct the full URL
		const payTabsURL = `https://${payTabsDomain}`;

		try {
			// PayTabs API endpoint for seamless payment
			const payTabsEndpoint = `${payTabsURL}/payment/request`;

			const cardDetails = order.payment_method_details.card_details;
			const expDateClean = cardDetails.exp_date.replace(/\s+/g, '');
			const [month, yearSuffix] = expDateClean.split('/');
			const year = '20' + yearSuffix;

			const additional_info = order.additional_info || {};

			// Prepare the payment request payload following PayTabs Own Form API
			const orderRequest = {
				profile_id: profile_id,
				tran_type: 'sale',
				tran_class: 'ecom',
				cart_id: order.trans_id,
				cart_currency: order.curr_code.toUpperCase(),
				cart_amount: Number(order.amount),
				cart_description: order.desc || 'Payment transaction',
				paypage_lang: 'en',
				customer_details: {
					name: additional_info.customer_details?.name || '',
					email: additional_info.customer_details?.email || order.customer_email || '',
					phone: additional_info.customer_details?.customer_mobile || order.customer_mobile || '',
					country: additional_info.customer_details?.country || order.customer_country || 'AE',
					state: additional_info.customer_details?.state || order.customer_state || 'Dubai',
					city: additional_info.customer_details?.city || order.customer_city || 'Dubai',
					street1: additional_info.customer_details?.street1 || order.customer_address || 'address street',
					zip: additional_info.customer_details?.zip || order.customer_zip || '12345',
					ip: order.ipAddress,
				},
				hide_shipping: true,
				callback: `${appUrl}/core/payment/response/${order._id}`,
				return: `${appUrl}/core/payment/response/${order._id}`,
				card_details: {
					pan: cardDetails.card_number,
					cvv: cardDetails.card_cvv,
					expiry_month: parseInt(month),
					expiry_year: parseInt(year),
				},
			};

			// Call PayTabs payment request endpoint
			const response = await axios.post(payTabsEndpoint, orderRequest, {
				headers: {
					'Content-Type': 'application/json',
					Authorization: server_key,
				},
				metadata: {
					reqId,
					order,
					name: AcqName.paytabs,
					type: Type.seamless,
					steps: Steps.createOrder,
					evaluateResponse: (responseData) => {
						const hasTransactionRef = responseData?.tran_ref;
						const hasRedirectUrl = responseData?.redirect_url;
						const isSuccessCode = responseData?.response_code === '100';

						if (!hasTransactionRef) {
							console.error('PayTabs seamless createOrder failed: tran_ref missing');
							return {
								customStatusCode: StepStatus.REQID_MISSING,
							};
						} else if (!isSuccessCode) {
							console.error('PayTabs seamless createOrder failed: response_code not 100');
							return {
								customStatusCode: StepStatus.TRANSACTION_FAILED,
							};
						} else {
							return {
								customStatusCode: StepStatus.SUCCESS,
							};
						}
					},
				},
			});

			const paytabsResponse = response.data;
			const { tran_ref, redirect_url, response_code, result } = paytabsResponse;

			if (!tran_ref) {
				return {
					success: false,
					status: false,
					message: 'PayTabs seamless payment failed: missing transaction reference.',
					acquirer_down: false,
					type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						message: result || 'PayTabs payment failed - missing transaction reference',
					},
				};
			}

			// Update order with PayTabs transaction reference
			await Order.updateOne(
				{ _id: order._id },
				{
					acquirer_transaction_id: tran_ref,
					temp_order_id: tran_ref,
				}
			);

			if (response_code === '100') {
				return {
					success: true,
					status: true,
					type: viewTypes.REDIRECT,
					acquirer_transaction_id: tran_ref,
					action_url: `${appUrl}/core/payment/response/${order._id}`,
				};
			} else {
				return {
					success: false,
					status: false,
					type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						message: result || 'PayTabs payment failed',
					},
				};
			}
		} catch (err) {
			console.error('Error in PayTabs seamless createOrder:', err);
			const message =
				err.response?.data?.result ||
				err.response?.data?.message ||
				err.message ||
				'Unknown error with PayTabs seamless';
			const acquirerDown = err.isAxiosError && !err.response;

			return {
				success: false,
				status: false,
				message,
				acquirer_down: acquirerDown,
				type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					message: err.response?.data?.result || 'PayTabs seamless payment failed',
				},
			};
		}
	}

	/**
	 * Checks payment status for a given PayTabs transaction.
	 * @param {string} reqId - Request ID for tracking
	 * @param {object} order - Should include acquirer_transaction_id
	 * @param {object} credential - Contains { profile_id, server_key, payTabsURL }
	 * @returns {Promise<object>} - { success, data } or { success: false, message }
	 */
	async statusCheck(reqId, order, credential) {
		const { SERVER_KEY: server_key, DOMAIN: payTabsDomain, PROFILE_ID: profile_id } = credential;
		const payTabsURL = `https://${payTabsDomain}`;
		const transactionRef = order.acquirer_transaction_id;

		try {
			const statusEndpoint = `${payTabsURL}/payment/query`;

			const statusRequest = {
				profile_id: profile_id,
				tran_ref: transactionRef,
			};

			const response = await axios.post(statusEndpoint, statusRequest, {
				headers: {
					Authorization: server_key,
					'Content-Type': 'application/json',
				},
				metadata: {
					reqId,
					order,
					name: AcqName.paytabs,
					type: Type.seamless,
					steps: Steps.statusCheck,
					evaluateResponse: (responseData) => {
						if (!responseData?.payment_result && !responseData?.tran_ref) {
							return {
								customStatusCode: StepStatus.STATUS_FAIL,
							};
						} else if (!responseData?.payment_result) {
							return {
								customStatusCode: StepStatus.STATUS_MISSING,
							};
						} else if (!responseData?.tran_ref) {
							return {
								customStatusCode: StepStatus.TRANSACTION_ID_MISSING,
							};
						} else {
							return {
								customStatusCode: StepStatus.STATUS_SUCCESS,
							};
						}
					},
				},
			});

			const responseData = response.data;

			if (!(responseData?.payment_result && responseData?.tran_ref)) {
				return {
					success: false,
					message: 'Status check failed: Missing payment result or transaction reference in response.',
					acquirer_down: false,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: 'PayTabs Status Check Failed: Invalid response.',
					},
				};
			}

			// Map PayTabs payment result to internal status codes
			const paymentResult = responseData.payment_result;
			let statusCode = 'PENDING';

			// PayTabs payment result mapping
			switch (paymentResult?.response_status) {
				case 'A': // Authorized/Approved
					statusCode = paymentResult.response_code === '100' ? 'CAPTURED' : 'AUTHORIZED';
					break;
				case 'H': // Hold (pending)
					statusCode = 'PENDING';
					break;
				case 'P': // Pending
					statusCode = 'PENDING';
					break;
				case 'V': // Voided
					statusCode = 'CANCELLED';
					break;
				case 'E': // Error
				case 'D': // Declined
				default:
					statusCode = 'FAILED';
					break;
			}

			const payload = {
				status_code: statusCode,
				acquirer_transaction_id: responseData.tran_ref,
				payment_ref: order._id,
				payment_id: responseData.payment_result?.transaction_id || responseData.tran_ref,
				message: responseData.payment_result?.response_message || 'PayTabs Transaction',
				raw_response: responseData,
				payment_type: responseData.payment_info?.card_type || '',
			};
			if (['V', 'E', 'D'].includes(paymentResult?.response_status)) {
				return {
					success: false,
					data: payload,
				};
			}
			return {
				success: true,
				data: payload,
			};
		} catch (err) {
			console.error('Error in PayTabs statusCheck:', err);
			const message = err.response?.data?.message || err.message || 'Unknown error during PayTabs status check';
			const acquirerDown = err.isAxiosError && !err.response;

			return {
				success: false,
				message,
				acquirer_down: acquirerDown,
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					action_url: '',
					form_fields: {},
					method: 'GET',
					errormsg: 'PayTabs Status Check Failed',
				},
			};
		}
	}

	/**
	 * Initiates a refund for a completed PayTabs transaction.
	 * @param {string} reqId - Request ID for tracking
	 * @param {object} order - Should include acquirer_transaction_id
	 * @param {object} credential - Contains { profile_id, server_key, payTabsURL }
	 * @param {number} refundAmount - Amount to refund (in main currency units)
	 * @returns {Promise<object>}
	 */
	async refund(reqId, order, credential, refundAmount) {
		refundAmount = convertRefundAmount(refundAmount, AcqName.paytabs, Type.seamless);
		try {
			const { SERVER_KEY: server_key, DOMAIN: payTabsDomain, PROFILE_ID: profile_id } = credential;
			const payTabsURL = `https://${payTabsDomain}`;
			const refundEndpoint = `${payTabsURL}/payment/request`;

			const refundRequest = {
				profile_id: profile_id,
				tran_type: 'refund',
				tran_class: 'ecom',
				cart_id: order.trans_id,
				cart_currency: (order.curr_code || 'AED').toUpperCase(),
				cart_amount: Number(refundAmount),
				cart_description: `Refund for order ${order.trans_id}`,
				tran_ref: order.acquirer_transaction_id,
			};

			const response = await axios.post(refundEndpoint, refundRequest, {
				headers: {
					Authorization: server_key,
					'Content-Type': 'application/json',
				},
				metadata: {
					reqId: reqId,
					order: order,
					name: AcqName.paytabs,
					type: Type.seamless,
					steps: Steps.refundOrder,
					evaluateResponse: (responseData) => {
						if (!responseData.tran_ref) {
							return { customStatusCode: StepStatus.REFUND_FAIL };
						}

						const paymentResult = responseData.payment_result;
						if (paymentResult?.response_status === 'A') {
							return { customStatusCode: StepStatus.REFUND_SUCCESS };
						} else if (paymentResult?.response_status === 'P' || paymentResult?.response_status === 'H') {
							return { customStatusCode: StepStatus.REFUND_PENDING };
						} else {
							return { customStatusCode: StepStatus.REFUND_FAIL };
						}
					},
				},
			});

			const responseData = response.data;

			// Determine refund status based on PayTabs response
			let refundStatus = '';
			const paymentResult = responseData.payment_result;

			if (!responseData.tran_ref) {
				refundStatus = 'REFUND_FAILED';
			} else if (paymentResult?.response_status === 'A') {
				if (paymentResult.response_code && paymentResult.response_code !== '') {
					refundStatus = 'REFUNDED';
				} else {
					refundStatus = 'REFUND_PENDING';
				}
			} else if (paymentResult?.response_status === 'P') {
				refundStatus = 'REFUND_PENDING';
			} else if (paymentResult?.response_status === 'H') {
				refundStatus = 'REFUND_PENDING';
			} else if (paymentResult?.response_status === 'D' || paymentResult?.response_status === 'E') {
				refundStatus = 'REFUND_FAILED';
			} else {
				refundStatus = 'REFUND_PENDING';
			}

			if (paymentResult?.response_status === 'D' || paymentResult?.response_status === 'E') {
				return {
					success: false,
					status_code: refundStatus,
					refundid: responseData.tran_ref,
					payment_ref: responseData.cart_id,
					payment_id: order.trans_id,
					raw_response: responseData,
					payment_gateway_response: {
						supplier_id: responseData.tran_ref || '',
						sub_supplier_id: '',
						created: new Date().toISOString(),
					},
					error_code: HttpStatus.NOT_ACCEPTABLE,
					message: paymentResult?.response_message || 'PayTabs refund failed',
				};
			}

			return {
				success: true,
				status_code: refundStatus,
				refundid: responseData.tran_ref,
				payment_ref: responseData.cart_id,
				payment_id: order.trans_id,
				raw_response: responseData,
				payment_gateway_response: {
					supplier_id: responseData.tran_ref || '',
					sub_supplier_id: '',
					created: new Date().toISOString(),
				},
			};
		} catch (e) {
			console.error('PayTabs refund error:', e);
			const errorMessage = e.response?.data?.message || e.message || 'PayTabs refund failed';

			return {
				success: false,
				message: errorMessage,
				error_code: e.response?.status || HttpStatus.BAD_GATEWAY,
				raw_response: e.response?.data || {},
			};
		}
	}
}

module.exports = { PayTabsSeamlessClient };
