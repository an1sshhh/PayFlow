const { randomUUID } = require('crypto');

const { appUrl } = require('../../../../../config.js');
const offerApiLogs = require('../../../../../database/models/offerApiLogs.js');
const Order = require('../../../../../database/models/order.js');
const refund_model = require('../../../../../database/models/refundModel.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { logType } = require('../../../../../shared/loggers/types.js');
const { extraLogger } = require('../../../../../shared/utils/logger.js');
const extraLoggerTypes = require('../../../../../types/enums/extraLogger.js');
const { StepStatus } = require('../../../../../types/stepStatus.js');
const {
	FAILURE_SOURCES,
	FAILURE_STEPS,
	normalizeFailure,
	toStatusFailureFields,
} = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { extractMethods } = require('../../../util.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient');

// Juspay terminal payment failure statuses (refund statuses are handled separately).
const JUSPAY_FAILURE_STATUSES = ['AUTHENTICATION_FAILED', 'AUTHORIZATION_FAILED', 'JUSPAY_DECLINED', 'NOT_FOUND'];

// Status code emitted for a completed refund. The acquirer's status_mapping keys a
// successful refund on Juspay's native refund status 'SUCCESS' (→ REFUNDED); it has no
// 'REFUNDED' aqcode, so emitting 'REFUNDED' left orders stuck in REFUND_PENDING.
const JUSPAY_REFUND_SUCCESS_CODE = 'SUCCESS';

/**
 * Resolves the Juspay `Authorization` header value. Prefers the pre-built
 * `AUTH_HEADER` credential; when it is not configured, falls back to Basic
 * auth derived from `API_KEY` (Juspay expects the key as the username with an
 * empty password).
 * @param {object} credential - Juspay credential object (or `order.acquirer_info`)
 * @returns {string} Authorization header value
 */
function buildAuthHeader(credential = {}) {
	if (credential.AUTH_HEADER) return credential.AUTH_HEADER;
	return 'Basic ' + Buffer.from(`${credential.API_KEY}:`).toString('base64');
}

/**
 * Resolves the base URL used for Juspay's `return_url` and `metadata.webhook_url`.
 * Uses the merchant's `domain_name` when it is set; otherwise falls back to the
 * `APP_URL` default (returned unchanged). A merchant domain has trailing slashes
 * dropped so paths join cleanly.
 * @param {object} [merchantInfo] - Merchant document
 * @returns {string} Base URL
 */
function resolveBaseUrl(merchantInfo) {
	const domainName = typeof merchantInfo?.domain_name === 'string' ? merchantInfo.domain_name.trim() : '';
	return domainName ? domainName.replace(/\/+$/, '') : appUrl;
}

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * Juspay order status. Juspay carries bank codes on
 * `payment_gateway_response` (`bank_error_code` is often an ISO 8583 code, so
 * the shared classifier can backfill a description) and its own codes at the
 * root (`error_code` / `error_message`). Step is '3DS' for
 * AUTHENTICATION_FAILED, otherwise 'AUTHORIZATION'; customer-cancelled or
 * aborted payments map to USER.
 * @param {object} statusResponse - Juspay order status payload (root-level fields)
 * @param {object} [pgResponse] - Resolved `payment_gateway_response` (overrides the root one)
 * @returns {{ source: string, code: string|null, message: string|null, step: string }}
 */
function classifyJuspayFailure(statusResponse = {}, pgResponse) {
	const pg = pgResponse || statusResponse.payment_gateway_response || {};
	const status = statusResponse.status || null;
	const code =
		pg.bank_error_code || statusResponse.bank_error_code || statusResponse.error_code || pg.resp_code || null;
	let message =
		pg.bank_error_message ||
		statusResponse.bank_error_message ||
		statusResponse.error_message ||
		pg.resp_message ||
		null;
	if (status === 'NOT_FOUND') {
		return {
			source: FAILURE_SOURCES.OUR_END,
			code: code || 'NOT_FOUND',
			message: message || 'Order not found at Juspay',
			step: FAILURE_STEPS.CREATE_ORDER,
		};
	}
	if (!code && !message) {
		message = `Payment failed at Juspay with status ${status || 'UNKNOWN'}`;
	}
	const isUserCancelled = /cancel|abort/i.test(message || '');
	return {
		source: isUserCancelled ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
		code,
		message,
		step: status === 'AUTHENTICATION_FAILED' ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.AUTHORIZATION,
	};
}

class JuspayNonSeamlessClient extends IAcquirerClient {
	/**
	 * Creates a Juspay non-seamless payment session and returns data
	 * in a structure similar to Razorpay’s post_form/render.
	 * @param {object} order – Order document from the database.
	 * @param {object} merchantInfo – Merchant’s service flags and config.
	 * @param {object} credential – Juspay credentials: { API_KEY, MERCHANT_ID, ORDER_URL, STATUS_URL, PAYLINK_EXPIRY }.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			// 1. Build “session” payload
			const baseUrl = resolveBaseUrl(merchantInfo);
			const additionalInfo = order.additional_info || {};
			const trimmedPersonKey = additionalInfo.personKey ? additionalInfo.personKey.trim() : '';
			const customerId = trimmedPersonKey && trimmedPersonKey.toLowerCase() !== 'null' ? trimmedPersonKey : null;

			// 2. Determine which payment methods are enabled
			const enabled = extractMethods(merchantInfo.services);
			const cardSwitch = enabled.includes('card');
			const upiSwitch = enabled.includes('upi');
			const nbSwitch = enabled.includes('netbanking');
			const walletSwitch = enabled.includes('wallet');

			const data = {
				order_id: order.trans_id,
				amount: order.amount,
				currency: order.curr_code,
				customer_id: customerId,
				customer_email: order.customer_email,
				customer_phone: order.customer_mobile,
				payment_page_client_id: credential.CLIENT_ID,
				action: 'paymentPage',
				return_url: `${baseUrl}/core/payment/response/${order._id}`,
				merchant_view_url: additionalInfo.merchant_view_url || '',
				first_name: order.customer_first_name,
				last_name: order.customer_last_name,
				product_id: null,
				description: null,
				'metadata.JUSPAY:gateway_reference_id': additionalInfo.gateway_reference_id || 'htl',
				udf1: additionalInfo.udf1 || null,
				udf2: additionalInfo.udf2 || null,
				udf3: additionalInfo.udf3 || null,
				udf4: additionalInfo.udf4 || null,
				udf5: additionalInfo.udf5 || null,
				'options.get_client_auth_token': true,
				payment_filter: {
					allowDefaultOptions: false,
					options: [
						{ paymentMethodType: 'CARD', enable: cardSwitch, paymentMethods: null },
						{ paymentMethodType: 'NB', enable: nbSwitch, paymentMethods: null },
						{ paymentMethodType: 'UPI', enable: upiSwitch, paymentMethods: null },
						{
							paymentMethodType: 'WALLET',
							enable: walletSwitch,
							paymentMethods: ['PHONEPE', 'PAYTM', 'MOBIKWIK', 'FREECHARGE'],
						},
					],
				},
				'metadata.merchant_container_list': additionalInfo.merchant_container_list || [],
				merchant_transient_info: additionalInfo.merchant_transient_info || null,
				offer_details: additionalInfo.offer_details || null,
				'metadata.webhook_url': `${baseUrl}/core/acquirer_webhook/juspay`,
				'metadata.expiryInMins': credential.PAYLINK_EXPIRY,
				// Disable Juspay's merchant integrity check — required for Capillary reward
				// sessions and split-payment flows in sandbox/UAT environments.
				'metadata.disable_merchant_integrity_check': 'true',
			};

			// Forward optional merchant/session identifiers when provided by the merchant.
			// These are needed by some integrations (e.g. GoIndigo/Navitaire) for
			// wallet lookup and session continuity.
			// mobile_country_code is required by Juspay to route OTP SMS correctly.
			// Default to '91' (India) when not explicitly provided by the merchant.
			if (additionalInfo.mobile_country_code) {
				data['mobile_country_code'] = additionalInfo.mobile_country_code;
			}
			if (additionalInfo.merchant_session_identifier) {
				data['merchant_session_identifier'] = additionalInfo.merchant_session_identifier;
			}
			if (additionalInfo['metadata.wallet_user_id'] || additionalInfo.wallet_user_id) {
				data['metadata.wallet_user_id'] = additionalInfo['metadata.wallet_user_id'] || additionalInfo.wallet_user_id;
			}
			if (additionalInfo['metadata.NAVITAIRE:session_expiry_in_sec']) {
				data['metadata.NAVITAIRE:session_expiry_in_sec'] = additionalInfo['metadata.NAVITAIRE:session_expiry_in_sec'];
			}

			const reservationCountry = order?.additional_info?.reservationCountryCode;

			if (reservationCountry) {
				data['reservationCountryCode'] = reservationCountry;
			}

			// Add MERCHANT_CONTAINER to payment filter when merchant_container_list is provided.
			// Extract the payment_method values from the list to use as the allowed paymentMethods.
			if (Array.isArray(additionalInfo.merchant_container_list) && additionalInfo.merchant_container_list.length > 0) {
				const containerMethods = additionalInfo.merchant_container_list.map((c) => c.payment_method).filter(Boolean);
				data.payment_filter.options.push({
					paymentMethodType: 'MERCHANT_CONTAINER',
					enable: true,
					paymentMethods: containerMethods.length > 0 ? containerMethods : null,
				});
			}

			// Add UI theme if present and valid
			if (additionalInfo.theme) {
				data.theme = additionalInfo.theme;
			}

			// Capillary reward fields — injected only when CAPILLARY:customer_id is present
			const capillaryCustomerId = additionalInfo['CAPILLARY:customer_id'];
			if (capillaryCustomerId !== undefined && capillaryCustomerId !== null) {
				// Juspay expects the customer ID under the metadata-prefixed key
				data['metadata.CAPILLARY:customer_id'] = capillaryCustomerId;

				// Pass reward_rules with Juspay-required type coercions.
				// Juspay expects min_redeemable_points_cash_eq as a STRING (not number),
				// and reward_buckets.cash_eq as a STRING too — strict type mismatch silently
				// prevents the Capillary REWARD tab from appearing on the hosted payment page.
				if (Array.isArray(additionalInfo.reward_rules) && additionalInfo.reward_rules.length > 0) {
					data.reward_rules = additionalInfo.reward_rules.map((rule) => ({
						...rule,
						...(rule.min_redeemable_points_cash_eq !== undefined && {
							min_redeemable_points_cash_eq: String(rule.min_redeemable_points_cash_eq),
						}),
						...(Array.isArray(rule.reward_buckets) && {
							reward_buckets: rule.reward_buckets.map((bucket) => ({
								...bucket,
								...(bucket.cash_eq !== undefined && { cash_eq: String(bucket.cash_eq) }),
								...(bucket.points !== undefined && { points: String(bucket.points) }),
							})),
						}),
					}));
				}

				// add_on_amount_rules handling:
				// Pass add_on_amount_rules directly from the merchant.
				// - Present with rules → forward as-is
				// - Present but empty/null → send null (tells Juspay no add-on fee)
				// - Absent entirely → send null explicitly (Juspay requires this for
				//   Capillary BURN-only payments; without it Juspay ignores the BURN
				//   and charges the full cash amount instead)
				if ('add_on_amount_rules' in additionalInfo) {
					const rules = additionalInfo.add_on_amount_rules;
					data.add_on_amount_rules = Array.isArray(rules) && rules.length > 0 ? rules : null;
				} else {
					data.add_on_amount_rules = null;
				}

				// Enable REWARD payment method type in the filter
				data.payment_filter.options.push({ paymentMethodType: 'REWARD', enable: true, paymentMethods: null });
			}
			// 2. Hit Juspay “session” endpoint via axios
			const authHeader = buildAuthHeader(credential);

			const sessionUrl = `${credential.ORDER_URL}session`;
			const sessionResp = await axios.post(sessionUrl, data, {
				headers: {
					Authorization: authHeader,
					'x-merchantid': credential.MERCHANT_ID,
					'Content-Type': 'application/json',
				},
				metadata: {
					reqId: reqId,
					order,
					name: AcqName.juspay,
					type: Type.nonseamless,
					steps: Steps.createOrder,
					evaluateResponse: (responseData) => {
						// Juspay v2 session API returns `id` (not `SessionGUID`).
						// A session is valid when it has both an `id` and a `payment_links.web` URL.
						const isFailed = !responseData?.id || !responseData?.payment_links?.web;
						return {
							customStatusCode: isFailed ? StepStatus.FAIL : StepStatus.SUCCESS,
						};
					},
				},
			});

			const sessionDetail = sessionResp.data;

			// 3. Persist acquirer_transaction_id (Session GUID or unique ID) into Order
			const acqTxId = sessionDetail.SessionGUID || sessionDetail.id || '';

			if (!sessionDetail || !acqTxId || !sessionDetail.payment_links?.web) {
				let errormsg = 'Create Order Failed at Juspay: ';
				if (!sessionDetail) {
					errormsg += 'No session detail received';
				} else if (!acqTxId) {
					errormsg += 'Missing Session ID';
				} else if (!sessionDetail.payment_links) {
					errormsg += 'Missing payment_links in response';
				} else if (!sessionDetail.payment_links.web) {
					errormsg += 'Missing web payment link';
				}
				const failure = {
					source: sessionDetail ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
					code: sessionDetail?.error_code || null,
					message: errormsg,
					step: FAILURE_STEPS.CREATE_ORDER,
				};
				// Persist failure classification directly — some createOrder callers
				// do not persist the flat failure_* fields from the return object.
				try {
					await Order.updateOne({ _id: order._id }, { failure_reason: normalizeFailure(failure) });
				} catch (_dbErr) {
					console.error('Failed to persist Juspay createOrder failure_reason to DB:', _dbErr);
				}
				return {
					success: false,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						type: 'ERROR',
						errormsg,
						acquirer_down: false,
					},
					...toStatusFailureFields(failure),
				};
			}
			await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: acqTxId });

			// 4. Build formData exactly as Juspay expects on the client side
			const formFields = sessionDetail.sdk_payload || {};

			return {
				success: true,
				render_type: viewTypes.REDIRECT,
				acquirer_type: 'JUSPAY_NONSEAMLESS',
				render_data: {
					view_name: 'post_form',
					action_url: sessionDetail.payment_links.web,
					form_fields: formFields,
					method: 'POST',
					sdk_payload: sessionDetail.sdk_payload,
				},
			};
		} catch (err) {
			// 6. Mirror Razorpay’s error handling style
			const message = err.response?.data?.error_message || err.message || 'Unknown error with Juspay';
			const acquirerDown = err.code === 'ECONNREFUSED' || (err.isAxiosError && !err.response);
			const failure = {
				source: err.response?.data ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code: err.response?.data?.error_code,
				message,
				step: FAILURE_STEPS.CREATE_ORDER,
			};
			// Persist failure classification directly — some createOrder callers
			// do not persist the flat failure_* fields from the return object.
			try {
				await Order.updateOne({ _id: order._id }, { failure_reason: normalizeFailure(failure) });
			} catch (_dbErr) {
				console.error('Failed to persist Juspay createOrder failure_reason to DB:', _dbErr);
			}
			return {
				success: false,
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					type: 'ERROR',
					errormsg: message ?? 'Unknown error with Juspay',
					acquirer_down: acquirerDown ?? true,
				},
				...toStatusFailureFields(failure),
			};
		}
	}

	/**
	 * Issue a refund via Juspay and return a normalized response.
	 *
	 * Uses the 2024-09-25 refund API. The endpoint is chosen solely by the
	 * merchant credential `REFUND_API_TYPE`:
	 *  - 'TRANSACTION' → per-transaction endpoint (`orders/txns/{txnId}/refunds`).
	 *    Juspay's transaction id is not persisted on the order, so it is resolved
	 *    from the order status when the caller does not supply `options.txnId`.
	 *  - 'ORDER' (default) → order-level endpoint (`orders/{trans_id}/refunds`).
	 * Both accept `metadata.points_to_be_refunded`.
	 * @param {object} order
	 * @param {object} credential
	 * @param {number} refundAmount
	 * @param {object} [options]
	 * @param {string} [options.txnId] - Juspay transaction id; resolved via statusCheck when omitted
	 * @param {number|string} [options.pointsToBeRefunded] - Capillary points to refund, sent as metadata.points_to_be_refunded
	 */

	async refund(reqId, order, credential, refundAmount, options = {}) {
		//NOSONAR
		try {
			const { txnId, pointsToBeRefunded } = options;
			const refundAmountInRupees = refundAmount / 100;

			// Generate unique request ID
			const unique_request_id = 'INDIG' + randomUUID().replace(/-/g, '');

			// Set up authentication
			const auth = buildAuthHeader(credential);

			// Build refund URL. The merchant credential alone selects the endpoint.
			const useTransactionApi = String(credential.REFUND_API_TYPE || '').toUpperCase() === 'TRANSACTION';

			// The per-transaction endpoint needs Juspay's txn id (e.g. '6E-indg3be966f7-1').
			// Only the Juspay order id is stored on our order, so fall back to a status
			// check to read it off the live transaction.
			let resolvedTxnId = txnId;
			if (useTransactionApi && !resolvedTxnId) {
				const statusResult = await this.statusCheck(reqId, order, credential);
				resolvedTxnId = this.extractTxnId(statusResult?.data?.raw_response);
			}

			// Never silently fall back to the order-level endpoint — that would refund
			// against the whole order when a single transaction was intended.
			if (useTransactionApi && !resolvedTxnId) {
				return {
					success: false,
					message: 'Unable to resolve Juspay transaction id for a transaction-based refund',
					acquirer_down: false,
					error_code: 'TXN_ID_NOT_FOUND',
					raw_response: {},
				};
			}

			const url = useTransactionApi
				? `${credential.ORDER_URL}orders/txns/${resolvedTxnId}/refunds`
				: `${credential.ORDER_URL}orders/${order.trans_id}/refunds`;

			// Prepare form data as per Juspay API
			const formParams = {
				unique_request_id,
				amount: refundAmountInRupees.toString(),
			};
			if (pointsToBeRefunded !== undefined && pointsToBeRefunded !== null) {
				formParams['metadata.points_to_be_refunded'] = pointsToBeRefunded.toString();
			}
			const formData = new URLSearchParams(formParams);

			// Make refund request to Juspay
			const response = await axios.post(url, formData.toString(), {
				headers: {
					'Content-Type': 'application/x-www-form-urlencoded',
					Authorization: auth,
					version: '2024-09-25',
					'x-merchantid': credential.MERCHANT_ID,
				},
				metadata: {
					reqId,
					order,
					name: AcqName.juspay,
					type: Type.nonseamless,
					steps: Steps.refundOrder,
					evaluateResponse: (responseData) => {
						const isFailed = responseData?.status === 'ERROR';
						return {
							customStatusCode: isFailed ? StepStatus.REFUND_FAIL : StepStatus.REFUND_SUCCESS,
						};
					},
				},
			});

			const refundResult = response.data;

			// Handle error response
			if (refundResult.status === 'ERROR') {
				return {
					success: false,
					message: refundResult.error_message || 'Refund failed',
					acquirer_down: false,
					error_code: 'REFUND_FAILED',
					raw_response: refundResult,
				};
			}

			// Process refunds array
			const refunds = Array.isArray(refundResult.refunds) ? refundResult.refunds : [];
			refunds.sort((a, b) => new Date(b.created) - new Date(a.created));
			const latestRefund = refunds[0] || {};

			// Map Juspay refund status to internal status codes
			let status_code = this.mapRefundStatus(refundResult.status, refunds);
			let acquirer_status_code = refundResult.status || 'UNKNOWN';
			let refund_data = [];

			// Override status based on individual refund statuses if available
			if (refunds.length > 0) {
				const refundStatuses = refunds.map((r) => r.status);

				let pending_refunds = refunds.filter((ref) => ref.status === 'PENDING');

				if (pending_refunds.length > 0) {
					const ord_resp_data = await this.statusCheck(reqId, order, credential);

					// The status check can fail outright (no `data`), or succeed on an order
					// Juspay has not recorded any refund against yet (no `refunds`). Neither
					// invalidates the refund we just placed — keep refund_details empty and
					// let the PENDING status below stand.
					const statusRefunds = ord_resp_data?.data?.raw_response?.refunds;
					if (Array.isArray(statusRefunds)) {
						statusRefunds.forEach((obj) => {
							refund_data.push({
								status: obj.status,
								refund_type: obj.refund_type,
								refund_source: obj.refund_source,
								error_message: obj.error_message,
								created: obj.created,
								amount: obj.amount,
								unique_request_id: obj.unique_request_id,
							});
						});
					} else {
						await extraLogger(
							reqId,
							order,
							{
								message: 'Juspay status check returned no refunds array after a pending refund',
								unique_request_id,
								status_check_success: ord_resp_data?.success ?? false,
								raw_response: ord_resp_data?.data?.raw_response ?? null,
							},
							extraLoggerTypes.REFUND_ERROR,
							logType.error
						);
					}
				}

				// Priority: PENDING > FAILURE > SUCCESS
				if (refundStatuses.includes('PENDING')) {
					status_code = 'REFUND_PENDING';
					acquirer_status_code = 'PENDING';
				} else if (refundStatuses.includes('FAILURE') || refundStatuses.includes('FAILED')) {
					status_code = 'REFUND_FAILED';
					acquirer_status_code = 'FAILED';
				} else if (refundStatuses.includes('SUCCESS')) {
					status_code = JUSPAY_REFUND_SUCCESS_CODE;
					acquirer_status_code = 'SUCCESS';
				}
			}

			return {
				success: true,
				status_code: status_code,
				...(status_code === JUSPAY_REFUND_SUCCESS_CODE && {
					is_partial_refund: this.isPartialRefund(refundResult),
				}),
				acquirer_status_code: acquirer_status_code,
				unique_request_id: unique_request_id,
				refundid: latestRefund.unique_request_id || refundResult.id || unique_request_id,
				payment_ref: refundResult.id || order.acquirer_transaction_id,
				payment_id: refundResult.txn_id || '',
				raw_response: refundResult,
				payment_gateway_response: {
					supplier_id: refundResult.txn_id || order.acquirer_transaction_id,
					sub_supplier_id: refundResult.id || '',
					created: latestRefund.created || new Date().toISOString(),
				},
				refund_details: refund_data,
			};
		} catch (err) {
			console.error('Juspay refund error:', err);

			// Parse error response
			let errorMessage;
			let errorCode;
			let rawResponse = {};

			if (err.response?.data) {
				rawResponse = err.response.data;
				errorMessage =
					err.response.data.error_message || err.response.data.message || `Juspay API Error: ${err.response.status}`;
				errorCode = String(err.response.status) || 'API_ERROR';

				// Handle specific Juspay error cases based on documentation
				const juspayErrorCode = err.response.data.error_code;
				switch (juspayErrorCode) {
					case 'invalid.amount.exceeded':
						errorMessage = 'Refund amount exceeds the total refundable amount';
						errorCode = 'AMOUNT_EXCEEDED';
						break;
					case 'invalid.order.not_found':
						errorMessage = 'Order not found for refund';
						errorCode = 'ORDER_NOT_FOUND';
						break;
					case 'invalid.order.status':
						errorMessage = 'Order status does not allow refund';
						errorCode = 'INVALID_ORDER_STATUS';
						break;
					case 'invalid.refund.duplicate':
						errorMessage = 'Duplicate refund request';
						errorCode = 'DUPLICATE_REFUND';
						break;
					case 'invalid.merchant.not_authorized':
						errorMessage = 'Merchant not authorized for refund';
						errorCode = 'MERCHANT_NOT_AUTHORIZED';
						break;
					case 'gateway.error':
						errorMessage = 'Gateway error during refund processing';
						errorCode = 'GATEWAY_ERROR';
						break;
					default:
						if (juspayErrorCode) {
							errorMessage = `Juspay Error: ${juspayErrorCode} - ${errorMessage}`;
							errorCode = juspayErrorCode.toUpperCase();
						}
				}
			} else if (err.request) {
				errorMessage = 'No response from Juspay refund API. Possible network issue or Juspay is down.';
				errorCode = 'NETWORK_ERROR';
			} else {
				errorMessage = `Client-side error during Juspay refund: ${err.message}`;
				errorCode = 'CLIENT_ERROR';
			}

			const acquirerDown = err.isAxiosError && !err.response;

			return {
				success: false,
				message: errorMessage,
				acquirer_down: acquirerDown,
				error_code: errorCode,
				raw_response: rawResponse,
			};
		}
	}

	/**
	 * Extracts Juspay's transaction id (e.g. '6E-indg3be966f7-1') from an order
	 * status payload. Handles both response shapes:
	 *  - non-split: `txn_detail` / `txn_id` at the root
	 *  - split (multiple instruments, e.g. CARD + REWARD): `txn_list[]`, where the
	 *    refundable instrument is the first non-REWARD entry
	 * @param {object} [statusResponse] - raw Juspay order status payload
	 * @returns {string} transaction id, or '' when it cannot be resolved
	 */
	extractTxnId(statusResponse) {
		const raw = statusResponse || {};
		const rootTxnId = raw.txn_id || raw.txn_detail?.txn_id;
		if (rootTxnId) return rootTxnId;

		if (Array.isArray(raw.txn_list) && raw.txn_list.length > 0) {
			const primaryTxn = raw.txn_list.find((t) => t.payment_method_type !== 'REWARD') || raw.txn_list[0];
			return primaryTxn?.txn_detail?.txn_id || primaryTxn?.txn_id || '';
		}

		return '';
	}

	/**
	 * Maps Juspay refund status to internal status codes
	 * @param {string} juspayStatus - Status from Juspay API
	 * @param {Array} refunds - Array of refund objects
	 * @returns {string} - Internal status code
	 */
	mapRefundStatus(juspayStatus, refunds = []) {
		// Handle main order status
		switch (juspayStatus) {
			case 'SUCCESS':
			case 'CHARGED':
				// Check if there are any refunds
				if (refunds.length === 0) {
					return 'REFUND_INITIATED';
				}
				return JUSPAY_REFUND_SUCCESS_CODE;

			case 'PENDING':
			case 'PROCESSING':
				return 'REFUND_PENDING';

			case 'FAILED':
			case 'FAILURE':
			case 'ERROR':
				return 'REFUND_FAILED';

			case 'CANCELLED':
			case 'CANCELED':
				return 'REFUND_CANCELLED';

			case 'PARTIAL_REFUND':
				return 'PARTIAL_REFUNDED';

			case 'REFUND_INITIATED':
				return 'REFUND_INITIATED';

			case 'REFUND_PENDING':
				return 'REFUND_PENDING';

			case 'REFUNDED':
				return JUSPAY_REFUND_SUCCESS_CODE;

			case 'REFUND_FAILED':
				return 'REFUND_FAILED';

			default:
				console.warn(`Unknown Juspay refund status: ${juspayStatus}`);
				return 'REFUND_PENDING'; // Default to pending for unknown statuses
		}
	}

	/**
	 * Checks Juspay order/refund status and returns a normalized response.
	 * @param {object} transactionDetails – Must include acquirer_transaction_id.
	 * @param {object} credential – Juspay credentials: { API_KEY, STATUS_URL, MERCHANT_ID }.
	 */
	async statusCheck(reqId, transactionDetails, credential) {
		try {
			const refund_object = await refund_model.find({
				trans_id: transactionDetails.trans_id,
			});

			const authHeader = buildAuthHeader(credential);
			const statusUrl = `${credential.STATUS_URL}orders/${transactionDetails.trans_id}`;
			const resp = await axios.get(statusUrl, {
				headers: {
					Authorization: authHeader,
					version: '2023-06-30',
				},
				metadata: {
					reqId: reqId,
					order: transactionDetails,
					name: AcqName.juspay,
					type: Type.nonseamless,
					steps: Steps.statusCheck,
					evaluateResponse: (responseData) => {
						const isSuccess = 'status' in responseData;
						return {
							customStatusCode: isSuccess ? StepStatus.STATUS_SUCCESS : StepStatus.STATUS_FAIL,
						};
					},
				},
			});
			const statusResponse = resp.data;

			// --- Detect split vs non-split response shape ---
			// Split: txn_list[] present (multiple payment methods, e.g. NB + REWARD).
			// Non-split: txn_detail, payment_gateway_response, payment_method at root.
			const isSplitPayment = Array.isArray(statusResponse.txn_list) && statusResponse.txn_list.length > 0;

			let txnDetail, pgResponse, resolvedPaymentMethodType, resolvedPaymentMethod, resolvedCard;

			if (isSplitPayment) {
				// Primary txn = first non-REWARD entry (the main instrument: NB, CARD, UPI, etc.)
				// Falls back to index 0 if all txns are REWARD (edge case)
				const primaryTxn =
					statusResponse.txn_list.find((t) => t.payment_method_type !== 'REWARD') || statusResponse.txn_list[0];
				txnDetail = primaryTxn?.txn_detail;
				pgResponse = primaryTxn?.payment_gateway_response;
				resolvedPaymentMethodType = primaryTxn?.payment_method_type || '';
				resolvedPaymentMethod = primaryTxn?.payment_method || '';
				resolvedCard = primaryTxn?.card;
			} else {
				// Non-split: all fields at root level (current / original behaviour)
				txnDetail = statusResponse.txn_detail;
				pgResponse = statusResponse.payment_gateway_response;
				resolvedPaymentMethodType = statusResponse.payment_method_type || '';
				resolvedPaymentMethod = statusResponse.payment_method || '';
				resolvedCard = statusResponse.card;
			}

			// EMI override uses per-txn txnDetail and card (works for both shapes)
			let payment_method_type;
			if (txnDetail?.txn_flow_type === 'EMI') {
				if (resolvedCard?.card_type === 'CREDIT') {
					payment_method_type = 'credit_card_emi';
				} else if (resolvedCard?.card_type === 'DEBIT') {
					payment_method_type = 'debit_card_emi';
				} else {
					payment_method_type = resolvedPaymentMethodType;
				}
			} else {
				payment_method_type = resolvedPaymentMethodType;
			}

			let refund_data = [];
			let final_status = statusResponse.status;

			if (Array.isArray(statusResponse.refunds)) {
				refund_data = statusResponse.refunds.map((obj) => ({
					status: obj.status,
					refund_type: obj.refund_type,
					refund_source: obj.refund_source,
					error_message: obj.error_message,
					created: obj.created,
					amount: obj.amount,
					unique_request_id: obj.unique_request_id,
				}));

				await Promise.all(
					statusResponse.refunds.map(async (obj) => {
						const refObj = refund_object.find((r) => r.unique_request_id === obj.unique_request_id);
						if (refObj) {
							let refund_status = 'REFUND_PENDING';
							// A successful refund that left an amount on the order is a partial refund.
							// A row already REFUNDED is final and never goes back to partial.
							if (obj.status === 'SUCCESS') {
								refund_status =
									refObj.status !== 'REFUNDED' && refObj.remaining_amnt > 0 ? 'PARTIAL_REFUNDED' : 'REFUNDED';
							} else if (obj.status === 'FAILURE') refund_status = 'REFUND_FAILED';
							await refund_model.updateOne({ unique_request_id: obj.unique_request_id }, { status: refund_status });
						}
					})
				);

				final_status = this.getFinalRefundStatus(refund_data, final_status);
			}

			// --- Parse and normalise Capillary reward_details (supports old flat + new voucher_info[] schema) ---
			// For split payments, extract from the REWARD txn; for non-split, from txn_detail.metadata.
			let parsedRewardDetails = null;
			if (isSplitPayment) {
				const rewardTxn = statusResponse.txn_list.find((t) => t.payment_method_type === 'REWARD');
				const rawRewardDetails = rewardTxn?.txn_detail?.metadata?.reward_details;
				if (rawRewardDetails) {
					parsedRewardDetails = this.parseRewardDetails(rawRewardDetails);
				}
			} else {
				const rawRewardDetails = txnDetail?.metadata?.reward_details;
				if (rawRewardDetails) {
					parsedRewardDetails = this.parseRewardDetails(rawRewardDetails);
				}
			}

			return {
				success: true,
				data: {
					status: true,
					status_code: final_status,
					// status_mapping has no partial-refund code, so callers downgrade a mapped
					// REFUNDED to PARTIAL_REFUNDED when this is true
					...(final_status === JUSPAY_REFUND_SUCCESS_CODE && {
						is_partial_refund: this.isPartialRefund(statusResponse),
					}),
					acquirer_transaction_id: statusResponse.id || '',
					payment_method_type: payment_method_type || '',
					payment_method: resolvedPaymentMethod,
					payment_ref: statusResponse.id || '',
					payment_id: statusResponse.order_id || '',
					payment_gateway_response: {
						supplier_id: pgResponse?.epg_txn_id || '',
						sub_supplier_id: statusResponse.id,
						created: pgResponse?.created || '',
						gateway: txnDetail?.gateway || '',
					},
					offers: statusResponse.offers || [],
					effective_amount: statusResponse.effective_amount || null,
					// Normalised reward details — voucher_info[] present in both old and new Capillary schemas.
					// null when the transaction is not a Capillary reward redemption.
					reward_details: parsedRewardDetails,
					message: 'Juspay status check successful',
					raw_response: statusResponse,
					// Emit flat failure_* fields only on terminal payment failures so the
					// generic persistence layer can write (and clear) failure_reason.
					...(JUSPAY_FAILURE_STATUSES.includes(final_status) && {
						...toStatusFailureFields(classifyJuspayFailure(statusResponse, pgResponse)),
					}),
				},
			};
		} catch (error) {
			const message = error.message || 'Error checking Juspay status';
			return {
				success: false,
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					type: 'ERROR',
					errormsg: message ?? 'Unknown error with Juspay',
				},
			};
		}
	}

	/**
	 * Parses and normalises the `reward_details` JSON string from Capillary txn metadata.
	 * Handles both the old flat schema and the new voucher_info[] schema:
	 *
	 * Old: { points_redeemed, voucher_value, redemption_id, voucher_code, bank_name, bank_code, voucher_redemption_id }
	 * New: { points_redeemed, redemption_id, voucher_info: [{ voucher_value, voucher_code, voucher_redemption_id, bank_name, bank_code }] }
	 *
	 * Always returns an object with a normalised `voucher_info` array so downstream
	 * consumers don't need to branch on schema version. The array is empty when the
	 * redemption produced no voucher (new schema sends `voucher_info: null`).
	 */
	parseRewardDetails(rawString) {
		if (!rawString) return null;
		let parsed;
		try {
			parsed = typeof rawString === 'string' ? JSON.parse(rawString) : rawString;
		} catch {
			return null;
		}
		if (!parsed || typeof parsed !== 'object') return null;

		// New schema — voucher_info is an array, or null for a plain points burn
		if ('voucher_info' in parsed) {
			return { ...parsed, voucher_info: this.normaliseVoucherInfo(parsed.voucher_info) };
		}

		// Old flat schema — lift flat fields into voucher_info[]
		const { voucher_value, voucher_code, voucher_redemption_id, bank_name, bank_code, ...rest } = parsed;
		return {
			...rest,
			voucher_info: this.normaliseVoucherInfo([
				{ voucher_value, voucher_code, voucher_redemption_id, bank_name, bank_code },
			]),
		};
	}

	/**
	 * Normalises Capillary vouchers to a fixed set of keys and drops entries that carry
	 * no value at all, so a redemption without a voucher yields [] rather than a row of nulls.
	 * @param {Array|null|undefined} vouchers
	 * @returns {Array<object>}
	 */
	normaliseVoucherInfo(vouchers) {
		if (!Array.isArray(vouchers)) return [];
		return vouchers
			.filter((voucher) => voucher && typeof voucher === 'object')
			.map((voucher) => ({
				...voucher,
				voucher_value: voucher.voucher_value ?? null,
				voucher_code: voucher.voucher_code ?? null,
				voucher_redemption_id: voucher.voucher_redemption_id ?? null,
				bank_name: voucher.bank_name ?? null,
				bank_code: voucher.bank_code ?? null,
			}))
			.filter((voucher) => Object.values(voucher).some((value) => value !== null && value !== ''));
	}

	/**
	 * Helper to determine final refund status from refund data.
	 * @param {Array} refund_data
	 * @param {string} defaultStatus
	 * @returns {string}
	 */
	/**
	 * Whether a successfully refunded order still has an amount left to refund.
	 * Juspay reports this at order level on both the refund and status responses:
	 * `refunded` turns true only once the whole amount is back, and `amount_refunded`
	 * is the running total (major units, like `amount`).
	 * @param {object} [orderResponse] - raw Juspay order payload
	 * @returns {boolean|undefined} undefined when the payload carries neither field
	 */
	isPartialRefund(orderResponse) {
		if (orderResponse?.refunded === true) return false;
		const amount = Number(orderResponse?.amount);
		const amountRefunded = Number(orderResponse?.amount_refunded);
		if (!(amount > 0) || orderResponse?.amount_refunded == null || Number.isNaN(amountRefunded)) return undefined;
		return amountRefunded < amount;
	}

	getFinalRefundStatus(refund_data, defaultStatus) {
		if (!Array.isArray(refund_data) || refund_data.length === 0) return defaultStatus;
		if (refund_data.some((o) => o.status === 'PENDING')) return 'REFUND_PENDING';
		if (refund_data.some((o) => o.status === 'FAILURE')) return 'REFUND_FAILED';
		if (refund_data.some((o) => o.status === 'SUCCESS')) return JUSPAY_REFUND_SUCCESS_CODE;
		return defaultStatus;
	}

	/**
	 * Handles incoming Juspay webhooks and updates order status accordingly.
	 * @param {object} webhookData – The raw req.body from Juspay.
	 * @param {object} credential – Juspay credentials (not used here).
	 */
	async webhook(webhookData) {
		const acquirerName = 'JUSPAY_NONSEAMLESS';
		try {
			const body = webhookData || {};
			const { event_name: eventName, content = {} } = body;
			const acqOrder = content.order || content.txn || {};
			const { status: acqStatus, order_id: orderId, id: acqId = '', amount, txn_id: txnId } = acqOrder;

			// 1) Map by event_name first
			let statusCode;
			switch (eventName) {
				case 'payment_succeeded':
				case 'payment_captured':
				case 'TXN_CHARGED':
				case 'TXN_CAPTURED':
					statusCode = 'CAPTURED';
					break;

				case 'payment_authorized':
				case 'TXN_AUTHENTICATED':
					statusCode = 'AUTHORIZED';
					break;

				case 'payment_processing':
				case 'TXN_PROCESSING':
					statusCode = 'PENDING';
					break;

				case 'payment_failed':
				case 'TXN_FAILED':
				case 'AUTHORIZATION_FAILED':
					statusCode = 'FAIL';
					break;

				case 'payment_cancelled':
				case 'TXN_CANCELLED':
					statusCode = 'CANCELLED';
					break;

				case 'refund_succeeded':
				case 'TXN_REFUNDED':
					statusCode = this.isPartialRefund(acqOrder) ? 'PARTIAL_REFUNDED' : 'REFUNDED';
					break;

				case 'refund_failed':
				case 'TXN_REFUND_FAILED':
					statusCode = 'REFUND_FAILED';
					break;

				default:
					// 2) Fallback to mapping on content.order.status for backwards compatibility
					if (acqStatus === 'CHARGED' || acqStatus === 'SUCCESS') {
						statusCode = 'CAPTURED';
					} else if (acqStatus === 'AUTHENTICATION_FAILED' || acqStatus === 'AUTHORIZATION_FAILED') {
						statusCode = 'FAIL';
					} else if (acqStatus === 'REFUNDED') {
						statusCode = 'REFUNDED';
					} else if (acqStatus === 'REFUND_FAILED') {
						statusCode = 'REFUND_FAILED';
					} else {
						statusCode = 'PENDING';
					}
			}

			// Update order in DB
			const updateFields = {
				status: statusCode,
				acquirer_transaction_id: acqId,
			};
			// Classify failures only on failure/cancel events — never on the
			// catch-all default — so pending/success updates stay untouched.
			if (statusCode === 'FAIL' || statusCode === 'CANCELLED') {
				const failure = classifyJuspayFailure(acqOrder);
				updateFields.failure_reason = normalizeFailure(
					statusCode === 'CANCELLED' ? { ...failure, source: FAILURE_SOURCES.USER } : failure
				);
			}
			// A REFUNDED order is final: a partial-refund event only updates an order that isn't
			// already fully refunded, otherwise it keeps REFUNDED.
			const filter =
				statusCode === 'PARTIAL_REFUNDED' ? { trans_id: orderId, status: { $ne: 'REFUNDED' } } : { trans_id: orderId };
			let order = await Order.findOneAndUpdate(filter, updateFields, { new: true, lean: true });
			if (!order && statusCode === 'PARTIAL_REFUNDED') {
				statusCode = 'REFUNDED';
				order = await Order.findOneAndUpdate(
					{ trans_id: orderId },
					{ acquirer_transaction_id: acqId },
					{ new: true, lean: true }
				);
			}

			return {
				success: true,
				order,
				status_code: statusCode,
				amount,
				transaction_id: orderId,
				pay_id: txnId,
				req_body: body,
				acqName: acquirerName,
			};
		} catch (error) {
			console.error('Error processing Juspay webhook:', error);
			return {
				success: false,
				message: error.message || 'Error processing Juspay webhook',
				error: error.message || 'Unknown error',
				raw_response: webhookData,
				acqName: acquirerName,
			};
		}
	}

	/**
	 * Lists available offers from Juspay.
	 * @param {object} body – Request body containing order/customer info.
	 * @param {object} credential – Juspay credentials: { API_KEY, ORDER_URL }.
	 * @param {boolean} offer_flag – Whether to log the offer API call.
	 */
	async offers(reqId, body, credential, offer_flag) {
		const auth = buildAuthHeader(credential);
		const orderObj = body.order || {};
		const customerObj = body.customer || {};

		const data = {
			order: {
				order_id: orderObj.order_id || '',
				amount: orderObj.amount || '',
				currency: orderObj.currency || '',
				gateway_reference_id: orderObj.gateway_reference_id || 'htl',
				udf1: orderObj.udf1 || null,
				udf2: orderObj.udf2 || null,
				udf3: orderObj.udf3 || null,
				udf4: orderObj.udf4 || null,
				udf5: orderObj.udf5 || null,
				udf6: orderObj.udf6 || null,
				udf7: orderObj.udf7 || null,
				udf8: orderObj.udf8 || null,
				udf9: orderObj.udf9 || null,
				udf10: orderObj.udf10 || null,
			},
			customer: {
				id: customerObj.id || '',
				email: customerObj.email || '',
				mobile: customerObj.mobile || '',
			},
		};

		const url = `${credential.ORDER_URL}v1/offers/list`;
		const requestOptions = {
			method: 'POST',
			url: url,
			headers: {
				'Content-Type': 'application/json',
				Authorization: auth,
			},
			body: JSON.stringify(data),
		};

		const requestTime = new Date().toISOString();

		try {
			const resp = await axios.post(url, data, {
				headers: {
					'Content-Type': 'application/json',
					Authorization: auth,
				},
				metadata: {
					reqId,
					name: AcqName.juspay,
					type: Type.nonseamless,
					steps: Steps.offers,
					evaluateResponse: (responseData) => {
						const isSuccess = Array.isArray(responseData?.offers) && responseData.offers.length > 0;
						return {
							customStatusCode: isSuccess ? StepStatus.GET_OFFER_SUCCESS : StepStatus.GET_OFFER_FAIL,
						};
					},
				},
			});
			const offerResult = resp.data;

			// Log offer API call if flag is enabled
			if (offer_flag) {
				try {
					const offerLog = new offerApiLogs({
						mid: body.mid,
						aggregator_id: body.agg_id,
						request: requestOptions,
						response: offerResult,
						request_time: requestTime,
						response_time: new Date().toISOString(),
					});

					await offerLog.save();
				} catch (logError) {
					console.error('Error saving offer API log:', logError);
				}
			}

			const rawOffers = Array.isArray(offerResult.offers) ? offerResult.offers : [];
			const cPerksOffers_format = rawOffers
				.map((offer) => {
					if (offer.status !== 'ELIGIBLE') return null;
					const benefits = Array.isArray(offer.order_breakup.benefits) ? offer.order_breakup.benefits : [];
					const discountBenefit = benefits.find((benefit) => benefit.type).value;
					if (!discountBenefit) return null;
					return {
						offer_status: offer.status,
						coupon_name: offer.offer_description.title || '',
						offer_id: offer.offer_id,
						description: `<p>${offer.offer_description.description}</p>`,
						sponsored_by: offer.offer_description.sponsored_by || '',
						terms_and_conditions: offer.offer_description.tnc || '',
						coupon_code: offer.offer_code || '',
						marketing_text: offer.ui_configs.payment_method_label || '',
						pay_type:
							Array.isArray(offer.offer_rules.payment_instrument) && offer.offer_rules.payment_instrument.length > 0
								? offer.offer_rules.payment_instrument[0].payment_method_type
								: '',
						reward_type: offer.order_breakup.benefits.find((benefit) => benefit.type).type || '',

						calculation_rule: offer.order_breakup.benefits.find((benefit) => benefit.type).calculation_rule || '',
						discount: offer.order_breakup.benefits.find((benefit) => benefit.type).value || 0,
						max_applied_amount_limit: offer.order_breakup.benefits.find((benefit) => benefit.type).max_amount || 0,
					};
				})
				.filter((o) => o !== null);

			return {
				success: true,
				data: cPerksOffers_format,
			};
		} catch (error) {
			// Log error response if flag is enabled
			if (offer_flag) {
				try {
					const offerLog = new offerApiLogs({
						mid: body.mid,
						aggregator_id: body.agg_id,
						request: requestOptions,
						response: { error: error.message, status: false },
						request_time: requestTime,
						response_time: new Date().toISOString(),
					});

					await offerLog.save();
				} catch (logError) {
					console.error('Error saving offer API log:', logError);
				}
			}

			return {
				success: false,
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					type: 'ERROR',
					errormsg: 'Offers error with Juspay',
				},
			};
		}
	}

	/**
	 * Validates a single Juspay offer code.
	 * @param {object} body – Request body containing order/customer info and offer_code.
	 * @param {object} credential – Juspay credentials: { API_KEY, ORDER_URL }.
	 * @param {boolean} offer_flag – Whether to log the offer API call.
	 */
	async validateOffers(reqId, body, credential, offer_flag) {
		const auth = buildAuthHeader(credential);
		const orderObj = body.order || {};
		const customerObj = body.customer || {};

		const data = {
			order: {
				order_id: orderObj.order_id || '',
				amount: orderObj.amount || '',
				currency: orderObj.currency || '',
				gateway_reference_id: orderObj.gateway_reference_id || 'htl',
				udf1: orderObj.udf1 || null,
				udf2: orderObj.udf2 || null,
				udf3: orderObj.udf3 || null,
				udf4: orderObj.udf4 || null,
				udf5: orderObj.udf5 || null,
				udf6: orderObj.udf6 || null,
				udf7: orderObj.udf7 || null,
				udf8: orderObj.udf8 || null,
				udf9: orderObj.udf9 || null,
				udf10: orderObj.udf10 || null,
			},
			customer: {
				id: customerObj.id || '',
				email: customerObj.email || '',
				mobile: customerObj.mobile || '',
			},
			offer_code: body.offer_code,
		};

		const url = `${credential.ORDER_URL}v1/offers/list`;
		const requestOptions = {
			method: 'POST',
			url: url,
			headers: {
				'Content-Type': 'application/json',
				Authorization: auth,
			},
			body: JSON.stringify(data),
		};

		const requestTime = new Date().toISOString();

		try {
			const resp = await axios.post(url, data, {
				headers: {
					'Content-Type': 'application/json',
					Authorization: auth,
				},
				metadata: {
					reqId,
					name: AcqName.juspay,
					type: Type.nonseamless,
					steps: Steps.validateOffers,
					evaluateResponse: (responseData) => {
						const isSuccess = Array.isArray(responseData?.offers) && responseData.offers.length > 0;
						return {
							customStatusCode: isSuccess ? StepStatus.VALIDATE_OFFER_SUCCESS : StepStatus.VALIDATE_OFFER_FAIL,
						};
					},
				},
			});
			const offerResult = resp.data;

			// Log offer validation API call if flag is enabled
			if (offer_flag) {
				try {
					const offerLog = new offerApiLogs({
						mid: body.mid,
						aggregator_id: body.agg_id,
						request: requestOptions,
						response: offerResult,
						request_time: requestTime,
						response_time: new Date().toISOString(),
						api_type: 'validate', // Add this to distinguish from list offers
					});

					await offerLog.save();
				} catch (logError) {
					console.error('Error saving offer validation API log:', logError);
				}
			}

			const rawOffers = Array.isArray(offerResult.offers) ? offerResult.offers : [];
			const cPerksOffers_format = rawOffers
				.map((offer) => {
					if (offer.status !== 'ELIGIBLE') return null;
					const benefits = Array.isArray(offer.order_breakup.benefits) ? offer.order_breakup.benefits : [];
					const discountBenefit = benefits.find((benefit) => benefit.type).value;
					if (!discountBenefit) return null;
					return {
						offer_status: offer.status,
						coupon_name: offer.offer_description.title || '',
						offer_id: offer.offer_id || '',
						description: `<p>${offer.offer_description.description}</p>`,
						sponsored_by: offer.offer_description.sponsored_by || '',
						terms_and_conditions: offer.offer_description.tnc || '',
						coupon_code: offer.offer_code || '',
						marketing_text: offer.ui_configs.payment_method_label || '',
						pay_type:
							Array.isArray(offer.offer_rules.payment_instrument) && offer.offer_rules.payment_instrument.length > 0
								? offer.offer_rules.payment_instrument[0].payment_method_type
								: '',
						reward_type: offer.order_breakup.benefits.find((benefit) => benefit.type).type || '',

						calculation_rule: offer.order_breakup.benefits.find((benefit) => benefit.type).calculation_rule || '',
						discount: offer.order_breakup.benefits.find((benefit) => benefit.type).value || 0,
						max_applied_amount_limit: offer.order_breakup.benefits.find((benefit) => benefit.type).max_amount || 0,
					};
				})
				.filter((o) => o !== null);

			if (cPerksOffers_format.length === 0) {
				return {
					success: false,
					status_code: 'OFFER_INVALID',
				};
			}
			if (!body.offer_code) {
				return {
					success: false,
					status_code: 'OFFER_NOT_FOUND',
				};
			}
			return {
				success: true,
				data: cPerksOffers_format,
			};
		} catch (error) {
			// Log error response if flag is enabled
			if (offer_flag) {
				try {
					const offerLog = new offerApiLogs({
						mid: body.mid,
						aggregator_id: body.agg_id,
						request: requestOptions,
						response: { error: error.message, status: false },
						request_time: requestTime,
						response_time: new Date().toISOString(),
						api_type: 'validate',
					});

					await offerLog.save();
				} catch (logError) {
					console.error('Error saving offer validation API log:', logError);
				}
			}

			return {
				success: false,
				status_code: 'API_ERROR',
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					type: 'ERROR',
					errormsg: 'Validating Offers error with Juspay',
				},
			};
		}
	}
}

module.exports = { JuspayNonSeamlessClient };
