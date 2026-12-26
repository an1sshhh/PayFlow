const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { encrypt, decrypt } = require('../../../../../shared/utils/index.js');
const { FAILURE_SOURCES, FAILURE_STEPS, normalizeFailure, toStatusFailureFields } = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

// Safexpay terminal failure statuses (compared case-insensitively). Pending /
// initiated states never produce failure_* fields, so the generic
// clear-on-success behaviour keeps working.
const SAFEXPAY_FAILURE_STATUSES = ['FAILED', 'FAILURE', 'DECLINED', 'CANCELLED', 'CANCELED', 'EXPIRED', 'VOIDED'];
const SAFEXPAY_USER_CANCELLED_STATUSES = ['CANCELLED', 'CANCELED'];

/**
 * Returns true when the Safexpay `txn_response.status` is a terminal failure.
 * @param {string|undefined} status - Safexpay transaction status
 * @returns {boolean}
 */
function isSafexpayFailureStatus(status) {
	return SAFEXPAY_FAILURE_STATUSES.includes(String(status || '').toUpperCase());
}

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * Safexpay `txn_response`. Safexpay `res_code` is often a bank ISO 8583 code,
 * so the shared classifier backfills a description when Safexpay sends no
 * `res_message`. Source is USER when the customer cancelled, otherwise
 * ACQUIRER; step is '3DS' when the decline is authentication-related,
 * otherwise 'AUTHORIZATION'.
 * @param {object} txnResponse - Decrypted Safexpay `txn_response` object
 * @returns {{ source: string, code: string|null, message: string|null, step: string }}
 */
function classifySafexpayFailure(txnResponse = {}) {
	const status = String(txnResponse.status || '').toUpperCase();
	const code = txnResponse.res_code || null;
	const message = txnResponse.res_message || null;
	const isUserCancelled = SAFEXPAY_USER_CANCELLED_STATUSES.includes(status) || /cancel/i.test(message || '');
	const is3dsFailure = /3-?d(s|\s?secure)|authenticat/i.test(message || '');
	return {
		source: isUserCancelled ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
		code,
		message,
		step: is3dsFailure ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.AUTHORIZATION,
	};
}

class SafexpayNonSeamlessClient extends IAcquirerClient {

