// index.js (theMAP Seamless with axios)

const https = require('https');
const { URLSearchParams } = require('url');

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

/**
 * Classifies a failed theMAP Block (authorization) response for createOrder.
 * A genuine acquirer error body (ErrCode/ErrorDescription) is ACQUIRER; a bare
 * `{ Success: false }` (network error / exception swallowed by BlockPayment)
 * is OUR_END. Step is '3DS' only for authentication-related declines.
 * @param {object} blockRes - theMAP Block response
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyThemapBlockFailure(blockRes = {}) {
	if (!blockRes.ErrCode && !blockRes.ErrorDescription) {
		return {
			source: FAILURE_SOURCES.OUR_END,
			code: 'CREATE_ORDER_EXCEPTION',
			message: 'theMAP Block payment failed with no acquirer error body',
			step: FAILURE_STEPS.CREATE_ORDER,
		};
	}
	const message = blockRes.ErrorDescription || 'theMAP Block payment declined';
	const is3dsFailure = /3-?ds|authenticat/i.test(message);
	return {
		source: FAILURE_SOURCES.ACQUIRER,
		code: blockRes.ErrCode || null,
		message,
		step: is3dsFailure ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.CREATE_ORDER,
	};
}

class ThemapSeamlessClient extends IAcquirerClient {

	/**
	 * Initial “createOrder” step for theMAP seamless.
	 * Returns a HOST_FORM payload carrying the order object.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		let createTransaction = await createTranst(reqId, order, credential);

		let renderType = viewTypes.RENDER;
		if (createTransaction.type === 'POST_FORM') {
			renderType = viewTypes.REDIRECT;
		}

		// Carry the acquirer-wise failure classification (set by createTranst on
		// Block failure / exception) through to the caller — additive only, the
		// existing return shape and success flag are unchanged.
		const failureFields = createTransaction.failure_source
			? {
					failure_source: createTransaction.failure_source,
					failure_code: createTransaction.failure_code,
					failure_message: createTransaction.failure_message,
					failure_action: createTransaction.failure_action,
					failure_step: createTransaction.failure_step,
				}
			: {};

		return {
			success: true,
			render_type: renderType,
			type: createTransaction.type,
			action_url: createTransaction.action_url || '',
			form: createTransaction.form || '',
			method: 'post',
			...failureFields,
		};
	}

	/**
	 * Checks theMAP payment status.
	 * Supports handling of 3DS callbacks via args.req.body.
	 */
	async statusCheck(reqId, order, acquirerInfo, args = {}) { //NOSONAR
		try {
			const threeDsCallResp = args.body ? args.body : null;
			let statuspayment = await paymentStatus(reqId, order, acquirerInfo);

			if (threeDsCallResp) {
				if (threeDsCallResp.responseCode == 202) {
					// 3DS v2 challenge response
					const block3dRes = await BlockThreeDs(reqId, order, threeDsCallResp, 'version2');
					if (block3dRes.type === 'ACSAuth' && block3dRes.html) {
						return {
							status: true,
							type: 'ACS3DSAuth',
							html: block3dRes.html,
							raw_response: block3dRes,
						};
					} else if (block3dRes.Success) {
						statuspayment = await finalCharge(reqId, order, acquirerInfo);
					}
				}

				if (threeDsCallResp.PaRes) {
					// 3DS v1 flow
					const block3dRes = await BlockThreeDs(reqId, order, threeDsCallResp, 'version1');
					if (block3dRes.Success) {
						statuspayment = await finalCharge(reqId, order, acquirerInfo);
					}
				}

				if (threeDsCallResp.cres) {
					// CRes flow (alias for v1 in some implementations)
					const block3dRes = await BlockThreeDs(reqId, order, threeDsCallResp, 'cres');
					if (block3dRes.Success) {
						statuspayment = await finalCharge(reqId, order, acquirerInfo);
					}
				}
			}

			// If payment was authorized without 3DS, capture now
			// if (statuspayment.Success && statuspayment.State === 'Authorized') {
			// 	statuspayment = await finalCharge(order, acquirerInfo);
			// }

			// Acquirer-wise failure classification: only for terminal failure states
			// (never pending/success). When the failure surfaced off a 3DS callback,
			// the step is '3DS'.
			let failureDetails = {};
			if (isThemapFailureState(statuspayment.State)) {
				failureDetails = toStatusFailureFields(classifyThemapFailure(statuspayment, { threeDs: !!threeDsCallResp }));
			}

			return {
				success: true,
				render_type: viewTypes.REDIRECT,
				data: {
					status: true,
					amount: statuspayment.Amount,
					payment_ref: statuspayment.OrderId,
					status_code: statuspayment.State,
					acquirer_transaction_id: statuspayment.MerchantOrderId,
					payment_type: 'CARD',
					message: 'TheMap SL success',
					raw_response: statuspayment,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('theMAP statusCheck error:', error);
			return { status: false };
		}
	}

	/**
	 * Handles 3DS redirect separately if needed.
	 */
	async callThreeDSRedirect(reqId, order, merchantDetails, args = {}) {
		try {
			const threeDsCallResp = args.req ? args.req.body : null;
			if (threeDsCallResp && threeDsCallResp.responseCode == 202) {
				const block3dRes = await BlockThreeDs(reqId, order, threeDsCallResp, 'version2');
				if (block3dRes.type === 'ACSAuth' && block3dRes.html) {
					return {
						status: true,
						type: 'ACS3DSAuth',
						html: block3dRes.html,
						raw_response: block3dRes,
					};
				} else if (block3dRes.Success) {
					const statuspayment = await finalCharge(reqId, order);
					return {
						status: true,
						status_code: statuspayment.State,
						amount: statuspayment.Amount,
						payment_ref: statuspayment.OrderId,
						payment_type: 'CARD',
						acquirer_transaction_id: statuspayment.MerchantOrderId || '',
						raw_response: statuspayment,
					};
				}
			}
			return { status: false };
		} catch (error) {
			console.log('theMAP callThreeDSRedirect error:', error);
			return { status: false };
		}
	}

	/**
	 * Initiates a refund on theMAP: POST /Refund
	 */
	async refund(reqId, order, acquirerInfo, refundAmount) {
		try {
			const url = order.acquirer_info['Server URL'] + 'Refund';
			const payload = {
				key: order.acquirer_info.key,
				map_order_id: order.acquirer_transaction_id,
				amount: refundAmount,
			};
			const response = await axios.post(url, payload, {
				headers: { 'Content-Type': 'application/json' },
				metadata: {
					reqId: reqId,
					order: order,
					name: AcqName.themap,
					type: Type.seamless,
					steps: Steps.refund,
					evaluateResponse: (responseData) => {
						const isFailed = responseData?.Success !== true;
						return {
							customStatusCode: isFailed ? StepStatus.REFUND_FAIL : StepStatus.REFUND_SUCCESS,
						};
					},
				},
			});
			const refund_result = response.data;

			let final_status;
			if (refund_result.Success === true) {
				final_status = order.amount === refundAmount ? 'REFUNDED' : 'PARTIAL_REFUNDED';
			} else {
				final_status = 'REFUND_FAILED';
			}

			return {
				success: true,
				status_code: final_status,
				payment_ref: refund_result.OrderId,
				refundid: refund_result.OrderId,
				payment_id: order.trans_id,
				raw_response: refund_result,
			};
		} catch (err) {
			console.log('Error In theMAP Refund Call :', err);
			return { status: false };
		}
	}

	/**
	 * Webhook handler for theMAP.
	 * Expects webhookData to be the Express req object.
	 */
	async webhook(webhookData) {
		try {
			const req = webhookData;
			if (req.body.Notification === 'Refund') {
				return { status: false };
			}
			let status_code;
			if (req.body.State === 'Charged' || req.body.State === 'Paid') {
				status_code = 'CAPTURED';
			} else if (req.body.State === 'Rejected') {
				status_code = 'FAIL';
			} else {
				status_code = 'PENDING';
			}

			// Acquirer-wise failure classification, gated on the rejected state only
			// (additive — the status mapping above is unchanged).
			const webhookUpdate = { status: status_code };
			if (req.body.State === 'Rejected') {
				webhookUpdate.failure_reason = normalizeFailure({
					...classifyThemapFailure(req.body),
					step: FAILURE_STEPS.WEBHOOK,
					raw: {
						State: req.body.State,
						ErrCode: req.body.ErrCode || null,
						ErrorDescription: req.body.ErrorDescription || null,
					},
				});
			}

			const order = await Order.findOneAndUpdate({ trans_id: req.body.OriginalOrderId }, webhookUpdate);

			return {
				status: true,
				order,
				status_code: status_code,
				amount: req.body.Amount,
				transaction_id: req.body.OriginalOrderId,
				pay_id: req.body.RRN,
				req_body: req.body,
			};
		} catch (error) {
			console.log('theMAP webhook error:', error);
			return { status: false };
		}
	}
}

module.exports = { ThemapSeamlessClient };

/* ---------- Helper Functions Below ---------- */

/**
 * Helper for processTransaction: handles blocking, 3DS flows, and final form response.
 */
async function createTranst(reqId, order, credential) {
	try {
		// 1. Initialize (no-op, but kept for parity)
		await helperCreateOrder(order);

		// 2. Update order with acquirer_transaction_id = order._id
		await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: order._id });

		// 3. Attempt to block payment
		const blockpay_res = await BlockPayment(reqId, order, credential);
		if (!blockpay_res.Success) {
			// Persist acquirer-wise failure classification (additive — flow unchanged).
			const failureInput = classifyThemapBlockFailure(blockpay_res);
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							...failureInput,
							raw: {
								ErrCode: blockpay_res.ErrCode || null,
								ErrorDescription: blockpay_res.ErrorDescription || null,
							},
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist theMAP createOrder failure_reason to DB:', _dbErr);
			}
			return { status: false, acquirer_down: true, ...toStatusFailureFields(failureInput) };
		}

		// 4. Handle 3DS v1 challenge
		if (
			blockpay_res.Success &&
			blockpay_res.Is3DSVer1 &&
			blockpay_res.ACSUrl &&
			blockpay_res.PaReq &&
			blockpay_res.ThreeDSKey
		) {
			const threeDsResp = await Threedscall(reqId, order, blockpay_res);
			return {
				status: true,
				type: 'POST_FORM_3DS',
				action_url: threeDsResp.html,
				form: threeDsResp.html,
			};
		}

		// 5. Handle 3DS v2 challenge
		if (
			blockpay_res.Success &&
			blockpay_res.Is3DSVer2 &&
			blockpay_res.ThreedsMethodURL &&
			blockpay_res.ThreedsMethodURLData
		) {
			return {
				status: true,
				type: 'POST_FORM_3DSV2',
				form: { ThreedsMethodURLData: blockpay_res.ThreedsMethodURLData },
				action_url: blockpay_res.ThreedsMethodURL,
				_id: order._id,
				config_loc: appUrl,
			};
		}

		// 6. No 3DS required: return a regular form post
		return {
			status: true,
			type: 'POST_FORM',
			form: order,
			credential: credential,
			action_url: `${appUrl}/core/payment/response/${order._id}`,
			acquirer_down: false,
		};
	} catch (error) {
		console.error('createTranst error:', error);
		// Our-side exception (nothing usable from the acquirer) — persist directly.
		const failureInput = {
			source: FAILURE_SOURCES.OUR_END,
			code: 'CREATE_ORDER_EXCEPTION',
			message: error.message || 'Unknown error in theMAP createOrder',
			step: FAILURE_STEPS.CREATE_ORDER,
		};
		try {
			await Order.updateOne({ _id: order._id }, { failure_reason: normalizeFailure({ ...failureInput, raw: null }) });
		} catch (_dbErr) {
			console.error('Failed to persist theMAP createOrder failure_reason to DB:', _dbErr);
		}
		return { status: false, ...toStatusFailureFields(failureInput) };
	}
}

