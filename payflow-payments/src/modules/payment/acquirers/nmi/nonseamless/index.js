const crypto = require('crypto');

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

// NMI non-seamless (hosted) client — Three-Step Redirect API.
//
// TODO(go-live) — GO-LIVE-CRITICAL, built from PUBLIC NMI docs, verify against
// the merchant's NMI onboarding pack before enabling live traffic:
// - HOSTED MECHANISM IS UNVERIFIED. NMI has no single documented hosted
//   payment page; the candidates are the Three-Step Redirect API (implemented
//   here: step 1 POSTs XML to `/api/v2/three-step` with a <redirect-url> and
//   we REDIRECT the customer to the returned <form-url>; step 3 completes the
//   sale with the <token-id> NMI appends to the redirect back) and Collect.js
//   / Payment Page. Confirm which mechanism the merchant account is enabled
//   for — the <form-url> may expect a browser POST of card fields rather than
//   a GET, in which case a hosted-fields page must be served instead.
// - BASE_URL: prod `https://secure.nmi.com` (white-label gateways use their
//   own domain); override via credential.BASE_URL.
// - Credentials: three-step uses the account API key (assumed `API_KEY`,
//   falling back to `SECURITY_KEY`); query.php/transact.php (statusCheck
//   fallback + refund) use the Payment API `SECURITY_KEY`.
// - Three-step <result>: 1 = success, 2 = declined, 3 = error. <result-code>
//   is NMI's proprietary 3-digit code (not ISO 8583) — an explicit message
//   from <result-text> is always passed to the classifier.
// - statusCheck: completes step 3 when the callback carries `token-id`;
//   otherwise falls back to query.php (XML parsed minimally). Without the
//   step-3 completion the sale never executes.
// - Refunds go through `transact.php` with type=refund + transactionid;
//   amount is MAJOR units with 2 decimals. `convertRefundAmount` has no NMI
//   entry yet (default branch) — verify/add the NMI_NSL mapping at go-live.
// - Webhooks: signed with `Webhook-Signature: t=<ts>,s=<hmac-sha256>` over
//   `<ts>.<rawBody>`; verified only when credential.SIGNING_KEY is present.

const DEFAULT_BASE_URL = 'https://secure.nmi.com';

// query.php <condition> values that are terminal failures. 'canceled' and
// 'abandoned' are customer-side outcomes; 'failed' is an acquirer decline.
const NMI_FAILURE_CONDITIONS = ['failed', 'canceled', 'abandoned'];

/**
 * Builds the partial failure input (source/code/message/step) for a failed NMI
 * payload (three-step result, query.php condition, or webhook action). NMI
 * codes are proprietary (not ISO 8583), so an explicit message is always
 * passed. `response=2` is a genuine issuer/processor decline (ACQUIRER);
 * `response=3` is a data/system error (OUR_END) unless the text clearly points
 * at the processor/issuer. Customer cancellation/abandonment maps to USER.
 * Step is '3DS' when the failure text is authentication-related.
 * @param {object} parsed - Parsed NMI fields ({ response, response_code, responsetext, condition })
 * @param {string} defaultStep - Step to use when the failure is not 3DS-related
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyNmiFailure(parsed = {}, defaultStep) {
	const responseFlag = parsed.response != null ? String(parsed.response) : '';
	const condition = parsed.condition != null ? String(parsed.condition) : '';
	const code = parsed.response_code || responseFlag || condition || null;
	const text = parsed.responsetext || parsed.response_text || null;
	const is3dsFailure = /3-?d(s|\s?secure)|authenticat|acs/i.test(text || '');
	const isUserCancel = ['canceled', 'abandoned'].includes(condition) || /cancel/i.test(text || '');
	const isProcessorText = /decline|processor|issuer|insufficient|do not honor|expired|pick ?up|fraud/i.test(text || '');
	let source = FAILURE_SOURCES.ACQUIRER;
	if (isUserCancel) {
		source = FAILURE_SOURCES.USER;
	} else if (responseFlag === '3' && !isProcessorText) {
		source = FAILURE_SOURCES.OUR_END;
	}
	let step = defaultStep;
	if (is3dsFailure) {
		step = FAILURE_STEPS.THREE_DS;
	}
	let message = text;
	if (!message && source === FAILURE_SOURCES.USER) {
		message = 'Payment cancelled by customer';
	} else if (!message) {
		message = `NMI payment failed (response=${responseFlag || condition || 'unknown'})`;
	}
	return { source, code, message, step };
}

/** Extract the first occurrence of an XML tag's text content (minimal parse). */
function extractXml(xml, tag) {
	const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(String(xml || ''));
	return match ? match[1].trim() : null;
}