	/**
	 * Creates a hosted‑page payment request with Safexpay.
	 * @param {object} order – The order document (MongoDB).
	 * @param {object} merchantInfo – Merchant details (unused here, but kept for signature).
	 * @param {object} credential – Contains { MERCHANT_KEY, MERCHANT_ID, AGGREGATOR_ID, QR_URL }.
	 * @returns {Promise<object>} – { success, render_details } or error object.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			const merchant_key = credential.MERCHANT_KEY;
			const merchant_id = credential.MERCHANT_ID;
			const aggregator_id = credential.AGGREGATOR_ID;

			const txn_details = [
				aggregator_id,
				merchant_id,
				order.trans_id,
				order.amount,
				'IND',
				(order.curr_code || '').toUpperCase(),
				'SALE',
				`${appUrl}/core/payment/response/${order._id}`,
				`${appUrl}/core/payment/response/${order._id}`,
				'WEB',
			].join('|');

			const pg_details = ['', '', '', ''].join('|');
			const card_details = ['', '', '', '', ''].join('|');
			const cust_details = ['', '', '', '', 'Y'].join('|');
			const bill_details = ['', '', '', '', ''].join('|');
			const ship_details = ['', '', '', '', '', '', ''].join('|');
			const item_details = ['', '', ''].join('|');
			const UPI_details = '';
			const other_details = ['', '', '', '', ''].join('|');

			const values = [
				txn_details,
				pg_details,
				card_details,
				cust_details,
				bill_details,
				ship_details,
				item_details,
				UPI_details,
				other_details,
			].join('~');

			// Use our encrypt function (AES-256-CBC)
			const merchant_request = encrypt(values, merchant_key);

			const checksum = [merchant_id, order.trans_id, order.amount, 'IND', (order.curr_code || '').toUpperCase()].join(
				'~'
			);

			const crypto = require('crypto');
			const hash = crypto.createHash('sha256').update(checksum).digest('hex');
			const hash_encrypted = encrypt(hash, merchant_key);

			// Log order creation
			if (typeof console.orderlog === 'function') {
				console.orderlog(order._id, 'Encrypted request', { body: { merchant_request, hash: hash_encrypted } });
			}

			return {
				success: true,
				type: viewTypes.POST_FORM,
				form: {
					me_id: merchant_id,
					merchant_request,
					hash: hash_encrypted,
				},
				action_url: credential.QR_URL,
				acquirer_type: AcqName.safexpay + '_' + Type.nonseamless,
			};
		} catch (err) {
			console.error('Error in Safexpay createOrder:', err);
			const message = err.message || 'Unknown error with Safexpay';
			// createOrder only builds the encrypted hosted-page form locally (no
			// acquirer call), so any failure here is our own exception — OUR_END.
			const failure = {
				source: FAILURE_SOURCES.OUR_END,
				code: 'CREATE_ORDER_EXCEPTION',
				message,
				step: FAILURE_STEPS.CREATE_ORDER,
			};
			// Persist failure classification directly — several createOrder callers
			// do not persist the flat failure_* fields from the return object.
			try {
				await Order.updateOne({ _id: order._id }, { failure_reason: normalizeFailure(failure) });
			} catch (_dbErr) {
				console.error('Failed to persist Safexpay createOrder failure_reason to DB:', _dbErr);
			}
			return {
				success: false,
				message,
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
	}

	/**
	 * Checks payment status for a given Safexpay transaction.
	 * @param {object} order – Should include acquirer_transaction_id.
	 * @param {object} credential – Contains { MERCHANT_KEY, MERCHANT_ID, AGGREGATOR_ID, STATUS_URL }.
	 * @returns {Promise<object>} – { success, data } or { success: false, message }.
	 */
	async statusCheck(reqId, order, credential) {
		try {
			const payload = {
				ag_id: credential.AGGREGATOR_ID,
				me_id: credential.MERCHANT_ID,
				order_no: encrypt(order.trans_id, credential.MERCHANT_KEY),
			};

			const response = await axios.post(credential.STATUS_URL, payload, {
				headers: { 'Content-Type': 'application/json' },
				metadata: { reqId, order, name: AcqName.safexpay, type: Type.nonseamless, steps: Steps.statusCheck },
			});

			const status_resp = response.data;
			const decrypted = decrypt(status_resp, credential.MERCHANT_KEY);
			let txn_response1;
			try {
				txn_response1 = JSON.parse(decrypted);
			} catch (parseErr) {
				console.error('Safexpay statusCheck: Failed to parse decrypted response', parseErr);
				return {
					success: false,
					message: 'Failed to parse Safexpay status response',
					raw_response: status_resp,
					...toStatusFailureFields({
						source: FAILURE_SOURCES.OUR_END,
						code: 'STATUS_PARSE_ERROR',
						message: 'Failed to parse Safexpay status response',
						step: FAILURE_STEPS.STATUS_CHECK,
					}),
				};
			}

			if (typeof console.orderlog === 'function') {
				console.orderlog(order._id, 'Status response', { body: txn_response1 });
			}

			// Acquirer-wise failure classification: only for terminal failure
			// statuses — pending/success states never produce failure_* fields.
			const txnResponse = txn_response1.txn_response || {};
			let failureDetails = {};
			if (isSafexpayFailureStatus(txnResponse.status)) {
				const failureInput = classifySafexpayFailure(txnResponse);
				failureDetails = toStatusFailureFields(failureInput);
				// Safexpay's statusCheck returns a flat object (no `data` envelope),
				// so the generic persistence layer cannot read the flat failure_*
				// fields off `data` — persist failure_reason directly (additive; the
				// status flow and return shape are unchanged).
				try {
					await Order.updateOne(
						{ _id: order._id },
						{
							failure_reason: normalizeFailure({
								...failureInput,
								raw: {
									status: txnResponse.status || null,
									res_code: txnResponse.res_code || null,
									res_message: txnResponse.res_message || null,
								},
							}),
						}
					);
				} catch (_dbErr) {
					console.error('Failed to persist Safexpay statusCheck failure_reason to DB:', _dbErr);
				}
			}

			const resp = {
				success: true,
				status_code: txn_response1.txn_response?.status,
				payment_ref: txn_response1.txn_response?.pg_ref,
				payment_id: txn_response1.txn_response?.order_no,
				message: txn_response1.txn_response?.res_message,
				raw_response: txn_response1,
				...failureDetails,
			};
			return resp;
		} catch (err) {
			console.error('Error in Safexpay statusCheck:', err);
			return {
				success: false,
				message: err.message || 'Unknown error during Safexpay status check',
				raw_response: err.response?.data || {},
				...toStatusFailureFields({
					source: FAILURE_SOURCES.OUR_END,
					code: String(err.response?.status || 'STATUS_CHECK_EXCEPTION'),
					message: err.message || 'Unknown error during Safexpay status check',
					step: FAILURE_STEPS.STATUS_CHECK,
				}),
			};
		}
	}

	// Implement refund and webhook if needed
}

module.exports = { SafexpayNonSeamlessClient };