/**
 * No-op helper that matches the original createOrder function.
 */
function helperCreateOrder(order) {
	return Promise.resolve({ status: true, SessionGUID: order._id });
}

/**
 * Fetches the current payment status from theMAP.
 */
async function paymentStatus(reqId, order, acquirerInfo) {
	try {
		const url = acquirerInfo['Server URL'] + 'getState';
		const params = new URLSearchParams({
			Key: order.acquirer_info.key,
			SessionOrderId: order.trans_id,
		});
		const response = await axios.post(url, params.toString(), {
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			metadata: {
				reqId: reqId,
				order: order,
				name: AcqName.themap,
				type: Type.seamless,
				steps: Steps.statusCheck,
				evaluateResponse: (responseData) => {
					return {
						customStatusCode: StepStatus.PAYMENT_STATUS_SUCCESS,
					};
				},
			},
		});
		return response.data;
	} catch (error) {
		console.log('paymentStatus error:', error);
		return {};
	}
}

/**
 * Attempts to block the payment before capture or 3DS flows.
 */
async function BlockPayment(reqId, order, credential) {
	try {
		let orderAmount = convertRefundAmount(order.amount, AcqName.themap, Type.seamless);

		const cardDetails = {};
		if (order?.payment_method_details?.card_details) {
			cardDetails.cardnumber = order.payment_method_details.card_details.card_number || '';
			cardDetails.exp_date = order.payment_method_details.card_details.exp_date || '';
			if (cardDetails.exp_date.includes('/')) {
				const [m, y] = cardDetails.exp_date.split('/');
				cardDetails.month = Number(m) || '';
				cardDetails.year = Number(y) || '';
			} else {
				cardDetails.month = '';
				cardDetails.year = '';
			}
			cardDetails.holder_name = order.payment_method_details.card_details.card_holder_name || '';
			cardDetails.cvv = order.payment_method_details.card_details.card_cvv || '';
		}

		let cardNumber = cardDetails.cardnumber ? cardDetails.cardnumber.replace(/\s+/g, '') : '';
		cardDetails.cardnumber = cardNumber;

		let data = {
			key: credential.key,
			credential: {
				login: '',
				password: '',
				merchant_name: '',
				merchant_password: '',
				terminal_password: credential['Terminal password'],
			},
			card: {
				pan: cardDetails.cardnumber,
				emonth: cardDetails.month,
				eyear: cardDetails.year,
				cvv: cardDetails.cvv,
				holder: cardDetails.holder_name,
				uid: '',
			},
			merchant_order_id: order.trans_id,
			amount: orderAmount,
			custom_params_rdy: {
				Email: order.customer_email,
				key1: 'value',
				key2: 'value',
				keyn: 'value',
			},
		};

		data = {
			...data,
			threeds_ver2: {
				term_url: `${appUrl}/core/payment/response/${order._id}`,
				browser_info: {
					accept_header:
						'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.9',
					color_depth: '24',
					java_enabled: true,
					javascript_enabled: true,
					language: 'ru-RU',
					height: '1080',
					width: '1920',
					timezone: '-180',
					useragent:
						'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/84.0.4147.135 YaBrowser/20.8.3.115 Yowser/2.5 Safari/537.36',
					window_height: '600',
					window_width: '500',
				},
			},
		};

		const url = credential['Server URL'] + 'Block';
		const response = await axios.post(url, data, {
			headers: { 'Content-Type': 'application/json' },
			metadata: {
				reqId: reqId,
				order: order,
				name: AcqName.themap,
				type: Type.seamless,
				steps: Steps.blockPayment,
				evaluateResponse: (responseData) => {
					return {
						customStatusCode: StepStatus.BLOCK_PAYMENT_SUCCESS,
					};
				},
			},
		});
		return response.data;
	} catch (error) {
		console.log('BlockPayment error:', error);
		// Surface a genuine acquirer error body (when theMAP replied with an HTTP
		// error) so createTranst can classify ACQUIRER vs OUR_END. Additive only.
		return {
			Success: false,
			ErrCode: error.response?.data?.ErrCode,
			ErrorDescription: error.response?.data?.ErrorDescription,
		};
	}
}

