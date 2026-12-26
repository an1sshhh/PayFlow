const crypto = require('crypto');

const { parseStringPromise } = require('xml2js');

const { appUrl } = require('../../../../../config');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const {
	FAILURE_SOURCES,
	FAILURE_STEPS,
	normalizeFailure,
	toStatusFailureFields,
} = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient');
const { init } = require('../utils.js');

// Demir Bank (Nestpay/EST CC5) terminal failure response values.
const DEMIR_FAILURE_RESPONSES = ['Declined', 'Error'];

// Nestpay mdStatus values that mean the 3DS authentication itself failed
// (mirrors the gate in statusCheck that blocks paymentCapture).
const DEMIR_3DS_FAILED_MD_STATUSES = ['0', '6'];

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * Demir Bank capture (`paymentCapture` result). Demir's `ProcReturnCode` is a
 * bank ISO 8583 host code, so the shared classifier backfills a description
 * when the gateway sends no `ErrMsg`. A response body from the gateway
 * (Declined / parsed CC5Response) is a genuine acquirer decline; no response
 * body means our-end/network failure.
 * @param {object} authdata - Result object returned by paymentCapture
 * @returns {{ source: string, code: string|null, message: string|null, step: string }}
 */
function classifyDemirCaptureFailure(authdata = {}) {
	const cc5 = authdata.raw_response?.CC5Response;
	const isAcquirerDecline = !!cc5 || authdata.response_code === 'Declined' || authdata.status_code === 'Declined';
	const code = cc5?.ProcReturnCode?.[0] || authdata.response_code || authdata.status_code || null;
	// When the gateway responded, prefer its ErrMsg and let the shared ISO 8583
	// map backfill from ProcReturnCode if ErrMsg is empty; otherwise use the
	// local error message (network / invalid response format).
	const message = (cc5 ? cc5.ErrMsg?.[0] : authdata.message) || null;
	return {
		source: isAcquirerDecline ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
		code,
		message,
		step: FAILURE_STEPS.CAPTURE,
	};
}

