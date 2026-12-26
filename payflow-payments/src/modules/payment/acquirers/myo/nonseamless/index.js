const crypto = require('crypto');

const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { StepStatus } = require('../../../../../types/stepStatus.js');
const { FAILURE_SOURCES, FAILURE_STEPS, normalizeFailure, toStatusFailureFields } = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

class MyoNonSeamlessClient extends IAcquirerClient {

	/**
	 * MYO `statusPayment` returns proprietary payment status strings on
	 * `data.payments[].status`. Terminal failure states are detected by pattern
	 * so pending/new/processing/success states never emit failure fields.
	 * @param {string} status - MYO payment status string
	 * @returns {boolean}
	 */
	isMyoFailureStatus(status) {
		return typeof status === 'string' && /fail|decline|reject|error|expir|cancel|void/i.test(status);
	}

	/**
	 * Builds the partial failure input (source/code/message/step) for a failed
	 * MYO payment status. MYO codes are proprietary (non-ISO 8583), so an
	 * explicit message is always passed. Cancelled/expired invoices are
	 * customer-side (USER); everything else is an acquirer-side failure. MYO's
	 * QR wallet flow has no card 3DS leg, but authentication-flavoured error
	 * reasons are still mapped to step '3DS' for consistency with pilots.
	 * @param {string} status - MYO payment status string
	 * @param {string} [errorReason] - MYO top-level `error_reason` message
	 * @returns {{ source: string, code: string, message: string, step: string }}
	 */
	classifyMyoFailure(status, errorReason) {
		const is3dsFailure = /3-?d(s|\s?secure)|authenticat/i.test(String(errorReason || ''));
		return {
			source: /cancel|expir/i.test(String(status)) ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
			code: status,
			message: errorReason || `MYO payment failed with status: ${status}`,
			step: is3dsFailure ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.AUTHORIZATION,
		};
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			const qrResponse = await this._createQROrder(reqId, order, credential);

			if (!qrResponse?.success || !qrResponse?.data?.data) {
				// _createQROrder swallows the raw acquirer error, so no genuine
				// decline body is available here — classify as OUR_END.
				const failure = {
					source: FAILURE_SOURCES.OUR_END,
					code: 'CREATE_ORDER_FAILED',
					message: qrResponse.message || 'QR order creation failed or response is invalid.',
					step: FAILURE_STEPS.CREATE_ORDER,
				};
				// Persist failure classification directly — some createOrder callers
				// do not persist the flat failure_* fields from the return object.
				try {
					await Order.updateOne({ _id: order._id }, { failure_reason: normalizeFailure(failure) });
				} catch (_dbErr) {
					console.error('Failed to persist MYO createOrder failure_reason to DB:', _dbErr);
				}
				return {
					success: false,
					message: qrResponse.message || 'QR order creation failed or response is invalid.',
					acquirer_down: qrResponse.acquirerDown || false,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: qrResponse.message || 'Create Order Failed: QR issue.',
					},
					...toStatusFailureFields(failure),
				};
			}

			const captureResponse = qrResponse.data;

