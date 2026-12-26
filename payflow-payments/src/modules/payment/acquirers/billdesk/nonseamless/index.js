const crypto = require('crypto');

const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const {
	FAILURE_SOURCES,
	FAILURE_STEPS,
	normalizeFailure,
	toStatusFailureFields,
} = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

// BillDesk classic PGI (checksum) non-seamless client.
//
// Flow: createOrder builds a pipe-delimited request message, appends an
// HMAC-SHA256 checksum, and POSTs the single `msg` field to the BillDesk PGI
// hosted page (a POST_FORM, like CCAvenue). BillDesk POSTs a pipe-delimited
// response `msg` back to our response URL; statusCheck re-computes and verifies
// the trailing checksum, then reads the AuthStatus field.
//
// NOTE: BillDesk also ships a newer JSON + JWS/JWE API (`ve1_2`). This client
// implements the classic checksum PGI flow, which is the one used for
// redirect/hosted checkout.
//
// TODO(go-live): the request/response pipe field layout and the AuthStatus /
// TxnReferenceNo positions are defined per-merchant in the BillDesk request &
// response message formats. Verify REQUEST_RETURN_URL_INDEX, the field order
// below, RESPONSE_AUTHSTATUS_INDEX (14) and RESPONSE_TXNREF_INDEX (2), the
// success code ('0300'), and the PGI URL against the merchant's onboarding pack.

const DEFAULT_PGI_URL = 'https://pgi.billdesk.com/pgidsk/PGIMerchantPayment';

// Classic BillDesk response message positions (0-based) and success code.
const RESPONSE_TXNREF_INDEX = 2;
const RESPONSE_AUTHSTATUS_INDEX = 14;
const AUTH_STATUS_SUCCESS = '0300';

// BillDesk AuthStatus codes seen on the classic response message.
const BILLDESK_AUTHSTATUS_MESSAGES = Object.freeze({
	'0300': 'Transaction successful',
	'0399': 'Transaction failed / invalid authentication',
	NA: 'Transaction could not be initiated at the bank',
	'0002': 'Transaction pending / awaiting confirmation',
});

/**
 * Classifies a non-success BillDesk AuthStatus. BillDesk does not expose an
 * ISO 8583 bank code on the classic message, so we map its proprietary
 * AuthStatus codes and default the source to ACQUIRER.
 * @param {string} authStatus - AuthStatus field from the response message
 * @param {string} [errorDescription] - Optional error description field
 * @returns {{ source: string, code: string|null, message: string|null, step: string }}
 */
function classifyBilldeskFailure(authStatus, errorDescription) {
	const code = authStatus || null;
	const message = errorDescription || BILLDESK_AUTHSTATUS_MESSAGES[String(authStatus)] || 'Payment failed at BillDesk';
	return {
		source: FAILURE_SOURCES.ACQUIRER,
		code,
		message,
		step: FAILURE_STEPS.AUTHORIZATION,
	};
}

class BilldeskNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.billdesk, Type.nonseamless);
	}

	/**
	 * Builds the checksummed BillDesk request message and returns a POST_FORM
	 * that submits it to the PGI hosted page.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const { MERCHANT_ID, SECURITY_ID, CHECKSUM_KEY } = credential;
		const pgiUrl = credential.URL || DEFAULT_PGI_URL;

		if (!MERCHANT_ID || !CHECKSUM_KEY) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required BillDesk credentials');
			return this._createErrorResponse('BillDesk configuration error');
		}

		try {
			const returnUrl = `${appUrl}/core/payment/response/${order._id}`;
			// Classic request message layout (see TODO(go-live) above).
			const requestFields = [
				MERCHANT_ID, // MerchantID
				order.trans_id, // CustomerID
				'NA',
				Number(order.amount).toFixed(2), // TxnAmount
				'NA',
				'NA',
				'NA',
				order.curr_code || 'INR', // CurrencyType
				'NA',
				'R', // ItemCode
				SECURITY_ID || MERCHANT_ID, // TypeField1 / SecurityID
				'NA',
				'NA',
				'F', // TypeField2
				order.merchant_order_token || order.trans_id, // AdditionalInfo1
				'NA',
				'NA',
				'NA',
				'NA',
				'NA',
				'NA',
				'NA',
				returnUrl, // RU (return URL)
			];

			const requestMessage = requestFields.join('|');
			const checksum = this._computeChecksum(requestMessage, CHECKSUM_KEY);
			const msg = `${requestMessage}|${checksum}`;

			return {
				success: true,
				orderCreated: true,
				render_type: viewTypes.RENDER,
				render_data: {
					type: 'POST_FORM',
					view_name: 'post_form',
					action_url: pgiUrl,
					method: 'POST',
					form_fields: { msg, _id: order._id },
				},
				acquirer_type: `${AcqName.billdesk}_${Type.nonseamless}`,
			};
		} catch (e) {
			console.error('Error in createOrder billdesk_nonseamless', e.message);
			await this._persistCreateOrderFailure(
				order,
				'CREATE_ORDER_EXCEPTION',
				e.message || 'BillDesk transaction creation failed'
			);
			return this._createErrorResponse('Payment processing error');
		}
	}

	/**
	 * Verifies the trailing checksum on the BillDesk response message and reads
	 * the AuthStatus to determine the outcome.
	 */
	async statusCheck(reqId, order, credential) {
		try {
			const { CHECKSUM_KEY } = credential;
			const msg = order.callbackdata?.msg;

			if (!msg) {
				return this._statusFailure('FAILED', 'No response data received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No response message received from BillDesk',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const parts = String(msg).split('|');
			const receivedChecksum = parts[parts.length - 1];
			const signedPortion = parts.slice(0, -1).join('|');
			const expectedChecksum = this._computeChecksum(signedPortion, CHECKSUM_KEY);

			if (!receivedChecksum || expectedChecksum.toUpperCase() !== String(receivedChecksum).toUpperCase()) {
				return this._statusFailure('TAMPERED', 'BillDesk checksum mismatch', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'CHECKSUM_MISMATCH',
					message: 'BillDesk response checksum verification failed',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const authStatus = parts[RESPONSE_AUTHSTATUS_INDEX];
			const txnReferenceNo = parts[RESPONSE_TXNREF_INDEX];

			if (txnReferenceNo && txnReferenceNo !== 'NA') {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: txnReferenceNo });
			}

			const isSuccess = authStatus === AUTH_STATUS_SUCCESS;
			const failureDetails = isSuccess ? {} : toStatusFailureFields(classifyBilldeskFailure(authStatus));

			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: authStatus,
					payment_ref: order.trans_id,
					payment_id: txnReferenceNo && txnReferenceNo !== 'NA' ? txnReferenceNo : '',
					raw_response: parts,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('BillDesk statusCheck error:', error.message);
			return this._statusFailure('ERROR', error.message, order, {
				source: FAILURE_SOURCES.OUR_END,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'BillDesk status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	/**
	 * BillDesk S2S notifications carry the same checksummed message, so we
	 * verify and classify them through the same path as statusCheck.
	 */
	async webhook(reqId, webhookData, credential) {
		const msg = webhookData?.msg;
		return this.statusCheck(
			reqId,
			{ _id: webhookData?._id, trans_id: webhookData?.trans_id, callbackdata: { msg } },
			credential
		);
	}

	/**
	 * BillDesk refunds are performed via the merchant dashboard / a separate
	 * refund API not part of the classic PGI redirect flow.
	 */
	async refund(reqId, order, credential, refundAmount) {
		return {
			success: false,
			message: 'Refund not implemented for BillDesk classic PGI',
			status_code: 'REFUND_NOT_SUPPORTED',
		};
	}

	//------------------------------------------------------------------------------
	// Helpers

	_computeChecksum(message, checksumKey) {
		return crypto.createHmac('sha256', checksumKey).update(message).digest('hex').toUpperCase();
	}

	_createErrorResponse(errormsg) {
		return {
			success: false,
			message: errormsg,
			render_type: viewTypes.RENDER,
			render_data: { view_name: 'error', action_url: '', form_fields: {}, errormsg },
		};
	}

	_statusFailure(statusCode, message, order, failureInput) {
		return {
			success: false,
			data: {
				status_code: statusCode,
				message,
				payment_ref: order.trans_id,
				acquirer_transaction_id: '',
				...toStatusFailureFields(failureInput),
			},
		};
	}

	async _persistCreateOrderFailure(order, code, message) {
		try {
			await Order.updateOne(
				{ _id: order._id },
				{
					failure_reason: normalizeFailure({
						source: FAILURE_SOURCES.OUR_END,
						code,
						message,
						step: FAILURE_STEPS.CREATE_ORDER,
					}),
				}
			);
		} catch (_dbErr) {
			console.error('Failed to persist BillDesk createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { BilldeskNonSeamlessClient };