class DemirBankSeamlessClient extends IAcquirerClient {
	// Generate a random 10-character string for rnd
	generateRandomString(length = 10) {
		// For cryptographic safety, use crypto.randomBytes instead of Math.random
		const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
		const bytes = crypto.randomBytes(length);
		let result = '';
		for (let i = 0; i < length; i++) {
			result += chars[bytes[i] % chars.length];
		}
		return result;
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			return await this.buildCreateOrder(order, credential);
		} catch (err) {
			// Demir createOrder builds the hosted 3DS form locally (no acquirer
			// call), so any exception here is our-end. Persist failure_reason
			// directly — createOrder callers do not persist anything on a throw.
			const failure = {
				source: FAILURE_SOURCES.OUR_END,
				code: 'CREATE_ORDER_EXCEPTION',
				message: err.message || 'Demir createOrder failed',
				step: FAILURE_STEPS.CREATE_ORDER,
			};
			try {
				await Order.updateOne({ _id: order._id }, { failure_reason: normalizeFailure(failure) });
			} catch (_dbErr) {
				console.error('Failed to persist Demir createOrder failure_reason to DB:', _dbErr);
			}
			// Re-throw to keep the existing caller-visible behaviour unchanged
			// (this createOrder has never had a success:false return path).
			throw err;
		}
	}

	async buildCreateOrder(order, credential) {
		// Implementation for creating an order with DemirBank's seamless payment
		let order_request = {
			lang: 'en',
			clientId: credential.CLIENT_ID,
			storeType: credential.STORETYPE,
			storeKey: credential.STOREKEY,
			failUrl: appUrl + '/core/payment/response/' + order._id,
			okUrl: appUrl + '/core/payment/response/' + order._id,
			callbackUrl: appUrl + '/core/payment/response/' + order._id,
			refreshTime: '',
			hashAlgorithm: 'ver3',
			rnd: this.generateRandomString(10),
			islemtipi: credential.ISLEMTIPI,
			oid: order.trans_id,
			xid: '',
			amount: order.amount / 100,
			currency: credential.CURRENCY,
			installment: '',
			paymentType: '',
			panType: '',
			cardholderName: order.payment_method_details.card_details.card_holder_name,
			pan: order.payment_method_details.card_details.card_number,
			expiresYear: order.payment_method_details.card_details.exp_date.split('/')[1],
			expiresMonth: order.payment_method_details.card_details.exp_date.split('/')[0],
			cv2: order.payment_method_details.card_details.card_cvv,
			merchantSafeKey: '',
			merchantSafeAuthType: '',
			recurringPaymentNumber: '',
			recurringFrequencyUnit: '',
			recurringFrequency: '',
			billToName: '',
			billToStreet1: '',
			billToStreet2: '',
			billToStreet3: '',
			billToPostalCode: '',
			billToStateProv: '',
			billToCity: '',
			billToCountry: '',
			billToCompany: '',
			billToTelVoice: '',
			billToFax: '',
			billToEmail: '',
			shipToName: '',
			shipToStreet1: '',
			shipToStreet2: '',
			shipToStreet3: '',
			shipToPostalCode: '',
			shipToStateProv: '',
			shipToCity: '',
			shipToCountry: '',
			shipToCompany: '',
			shipToTelVoice: '',
			shipToFax: '',
			shipToEmail: '',
		};

		const filteredData = await init(order_request);

		return {
			success: true,
			render_type: viewTypes.RENDER,
			type: 'hidden_form_submit',
			action_url: credential['3D_URL'],
			form: filteredData,
			method: 'post',
		};
	}

	async statusCheck(reqId, order, credential) {
		// Implementation for checking the status of an order with DemirBank's seamless payment
		const responseData = order.callbackdata || {};

		if (
			(order.status === 'INPROGRESS' || order.status === 'PENDING') &&
			responseData.cavv &&
			responseData.md &&
			responseData.xid &&
			responseData.ErrMsg === '' &&
			!['0', '6'].includes(responseData.mdStatus)
		) {
			let authdata = await this.paymentCapture(reqId, order, responseData, order.acquirer_info);
			if (authdata.status && authdata.status_code != 'Declined') {
				//call status api
				return await this.statusCheckUtil(reqId, order);
			} else {
				return {
					status: false,
					message: authdata.message || 'Payment failed',
					status_code: authdata.status_code || 'FAILED',
					// Add-only failure classification: this return has no `data`
					// object, so spread the flat fields at the top level — the
					// generic layer reads them off the unsuccessful statusCheck
					// result and persists failure_reason.
					...toStatusFailureFields(classifyDemirCaptureFailure(authdata)),
				};
			}
		} else {
			const statusResult = await this.statusCheckUtil(reqId, order);
			// Add-only: when the 3DS callback reported a failed authentication
			// (mdStatus 0/6) and the status query confirmed a failure, retag the
			// failure as a 3DS-step decline with the callback's error message.
			const mdStatus = responseData.mdStatus !== undefined ? String(responseData.mdStatus) : null;
			if (mdStatus !== null && DEMIR_3DS_FAILED_MD_STATUSES.includes(mdStatus) && statusResult?.data?.failure_step) {
				statusResult.data = {
					...statusResult.data,
					...toStatusFailureFields({
						source: FAILURE_SOURCES.ACQUIRER,
						code: responseData.ProcReturnCode || statusResult.data.failure_code || mdStatus,
						message:
							responseData.mdErrorMsg ||
							responseData.ErrMsg ||
							statusResult.data.failure_message ||
							'3DS authentication failed',
						step: FAILURE_STEPS.THREE_DS,
					}),
				};
			}
			return statusResult;
		}
	}

	async statusCheckUtil(reqId, order) {
		// Input validation
		if (!(order?.['_id'] && order?.['trans_id'])) {
			return {
				success: false,
				data: {
					status_code: 'FAILED',
					message: 'Invalid order data',
					acquirer_transaction_id: order?.acquirer_transaction_id,
					payment_ref: order?._id,
					payment_type: order?.payment_method_details,
					payment_id: order?.trans_id,
					raw_response: null,
					...toStatusFailureFields({
						source: FAILURE_SOURCES.OUR_END,
						code: 'INVALID_ORDER_DATA',
						message: 'Invalid order data',
						step: FAILURE_STEPS.STATUS_CHECK,
					}),
				},
			};
		}

		const acqDetails = order.acquirer_info;

		// Validate acquirer details
		if (!(acqDetails?.API_USER && acqDetails?.PASSWORD && acqDetails?.CLIENT_ID && acqDetails?.API_URL)) {
			return {
				success: false,
				data: {
					status_code: 'FAILED',
					message: 'Missing acquirer configuration',
					acquirer_transaction_id: order?.acquirer_transaction_id,
					payment_ref: order?._id,
					payment_type: order?.payment_method_details,
					payment_id: order?.trans_id,
					raw_response: null,
					...toStatusFailureFields({
						source: FAILURE_SOURCES.OUR_END,
						code: 'MISSING_ACQUIRER_CONFIG',
						message: 'Missing acquirer configuration',
						step: FAILURE_STEPS.STATUS_CHECK,
					}),
				},
			};
		}

		const xmlData = `
        <CC5Request>
            <Name>${acqDetails.API_USER}</Name>
            <Password>${acqDetails.PASSWORD}</Password>
            <ClientId>${acqDetails.CLIENT_ID}</ClientId>
            <OrderId>${order.trans_id}</OrderId>
            <Extra>
                <ORDERSTATUS>QUERY</ORDERSTATUS>
            </Extra>
        </CC5Request>
    `;

		let options = {
			url: acqDetails.API_URL,
			body: xmlData,
			headers: {
				'Content-Type': 'application/xml',
			},
		};

		try {
			const response = await axios.post(options.url, options.body, {
				headers: options.headers,
				metadata: {
					reqId: reqId,
					order: order,
					name: AcqName.demir,
					type: Type.seamless,
					steps: Steps.statusCheck,
				},
			});

			const result = await parseStringPromise(response.data);
			const sresp = result.CC5Response || {};

			const response_code = sresp.Response?.[0] ?? '';
			const trans_id = sresp.TransId?.[0] ?? '';
			const error_message = sresp.ErrMsg?.[0] ?? '';
			const proc_return_code = sresp.ProcReturnCode?.[0] ?? '';

			// Add-only failure classification: only terminal failure responses
			// (Declined / Error) emit failure_* fields — never pending/success —
			// so the generic clear-on-success logic keeps working. ProcReturnCode
			// is a bank ISO 8583 host code; the shared classifier backfills a
			// description when Demir sends no ErrMsg.
			let failureDetails = {};
			if (DEMIR_FAILURE_RESPONSES.includes(response_code)) {
				failureDetails = toStatusFailureFields({
					source: FAILURE_SOURCES.ACQUIRER,
					code: proc_return_code || response_code,
					message: error_message || null,
					step: FAILURE_STEPS.AUTHORIZATION,
				});
			}

			const status_response_payload = {
				success: true,
				data: {
					status_code: response_code,
					message: error_message || 'Payment status checked successfully',
					acquirer_transaction_id: order.acquirer_transaction_id,
					payment_ref: order._id,
					payment_type: 'CARD',
					payment_id: trans_id,
					raw_response: result,
					...failureDetails,
				},
			};
			return status_response_payload;
		} catch (error) {
			return {
				success: false,
				data: {
					status_code: 'FAILED',
					message: 'Network error during status check',
					acquirer_transaction_id: order?.acquirer_transaction_id,
					payment_ref: order?._id,
					payment_type: order?.payment_method_details,
					payment_id: order?.trans_id,
					raw_response: error,
					...toStatusFailureFields({
						source: FAILURE_SOURCES.OUR_END,
						code: String(error?.response?.status || 'STATUS_CHECK_EXCEPTION'),
						message: error?.message || 'Network error during status check',
						step: FAILURE_STEPS.STATUS_CHECK,
					}),
				},
			};
		}
	}

	async paymentCapture(reqId, order, response, credential) {
		// Implementation for capturing payment with DemirBank's seamless payment
		console.log('DemirBankSeamlessClient.paymentCapture()', { reqId, order, response, credential });
		//order.amount should be divisible by 100
		const amount = (order.amount / 100).toFixed(2);

		console.log('DemirBank Seamless Payment Capture Data:', amount);

		const xmlData = `<?xml version="1.0" encoding="UTF-8"?>
										<CC5Request>
											<Name>${credential.API_USER}</Name>
											<Password>${credential.PASSWORD}</Password>
											<ClientId>${credential.CLIENT_ID}</ClientId>
											<OrderId>${order.trans_id}</OrderId>
											<GroupId></GroupId>
											<Mode>P</Mode>
											<Type>${credential.ISLEMTIPI}</Type>
											<Number>${response.md}</Number> 
											<PayerTxnId>${response.xid}</PayerTxnId>
											<PayerSecurityLevel>${response.eci}</PayerSecurityLevel>
											<PayerAuthenticationCode>${response.cavv}</PayerAuthenticationCode>
											<Total>${amount}</Total> 
											<Currency>${credential.CURRENCY}</Currency>
											<Extra></Extra>
        						</CC5Request>`;

		let options = {
			url: credential.API_URL,
			body: xmlData,
			headers: {
				'Content-Type': 'application/xml',
			},
		};

		try {
			const paymentResponse = await axios.post(options.url, options.body, {
				headers: options.headers,
				metadata: { reqId, order, name: AcqName.demir, type: Type.seamless, steps: Steps.captureOrder },
			});
			console.log('DemirBank Payment Capture Response:', paymentResponse.data);

			// Parse XML response
			const result = await parseStringPromise(paymentResponse.data);

			const CC5Response = result.CC5Response;
			if (!CC5Response) {
				return {
					status: false,
					message: 'Invalid response format',
				};
			}

			const response_code = CC5Response.Response ? CC5Response.Response[0] : '';
			const error_message = CC5Response.ErrMsg ? CC5Response.ErrMsg[0] : '';
			const trans_id = CC5Response.TransId ? CC5Response.TransId[0] : '';
			const auth_code = CC5Response.AuthCode ? CC5Response.AuthCode[0] : '';

			if (response_code === 'Approved') {
				return {
					status: true,
					message: 'paymentCapture successful',
					transaction_id: trans_id,
					auth_code: auth_code,
					raw_response: result,
				};
			} else {
				return {
					status: false,
					message: error_message || 'paymentCapture failed',
					response_code: response_code,
					raw_response: result,
				};
			}
		} catch (error) {
			console.orderlog(order._id, 'paymentCapture', { body: error });
			return {
				status: false,
				message: 'Network error during paymentCapture',
			};
		}
	}

	webhook(reqId, order, credential) {
		// Implementation for handling webhook notifications from DemirBank's seamless payment
		console.log('DemirBankSeamlessClient.webhook()', { reqId, order, credential });
		return {
			success: true,
			render_type: viewTypes.JSON,
			render_data: {
				status: 'webhook received', // Example status, should be replaced with actual logic
				message: 'Webhook processed successfully',
			},
		};
	}

	async refund(reqId, order, credential) {
		try {
			console.log('DemirBankSeamlessClient.refund()', { reqId, order, credential });
			const amount = (order.amount / 100).toFixed(2);

			const xmlData = `<CC5Request>
													<Name>${credential.API_USER}</Name>
													<Password>${credential.PASSWORD}</Password>
													<ClientId>${credential.CLIENT_ID}</ClientId>
													<Type>Credit</Type>
													<OrderId>${order.trans_id}</OrderId>
													<Total>${amount}</Total>
        							</CC5Request>`;

			let options = {
				url: credential.API_URL,
				body: xmlData,
				headers: {
					'Content-Type': 'application/xml',
				},
			};
			console.log('DemirBank Seamless Refund Request:', options);

			const response = await axios.post(options.url, options.body, {
				headers: options.headers,
				metadata: { reqId, order, name: AcqName.demir, type: Type.seamless, steps: Steps.refundOrder },
			});

			const result = await parseStringPromise(response.data);
			const CC5Response = result.CC5Response;

			console.log('DemirBank Refund Response:', CC5Response);

			let final_status;
			if (CC5Response.Response && CC5Response.Response[0] === 'Approved') {
				final_status = 'REFUNDED';
			} else if (CC5Response.Response && CC5Response.Response[0] === 'Declined') {
				final_status = 'REFUND_FAILED';
			} else {
				final_status = 'REFUND_PENDING';
			}

			return {
				success: true,
				status_code: final_status,
				err_message: CC5Response.ErrMsg ? CC5Response.ErrMsg[0] : '',
				payment_ref: CC5Response.TransId ? CC5Response.TransId[0] : '',
				payment_id: order.trans_id,
				raw_response: result,
			};
		} catch (err) {
			console.log('Error In DemirBank Refund Call :', err);
			return {
				success: false,
				status_code: 'REFUND_FAILED',
				err_message: err?.message || 'Refund error',
				payment_ref: '',
				payment_id: order?.trans_id,
				raw_response: err,
			};
		}
	}
}

module.exports = { DemirBankSeamlessClient };
