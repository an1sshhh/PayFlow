const crypto = require('crypto');

const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { FAILURE_SOURCES, FAILURE_STEPS, normalizeFailure, toStatusFailureFields } = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

// Instapay RESPONSE_CODE values that mean success — never classified as failure.
const INSTAPAY_SUCCESS_CODES = ['0', '00', '000'];
// Text signals in PG_TXN_MESSAGE. Instapay codes are proprietary (not ISO 8583),
// so classification is driven by the human-readable message, guarded so that
// success/pending responses never emit failure_* fields.
const INSTAPAY_SUCCESS_PATTERN = /success|captur|approv|paid/i;
const INSTAPAY_PENDING_PATTERN = /pending|in.?progress|initiat|await|processing/i;
const INSTAPAY_FAILURE_PATTERN =
	/fail|declin|reject|cancel|expir|void|timeout|drop|abort|insufficient|do\s?not\s?hono|blocked|fraud|invalid|incorrect|not\s?permitted/i;
const INSTAPAY_USER_PATTERN = /cancel|abort/i;
const INSTAPAY_3DS_PATTERN = /3-?d(s|\s?secure)|authenticat|otp/i;

/**
 * Returns true only when the Instapay status response is a terminal failure.
 * Success codes/messages and pending messages never classify as failure, so
 * the generic clear-on-success in the persistence layer keeps working.
 * @param {object} qikresp - Instapay status response ({ RESPONSE_CODE, PG_TXN_MESSAGE, ... })
 * @returns {boolean}
 */
function isInstapayTerminalFailure(qikresp = {}) {
	const code = qikresp.RESPONSE_CODE != null ? String(qikresp.RESPONSE_CODE) : '';
	if (INSTAPAY_SUCCESS_CODES.includes(code)) {
		return false;
	}
	const text = String(qikresp.PG_TXN_MESSAGE || '');
	if (INSTAPAY_SUCCESS_PATTERN.test(text) || INSTAPAY_PENDING_PATTERN.test(text)) {
		return false;
	}
	return INSTAPAY_FAILURE_PATTERN.test(text);
}

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * Instapay status response. RESPONSE_CODE is proprietary, so an explicit
 * message is always passed. Source is USER when Instapay reports a customer
 * cancellation; step is '3DS' for authentication/OTP failures, otherwise
 * 'AUTHORIZATION'.
 * @param {object} qikresp - Instapay status response ({ RESPONSE_CODE, PG_TXN_MESSAGE, ... })
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyInstapayFailure(qikresp = {}) {
	const code = qikresp.RESPONSE_CODE != null ? String(qikresp.RESPONSE_CODE) : null;
	const message = qikresp.PG_TXN_MESSAGE || null;
	const is3dsFailure = INSTAPAY_3DS_PATTERN.test(message || '');
	return {
		source: INSTAPAY_USER_PATTERN.test(message || '') ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
		code,
		message: message || 'Instapay transaction failed',
		step: is3dsFailure ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.AUTHORIZATION,
	};
}

