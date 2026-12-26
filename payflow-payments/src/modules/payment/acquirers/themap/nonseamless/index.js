const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { StepStatus } = require('../../../../../types/stepStatus.js');
const { FAILURE_SOURCES, FAILURE_STEPS, normalizeFailure, toStatusFailureFields } = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

// theMAP terminal failure states returned in getState `State` (compared lower-cased).
const THEMAP_FAILURE_STATES = ['rejected', 'declined', 'failed', 'fail', 'error', 'expired', 'cancelled', 'canceled', 'voided'];
// Failure states theMAP attributes to the customer (cancelled / abandoned session).
const THEMAP_USER_FAILURE_STATES = ['cancelled', 'canceled', 'expired'];

/**
 * Returns true when a theMAP `State` is a terminal failure (never pending/success).
 * @param {string|undefined} state - theMAP `State` value
 * @returns {boolean}
 */
function isThemapFailureState(state) {
	return THEMAP_FAILURE_STATES.includes(String(state || '').toLowerCase());
}

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * theMAP status response. theMAP `ErrCode` is proprietary (not ISO 8583), so an
 * explicit message is always passed (`ErrorDescription` when present). Customer
 * cancelled/expired sessions map to USER; step is '3DS' when the failure is
 * authentication-related, otherwise 'AUTHORIZATION'.
 * @param {object} statusResp - theMAP getState response ({ State, ErrCode, ErrorDescription })
 * @param {{ threeDs?: boolean }} [options] - Set threeDs true when the failure came off a 3DS callback
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyThemapFailure(statusResp = {}, options = {}) {
	const state = String(statusResp.State || '').toLowerCase();
	const message = statusResp.ErrorDescription || `theMAP payment ${statusResp.State || 'failed'}`;
	const is3dsFailure = options.threeDs === true || /3-?ds|authenticat/i.test(message);
	return {
		source: THEMAP_USER_FAILURE_STATES.includes(state) ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
		code: statusResp.ErrCode || statusResp.State || null,
		message,
		step: is3dsFailure ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.AUTHORIZATION,
	};
}

class ThemapNonSeamlessClient extends IAcquirerClient {

	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			let orderAmount = convertRefundAmount(order.amount, AcqName.themap, Type.nonseamless);

			const reqBody = {
				key: credential.key,
				merchant_order_id: order.trans_id,
				amount: orderAmount,
				add_card: false,
				type: 'pay',
				payment_type: 'OneStep',
				lifetime: 10000,
				credential: {
					login: '',
					password: '',
					merchant_name: credential.key,
					merchant_password: credential['Merchant password'],
					terminal_password: credential['Terminal password'],
				},
				custom_params_raw:
					'successUrl=' +
					appUrl +
					'/core/payment/response/' +
					order._id +
					';failUrl=' +
					appUrl +
					'/core/payment/response/' +
					order._id +
					' ;PayButtonCustomText=Pay Now',
				card_uid: '',
				action: '',
				recurrent: true,
			};

			const initResp = await axios.post(credential['Server URL'] + 'Init', reqBody, {
				headers: { 'Content-Type': 'application/json' },
				metadata: {
					reqId,
					order,
					name: AcqName.themap,
					type: Type.nonseamless,
					steps: Steps.createOrder,
					evaluateResponse: (responseData) => {
						const isSuccess = responseData?.Success === true;
						return {
							customStatusCode: isSuccess ? StepStatus.SUCCESS : StepStatus.FAIL,
						};
					},
				},
			});
			const createResp = initResp.data;

