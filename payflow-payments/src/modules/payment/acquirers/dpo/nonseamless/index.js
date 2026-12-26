// src/modules/payment/acquirers/dpo/nonseamless/index.js

const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const {
	FAILURE_SOURCES,
	FAILURE_STEPS,
	normalizeFailure,
	toStatusFailureFields,
} = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

// DPO Pay (DPO Group / 3G Direct Pay) hosted-redirect non-seamless client.
//
// Flow: `createToken` (XML POST to /API/v6/) -> redirect the customer to the
// DPO hosted payment page `payv2.php?ID=<TransToken>` -> DPO redirects back to
// our response URL -> statusCheck verifies via `verifyToken`; refunds via
// `refundToken`; webhooks (DPO PUSH) are re-verified server-side via
// `verifyToken` (no signature scheme).
//
// TODO(go-live): built from PUBLIC DPO API v6 docs, NOT a merchant spec —
// verify against the live DPO account before enabling:
//   - BASE_URL: `https://secure.3gdirectpay.com` assumed (XML POSTs to /API/v6/).
//   - Credential names: COMPANY_TOKEN, SERVICE_TYPE (numeric service id).
//   - Result code table: '000' = success / transaction paid; '900' = not paid
//     yet (pending); '901' = declined; '904' = cancelled; others treated as
//     acquirer failures with ResultExplanation as the message.
//   - Hosted page: GET redirect to `${BASE_URL}/payv2.php?ID=<TransToken>`.
//   - Amounts are MAJOR units with 2 decimals (e.g. "499.00"); currency
//     defaults to 'KES'. `convertRefundAmount` has NO DPO_NSL entry yet, so the
//     refund amount falls through its default branch — add a minor->major
//     mapping for DPO at go-live and confirm 2dp formatting.
//   - ServiceDate format `YYYY/MM/DD HH:MM`.
//   - Webhook: DPO PUSH posts the transaction token; no HMAC — we re-verify
//     via `verifyToken`. Confirm the PUSH payload shape (XML vs form fields).

const DEFAULT_BASE_URL = 'https://secure.3gdirectpay.com';
const API_PATH = '/API/v6/';
const DEFAULT_CURRENCY = 'KES';

// DPO verifyToken results that mean the customer has not completed payment yet
// (not a failure — no failure_* fields are emitted for these).
const DPO_PENDING_RESULTS = ['900'];
// DPO results that indicate the customer cancelled on the hosted page.
const DPO_USER_CANCEL_RESULTS = ['904'];

/** Escapes a value for embedding in an XML text node. */
function escapeXml(value) {
	return String(value == null ? '' : value)
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;');
}

/** Extracts the trimmed text content of the first `<tag>...</tag>` in an XML string. */
function xmlValue(xml, tag) {
	const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'i').exec(String(xml || ''));
	return match ? match[1].trim() : null;
}

