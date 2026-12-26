const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const Refund = require('../../../../../database/models/refundModel.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { StepStatus } = require('../../../../../types/stepStatus.js');
const {
	FAILURE_SOURCES,
	FAILURE_STEPS,
	normalizeFailure,
	toStatusFailureFields,
} = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');
const {
	NUVEI_REFUND_FAILURE_STATUSES,
	NUVEI_REFUND_SUCCESS_STATUSES,
	apiUrl,
	buildApiChecksum,
	classifyNuveiFailure,
	formatAmount,
	isFailureStatus,
	isSuccessStatus,
	mapNuveiRefundStatus,
	nuveiTimestamp,
	parseExpiry,
	verifyDmnChecksum,
} = require('../utils/nuveiProtocol.js');

// Nuvei (ex-SafeCharge) seamless client — the REST Direct API.
//
// Flow: `getSessionToken.do` -> `initPayment.do` (3DS v2 data collection) ->
// `payment.do` (authorization). Card data is collected on the PayFlow host page
// and posted straight to Nuvei; PayFlow drives the 3DS step-up. Three outcomes
// come back from `payment.do` and each is surfaced differently:
//
//   APPROVED  -> frictionless, hand control back to our response handler.
//   REDIRECT  -> Nuvei returns `redirectUrl`; redirect the customer (this is
//                also the APM / 3DS-redirect path).
//   DECLINED / ERROR with a challenge -> `paymentOption.card.threeD.acsUrl` plus
//                `cReq`; the challenge is a POST form, so it renders `post_form`
//                rather than a redirect.
//
// initPayment is what makes 3DS v2 work: it returns the 3DS server transaction
// id that `payment.do` must reference as `relatedTransactionId`, along with the
// ACS `methodUrl`/`methodPayload` used for device fingerprinting. It can be
// switched off per merchant with `ENABLE_3DS_INIT: false` for accounts running
// 3DS externally or 3DS-exempt MOTO traffic.
//
// TODO(go-live): confirm against the merchant's Nuvei account —
//   - Checksum field ORDER for getSessionToken / initPayment / payment /
//     refundTransaction (a wrong order fails with errCode 1001).
//   - Whether the account requires the full 3DS v2 device-fingerprint round trip
//     (methodUrl/methodPayload posted to a hidden iframe before payment.do). This
//     client sends `methodCompletionInd: 'U'` — unavailable — which Nuvei accepts
//     but which can reduce frictionless rates.
//   - `getPaymentStatus.do` is session-scoped: it answers for the session token
//     stored at createOrder time and stops answering once that session expires.
//     Set TRANSACTION_DETAILS_URL so later polls (and refund reconciliation) can
//     fall back to a transaction-id lookup.
//   - Whether the merchant is provisioned for raw-PAN Direct API at all (it is
//     PCI-gated); if not, this client must not be enabled.

class NuveiSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.nuvei, Type.seamless);
	}

	/**
	 * Opens a Nuvei API session.
	 * @param {string} reqId - Request id for logging.
	 * @param {object} order - The order document (MongoDB).
	 * @param {object} credential - Contains { MERCHANT_ID, MERCHANT_SITE_ID, SECRET_KEY, BASE_URL }.
	 * @returns {Promise<string|undefined>} the session token, or undefined on failure
	 */
	async getSessionToken(reqId, order, credential) {
		const timeStamp = nuveiTimestamp();
		const clientRequestId = `${order.trans_id}_session_${timeStamp}`;
		const payload = {
			merchantId: credential.MERCHANT_ID,
			merchantSiteId: credential.MERCHANT_SITE_ID,
			clientRequestId,
			timeStamp,
			checksum: buildApiChecksum(
				[credential.MERCHANT_ID, credential.MERCHANT_SITE_ID, clientRequestId, timeStamp],
				credential.SECRET_KEY
			),
		};

		const response = await axios.post(apiUrl(credential, 'getSessionToken.do', 'SESSION_URL'), payload, {
			headers: { 'Content-Type': 'application/json' },
			metadata: {
				reqId,
				order,
				orderId: order._id,
				name: AcqName.nuvei,
				type: Type.seamless,
				steps: Steps.generateToken,
			},
		});
		return response.data?.sessionToken;
	}

	/**
	 * Builds the `paymentOption.card` block from the card collected on the host
	 * page. Kept separate so nothing else in this file touches raw PAN fields.
	 * @param {object} order - The order document, with payment_method_details.card_details.
	 * @returns {object} Nuvei card object
	 */
	buildCard(order) {
		const card = order.payment_method_details.card_details;
		const { expirationMonth, expirationYear } = parseExpiry(card.exp_date);
		return {
			cardNumber: String(card.card_number || '').replace(/\s+/g, ''),
			cardHolderName:
				card.card_holder_name || `${order.customer_first_name || ''} ${order.customer_last_name || ''}`.trim(),
			expirationMonth,
			expirationYear,
			CVV: String(card.card_cvv || ''),
		};
	}

	/**
	 * Builds the billing address and device details Nuvei requires for 3DS v2
	 * risk scoring. Missing optional fields are sent empty rather than omitted,
	 * because Nuvei rejects nulls on these blocks.
	 * @param {object} order - The order document.
	 * @returns {{ billingAddress: object, deviceDetails: object }}
	 */
	buildCustomerBlocks(order) {
		return {
			billingAddress: {
				firstName: order.customer_first_name || '',
				lastName: order.customer_last_name || '',
				email: order.customer_email || '',
				phone: order.customer_mobile || '',
				country: String(order.customer_country || order.billing_country || '').toUpperCase(),
			},
			deviceDetails: {
				ipAddress: order.customer_ip || order.ip_address || '',
			},
		};
	}

	/**
	 * Runs `initPayment.do` — the 3DS v2 data-collection step. Returns null
	 * (never throws) when it is disabled or fails, so `payment.do` still runs and
	 * Nuvei can decide the authentication path itself.
	 * @param {string} reqId - Request id for logging.
	 * @param {object} order - The order document.
	 * @param {object} credential - Merchant Nuvei credential.
	 * @param {string} sessionToken - Token from getSessionToken.
	 * @returns {Promise<object|null>} the initPayment response, or null
	 */
	async initPayment(reqId, order, credential, sessionToken) {
		if (credential.ENABLE_3DS_INIT === false) {
			return null;
		}
		try {
			const timeStamp = nuveiTimestamp();
			const clientRequestId = `${order.trans_id}_init_${timeStamp}`;
			const amount = formatAmount(order.amount);
			const currency = String(order.curr_code || '').toUpperCase();

			const payload = {
				sessionToken,
				merchantId: credential.MERCHANT_ID,
				merchantSiteId: credential.MERCHANT_SITE_ID,
				clientRequestId,
				clientUniqueId: order.trans_id,
				currency,
				amount,
				paymentOption: { card: this.buildCard(order) },
				...this.buildCustomerBlocks(order),
				urlDetails: { notificationUrl: this.notificationUrl(credential) },
				timeStamp,
				checksum: buildApiChecksum(
					[credential.MERCHANT_ID, credential.MERCHANT_SITE_ID, clientRequestId, amount, currency, timeStamp],
					credential.SECRET_KEY
				),
			};

			const response = await axios.post(apiUrl(credential, 'initPayment.do', 'INIT_PAYMENT_URL'), payload, {
				headers: { 'Content-Type': 'application/json' },
				metadata: {
					reqId,
					order,
					orderId: order._id,
					name: AcqName.nuvei,
					type: Type.seamless,
					steps: Steps.blockThreeDs,
				},
			});
			return response.data || null;
		} catch (error) {
			console.error('Nuvei initPayment failed, continuing without 3DS init:', error.message);
			return null;
		}
	}

	/**
	 * Authorizes the payment server-to-server and surfaces the 3DS step-up when
	 * Nuvei asks for one. Only CARD is supported — the Direct API card flow is
	 * the whole point of this client.
	 * @param {string} reqId - Request id for logging.
	 * @param {object} order - The order document, with payment_method_details.
	 * @param {object} merchantInfo - Merchant details (unused here, kept for signature).
	 * @param {object} credential - Contains { MERCHANT_ID, MERCHANT_SITE_ID, SECRET_KEY, BASE_URL }.
	 * @returns {Promise<object>} redirect / render / failure response
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const paymentType = order.payment_method_details?.type;
		if (paymentType !== 'CARD') {
			return this.createErrorResponse(`Nuvei seamless supports CARD only, got ${paymentType}`);
		}

		const { MERCHANT_ID, MERCHANT_SITE_ID, SECRET_KEY } = credential || {};
		if (!MERCHANT_ID || !MERCHANT_SITE_ID || !SECRET_KEY) {
			await this.persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Nuvei credentials');
			return this.createErrorResponse('Nuvei configuration error');
		}

		try {
			const sessionToken = await this.getSessionToken(reqId, order, credential);
			if (!sessionToken) {
				await this.persistCreateOrderFailure(order, 'SESSION_FAILED', 'Nuvei session could not be opened', {
					source: FAILURE_SOURCES.ACQUIRER,
				});
				return this.createErrorResponse('Payment processing error');
			}

			const init = await this.initPayment(reqId, order, credential, sessionToken);
			const payment = await this.postPayment(reqId, order, credential, sessionToken, init);

			// The session token is what `getPaymentStatus.do` is keyed on, so it is
			// persisted as temp_order_id; the transaction id is persisted separately
			// and is what refunds and later lookups use.
			await Order.updateOne(
				{ _id: order._id },
				{ temp_order_id: sessionToken, acquirer_transaction_id: payment.transactionId || '' }
			);

			return await this.resolpayflowmentOutcome(order, payment);
		} catch (error) {
			const apiError = error.response?.data;
			const message = apiError?.reason || apiError?.gwErrorReason || error.message || 'Nuvei payment failed';
			console.error('NuveiSeamlessClient createOrder error:', message);
			await this.persistCreateOrderFailure(
				order,
				apiError?.errCode || apiError?.gwErrorCode || 'CREATE_ORDER_EXCEPTION',
				message,
				{ source: error.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END }
			);
			return this.createErrorResponse('Payment processing error', Boolean(error.isAxiosError && !error.response));
		}
	}

	/**
	 * Posts `payment.do` with the card and, when initPayment ran, the 3DS v2
	 * linkage back to it.
	 * @param {string} reqId - Request id for logging.
	 * @param {object} order - The order document.
	 * @param {object} credential - Merchant Nuvei credential.
	 * @param {string} sessionToken - Token from getSessionToken.
	 * @param {object|null} init - initPayment response, when it ran.
	 * @returns {Promise<object>} the payment.do response body
	 */
	async postPayment(reqId, order, credential, sessionToken, init) {
		const timeStamp = nuveiTimestamp();
		const clientRequestId = `${order.trans_id}_payment_${timeStamp}`;
		const amount = formatAmount(order.amount);
		const currency = String(order.curr_code || '').toUpperCase();
		const responseUrl = `${appUrl}/core/payment/response/${order._id}`;
		const initThreeD = init?.paymentOption?.card?.threeD || {};

		const payload = {
			sessionToken,
			merchantId: credential.MERCHANT_ID,
			merchantSiteId: credential.MERCHANT_SITE_ID,
			clientRequestId,
			clientUniqueId: order.trans_id,
			currency,
			amount,
			paymentOption: {
				card: {
					...this.buildCard(order),
					threeD: {
						// 'U' = the 3DS method (device fingerprint) could not be run.
						// Nuvei accepts it and falls back to a challenge when needed.
						methodCompletionInd: 'U',
						version: initThreeD.version || '',
						notificationURL: this.notificationUrl(credential),
						merchantURL: appUrl,
						platformType: '02',
						v2AdditionalParams: { challengeWindowSize: '05' },
					},
				},
			},
			// Links the authorization to the initPayment 3DS server transaction.
			...(init?.transactionId ? { relatedTransactionId: init.transactionId } : {}),
			...this.buildCustomerBlocks(order),
			urlDetails: {
				successUrl: responseUrl,
				failureUrl: responseUrl,
				pendingUrl: responseUrl,
				notificationUrl: this.notificationUrl(credential),
			},
			timeStamp,
			checksum: buildApiChecksum(
				[credential.MERCHANT_ID, credential.MERCHANT_SITE_ID, clientRequestId, amount, currency, timeStamp],
				credential.SECRET_KEY
			),
		};

		const response = await axios.post(apiUrl(credential, 'payment.do', 'PAYMENT_URL'), payload, {
			headers: { 'Content-Type': 'application/json' },
			metadata: {
				reqId,
				order,
				orderId: order._id,
				name: AcqName.nuvei,
				type: Type.seamless,
				steps: Steps.createOrder,
				evaluateResponse: (responseData) => ({
					customStatusCode: isSuccessStatus(responseData?.transactionStatus) ? StepStatus.SUCCESS : StepStatus.FAIL,
				}),
			},
		});
		return response.data || {};
	}

	/**
	 * Turns a `payment.do` response into the response shape the seamless flow
	 * expects: a redirect for frictionless and redirect-style authentication, a
	 * `post_form` render for a 3DS challenge (the ACS takes a POST, not a GET),
	 * and an error render with a persisted failure_reason for a decline.
	 * @param {object} order - The order document.
	 * @param {object} payment - The payment.do response body.
	 * @returns {Promise<object>} the client response
	 */
	async resolpayflowmentOutcome(order, payment) {
		const responseUrl = `${appUrl}/core/payment/response/${order._id}`;
		const threeD = payment.paymentOption?.card?.threeD || {};
		const status = String(payment.transactionStatus || '').toUpperCase();

		// 3DS challenge: the ACS is reached by POSTing `creq` to acsUrl.
		if (threeD.acsUrl && (threeD.cReq || threeD.creq)) {
			return {
				success: true,
				status,
				render_type: viewTypes.RENDER,
				type: 'post_form',
				action_url: threeD.acsUrl,
				form: {
					creq: threeD.cReq || threeD.creq,
					...(threeD.threeDSSessionData ? { threeDSSessionData: threeD.threeDSSessionData } : {}),
				},
				method: 'post',
				is3DS: true,
				callbackUrl: responseUrl,
				acquirer_transaction_id: payment.transactionId || '',
				acquirer_type: `${AcqName.nuvei}_${Type.seamless}`,
			};
		}

		// Redirect-style authentication (3DS redirect or an APM hand-off).
		if (payment.redirectUrl) {
			return {
				success: true,
				status,
				render_type: viewTypes.REDIRECT,
				render_data: { action_url: payment.redirectUrl },
				action_url: payment.redirectUrl,
				is3DS: true,
				callbackUrl: responseUrl,
				acquirer_transaction_id: payment.transactionId || '',
				acquirer_type: `${AcqName.nuvei}_${Type.seamless}`,
			};
		}

		// Frictionless approval (or a pending APM) — our own response handler
		// re-reads the status and decides the outcome.
		if (isSuccessStatus(status) || status === 'PENDING') {
			return {
				success: true,
				status,
				render_type: viewTypes.REDIRECT,
				render_data: { action_url: responseUrl },
				action_url: responseUrl,
				acquirer_transaction_id: payment.transactionId || '',
				acquirer_type: `${AcqName.nuvei}_${Type.seamless}`,
			};
		}

		// Synchronous decline or gateway error.
		const failureInput = classifyNuveiFailure(payment, FAILURE_STEPS.AUTHORIZATION);
		try {
			await Order.updateOne(
				{ _id: order._id },
				{
					failure_reason: normalizeFailure({
						...failureInput,
						raw: {
							transactionId: payment.transactionId || null,
							transactionStatus: payment.transactionStatus || null,
							gwErrorCode: payment.gwErrorCode ?? null,
							gwErrorReason: payment.gwErrorReason || null,
							threeDResult: threeD.result || null,
						},
					}),
				}
			);
		} catch (_dbErr) {
			console.error('Failed to persist Nuvei createOrder failure_reason to DB:', _dbErr.message);
		}

		return {
			success: false,
			status,
			message: failureInput.message,
			render_type: viewTypes.RENDER,
			render_data: { view_name: 'error', message: failureInput.message, errormsg: failureInput.message },
			...toStatusFailureFields(failureInput),
		};
	}

	/**
	 * Reads the transaction status and reconciles any existing refunds.
	 *
	 * `getPaymentStatus.do` answers for the session token stored at createOrder
	 * time, which is the accurate source while the session lives. Once it has
	 * expired (or when the order predates it) the transaction-id lookup takes
	 * over, and the persisted DMN is the last resort.
	 * @param {string} reqId - Request id for logging.
	 * @param {object} order - Should carry temp_order_id (session token) or a transaction id.
	 * @param {object} credential - Merchant Nuvei credential.
	 * @returns {Promise<object>} { success, data }
	 */
	async statusCheck(reqId, order, credential) {
		try {
			const source =
				(await this.fetchPaymentStatus(reqId, order, credential)) ||
				(await this.fetchTransactionDetails(reqId, order, credential, this.resolveTransactionId(order))) ||
				this.statusFromCallback(order);

			if (!source) {
				return this.statusFailure('STATUS_CHECK_ERROR', 'No Nuvei transaction reference available', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_TRANSACTION_REFERENCE',
					message: 'No Nuvei session or transaction reference available for status check',
					step: FAILURE_STEPS.STATUS_CHECK,
				});
			}

			const status = source.transactionStatus || source.Status || '';
			const resolvedId = source.transactionId || source.TransactionID || this.resolveTransactionId(order) || '';
			if (resolvedId && resolvedId !== order.acquirer_transaction_id) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: resolvedId });
			}

			const failureDetails = isFailureStatus(status)
				? toStatusFailureFields(classifyNuveiFailure(source, FAILURE_STEPS.AUTHORIZATION))
				: {};
			const refundStatus = await this.resolveRefundStatus(reqId, order, credential);

			return {
				success: isSuccessStatus(status),
				data: {
					status_code: refundStatus || status,
					payment_ref: source.clientUniqueId || source.merchant_unique_id || order.trans_id,
					payment_id: resolvedId,
					acquirer_transaction_id: resolvedId,
					message: source.gwErrorReason || source.reason || source.Reason || '',
					raw_response: source,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Error in Nuvei statusCheck:', error.message);
			return this.statusFailure('STATUS_CHECK_ERROR', error.message, order, {
				source: error.response ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code: 'STATUS_CHECK_EXCEPTION',
				message: error.message || 'Nuvei status check failed',
				step: FAILURE_STEPS.STATUS_CHECK,
			});
		}
	}

	/**
	 * Session-scoped status read. Returns null (never throws) when there is no
	 * session token or the session has expired, so the caller can fall back.
	 * @param {string} reqId - Request id for logging.
	 * @param {object} order - The order document.
	 * @param {object} credential - Merchant Nuvei credential.
	 * @returns {Promise<object|null>} the status payload, or null
	 */
	async fetchPaymentStatus(reqId, order, credential) {
		const sessionToken = order.temp_order_id;
		if (!sessionToken) {
			return null;
		}
		try {
			const response = await axios.post(
				apiUrl(credential, 'getPaymentStatus.do', 'STATUS_URL'),
				{ sessionToken },
				{
					headers: { 'Content-Type': 'application/json' },
					metadata: {
						reqId,
						order,
						orderId: order._id,
						name: AcqName.nuvei,
						type: Type.seamless,
						steps: Steps.statusCheck,
					},
				}
			);
			const data = response.data || {};
			return data.transactionStatus ? data : null;
		} catch (error) {
			console.error('Nuvei getPaymentStatus failed:', error.message);
			return null;
		}
	}

	/**
	 * Refunds a settled transaction (full or partial) via `refundTransaction.do`.
	 * @param {string} reqId - Request id for logging.
	 * @param {object} order - Must resolve to a Nuvei transaction id.
	 * @param {object} credential - Merchant Nuvei credential.
	 * @param {number} refundAmount - Refund amount in MINOR units (system convention).
	 * @returns {Promise<object>} { success, status_code, refundid, raw_response } or an error object.
	 */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const relatedTransactionId = this.resolveTransactionId(order);
			if (!relatedTransactionId) {
				throw new Error('No Nuvei transaction reference available for refund');
			}

			const timeStamp = nuveiTimestamp();
			const clientRequestId = `${order.trans_id}_refund_${timeStamp}`;
			const amount = formatAmount(convertRefundAmount(refundAmount, AcqName.nuvei, Type.seamless));
			const currency = String(order.curr_code || '').toUpperCase();

			// Documented checksum order for refundTransaction: merchantId,
			// merchantSiteId, clientRequestId, clientUniqueId, amount, currency,
			// relatedTransactionId, authCode, comment, urlDetails, timeStamp, secret.
			const payload = {
				merchantId: credential.MERCHANT_ID,
				merchantSiteId: credential.MERCHANT_SITE_ID,
				clientRequestId,
				clientUniqueId: order.trans_id,
				amount,
				currency,
				relatedTransactionId,
				timeStamp,
				checksum: buildApiChecksum(
					[
						credential.MERCHANT_ID,
						credential.MERCHANT_SITE_ID,
						clientRequestId,
						order.trans_id,
						amount,
						currency,
						relatedTransactionId,
						'',
						'',
						'',
						timeStamp,
					],
					credential.SECRET_KEY
				),
			};

			const response = await axios.post(apiUrl(credential, 'refundTransaction.do', 'REFUND_URL'), payload, {
				headers: { 'Content-Type': 'application/json' },
				metadata: {
					reqId,
					order,
					orderId: order._id,
					name: AcqName.nuvei,
					type: Type.seamless,
					steps: Steps.refundOrder,
					evaluateResponse: (responseData) => {
						const status = String(responseData?.transactionStatus || '').toUpperCase();
						if (NUVEI_REFUND_SUCCESS_STATUSES.includes(status)) {
							return { customStatusCode: StepStatus.REFUND_SUCCESS };
						}
						if (NUVEI_REFUND_FAILURE_STATUSES.includes(status)) {
							return { customStatusCode: StepStatus.REFUND_FAIL };
						}
						return { customStatusCode: StepStatus.REFUND_PENDING };
					},
				},
			});

			const data = response.data || {};
			const status = data.transactionStatus || data.status;
			if (isFailureStatus(status)) {
				return {
					success: false,
					message: data.gwErrorReason || data.reason || 'Nuvei refund declined',
					error_code: data.gwErrorCode || data.errCode || status,
					status_code: mapNuveiRefundStatus(status),
					raw_response: data,
				};
			}

			return {
				success: true,
				status_code: mapNuveiRefundStatus(status),
				refundid: data.transactionId || '',
				payment_ref: order.trans_id,
				payment_id: relatedTransactionId,
				raw_response: data,
				payment_gateway_response: this.buildRefundGatewayResponse(data, relatedTransactionId),
			};
		} catch (error) {
			return this.handleRefundError(error);
		}
	}

	/**
	 * Refund status check — reconciles every local refund record for the order
	 * against Nuvei and returns the app-level status the caller should report,
	 * or '' when there is nothing to reconcile.
	 * @param {string} reqId - Request id for logging.
	 * @param {object} order - The order document.
	 * @param {object} credential - Merchant Nuvei credential.
	 * @returns {Promise<string>} REFUND_PENDING | REFUND_FAILED | REFUNDED | PARTIAL_REFUNDED | ''
	 */
	async resolveRefundStatus(reqId, order, credential) {
		const orderStatus = String(order.status || '').toUpperCase();
		const isRefundPoll =
			order.refundCheck || ['REFUND_PENDING', 'PARTIAL_REFUNDED', 'REFUNDED', 'REFUND_FAILED'].includes(orderStatus);
		if (!isRefundPoll) {
			return '';
		}

		const updated = await this.fetchAndUpdateRefunds(reqId, order, credential);
		if (!updated.success || updated.refunds.length === 0) {
			return ['REFUND_PENDING', 'PARTIAL_REFUNDED', 'REFUNDED'].includes(orderStatus) ? orderStatus : '';
		}

		const pending = updated.refunds.filter((refund) => refund.status === 'REFUND_PENDING');
		const failed = updated.refunds.filter((refund) => refund.status === 'REFUND_FAILED');
		const succeeded = updated.refunds.filter((refund) => ['REFUNDED', 'PARTIAL_REFUNDED'].includes(refund.status));

		if (pending.length > 0) {
			return 'REFUND_PENDING';
		}
		if (failed.length > 0) {
			return 'REFUND_FAILED';
		}
		if (succeeded.length > 0) {
			const totalRefunded = succeeded.reduce((sum, refund) => sum + Number(refund.amount || 0), 0);
			const totalAmount = Number(succeeded[0]?.total_amount || order.amount || 0);
			return Math.round(totalRefunded) >= Math.round(totalAmount) ? 'REFUNDED' : 'PARTIAL_REFUNDED';
		}
		return '';
	}

	/**
	 * Reconciles local refund records against Nuvei's view of each refund
	 * transaction. See the non-seamless client for the full rationale — the
	 * status-guarded update is the idempotency lock that keeps `refunded_amount`
	 * from being incremented twice.
	 * @param {string} reqId - Request id for logging.
	 * @param {object} order - The order the refunds belong to.
	 * @param {object} credential - Merchant Nuvei credential.
	 * @returns {Promise<{ success: boolean, refunds: Array, error?: string }>}
	 */
	async fetchAndUpdateRefunds(reqId, order, credential) {
		try {
			const refundRecords = await Refund.find({ trans_id: order.trans_id });
			const updatedRefunds = [];

			for (const record of refundRecords) {
				const current = typeof record.toObject === 'function' ? record.toObject() : { ...record };
				if (!['REFUND_PENDING', 'REFUND_FAILED'].includes(current.status)) {
					updatedRefunds.push(current);
					continue;
				}

				const details = current.acq_refund_id
					? await this.fetchTransactionDetails(reqId, order, credential, current.acq_refund_id, Steps.fetchRefunds)
					: null;
				if (!details) {
					updatedRefunds.push(current);
					continue;
				}

				const rawStatus = String(details.transactionStatus || details.Status || '').toUpperCase();
				updatedRefunds.push(await this.applyRefundStatus(order, current, mapNuveiRefundStatus(rawStatus), rawStatus));
			}

			return { success: true, refunds: updatedRefunds };
		} catch (error) {
			console.error('Error in fetchAndUpdateRefunds (Nuvei SL):', error.message);
			return { success: false, refunds: [], error: error.message || 'Error processing refund update' };
		}
	}

	/**
	 * Writes a resolved refund status to the refund record and the order.
	 * @param {object} order - The order the refund belongs to.
	 * @param {object} current - The local refund record (plain object).
	 * @param {string} resolved - REFUNDED | REFUND_FAILED | REFUND_PENDING.
	 * @param {string} rawStatus - Nuvei's own transactionStatus, echoed back to the caller.
	 * @returns {Promise<object>} the refund record as it now stands
	 */
	async applyRefundStatus(order, current, resolved, rawStatus) {
		if (resolved === 'REFUNDED') {
			const refundAmount = Number(current.amount || 0);
			const remaining = Number(current.remaining_amnt) || 0;
			const isPartial = remaining > refundAmount;
			const status = isPartial ? 'PARTIAL_REFUNDED' : 'REFUNDED';
			const remainingAmnt = isPartial ? remaining - refundAmount : 0;

			const update = await Refund.updateOne(
				{ acq_refund_id: current.acq_refund_id, status: { $in: ['REFUND_PENDING', 'REFUND_FAILED'] } },
				{ status, remaining_amnt: remainingAmnt }
			);
			if (update.modifiedCount > 0) {
				await Order.updateOne({ _id: order._id }, { status, $inc: { refunded_amount: refundAmount } });
			}
			return { ...current, status, remaining_amnt: remainingAmnt, acquirer_status: rawStatus };
		}

		await Refund.updateOne({ acq_refund_id: current.acq_refund_id }, { status: resolved });
		if (String(order.status || '').toUpperCase() !== resolved) {
			await Order.updateOne({ _id: order._id }, { status: resolved });
		}
		return { ...current, status: resolved, acquirer_status: rawStatus };
	}

	/**
	 * Processes an inbound DMN into the normalized webhook shape. The DMN format
	 * is identical for both flows; see the non-seamless client for the details.
	 * @param {string} reqId - Request id for logging.
	 * @param {object} webhookData - Contains { headers, rawBody, body }.
	 * @param {object} credential - Contains { SECRET_KEY }.
	 * @returns {Promise<object>} { success, verified, data } or { success: false, message }.
	 */
	async webhook(reqId, webhookData, credential) {
		try {
			const dmn = webhookData?.body || webhookData || {};
			const verified = verifyDmnChecksum(dmn, credential?.SECRET_KEY);
			const status = dmn.Status || dmn.ppp_status || '';

			const failureDetails = isFailureStatus(status)
				? toStatusFailureFields(classifyNuveiFailure(dmn, FAILURE_STEPS.WEBHOOK))
				: {};

			return {
				success: verified && isSuccessStatus(status),
				verified,
				data: {
					status_code: status,
					payment_ref: dmn.merchant_unique_id || dmn.clientUniqueId || '',
					payment_id: dmn.TransactionID || dmn.PPP_TransactionID || '',
					acquirer_transaction_id: dmn.TransactionID || '',
					event_type: dmn.transactionType || '',
					message: dmn.Reason || dmn.reason || '',
					raw_response: dmn,
					...failureDetails,
				},
			};
		} catch (error) {
			console.error('Nuvei webhook error:', error.message);
			return { success: false, message: error.message };
		}
	}

	//------------------------------------------------------------------------------
	// Helpers

	/**
	 * The DMN endpoint Nuvei posts asynchronous results to.
	 * @param {object} credential - Merchant Nuvei credential.
	 * @returns {string} notification URL
	 */
	notificationUrl(credential = {}) {
		return credential.NOTIFY_URL || `${appUrl}/core/acquirer_webhook/nuveisl`;
	}

	/**
	 * Resolves the Nuvei transaction id for an order, newest source first.
	 * @param {object} order - The order document.
	 * @returns {string} the transaction id, or '' when none is known yet
	 */
	resolveTransactionId(order = {}) {
		return (
			order.acquirer_transaction_id ||
			order.callbackdata?.TransactionID ||
			order.callbackdata?.transactionId ||
			order.callbackdata?.PPP_TransactionID ||
			''
		);
	}

	/**
	 * Builds a status payload from the DMN already persisted on the order.
	 * @param {object} order - The order document.
	 * @returns {object|null} a payload shaped like a Nuvei response, or null
	 */
	statusFromCallback(order = {}) {
		const callback = order.callbackdata;
		if (!callback || !(callback.Status || callback.ppp_status || callback.transactionStatus)) {
			return null;
		}
		return callback;
	}

	/**
	 * Looks a transaction up with Nuvei by id. Returns null (never throws) when
	 * the lookup is unavailable, so callers can fall back.
	 * @param {string} reqId - Request id for logging.
	 * @param {object} order - The order document.
	 * @param {object} credential - Merchant Nuvei credential.
	 * @param {string} transactionId - Nuvei transaction id to look up.
	 * @param {string} [step] - Logging step; defaults to the status-check step.
	 * @returns {Promise<object|null>} the transaction payload, or null
	 */
	async fetchTransactionDetails(reqId, order, credential, transactionId, step) {
		if (!transactionId) {
			return null;
		}
		try {
			const timeStamp = nuveiTimestamp();
			const clientRequestId = `${order.trans_id}_status_${timeStamp}`;
			const payload = {
				merchantId: credential.MERCHANT_ID,
				merchantSiteId: credential.MERCHANT_SITE_ID,
				clientRequestId,
				transactionId,
				timeStamp,
				checksum: buildApiChecksum(
					[credential.MERCHANT_ID, credential.MERCHANT_SITE_ID, clientRequestId, transactionId, timeStamp],
					credential.SECRET_KEY
				),
			};

			const response = await axios.post(
				apiUrl(credential, 'getTransactionDetails.do', 'TRANSACTION_DETAILS_URL'),
				payload,
				{
					headers: { 'Content-Type': 'application/json' },
					metadata: {
						reqId,
						order,
						orderId: order._id,
						name: AcqName.nuvei,
						type: Type.seamless,
						steps: step || Steps.statusCheck,
					},
				}
			);
			const data = response.data || {};
			return data.transactionStatus || data.Status ? data : null;
		} catch (error) {
			console.error('Nuvei transaction lookup failed:', error.message);
			return null;
		}
	}

	/**
	 * Shapes a createOrder failure that must render the error view.
	 * @param {string} errormsg - Customer-safe message (never acquirer internals).
	 * @param {boolean} [acquirerDown] - True only when Nuvei never responded.
	 * @returns {object}
	 */
	createErrorResponse(errormsg, acquirerDown = false) {
		return {
			success: false,
			message: errormsg,
			acquirer_down: acquirerDown,
			render_type: viewTypes.RENDER,
			render_data: { view_name: 'error', action_url: '', form_fields: {}, method: 'GET', errormsg, message: errormsg },
		};
	}

	/**
	 * Shapes a statusCheck that could not resolve the transaction.
	 * @param {string} statusCode - Status code reported to the caller.
	 * @param {string} message - Human-readable message.
	 * @param {object} order - The order document.
	 * @param {object} failureInput - Passed to toStatusFailureFields.
	 * @returns {object}
	 */
	statusFailure(statusCode, message, order, failureInput) {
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

	/**
	 * Normalises a refund exception.
	 * @param {Error} err - The thrown axios/runtime error.
	 * @returns {object}
	 */
	handleRefundError(err) {
		const apiError = err.response?.data;
		const message = apiError?.reason || apiError?.gwErrorReason || err.message || 'Unknown Nuvei refund error';
		console.error('Error in Nuvei refund:', message);
		return {
			success: false,
			message: `Nuvei Error: ${message}`,
			acquirer_down: Boolean(err.isAxiosError && !err.response),
			error_code: apiError?.errCode || apiError?.gwErrorCode || err.response?.status || 'UNKNOWN_ERROR',
			raw_response: apiError || { error: err.message },
		};
	}

	/**
	 * Builds the payment_gateway_response block the refund service persists.
	 * @param {object} refund - Nuvei refund response.
	 * @param {string} relatedTransactionId - Transaction the refund was raised against.
	 * @returns {{ supplier_id: string, sub_supplier_id: string, created: string }}
	 */
	buildRefundGatewayResponse(refund = {}, relatedTransactionId = '') {
		return {
			supplier_id: relatedTransactionId,
			sub_supplier_id: refund.transactionId || '',
			created: refund.transactionTime || refund.timeStamp || '',
		};
	}

	/**
	 * Persists a createOrder failure_reason.
	 * @param {object} order - The order document.
	 * @param {string} code - Failure code.
	 * @param {string} message - Failure message.
	 * @param {object} [overrides] - Optional { source } override.
	 */
	async persistCreateOrderFailure(order, code, message, overrides = {}) {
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
			console.error('Failed to persist Nuvei createOrder failure_reason to DB:', _dbErr.message);
		}
	}
}

module.exports = { NuveiSeamlessClient };
