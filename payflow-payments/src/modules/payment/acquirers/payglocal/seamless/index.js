const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const Refund = require('../../../../../database/models/refundModel.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { StepStatus } = require('../../../../../types/stepStatus.js');
const { FAILURE_SOURCES, FAILURE_STEPS, normalizeFailure, toStatusFailureFields } = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');
const {
	generatePayglocalV2JWS,
	generatePayglocalJWSOnly,
	isV2JwsEnabled,
	decodeGlToken,
} = require('../utils/jwtHelper.js');

// PayGlocal terminal failure statuses — the payment can no longer succeed.
// SENT_FOR_CAPTURE / SENT_FOR_REFUND / APPROVED are success states and
// INPROGRESS / REFUND_STARTED are pending — none of those ever classify.
const PAYGLOCAL_FAILURE_STATUSES = [
	'ABANDONED',
	'AUTHENTICATION_FAILED',
	'AUTHENTICATION_TIMEOUT',
	'CUSTOMER_CANCELLED',
	'DECLINED',
	'DENIED',
	'EXPIRED',
	'FAILED',
	'GENERAL_DECLINE',
	'ISSUER_DECLINE',
	'REQUEST_ERROR',
	'SYSTEM_ERROR',
	'VOIDED',
];
// Customer-side statuses: cancelled/abandoned the payment, or let 3DS time out.
const PAYGLOCAL_USER_STATUSES = ['ABANDONED', 'AUTHENTICATION_TIMEOUT', 'CUSTOMER_CANCELLED'];
// Authentication statuses classified with step '3DS'.
const PAYGLOCAL_3DS_STATUSES = ['AUTHENTICATION_FAILED', 'AUTHENTICATION_TIMEOUT'];

/**
 * Builds the partial failure input (source/code/message/step) for a terminal
 * PayGlocal failure status. PayGlocal codes (`errorCode` / status strings) are
 * proprietary (non-ISO), so an explicit message is always passed — preferring
 * PayGlocal's own `message` / `statusMessage` / `detailedMessage` fields.
 * Customer-side statuses (cancelled/abandoned/authentication timeout) map to
 * USER; authentication failures get step '3DS', everything else 'AUTHORIZATION'.
 * @param {string} status - PayGlocal transaction status (e.g. FAILED, DENIED)
 * @param {object} [txnData] - PayGlocal transaction/status payload
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyPayglocalFailure(status, txnData = {}) {
	const code = txnData.errorCode || txnData.reasonCode || txnData.gatewayResponse?.reasonCode || status || null;
	const message =
		txnData.message ||
		txnData.statusMessage ||
		txnData.detailedMessage ||
		txnData.gatewayResponse?.message ||
		`PayGlocal payment failed (${status || 'FAILED'})`;
	const is3dsFailure =
		PAYGLOCAL_3DS_STATUSES.includes(status) || /3-?d(s|\s?secure)|authenticat/i.test(String(message));
	return {
		source: PAYGLOCAL_USER_STATUSES.includes(status) ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
		code,
		message,
		step: is3dsFailure ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.AUTHORIZATION,
	};
}

/**
 * Finds all refund records for the given order and updates any that are still in
 * REFUND_PENDING / REFUND_STARTED state to REFUNDED / PARTIAL_REFUNDED once
 * PayGlocal confirms the payment is in SENT_FOR_REFUND state.
 *
 * remaining_amnt is recalculated as a cumulative running balance across all refunds
 * sorted by createdAt, so each record reflects how much of the original order amount
 * remains after every refund up to and including that one.
 *
 * @param {object} order – The order document (must have trans_id and amount in paise).
 */
async function fetchAndUpdateRefunds(order) {
	try {
		// Fetch ALL refund records for this transaction, oldest first
		const refundObjects = await Refund.find({ trans_id: order.trans_id }).sort({ createdAt: 1 });

		if (!refundObjects || refundObjects.length === 0) {
			return;
		}

		const orderAmountInPaise = Number(order.amount);
		let runningBalance = orderAmountInPaise;

		for (const refund of refundObjects) {
			// Subtract this refund's amount from the running balance
			runningBalance = Math.max(0, runningBalance - refund.amount);

			// Only update records that are still pending (REFUND_STARTED from acquirer)
			if (refund.acquirer_status_code === 'REFUND_STARTED' && refund.status === 'REFUND_PENDING') {
				const newStatus = runningBalance > 0 ? 'PARTIAL_REFUNDED' : 'REFUNDED';

				await Refund.findByIdAndUpdate(refund._id, {
					$set: {
						status: newStatus,
						acquirer_status_code: 'SENT_FOR_REFUND',
						remaining_amnt: runningBalance,
					},
				});
			} else {
			}
		}
	} catch (err) {
		console.error('[fetchAndUpdateRefunds] Error updating refund records:', err.message);
	}
}

class PayglocalSeamlessClient extends IAcquirerClient {
	/**
	 * Initiates a PayDirect (seamless) GPI payment with PayGlocal.
	 * Card details are collected by the merchant and sent directly to PayGlocal.
	 * Requires PCI-DSS compliance.
	 * Endpoint: POST /gl/v1/payments/initiate
	 * Auth: V2 JWS when MERCHANT_ID + MERCHANT_PRIVATE_KEY + MERCHANT_PRIVATE_KEY_ID
	 * are present; falls back to API key otherwise.
	 * @param {string} reqId
	 * @param {object} order
	 * @param {object} merchantInfo
	 * @param {object} credential - { API_KEY, BASE_URL, [MERCHANT_ID, MERCHANT_PRIVATE_KEY, MERCHANT_PRIVATE_KEY_ID] }
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const { API_KEY, BASE_URL } = credential;
		const baseUrl = (BASE_URL || '').replace(/\/$/, '');
		const useJwt = isV2JwsEnabled(credential);

		try {
			const cardDetails = order.payment_method_details?.card_details || {};
			const expDateClean = (cardDetails.exp_date || '').replace(/\s+/g, '');
			const [month, yearSuffix] = expDateClean.split('/');
			const year = yearSuffix && yearSuffix.length === 2 ? '20' + yearSuffix : yearSuffix || '';

			const orderRequest = {
				merchantTxnId: order.trans_id,
				paymentData: {
					totalAmount: String((Number(order.amount) / 100).toFixed(2)),
					txnCurrency: (order.curr_code || '').toUpperCase(),
					cardData: {
						number: (cardDetails.card_number || '').replace(/\s+/g, ''),
						expiryMonth: month || '',
						expiryYear: year,
						securityCode: cardDetails.card_cvv || '',
						cardHolderName:
							cardDetails.card_holder_name ||
							`${order.customer_first_name || ''} ${order.customer_last_name || ''}`.trim() ||
							undefined,
					},
					billingData: {
						firstName: order.customer_first_name || '',
						lastName: order.customer_last_name || '',
						emailId: order.customer_email || '',
						callingCode: order.payment_method_details?.calling_code || '',
						phoneNumber: order.customer_mobile || '',
						...(order.billing_address && { addressStreet1: order.billing_address }),
						...(order.billing_city && { addressCity: order.billing_city }),
						...(order.country && { addressCountry: order.country }),
						addressStreet1: 'Raheja Vihar Rd',
						addressStreet2: 'Chandivali,',
						addressCity: 'Mumbai',
						addressState: 'Maharashtra',
						addressPostalCode: '400072',
						addressCountry: 'IN',
					},
				},
				merchantCallbackURL: `${appUrl}/core/payment/response/${order._id}?iframe=1`,
			};

			// Remove undefined cardHolderName to keep payload clean
			if (!orderRequest.paymentData.cardData.cardHolderName) {
				delete orderRequest.paymentData.cardData.cardHolderName;
			}

			// Auth-only: hold funds without capturing immediately
			const isAuthOnly =
				order.payment_method_details?.auth_only === true || order.payment_method_details?.capture_txn === false;
			if (isAuthOnly) {
				orderRequest.captureTxn = false;
			}

			// Standing instruction: on-demand SI or auto-debit SI
			const siData = order.payment_method_details?.standing_instruction;
			if (siData) {
				orderRequest.standingInstruction = { data: siData };
			}

			// Optional: idempotency key and risk data
			if (order.payment_method_details?.merchant_unique_id) {
				orderRequest.merchantUniqueId = order.payment_method_details.merchant_unique_id;
			}
			if (order.payment_method_details?.risk_data) {
				orderRequest.riskData = order.payment_method_details.risk_data;
			}


			let requestHeaders;
			if (useJwt) {
				const jwsToken = generatePayglocalV2JWS(orderRequest, credential);
				requestHeaders = {
					'Content-Type': 'application/json',
					'x-gl-token-external': jwsToken,
					'x-gl-merchantid': credential.MERCHANT_ID,
					'x-gl-kid': credential.MERCHANT_PRIVATE_KEY_ID,
				};
			} else {
				requestHeaders = {
					'Content-Type': 'application/json',
					'x-gl-auth': API_KEY,
				};
			}

			const response = await axios.post(`${baseUrl}/gl/v1/payments/initiate`, orderRequest, {
				headers: requestHeaders,
				metadata: {
					reqId,
					order,
					name: AcqName.payglocal,
					type: Type.seamless,
					steps: Steps.createOrder,
					evaluateResponse: (responseData) => {
						const gid = responseData?.data?.gid || responseData?.gid;
						if (!gid) {
							return { customStatusCode: StepStatus.REQID_MISSING };
						}
						return { customStatusCode: StepStatus.SUCCESS };
					},
				},
			});

			const respData = response.data;
			const gid = respData?.data?.gid || respData?.gid;
			const redirectUrl = respData?.data?.redirectUrl;
			const statusUrl = respData?.data?.statusUrl;
			const status = respData?.data?.status || respData?.status;

			if (!gid) {
				// Persist acquirer-wise failure classification (additive — status flow unchanged).
				const failureInput = {
					source: FAILURE_SOURCES.ACQUIRER,
					code: respData?.errorCode || respData?.errors?.code || status || 'CREATE_ORDER_FAILED',
					message:
						respData?.message ||
						respData?.errors?.message ||
						respData?.statusMessage ||
						'PayGlocal PayDirect: gid missing in response.',
					step: FAILURE_STEPS.CREATE_ORDER,
				};
				try {
					await Order.updateOne(
						{ _id: order._id },
						{
							failure_reason: normalizeFailure({
								...failureInput,
								raw: {
									status: status || null,
									errorCode: respData?.errorCode || respData?.errors?.code || null,
									message: respData?.message || respData?.errors?.message || null,
								},
							}),
						}
					);
				} catch (_dbErr) {
					console.error('Failed to persist PayGlocal PayDirect createOrder failure_reason to DB:', _dbErr);
				}
				return {
					success: false,
					message: 'PayGlocal PayDirect: gid missing in response.',
					...toStatusFailureFields(failureInput),
					acquirer_down: false,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: 'Create Order Failed.',
					},
				};
			}

			// Persist gid and pre-signed statusUrl for subsequent calls
			const updateFields = { acquirer_transaction_id: gid, temp_order_id: gid };
			if (statusUrl) updateFields['payment_method_details.status_url'] = statusUrl;
			await Order.updateOne({ _id: order._id }, { $set: updateFields });

			// 3DS redirect required — return the URL so the frontend can open it
			// inside an iframe rather than navigating away from the page.
			// The `is3DS` flag tells checkout.js to render the iframe overlay.
			if (redirectUrl) {
				return {
					success: true,
					orderCreated: true,
					acquirer_transaction_id: gid,
					action_url: redirectUrl,
					is3DS: true,
					callbackUrl: `${appUrl}/core/payment/response/${order._id}?iframe=1`,
					acquirer_type: AcqName.payglocal + '_' + Type.seamless,
				};
			}

			// No redirect — frictionless 3DS or direct capture.
			// Synchronous terminal decline: persist acquirer-wise failure classification
			// directly (some createOrder callers persist nothing from the return object)
			// and also return the flat failure_* fields (additive — status flow unchanged).
			let failureDetails = {};
			if (PAYGLOCAL_FAILURE_STATUSES.includes(status)) {
				const failureInput = classifyPayglocalFailure(status, respData?.data || respData);
				try {
					await Order.updateOne(
						{ _id: order._id },
						{
							failure_reason: normalizeFailure({
								...failureInput,
								raw: {
									status: status || null,
									errorCode: respData?.data?.errorCode || respData?.errorCode || null,
									message: respData?.data?.message || respData?.message || null,
								},
							}),
						}
					);
				} catch (_dbErr) {
					console.error('Failed to persist PayGlocal PayDirect createOrder failure_reason to DB:', _dbErr);
				}
				failureDetails = toStatusFailureFields(failureInput);
			}

			return {
				success: status === 'SENT_FOR_CAPTURE',
				orderCreated: true,
				acquirer_transaction_id: gid,
				action_url: `${appUrl}/core/payment/response/${order._id}`,
				acquirer_type: AcqName.payglocal + '_' + Type.seamless,
				...failureDetails,
			};
		} catch (err) {
			console.error('Error in PayGlocal PayDirect createOrder:', err);
			const message =
				err.response?.data?.message ||
				err.response?.data?.errors?.message ||
				err.message ||
				'Unknown error with PayGlocal';
			// Genuine PayGlocal error body is an acquirer failure; exceptions/network
			// errors with no acquirer error body are OUR_END.
			const glError = err.response?.data;
			const failureInput = {
				source: glError ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code:
					glError?.errorCode ||
					glError?.errors?.code ||
					glError?.status ||
					String(err.response?.status || 'CREATE_ORDER_EXCEPTION'),
				message,
				step: FAILURE_STEPS.CREATE_ORDER,
			};
			// Persist failure classification directly — some createOrder callers
			// do not persist the flat failure_* fields from the return object.
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure({
							...failureInput,
							raw: glError
								? {
									status: glError.status || null,
									errorCode: glError.errorCode || glError.errors?.code || null,
									message: glError.message || glError.errors?.message || null,
								}
								: null,
						}),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist PayGlocal PayDirect createOrder failure_reason to DB:', _dbErr);
			}
			return {
				success: false,
				message,
				acquirer_down: Boolean(err.isAxiosError && !err.response),
				...toStatusFailureFields(failureInput),
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					action_url: '',
					form_fields: {},
					method: 'GET',
					errormsg: 'Create Order Failed',
				},
			};
		}
	}

	/**
	 * Checks payment status for a PayGlocal PayDirect transaction.
	 *
	 * Resolution priority:
	 *   1. Decode `x-gl-token` from callbackdata — PayGlocal embeds status and a
	 *      pre-signed statusUrl directly in this token; no HTTP call needed when
	 *      status is present.
	 *   2. Use pre-signed statusUrl from callbackdata token or order.payment_method_details.
	 *   3. Fallback: GET /gl/v1/payments/{identifier}/status with V2 JWS or API key.
	 *
	 * @param {string} reqId
	 * @param {object} order
	 * @param {object} credential
	 */
	async statusCheck(reqId, order, credential) {
		const { API_KEY, BASE_URL } = credential;
		const baseUrl = (BASE_URL || '').replace(/\/$/, '');
		const useJwt = isV2JwsEnabled(credential);
		const identifier = order.acquirer_transaction_id || order.temp_order_id || order.trans_id;

		try {
			// Priority 1: decode x-gl-token from callbackdata
			const callbackToken = order.callbackdata?.['x-gl-token'];
			if (callbackToken) {
				const decoded = decodeGlToken(callbackToken);
				if (decoded) {
					const rawStatus = decoded?.status || decoded?.data?.status;
					const statusUrl = decoded?.statusUrl || decoded?.data?.statusUrl;
					const gidFromToken = decoded?.['x-gl-gid'] || decoded?.gid || order.acquirer_transaction_id;

					if (rawStatus) {


						// If payment was refunded, update any pending REFUND_STARTED records to REFUNDED
						if (rawStatus === 'SENT_FOR_REFUND') {
							await fetchAndUpdateRefunds(order);
						}

						// Acquirer-wise failure classification: only terminal failure statuses
						// ever emit failure_* fields — pending/success states never do, so the
						// generic clear-on-success in the persistence layer keeps working.
						const failureDetails = PAYGLOCAL_FAILURE_STATUSES.includes(rawStatus)
							? toStatusFailureFields(classifyPayglocalFailure(rawStatus, decoded?.data || decoded))
							: {};

						return {
							success: rawStatus === 'SENT_FOR_CAPTURE' || rawStatus === 'SENT_FOR_REFUND',
							data: {
								status_code: rawStatus,
								acquirer_transaction_id: gidFromToken,
								payment_ref: order._id,
								payment_type: '',
								payment_id: gidFromToken,
								message: rawStatus,
								raw_response: decoded,
								...failureDetails,
							},
						};
					}

					if (statusUrl) {

						const { data: resp } = await axios.get(statusUrl, {
							headers: { Accept: 'application/json' },
							metadata: {
								reqId,
								order,
								name: AcqName.payglocal,
								type: Type.seamless,
								steps: Steps.statusCheck,
								evaluateResponse: (d) => this._evaluateStatusResponse(d),
							},
						});
						return this._buildStatusResult(resp, gidFromToken, order);
					}
				}
			}

			// Priority 2: use pre-signed statusUrl stored during createOrder
			const storedStatusUrl = order.payment_method_details?.status_url;
			if (storedStatusUrl) {
				const { data: resp } = await axios.get(storedStatusUrl, {
					headers: { Accept: 'application/json' },
					metadata: {
						reqId,
						order,
						name: AcqName.payglocal,
						type: Type.seamless,
						steps: Steps.statusCheck,
						evaluateResponse: (d) => this._evaluateStatusResponse(d),
					},
				});
				return this._buildStatusResult(resp, order.acquirer_transaction_id, order);
			}

			// Priority 3: fallback — call status endpoint with auth headers
			let requestHeaders;
			if (useJwt) {
				const jwsToken = generatePayglocalJWSOnly(credential);
				requestHeaders = {
					'Content-Type': 'application/json',
					'x-gl-token-external': jwsToken,
					'x-gl-merchantid': credential.MERCHANT_ID,
					'x-gl-kid': credential.MERCHANT_PRIVATE_KEY_ID,
				};
			} else {
				requestHeaders = {
					'Content-Type': 'application/json',
					'x-gl-auth': API_KEY,
				};
			}

			const { data: resp } = await axios.get(`${baseUrl}/gl/v1/payments/${identifier}/status`, {
				headers: requestHeaders,
				metadata: {
					reqId,
					order,
					name: AcqName.payglocal,
					type: Type.seamless,
					steps: Steps.statusCheck,
					evaluateResponse: (d) => this._evaluateStatusResponse(d),
				},
			});
			return this._buildStatusResult(resp, order.acquirer_transaction_id, order);
		} catch (err) {
			console.error('Error in PayGlocal PayDirect statusCheck:', err);
			const message = err.response?.data?.message || err.message || 'Unknown error during PayGlocal status check';
			return {
				success: false,
				message,
				acquirer_down: Boolean(err.isAxiosError && !err.response),
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					action_url: '',
					form_fields: {},
					method: 'GET',
					errormsg: 'Status Check Failed',
				},
			};
		}
	}

	/**
	 * Initiates a refund for a PayGlocal PayDirect transaction.
	 * Endpoint: POST /gl/v1/payments/{gid}/refund
	 * Supports full refund (refundType: "F") and partial refund (refundType: "P").
	 * @param {string} reqId
	 * @param {object} order
	 * @param {object} credential
	 * @param {number} refundAmount - Amount in smallest currency unit (e.g. paise)
	 * @param {object} [refundInfo]
	 */
	async refund(reqId, order, credential, refundAmount, refundInfo = {}) {
		const { API_KEY, BASE_URL } = credential;
		const baseUrl = (BASE_URL || '').replace(/\/$/, '');
		const useJwt = isV2JwsEnabled(credential);
		const gid = order.acquirer_transaction_id;

		if (!gid) {
			return {
				success: false,
				message: 'PayGlocal refund failed: acquirer_transaction_id is missing on the order.',
				acquirer_down: false,
			};
		}

		// Resolve the real payment GID.
		// At createOrder time the order-level ID (gl_o- prefix) is stored.
		// The actual payment GID (gl_a...) is embedded in the status URL token.
		let paymentGid = gid;
		if (gid.startsWith('gl_o-')) {
			const statusUrl = order.payment_method_details?.status_url || order.acquirer_status_url;
			let extractedGid = null;

			if (statusUrl) {
				try {
					const tokenMatch = statusUrl.match(/[?&]x-gl-token=([^&]+)/);
					if (tokenMatch) {
						const tokenPayload = JSON.parse(
							Buffer.from(tokenMatch[1].split('.')[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')
						);
						extractedGid = tokenPayload?.['x-gl-gid'];
					}
				} catch (e) {
					console.warn('[PayGlocal SL refund] Failed to extract GID from status URL token:', e.message);
				}
			}

			if (extractedGid && !extractedGid.startsWith('gl_o-')) {
				paymentGid = extractedGid;
				await Order.findByIdAndUpdate(order._id, { acquirer_transaction_id: paymentGid });
			} else {
				console.error('[PayGlocal SL refund] Could not resolve real payment GID — order GID is still gl_o- prefix.');
				return {
					success: false,
					message:
						'PayGlocal refund failed: the stored transaction ID is an order reference, not a completed payment GID. ' +
						'Please run a status check first to resolve the payment GID.',
					acquirer_down: false,
				};
			}
		}

		// Convert paise → rupees; order.amount is stored in paise
		const refundAmountInMain = refundAmount / 100;
		const orderAmountInMain = Number(order.amount) / 100;
		const isPartial = refundAmountInMain < orderAmountInMain;

		let requestBody;
		if (isPartial) {
			requestBody = {
				merchantTxnId: order.trans_id,
				paymentData: { totalAmount: String(refundAmountInMain.toFixed(2)) },
				refundType: 'P',
			};
		} else {
			requestBody = {
				merchantTxnId: order.trans_id,
				refundType: 'F',
			};
		}

		try {
			let requestHeaders;
			if (useJwt) {
				const jwsToken = generatePayglocalV2JWS(requestBody, credential);
				requestHeaders = {
					'Content-Type': 'application/json',
					'x-gl-token-external': jwsToken,
					'x-gl-merchantid': credential.MERCHANT_ID,
					'x-gl-kid': credential.MERCHANT_PRIVATE_KEY_ID,
				};
			} else {
				requestHeaders = {
					'Content-Type': 'application/json',
					'x-gl-auth': API_KEY,
				};
			}

			const response = await axios.post(`${baseUrl}/gl/v1/payments/${paymentGid}/refund`, requestBody, {
				headers: requestHeaders,
				metadata: {
					reqId,
					order,
					name: AcqName.payglocal,
					type: Type.seamless,
					steps: Steps.refundOrder,
					evaluateResponse: (responseData) => {
						const status = responseData?.status || responseData?.data?.status;
						// PayGlocal may return SENT_FOR_REFUND (documented)
						if (status === 'SENT_FOR_REFUND') {
							return { customStatusCode: StepStatus.REFUND_SUCCESS };
						} else if (status === 'REQUEST_ERROR' || status === 'SYSTEM_ERROR') {
							return { customStatusCode: StepStatus.REFUND_FAIL };
						}
						return { customStatusCode: StepStatus.REFUND_PENDING };
					},
				},
			});

			const resp = response.data;
			// Status and GID are at the top level in the refund response
			const status = resp?.status;
			const refundGid = resp?.gid;

			const isRefundSuccess = status === 'SENT_FOR_REFUND';
			const isRefundPending = status === 'REFUND_STARTED';

			let refundflag;
			if (isRefundSuccess) {
				refundflag = isPartial ? 'PARTIAL_REFUNDED' : 'REFUNDED';
			} else if (isRefundPending) {
				refundflag = 'REFUND_STARTED';
			} else if (status === 'REQUEST_ERROR' || status === 'SYSTEM_ERROR') {
				refundflag = 'REFUND_FAILED';
			} else {
				refundflag = 'REFUND_PENDING';
			}

			return {
				success: isRefundSuccess || isRefundPending,
				status_code: refundflag,
				refundid: refundGid,
				payment_ref: order._id,
				payment_id: order.trans_id,
				raw_response: resp,
				payment_gateway_response: {
					supplier_id: paymentGid || '',
					sub_supplier_id: refundGid || '',
					created: resp?.timestamp || '',
				},
			};
		} catch (err) {
			console.error('Error in PayGlocal PayDirect refund:', err);
			const message =
				err.response?.data?.message ||
				err.response?.data?.errors?.message ||
				err.message ||
				'Unknown error during PayGlocal refund';
			return {
				success: false,
				message,
				acquirer_down: Boolean(err.isAxiosError && !err.response),
			};
		}
	}

	/**
	 * Handles the PayGlocal merchant callback (webhook) for PayDirect flow.
	 * PayGlocal POSTs the transaction result to the merchantCallbackURL after payment.
	 * @param {object} webhookData
	 */
	async webhook(webhookData) {
		const acquirerName = `${AcqName.payglocal}_${Type.seamless}`;
		try {
			const txnData = webhookData?.data || webhookData;
			const gid = txnData?.gid || webhookData?.gid;
			const merchantTxnId = txnData?.merchantTxnId || webhookData?.merchantTxnId;
			const rawStatus = txnData?.status || webhookData?.status;

			if (!rawStatus && !gid && !merchantTxnId) {
				console.error('Invalid PayGlocal webhook data received:', webhookData);
				return {
					status: false,
					message: 'Invalid webhook data received',
					error: 'Invalid webhook structure',
					raw_response: webhookData,
					acqName: acquirerName,
				};
			}

			const status_code = this.mapPayglocalStatus(rawStatus);

			const searchConditions = [];
			if (gid) {
				searchConditions.push({ acquirer_transaction_id: gid }, { temp_order_id: gid });
			}
			if (merchantTxnId) {
				searchConditions.push({ trans_id: merchantTxnId });
			}

			// Acquirer-wise failure classification for terminal failure webhooks
			// (additive — status mapping above is unchanged).
			const webhookUpdateSet = { status: status_code };
			let webhookFailureDetails = {};
			if (PAYGLOCAL_FAILURE_STATUSES.includes(rawStatus)) {
				const failureInput = classifyPayglocalFailure(rawStatus, txnData);
				webhookUpdateSet.failure_reason = normalizeFailure({
					...failureInput,
					raw: {
						status: rawStatus,
						errorCode: txnData?.errorCode || null,
						message: txnData?.message || txnData?.statusMessage || null,
					},
				});
				webhookFailureDetails = toStatusFailureFields(failureInput);
			}

			let order = null;
			if (searchConditions.length > 0) {
				// order = await Order.findOneAndUpdate(
				// 	{ $or: searchConditions },
				// 	{ $set: webhookUpdateSet },
				// 	{ new: true, lean: true }
				// );
				order = await Order.findOneAndUpdate(
					{ $or: searchConditions },
					{ new: true, lean: true }
				);
			}

			if (!order) {
				return {
					status: false,
					message: 'Order not found for webhook update',
					status_code,
					amount: txnData?.Amount || txnData?.amount || '',
					transaction_id: '',
					pay_id: gid || '',
					req_body: webhookData,
					acqName: acquirerName,
				};
			}

			return {
				status: true,
				order,
				status_code,
				amount: txnData?.Amount || txnData?.amount || '',
				transaction_id: order?.trans_id || '',
				pay_id: gid || '',
				req_body: webhookData,
				acqName: acquirerName,
				...webhookFailureDetails,
			};
		} catch (error) {
			console.error('Error in PayGlocal PayDirect webhook:', error);
			return {
				status: false,
				message: 'Error processing PayGlocal webhook',
				error: error.message || 'Unknown error',
				raw_response: webhookData,
				acqName: acquirerName,
			};
		}
	}

	// ─── Private helpers ──────────────────────────────────────────────────────

	_evaluateStatusResponse(responseData) {
		const status = responseData?.data?.status;
		if (!status) return { customStatusCode: StepStatus.STATUS_FAIL };
		if (status === 'SENT_FOR_CAPTURE') return { customStatusCode: StepStatus.STATUS_SUCCESS };
		if (status === 'SENT_FOR_REFUND') return { customStatusCode: StepStatus.STATUS_REFUND_SUCCESS };
		return { customStatusCode: StepStatus.STATUS_FAIL };
	}

	async _buildStatusResult(resp, fallbackGid, order) {
		const txnData = resp?.data;
		const rawStatus = txnData?.status;

		if (!rawStatus) {
			return {
				success: false,
				message: 'PayGlocal status check: status missing in response.',
				acquirer_down: false,
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					action_url: '',
					form_fields: {},
					method: 'GET',
					errormsg: 'Status Check Failed.',
				},
			};
		}

		// If payment was refunded, update any pending REFUND_STARTED records to REFUNDED
		if (rawStatus === 'SENT_FOR_REFUND') {
			await fetchAndUpdateRefunds(order);
		}

		// Acquirer-wise failure classification: only terminal failure statuses
		// ever emit failure_* fields — pending/success states never do, so the
		// generic clear-on-success in the persistence layer keeps working.
		const failureDetails = PAYGLOCAL_FAILURE_STATUSES.includes(rawStatus)
			? toStatusFailureFields(classifyPayglocalFailure(rawStatus, txnData))
			: {};

		return {
			success: rawStatus === 'SENT_FOR_CAPTURE' || rawStatus === 'SENT_FOR_REFUND',
			data: {
				status_code: rawStatus,
				acquirer_transaction_id: txnData?.gid || fallbackGid,
				payment_ref: order._id,
				payment_type: '',
				payment_id: txnData?.gid || fallbackGid,
				message: txnData?.detailedMessage || rawStatus,
				raw_response: resp,
				...failureDetails,
			},
		};
	}

	/**
	 * Maps PayGlocal status strings to internal status codes.
	 * @param {string} status
	 */
	mapPayglocalStatus(status) {
		switch (status) {
			case 'SENT_FOR_CAPTURE':
				return 'CAPTURED';
			case 'SENT_FOR_REFUND':
				return 'REFUNDED';
			case 'ISSUER_DECLINE':
			case 'GENERAL_DECLINE':
			case 'CUSTOMER_CANCELLED':
			case 'ABANDONED':
			case 'AUTHENTICATION_TIMEOUT':
			case 'REQUEST_ERROR':
			case 'SYSTEM_ERROR':
				return 'FAIL';
			case 'INPROGRESS':
				return 'PENDING';
			default:
				return status || 'FAIL';
		}
	}
}

module.exports = { PayglocalSeamlessClient };
