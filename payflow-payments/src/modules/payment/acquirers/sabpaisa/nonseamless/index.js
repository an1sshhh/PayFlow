const crypto = require('crypto');

const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const {
	FAILURE_SOURCES,
	FAILURE_STEPS,
	describeIso8583,
	normalizeFailure,
	toStatusFailureFields,
} = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

// SabPaisa terminal failure statuses (enquiry `status`/`sabPaisaRespCode`).
const SABPAISA_FAILURE_STATUSES = ['FAILED', 'FAIL', 'ABORTED', 'NOTPAID', 'NOT_PAID'];

/**
 * True when a SabPaisa enquiry/webhook payload reports a terminal failure
 * state. Exact-matches the known failure keywords so pending/success
 * responses (and free-text message fields) never classify as failures.
 * @param {object} spresp - SabPaisa response payload
 * @returns {boolean}
 */
function isSabpaisaFailure(spresp = {}) {
	return [spresp.status, spresp.sabpaisaTxnStatus, spresp.sabPaisaRespCode, spresp.statusCode].some((value) =>
		SABPAISA_FAILURE_STATUSES.includes(
			String(value || '')
				.trim()
				.toUpperCase()
		)
	);
}

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * SabPaisa response. ABORTED means the customer abandoned/cancelled the
 * payment (USER); FAILED/NOTPAID are acquirer/bank declines (ACQUIRER).
 * SabPaisa bank codes may be ISO 8583, so the shared classifier backfills a
 * description when SabPaisa sends no message; proprietary codes always get an
 * explicit message. Step is '3DS' for authentication-related declines,
 * otherwise 'AUTHORIZATION'.
 * @param {object} spresp - SabPaisa response payload
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifySabpaisaFailure(spresp = {}) {
	const statusText = String(spresp.status || spresp.sabpaisaTxnStatus || spresp.sabPaisaRespCode || '')
		.trim()
		.toUpperCase();
	const code =
		spresp.bankErrorCode || spresp.sabpaisaErrorCode || spresp.statusCode || spresp.sabPaisaRespCode || null;
	const acquirerMessage = spresp.bankMessage || spresp.sabpaisaMessage || null;
	const message = acquirerMessage || describeIso8583(code).message || spresp.status || 'SabPaisa transaction failed';
	const is3dsFailure =
		['T0', 'T2'].includes(String(code)) || /3-?d(s|\s?secure)|authenticat|otp/i.test(acquirerMessage || '');
	return {
		source: statusText === 'ABORTED' ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
		code,
		message,
		step: is3dsFailure ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.AUTHORIZATION,
	};
}

class SabpaisaNonSeamlessClient extends IAcquirerClient {