/**
 * Captures or finalizes the charge when needed.
 */
async function chargePayment(reqId, order) {
	try {
		let orderAmount = convertRefundAmount(order.amount, AcqName.themap, Type.seamless);

		const url = order.acquirer_info['Server URL'] + 'Charge';
		const payload = {
			key: order.acquirer_info.key,
			map_order_id: order.trans_id,
			amount: orderAmount,
		};
		const response = await axios.post(url, payload, {
			headers: { 'Content-Type': 'application/json' },
			metadata: {
				reqId: reqId,
				order: order,
				name: AcqName.themap,
				type: Type.seamless,
				steps: Steps.charge,
				evaluateResponse: (responseData) => {
					return {
						customStatusCode: StepStatus.CHARGE_PAYMENT_SUCCESS,
					};
				},
			},
		});
		return response.data;
	} catch (error) {
		console.log('chargePayment error:', error);
		return { Success: false };
	}
}

/**
 * Unblocks the payment if capture fails.
 */
async function UnBlockPayment(reqId, order, credential) {
	try {
		let orderAmount = convertRefundAmount(order.amount, AcqName.themap, Type.seamless);

		const url = credential['Server URL'] + 'Unblock';
		const payload = {
			key: order.acquirer_info.key,
			map_order_id: order.trans_id,
			amount: orderAmount,
		};
		const response = await axios.post(url, payload, {
			headers: { 'Content-Type': 'application/json' },
			metadata: {
				reqId: reqId,
				order: order,
				name: AcqName.themap,
				type: Type.seamless,
				steps: Steps.createOrder,
				evaluateResponse: (responseData) => {
					return {
						customStatusCode: StepStatus.UNBLOCK_PAYMENT_SUCCESS,
					};
				},
			},
		});
		return response.data;
	} catch (error) {
		console.log('UnBlockPayment error:', error);
		return {};
	}
}

