const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { isValidStatusUpdate } = require('../../../../../shared/utils/common.js');
const { StepStatus } = require('../../../../../types/stepStatus.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

// UrbanLedger statuses that mean the payment was captured and then (fully or
// partially) refunded — reachable when a refund is done directly on the UL
// panel, bypassing PayFlow's own refund API, and the merchant/webhook later
// calls statusCheck. These are refund outcomes, not payment failures.
const UL_REFUND_STATUSES = ['Refunded', 'Partially Refunded'];

class UrbanledgerNonSeamlessClient extends IAcquirerClient {
	/**
	 * Creates a hosted‑page payment request with Urbanledger.
	 * @param {object} order – The order document (MongoDB).
	 * @param {object} merchantInfo – Merchant details (unused here, but kept for signature).
	 * @param {object} credential – Contains { mid, "terminal id", urbanledgerURL }.
	 * @returns {Promise<object>} – { success, render_details } or error object.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const { mid, ['terminal id']: terminalId, urbanledgerURL } = credential;

		try {
			const orderRequest = {
				amount: Number(order.amount),
				currency: (order.curr_code || '').toUpperCase(),
				order_id: order.trans_id,
				reference: '',
				customer_email: order.customer_email,
				customer_mobile: order.customer_mobile,
				customer_first_name: order.customer_first_name,
				customer_last_name: order.customer_last_name,
				capture: true,
				success_url: `${appUrl}/core/payment/response/${order._id}`,
				failure_url: `${appUrl}/core/payment/response/${order._id}`,
				expire_at: 60,
				return_type: 'URL',
				logo: order.additional_info?.ul_logo || '',
				page_title: order.additional_info?.ul_page_title || '',
				page_description: order.additional_info?.ul_page_description || '',
				support_email: order.additional_info?.ul_support_email || '',
				support_phone_number: order.additional_info?.ul_support_phone_number || '',
				term_and_conditions: order.additional_info?.ul_term_and_conditions || '',
				items: order.additional_info?.ul_items || [],
				metadata: { description: order.desc || '' },
			};

			const response = await axios.post(`${urbanledgerURL}payments/hosted-page`, orderRequest, {
				headers: {
					'Content-Type': 'application/json',
					mid,
					'terminal-id': terminalId,
				},
				metadata: {
					reqId,
					order,
					name: AcqName.urbanledger,
					type: Type.nonseamless,
					steps: Steps.createOrder,
					evaluateResponse: (responseData) => {
						const hasRequestId = responseData?.request_id;
						const hasLink = responseData?.link;
						if (!hasRequestId) {
							console.error('Urbanledger createOrder failed: request_id missing');
							return {
								customStatusCode: StepStatus.REQID_MISSING,
							};
						} else if (!hasLink) {
							console.error('Urbanledger createOrder failed: link missing');
							return {
								customStatusCode: StepStatus.LINK_MISSING,
							};
						} else {
							return {
								customStatusCode: StepStatus.SUCCESS,
							};
						}
					},
				},
			});
			const { request_id: requestId, link } = response.data;

			if (!requestId || !link) {
				return {
					success: false,
					message: 'Hosted page creation failed or link/request_id missing.',
					acquirer_down: false,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: 'Create Order Failed.',
					},
				};
			}

			await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: requestId, temp_order_id: requestId });

			return {
				success: true,
				orderCreated: true,
				acquirer_transaction_id: requestId,
				render_type: viewTypes.REDIRECT,
				actionUrl: link,
				render_data: {
					view_name: 'redirect',
					type: 'REDIRECT',
					action_url: link,
					data: { action_url: link },
				},
				acquirer_type: AcqName.urbanledger + '_' + Type.nonseamless,
			};
		} catch (err) {
			console.error('Error in Urbanledger createOrder:', err);
			const message = err.response?.data?.message || err.message || 'Unknown error with Urbanledger';
			const acquirerDown = Boolean(err.isAxiosError && !err.response);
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
					errormsg: 'Create Order Failed',
				},
			};
		}
	}

	/**
	 * Checks payment status for a given Urbanledger transaction.
	 * @param {object} order – Should include acquirer_transaction_id.
	 * @param {object} credential – Contains { mid, "terminal id", urbanledgerURL }.
	 * @returns {Promise<object>} – { success, data } or { success: false, message }.
	 */
	async statusCheck(reqId, order, credential) {
		const { ['terminal id']: terminalId, urbanledgerURL, mid } = credential;
		const requestId = order.acquirer_transaction_id;
		try {
			const url = `${urbanledgerURL}payments/${requestId}`;

			const { data: resp } = await axios.get(url, {
				headers: {
					'Content-Type': 'application/json',
					mid,
					'terminal-id': terminalId,
				},
				metadata: {
					reqId,
					order,
					name: AcqName.urbanledger,
					type: Type.nonseamless,
					steps: Steps.statusCheck,
					evaluateResponse: (responseData) => {
						if (!responseData?.status && !responseData?.transactionId) {
							//NOSONAR
							return {
								//NOSONAR
								customStatusCode: StepStatus.STATUS_FAIL,
							};
						} else if (!responseData?.status) {
							return {
								customStatusCode: StepStatus.STATUS_MISSING,
							};
						} else if (!responseData?.transactionId) {
							return {
								customStatusCode: StepStatus.TRANSACTION_ID_MISSING,
							};
						} else if (responseData.status === 'Declined') {
							return {
								customStatusCode: StepStatus.STATUS_DECLINED,
							};
						} else if (responseData.status === 'Captured') {
							//NOSONAR
							return {
								//NOSONAR
								customStatusCode: StepStatus.STATUS_SUCCESS, //NOSONAR
							};
						} else if (UL_REFUND_STATUSES.includes(responseData.status)) {
							// 'Refunded' / 'Partially Refunded' are legitimate outcomes (typically
							// a refund done directly on the UL panel, bypassing PayFlow's refund API)
							// — not a payment failure. Logging these as STATUS_FAIL misrepresented
							// a partial refund as a create-order failure in Kibana.
							return {
								customStatusCode: StepStatus.STATUS_REFUND_SUCCESS,
							};
						} else {
							//NOSONAR
							return {
								//NOSONAR
								customStatusCode: StepStatus.STATUS_FAIL,
							};
						}
					},
				},
			});


			if (!(resp?.status && resp?.transactionId)) {
				return {
					success: false,
					message: 'Status check failed: Missing status or transaction ID in response.',
					acquirer_down: false,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: 'Urbanledger Status Check Failed: Invalid response.',
					},
				};
			}

			if (resp.status === 'Declined') {
				const ulDeclineMsg = resp.message || 'Urbanledger NSL Transaction Declined';
				return {
					success: false,
					data: {
						status_code: resp.status,
						acquirer_transaction_id: order.acquirer_transaction_id,
						payment_ref: order._id,
						payment_type: resp.payment_details?.method || '',
						payment_id: resp.transactionId,
						message: ulDeclineMsg,
						raw_response: resp,
						failure_source: 'ACQUIRER',
						failure_code: resp.status,
						failure_message: ulDeclineMsg,
						failure_step: 'PAYMENT',
					},
				};
			} else if (resp.status === 'Captured') {
				// Store UL's payment transactionId (UL_...) so later lookups by it — e.g. the
				// webhook's temp_order_id search — resolve this order. Best-effort: a failed
				// write must not turn a captured payment into a failed status check.
				if (resp.transactionId !== order.temp_order_id) {
					try {
						await Order.updateOne({ _id: order._id }, { temp_order_id: resp.transactionId });
					} catch (updateErr) {
						console.error('Urbanledger statusCheck: failed to update temp_order_id:', updateErr);
					}
				}
				return {
					success: true,
					data: {
						status_code: resp.status,
						acquirer_transaction_id: order.acquirer_transaction_id,
						payment_ref: order._id,
						payment_type: resp.payment_details?.method || '',
						payment_id: resp.transactionId,
						message: 'Urbanledger NSL Successful Transaction',
						raw_response: resp,
					},
				};
			} else if (UL_REFUND_STATUSES.includes(resp.status)) {
				// Reachable when a refund is done directly on the UrbanLedger panel
				// (bypassing PayFlow's refund API) and the order/webhook status check
				// later polls UL directly. Map to the same app-level codes the
				// refund() and webhook() methods already produce ('REFUNDED' /
				// 'PARTIAL_REFUNDED') so the shared acquirer.status_mapping lookup in
				// checkPaymentStatus()/processPaymentResponse() resolves correctly —
				// and so this is never mistaken for a payment failure (no
				// failure_source/failure_code/failure_message are attached).
				const isFullyRefunded =
					resp.status === 'Refunded' ||
					!(typeof resp.refunded_amount === 'number' && typeof resp.capture_amount === 'number') ||
					resp.refunded_amount >= resp.capture_amount;
				const refundStatusCode = isFullyRefunded ? 'REFUNDED' : 'PARTIAL_REFUNDED';
				return {
					success: true,
					data: {
						status_code: refundStatusCode,
						acquirer_transaction_id: order.acquirer_transaction_id,
						payment_ref: order._id,
						payment_type: resp.payment_details?.method || '',
						payment_id: resp.transactionId,
						message: resp.message || `Urbanledger NSL Transaction ${resp.status}`,
						raw_response: resp,
						refunded_amount: resp.refunded_amount,
					},
				};
			} else {
				const ulStatusMsg = resp.message || `Urbanledger NSL Transaction ${resp.status}`;
				return {
					success: false,
					data: {
						status_code: resp.status,
						acquirer_transaction_id: order.acquirer_transaction_id,
						payment_ref: order._id,
						payment_type: resp.payment_details?.method || '',
						payment_id: resp.transactionId,
						message: ulStatusMsg,
						raw_response: resp,
						failure_source: 'ACQUIRER',
						failure_code: resp.status,
						failure_message: ulStatusMsg,
						failure_step: 'PAYMENT',
					},
				};
			}
		} catch (err) {
			console.error('Error in Urbanledger statusCheck:', err);
			const message = err.response?.data?.message || err.message || 'Unknown error during Urbanledger status check';
			const acquirerDown = err.isAxiosError && !err.response;

			return {
				success: false,
				message,
				acquirer_down: acquirerDown || true,
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					action_url: '',
					form_fields: {},
					method: 'GET',
					errormsg: 'Urbanledger Status Check Failed',
				},
			};
		}
	}

	/**
	 * Initiates a refund for a completed Urbanledger transaction.
	 * @param {object} order – Should include acquirer_transaction_id.
	 * @param {object} credential – Contains { mid, "terminal id", urbanledgerURL }.
	 * @param {number} refundAmount – Amount to refund (in main currency units).
	 * @returns {Promise<object>}
	 */

	async refund(reqId, order, credential, refundAmount) {
		try {
			const response = await axios.post(
				`${credential.urbanledgerURL}payments/${order.acquirer_transaction_id}/refunds`,
				{ amount: refundAmount / 100 },
				{
					headers: {
						'Content-Type': 'application/json',
						mid: credential.mid,
						'terminal-id': credential['terminal id'],
					},
					metadata: {
						reqId: reqId,
						order: order,
						name: AcqName.urbanledger,
						type: Type.nonseamless,
						steps: Steps.refundOrder,
						evaluateResponse: (responseData) => {
							if (!responseData.status) {
								//NOSONAR
								return {
									customStatusCode: StepStatus.REFUND_FAIL,
								};
							} else if (responseData.status === 'Refunded') {
								return {
									customStatusCode: StepStatus.REFUND_SUCCESS,
								};
							} else if (responseData.status === 'Refund Declined') {
								//NOSONAR
								return {
									//NOSONAR
									customStatusCode: StepStatus.REFUND_FAIL, //NOSONAR
								};
							} else {
								return {
									customStatusCode: StepStatus.REFUND_PENDING, //NOSONAR
								};
							}
						},
					},
				}
			);

			const resp = response.data;
			let refundflag = '';
			if (!resp.status) {
				refundflag = 'REFUND_FAILED';
			} else if (resp.status === 'Refunded') {
				refundflag = 'REFUNDED';
			} else if (resp.status === 'Refund Declined') {
				refundflag = 'REFUND_FAILED';
			} else if (resp.status === 'Partially Refunded') {
				refundflag = 'PARTIAL_REFUNDED';
			} else {
				refundflag = 'REFUND_PENDING';
			}

			let refundFailureDetails = {};
			if (refundflag === 'REFUND_FAILED') {
				refundFailureDetails = {
					failure_source: 'ACQUIRER',
					failure_code: resp.status || 'REFUND_FAILED',
					failure_message: resp.message || 'Refund declined by Urbanledger',
					failure_step: 'REFUND',
				};
			}

			return {
				success: true,
				status_code: refundflag,
				payment_ref: resp.reference,
				payment_id: order.trans_id,
				raw_response: resp,
				payment_gateway_response: {
					supplier_id: resp.order_id || '',
					sub_supplier_id: '',
					created: resp.completed || '',
				},
				...refundFailureDetails,
			};
		} catch (e) {
			console.log('--URBANLEDGER error :', e);
			const errorMessage = e.response?.data?.message || '';
			const acquirerDown = e.isAxiosError && !e.response;
			if (errorMessage) {
				return {
					success: false,
					message: errorMessage,
					failure_source: 'ACQUIRER',
					failure_code: String(e.response?.status || 'REFUND_FAILED'),
					failure_message: errorMessage,
					failure_step: 'REFUND',
				};
			}
			return {
				status: false,
				failure_source: 'OUR_END',
				failure_code: 'REFUND_EXCEPTION',
				failure_message: e.message || 'Unknown error during refund',
				failure_step: 'REFUND',
				acquirer_down: acquirerDown,
			};
		}
	}

	/**
	 * Handles incoming Urbanledger webhooks.
	 * @param {object} webhookData – The JSON payload from Urbanledger.
	 * @param {object} credential – Contains { mid, "terminal id", urbanledgerURL }.
	 * @returns {Promise<object>} – { success, message }.
	 */
	async webhook(webhookData) {
		let acquirerName = `${AcqName.urbanledger}_${Type.nonseamless}`;
		try {
			const event = webhookData?.event;
			const paymentEntity = webhookData?.data;

			if (!event || !paymentEntity) {
				console.error('Invalid Urbanledger webhook data received:', webhookData);
				return {
					status: false,
					message: 'Invalid webhook data received',
					error: 'Invalid webhook structure',
					raw_response: webhookData,
					acqName: acquirerName,
				};
			}

			// `status_code === null` means "event not recognized" — do NOT touch
			// order.status for these. Previously the default branch forced 'FAIL',
			// which meant ANY unhandled/unlisted event (e.g. 'refund.partial_refunded'
			// before it was added below) would blindly overwrite a CAPTURED order to
			// FAIL. FAIL outranks CAPTURED in STATUS_PRIORITY (rank 7 vs 5), so the
			// isValidStatusUpdate rank guard alone does not catch this class of bug —
			// only an explicit acquirer-confirmed failure event should ever produce 'FAIL'.
			let status_code = null;
			switch (event) {
				case 'payment.captured':
					status_code = 'CAPTURED';
					break;
				case 'payment.authorized':
					status_code = 'AUTHORIZED';
					break;
				case 'payment.failed':
					status_code = 'FAIL';
					break;
				case 'refund.created':
				case 'refund.processed':
				case 'refund.refunded':
				case 'refund.partial_refunded':
				case 'refund.full_refunded':
					if (paymentEntity.refunded_amount && paymentEntity.refunded_amount < paymentEntity.amount) {
						status_code = 'PARTIAL_REFUNDED';
					} else {
						status_code = 'REFUNDED';
					}
					break;
				case 'refund.pending':
					status_code = 'REFUND_PENDING';
					break;
				case 'refund.failed':
				case 'refund.declined':
					status_code = 'REFUND_FAILED';
					break;
				case 'payment.pending':
					status_code = 'PENDING';
					break;
				default:
					console.warn(`Urbanledger NSL webhook: unrecognized event "${event}" — order status left unchanged.`);
					status_code = null;
			}

			// Try to find order using all possible identifiers in one query
			let order = null;

			// Build search conditions array
			const searchConditions = [];

			// Add merchant_order_id condition (maps to trans_id)
			if (paymentEntity.merchant_order_id) {
				searchConditions.push({ trans_id: paymentEntity.merchant_order_id });
			}

			// Add order_id conditions
			if (paymentEntity.order_id) {
				searchConditions.push(
					{ acquirer_transaction_id: paymentEntity.order_id },
					{ temp_order_id: paymentEntity.order_id }
				);
			}

			// Add transactionId conditions
			if (paymentEntity.transactionId) {
				searchConditions.push(
					{ acquirer_transaction_id: paymentEntity.transactionId },
					{ temp_order_id: paymentEntity.transactionId }
				);
			}

			// Only execute query if we have search conditions. Read the current
			// order first so we can guard the status write with isValidStatusUpdate —
			// a webhook must never move status backward (e.g. REFUNDED -> AUTHORIZED)
			// for a recognized-but-lower-rank event (see STATUS_PRIORITY in
			// shared/utils/common.js). Unrecognized events (status_code === null)
			// never touch order.status at all.
			if (searchConditions.length > 0) {
				const existingOrder = await Order.findOne({ $or: searchConditions }).lean();
				if (existingOrder) {
					const updateFields = {};
					if (status_code !== null && isValidStatusUpdate(existingOrder.status, status_code)) {
						updateFields.status = status_code;
					} else if (status_code !== null) {
						console.warn(
							`Urbanledger NSL webhook: blocked backward status transition for order ${existingOrder._id}: ${existingOrder.status} -> ${status_code}`
						);
					}
					if (Object.keys(updateFields).length > 0) {
						order = await Order.findOneAndUpdate(
							{ _id: existingOrder._id },
							{ $set: updateFields },
							{ new: true, lean: true }
						);
					} else {
						order = existingOrder;
					}
				}
			}

			if (!order) {
				return {
					status: false,
					message: 'Order not found for webhook update',
					status_code,
					amount: paymentEntity.amount || '',
					transaction_id: '',
					pay_id: paymentEntity.transactionId || paymentEntity.order_id || '',
					req_body: webhookData,
					acqName: acquirerName,
				};
			}

			let webhookFailureDetails = {};
			if (status_code === 'FAIL' && order.status === 'FAIL') {
				const whFailMsg = paymentEntity.message || 'Payment failed';
				webhookFailureDetails = {
					failure_source: 'ACQUIRER',
					failure_code: paymentEntity.status || 'payment.failed',
					failure_message: whFailMsg,
					failure_step: 'PAYMENT',
				};
			}

			return {
				status: true,
				order,
				status_code: status_code === null ? order.status : status_code,
				amount: paymentEntity.amount || '',
				transaction_id: order?.trans_id || '',
				pay_id: paymentEntity.transactionId || paymentEntity.order_id || '',
				req_body: webhookData,
				acqName: acquirerName,
				...webhookFailureDetails,
			};
		} catch (error) {
			console.error('Error in Urbanledger webhook response:', error);
			return {
				status: false,
				message: 'Error processing Urbanledger webhook',
				error: error.message || 'Unknown error',
				raw_response: webhookData,
				acqName: acquirerName,
			};
		}
	}
}

module.exports = { UrbanledgerNonSeamlessClient };
