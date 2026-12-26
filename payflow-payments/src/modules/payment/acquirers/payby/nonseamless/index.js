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

// PayBy (UAE) hosted-cashier non-seamless client.
//
// Flow: create a signed order at PayBy → redirect the customer to the returned
// `cashierUrl` (PayBy hosted wallet + card cashier) → PayBy redirects back to
// our response URL and posts an RSA-signed webhook; statusCheck queries the
// order by merchantOrderNo. Seamless (raw-card S2S) is NOT applicable — PayBy
// is a hosted cashier.
//
// Requests are signed with the merchant RSA private key
// (`credential.PRIVATE_KEY_PEM`, RSA-SHA256 → base64) and sent with
// `partnerId` / `sign` / `signType: 'RSA'` / `nonceStr` / `timestamp` headers.
// PayBy-originated payloads (webhooks) are verified with
// `credential.PAYBY_PUBLIC_KEY_PEM`.
//
// TODO(go-live) — ALL of the following are UNVERIFIED against live PayBy docs
// and are go-live-critical:
// - BASE_URL: prod `https://api.payby.com`, sandbox `https://uat.test.payby.com`
//   (override via credential.BASE_URL).
// - **RSA signing canonical string** (`_canonicalString`): the exact string
//   PayBy signs over (sorted params vs raw JSON body + nonce + timestamp) and
//   the exact header names (`partnerId`/`sign`/`signType`/`nonceStr`/
//   `timestamp`) MUST be confirmed with PayBy integration docs / sandbox.
// - **Endpoints**: create `/inside/pay/inagencyPay` (cashier aggregation
//   variant `/inside/pay/aggregation`), status query and refund paths below.
// - **paySceneCode**: 'PbBankCardPayGate' (card gate) vs 'DynamicQrCode' —
//   confirm the scene code provisioned on the merchant account
//   (override via credential.PAY_SCENE_CODE).
// - **Amount format**: PayBy docs show `totalAmount: { currency: 'AED',
//   amount: '1.00' }` (major-unit decimal string). `order.amount` is sent as a
//   2dp string; confirm minor (fils) vs major units per live spec. Refunds:
//   PAYBY_NSL is not registered in `convertRefundAmount` (passthrough today) —
//   confirm the unit and register the combination there at go-live.
// - Webhook signature header name and signed content (raw body assumed), and
//   the exact orderStatus vocabulary (PAID/SUCCESS/CLOSED/FAIL/PENDING assumed).

const DEFAULT_BASE_URL = 'https://api.payby.com';
const CREATE_ORDER_PATH = '/inside/pay/inagencyPay';
const STATUS_CHECK_PATH = '/inside/pay/orderQuery';
const REFUND_PATH = '/inside/pay/refund';
const DEFAULT_PAY_SCENE_CODE = 'PbBankCardPayGate';

// PayBy order statuses (assumed vocabulary — see go-live TODO above).
const PAYBY_SUCCESS_STATUSES = ['PAID', 'SUCCESS', 'SETTLED'];
const PAYBY_FAILURE_STATUSES = ['FAIL', 'FAILED', 'CLOSED', 'CANCELLED', 'CANCELED', 'EXPIRED'];
const PAYBY_USER_CANCEL_STATUSES = ['CANCELLED', 'CANCELED'];

