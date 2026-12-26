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

// NMI Direct Post (Payment API) seamless client — card data is collected on the
// PayFlow host page and sent server-to-server to NMI's form-urlencoded query API.
//
// TODO(go-live) — built from PUBLIC NMI docs, verify against the merchant's
// NMI onboarding pack before enabling live traffic:
// - BASE_URL: prod `https://secure.nmi.com` (white-label gateways use their own
//   domain); override via credential.BASE_URL.
// - Credential field name assumed `SECURITY_KEY` (the Payment API security key).
// - `response` flag: 1 = approved, 2 = declined, 3 = error in transaction data
//   or system error. `response_code` is NMI's proprietary 3-digit result code
//   (100 approved, 2xx declines, 3xx rejects/errors) — NOT ISO 8583, so an
//   explicit message from `responsetext` is always passed to the classifier.
// - `ccexp` is 4-digit 'MMYY' (converted from our 'MM/YY' card_details format).
// - 3DS: NMI Direct Post is typically frictionless server-side. If the gateway
//   returns an ACS/redirect URL (three-step/Gateway.js style `form_url` /
//   `redirect_url` / `acs_url`) we redirect the customer to it; otherwise there
//   is no 3DS branch. Verify the merchant's 3DS configuration at go-live.
// - Refunds go through `transact.php` with type=refund + transactionid; amount
//   is MAJOR units with 2 decimals. `convertRefundAmount` has no NMI entry yet
//   (default branch) — verify/add the NMI_SL mapping at go-live.
// - statusCheck uses `query.php` which returns XML; we parse it minimally
//   (first <condition>/<transaction_id>/<response_text> occurrence).
// - Webhooks: NMI signs with `Webhook-Signature: t=<ts>,s=<hmac-sha256>` over
//   `<ts>.<rawBody>` keyed by the signing key; verified only when
//   credential.SIGNING_KEY is present.

const DEFAULT_BASE_URL = 'https://secure.nmi.com';

// query.php <condition> values that are terminal failures. 'canceled' and
// 'abandoned' are customer-side outcomes; 'failed' is an acquirer decline.
const NMI_FAILURE_CONDITIONS = ['failed', 'canceled', 'abandoned'];

/**
 * Parses NMI's URL-encoded querystring response body (e.g.
 * `response=1&responsetext=SUCCESS&transactionid=123...`) into a plain object.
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

/** Convert 'MM/YY' or 'MM/YYYY' card expiry into NMI's 4-digit 'MMYY'. */
function toCcexp(expDate) {
	const [month, year] = String(expDate || '')
		.replace(/\s+/g, '')
		.split('/');
	const mm = String(month || '').padStart(2, '0');
	const yy = String(year || '').slice(-2);
	return `${mm}${yy}`;
}

