const https = require('https');

const moment = require('moment-timezone');
const QRCode = require('qrcode');

const Order = require('../../../../../database/models/order.js');
const { StepStatus } = require('../../../../../types/stepStatus.js');
const { FAILURE_SOURCES, FAILURE_STEPS, normalizeFailure, toStatusFailureFields } = require('../../../failureClassifier.js');
const { Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');
const PaytmChecksum = require('../paytm_helper/PaytmChecksum.js');
const crypto = require('crypto');

/**
 * Persists failure classification directly — some createOrder callers do not
 * persist the flat failure_* fields from the return object.
 * @param {string} orderId - Order document _id
 * @param {{ source: string, code: string|null, message: string, step: string }} failureInput - Partial failure details
 */
async function persistCreateOrderFailure(orderId, failureInput) {
	try {
		await Order.updateOne({ _id: orderId }, { failure_reason: normalizeFailure(failureInput) });
	} catch (_dbErr) {
		console.error('Failed to persist Paytm QR createOrder failure_reason to DB:', _dbErr);
	}
}

class PaytmQRCodeClient extends IAcquirerClient {

	/**
	 * Creates a QR code transaction with Paytm
	 */
	async createOrder(order, merchantInfo, credential) {
		try {
			console.log('Paytm QR createOrder:', { order: order._id, merchantInfo, credential });

			const params = this._buildQRParams(order, credential);

			console.orderlog(order._id, 'Paytm QR Transaction Request ' + moment().format('YYYY-MM-DD HH:mm:ss'), {
				body: params,
			});

			const qrResult = await this._getPaytmQRData(params, credential);

			console.orderlog(order._id, 'Paytm QR Transaction Response ' + moment().format('YYYY-MM-DD HH:mm:ss'), {
				body: qrResult,
			});

			if (qrResult.status) {
				const qrData = await this._generateQRCode(qrResult.data.body.qrData, order.trans_id);

				return {
					status: true,
					step: Steps.createOrder,
					stepStatus: StepStatus.SUCCESS,
					type: 'QR_REDIRECT',
					form: qrData,
					_id: order._id,
					raw_response: qrResult,
				};
			} else {
				// Genuine Paytm rejection (resultInfo present) is an acquirer failure;
				// network/parse errors with no acquirer body are OUR_END. Paytm result
				// codes are proprietary, so the human resultMsg is passed explicitly.
				const resultInfo = qrResult.data?.body?.resultInfo;
				const failureInput = {
					source: resultInfo ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
					code: resultInfo?.resultCode != null ? String(resultInfo.resultCode) : 'QR_CREATE_FAILED',
					message: resultInfo?.resultMsg || qrResult.error || 'QR generation failed',
					step: FAILURE_STEPS.CREATE_ORDER,
				};
				await persistCreateOrderFailure(order._id, failureInput);
				return {
					status: false,
					step: Steps.createOrder,
					stepStatus: StepStatus.FAILED,
					message: 'QR generation failed',
					raw_response: qrResult,
					...toStatusFailureFields(failureInput),
				};
			}
		} catch (error) {
			console.error('Error in Paytm QR createOrder:', error);
			const failureInput = {
				source: FAILURE_SOURCES.OUR_END,
				code: 'CREATE_ORDER_EXCEPTION',
				message: error.message || 'Paytm QR order creation failed',
				step: FAILURE_STEPS.CREATE_ORDER,
			};
			await persistCreateOrderFailure(order._id, failureInput);
			return {
				status: false,
				step: Steps.createOrder,
				stepStatus: StepStatus.FAILED,
				message: error.message,
				...toStatusFailureFields(failureInput),
			};
		}
	}

	/**
	 * Checks the status of a QR transaction
	 */
	async statusCheck(order, credential, args = {}) {
		try {
			console.log('Paytm QR statusCheck:', { orderId: order._id, args: args.req?.query });

			// Handle timeout scenario
			if (args.req?.query?.timeout === 'true') {
				return {
					status: true,
					step: Steps.statusCheck,
					stepStatus: StepStatus.FAILED,
					status_code: 'TXN_FAILURE',
					amount: order.amount.toFixed(2),
					payment_ref: order.trans_id,
					payment_type: '',
					payment_id: this._generateRandomId(),
					message: 'Timeout',
					raw_response: '',
					// Terminal failure: the customer did not complete the payment
					// before the host-page session timed out.
					...toStatusFailureFields({
						source: FAILURE_SOURCES.USER,
						code: 'TIMEOUT',
						message: 'Transaction timed out before the customer completed the payment',
						step: FAILURE_STEPS.AUTHORIZATION,
					}),
				};
			}

			// Delegate to non-seamless status check for actual transaction status
			const { PaytmNonSeamlessClient } = require('../nonseamless/index.js');
			const nonSeamlessClient = new PaytmNonSeamlessClient();
			return await nonSeamlessClient.statusCheck(order, credential);
		} catch (error) {
			console.error('Error in Paytm QR statusCheck:', error);
			return {
				status: false,
				step: Steps.statusCheck,
				stepStatus: StepStatus.FAILED,
				message: error.message,
			};
		}
	}

	/**
	 * Handles webhook notifications (delegates to non-seamless)
	 */
	async webhook(webhookData, credential) {
		try {
			console.log('Paytm QR webhook:', { webhookData });

			// Delegate to non-seamless webhook handling
			const { PaytmNonSeamlessClient } = require('../nonseamless/index.js');
			const nonSeamlessClient = new PaytmNonSeamlessClient();
			return await nonSeamlessClient.webhook(webhookData, credential);
		} catch (error) {
			console.error('Error in Paytm QR webhook:', error);
			return {
				status: false,
				step: Steps.webhook,
				stepStatus: StepStatus.FAILED,
				message: error.message,
			};
		}
	}

	// Private helper methods
	_buildQRParams(order, credential) {
		return {
			mid: credential.MID,
			orderId: order.trans_id,
			amount: Number(order.amount).toFixed(2),
			businessType: 'UPI_QR_CODE',
			posId: 'S12_123',
		};
	}

	_getPaytmQRData(data, credential) {
		return new Promise((resolve) => { //NOSONAR
			console.log('Paytm QR data request:', data);

			const paytmParams = {
				body: {
					mid: data.mid,
					orderId: data.orderId,
					amount: data.amount,
					businessType: data.businessType,
					posId: data.posId,
				},
			};

			PaytmChecksum.generateSignature(JSON.stringify(paytmParams.body), credential.SECRET_KEY)
				.then((checksum) => { //NOSONAR
					paytmParams.head = {
						clientId: 'C11',
						version: 'v1',
						signature: checksum,
					};

					const postData = JSON.stringify(paytmParams);
					const options = {
						hostname: credential.API_HOST,
						port: 443,
						path: '/paymentservices/qr/create',
						method: 'POST',
						headers: {
							'Content-Type': 'application/json',
							'Content-Length': postData.length,
						},
					};

					let response = '';
					const postReq = https.request(options, (postRes) => {
						postRes.on('data', (chunk) => { //NOSONAR
							response += chunk;
						});

						postRes.on('end', () => { //NOSONAR
							try {
								console.log('Paytm QR Response:', response);
								const result = JSON.parse(response);

								if (result.body.resultInfo.resultStatus === 'SUCCESS') {
									resolve({
										status: true,
										data: result,
									});
								} else {
									resolve({
										status: false,
										data: result,
									});
								}
							} catch (parseError) {
								resolve({
									status: false,
									error: 'Invalid response format',
								});
							}
						});
					});

					postReq.on('error', (error) => {
						resolve({
							status: false,
							error: error.message,
						});
					});

					postReq.write(postData);
					postReq.end();
				})
				.catch((error) => {
					resolve({
						status: false,
						error: error.message,
					});
				});
		});
	}

	_generateQRCode(data, transId) {
		return new Promise((resolve) => {
			QRCode.toDataURL(data, (err, url) => {
				if (err) {
					resolve({
						error: err.message,
					});
				} else {
					resolve({
						src: url,
						data: data,
						query: '',
						id: transId,
					});
				}
			});
		});
	}

	_generateRandomId() {
		// Use cryptographically secure random number generator
		const min = 1000000000;
		const max = 100000000000;
		return crypto.randomInt(min, max);
	}
}

module.exports = { PaytmQRCodeClient };