/**
 * Classifies a failed PayBy payload (status-query body or webhook content).
 * FAIL/CLOSED map to ACQUIRER; customer cancellation on the hosted cashier
 * maps to USER; signature/validation/parameter errors map to OUR_END. Step is
 * '3DS' when the failure text is authentication-related, otherwise
 * 'AUTHORIZATION'.
 * @param {object} payload - PayBy body ({ status, orderStatus, failCode, failDesc, message })
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyPaybyFailure(payload = {}) {
	const status = String(payload.status || payload.orderStatus || '').toUpperCase();
	const code = payload.failCode || payload.errorCode || payload.code || status || null;
	const acquirerText = payload.failDesc || payload.message || payload.msg || null;
	const text = `${code || ''} ${acquirerText || ''}`;
	const is3dsFailure = /3-?d(s|\s?secure)|authenticat|otp/i.test(text);

	let source;
	if (PAYBY_USER_CANCEL_STATUSES.includes(status) || /cancel/i.test(text)) {
		source = FAILURE_SOURCES.USER;
	} else if (/signature|sign\b|invalid.?sign|validat|parameter|param\b/i.test(text)) {
		source = FAILURE_SOURCES.OUR_END;
	} else {
		source = FAILURE_SOURCES.ACQUIRER;
	}

	let step;
	if (is3dsFailure) {
		step = FAILURE_STEPS.THREE_DS;
	} else {
		step = FAILURE_STEPS.AUTHORIZATION;
	}

	let fallbackMessage;
	if (source === FAILURE_SOURCES.USER) {
		fallbackMessage = 'Payment cancelled by customer on PayBy cashier';
	} else {
		fallbackMessage = `PayBy payment failed (${code || 'FAILED'})`;
	}

	return {
		source,
		code,
		message: acquirerText || fallbackMessage,
		step,
	};
}

class PaybyNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.payby, Type.nonseamless);
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		const { PARTNER_ID, PRIVATE_KEY_PEM } = credential || {};
		const baseUrl = credential?.BASE_URL || DEFAULT_BASE_URL;

		if (!PARTNER_ID || !PRIVATE_KEY_PEM) {
			await this._persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required PayBy credentials');
			return this._createErrorResponse('PayBy configuration error');
		}

		try {
			const payload = {
				merchantOrderNo: order.trans_id,
				subject: order.desc || order.ord_title || order.trans_id,
				// TODO(go-live): amount format UNVERIFIED — major-unit decimal string assumed.
				totalAmount: {
					currency: (order.curr_code || 'AED').toUpperCase(),
					amount: Number(order.amount).toFixed(2),
				},
				paySceneCode: credential.PAY_SCENE_CODE || DEFAULT_PAY_SCENE_CODE,
				notifyUrl: `${appUrl}/core/acquirer_webhook/payby`,
				redirectUrl: `${appUrl}/core/payment/response/${order._id}`,
			};

			const bodyString = JSON.stringify(payload);
			const response = await axios.post(`${baseUrl}${CREATE_ORDER_PATH}`, payload, {
				headers: this._buildSignedHeaders(bodyString, credential),
				metadata: { reqId, order, name: AcqName.payby, type: Type.nonseamless, steps: Steps.createOrder },
			});

			const resp = response.data || {};
			const head = resp.head || {};
			const body = resp.body || resp;
			const cashierUrl = body.cashierUrl || body.interActionParams?.cashierUrl || null;

			if (cashierUrl) {
				if (body.orderNo) {
					await Order.updateOne({ _id: order._id }, { temp_order_id: body.orderNo });
				}
				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.REDIRECT,
					render_data: {
						view_name: 'redirect',
						type: 'REDIRECT',
						action_url: cashierUrl,
						form_fields: { order_no: body.orderNo || '' },
						method: 'GET',
					},
					acquirer_type: `${AcqName.payby}_${Type.nonseamless}`,
				};
			}

			const message = head.msg || body.failDesc || resp.message || 'PayBy order creation failed';
			await this._persistCreateOrderFailure(order, head.code || body.status || 'CREATE_ORDER_FAILED', message, {
				source: FAILURE_SOURCES.ACQUIRER,
			});
			return this._createErrorResponse('Payment processing error');
		} catch (e) {
			const errBody = e.response?.data || {};
			const apiError = errBody.head?.msg || errBody.message || e.message || 'PayBy order creation failed';
			console.error('Error in createOrder payby_nonseamless', apiError);

			let source;
			if (e.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			await this._persistCreateOrderFailure(order, errBody.head?.code || 'CREATE_ORDER_EXCEPTION', apiError, {
				source,
			});
			return this._createErrorResponse('Payment processing error');
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			const baseUrl = credential?.BASE_URL || DEFAULT_BASE_URL;
			if (!credential?.PARTNER_ID || !credential?.PRIVATE_KEY_PEM) {
				return this._statusFailure('FAILED', 'Missing required PayBy credentials', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'MISSING_CREDENTIALS',
					message: 'Missing required PayBy credentials',
					step: FAILURE_STEPS.STATUS_CHECK,
				});
			}

			const payload = { merchantOrderNo: order.trans_id };
			const bodyString = JSON.stringify(payload);
			const response = await axios.post(`${baseUrl}${STATUS_CHECK_PATH}`, payload, {
				headers: this._buildSignedHeaders(bodyString, credential),
				metadata: { reqId, order, name: AcqName.payby, type: Type.nonseamless, steps: Steps.statusCheck },
			});

			const resp = response.data || {};
			const body = resp.body || resp;
			const status = String(body.status || body.orderStatus || '').toUpperCase();

			if (body.orderNo) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: body.orderNo });
			}

			const isSuccess = PAYBY_SUCCESS_STATUSES.includes(status);
			let failureDetails = {};
			if (!isSuccess && PAYBY_FAILURE_STATUSES.includes(status)) {
				failureDetails = toStatusFailureFields(classifyPaybyFailure(body));
			}

			return {
				success: isSuccess,
				data: {
					status: true,
					status_code: status || 'PENDING',
					payment_ref: body.merchantOrderNo || order.trans_id,
					payment_id: body.orderNo || order.temp_order_id || '',
					raw_response: resp,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('PayBy statusCheck error:', error.message);
			let source;
			if (error.response) {
				source = FAILURE_SOURCES.ACQUIRER;
			} else {
				source = FAILURE_SOURCES.OUR_END;
			}
			return this._statusFailure('ERROR', error.message, order, {
				source,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'PayBy status check failed',
				step: FAILURE_STEPS.STATUS_CHECK,
			});
		}
	}

	async refund(reqId, order, credential, refundAmount) {
		try {
			const baseUrl = credential?.BASE_URL || DEFAULT_BASE_URL;
			if (!credential?.PARTNER_ID || !credential?.PRIVATE_KEY_PEM) {
				return { success: false, message: 'Missing required PayBy credentials' };
			}

			// TODO(go-live): PAYBY_NSL is not registered in convertRefundAmount
			// (passthrough) — confirm minor (fils) vs major units per live spec.
			const convertedAmount = convertRefundAmount(refundAmount, AcqName.payby, Type.nonseamless);
			const refundMerchantOrderNo = `${order.trans_id}R${crypto.randomInt(1000, 10000)}`;
			const payload = {
				originMerchantOrderNo: order.trans_id,
				refundMerchantOrderNo,
				amount: {
					currency: (order.curr_code || 'AED').toUpperCase(),
					amount: Number(convertedAmount).toFixed(2),
				},
			};

			const bodyString = JSON.stringify(payload);
			const response = await axios.post(`${baseUrl}${REFUND_PATH}`, payload, {
				headers: this._buildSignedHeaders(bodyString, credential),
				metadata: { reqId, order, name: AcqName.payby, type: Type.nonseamless, steps: Steps.refundOrder },
			});

			const resp = response.data || {};
			const head = resp.head || {};
			const body = resp.body || resp;
			const accepted = head.applyStatus === 'SUCCESS' || !!body.refundStatus || !!body.orderNo;

			if (accepted) {
				return {
					success: true,
					status_code: body.refundStatus || head.applyStatus || 'ACCEPTED',
					payment_ref: refundMerchantOrderNo,
					payment_id: body.orderNo || order.acquirer_transaction_id || '',
					raw_response: resp,
				};
			}
			return { success: false, message: head.msg || body.failDesc || 'PayBy refund failed', raw_response: resp };
		} catch (err) {
			console.error('PayBy refund error:', err.message);
			return { success: false, message: err.message };
		}
	}

	/**
	 * Handles the PayBy asynchronous notification. Verifies the RSA-SHA256
	 * signature over the raw body with `credential.PAYBY_PUBLIC_KEY_PEM` when
	 * both are available (TODO(go-live): signature header name and signed
	 * content are UNVERIFIED; the generic webhook layer currently invokes
	 * `client.webhook(webhookData)` without credentials — wire the credential
	 * lookup before enforcing verification).
	 */
	async webhook(webhookData, credential = {}) {
		try {
			const { headers = {}, rawBody = '' } = webhookData || {};
			const notify = webhookData?.body || webhookData || {};
			const content = notify.bizContent || notify.body || notify;

			const signature = headers.sign || headers['x-payby-signature'] || notify.sign || '';
			const publicKey = credential.PAYBY_PUBLIC_KEY_PEM;
			if (publicKey && signature) {
				const signedContent = rawBody || JSON.stringify(notify);
				if (!this._verify(signedContent, signature, publicKey)) {
					return { status: false, message: 'Invalid PayBy webhook signature', raw_response: webhookData };
				}
			}

			const status = String(content.status || content.orderStatus || '').toUpperCase();
			let status_code;
			if (PAYBY_SUCCESS_STATUSES.includes(status)) {
				status_code = 'CAPTURED';
			} else if (PAYBY_FAILURE_STATUSES.includes(status)) {
				status_code = 'FAIL';
			} else {
				status_code = 'PENDING';
			}

			const merchantOrderNo = content.merchantOrderNo || '';
			const orderNo = content.orderNo || '';
			if (!merchantOrderNo && !orderNo) {
				throw new Error('Missing merchantOrderNo/orderNo in PayBy webhook data');
			}

			const webhookUpdate = {
				status: status_code,
				acquirer_transaction_id: orderNo,
			};
			if (status_code === 'FAIL') {
				const failureInput = classifyPaybyFailure(content);
				let step;
				if (failureInput.step === FAILURE_STEPS.THREE_DS) {
					step = FAILURE_STEPS.THREE_DS;
				} else {
					step = FAILURE_STEPS.WEBHOOK;
				}
				webhookUpdate.failure_reason = normalizeFailure({
					...failureInput,
					step,
					raw: {
						status: status || null,
						failCode: content.failCode || null,
						failDesc: content.failDesc || content.message || null,
					},
				});
			}

			let query;
			if (merchantOrderNo) {
				query = { trans_id: merchantOrderNo };
			} else {
				query = { temp_order_id: orderNo };
			}
			const order = await Order.findOneAndUpdate(query, webhookUpdate, { new: true });

			return {
				status: true,
				order,
				status_code,
				transaction_id: order?.trans_id || merchantOrderNo,
				pay_id: orderNo,
				req_body: webhookData,
				acqName: `${AcqName.payby}_${Type.nonseamless}`,
			};
		} catch (err) {
			console.error('PayBy webhook error:', err.message);
			return { status: false, message: err.message, raw_response: webhookData };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	/**
	 * Signs a canonical string with the merchant RSA private key
	 * (RSA-SHA256 → base64). Never log the private key.
	 * @param {string} bodyString - Canonical string to sign
	 * @param {string} privateKeyPem - Merchant RSA private key (PEM)
	 * @returns {string} base64 signature
	 */
	_sign(bodyString, privateKeyPem) {
		const signer = crypto.createSign('RSA-SHA256');
		signer.update(bodyString, 'utf8');
		return signer.sign(privateKeyPem, 'base64');
	}

	/**
	 * Verifies a PayBy RSA-SHA256 signature with the PayBy public key.
	 * @param {string} content - The signed content
	 * @param {string} signature - base64 signature from PayBy
	 * @param {string} publicKeyPem - PayBy RSA public key (PEM)
	 * @returns {boolean}
	 */
	_verify(content, signature, publicKeyPem) {
		try {
			const verifier = crypto.createVerify('RSA-SHA256');
			verifier.update(content, 'utf8');
			return verifier.verify(publicKeyPem, String(signature), 'base64');
		} catch (err) {
			console.error('PayBy signature verification error:', err.message);
			return false;
		}
	}

	/**
	 * Builds the canonical string PayBy signs over.
	 * TODO(go-live): UNVERIFIED — confirm against PayBy docs whether the
	 * canonical string is sorted request params or raw JSON body + nonce +
	 * timestamp, and in which order/joiner.
	 */
	_canonicalString(bodyString, nonceStr, timestamp) {
		return `${bodyString}&nonceStr=${nonceStr}&timestamp=${timestamp}`;
	}

	/**
	 * Builds the signed PayBy request headers for a JSON body string.
	 * TODO(go-live): header names UNVERIFIED.
	 */
	_buildSignedHeaders(bodyString, credential) {
		const nonceStr = crypto.randomBytes(16).toString('hex');
		const timestamp = String(Date.now());
		const sign = this._sign(this._canonicalString(bodyString, nonceStr, timestamp), credential.PRIVATE_KEY_PEM);
		return {
			'Content-Type': 'application/json',
			partnerId: credential.PARTNER_ID,
			sign,
			signType: 'RSA',
			nonceStr,
			timestamp,
		};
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
			console.error('Failed to persist PayBy createOrder failure_reason to DB:', _dbErr);
		}
	}
}

module.exports = { PaybyNonSeamlessClient };
