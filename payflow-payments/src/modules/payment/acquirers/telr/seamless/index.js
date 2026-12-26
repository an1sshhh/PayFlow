const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { FAILURE_SOURCES, FAILURE_STEPS, normalizeFailure } = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

class TelrSeamlessClient extends IAcquirerClient {

	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			const billing_details = order.billing_details;
			const data = {
				ivp_method: 'create',
				ivp_source: 'Transparent JS SDK Test Page',
				ivp_store: credential.STORE_ID,
				ivp_authkey: credential.AUTH_KEY,
				ivp_cart: '',
				ivp_test: credential.TEST,
				ivp_framed: 2,
				ivp_amount: order.amount,
				ivp_lang: 'en',
				ivp_currency: order.curr_code,
				ivp_desc: 'Transaction from Transparent SDK test Link',
				return_auth: appUrl + '/core/payment/response/' + order._id,
				return_can: appUrl + '/core/payment/response/' + order._id,
				return_decl: appUrl + '/core/payment/response/' + order._id,
				bill_fname: order.customer_first_name,
				bill_sname: order.customer_last_name,
				bill_addr1: billing_details.address.line1,
				bill_addr2: billing_details.address.line2,
				bill_city: billing_details.address.city,
				bill_region: billing_details.address.state,
				bill_zip: billing_details.address.postal_code,
				bill_country: billing_details.address.country,
				bill_email: billing_details.email,
				bill_tel: billing_details.phone,
				ivp_paymethod: 'card',
				card_token: '41DD29E6F9D04D52AA02DFB349309E0F1971898CDA3CC574E538AE9FD16E469E',
				repeat_amount: '',
				repeat_period: '',
				repeat_interval: '',
				repeat_start: '',
				repeat_term: '',
				repeat_final: '',
			};

			try {
				const response = await axios.post(credential.URL, data, {
					headers: {
						'Content-Type': 'application/json',
					},
					metadata: {
						reqId: reqId,
						order: order,
						name: AcqName.telr,
						type: Type.seamless,
						steps: Steps.createOrder,
					},
				});

				if (response.data.status && response.data.order && response.data.order.ref && response.data.order.url) { //NOSONAR
					return {
						status: true,
						type: viewTypes.REDIRECT,
						acquirer_transaction_id: response.data.order.ref.trim(),
						action_url: response.data.order.url.trim(),
					};
				} else {
					// Telr answered but gave no order ref/url — a synchronous refusal
					// (error body present) or a malformed response (no error body).
					const telrError = response.data?.error || null;
					try {
						await Order.updateOne(
							{ _id: order._id },
							{
								failure_reason: normalizeFailure({
									source: telrError ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
									code: telrError?.code || null,
									// Telr create errors are proprietary (E-codes, not ISO 8583) — always pass an explicit message
									message: telrError?.message || telrError?.note || 'Error Occurred in processing transaction',
									step: FAILURE_STEPS.CREATE_ORDER,
									raw: telrError ? { message: telrError.message || null, note: telrError.note || null } : null,
								}),
							}
						);
					} catch (_dbErr) {
						console.error('Failed to persist Telr createOrder failure_reason to DB:', _dbErr);
					}
					return {
						status: false,
						type: viewTypes.RENDER,
						render_data: {
							view_name: 'error',
							message: 'Error Occurred in processing transaction',
						},
					};
				}
			} catch (axiosError) {
				console.log('Error', axiosError);
				// Telr rejected the request (error body) → ACQUIRER; network/no response → OUR_END.
				const telrError = axiosError.response?.data?.error || null;
				try {
					await Order.updateOne(
						{ _id: order._id },
						{
							failure_reason: normalizeFailure({
								source: telrError ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
								code: telrError?.code || String(axiosError.response?.status || 'CREATE_ORDER_EXCEPTION'),
								message: telrError?.message || telrError?.note || axiosError.message || 'Telr payment failed',
								step: FAILURE_STEPS.CREATE_ORDER,
								raw: telrError ? { message: telrError.message || null, note: telrError.note || null } : null,
							}),
						}
					);
				} catch (_dbErr) {
					console.error('Failed to persist Telr createOrder failure_reason to DB:', _dbErr);
				}
				return {
					status: false,
					type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						message: 'Telr payment failed',
					},
				};
			}
		} catch (e) {
			console.log('Error in createOrder telr seamless', e);
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							source: FAILURE_SOURCES.OUR_END,
							code: 'CREATE_ORDER_EXCEPTION',
							message: e.message || 'Telr payment initialization failed',
							step: FAILURE_STEPS.CREATE_ORDER,
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist Telr createOrder failure_reason to DB:', _dbErr);
			}
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					message: 'Telr payment initialization failed',
				},
			};
		}
	}
}

module.exports = { TelrSeamlessClient };