			if (createResp.Success === false) {
				// Acquirer-wise failure classification (additive — status flow unchanged).
				const failureInput = {
					source: FAILURE_SOURCES.ACQUIRER,
					code: createResp.ErrCode || null,
					message: createResp.ErrorDescription || 'theMAP Init returned failure',
					step: FAILURE_STEPS.CREATE_ORDER,
				};
				try {
					await Order.updateOne(
						{ _id: order._id },
						{
							failure_reason: normalizeFailure({
								...failureInput,
								raw: {
									Success: createResp.Success,
									ErrCode: createResp.ErrCode || null,
									ErrorDescription: createResp.ErrorDescription || null,
								},
							}),
						}
					);
				} catch (_dbErr) {
					console.error('Failed to persist theMAP createOrder failure_reason to DB:', _dbErr);
				}
				return {
					success: false,
					message: 'theMAP Init returned failure',
					acquirer_down: false,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: 'Create Order Failed',
					},
					...toStatusFailureFields(failureInput),
				};
			}

			const sessionGUID = createResp.SessionGUID;
			await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: sessionGUID });

			const formFields = { SessionID: sessionGUID };

			return {
				success: true,
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'post_form',
					action_url: credential['Server URL'] + 'createPayment?',
					form_fields: formFields,
					method: 'GET',
				},
				acquirer_type: AcqName.themap + '_' + Type.nonseamless,
			};
		} catch (err) {
			const acquirerDown = err.isAxiosError && !err.response;
			const message = err.response?.data?.ErrCode || err.message || 'Unknown error in theMAP createOrder';
			console.error('Error in theMAP createOrder:', message, err);

			// Failure classification: genuine theMAP error body (ErrCode/ErrorDescription
			// present) is ACQUIRER; exceptions/network errors are OUR_END.
			const errBody = err.response?.data;
			const failureInput =
				errBody && (errBody.ErrCode || errBody.ErrorDescription)
					? {
							source: FAILURE_SOURCES.ACQUIRER,
							code: errBody.ErrCode || null,
							message: errBody.ErrorDescription || message,
							step: FAILURE_STEPS.CREATE_ORDER,
						}
					: {
							source: FAILURE_SOURCES.OUR_END,
							code: String(err.response?.status || 'CREATE_ORDER_EXCEPTION'),
							message,
							step: FAILURE_STEPS.CREATE_ORDER,
						};
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							...failureInput,
							raw: errBody
								? { ErrCode: errBody.ErrCode || null, ErrorDescription: errBody.ErrorDescription || null }
								: null,
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist theMAP createOrder failure_reason to DB:', _dbErr);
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
				...toStatusFailureFields(failureInput),
			};
		}
	}

	async processTransaction(reqId, order, merchantInfo, credential) {
		return this.createOrder(reqId, order, merchantInfo, credential);
	}

	async statusCheck(reqId, transactionDetails, credential) {
		try {
			const formParams = new URLSearchParams();
			formParams.append('Key', credential.key);
			formParams.append('SessionOrderId', transactionDetails.trans_id);

			const resp = await axios.post(credential['Server URL'] + 'getState', formParams.toString(), {
				headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
				metadata: {
					reqId,
					order: transactionDetails,
					name: AcqName.themap,
					type: Type.nonseamless,
					steps: Steps.statusCheck,
					evaluateResponse: (responseData) => {
						return {
							customStatusCode: StepStatus.STATUS_SUCCESS,
						};
					},
				},
			});
			const statusResp = resp.data;

			// Acquirer-wise failure classification: only for terminal failure states.
			// Pending/success states never produce failure_* fields, so the generic
			// persistence layer's clear-on-success behaviour is preserved.
			let failureDetails = {};
			if (isThemapFailureState(statusResp.State)) {
				failureDetails = toStatusFailureFields(classifyThemapFailure(statusResp));
			}

			return {
				success: true,
				data: {
					status_code: statusResp.State,
					amount: statusResp.Amount,
					payment_ref: statusResp.OrderId,
					acquirer_transaction_id: statusResp.MerchantOrderId,
					payment_method: 'CARD',
					message: statusResp.ErrorDescription || statusResp.State,
					raw_response: statusResp,
					...failureDetails,
				},
			};
		} catch (err) {
			const acquirerDown = err.isAxiosError && !err.response;
			const message = err.message || 'Error fetching Themap status';
			return { success: false, message, acquirer_down: acquirerDown || true };
		}
	}

	async refund(reqId, order, acquirerInfo, refundAmount) {
		try {
			refundAmount = convertRefundAmount(refundAmount, AcqName.themap, Type.nonseamless);
			const payload = {
				key: acquirerInfo.key,
				map_order_id: order.acquirer_transaction_id,
				amount: refundAmount,
			};

			const resp = await axios.post(acquirerInfo['Server URL'] + 'Refund', payload, {
				headers: { 'Content-Type': 'application/json' },
				metadata: {
					reqId,
					order,
					name: AcqName.themap,
					type: Type.nonseamless,
					steps: Steps.refundOrder,
					evaluateResponse: (responseData) => {
						const isFailed = responseData?.Success !== true;
						return {
							customStatusCode: isFailed ? StepStatus.REFUND_FAIL : StepStatus.REFUND_SUCCESS,
						};
					},
				},
			});

			const refundResult = resp.data;

			if (!refundResult || refundResult.Success !== true) {
				return {
					success: false,
					status_code: 'REFUND_FAILED',
					payment_ref: refundResult.OrderId,
					payment_id: order.trans_id,
					raw_response: refundResult,
					refundid: refundResult.OrderId, // Add this if you want to use refundid in service.js
				};
			}

			const finalStatus = Number(order.amount) === Number(refundAmount) ? 'REFUNDED' : 'PARTIAL_REFUNDED';

			return {
				success: true,
				status_code: finalStatus,
				payment_ref: refundResult.OrderId,
				payment_id: order.trans_id,
				raw_response: refundResult,
				refundid: refundResult.OrderId, // Add this if you want to use refundid in service.js
			};
		} catch (err) {
			const acquirerDown = err.isAxiosError && !err.response;
			const message = err.response?.data?.ErrCode || err.message || 'Unknown error during theMAP refund';

			return {
				success: false,
				status_code: 'REFUND_PENDING',
				payment_ref: '',
				payment_id: order.trans_id,
				raw_response: {
					message,
					acquirer_down: acquirerDown,
				},
				refundid: '',
			};
		}
	}

	async webhook(webhookData, credential) {
		return Promise.resolve({ success: true, message: 'Webhook received; not implemented' });
	}
}

module.exports = { ThemapNonSeamlessClient };