	async createOrder(reqId, order, merchantInfo, credential) {
		let spURL = null;
		try {
			let forChecksumString = Buffer.from(
				'Add' +
					'mumbai' +
					'Email' +
					order.customer_email +
					'amountTypechannelIdcontactNo' +
					order.customer_mobile +
					'failureURL' +
					appUrl +
					'/core/payment/response/' +
					order._id +
					'firstName' +
					order.customer_first_name +
					'grNumberlstName' +
					order.customer_last_name +
					'midNameparam1param2param3param4pass' +
					credential.Password +
					'programIdru' +
					appUrl +
					'/core/payment/response/' +
					order._id +
					'semstudentUintxnId' +
					order.trans_id +
					'udf10udf11udf12udf13udf14udf15udf16udf17udf18udf19udf20udf5udf6udf7udf8udf9usern' +
					credential.Username,
				'utf-8'
			).toString('utf-8');
			while (forChecksumString.includes('â')) {
				forChecksumString = forChecksumString.replace('â', '');
			}
			const checksumString = this.checksum(credential.Authentication_Key, forChecksumString);
			spURL = Buffer.from(
				'?clientName=' +
					credential.Client_Code +
					'​&prodCode=&usern=' +
					credential.Username +
					'​&pass=' +
					credential.Password +
					'&amt=​' +
					Number(order.amount) +
					'​&txnId=' +
					order.trans_id +
					'​&firstName=' +
					order.customer_first_name +
					'​&lstName=' +
					order.customer_last_name +
					'&contactNo=' +
					order.customer_mobile +
					'​&Email=' +
					order.customer_email +
					'​&Add=' +
					'mumbai' +
					'​&ru=' +
					appUrl +
					'/core/payment/response/' +
					order._id +
					'​&failureURL=' +
					appUrl +
					'/core/payment/response/' +
					order._id +
					'&checkSum=' +
					checksumString,
				'utf-8'
			).toString('utf-8');
			while (spURL.includes('â')) {
				spURL = spURL.replace('â', '');
			}
			spURL = credential.URL + spURL;

			while (spURL.includes('+')) {
				spURL = spURL.replace('+', '%2B');
			}

			if (spURL) {
				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					actionUrl: spURL.replace(/\u200B/g, '').replace(/ /g, ''),
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: spURL.replace(/\u200B/g, '').replace(/ /g, ''),
						data: { action_url: spURL.replace(/\u200B/g, '').replace(/ /g, '') },
					},
					acquirer_type: AcqName.sabpaisa + '_' + Type.nonseamless,
				};
			} else {
				const failure = {
					source: FAILURE_SOURCES.OUR_END,
					code: 'CREATE_ORDER_FAILED',
					message: 'Failed to create payment URL',
					step: FAILURE_STEPS.CREATE_ORDER,
				};
				// Persist failure classification directly — some createOrder callers
				// do not persist the flat failure_* fields from the return object.
				try {
					await Order.updateOne({ _id: order._id }, { failure_reason: normalizeFailure(failure) });
				} catch (_dbErr) {
					console.error('Failed to persist Sabpaisa createOrder failure_reason to DB:', _dbErr);
				}
				return {
					success: false,
					message: 'Failed to create payment URL',
					acquirer_down: false,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: 'Create Order Failed.',
					},
					...toStatusFailureFields(failure),
				};
			}
		} catch (err) {
			console.error('Error in Sabpaisa createOrder:', err);
			const message = err.message || 'Unknown error with Sabpaisa';

			// SabPaisa createOrder builds a redirect URL locally (no acquirer call),
			// so any exception here is on our end.
			const failure = {
				source: FAILURE_SOURCES.OUR_END,
				code: 'CREATE_ORDER_EXCEPTION',
				message,
				step: FAILURE_STEPS.CREATE_ORDER,
			};
			// Persist failure classification directly — some createOrder callers
			// do not persist the flat failure_* fields from the return object.
			try {
				await Order.updateOne({ _id: order._id }, { failure_reason: normalizeFailure(failure) });
			} catch (_dbErr) {
				console.error('Failed to persist Sabpaisa createOrder failure_reason to DB:', _dbErr);
			}

			return {
				success: false,
				message,
				acquirer_down: true,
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
		return new Promise((resolve, reject) => {
			const options = {
				method: 'GET',
				url:
					order.acquirer_info.STATUS_URL +
					'?clientCode=' +
					order.acquirer_info.Client_Code +
					'&clientXtnId=' +
					order.trans_id +
					'&resultType=json',
				headers: {},
				metadata: { reqId, order, name: AcqName.sabpaisa, type: Type.nonseamless, steps: Steps.statusCheck },
			};

			axios
				.get(options.url, {
					headers: options.headers,
					metadata: options.metadata,
				})
				.then((response) => {
					try {
						const spresp = response.data;

						// Acquirer-wise failure classification: only for terminal failure
						// states — pending/success responses never emit failure_* fields.
						let failureDetails = {};
						if (isSabpaisaFailure(spresp)) {
							failureDetails = toStatusFailureFields(classifySabpaisaFailure(spresp));
						}

						const resp = {
							success: true,
							data: {
								status_code: spresp.sabPaisaRespCode,
								payment_ref: spresp.clientTxnId,
								payment_method: spresp.paymentMode,
								acquirer_transaction_id: spresp.txnId,
								message: spresp.status,
								raw_response: spresp,
								...failureDetails,
							},
						};
						resolve(resp);
					} catch (err) {
						reject({ //NOSONAR
							success: false,
							message: err.message || 'Status check failed',
							acquirer_down: false,
							render_type: viewTypes.RENDER,
							render_data: {
								view_name: 'error',
								action_url: '',
								form_fields: {},
								method: 'GET',
								errormsg: 'Sabpaisa Status Check Failed',
							},
						});
					}
				})
				.catch((err) => {
					console.error('Error in Sabpaisa statusCheck:', err);
					const message = err.response?.data?.message || err.message || 'Unknown error during Sabpaisa status check';
					const acquirerDown = err.isAxiosError && !err.response;

					reject({ //NOSONAR
						success: false,
						message,
						acquirer_down: acquirerDown || true,
						render_type: viewTypes.RENDER,
						render_data: {
							view_name: 'error',
							action_url: '',
							form_fields: {},
							method: 'GET',
							errormsg: 'Sabpaisa Status Check Failed',
						},
					});
				});
		});
	}
	checksum(key, data) {
		const hmac = crypto.createHmac('sha256', key);
		hmac.update(data);
		return hmac.digest('hex');
	}
}

module.exports = { SabpaisaNonSeamlessClient };