/**
 * Handles the 3DS v1 challenge request.
 */
async function Threedscall(reqId, order, blockRes) {
	try {
		const url = blockRes.ACSUrl;
		const params = new URLSearchParams({
			TermUrl: `${appUrl}/core/payment/response/${order._id}`,
			MD: blockRes.ThreeDSKey,
			PaReq: blockRes.PaReq,
		});
		const response = await axios.post(url, params.toString(), {
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			metadata: {
				reqId: reqId,
				order: order,
				name: AcqName.themap,
				type: Type.seamless,
				steps: Steps.threeDSCall,
				evaluateResponse: (responseData) => {
					return {
						customStatusCode: StepStatus.THREE_DS_CALL_SUCCESS,
					};
				},
			},
		});
		const contentType = response.headers['content-type'];
		if (contentType?.includes('text/html')) {
			return { success: false, message: 'Received HTML response instead of expected data', html: response.data };
		} else {
			return response.data;
		}
	} catch (error) {
		console.log('Threedscall error:', error);
		return {};
	}
}

/**
 * Handles the 3DS challenge response (v1, v2, or CRes).
 */
async function BlockThreeDs(reqId, order, blockRes, ver) {
	try {
		const data = { Key: order.acquirer_info.key, OrderId: order.trans_id };
		if (ver === 'version1') {
			data.PaRes = blockRes.PaRes;
		} else if (ver === 'cres') {
			data.CRes = blockRes.cres;
		}

		const url = order.acquirer_info['Server URL'] + 'Block3DS';
		const params = new URLSearchParams(data);
		const response = await axios.post(url, params.toString(), {
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			metadata: {
				reqId: reqId,
				order: order,
				name: AcqName.themap,
				type: Type.seamless,
				steps: Steps.blockThreeDs,
				evaluateResponse: (responseData) => {
					return {
						customStatusCode: StepStatus.BLOCK_THREE_DS_SUCCESS,
					};
				},
			},
		});
		const resp = response.data;

		if (ver === 'version2') {
			if (resp.ACSUrl && resp.CReq) {
				// 3DS v2 challenge
				const ACSResponse = await ACSUrl(reqId, order, resp);
				if (ACSResponse.html) {
					return { html: ACSResponse.html, type: 'ACSAuth' };
				}
			}
			return resp;
		} else {
			return resp;
		}
	} catch (error) {
		console.log('BlockThreeDs error:', error);
		return {};
	}
}

