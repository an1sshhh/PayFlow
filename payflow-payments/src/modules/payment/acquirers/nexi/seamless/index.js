// src/modules/payment/acquirers/nexi/seamless/index.js
//
// Nexi (XPay) seamless (raw-card S2S) client — classic XPay
// "Pagamento server-to-server 3DS" flow: card data collected on the PayFlow
// host page is posted server-to-server to XPay; PayFlow drives the 3DS
// redirect and the MAC-signed outcome comes back on the return URL.
//
// GO-LIVE (verify against the live Nexi/XPay account — region/account-specific):
// - Base URLs: sandbox `https://xpaysandbox.nexigroup.com`, production
//   `https://xpay.nexigroup.com`. Older Italian accounts use the legacy host
//   `https://ecommerce.nexi.it` — override via credential.BASE_URL (or the
//   endpoint-specific ORDER_URL / STATUS_URL / REFUND_URL).
// - Credentials: ALIAS (terminal alias / apiKey) + SECRET_KEY ("chiave
//   segreta" used for MAC calculation). Optional: BASE_URL, ORDER_URL,
//   STATUS_URL, REFUND_URL, CURRENCY, TEST_MODE.
// - MAC algorithm (CRITICAL): this client implements the CLASSIC XPay scheme —
//   lower-case hex SHA1 over concatenated `field=value` pairs plus the secret:
//     payment : apiKey, codiceTransazione, importo, divisa, pan, scadenza,
//               cvv, timeStamp                                   (this order)
//     result  : codTrans, esito, importo, divisa, data, orario, codAut
//     status  : apiKey, codiceTransazione, timeStamp
//     refund  : apiKey, codiceTransazione, divisa, importo, timeStamp
//   The newer "XPay Build / Nexi Group" APIs use an API key + JSON body +
//   HMAC instead of SHA1 MACs — if the live account is on that variant this
//   client must be reworked. Confirm the exact S2S endpoint path, signed-field
//   set and order with Nexi before go-live.
// - Amounts: `importo` is in MINOR units (eurocents); `divisa` is the string
//   'EUR' on classic XPay (newer APIs use numeric ISO 4217, e.g. 978).
//   `scadenza` is the card expiry as 'YYYYMM'.
// - 3DS: a challenge is returned as a redirect URL (customer is sent to the
//   ACS and returns to our response handler). Some XPay variants return a raw
//   ACS HTML block instead — that format is NOT supported here and is treated
//   as a failure; verify which variant the live account uses.
// - Outcomes: esito 'OK' = success, 'KO'/'ERRORE' = failure, 'ANNULLO' =
//   customer cancelled; codiceEsito 0 = OK, 116 = 3DS authentication failed,
//   117 = declined by issuer (verify the full table with Nexi).
// - Refunds: NEXI is not mapped in `shared/utils/common.js#convertRefundAmount`
//   (default is passthrough) — add a NEXI minor-unit mapping there at go-live,
//   mirroring the Stripe/Adyen branches, and confirm the storno endpoint.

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

const SANDBOX_BASE_URL = 'https://xpaysandbox.nexigroup.com';
const PRODUCTION_BASE_URL = 'https://xpay.nexigroup.com';
const S2S_PAYMENT_PATH = '/ecomm/api/paga/autenticazione3DS';
const ORDER_STATUS_PATH = '/ecomm/api/bo/situazioneOrdine';
const REFUND_PATH = '/ecomm/api/bo/storna';

// Terminal failure `esito` values on XPay responses and result params.
// 'ANNULLO' is a customer-side cancellation.
const NEXI_FAILURE_ESITI = ['KO', 'ERRORE', 'ANNULLO'];