			if (!captureResponse.data.qr) {
				// The acquirer responded but produced no QR — acquirer-side failure.
				const failure = {
					source: FAILURE_SOURCES.ACQUIRER,
					code: 'QR_NOT_GENERATED',
					message: captureResponse.error_reason || 'QR code not generated',
					step: FAILURE_STEPS.CREATE_ORDER,
				};
				try {
					await Order.updateOne({ _id: order._id }, { failure_reason: normalizeFailure(failure) });
				} catch (_dbErr) {
					console.error('Failed to persist MYO createOrder failure_reason to DB:', _dbErr);
				}
				return {
					success: false,
					message: 'QR code not generated',
					acquirer_down: false,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: 'Create Order Failed: QR code mis79sing.',
					},
					...toStatusFailureFields(failure),
				};
			}

			await Order.updateOne({ _id: order._id }, { acquirer_invoice_id: captureResponse.data.invoice_id });

			return {
				success: true,
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'o_qrcode',
					action_url: captureResponse.data.qr,
					form_fields: order,
					_id: order._id,
					credential: credential,
					acquirer_invoice_id: captureResponse.data.invoice_id,
					raw_response: JSON.stringify(captureResponse),
				},
				acquirer_type: AcqName.myo + '_' + Type.nonseamless,
			};
		} catch (err) {
			const message = err.response?.data?.message || err.message || 'Unknown error with MYO';
			const acquirerDown = err.code === 'ENOTFOUND' || err.code === 'ECONNREFUSED';

			// _createQROrder catches its own axios errors, so reaching here means
			// an exception on our side (or an unexpected HTTP error) — OUR_END.
			const failure = {
				source: FAILURE_SOURCES.OUR_END,
				code: String(err.response?.status || 'CREATE_ORDER_EXCEPTION'),
				message,
				step: FAILURE_STEPS.CREATE_ORDER,
			};
			try {
				await Order.updateOne({ _id: order._id }, { failure_reason: normalizeFailure(failure) });
			} catch (_dbErr) {
				console.error('Failed to persist MYO createOrder failure_reason to DB:', _dbErr);
			}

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
					errormsg: 'Create Order Failed',
				},
				...toStatusFailureFields(failure),
			};
		}
	}

	async statusCheck(reqId, order, credential) {
		if (!order.acquirer_invoice_id) {
			return {
				success: false,
				message: 'MYO Invoice ID not found in transaction details.',
				acquirer_down: false,
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					action_url: '',
					form_fields: {},
					method: 'GET',
					errormsg: 'Create Order Failed: Invoice ID missing.',
				},
			};
		}

		try {
			const passw = credential['Merchant password'];
			const date = new Date();
			const dateMktime = (date.getTime() * 1000).toString();
			const version = credential['API Version'];

			const data = {
				invoice_id: order.acquirer_invoice_id,
				order_id: order.trans_id,
				mark: null,
			};

			const reqJson = {
				cmd: 'statusPayment',
				version: parseInt(version),
				sid: credential.sid,
				mktime: dateMktime,
				lang: credential.lang,
				data: data,
				// ← switch to built-in crypto
				hash: crypto.createHmac('md5', passw).update(JSON.stringify(reqJson)).digest('hex'),
			};

			const response = await axios.post(credential['Server URL'], reqJson, {
				headers: { 'Content-Type': 'application/json' },
				metadata: {
					reqId,
					order,
					name: AcqName.myo,
					type: Type.nonseamless,
					steps: Steps.statusCheck,
					evaluateResponse: (responseData) => {
						const isSuccess = responseData.data?.payments.length > 0;
						return {
							customStatusCode: isSuccess ? StepStatus.STATUS_SUCCESS : StepStatus.STATUS_FAIL,
						};
					},
				},
			});
			const statusCheckResp = response.data;

			let paymentInfo = statusCheckResp.data;
			if (statusCheckResp.data.payments) {
				paymentInfo =
					Array.isArray(statusCheckResp.data.payments) && statusCheckResp.data.payments.length > 0
						? statusCheckResp.data.payments[0]
						: statusCheckResp.data.payments;
			}

			// Acquirer-wise failure classification: only for terminal failure
			// statuses (additive — status_code passthrough above is unchanged).
			// Pending/success states never emit failure_* fields so the generic
			// clear-on-success in the persistence layer keeps working.
			let failureDetails = {};
			if (this.isMyoFailureStatus(paymentInfo.status)) {
				failureDetails = toStatusFailureFields(this.classifyMyoFailure(paymentInfo.status, statusCheckResp.error_reason));
			}

			return {
				success: true,
				data: {
					status_code: paymentInfo.status,
					acquirer_transaction_id: paymentInfo.trans_id || '',
					payment_method: order.payment_method_details,
					message: statusCheckResp.error_reason || paymentInfo.status,
					raw_response: statusCheckResp,
					...failureDetails,
				},
			};
		} catch (err) {
			let message;
			let acquirerDown = false;
			let rawResponse = null;

			if (err.response) {
				rawResponse = err.response.data;
				message = `MYO API Error: ${err.response.status}`;
			} else if (err.request || err.code === 'ENOTFOUND' || err.code === 'ECONNREFUSED') {
				message = 'No response from MYO status check. Possible network issue or MYO is down.';
				acquirerDown = true;
			} else {
				message = `Client-side error during MYO status check: ${err.message}`;
			}

			console.error(`MYO status check failed for order ${order.acquirer_invoice_id}: ${message}`, err);
			return {
				success: false,
				message,
				acquirer_down: acquirerDown,
				raw_response: rawResponse,
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					action_url: '',
					form_fields: {},
					method: 'GET',
					errormsg: 'Create Order Failed: Status check error.',
				},
			};
		}
	}

	async refund(reqId, order, refundAmount, credential) {
		try {
			refundAmount = convertRefundAmount(refundAmount, AcqName.myo, Type.nonseamless);
			const reqJson = {
				cmd: 'refundPaymentToEwallet',
				version: credential['API Version'],
				sid: credential.sid,
				mktime: Date.now(),
				lang: credential.lang,
				data: {
					trans_id: order.acquirer_transaction_id || '',
					amount: refundAmount,
				},
			};

			const response = await axios.post(credential['Server URL'], reqJson, {
				headers: { 'Content-Type': 'application/json' },
				metadata: {
					reqId,
					order,
					name: AcqName.myo,
					type: Type.nonseamless,
					steps: Steps.refundOrder,
					evaluateResponse: (responseData) => {
						const isSuccess = responseData.data?.success;
						return {
							customStatusCode: isSuccess ? StepStatus.STATUS_SUCCESS : StepStatus.STATUS_FAIL,
						};
					},
				},
			});

			const refundResult = response.data;

			const successFlag = refundResult?.data?.success;

			if (!successFlag) {
				return {
					success: false,
					message: refundResult?.data?.message || 'Refund failed or unsuccessful response from MYO.',
					acquirer_down: false,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: 'Refund Failed: MYO gateway returned unsuccessful response.',
					},
				};
			}

			const finalStatus = Number(order.amount) === Number(refundAmount) ? 'REFUNDED' : 'PARTIAL_REFUNDED';

			return {
				success: true,
				data: {
					status_code: finalStatus,
					acquirer_transaction_id: refundResult.data.trans_id,
					refund_id: refundResult.data.trans_id,
					message: finalStatus,
					raw_response: refundResult,
				},
			};
		} catch (err) {
			console.error('Error In MYO Refund Call:', err);
			const message = err.response?.data?.message || err.message || 'Unknown error during MYO refund';
			const acquirerDown = err.code === 'ENOTFOUND' || err.code === 'ECONNREFUSED';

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
					errormsg: 'Refund Failed',
				},
			};
		}
	}

	async webhook(webhookData, credential) {
		// Verify webhook signature and process events here
		return { success: true, message: 'Webhook received, processing not yet implemented' };
	}

	async _createQROrder(reqId, order, credential) {
		const passw = credential['Merchant password'];
		const dateMktime = (new Date().getTime() * 1000).toString();
		const version = credential['API Version'];

		const data = {
			order_id: order.trans_id,
			desc: 'qr',
			amount: Number(order.amount) * 100,
			currency: order.curr_code.toUpperCase(),
			test: 1,
			long_term: null,
			user_to: null,
			date_life: new Date(),
			date_start_push: new Date(),
			count_push: 1,
			send_push: 1,
			send_sms: 1,
			success_url: order.success_url,
			fail_url: order.fail_url,
			fields_other: null,
			transtype: null,
			result_url: `${appUrl}/core/payment/response/${order._id}`,
		};

		const reqJson = {
			cmd: 'createInvoice',
			version: parseInt(version, 10),
			sid: credential.sid,
			mktime: dateMktime,
			lang: credential.lang,
			data,
		};
		reqJson.hash = crypto.createHmac('md5', passw).update(JSON.stringify(reqJson)).digest('hex');

		try {
			const response = await axios.post(credential['Server URL'], reqJson, {
				headers: { 'Content-Type': 'application/json' },
				metadata: {
					reqId,
					order,
					name: AcqName.myo,
					type: Type.nonseamless,
					steps: Steps.createOrder,
					evaluateResponse: (responseData) => {
						return {
							customStatusCode: StepStatus.CREATE_QR_SUCCESS,
						};
					},
				},
			});

			if (response.status < 200 || response.status >= 300 || !response.data) {
				return {
					success: false,
					acquirer_down: true,
					message: 'Create Order Failed: Invalid response from acquirer.',
				};
			}

			return {
				success: true,
				data: response.data,
			};
		} catch (error) {
			console.log('Error in _createQROrder:', error);
			const message = error.response?.data?.message || error.message || 'Unknown error in QR Order API';
			const acquirerDown = error.code === 'ENOTFOUND' || error.code === 'ECONNREFUSED';

			return {
				success: false,
				message,
				acquirer_down: acquirerDown || true,
			};
		}
	}
}

module.exports = { MyoNonSeamlessClient };
