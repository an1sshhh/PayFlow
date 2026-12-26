const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const Refund = require('../../../../../database/models/refundModel.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { isValidStatusUpdate } = require('../../../../../shared/utils/common.js');
const { StepStatus } = require('../../../../../types/stepStatus.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

// UrbanLedger statuses that mean the payment was captured and then (fully or
// partially) refunded — reachable when a refund is done directly on the UL
// panel, bypassing PayFlow's own refund API, and the merchant/webhook later
// calls statusCheck. These are refund outcomes, not payment failures, and
// must NEVER fall into the catch-all `else` branch below, which calls
// voidPayment() — voiding an already-refunded transaction.
const UL_REFUND_STATUSES = ['Refunded', 'Partially Refunded'];

class UrbanledgerSeamlessClient extends IAcquirerClient {
	// /**
	//  * Initial “createOrder” step for Urbanledger seamless.
	//  * Returns a HOST_FORM payload carrying the order object.
	//  */

	/**
	 * createOrder step for Urbanledger seamless.
	 * Builds the payment request and calls Urbanledger’s /payments/seamless endpoint.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			const cardDetails = order.payment_method_details.card_details;
			const expDateClean = cardDetails.exp_date.replace(/\s+/g, '');
			const [month, yearSuffix] = expDateClean.split('/');
			const year = '20' + yearSuffix;

			const orderRequest = {
				amount: Number(order.amount) / 100, // Convert to base unit
				currency: order.curr_code.toUpperCase(),
				order_id: order.trans_id,
				reference: '',
				customer_email: order.customer_email,
				customer_mobile: order.customer_mobile,
				customer_first_name: order.customer_first_name,
				customer_last_name: order.customer_last_name,
				success_url: `${appUrl}/core/payment/response/${order._id}`,
				failure_url: `${appUrl}/core/payment/response/${order._id}`,
				expire_at: 60,
				return_type: credential.request_type,
				logo: '',
				card: {
					number: cardDetails.card_number,
					expiry_month: month,
					expiry_year: year,
					cvc: cardDetails.card_cvv,
					card_holder_name: cardDetails.card_holder_name || order.customer_first_name + ' ' + order.customer_last_name,
				},
				metadata: {
					description: order.desc,
				},
			};

			if (order.payment_method === 'manual') {
				orderRequest.capture = false;
			}

			// Call Urbanledger’s seamless endpoint
			const response = await axios.post(`${credential.urbanledgerURL}payments/seamless`, orderRequest, {
				headers: {
					'Content-Type': 'application/json',
					mid: credential.mid,
					'terminal-id': credential['terminal id'],
				},
				metadata: {
					reqId: reqId,
					order: order,
					name: AcqName.urbanledger,
					type: Type.seamless,
					steps: Steps.createOrder,
					evaluateResponse: (responseData) => {
						const isSuccess = responseData;
						return {
							customStatusCode: isSuccess ? StepStatus.SUCCESS : StepStatus.FAIL,
						};
					},
				},
			});

			const urbanledgerResponse = response.data;

			return {
				success: true,
				type: viewTypes.REDIRECT,
				acquirer_transaction_id: urbanledgerResponse.transactionId,
				action_url: urbanledgerResponse.redirect_url || `${appUrl}/core/payment/response/${order._id}`,
			};
		} catch (e) {
			console.log('--URBANLEDGER SL error :', e);
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					message: e.response?.data?.message || 'Urbanledger payment failed',
				},
			};
		}
	}

	/**
	 * Checks Urbanledger payment status by querying /payments/{transactionId}.
	 */
	async statusCheck(reqId, order, credential) {
		try {
			const url = `${credential.urbanledgerURL}payments/${order.acquirer_transaction_id}`;
			const response = await axios.get(url, {
				headers: {
					'Content-Type': 'application/json',
					mid: credential.mid,
					'terminal-id': credential['terminal id'],
				},
				metadata: {
					reqId: reqId,
					order: order,
					name: AcqName.urbanledger,
					type: Type.seamless,
					steps: Steps.statusCheck,
					evaluateResponse: (responseData) => {
						if (responseData.status === 'Declined') {
							return {
								customStatusCode: StepStatus.STATUS_FAIL,
							};
						} else if (UL_REFUND_STATUSES.includes(responseData.status)) {
							// 'Refunded' / 'Partially Refunded' are legitimate refund outcomes
							// (typically a refund done directly on the UL panel), not a payment
							// failure — do not log this as STATUS_SUCCESS/STATUS_FAIL.
							return {
								customStatusCode: StepStatus.STATUS_REFUND_SUCCESS,
							};
						}
						return {
							customStatusCode: StepStatus.STATUS_SUCCESS,
						};
					},
				},
			});

			const urbanledgerResponse = response.data;

			// The caller (checkPaymentStatus) sets refundCheck when a refund record exists
			// for this transaction: settle its REFUND_PENDING records against the amount
			// UrbanLedger has actually refunded, so they don't stay pending after the
			// order moves to PARTIAL_REFUNDED / REFUNDED (VP-3809).
			if (order.refundCheck) {
				await this.fetchAndUpdateRefunds(order, urbanledgerResponse.refunded_amount);
			}

			// If Urbanledger returns status = "Authorized" and settlement = "SETTLEMENT_PENDING", capture the payment
			if (urbanledgerResponse.status === 'Authorized' && urbanledgerResponse.settlement === 'SETTLEMENT_PENDING') {
				const captureResponse = await this.makeChargeRequest(reqId, order, urbanledgerResponse.reference);
				if (captureResponse.success) {
					return {
						success: true,
						data: {
							status_code: captureResponse.status_code,
							message: captureResponse.message || urbanledgerResponse.message || 'Payment captured successfully',
							acquirer_transaction_id: order.acquirer_transaction_id,
							payment_ref: order._id,
							payment_type: urbanledgerResponse.payment_details?.method || '',
							payment_id: order.trans_id,
							raw_response: captureResponse.raw_response || urbanledgerResponse,
						},
					};
				} else {
					return {
						success: false,
						data: {
							status_code: 'CAPTURE_FAILED',
							message: captureResponse.message || 'Payment capture failed',
							acquirer_transaction_id: order.acquirer_transaction_id,
							payment_ref: order._id,
							payment_type: urbanledgerResponse.payment_details?.method || '',
							payment_id: order.trans_id,
							raw_response: captureResponse.raw_response || urbanledgerResponse,
						},
					};
				}
			} else if (urbanledgerResponse.status === 'Declined' || urbanledgerResponse.status === 'Card Declined') {
				return {
					success: false,
					data: {
						status_code: urbanledgerResponse.status,
						message: urbanledgerResponse.message || 'Payment declined',
						acquirer_transaction_id: order.acquirer_transaction_id,
						payment_ref: order._id,
						payment_type: urbanledgerResponse.payment_details?.method || '',
						payment_id: order.trans_id,
						raw_response: urbanledgerResponse,
					},
				};
			} else if (urbanledgerResponse.status === 'Captured') {
				return {
					success: true,
					data: {
						status_code: urbanledgerResponse.status,
						message: urbanledgerResponse.message || 'Payment captured successfully',
						acquirer_transaction_id: order.acquirer_transaction_id,
						payment_ref: order._id,
						payment_type: urbanledgerResponse.payment_details?.method || '',
						payment_id: order.trans_id,
						raw_response: urbanledgerResponse,
					},
				};
			} else if (UL_REFUND_STATUSES.includes(urbanledgerResponse.status)) {
				// Reachable when a refund is done directly on the UrbanLedger panel
				// (bypassing PayFlow's refund API) and the order/webhook status check
				// later polls UL directly. This must be handled BEFORE the catch-all
				// `else` below — that branch calls voidPayment(), which would attempt
				// to void a transaction that has already been refunded.
				//
				// Map to the same app-level codes refund() and webhook() already
				// produce ('REFUNDED' / 'PARTIAL_REFUNDED') so the shared
				// acquirer.status_mapping lookup in checkPaymentStatus()/
				// processPaymentResponse() resolves correctly.
				const isFullyRefunded =
					urbanledgerResponse.status === 'Refunded' ||
					!(
						typeof urbanledgerResponse.refunded_amount === 'number' &&
						typeof urbanledgerResponse.capture_amount === 'number'
					) ||
					urbanledgerResponse.refunded_amount >= urbanledgerResponse.capture_amount;
				const refundStatusCode = isFullyRefunded ? 'REFUNDED' : 'PARTIAL_REFUNDED';
				return {
					success: true,
					data: {
						status_code: refundStatusCode,
						message: urbanledgerResponse.message || `Urbanledger SL Transaction ${urbanledgerResponse.status}`,
						acquirer_transaction_id: order.acquirer_transaction_id,
						payment_ref: order._id,
						payment_type: urbanledgerResponse.payment_details?.method || '',
						payment_id: order.trans_id,
						raw_response: urbanledgerResponse,
						refunded_amount: urbanledgerResponse.refunded_amount,
					},
				};
			} else {
				const voidResponse = await this.voidPayment(reqId, order, urbanledgerResponse.reference);

				return {
					success: true,
					data: {
						status_code: voidResponse.success ? voidResponse.status_code : urbanledgerResponse.status,
						message: voidResponse.message || urbanledgerResponse.message || 'Payment voided',
						acquirer_transaction_id: urbanledgerResponse.transactionId || order.acquirer_transaction_id,
						payment_ref: order._id,
						payment_type: urbanledgerResponse.payment_details?.method || '',
						payment_id: order.trans_id,
						raw_response: voidResponse.raw_response || urbanledgerResponse,
					},
				};
			}
		} catch (e) {
			console.log('--URBANLEDGER statusCheck error :', e);
			return {
				success: false,
				data: {
					status_code: 'STATUS_CHECK_ERROR',
					message: e.response?.data?.message || 'Status check failed',
					acquirer_transaction_id: order.acquirer_transaction_id,
					payment_ref: order._id,
					payment_type: urbanledgerResponse.payment_details?.method || '',
					payment_id: order.trans_id,
					raw_response: e.response?.data || { error: e.message },
				},
			};
		}
	}

	/**
	 *
	 * UrbanLedger gives no per-refund id (the refund API answers `reference: ""` and
	 * the payment/webhook carry only the running `refunded_amount`), so records are
	 * matched by amount: oldest pending first, each settled only when the confirmed
	 * total covers it. The first one not covered stops the walk, so a later, smaller
	 * refund is never settled in place of an earlier one.
	 *
	 * Each record is moved with a conditional update (`status: 'REFUND_PENDING'`) and
	 * `orders.refunded_amount` is incremented only when that update changed the record,
	 * so repeated status checks never count a refund twice. Never throws.
	 *
	 * @param {object} order - The order (`trans_id`, `_id`, `amount` in minor units).
	 * @param {number} refundedAmount - UrbanLedger `refunded_amount`, in major units (e.g. 31.48).
	 * @returns {Promise<{success: boolean, refunds: object[], error?: string}>} the refund records as they now stand
	 */
	async fetchAndUpdateRefunds(order, refundedAmount) {
		try {
			if (!order?.trans_id || !Number.isFinite(refundedAmount) || refundedAmount < 0) {
				return { success: false, refunds: [], error: 'Missing order or refunded_amount' };
			}

			// Same major → minor conversion as refund() / createOrder() in this client.
			const confirmedTotal = Math.round(refundedAmount * 100);
			const orderAmount = Number(order.amount) || 0;

			const refunds = await Refund.find({ trans_id: order.trans_id }).sort({ createdAt: 1 }).lean();

			let settledTotal = refunds
				.filter((refund) => ['REFUNDED', 'PARTIAL_REFUNDED'].includes(refund.status))
				.reduce((sum, refund) => sum + (Number(refund.amount) || 0), 0);

			let coverageEnded = false;
			const updatedRefunds = [];
			for (const refund of refunds) {
				if (refund.status !== 'REFUND_PENDING' || coverageEnded) {
					updatedRefunds.push(refund);
					continue;
				}

				const refundAmount = Number(refund.amount) || 0;
				const newSettledTotal = settledTotal + refundAmount;
				if (newSettledTotal > confirmedTotal) {
					// Not (yet) confirmed by UrbanLedger: stays REFUND_PENDING.
					coverageEnded = true;
					updatedRefunds.push(refund);
					continue;
				}

				const status = newSettledTotal >= orderAmount ? 'REFUNDED' : 'PARTIAL_REFUNDED';
				const remainingAmount = Math.max(orderAmount - newSettledTotal, 0);

				const update = await Refund.updateOne(
					{ _id: refund._id, status: 'REFUND_PENDING' },
					{ $set: { status, remaining_amnt: remainingAmount } }
				);
				if (update?.modifiedCount > 0) {
					await Order.updateOne({ _id: order._id }, { $inc: { refunded_amount: refundAmount } });
				}

				settledTotal = newSettledTotal;
				updatedRefunds.push({ ...refund, status, remaining_amnt: remainingAmount });
			}

			return { success: true, refunds: updatedRefunds };
		} catch (error) {
			console.error('Error in fetchAndUpdateRefunds (Urbanledger SL):', error?.message);
			return { success: false, refunds: [], error: error?.message || 'Error processing refund update' };
		}
	}

	/**
	 * Initiates a refund on Urbanledger: POST /payments/{transactionId}/refunds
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
						type: Type.seamless,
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
									customStatusCode: StepStatus.REFUND_PENDING,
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
			};
		} catch (e) {
			console.log('--URBANLEDGER error :', e);
			const errorMessage = e.response?.data?.message || '';
			if (errorMessage) {
				return { status: false, message: errorMessage };
			}
			return { status: false };
		}
	}

	/**
	 * Captures a previously authorized Urbanledger payment.
	 * POST /payments/{transactionId}/captures
	 */
	async charge(reqId, order) {
		try {
			const credentials = order.acquirer_info;
			const captureRequest = {
				amount: Number(order.amount),
				reference: '',
				metadata: { description: order.desc },
			};

			const response = await axios.post(
				`${credentials.urbanledgerURL}payments/${order.acquirer_transaction_id}/captures`,
				captureRequest,
				{
					headers: {
						'Content-Type': 'application/json',
						mid: credentials.mid,
						'terminal-id': credentials['terminal id'],
					},
					metadata: {
						reqId: reqId,
						order: order,
						name: AcqName.urbanledger,
						type: Type.seamless,
						steps: Steps.charge,
						evaluateResponse: (responseData) => {
							return {
								customStatusCode: StepStatus.CHARGE_PAYMENT_SUCCESS,
							};
						},
					},
				}
			);

			return {
				status: true,
				status_code: response.data.status,
				payment_ref: order.acquirer_transaction_id,
				raw_response: response.data,
			};
		} catch (err) {
			console.log('error while charging UL :', err);
			return { status: false };
		}
	}

	/**
	 * Webhook handler stub for Urbanledger (if needed in future).
	 */
	async webhook(webhookData) {
		let acquirerName = `${AcqName.urbanledger}_${Type.seamless}`;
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
					console.warn(`Urbanledger SL webhook: unrecognized event "${event}" — order status left unchanged.`);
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
							`Urbanledger SL webhook: blocked backward status transition for order ${existingOrder._id}: ${existingOrder.status} -> ${status_code}`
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

			return {
				status: true,
				order,
				status_code: status_code === null ? order.status : status_code,
				amount: paymentEntity.amount || '',
				transaction_id: order?.trans_id || '',
				pay_id: paymentEntity.transactionId || paymentEntity.order_id || '',
				req_body: webhookData,
				acqName: acquirerName,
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

	async makeChargeRequest(reqId, order, reference) {
		try {
			let order_request = {
				amount: Number(order.amount) / 100, // Urbanledger expects amount in decimal format
				reference: reference,
				metadata: {
					description: order.desc,
				},
			};
			const credentials = order.acquirer_info;

			const response = await axios.post(
				`${credentials.urbanledgerURL}payments/${order.acquirer_transaction_id}/captures`,
				order_request,
				{
					headers: {
						'Content-Type': 'application/json',
						mid: credentials.mid,
						'terminal-id': credentials['terminal id'],
					},
					metadata: {
						reqId: reqId,
						order: order,
						name: AcqName.urbanledger,
						type: Type.seamless,
						steps: Steps.charge,
						evaluateResponse: (responseData) => {
							return {
								customStatusCode: StepStatus.MAKE_CHARGE_SUCCESS,
							};
						},
					},
				}
			);

			return {
				success: true,
				status_code: response.data.status,
				message: response.data.message || 'Payment captured successfully',
				payment_ref: order.acquirer_transaction_id,
				raw_response: response.data,
			};
		} catch (err) {
			console.log('error while charging UL :', err);
			return {
				success: false,
				status_code: 'CAPTURE_FAILED',
				message: err.response?.data?.message || 'Payment capture failed',
				payment_ref: order.acquirer_transaction_id,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	async voidPayment(reqId, order, reference) {
		try {
			let order_request = {
				reference: reference,
				metadata: {
					description: order.desc,
				},
			};
			const credentials = order.acquirer_info;

			const response = await axios.post(
				`${credentials.urbanledgerURL}payments/${order.acquirer_transaction_id}/voids`,
				order_request,
				{
					headers: {
						'Content-Type': 'application/json',
						mid: credentials.mid,
						'terminal-id': credentials['terminal id'],
					},
					metadata: {
						reqId: reqId,
						order: order,
						name: AcqName.urbanledger,
						type: Type.seamless,
						steps: Steps.charge,
						evaluateResponse: (responseData) => {
							return {
								customStatusCode: StepStatus.VOID_SUCCESS,
							};
						},
					},
				}
			);

			return {
				success: true,
				status_code: response.data.status,
				message: response.data.message || 'Payment voided successfully',
				payment_ref: order.acquirer_transaction_id,
				raw_response: response.data,
			};
		} catch (err) {
			console.log('error while voiding UL :', err);
			return {
				success: false,
				status_code: 'VOID_FAILED',
				message: err.response?.data?.message || 'Payment void failed',
				payment_ref: order.acquirer_transaction_id,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}
}

module.exports = { UrbanledgerSeamlessClient };
