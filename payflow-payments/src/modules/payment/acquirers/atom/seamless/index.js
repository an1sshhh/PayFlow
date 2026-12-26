const crypto = require('crypto');

const { parseStringPromise } = require('xml2js');

const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { FAILURE_SOURCES, FAILURE_STEPS, normalizeFailure, toStatusFailureFields } = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

// Terminal failure indicators on the Atom status text (`transaction.$.status`).
// Success/pending texts (SUCCESS, Ok, PENDING) never match.
const ATOM_FAILURE_STATUS_REGEX = /^f$|fail|decline|abort|cancel|expire|reject|error|void/i;
// Customer-side terminations (user aborted/cancelled on the bank/UPI page).
const ATOM_USER_FAILURE_REGEX = /abort|cancel/i;
// Authentication-stage failures (OTP / 3DS / authentication).
const ATOM_AUTH_FAILURE_REGEX = /otp|authenticat|3-?d(s|\s?secure)/i;

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * Atom status response. `sabPaisaRespCode` is passed as `code` — when it is a
 * bank ISO 8583 code the shared classifier backfills a description. The
 * textual `status` attribute is the only human-readable field Atom returns,
 * so it is always passed as `message`. Aborted/cancelled maps to USER;
 * OTP/authentication failures map to step '3DS'.
 * @param {object} txn - Parsed `transaction.$` attributes from the Atom status XML
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyAtomFailure(txn = {}) {
	const statusText = String(txn.status || '');
	return {
		source: ATOM_USER_FAILURE_REGEX.test(statusText) ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
		code: txn.sabPaisaRespCode || null,
		message: statusText || 'Atom payment failed',
		step: ATOM_AUTH_FAILURE_REGEX.test(statusText) ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.AUTHORIZATION,
	};
}

class AtomSeamlessClient extends IAcquirerClient {

	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			const paymentType = order.payment_method_details.type;
			let spURL = `login=${credential.LOGIN_ID}&pass=${credential.PASSWORD}`;
			const currentdate = new Date();
			const datetime = `${currentdate.getDate().toString().padStart(2, '0')}/${(currentdate.getMonth() + 1).toString().padStart(2, '0')}/${currentdate.getFullYear()} ${currentdate.getHours().toString().padStart(2, '0')}:${currentdate.getMinutes().toString().padStart(2, '0')}:${currentdate.getSeconds().toString().padStart(2, '0')}`;
			const final = Buffer.from('NAVIN').toString('base64');

			switch (paymentType) {
				case 'NETBANKING':
					spURL += `&modeTransfer=NB_MODE_TRANSFER&udf19=${merchantInfo.services.banks.methods[order.payment_method_details.bank_code].mopcode}`;
					break;
				case 'UPI':
					spURL += `&ttype=NBFundTransfer&prodid=${credential.PRODUCT_ID}&amt=${Number(order.amount).toFixed(2)}&txncurr=${order.curr_code.toUpperCase()}&txnscamt=0&clientcode=${encodeURIComponent(final)}&txnid=${order.trans_id}&date=${datetime}&custacc=916010023416177&mdd=UP|SMSUPI|${order.payment_method_details.upi.vpa}&udf1=${order.customer_first_name}&udf9=ABCD&ru=${appUrl}/core/payment/response/${order._id}&udf2=${order.customer_email}&udf3=${order.customer_mobile}`;
					break;
				case 'WL':
					spURL += `&modeTransfer=WALLET_MODE_TRANSFER&udf19=${merchantInfo.services.wallets.methods[order.payment_method_details.provider].mopcode}`;
					break;
				default:
					break;
			}

			const hashdata = generateSignature(
				credential.REQUEST_HASH_KEY,
				credential.LOGIN_ID +
					credential.PASSWORD +
					'NBFundTransfer' +
					credential.PRODUCT_ID +
					order.trans_id +
					Number(order.amount).toFixed(2) +
					order.curr_code.toUpperCase()
			);

			const fullUrl = `${spURL}&signature=${hashdata}`;
			const encryptRequest = encrypt(fullUrl, credential.ENC_REQUEST_KEY, credential.REQUEST_IV_SALT);