/** Formats a Date as DPO's `YYYY/MM/DD HH:MM` ServiceDate. */
function formatServiceDate(date) {
	const pad = (n) => String(n).padStart(2, '0');
	return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(
		date.getMinutes()
	)}`;
}

/**
 * Builds the partial failure input (source/code/message/step) for a non-success
 * DPO `Result`. DPO result codes are proprietary (not ISO 8583), so an explicit
 * message (the `ResultExplanation`) is always passed. '904' / an explanation
 * mentioning cancellation maps to USER; everything else is a genuine acquirer
 * decline (ACQUIRER). Step is '3DS' when the explanation is
 * authentication-related, otherwise the caller's default step.
 * @param {string|null} result - DPO `Result` code
 * @param {string|null} explanation - DPO `ResultExplanation`
 * @param {string} defaultStep - Step to record when the failure is not 3DS-related
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyDpoFailure(result, explanation, defaultStep) {
	const code = result || null;
	const is3ds = /3-?d(s|\s?secure)|authenticat|otp/i.test(String(explanation || ''));
	const isUserCancel = DPO_USER_CANCEL_RESULTS.includes(String(result)) || /cancel/i.test(String(explanation || ''));
	let source;
	if (isUserCancel) {
		source = FAILURE_SOURCES.USER;
	} else {
		source = FAILURE_SOURCES.ACQUIRER;
	}
	let message;
	if (explanation) {
		message = explanation;
	} else if (isUserCancel) {
		message = 'Payment cancelled by customer on DPO page';
	} else {
		message = `DPO payment failed (${code || 'UNKNOWN'})`;
	}
	let step;
	if (is3ds) {
		step = FAILURE_STEPS.THREE_DS;
	} else {
		step = defaultStep;
	}
	return { source, code, message, step };
}

class DpoNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.dpo, Type.nonseamless);
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const { COMPANY_TOKEN, SERVICE_TYPE } = credential;
		const baseUrl = (credential.BASE_URL || DEFAULT_BASE_URL).replace(/\/$/, '');

		if (!COMPANY_TOKEN || !SERVICE_TYPE) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required DPO credentials');
			return this._createErrorResponse('DPO configuration error');
		}

		try {
			const requestXml = this._buildCreateTokenXml(order, credential);
			const response = await axios.post(`${baseUrl}${API_PATH}`, requestXml, {
				headers: { 'Content-Type': 'application/xml' },
				metadata: { reqId, order, name: AcqName.dpo, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const rawXml = response.data;
			const result = xmlValue(rawXml, 'Result');
			const explanation = xmlValue(rawXml, 'ResultExplanation');
			const transToken = xmlValue(rawXml, 'TransToken');

			if (result === '000' && transToken) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: transToken });

				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: `${baseUrl}/payv2.php?ID=${encodeURIComponent(transToken)}`,
						form_fields: { ID: transToken },
						method: 'GET',
					},
					acquirer_type: `${AcqName.dpo}_${Type.nonseamless}`,
				};
			}

			if (!result) {
				// Response could not be parsed as DPO XML — our-end failure.
				await this._persistCreateOrderFailure(
					order,
					'INVALID_XML_RESPONSE',
					'DPO createToken returned an unparseable response'
				);
				return this._createErrorResponse('Payment processing error');
			}

			const failureInput = classifyDpoFailure(
				result,
				explanation || 'DPO token creation failed',
				FAILURE_STEPS.CREATE_ORDER
			);
			await this._persistFailure(order, failureInput, { result, explanation });
			return this._createErrorResponse('Payment processing error', failureInput);
		} catch (e) {
			const apiError = e.response?.data || e.message || 'DPO transaction creation failed';
			console.error('DpoNonSeamlessClient createOrder error:', e.message);
			const failureInput = {
				source: e.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code: String(e.response?.status || 'CREATE_ORDER_EXCEPTION'),
				message: xmlValue(apiError, 'ResultExplanation') || e.message || 'DPO order creation error',
				step: FAILURE_STEPS.CREATE_ORDER,
			};
			await this._persistFailure(order, failureInput, null);
			return this._createErrorResponse('Payment processing error', failureInput);
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			const transToken = order.callbackdata?.TransactionToken || order.callbackdata?.TransID || order.temp_order_id;
			if (!transToken) {
				return this._statusFailure('FAILED', 'No DPO transaction token received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No DPO transaction token available for status check',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const verified = await this._verifyToken(reqId, order, credential, transToken, Steps.statusCheck);
			if (verified.transactionRef) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: verified.transactionRef });
			}

			const isSuccess = verified.result === '000';
			const isPending = DPO_PENDING_RESULTS.includes(String(verified.result));
			let failureDetails = {};
			if (!isSuccess && !isPending) {
				failureDetails = toStatusFailureFields(
					classifyDpoFailure(verified.result, verified.explanation, FAILURE_STEPS.AUTHORIZATION)
				);
			}

			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: verified.result || 'NO_RESULT',
					payment_ref: verified.companyRef || order.trans_id,
					payment_id: verified.transactionRef || verified.approval || transToken,
					raw_response: verified.raw,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('DpoNonSeamlessClient statusCheck error:', error.message);
			return this._statusFailure('ERROR', error.message, order, {
				source: error.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'DPO status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = (credential.BASE_URL || DEFAULT_BASE_URL).replace(/\/$/, '');
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.dpo, Type.nonseamless);
			const requestXml =
				'<?xml version="1.0" encoding="utf-8"?>' +
				'<API3G>' +
				`<CompanyToken>${escapeXml(credential.COMPANY_TOKEN)}</CompanyToken>` +
				'<Request>refundToken</Request>' +
				`<TransactionToken>${escapeXml(order.temp_order_id)}</TransactionToken>` +
				`<refundAmount>${escapeXml(convertedAmount)}</refundAmount>` +
				`<refundDetails>${escapeXml(`Refund for ${order.trans_id}`)}</refundDetails>` +
				'</API3G>';

			const response = await axios.post(`${baseUrl}${API_PATH}`, requestXml, {
				headers: { 'Content-Type': 'application/xml' },
				metadata: { reqId, order, name: AcqName.dpo, type: Type.nonseamless, steps: Steps.refundOrder },
			});

			const rawXml = response.data;
			const result = xmlValue(rawXml, 'Result');
			const explanation = xmlValue(rawXml, 'ResultExplanation');

			if (result === '000') {
				return {
					success: true,
					status_code: result,
					payment_ref: order.trans_id,
					payment_id: order.temp_order_id,
					raw_response: { result, explanation },
				};
			}
			return { success: false, message: explanation || `DPO refund failed (${result || 'NO_RESULT'})` };
		} catch (err) {
			console.error('DpoNonSeamlessClient refund error:', err.message);
			return { success: false, message: err.message };
		}
	}

	/**
	 * DPO PUSH webhook — no signature scheme; the transaction token from the
	 * push payload is re-verified server-side via `verifyToken`, and the
	 * verified result (not the pushed one) drives success and classification.
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const body = webhookData?.body || webhookData || {};
			const rawXml = typeof body === 'string' ? body : webhookData?.rawBody || '';
			let transToken = null;
			if (typeof body === 'object') {
				transToken = body.TransactionToken || body.TransID || body.ID || null;
			}
			if (!transToken) {
				transToken = xmlValue(rawXml, 'TransactionToken') || xmlValue(rawXml, 'TransID');
			}
			if (!transToken) {
				throw new Error('Missing transaction token in DPO webhook data');
			}

			const verified = await this._verifyToken(reqId, { trans_id: transToken }, credential, transToken, Steps.webhook);
			const isSuccess = verified.result === '000';
			const isPending = DPO_PENDING_RESULTS.includes(String(verified.result));
			let failureDetails = {};
			if (!isSuccess && !isPending) {
				failureDetails = toStatusFailureFields(
					classifyDpoFailure(verified.result, verified.explanation, FAILURE_STEPS.WEBHOOK)
				);
			}

			return {
				success: isSuccess,
				verified: true,
				data: {
					status_code: verified.result || 'NO_RESULT',
					payment_ref: verified.companyRef,
					payment_id: verified.transactionRef || transToken,
					raw_response: verified.raw,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('DpoNonSeamlessClient webhook error:', error.message);
			return { success: false, verified: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	/** Builds the DPO `createToken` request XML. */
	_buildCreateTokenXml(order, credential) {
		const amount = Number(order.amount).toFixed(2);
		const currency = (order.curr_code || DEFAULT_CURRENCY).toUpperCase();
		const responseUrl = `${appUrl}/core/payment/response/${order._id}`;
		return (
			'<?xml version="1.0" encoding="utf-8"?>' +
			'<API3G>' +
			`<CompanyToken>${escapeXml(credential.COMPANY_TOKEN)}</CompanyToken>` +
			'<Request>createToken</Request>' +
			'<Transaction>' +
			`<PaymentAmount>${amount}</PaymentAmount>` +
			`<PaymentCurrency>${currency}</PaymentCurrency>` +
			`<CompanyRef>${escapeXml(order.trans_id)}</CompanyRef>` +
			`<RedirectURL>${escapeXml(responseUrl)}</RedirectURL>` +
			`<BackURL>${escapeXml(responseUrl)}</BackURL>` +
			'</Transaction>' +
			'<Services><Service>' +
			`<ServiceType>${escapeXml(credential.SERVICE_TYPE)}</ServiceType>` +
			`<ServiceDescription>${escapeXml(order.desc || order.ord_title || order.trans_id)}</ServiceDescription>` +
			`<ServiceDate>${formatServiceDate(new Date())}</ServiceDate>` +
			'</Service></Services>' +
			'</API3G>'
		);
	}

	/** Runs DPO `verifyToken` for a transaction token and parses the result. */
	async _verifyToken(reqId, order, credential, transToken, step) {
		const baseUrl = (credential.BASE_URL || DEFAULT_BASE_URL).replace(/\/$/, '');
		const requestXml =
			'<?xml version="1.0" encoding="utf-8"?>' +
			'<API3G>' +
			`<CompanyToken>${escapeXml(credential.COMPANY_TOKEN)}</CompanyToken>` +
			'<Request>verifyToken</Request>' +
			`<TransactionToken>${escapeXml(transToken)}</TransactionToken>` +
			'</API3G>';

		const response = await axios.post(`${baseUrl}${API_PATH}`, requestXml, {
			headers: { 'Content-Type': 'application/xml' },
			metadata: { reqId, order, name: AcqName.dpo, type: Type.nonseamless, steps: step },
		});

		const rawXml = response.data;
		const result = xmlValue(rawXml, 'Result');
		const explanation = xmlValue(rawXml, 'ResultExplanation');
		const approval = xmlValue(rawXml, 'TransactionApproval');
		const transactionRef = xmlValue(rawXml, 'TransactionRef');
		const companyRef = xmlValue(rawXml, 'CompanyRef') || xmlValue(rawXml, 'AccRef');
		return {
			result,
			explanation,
			approval,
			transactionRef,
			companyRef,
			raw: { result, explanation, approval, transaction_ref: transactionRef, company_ref: companyRef },
		};
	}

	_createErrorResponse(errormsg, failureInput) {
		let failureFields = {};
		if (failureInput) {
			failureFields = toStatusFailureFields(failureInput);
		}
		return {
			success: false,
			message: errormsg,
			...failureFields,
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

	async _persistCreateOrderFailure(order, code, message, overrides = {}) {
		await this._persistFailure(
			order,
			{
				source: overrides.source || FAILURE_SOURCES.OUR_END,
				code,
				message,
				step: overrides.step || FAILURE_STEPS.CREATE_ORDER,
			},
			null
		);
	}

	async _persistFailure(order, failureInput, raw) {
		try {
			await Order.updateOne({ _id: order._id }, { failure_reason: normalizeFailure({ ...failureInput, raw }) });
		} catch (_dbErr) {
			console.error('Failed to persist DPO createOrder failure_reason to DB:', _dbErr.message);
		}
	}
}

module.exports = { DpoNonSeamlessClient };