/**
 * Posts the CReq payload to the ACS for 3DS v2.
 */
async function ACSUrl(reqId, order, blockRes) {
	try {
		const url = blockRes.ACSUrl;
		const params = new URLSearchParams({ creq: blockRes.CReq });
		const httpsAgent = new https.Agent({ rejectUnauthorized: false });
		const response = await axios.post(url, params.toString(), {
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			metadata: {
				reqId: reqId,
				order: order,
				name: AcqName.themap,
				type: Type.seamless,
				steps: Steps.createOrder,
				evaluateResponse: (responseData) => {
					return {
						customStatusCode: StepStatus.ACSURL_SUCCESS,
					};
				},
			},
			httpsAgent: httpsAgent,
		});
		const contentType = response.headers['content-type'];
		if (contentType?.includes('text/html')) {
			return { success: true, message: 'Received HTML response instead of expected data', html: response.data };
		} else {
			return response.data;
		}
	} catch (error) {
		console.log('ACSUrl error:', error);
		return {};
	}
}

/**
 * Captures a previously authorized payment or releases block if needed.
 */
async function finalCharge(reqId, order, acquirerInfo) {
	try {
		const chargeResponse = await chargePayment(reqId, order);
		let statuspayment = {};
		if (chargeResponse.Success) {
			statuspayment = await paymentStatus(reqId, order, acquirerInfo);
		} else {
			await UnBlockPayment(reqId, order, order.acquirer_info);
			statuspayment = await paymentStatus(reqId, order, acquirerInfo);
		}
		return statuspayment;
	} catch (error) {
		console.log('finalCharge error:', error);
		return {};
	}
}