			const finalUrl = `${credential.URL}epi/fts?login=${credential.LOGIN_ID}&encdata=${encryptRequest}`;

			return {
				success: true,
				render_type: viewTypes.POST_FORM,
				render_data: {
					action_url: finalUrl,
					form_fields: {}, // AtomPay uses GET, so no POST fields
					method: 'GET',
				},
				acquirer_type: `${AcqName.atom}_${Type.seamless}`,
			};
		} catch (e) {
			console.error('Error in AtomPay createOrder:', e);
			// createOrder makes no acquirer call (it only builds the encrypted
			// redirect URL), so any failure here is our own exception — OUR_END.
			const failure = {
				source: FAILURE_SOURCES.OUR_END,
				code: 'CREATE_ORDER_EXCEPTION',
				message: e.message || 'AtomPay payment failed',
				step: FAILURE_STEPS.CREATE_ORDER,
			};
			// Persist failure classification directly — some createOrder callers
			// do not persist the flat failure_* fields from the return object.
			try {
				await Order.updateOne({ _id: order._id }, { failure_reason: normalizeFailure(failure) });
			} catch (_dbErr) {
				console.error('Failed to persist AtomPay createOrder failure_reason to DB:', _dbErr);
			}
			return {
				success: false,
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					message: e.message || 'AtomPay payment failed',
				},
				...toStatusFailureFields(failure),
			};
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			const currentdate = new Date();
			const datetime = `${currentdate.getFullYear()}-${currentdate.getMonth() + 1}-${currentdate.getDate()}`;
			const encryptStatusRequest = `merchantid=${credential.LOGIN_ID}&merchanttxnid=${order.trans_id}&amt=${Number(order.amount).toFixed(2)}&tdate=${datetime}`;
			const encryptRequest = encrypt(encryptStatusRequest, credential.ENC_REQUEST_KEY, credential.REQUEST_IV_SALT);

			const url = `${credential.URL}paynetz/vftsv2?login=${credential.LOGIN_ID}&encdata=${encryptRequest}`;
			const response = await axios.get(url);

			// Parse XML using xml2js (Promise-based)
			const parsed = await parseStringPromise(response.data, { explicitArray: false });
			// AtomPay response structure: parsed.transaction.$.{sabPaisaRespCode, clientTxnId, paymentMode, txnId, status}
			const txn = parsed?.transaction?.$ || {};

			// Acquirer-wise failure classification: only terminal failure status
			// texts produce failure_* fields — success/pending never do, so the
			// generic layer's clear-on-success behaviour is preserved.
			let failureDetails = {};
			if (ATOM_FAILURE_STATUS_REGEX.test(String(txn.status || ''))) {
				failureDetails = toStatusFailureFields(classifyAtomFailure(txn));
			}

			const resp = {
				success: true,
				data: {
					status_code: txn.sabPaisaRespCode || '',
					payment_ref: txn.clientTxnId || '',
					payment_type: txn.paymentMode || '',
					payment_id: txn.txnId || '',
					message: txn.status || '',
					raw_response: parsed,
					...failureDetails,
				},
			};
			return resp;
		} catch (err) {
			console.error('AtomPay statusCheck error:', err);
			return { success: false, message: err.message };
		}
	}
}

// Helper functions
function generateSignature(key, sign) {
	return crypto.createHmac('sha512', key).update(Buffer.from(sign, 'utf-8')).digest('hex');
}

const algorithm = 'aes-256-cbc';
const iv = Buffer.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);

function encrypt(text, req_enc_key, req_salt) {
	const password = Buffer.from(req_enc_key, 'utf8');
	const salt = Buffer.from(req_salt, 'utf8');
	const derivedKey = crypto.pbkdf2Sync(password, salt, 65536, 32, 'sha1');
	const cipher = crypto.createCipheriv(algorithm, derivedKey, iv); // NOSONAR
	let encrypted = cipher.update(text);
	encrypted = Buffer.concat([encrypted, cipher.final()]);
	return encrypted.toString('hex');
}

module.exports = { AtomSeamlessClient };