class InstapaySeamlessClient extends IAcquirerClient {
	/**
	 * Instapay seamless createOrder (handles processTransaction logic).
	 * Returns a POST_FORM payload for Instapay.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			const paymentType = order.payment_method_details.type;
			let data = {
				PAY_ID: credential.PAYID,
				ORDER_ID: order.trans_id,
				RETURN_URL: appUrl + '/core/payment/response/' + order._id,
				CUST_PHONE: order.customer_mobile,
				CUST_EMAIL: order.customer_email,
				AMOUNT: Number(order.amount) * 100,
				CURRENCY_CODE: 356,
			};

			switch (paymentType) {
				case 'NETBANKING':
					data.PAYMENT_TYPE = 'NB';
					data.MOP_TYPE = merchantInfo.services.banks.methods[order.payment_method_details.bank_code].mopcode;
					break;
				case 'UPI':
					data.PAYMENT_TYPE = 'UP';
					data.PAYER_ADDRESS = order.payment_method_details.upi.vpa;
					data.MOP_TYPE = 'UP';
					break;
				case 'WL':
					data.PAYMENT_TYPE = 'WL';
					data.MOP_TYPE = merchantInfo.services.wallets.methods[order.payment_method_details.provider].mopcode;
					break;
				default:
					data.PAYMENT_TYPE = 'CARD';
					data.CARD_NUMBER = order.payment_method_details.card_details.card_number;
					data.CARD_EXP_DT =
						order.payment_method_details.card_details.exp_date.split('/')[0] +
						'20' +
						order.payment_method_details.card_details.exp_date.split('/')[1];
					data.CVV = order.payment_method_details.card_details.card_cvv;
					data.CARD_HOLDER_NAME = order.payment_method_details.card_details.card_holder_name;
					break;
			}

			const hashdata = await this.generateHash(data, credential.SALT, credential.SECRETKEY);
			const formdata = {
				PAY_ID: credential.PAYID,
				ENCDATA: hashdata,
			};

			if (hashdata) {
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: formdata,
					action_url: credential.URL,
				};
			} else {
				// createOrder never calls Instapay (it only builds the encrypted POST
				// form), so a hash failure is our-side, not an acquirer decline.
				const failureInput = {
					source: FAILURE_SOURCES.OUR_END,
					code: 'HASH_GENERATION_FAILED',
					message: 'Instapay hash generation failed',
					step: FAILURE_STEPS.CREATE_ORDER,
				};
				// Persist failure classification directly — some createOrder callers
				// do not persist the flat failure_* fields from the return object.
				try {
					await Order.updateOne({ _id: order._id }, { failure_reason: normalizeFailure(failureInput) });
				} catch (_dbErr) {
					console.error('Failed to persist Instapay createOrder failure_reason to DB:', _dbErr);
				}
				return { status: false, ...toStatusFailureFields(failureInput) };
			}
		} catch (e) {
			console.log('Error in Instapay createOrder:', e);
			const failureInput = {
				source: FAILURE_SOURCES.OUR_END,
				code: 'CREATE_ORDER_EXCEPTION',
				message: e.message || 'Instapay order creation failed',
				step: FAILURE_STEPS.CREATE_ORDER,
			};
			// Persist failure classification directly — some createOrder callers
			// do not persist the flat failure_* fields from the return object.
			try {
				await Order.updateOne({ _id: order._id }, { failure_reason: normalizeFailure(failureInput) });
			} catch (_dbErr) {
				console.error('Failed to persist Instapay createOrder failure_reason to DB:', _dbErr);
			}
			return { status: false, ...toStatusFailureFields(failureInput) };
		}
	}

	/**
	 * Checks Instapay transaction status.
	 */
	async statusCheck(reqId, order, credential) {
		try {
			const postData = {
				PAY_ID: order.acquirer_info.PAYID,
				ORDER_ID: order.trans_id,
				AMOUNT: order.amount,
				TXNTYPE: 'STATUS',
				CURRENCY_CODE: 356,
			};
			const phash_string =
				'AMOUNT=' +
				postData.AMOUNT +
				'~CURRENCY_CODE=' +
				postData.CURRENCY_CODE +
				'~ORDER_ID=' +
				postData.ORDER_ID +
				'~PAY_ID=' +
				postData.PAY_ID +
				'~TXNTYPE=STATUS' +
				order.acquirer_info.SALT;

			const hash = crypto.createHash('sha256').update(phash_string).digest('hex').toUpperCase();
			postData.HASH = hash;

			const response = await axios.post(order.acquirer_info.STATUS_CHECK_URL, postData, {
				headers: {
					Authentication: hash,
					'Content-Type': 'application/json',
				},
				metadata: {
					reqId: reqId,
					order: order,
					name: AcqName.instapay,
					type: Type.seamless,
					steps: Steps.statusCheck,
				},
			});

			const qikresp = response.data;

			// Acquirer-wise failure classification: only for terminal failure
			// responses. Success/pending responses never produce failure_* fields.
			let failureDetails = {};
			if (isInstapayTerminalFailure(qikresp)) {
				failureDetails = toStatusFailureFields(classifyInstapayFailure(qikresp));
			}

			return {
				status: true,
				status_code: qikresp.RESPONSE_CODE,
				payment_ref: qikresp.ORIG_TXN_ID,
				payment_type: qikresp.PAYMENT_TYPE,
				payment_id: qikresp.TXN_ID,
				message: qikresp.PG_TXN_MESSAGE,
				raw_response: qikresp,
				...failureDetails,
			};
		} catch (e) {
			console.log('Error in Instapay statusCheck:', e);
			return { status: false, message: e.message };
		}
	}

	/**
	 * Helper: Generates encrypted hash for Instapay.
	 */
	async generateHash(parameters, salt, secret) {
		try {
			const sortedKeys = Object.keys(parameters).sort((a, b) => a.localeCompare(b));
			let newdata = '';
			for (const key of sortedKeys) {
				newdata += '~' + key + '=' + parameters[key];
			}
			newdata = newdata.substring(1);

			const sig = await this.encryptSignature(newdata, salt);
			const encrypted = await this.encryptRequest(sig, secret.substr(0, 32), secret.substring(0, 16));
			return encrypted;
		} catch (e) {
			console.log('Error in Instapay generateHash:', e);
			return '';
		}
	}

	/**
	 * Helper: Creates signature string.
	 */
	async encryptSignature(data, salt) {
		try {
			const hash = crypto
				.createHash('sha256')
				.update(data + salt)
				.digest('hex')
				.toUpperCase();
			return data + '~HASH=' + hash;
		} catch (e) {
			console.log('Error in Instapay encryptSignature:', e);
			return '';
		}
	}

	/**
	 * Helper: Encrypts request data using AES-256-CBC.
	 */
	async encryptRequest(data, key, iv) {
		try {
			const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);  //NOSONAR
			let encrypted = cipher.update(data, 'utf8', 'base64');
			encrypted += cipher.final('base64');
			return encrypted;
		} catch (e) {
			console.log('Error in Instapay encryptRequest:', e);
			return '';
		}
	}

	/**
	 * Helper: Decrypts response data using AES-256-CBC.
	 */
	async decryptRequest(data, key, iv) {
		try {
			const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
			let decrypted = decipher.update(data, 'base64', 'utf8');
			decrypted += decipher.final('utf8');
			return decrypted;
		} catch (e) {
			console.log('Error in Instapay decryptRequest:', e);
			return '';
		}
	}
}

module.exports = { InstapaySeamlessClient };
