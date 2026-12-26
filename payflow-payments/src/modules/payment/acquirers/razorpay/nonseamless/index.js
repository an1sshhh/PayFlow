const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const Refund = require('../../../../../database/models/refundModel.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { logType } = require('../../../../../shared/loggers/types.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { extraLogger } = require('../../../../../shared/utils/logger.js');
const extraLoggerTypes = require('../../../../../types/enums/extraLogger.js');
const { StepStatus } = require('../../../../../types/stepStatus.js');
const { FAILURE_SOURCES, FAILURE_STEPS, normalizeFailure, toStatusFailureFields } = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { extractMethods } = require('../../../util.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

class RazorpayNonSeamlessClient extends IAcquirerClient {
	async createOrder(reqId, order, merchantInfo, credential) {
		const methods = extractMethods(merchantInfo.services);
		const currency = (order.curr_code || '').toUpperCase();

		try {
			const amount = Number(order.amount) * 100;

			const orderRequest = {
				amount: amount,
				currency: currency,
				receipt: order.trans_id,
				notes: { description: order.desc },
				...(order.payment_method === 'manual' && {
					payment: {
						capture: 'manual',
						capture_options: {
							automatic_expiry_period: 12,
							manual_expiry_period: 7200,
							refund_speed: 'optimum',
						},
					},
				}),
			};

			const RAZORPAY_ORDER_URL = credential.STATUS_URL;

			const razorpayAuthHeader = 'Basic ' + Buffer.from(`${credential.MID}:${credential.PASSWORD}`).toString('base64');
			let rzOrder = null;
			const response = await axios.post(RAZORPAY_ORDER_URL, orderRequest, {
				headers: {
					Authorization: razorpayAuthHeader,
					'Content-Type': 'application/json',
				},
				metadata: {
					reqId,
					order,
					name: AcqName.razorpay,
					type: Type.nonseamless,
					steps: Steps.createOrder,
					evaluateResponse: (responseData) => {
						const isSuccess = responseData.status === 'created';
						return {
							customStatusCode: isSuccess ? StepStatus.SUCCESS : StepStatus.FAIL,
						};
					},
				}, // Pass order within metadata
			});

			rzOrder = response.data;

			if (rzOrder.status !== 'created') {
				const failMessage = 'Unable to create order with Razorpay. Status: ' + rzOrder.status;
				// Persist failure classification directly — some createOrder callers
				// do not persist the flat failure_* fields from the return object.
				try {
					await Order.updateOne(
						{ _id: order._id },
						{
							failure_reason: normalizeFailure({
								source: FAILURE_SOURCES.ACQUIRER,
								code: rzOrder.status,
								message: failMessage,
								step: FAILURE_STEPS.CREATE_ORDER,
							}),
						}
					);
				} catch (_dbErr) {
					console.error('Failed to persist Razorpay createOrder failure_reason to DB:', _dbErr);
				}
				return {
					success: false,
					message: failMessage,
					acquirer_down: true,
				};
			}

			await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: rzOrder.id, temp_order_id: rzOrder.id });

			// Parse PAY_METHOD_CONFIG from JSON string to object
			let parsedConfig = '';
			if (credential.PAY_METHOD_CONFIG) {
				try {
					const trimmed = credential.PAY_METHOD_CONFIG.trim();
					if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
						parsedConfig = JSON.parse(trimmed);
					} else {
						parsedConfig = credential.PAY_METHOD_CONFIG;
					}
				} catch (parseError) {
					console.warn('Failed to parse PAY_METHOD_CONFIG for MID:', credential.MID, parseError.message);
					parsedConfig = ''; // Use empty string as fallback
				}
			}

			const formOrder = {
				key_id: credential.MID,
				amount: amount,
				order_id: rzOrder.id,
				name: order.merchant.name || 'Razor Pay',
				description: order.desc,
				token: order.trans_id,
				_id: order._id.toString(),
				email: order.customer_email,
				contact: order.customer_mobile,
				callback_url: `${appUrl}/core/payment/response/${order._id}`,
				method: methods.length === 1 ? methods[0] : '',
				'prefill[email]': order.customer_email,
				'prefill[contact]': order.customer_mobile,
				// ...(credential.PAY_METHOD_CONFIG && { config: JSON.stringify(parsedConfig) }),
			};
			const options = {
				key: credential.MID,
				amount: Number(order.amount) * 100, // Amount is in currency subunits. Default currency is INR. Hence, 50000 refers to 50000 paise
				currency: 'INR', // Assuming INR, adjust if currency can vary and needs to be dynamic here
				name: order.merchant.name || 'Razor Pay',
				description: order.desc,
				order_id: rzOrder.id,
				callback_url: appUrl + '/core/payment/response/' + order._id, // Your success URL
				cancel_url: order.pg_cancel_url,
				prefill: {
					email: order.customer_email,
					contact: order.customer_mobile,
				},
				...(credential.PAY_METHOD_CONFIG && parsedConfig && { config: parsedConfig }),
				theme: {
					color: '#7D2248',
				},
			};

			const paymentUrl = (credential.PAYMENT_URL || '').trim();
			const isCheckout = paymentUrl === 'https://checkout.razorpay.com/v1/checkout.js';

			if (isCheckout) {
				return {
					success: true,
					render_type: viewTypes.RENDER,
					acquirer_type: 'RAZORPAY_NONSEAMLESS',
					render_data: {
						type: 'POST_FORM',
						view_name: 'post_form',
						action_url: paymentUrl,
						form: options,
						method: 'POST',
						merchant_name: merchantInfo.name,
						order_id: order._id.toString(),
						isCheckoutFlow: true, // Add this flag to differentiate
						isQRFlow: false, // Add this to prevent undefined error
					},
				};
			} else {
				return {
					success: true,
					acquirer_type: 'RAZORPAY_NONSEAMLESS',
					render_type: viewTypes.RENDER,
					render_data: {
						type: 'POST_FORM',
						view_name: 'post_form',
						action_url: paymentUrl,
						form_fields: formOrder, // Use the original formOrder object
						method: 'POST', // Or derive from formOrder.method if it existed and was 'GET'
						isCheckoutFlow: false, // Add this flag to differentiate
						isQRFlow: false, // Add this to prevent undefined error
					},
				};
			}
		} catch (err) {
			const message = err.response?.data?.error?.description || err.message || 'Unknown error with Razorpay';
			const rpError = err.response?.data?.error;
			const rpCode = rpError?.code;
			const downtimeCodes = new Set(['gateway_technical_error', 'bank_downtime', 'bank_technical_error']);
			const acquirerDown = downtimeCodes.has(rpCode) || err.response?.status >= 500;

			const failure = {
				source: rpError ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code: rpCode,
				message: rpError?.description || message,
				step: FAILURE_STEPS.CREATE_ORDER,
			};
			// Persist failure classification directly — some createOrder callers
			// do not persist the flat failure_* fields from the return object.
			try {
				await Order.updateOne({ _id: order._id }, { failure_reason: normalizeFailure(failure) });
			} catch (_dbErr) {
				console.error('Failed to persist Razorpay createOrder failure_reason to DB:', _dbErr);
			}

			return {
				success: false,
				message,
				acquirer_down: acquirerDown,
				...toStatusFailureFields(failure),
			};
		}
	}

	async statusCheck(reqId, order, credential) {
		//NOSONAR
		const razorpayOrderId = order.temp_order_id;
		let final_status = '';

		if (!razorpayOrderId) {
			return {
				success: false,
				message: 'Razorpay Order ID not found in transaction details.',
				acquirer_down: false, // Not an acquirer issue, but a data issue
			};
		}

		if (order.refundCheck) {
			const updatedRefund = await this.fetchAndUpdateRefunds(reqId, order);

			if (updatedRefund.success && updatedRefund.refunds.length > 0) {
				let pendingObjects = updatedRefund.refunds.filter((obj) => obj.status == 'REFUND_PENDING');
				let successObjects = updatedRefund.refunds.filter(
					(obj) => obj.status == 'REFUNDED' || obj.status == 'PARTIAL_REFUNDED'
				);
				let failedObjects = updatedRefund.refunds.filter((obj) => obj.status == 'REFUND_FAILED');

				if (pendingObjects.length > 0) {
					final_status = 'REFUND_PENDING';
				} else if (failedObjects.length > 0) {
					final_status = 'REFUND_FAILED';
				} else if (successObjects.length > 0) {
					// Calculate total refunded from successObjects
					const totalRefunded = successObjects.reduce((sum, obj) => sum + Number(obj.amount || 0), 0);
					// Use total_amount from any successObject (they should be the same)
					const totalAmount = successObjects[0]?.total_amount
						? Number(successObjects[0].total_amount)
						: Number(order.amount);
					if (totalRefunded === totalAmount) {
						final_status = 'processed';
					} else {
						final_status = 'PARTIAL_REFUNDED';
					}
				}
			}

			await extraLogger(reqId, order, updatedRefund, extraLoggerTypes.FETCH_AND_UPDATE_REFUNDS_FAILS, logType.error);
		}

		const RAZORPAY_API_BASE_URL = credential.STATUS_URL;
		const STATUS_CHECK_URL = `${RAZORPAY_API_BASE_URL}/${razorpayOrderId}/payments`;

		const razorpayAuthHeader = 'Basic ' + Buffer.from(`${credential.MID}:${credential.PASSWORD}`).toString('base64');

		try {
			const response = await axios.get(STATUS_CHECK_URL, {
				headers: {
					Authorization: razorpayAuthHeader,
					'Content-Type': 'application/json',
				},
				metadata: {
					reqId,
					order,
					name: AcqName.razorpay,
					type: Type.nonseamless,
					steps: Steps.statusCheck,
					evaluateResponse: (responseData) => {
						const isSuccess = responseData?.items?.length > 0;
						return {
							customStatusCode: isSuccess ? StepStatus.STATUS_SUCCESS : StepStatus.STATUS_FAIL,
						};
					},
				},
			});

			const statusResponse = response.data;

			if (statusResponse && Array.isArray(statusResponse.items)) {
				if (statusResponse.items.length > 0) {
					const payment = statusResponse.items.reduce((latest, current) => {
						return current.created_at > latest.created_at ? current : latest;
					});
					// Update order with acquirer transaction ID (like old flow)
					await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: payment.id || '' });

					const mappedStatusCode = final_status || this.mapRazorpayStatusToDbCode(payment);
					const isFailedPayment = mappedStatusCode === 'failed';
					return {
						success: true,
						data: {
							payment_ref: order._id,
							payment_type: payment?.method,
							payment_id: payment?.id,
							status: true,
							status_code: mappedStatusCode,
							acquirer_transaction_id: payment?.id,
							payment_method: payment?.method,
							message: payment?.error_description || payment?.status,
							raw_response: statusResponse,
							...(isFailedPayment && {
								...toStatusFailureFields({
									source: this.mapRazorpayErrorSource(payment?.error_source),
									code: payment?.error_reason || payment?.error_code,
									message: payment?.error_description,
									step: String(payment?.error_step || '').includes('authentication')
										? FAILURE_STEPS.THREE_DS
										: FAILURE_STEPS.AUTHORIZATION,
								}),
							}),
						},
					};
				} else {
					// No payments found for this order yet.
					return {
						success: true,
						data: {
							status: true,
							status_code: order.status,
							payment_ref: order._id,
							payment_type: order.payment_method_details,
							payment_id: order.trans_id,
							acquirer_transaction_id: order.trans_id,
							message: statusResponse.error_reason || '',
							raw_response: statusResponse,
						},
					};
				}
			} else {
				// Unexpected response structure from Razorpay
				console.error('Unexpected response structure from Razorpay status check:', statusResponse);
				return {
					success: false,
					message: 'Unexpected response structure from Razorpay status check.',
					acquirer_down: false,
					raw_response: statusResponse,
				};
			}
		} catch (err) {
			let message = 'Unknown error during Razorpay status check.'; //NOSONAR
			let acquirerDown = false;
			let rawResponse = null;

			if (err.response) {
				// The request was made and the server responded with a status code
				// that falls out of the range of 2xx
				rawResponse = err.response.data;
				const errorData = err.response?.data?.error;
				message = errorData?.description || `Razorpay API Error: ${err.response.status}`;

				if (err.response.status === 404) {
					message = `Order ${razorpayOrderId} not found on Razorpay.`;
				} else if (errorData && errorData.code === 'BAD_REQUEST_ERROR') {
					// Specific handling for BAD_REQUEST_ERROR if needed, though description usually covers it.
					message = errorData.description || 'Bad request to Razorpay API.';
				}
				// Acquirer responded, so not "down" in the network sense unless it's a persistent server-side issue.
			} else if (err.request) {
				// The request was made but no response was received
				message = 'No response from Razorpay status check. Possible network issue or Razorpay is down.';
				acquirerDown = true;
			} else {
				// Something happened in setting up the request that triggered an Error
				message = `Client-side error during Razorpay status check: ${err.message}`;
			}
			console.error(`Razorpay status check failed for order ${razorpayOrderId}: ${message}`, err);
			return {
				success: false,
				message,
				acquirer_down: acquirerDown,
				raw_response: rawResponse,
			};
		}
	}
	async refund(reqId, order, acquirer_info, refundAmount) {
		const auth = 'Basic ' + Buffer.from(acquirer_info.MID + ':' + acquirer_info.PASSWORD).toString('base64');
		const url = `${acquirer_info.CAPTURE_URL}/${order.acquirer_transaction_id}/refund`;

		try {
			refundAmount = convertRefundAmount(refundAmount, AcqName.razorpay, Type.nonseamless);
			const { data: result } = await axios.post(
				url,
				{ amount: refundAmount },
				{
					headers: {
						Authorization: auth,
						'Content-Type': 'application/json',
					},
					metadata: {
						reqId,
						order,
						name: AcqName.razorpay,
						type: Type.nonseamless,
						steps: Steps.refundOrder,
						evaluateResponse: (responseData) => {
							if (!['processed', 'pending', 'failed'].includes(responseData.status)) {
								return {
									customStatusCode: StepStatus.MISSING_REFERENCE,
								};
							} else if (responseData.status === 'processed') {
								return {
									customStatusCode: StepStatus.REFUND_SUCCESS,
								};
							} else if (responseData.status === 'pending') {
								return {
									customStatusCode: StepStatus.REFUND_PENDING,
								};
							}
							return {
								customStatusCode: StepStatus.REFUND_FAIL,
							};
						},
					},
				}
			);
			return this.handleResult(order, result);
		} catch (err) {
			return this.handleError(err);
		}
	}

	async fetchAndUpdateRefunds(reqId, order) {
		//NOSONAR
		try {
			const auth =
				'Basic ' + Buffer.from(order.acquirer_info.MID + ':' + order.acquirer_info.PASSWORD).toString('base64');
			const url = `${order.acquirer_info.CAPTURE_URL}/${order.acquirer_transaction_id}/refunds`;
			const response = await axios.get(url, {
				headers: {
					Authorization: auth,
					'Content-Type': 'application/json',
				},
				metadata: {
					reqId,
					order,
					name: AcqName.razorpay,
					type: Type.nonseamless,
					steps: Steps.fetchRefunds,
					evaluateResponse: (responseData) => {
						console.log('Fetch Refunds Response Data from evaluate:', responseData);
						return {
							customStatusCode: Array.isArray(responseData.items) ? 'SUCCESS' : 'FAIL',
						};
					},
				},
			});
			const refundRazorpay = response.data.items || [];
			let refundObjects = await Refund.find({ trans_id: order.trans_id });

			// Map Razorpay refunds by id for quick lookup
			const razorpayMap = new Map();
			for (const razObj of refundRazorpay) {
				razorpayMap.set(razObj.id, razObj);
			}

			let updatedRefunds = [];
			for (const obj of refundObjects) {
				if (obj.status === 'REFUND_PENDING' || obj.status === 'REFUND_FAILED') {
					const razObj = razorpayMap.get(obj.acq_refund_id);
					if (razObj) {
						let updatedRefundStatus = obj.status; //NOSONAR
						let newRemainingAmnt = obj.remaining_amnt;
						if (razObj.status === 'processed') {
							// If remaining amount after refund > 0, it's partial
							if (obj.remaining_amnt > razObj.amount) {
								updatedRefundStatus = 'PARTIAL_REFUNDED';
								newRemainingAmnt = obj.remaining_amnt - razObj.amount;
							} else {
								updatedRefundStatus = 'REFUNDED';
								newRemainingAmnt = 0;
							}
							// Update order refunded_amount if needed
							await Order.updateOne(
								{ _id: order._id },
								{
									status: updatedRefundStatus,
									$inc: { refunded_amount: razObj.amount },
								}
							);
						} else if (razObj.status === 'failed') {
							updatedRefundStatus = 'REFUND_FAILED';
						} else {
							updatedRefundStatus = 'REFUND_PENDING';
						}
						// Update refund object in DB
						await Refund.updateOne(
							{ acq_refund_id: obj.acq_refund_id },
							{ status: updatedRefundStatus, remaining_amnt: newRemainingAmnt }
						);
						updatedRefunds.push({ ...obj.toObject(), status: updatedRefundStatus, remaining_amnt: newRemainingAmnt });
					} else {
						// No matching Razorpay refund, keep as is
						updatedRefunds.push(obj);
					}
				} else {
					// Not pending/failed, keep as is
					updatedRefunds.push(obj);
				}
			}
			return { success: true, refunds: updatedRefunds };
		} catch (error) {
			console.error('Error in fetchAndUpdateRefunds:', error);
			return {
				success: false,
				refunds: [],
				error: error.message || 'Error processing refund update',
			};
		}
	}

	mapRazorpayErrorSource(errorSource) {
		// Razorpay error_source: 'customer' is a user-side decline; 'gateway',
		// 'issuer_bank', 'bank' and anything else are acquirer-side failures.
		return errorSource === 'customer' ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER;
	}

	mapRazorpayStatusToDbCode(payment) {
		const status = String(payment?.status || '').toLowerCase();
		const refundStatus = String(payment?.refund_status || '').toLowerCase();

		// Map to the exact codes that exist in your status_mapping
		switch (status) {
			case 'captured':
				return 'captured';
			case 'authorized':
				return 'authorized';
			case 'failed':
				return 'failed';
			case 'created':
				return 'created';
			case 'refunded':
				// Check if partial or full refund
				return refundStatus === 'partial' ? 'PARTIAL_REFUNDED' : 'processed';
			default:
				return status;
		}
	}

	handleResult(order, r) {
		// Only these statuses are valid
		if (!['processed', 'pending', 'failed'].includes(r.status)) {
			return {
				success: false,
				message: 'Refund request failed or missing reference in response',
				error_code: 'NO_REFERENCE',
			};
		}

		return {
			success: true,
			status_code: this.mapStatus(r.status),
			refundid: r.id,
			payment_ref: r.payment_id,
			payment_id: order.trans_id,
			raw_response: r,
			payment_gateway_response: {
				supplier_id: r.payment_id || '',
				sub_supplier_id: '',
				created: r.created_at || '',
			},
		};
	}

	mapStatus(status) {
		switch (status) {
			case 'failed':
				return 'REFUND_FAILED';
			case 'pending':
				return 'REFUND_PENDING';
			case 'processed':
				return 'REFUNDED';
			default:
				return status;
		}
	}

	handleError(err) {
		console.error('Razorpay refund error:', err.response?.data?.error || err.message);

		const msg = this.buildErrorMessage(err);
		const already = /Action not allowed|already been processed/.test(msg);

		return {
			success: false,
			message: already ? 'Razorpay Error: Refund has already been processed for this transaction' : msg,
			acquirer_down: err.isAxiosError && !err.response,
			error_code: err.response?.status || 'UNKNOWN_ERROR',
			raw_response: err.response?.data || {},
		};
	}

	buildErrorMessage(err) {
		const e = err.response?.data?.error;
		if (e) {
			if (e.code === 'BAD_REQUEST_ERROR' && e.reason === 'input_validation_failed') {
				return `Razorpay Error: Invalid refund request - ${e.description || 'Please check refund parameters'}`;
			}
			return `Razorpay Error: ${e.description || 'Bad request sent to Razorpay'}`;
		}
		if (err.response?.data?.description) {
			return `Razorpay Error: ${err.response.data.description}`;
		}
		if (err.message) {
			return `Refund request failed: ${err.message}`;
		}
		return 'Unknown Razorpay refund error';
	}

	async webhook(webhookData) {
		let acquirerName = `${AcqName.razorpay}_${Type.nonseamless}`;
		try {
			if (!(webhookData?.event && webhookData?.payload?.payment)) {
				console.error('Invalid webhook data received:', webhookData);
				return {
					status: false,
					message: 'Invalid webhook data received',
					error: 'Invalid webhook structure',
					raw_response: webhookData,
					acqName: acquirerName,
				};
			}
			const acq_flag = webhookData;
			let status_code = '';
			if (acq_flag.event == 'payment.captured') {
				status_code = 'CAPTURED';
			} else if (acq_flag.event == 'payment.authorized') {
				status_code = 'AUTHORIZED';
				// } else if (acq_flag.event == "pending") {
				//     status_code = "PENDING"
			} else if (acq_flag.event == 'refund.created' || acq_flag.event == 'refund.processed') {
				if (acq_flag.payload.payment.entity.refund_status == 'partial') {
					status_code = 'PARTIAL_REFUNDED';
				} else {
					status_code = 'REFUNDED';
				}
			} else if (acq_flag.event == 'refund.failed') {
				status_code = 'REFUND_FAILED';
			} else {
				status_code = 'FAIL';
			}

			const paymentEntity = acq_flag.payload.payment.entity;
			const updateFields = { status: status_code };
			if (acq_flag.event == 'payment.failed') {
				updateFields.failure_reason = normalizeFailure({
					source: this.mapRazorpayErrorSource(paymentEntity.error_source),
					code: paymentEntity.error_reason || paymentEntity.error_code,
					message: paymentEntity.error_description,
					step: FAILURE_STEPS.WEBHOOK,
				});
			}

			let order = await Order.findOneAndUpdate(
				{
					$or: [
						{ acquirer_transaction_id: acq_flag.payload.payment.entity.order_id },
						{ temp_order_id: acq_flag.payload.payment.entity.order_id },
					],
				},
				{
					$set: updateFields,
				},
				{
					new: true,
					lean: true,
				}
			);

			return {
				status: true,
				order,
				status_code: status_code,
				amount: acq_flag.payload.payment.entity.amount ? acq_flag.payload.payment.entity.amount : '',
				transaction_id: order.trans_id ? order.trans_id : '',
				pay_id: acq_flag.payload.payment.entity.id ? acq_flag.payload.payment.entity.id : '',
				req_body: webhookData,
				acqName: acquirerName,
			};
		} catch (error) {
			console.error('error in webhook response :', error);
			return {
				status: false,
				message: 'Error processing Razorpay webhook',
				error: error.message || 'Unknown error',
				raw_response: webhookData,
				acqName: acquirerName,
			};
		}
	}
}

module.exports = { RazorpayNonSeamlessClient };
