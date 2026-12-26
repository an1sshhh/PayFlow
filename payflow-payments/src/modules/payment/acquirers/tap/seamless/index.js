const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { StepStatus } = require('../../../../../types/stepStatus.js');
const { FAILURE_SOURCES, FAILURE_STEPS, normalizeFailure } = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

class TAPSeamlessClient extends IAcquirerClient {

	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			const cardDetails = order.payment_method_details.card_details;
			const expDateClean = cardDetails.exp_date.replace(/\s+/g, '');
			if (!expDateClean.includes('/')) {
				throw new Error('Invalid expiration date format');
			}
			const [month, yearSuffix] = expDateClean.split('/');
			const year = '20' + yearSuffix;

			const tapRequest = {
				amount: Number(order.amount) / 100,
				currency: order.curr_code.toUpperCase(),
				customer_initiated: true,
				threeDSecure: true,
				save_card: false,
				description: order.desc,
				metadata: { udf1: 'Metadata 1' },
				reference: {
					transaction: order.trans_id,
					order: order.trans_id,
				},
				receipt: { email: false, sms: false },
				customer: {
					first_name: order.customer_first_name,
					middle_name: '',
					last_name: order.customer_last_name,
					email: order.customer_email,
					phone: {
						country_code: '',
						number: order.customer_mobile,
					},
				},
				source: {
					card: {
						number: cardDetails.card_number,
						exp_month: month,
						exp_year: year,
						cvc: cardDetails.card_cvv,
						name: cardDetails.card_holder_name,
					},
				},
				post: { url: appUrl + '/core/payment/response/' + order._id },
				redirect: { url: appUrl + '/core/payment/response/' + order._id },
			};

			// Generate card token
			const cardTokenResp = await this.generateCardToken(tapRequest.source, credential);
			if (cardTokenResp?.id) {
				delete tapRequest.source.card;
				tapRequest.source.id = cardTokenResp.id;
			}

			// Capture or authorize payment
			const captureResp = await this.captureOrAuthorize(order, tapRequest, credential);

			if (captureResp?.status) {
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: tapRequest,
					action_url: credential.ORDER_URL,
				};
			} else {
				// Persist acquirer-wise failure classification (additive — status flow
				// unchanged). A TAP response body (response.code) is a genuine acquirer
				// decline; a bare `{ status: false }` from the helper's catch means our
				// exception / network error with no acquirer error body → OUR_END.
				try {
					await Order.updateOne(
						{ _id: order._id },
						{
							failure_reason: normalizeFailure({
								source: captureResp?.response?.code ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
								code: captureResp?.response?.code || null,
								// TAP response codes are proprietary (not ISO 8583) — always pass an explicit message
								message: captureResp?.response?.message || 'TAP payment failed',
								step: FAILURE_STEPS.CREATE_ORDER,
								raw: captureResp?.response
									? {
											status: captureResp.status || null,
											code: captureResp.response.code || null,
											message: captureResp.response.message || null,
										}
									: null,
							}),
						}
					);
				} catch (_dbErr) {
					console.error('Failed to persist TAP createOrder failure_reason to DB:', _dbErr);
				}
				return {
					status: false,
					type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						message: 'TAP payment failed',
					},
				};
			}
		} catch (e) {
			console.log('TAPSeamlessClient createOrder error:', e);
			// Exceptions here (validation, unexpected shapes) are our-side: OUR_END.
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							source: FAILURE_SOURCES.OUR_END,
							code: 'CREATE_ORDER_EXCEPTION',
							message: e.message || 'TAP payment failed',
							step: FAILURE_STEPS.CREATE_ORDER,
							raw: null,
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist TAP createOrder failure_reason to DB:', _dbErr);
			}
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					message: e.message || 'TAP payment failed',
				},
			};
		}
	}

	async generateCardToken(card_data, credential) {
		try {
			const response = await axios.post(credential.URL + '/tokens', card_data, {
				headers: {
					Authorization: 'Bearer ' + credential.SECRET_KEY,
					accept: 'application/json',
					'content-type': 'application/json',
				},
				metadata: {
					name: AcqName.tap,
					type: Type.seamless,
					steps: Steps.generateCardToken,
					evaluateResponse: (responseData) => {
						return {
							customStatusCode: StepStatus.GENERATE_TOKEN_SUCCESS,
						};
					},
				},
			});
			return response.data;
		} catch (err) {
			console.log('error in TAP card token api:', err);
			return { status: false };
		}
	}

	async captureOrAuthorize(order, data, credential) {
		try {
			const url = order.method === 'AUTHORIZE' ? credential.URL + '/authorize' : credential.URL + '/charges';
			const response = await axios.post(url, data, {
				headers: {
					Authorization: 'Bearer ' + credential.SECRET_KEY,
					accept: 'application/json',
					'content-type': 'application/json',
				},
				metadata: {
					...order,
					name: AcqName.tap,
					type: Type.seamless,
					steps: Steps.captureOrAuthorize,
					evaluateResponse: (responseData) => {
						return {
							customStatusCode: StepStatus.CAPTURE_AUTHORIZE_SUCCESS,
						};
					},
				},
			});
			return response.data;
		} catch (err) {
			console.log('error in TAP charge/auth api:', err);
			return { status: false };
		}
	}

	async statusCheck(reqId, order, credential) {
		// Implement TAP status check logic here
		return { status: false, message: 'TAP status check not implemented' };
	}
}

module.exports = { TAPSeamlessClient };