/** Escape a value for embedding in an XML text node. */
function xmlEscape(value) {
	return String(value == null ? '' : value)
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&apos;');
}

/**
 * Parses NMI's URL-encoded querystring response body into a plain object.
 * Passes objects through untouched (defensive for mocked/JSON responses).
 * @param {string|object} raw - Raw NMI response body
 * @returns {Object<string, string>}
 */
function parseNmiResponse(raw) {
	if (raw && typeof raw === 'object') {
		return raw;
	}
	const parsed = {};
	for (const [key, value] of new URLSearchParams(String(raw || ''))) {
		parsed[key] = value;
	}
	return parsed;
}

class NmiNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.nmi, Type.nonseamless);
	}

	/**
	 * Initiates an NMI three-step-redirect sale (step 1) and redirects the
	 * customer to the returned <form-url>. No card data touches PayFlow in this
	 * mode. The token at the tail of the form-url is stored as temp_order_id
	 * for correlation until step 3 yields the real transaction id.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const apiKey = credential.API_KEY || credential.SECURITY_KEY;
		const baseUrl = (credential.BASE_URL || DEFAULT_BASE_URL).replace(/\/$/, '');

		if (!apiKey) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required NMI credentials');
			return this._createErrorResponse('NMI configuration error');
		}

		const xmlRequest =
			'<sale>' +
			`<api-key>${xmlEscape(apiKey)}</api-key>` +
			`<redirect-url>${xmlEscape(`${appUrl}/core/payment/response/${order._id}`)}</redirect-url>` +
			`<amount>${Number(order.amount).toFixed(2)}</amount>` +
			`<currency>${xmlEscape(order.curr_code.toUpperCase())}</currency>` +
			`<order-id>${xmlEscape(order.trans_id)}</order-id>` +
			`<order-description>${xmlEscape(order.desc || order.ord_title || 'NMI Payment')}</order-description>` +
			'<billing>' +
			`<first-name>${xmlEscape(order.customer_first_name)}</first-name>` +
			`<last-name>${xmlEscape(order.customer_last_name)}</last-name>` +
			`<email>${xmlEscape(order.customer_email)}</email>` +
			`<phone>${xmlEscape(order.customer_mobile)}</phone>` +
			'</billing>' +
			'</sale>';

		try {
			const response = await axios.post(`${baseUrl}/api/v2/three-step`, xmlRequest, {
				headers: { 'Content-Type': 'text/xml' },
				metadata: { reqId, order, name: AcqName.nmi, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const result = extractXml(response.data, 'result');
			const formUrl = extractXml(response.data, 'form-url');

			if (result === '1' && formUrl) {
				// The three-step token is the tail segment of the form-url —
				// TODO(go-live): confirm this correlation key.
				const token = formUrl.split('/').pop();
				if (token) {
					await Order.updateOne({ _id: order._id }, { temp_order_id: token });
				}

				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: formUrl,
						form_fields: {},
						method: 'GET',
					},
					acquirer_type: `${AcqName.nmi}_${Type.nonseamless}`,
				};
			}

			// Acquirer responded but did not return a usable form-url.
			const resultText = extractXml(response.data, 'result-text');
			const resultCode = extractXml(response.data, 'result-code');
			console.error('NMI createOrder failed response:', resultCode, resultText);
			await this._persistCreateOrderFailure(
				order,
				resultCode || 'CREATE_ORDER_FAILED',
				resultText || 'NMI three-step order creation failed',
				{ source: FAILURE_SOURCES.ACQUIRER }
			);
			return this._createErrorResponse('Payment processing error');
		} catch (e) {
			console.error('NMI createOrder error:', e.message);
			let source = FAILURE_SOURCES.OUR_END;
			if (e.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			}
			await this._persistCreateOrderFailure(
				order,
				'CREATE_ORDER_EXCEPTION',
				e.message || 'NMI transaction creation failed',
				{ source }
			);
			return this._createErrorResponse('Payment processing error');
		}
	}

	/**
	 * Finalises the payment. When the redirect back carries the three-step
	 * `token-id`, runs step 3 (complete-action) — the sale does not execute
	 * without it. Otherwise falls back to querying the transaction via
	 * query.php (XML parsed minimally).
	 */
	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = (credential.BASE_URL || DEFAULT_BASE_URL).replace(/\/$/, '');
			const callback = order.callbackdata || {};
			const tokenId = callback['token-id'] || callback.token_id;

			if (tokenId) {
				return await this._completeThreeStep(reqId, order, credential, baseUrl, tokenId);
			}

			const transactionId = order.acquirer_transaction_id || order.temp_order_id;
			if (!transactionId) {
				return this._statusFailure('FAILED', 'No payment reference received', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_RESPONSE_DATA',
					message: 'No token-id or transaction reference received from NMI',
					step: FAILURE_STEPS.PAYMENT_RESPONSE,
				});
			}

			const body = new URLSearchParams({
				security_key: credential.SECURITY_KEY,
				transaction_id: transactionId,
			});
			const resp = await axios.post(`${baseUrl}/api/query.php`, body.toString(), {
				headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
				metadata: { reqId, order, name: AcqName.nmi, type: Type.nonseamless, steps: Steps.statusCheck },
			});

			const xml = String(resp.data || '');
			const condition = extractXml(xml, 'condition');
			const responseCode = extractXml(xml, 'response_code');
			const responseText = extractXml(xml, 'response_text');

			// Terminal failure conditions only — success/pending never produce
			// failure_* fields (the generic layer clears failure_reason on success).
			let failureDetails = {};
			if (NMI_FAILURE_CONDITIONS.includes(condition)) {
				failureDetails = toStatusFailureFields(
					classifyNmiFailure(
						{ condition, response_code: responseCode, responsetext: responseText },
						FAILURE_STEPS.AUTHORIZATION
					)
				);
			}

			return {
				success: true,
				data: {
					status_code: condition || 'unknown',
					payment_ref: extractXml(xml, 'order_id') || order.trans_id,
					payment_id: extractXml(xml, 'transaction_id') || transactionId,
					raw_response: xml,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('NMI statusCheck error:', error.message);
			return this._statusFailure('ERROR', error.message, order, {
				source: FAILURE_SOURCES.OUR_END,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'NMI status check failed',
				step: FAILURE_STEPS.PAYMENT_RESPONSE,
			});
		}
	}

	/** Refund a settled transaction via transact.php (full or partial). */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const transactionId = order.acquirer_transaction_id || order.temp_order_id;
			if (!credential.SECURITY_KEY || !transactionId) {
				return {
					success: false,
					message: 'Missing NMI security key or transaction id for refund',
					status_code: 'REFUND_NOT_POSSIBLE',
				};
			}

			const convertedAmount = convertRefundAmount(refundAmount, AcqName.nmi, Type.nonseamless);
			const baseUrl = (credential.BASE_URL || DEFAULT_BASE_URL).replace(/\/$/, '');
			const body = new URLSearchParams({
				security_key: credential.SECURITY_KEY,
				type: 'refund',
				transactionid: transactionId,
				amount: Number(convertedAmount).toFixed(2),
			});

			const resp = await axios.post(`${baseUrl}/api/transact.php`, body.toString(), {
				headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
				metadata: { reqId, order, name: AcqName.nmi, type: Type.nonseamless, steps: Steps.refundOrder },
			});

			const parsed = parseNmiResponse(resp.data);
			if (String(parsed.response) === '1') {
				return {
					success: true,
					status_code: 'REFUND_INITIATED',
					refundid: parsed.transactionid,
					raw_response: parsed,
				};
			}
			return {
				success: false,
				message: parsed.responsetext || 'NMI refund failed',
				error_code: parsed.response_code || parsed.response,
				raw_response: parsed,
			};
		} catch (err) {
			console.error('NMI refund error:', err.message);
			return {
				success: false,
				message: err.message,
				error_code: err.response?.status,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	/**
	 * Processes an inbound NMI webhook event into the normalized shape.
	 * Signature is verified only when credential.SIGNING_KEY is configured
	 * (NMI webhook signing is optional).
	 */
	async webhook(webhookData, credential) {
		try {
			if (credential?.SIGNING_KEY && !this._verifyWebhookSignature(webhookData, credential.SIGNING_KEY)) {
				return {
					success: false,
					data: { status_code: 'WEBHOOK_SIGNATURE_INVALID', message: 'Invalid NMI webhook signature' },
				};
			}

			const event = webhookData?.body || webhookData || {};
			const eventBody = event.event_body || {};
			const action = eventBody.action || {};
			const eventType = event.event_type || '';
			const condition = eventBody.condition || '';

			// Failure classification, gated on failure events/conditions only
			// (additive — success / pending events never produce failure_* fields).
			let failureDetails = {};
			if (/\.failure$/.test(eventType) || NMI_FAILURE_CONDITIONS.includes(condition)) {
				failureDetails = toStatusFailureFields(
					classifyNmiFailure(
						{ condition, response_code: action.response_code, responsetext: action.response_text },
						FAILURE_STEPS.WEBHOOK
					)
				);
			}

			return {
				success: true,
				data: {
					status_code: condition || eventType,
					payment_id: eventBody.transaction_id,
					payment_ref: eventBody.order_id,
					event_type: eventType,
					raw_response: event,
					...failureDetails,
				},
			};
		} catch (err) {
			console.error('NMI webhook error:', err.message);
			return {
				success: false,
				data: { status_code: 'WEBHOOK_ERROR', message: err.message },
			};
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	/**
	 * Step 3 of the three-step redirect — completes the sale with the token-id
	 * NMI appended to the redirect back. Persists the real transaction id on
	 * success and emits classified failure_* fields on decline/error.
	 */
	async _completeThreeStep(reqId, order, credential, baseUrl, tokenId) {
		const apiKey = credential.API_KEY || credential.SECURITY_KEY;
		const xmlRequest =
			'<complete-action>' +
			`<api-key>${xmlEscape(apiKey)}</api-key>` +
			`<token-id>${xmlEscape(tokenId)}</token-id>` +
			'</complete-action>';

		const resp = await axios.post(`${baseUrl}/api/v2/three-step`, xmlRequest, {
			headers: { 'Content-Type': 'text/xml' },
			metadata: { reqId, order, name: AcqName.nmi, type: Type.nonseamless, steps: Steps.statusCheck },
		});

		const xml = String(resp.data || '');
		const result = extractXml(xml, 'result');
		const resultText = extractXml(xml, 'result-text');
		const resultCode = extractXml(xml, 'result-code');
		const transactionId = extractXml(xml, 'transaction-id');

		if (result === '1') {
			if (transactionId) {
				await Order.updateOne(
					{ _id: order._id },
					{ acquirer_transaction_id: transactionId, temp_order_id: transactionId }
				);
			}
			return {
				success: true,
				data: {
					status_code: 'complete',
					payment_ref: order.trans_id,
					payment_id: transactionId || tokenId,
					raw_response: xml,
				},
			};
		}

		const failureDetails = toStatusFailureFields(
			classifyNmiFailure(
				{ response: result, response_code: resultCode, responsetext: resultText },
				FAILURE_STEPS.AUTHORIZATION
			)
		);
		return {
			success: false,
			data: {
				status_code: 'failed',
				payment_ref: order.trans_id,
				payment_id: transactionId || tokenId,
				raw_response: xml,
				...failureDetails,
			},
		};
	}

	/**
	 * Verifies NMI's `Webhook-Signature: t=<ts>,s=<sig>` header — HMAC-SHA256
	 * of `<ts>.<rawBody>` keyed by the merchant's webhook signing key.
	 */
	_verifyWebhookSignature(webhookData, signingKey) {
		const headers = webhookData?.headers || {};
		const header = headers['webhook-signature'] || headers['Webhook-Signature'] || '';
		const tsMatch = /t=([^,]+)/.exec(header);
		const sigMatch = /s=([^,]+)/.exec(header);
		if (!tsMatch || !sigMatch) {
			return false;
		}
		let rawBody = webhookData?.rawBody;
		if (rawBody == null) {
			rawBody = typeof webhookData?.body === 'string' ? webhookData.body : JSON.stringify(webhookData?.body || {});
		}
		const expected = crypto.createHmac('sha256', signingKey).update(`${tsMatch[1]}.${rawBody}`).digest('hex');
		const received = sigMatch[1];
		// timingSafeEqual throws on length mismatch, so length-check first.
		return received.length === expected.length && crypto.timingSafeEqual(Buffer.from(received), Buffer.from(expected));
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

	async _persistCreateOrderFailure(order, code, message, overrides = {}) {
		try {
			await Order.updateOne(
				{ _id: order._id },
				{
					failure_reason: normalizeFailure({
						source: overrides.source || FAILURE_SOURCES.OUR_END,
						code,
						message,
						step: FAILURE_STEPS.CREATE_ORDER,
					}),
				}
			);
		} catch (_dbErr) {
			console.error('Failed to persist NMI createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { NmiNonSeamlessClient };