/**
 * Builds the partial failure input (source/code/message/step) for a failed NMI
 * payload (Direct Post response, query.php condition, or webhook action). NMI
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

class NmiSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.nmi, Type.seamless);
	}

	/**
	 * Runs an NMI Direct Post `sale` server-to-server (seamless). Card data is
	 * collected on the PayFlow host page and sent to NMI directly. Only CARD is
	 * supported in seamless mode. NMI Direct Post is typically frictionless —
	 * if the gateway returns a 3DS/ACS redirect URL we drive it, otherwise the
	 * sale settles synchronously.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			const pt = order.payment_method_details.type;
			if (pt !== 'CARD') {
				return {
					status: false,
					type: viewTypes.RENDER,
					render_data: { view_name: 'error', message: `NMI seamless supports CARD only, got ${pt}` },
				};
			}

			const baseUrl = (credential.BASE_URL || DEFAULT_BASE_URL).replace(/\/$/, '');
			const cd = order.payment_method_details.card_details;

			const body = new URLSearchParams({
				security_key: credential.SECURITY_KEY,
				type: 'sale',
				amount: Number(order.amount).toFixed(2),
				ccnumber: cd.card_number,
				ccexp: toCcexp(cd.exp_date),
				cvv: cd.card_cvv,
				currency: order.curr_code.toUpperCase(),
				orderid: order.trans_id,
				order_description: order.desc || 'NMI Payment',
				email: order.customer_email,
				first_name: order.customer_first_name,
				last_name: order.customer_last_name,
				phone: order.customer_mobile,
			});

			const resp = await axios.post(`${baseUrl}/api/transact.php`, body.toString(), {
				headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
				metadata: { reqId, order, name: AcqName.nmi, type: Type.seamless, steps: Steps.createOrder },
			});

			const parsed = parseNmiResponse(resp.data);

			if (parsed.transactionid) {
				await Order.updateOne({ _id: order._id }, { temp_order_id: parsed.transactionid });
			}

			// Rare 3DS/ACS redirect (gateway-configured) -> redirect the customer.
			const redirectUrl = parsed.redirect_url || parsed.form_url || parsed.acs_url;
			if (redirectUrl) {
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: redirectUrl,
				};
			}

			// Approved synchronously -> hand control back to our own response
			// handler to reconcile status.
			if (String(parsed.response) === '1') {
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: `${appUrl}/core/payment/response/${order._id}`,
				};
			}

			// Declined (response=2) or errored (response=3). Persist acquirer-wise
			// failure classification (additive — status flow unchanged).
			const failureInput = classifyNmiFailure(parsed, FAILURE_STEPS.CREATE_ORDER);
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							...failureInput,
							raw: {
								response: parsed.response || null,
								response_code: parsed.response_code || null,
								responsetext: parsed.responsetext || null,
								transactionid: parsed.transactionid || null,
							},
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist NMI createOrder failure_reason to DB:', _dbErr);
			}
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					message: parsed.responsetext || `NMI payment failed (response=${parsed.response || 'unknown'})`,
				},
			};
		} catch (e) {
			// Never log the request/response verbatim here — the sale request body
			// carries raw PAN/CVV.
			console.error('NmiSeamlessClient createOrder error:', e.message);
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							source: FAILURE_SOURCES.OUR_END,
							code: String(e.response?.status || 'CREATE_ORDER_EXCEPTION'),
							message: e.message || 'NMI payment failed',
							step: FAILURE_STEPS.CREATE_ORDER,
							raw: null,
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist NMI createOrder failure_reason to DB:', _dbErr);
			}
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: { view_name: 'error', message: e.message || 'NMI payment failed' },
			};
		}
	}

	/**
	 * Queries the transaction via NMI's query.php (XML response, parsed
	 * minimally for condition/transaction_id/response_text).
	 */
	async statusCheck(reqId, order, credential) {
		try {
			if (!order.temp_order_id) {
				throw new Error('Missing temp_order_id for status check');
			}
			const baseUrl = (credential.BASE_URL || DEFAULT_BASE_URL).replace(/\/$/, '');
			const body = new URLSearchParams({
				security_key: credential.SECURITY_KEY,
				transaction_id: order.temp_order_id,
			});

			const resp = await axios.post(`${baseUrl}/api/query.php`, body.toString(), {
				headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
				metadata: { reqId, order, name: AcqName.nmi, type: Type.seamless, steps: Steps.statusCheck },
			});

			const xml = String(resp.data || '');
			const condition = extractXml(xml, 'condition');
			const transactionId = extractXml(xml, 'transaction_id');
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
					payment_id: transactionId || order.temp_order_id,
					raw_response: xml,
					...failureDetails,
				},
			};
		} catch (err) {
			console.error('NmiSeamlessClient statusCheck error:', err.message);
			return {
				success: false,
				data: {
					status_code: 'STATUS_CHECK_ERROR',
					message: err.message || 'Status check failed',
					raw_response: err.response?.data || { error: err.message },
				},
			};
		}
	}

	/** Refund a settled transaction via transact.php (full or partial). */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.nmi, Type.seamless);
			const baseUrl = (credential.BASE_URL || DEFAULT_BASE_URL).replace(/\/$/, '');
			const body = new URLSearchParams({
				security_key: credential.SECURITY_KEY,
				type: 'refund',
				transactionid: order.temp_order_id,
				amount: Number(convertedAmount).toFixed(2),
			});

			const resp = await axios.post(`${baseUrl}/api/transact.php`, body.toString(), {
				headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
				metadata: { reqId, order, name: AcqName.nmi, type: Type.seamless, steps: Steps.refundOrder },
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
			console.error('NmiSeamlessClient refund error:', err.message);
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
			console.error('NmiSeamlessClient webhook error:', err.message);
			return {
				success: false,
				data: { status_code: 'WEBHOOK_ERROR', message: err.message },
			};
		}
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
}

module.exports = { NmiSeamlessClient };