/** Parse "MM/YY" or "MM/YYYY" into XPay's `scadenza` format 'YYYYMM'. */
function toScadenza(expDate) {
	const [monthStr, yearStr] = String(expDate).replace(/\s+/g, '').split('/');
	let expYear;
	if (yearStr && yearStr.length === 2) {
		const currentYear = new Date().getFullYear();
		const currentCentury = Math.floor(currentYear / 100) * 100;
		const fullYear = currentCentury + parseInt(yearStr, 10);
		expYear = fullYear < currentYear - 20 ? fullYear + 100 : fullYear;
	} else {
		expYear = parseInt(yearStr, 10);
	}
	return `${expYear}${String(parseInt(monthStr, 10)).padStart(2, '0')}`;
}

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * XPay response or result. `esito` 'ANNULLO' is a customer-side cancellation
 * (USER); 'KO'/'ERRORE' are acquirer-side declines (ACQUIRER). `codiceEsito`
 * is XPay-proprietary (not ISO 8583), so an explicit message is always
 * passed. Step is '3DS' when the failure is authentication-related
 * (codiceEsito 116 or an authentication-flavoured `messaggio`), otherwise
 * `defaultStep`.
 * @param {object} params - XPay response/result params ({ esito, codiceEsito, messaggio })
 * @param {string} defaultStep - Step to use when the failure is not 3DS-related
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyNexiFailure(params = {}, defaultStep = FAILURE_STEPS.AUTHORIZATION) {
	const isCancelled = params.esito === 'ANNULLO';
	const code = params.codiceEsito != null && params.codiceEsito !== '' ? String(params.codiceEsito) : null;
	let message = params.messaggio || null;
	if (!message) {
		if (isCancelled) {
			message = 'Transaction cancelled by the customer';
		} else {
			message = `Nexi payment failed (esito: ${params.esito || 'unknown'})`;
		}
	}
	const is3dsFailure = code === '116' || /3-?d(s|\s?secure)|authenticat|autenticazion|otp/i.test(message);
	let source;
	if (isCancelled) {
		source = FAILURE_SOURCES.USER;
	} else {
		source = FAILURE_SOURCES.ACQUIRER;
	}
	let step;
	if (is3dsFailure) {
		step = FAILURE_STEPS.THREE_DS;
	} else {
		step = defaultStep;
	}
	return { source, code, message, step };
}

class NexiSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.nexi, Type.seamless);
	}

	/**
	 * Authorise a card server-to-server (direct/seamless). Card data is
	 * collected on the PayFlow host page and posted to XPay directly; PayFlow
	 * drives the 3DS redirect. Only CARD is supported in seamless mode.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			const pt = order.payment_method_details.type;
			if (pt !== 'CARD') {
				return {
					status: false,
					type: viewTypes.RENDER,
					render_data: { view_name: 'error', message: `Nexi seamless supports CARD only, got ${pt}` },
				};
			}

			const { ALIAS, SECRET_KEY } = credential;
			if (!ALIAS || !SECRET_KEY) {
				await this._persistFailureReason(order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'MISSING_CREDENTIALS',
					message: 'Missing required Nexi credentials',
					step: FAILURE_STEPS.CREATE_ORDER,
				});
				return {
					status: false,
					type: viewTypes.RENDER,
					render_data: { view_name: 'error', message: 'Nexi configuration error' },
				};
			}

			const cd = order.payment_method_details.card_details;
			const codTrans = order.trans_id;
			const divisa = credential.CURRENCY || 'EUR';
			const importo = Math.round(Number(order.amount) * 100);
			const scadenza = toScadenza(cd.exp_date);
			const timeStamp = String(Date.now());
			const mac = this._sha1Hex(
				`apiKey=${ALIAS}codiceTransazione=${codTrans}importo=${importo}divisa=${divisa}` +
					`pan=${cd.card_number}scadenza=${scadenza}cvv=${cd.card_cvv}timeStamp=${timeStamp}${SECRET_KEY}`
			);

			const payload = {
				apiKey: ALIAS,
				codiceTransazione: codTrans,
				importo,
				divisa,
				pan: cd.card_number,
				scadenza,
				cvv: cd.card_cvv,
				nome: order.customer_first_name,
				cognome: order.customer_last_name,
				mail: order.customer_email,
				urlRisposta: `${appUrl}/core/payment/response/${order._id}`,
				timeStamp,
				mac,
			};

			const d = await this.createPayment(payload, credential, reqId, order);

			if (d.esito === 'OK') {
				if (d.idOperazione) {
					await Order.updateOne({ _id: order._id }, { temp_order_id: d.idOperazione });
				}

				// 3DS challenge required -> redirect the customer to the ACS.
				const redirectUrl = d.urlRedirect || d.url || d.acsUrl;
				if (redirectUrl) {
					return {
						status: true,
						type: viewTypes.POST_FORM,
						form: '',
						method: 'get',
						action_url: redirectUrl,
					};
				}

				// Some XPay variants return the ACS challenge as a raw HTML block —
				// not supported here (see go-live header); treat as our failure.
				if (d.html) {
					await this._persistFailureReason(order, {
						source: FAILURE_SOURCES.OUR_END,
						code: 'UNSUPPORTED_3DS_CHALLENGE_FORMAT',
						message: 'Nexi returned an HTML 3DS challenge, which is not supported',
						step: FAILURE_STEPS.THREE_DS,
					});
					return {
						status: false,
						type: viewTypes.RENDER,
						render_data: { view_name: 'error', message: 'Nexi 3DS challenge format not supported' },
					};
				}

				// Frictionless / already authorised: hand control back to our own
				// response handler to reconcile status.
				return {
					status: true,
					type: viewTypes.POST_FORM,
					form: '',
					method: 'get',
					action_url: `${appUrl}/core/payment/response/${order._id}`,
				};
			}

			// Synchronous decline (esito KO/ERRORE/ANNULLO or unknown). Persist
			// acquirer-wise failure classification (additive — status flow unchanged).
			await this._persistFailureReason(order, {
				...classifyNexiFailure(d, FAILURE_STEPS.CREATE_ORDER),
				raw: {
					esito: d.esito || null,
					codiceEsito: d.codiceEsito != null ? d.codiceEsito : null,
					messaggio: d.messaggio || null,
					idOperazione: d.idOperazione || null,
				},
			});
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					message: d.messaggio || `Nexi payment failed (esito: ${d.esito})`,
				},
			};
		} catch (e) {
			console.error('NexiSeamlessClient createOrder error:', e.response?.data?.messaggio || e.message);
			// Persist failure classification: exceptions here are HTTP/network/our
			// errors (synchronous declines come back as esito KO, not HTTP errors),
			// so they are OUR_END.
			await this._persistFailureReason(order, {
				source: FAILURE_SOURCES.OUR_END,
				code: String(e.response?.status || 'CREATE_ORDER_EXCEPTION'),
				message: e.response?.data?.messaggio || e.message || 'Nexi payment failed',
				step: FAILURE_STEPS.CREATE_ORDER,
			});
			return {
				status: false,
				type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					message: e.response?.data?.messaggio || e.message || 'Nexi payment failed',
				},
			};
		}
	}

	/**
	 * Verifies the MAC-signed return-URL params (on `order.callbackdata`) after
	 * the 3DS redirect, or — when no callback params are present — polls the
	 * classic XPay order-status API (situazioneOrdine) by codTrans.
	 */
	async statusCheck(reqId, order, credential) {
		try {
			const { ALIAS, SECRET_KEY } = credential;
			const cb = order.callbackdata || {};

			if (cb.esito) {
				if (!this._verifyResultMac(cb, SECRET_KEY)) {
					console.error('Nexi statusCheck error: callback MAC verification failed');
					return {
						success: false,
						data: {
							status_code: 'MAC_MISMATCH',
							message: 'Nexi callback MAC verification failed',
							payment_ref: order.trans_id,
							raw_response: cb,
							...toStatusFailureFields({
								source: FAILURE_SOURCES.OUR_END,
								code: 'MAC_MISMATCH',
								message: 'Nexi callback MAC verification failed',
								step: FAILURE_STEPS.PAYMENT_RESPONSE,
							}),
						},
					};
				}

				if (cb.codAut) {
					await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: cb.codAut });
				}

				// Failure classification only for terminal failure esiti — success
				// never produces failure_* fields, so the generic clear-on-success
				// in the persistence layer keeps working.
				let failureDetails = {};
				if (NEXI_FAILURE_ESITI.includes(cb.esito)) {
					failureDetails = toStatusFailureFields(classifyNexiFailure(cb, FAILURE_STEPS.AUTHORIZATION));
				}

				return {
					success: cb.esito === 'OK',
					data: {
						status: true,
						status_code: cb.esito,
						payment_ref: cb.codTrans || order.trans_id,
						payment_id: cb.codAut || '',
						raw_response: cb,
						...failureDetails,
					},
				};
			}

			// No return-URL params — poll the order-status API by codTrans.
			// GO-LIVE: response shape (report/dettaglio/stato) is the classic
			// situazioneOrdine contract; verify against the live account.
			const statusUrl = credential.STATUS_URL || `${this._baseUrl(credential)}${ORDER_STATUS_PATH}`;
			const timeStamp = String(Date.now());
			const mac = this._sha1Hex(
				`apiKey=${ALIAS}codiceTransazione=${order.trans_id}timeStamp=${timeStamp}${SECRET_KEY}`
			);
			const resp = await axios.post(
				statusUrl,
				{ apiKey: ALIAS, codiceTransazione: order.trans_id, timeStamp, mac },
				{
					headers: { 'Content-Type': 'application/json' },
					metadata: { reqId, order, name: AcqName.nexi, type: Type.seamless, steps: Steps.statusCheck },
				}
			);

			const d = resp.data || {};
			const report = Array.isArray(d.report) ? d.report[0] : d.report || {};
			const detail = Array.isArray(report.dettaglio) ? report.dettaglio[0] : report.dettaglio || {};
			const stato = String(detail.stato || '');
			const isSuccess = d.esito === 'OK' && /autorizzato|contabilizzato|incassato/i.test(stato);
			const isFailure = d.esito !== 'OK' || /negato|rifiutato|annullato/i.test(stato);

			let failureDetails = {};
			if (isFailure) {
				const failureParams = {
					esito: /annullato/i.test(stato) ? 'ANNULLO' : d.esito || 'KO',
					codiceEsito: detail.codiceEsito != null ? detail.codiceEsito : d.codiceEsito,
					messaggio: detail.messaggio || d.messaggio || (stato ? `Nexi order state: ${stato}` : null),
				};
				failureDetails = toStatusFailureFields(classifyNexiFailure(failureParams, FAILURE_STEPS.AUTHORIZATION));
			}

			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: stato || d.esito || 'UNKNOWN',
					payment_ref: order.trans_id,
					payment_id: detail.codiceAutorizzazione || '',
					raw_response: d,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('NexiSeamlessClient statusCheck error:', error.response?.data?.messaggio || error.message);
			return {
				success: false,
				data: {
					status_code: 'STATUS_CHECK_ERROR',
					message: error.message || 'Status check failed',
					raw_response: error.response?.data || { error: error.message },
				},
			};
		}
	}

	/**
	 * Refunds (storno) via the classic XPay back-office API by codTrans.
	 * GO-LIVE: confirm the storno endpoint/signed fields, and map NEXI to
	 * minor units in `convertRefundAmount` (currently a passthrough default).
	 */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const { ALIAS, SECRET_KEY } = credential;
			if (!ALIAS || !SECRET_KEY) {
				return {
					success: false,
					message: 'Missing required Nexi credentials',
					status_code: 'REFUND_MISSING_CREDENTIALS',
				};
			}

			const refundUrl = credential.REFUND_URL || `${this._baseUrl(credential)}${REFUND_PATH}`;
			const divisa = credential.CURRENCY || 'EUR';
			const importo = convertRefundAmount(refundAmount, AcqName.nexi, Type.seamless);
			const timeStamp = String(Date.now());
			const mac = this._sha1Hex(
				`apiKey=${ALIAS}codiceTransazione=${order.trans_id}divisa=${divisa}importo=${importo}timeStamp=${timeStamp}${SECRET_KEY}`
			);

			const resp = await axios.post(
				refundUrl,
				{ apiKey: ALIAS, codiceTransazione: order.trans_id, divisa, importo, timeStamp, mac },
				{
					headers: { 'Content-Type': 'application/json' },
					metadata: { reqId, order, name: AcqName.nexi, type: Type.seamless, steps: Steps.refundOrder },
				}
			);

			const d = resp.data || {};
			if (d.esito !== 'OK') {
				return {
					success: false,
					message: d.messaggio || 'Nexi refund failed',
					error_code: d.codiceEsito,
					raw_response: d,
				};
			}
			return {
				success: true,
				status_code: d.esito,
				refundid: d.idOperazione || '',
				raw_response: d,
			};
		} catch (err) {
			console.error('NexiSeamlessClient refund error:', err.response?.data?.messaggio || err.message);
			return {
				success: false,
				message: err.response?.data?.messaggio || err.message,
				error_code: err.response?.status,
				raw_response: err.response?.data || { error: err.message },
			};
		}
	}

	/**
	 * Verifies a Nexi S2S notification — the same MAC-signed param set as the
	 * return URL (codTrans/esito/importo/divisa/data/orario/codAut + mac).
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const { SECRET_KEY } = credential;
			const data = webhookData?.body || webhookData || {};
			if (!SECRET_KEY) {
				return { success: false, message: 'Missing Nexi SECRET_KEY for webhook verification' };
			}

			const verified = this._verifyResultMac(data, SECRET_KEY);
			if (!verified) {
				console.error('NexiSeamlessClient webhook error: MAC verification failed');
				return {
					success: false,
					verified: false,
					message: 'Nexi webhook MAC verification failed',
					data: {
						status_code: 'MAC_MISMATCH',
						payment_ref: data.codTrans,
						raw_response: data,
						...toStatusFailureFields({
							source: FAILURE_SOURCES.OUR_END,
							code: 'MAC_MISMATCH',
							message: 'Nexi webhook MAC verification failed',
							step: FAILURE_STEPS.WEBHOOK,
						}),
					},
				};
			}

			let failureDetails = {};
			if (NEXI_FAILURE_ESITI.includes(data.esito)) {
				failureDetails = toStatusFailureFields(classifyNexiFailure(data, FAILURE_STEPS.WEBHOOK));
			}

			return {
				success: true,
				verified: true,
				data: {
					status_code: data.esito,
					payment_ref: data.codTrans,
					payment_id: data.codAut || '',
					raw_response: data,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('NexiSeamlessClient webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	/**
	 * POSTs the S2S payment request to XPay. Split out so tests can stub the
	 * HTTP hop. The payload contains raw PAN/CVV — never log it.
	 */
	async createPayment(payload, credential, reqId, order) {
		const url = credential.ORDER_URL || `${this._baseUrl(credential)}${S2S_PAYMENT_PATH}`;
		const resp = await axios.post(url, payload, {
			headers: { 'Content-Type': 'application/json' },
			metadata: { reqId, order, name: AcqName.nexi, type: Type.seamless, steps: Steps.createOrder },
		});
		return resp.data || {};
	}

	/**
	 * Persists a `failure_reason`-only update. Additive — no status write, and
	 * DB errors never break the payment flow.
	 * @param {object} order - The order document (needs `_id`)
	 * @param {object} failureInput - Partial failure details for normalizeFailure
	 * @returns {Promise<void>}
	 */
	async _persistFailureReason(order, failureInput) {
		try {
			await Order.updateOne({ _id: order._id }, { failure_reason: normalizeFailure(failureInput) });
		} catch (_dbErr) {
			console.error('Failed to persist Nexi failure_reason to DB:', _dbErr);
		}
	}

	/** Resolve the XPay base URL: credential override, else TEST_MODE flag. */
	_baseUrl(credential) {
		if (credential.BASE_URL) {
			return credential.BASE_URL.replace(/\/$/, '');
		}
		const isTest = credential.TEST_MODE === true || credential.TEST_MODE === 'true';
		if (isTest) {
			return SANDBOX_BASE_URL;
		}
		return PRODUCTION_BASE_URL;
	}

	/** Lower-case hex SHA1 — the classic XPay MAC digest. */
	_sha1Hex(input) {
		return crypto.createHash('sha1').update(input, 'utf8').digest('hex');
	}

	/**
	 * Computes the classic XPay result/notification MAC:
	 * SHA1(codTrans=..esito=..importo=..divisa=..data=..orario=..codAut=..<secret>).
	 * Missing params are signed as empty strings.
	 */
	_resultMac(params, secretKey) {
		const v = (x) => (x == null ? '' : String(x));
		return this._sha1Hex(
			`codTrans=${v(params.codTrans)}esito=${v(params.esito)}importo=${v(params.importo)}` +
				`divisa=${v(params.divisa)}data=${v(params.data)}orario=${v(params.orario)}` +
				`codAut=${v(params.codAut)}${secretKey}`
		);
	}

	/** Constant-time MAC comparison (length-checked before timingSafeEqual). */
	_verifyResultMac(params, secretKey) {
		const receivedMac = params.mac ? String(params.mac).toLowerCase() : '';
		const computedMac = this._resultMac(params, secretKey);
		return (
			receivedMac.length === computedMac.length &&
			crypto.timingSafeEqual(Buffer.from(receivedMac), Buffer.from(computedMac))
		);
	}
}

module.exports = { NexiSeamlessClient };
