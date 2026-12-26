const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const Refund = require('../../../../../database/models/refundModel.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { StepStatus } = require('../../../../../types/stepStatus.js');
const { FAILURE_SOURCES, FAILURE_STEPS, normalizeFailure, toStatusFailureFields } = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');
const {
	generatePayglocalTokens,
	generatePayglocalJWSOnly,
	isJwtAuthEnabled,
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
 * Finds all refund records for the given order that are in REFUND_PENDING state
 * (acquirer_status_code = 'REFUND_STARTED') and updates them to REFUNDED once
 * PayGlocal confirms the payment is in SENT_FOR_REFUND state.
 *
 * Fields updated per refund record:
 *   - status:               'REFUNDED'  (or 'PARTIAL_REFUNDED' for partial refunds)
 *   - acquirer_status_code: 'SENT_FOR_REFUND'
 *   - amount, total_amount, remaining_amnt preserved as-is (already set at refund creation)
 *
 * @param {object} order – The order document (must have trans_id).
 */
async function fetchAndUpdateRefunds(order) {
	try {
		const refundObjects = await Refund.find({
			trans_id: order.trans_id,
		});

		if (!refundObjects || refundObjects.length === 0) {
			return;
		}

		const orderAmountInPaise = Number(order.amount);

		for (const refund of refundObjects) {
			const isPartial = refund.amount < orderAmountInPaise;
			const newStatus = isPartial ? 'PARTIAL_REFUNDED' : 'REFUNDED';
			// remaining_amnt = how much of the original order amount is still left after this refund
			const newRemainingAmnt = Math.max(0, (refund.remaining_amnt ?? orderAmountInPaise) - refund.amount);

			await Refund.findByIdAndUpdate(refund._id, {
				$set: {
					status: newStatus,
					acquirer_status_code: 'SENT_FOR_REFUND',
					remaining_amnt: newRemainingAmnt,
				},
			});


		}
	} catch (err) {
		console.error('[fetchAndUpdateRefunds] Error updating refund records:', err.message);
	}
}

class PayglocalNonSeamlessClient extends IAcquirerClient {
	/**
	 * Creates a hosted-page payment request with PayGlocal (PayCollect flow).
	 * @param {string} reqId
	 * @param {object} order – The order document (MongoDB).
	 * @param {object} merchantInfo – Merchant details.
	 * @param {object} credential – Contains { API_KEY, BASE_URL }.
	 * @returns {Promise<object>}
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const { API_KEY, BASE_URL } = credential;
		const baseUrl = (BASE_URL || '').replace(/\/$/, '');
		const useJwt = isJwtAuthEnabled(credential);

		try {
			const orderRequest = {
				merchantTxnId: order.trans_id,
				paymentData: {
					totalAmount: String(Number(order.amount).toFixed(2)),
					txnCurrency: (order.curr_code || '').toUpperCase(),
					billingData: {
						firstName: order.customer_first_name || '',
						lastName: order.customer_last_name || '',
						emailId: order.customer_email || '',
						callingCode: '+91',
						phoneNumber: order.customer_mobile || '',
						addressStreet1: 'Raheja Vihar Rd',
						addressStreet2: 'Chandivali,',
						addressCity: 'Mumbai',
						addressState: 'Maharashtra',
						addressPostalCode: '400072',
						addressCountry: 'IN',
					},
				},
				merchantCallbackURL: `${appUrl}/core/payment/response/${order._id}`,
				redirectURL: `${appUrl}/core/payment/response/${order._id}`,
			};

			let requestBody;
			let requestHeaders;

			if (useJwt) {
				const { jweToken, jwsToken } = await generatePayglocalTokens(orderRequest, credential);
				requestBody = jweToken;
				requestHeaders = {
					'Content-Type': 'text/plain',
					'x-gl-token-external': jwsToken,
				};
			} else {
				requestBody = orderRequest;
				requestHeaders = {
					'Content-Type': 'application/json',
					'x-gl-auth': API_KEY,
				};
			}

			const response = await axios.post(`${baseUrl}/gl/v1/payments/initiate/paycollect`, requestBody, {
				headers: requestHeaders,
				metadata: {
					reqId,
					order,
					name: AcqName.payglocal,
					type: Type.nonseamless,
					steps: Steps.createOrder,
					evaluateResponse: (responseData) => {
						const gid = responseData?.data?.gid || responseData?.gid;
						const redirectUrl = responseData?.data?.redirectUrl || responseData?.redirect_url;
						if (!gid) {
							console.error('PayGlocal createOrder failed: gid missing');
							return { customStatusCode: StepStatus.REQID_MISSING };
						} else if (!redirectUrl) {
							console.error('PayGlocal createOrder failed: redirectUrl missing');
							return { customStatusCode: StepStatus.LINK_MISSING };
						}
						return { customStatusCode: StepStatus.SUCCESS };
					},
				},
			});
			const respData = response.data;
			const gid = respData?.data?.gid || respData?.gid;
			const redirectUrl = respData?.data?.redirectUrl || respData?.redirect_url;
			const statusUrl = respData?.data?.statusUrl || null;

			if (!gid || !redirectUrl) {
				// Persist acquirer-wise failure classification (additive — status flow unchanged).
				const failureInput = {
					source: FAILURE_SOURCES.ACQUIRER,
					code: respData?.errorCode || respData?.errors?.code || respData?.status || 'CREATE_ORDER_FAILED',
					message:
						respData?.message ||
						respData?.errors?.message ||
						respData?.statusMessage ||
						'PayGlocal hosted page creation failed: gid or redirectUrl missing.',
					step: FAILURE_STEPS.CREATE_ORDER,
				};
				try {
					await Order.updateOne(
						{ _id: order._id },
						{
							failure_reason: normalizeFailure({
								...failureInput,
								raw: {
									status: respData?.status || null,
									errorCode: respData?.errorCode || respData?.errors?.code || null,
									message: respData?.message || respData?.errors?.message || null,
								},
							}),
						}
					);
				} catch (_dbErr) {
					console.error('Failed to persist PayGlocal createOrder failure_reason to DB:', _dbErr);
				}
				return {
					success: false,
					message: 'PayGlocal hosted page creation failed: gid or redirectUrl missing.',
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

			return {
				success: true,
				orderCreated: true,
				acquirer_transaction_id: gid,
				acquirer_status_url: statusUrl,
				render_type: viewTypes.REDIRECT,
				actionUrl: redirectUrl,
				render_data: {
					view_name: 'redirect',
					type: 'REDIRECT',
					action_url: redirectUrl,
					data: { action_url: redirectUrl },
				},
				acquirer_type: AcqName.payglocal + '_' + Type.nonseamless,
			};
		} catch (err) {
			console.error('Error in PayGlocal createOrder:', err);
			const message =
				err.response?.data?.message ||
				err.response?.data?.errors?.message ||
				err.message ||
				'Unknown error with PayGlocal';
			const acquirerDown = Boolean(err.isAxiosError && !err.response);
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
				console.error('Failed to persist PayGlocal createOrder failure_reason to DB:', _dbErr);
			}
			return {
				success: false,
				message,
				acquirer_down: acquirerDown,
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
	 * Checks payment status for a given PayGlocal transaction.
	 * @param {string} reqId
	 * @param {object} order – Should include acquirer_transaction_id (GID).
	 * @param {object} credential – Contains { API_KEY, BASE_URL }.
	 * @returns {Promise<object>}
	 */
	async statusCheck(reqId, order, credential) {
		const { API_KEY, BASE_URL } = credential;
		const baseUrl = (BASE_URL || '').replace(/\/$/, '');
		const useJwt = isJwtAuthEnabled(credential);
		const identifier = order.acquirer_transaction_id || order.temp_order_id || order.trans_id;

		try {
			// Priority 1: use the pre-signed statusUrl saved at createOrder time.
			// PayGlocal returns a fully-signed GET URL in the createOrder response —
			// hitting it requires no additional auth headers.
			const savedStatusUrl = order.acquirer_status_url;
			if (savedStatusUrl) {
				const { data: resp } = await axios.get(savedStatusUrl, {
					headers: { Accept: 'application/json' },
					metadata: {
						reqId,
						order,
						name: AcqName.payglocal,
						type: Type.nonseamless,
						steps: Steps.statusCheck,
						evaluateResponse: (responseData) => {
							const status = responseData?.data?.status;
							if (!status) return { customStatusCode: StepStatus.STATUS_FAIL };
							if (status === 'SENT_FOR_CAPTURE') return { customStatusCode: StepStatus.STATUS_SUCCESS };
							if (status === 'SENT_FOR_REFUND') return { customStatusCode: StepStatus.STATUS_REFUND_SUCCESS };
							return { customStatusCode: StepStatus.STATUS_FAIL };
						},
					},
				});
				const txnData = resp?.data;
				const status = txnData?.status;
				if (status) {

					// If payment was refunded, update pending refund records to REFUNDED
					if (status === 'SENT_FOR_REFUND') {
						await fetchAndUpdateRefunds(order);
					}

					// Acquirer-wise failure classification: only terminal failure statuses
					// ever emit failure_* fields — pending/success states never do, so the
					// generic clear-on-success in the persistence layer keeps working.
					const failureDetails = PAYGLOCAL_FAILURE_STATUSES.includes(status)
						? toStatusFailureFields(classifyPayglocalFailure(status, txnData))
						: {};

					return {
						success: status === 'SENT_FOR_CAPTURE' || status === 'SENT_FOR_REFUND',
						data: {
							status_code: status,
							acquirer_transaction_id: txnData?.gid || order.acquirer_transaction_id,
							payment_ref: order._id,
							payment_type: '',
							payment_id: txnData?.gid || order.acquirer_transaction_id,
							message: txnData?.detailedMessage || status,
							raw_response: resp,
							...failureDetails,
						},
					};
				}
				console.warn(
					'[PayGlocal statusCheck] acquirer_status_url returned no status — falling through to callback token path'
				);
			}

			// Priority 2: decode the x-gl-token from callbackdata — PayGlocal embeds
			// the transaction status and a pre-signed statusUrl directly in this token.
			const callbackToken = order.callbackdata?.['x-gl-token'];
			if (callbackToken) {
				const decoded = decodeGlToken(callbackToken);
				if (decoded) {
					const rawStatus = decoded?.status || decoded?.data?.status;
					const statusUrl = decoded?.statusUrl || decoded?.data?.statusUrl;
					const gidFromToken = decoded?.['x-gl-gid'] || decoded?.gid || order.acquirer_transaction_id;

					if (rawStatus) {
						// Status is present in the callback token — return it directly, no HTTP call needed
						const failureDetails = PAYGLOCAL_FAILURE_STATUSES.includes(rawStatus)
							? toStatusFailureFields(classifyPayglocalFailure(rawStatus, decoded?.data || decoded))
							: {};

						return {
							success: rawStatus === 'SENT_FOR_CAPTURE',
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

					// Status missing in token but statusUrl is present — use pre-signed URL
					if (statusUrl) {

						const { data: resp } = await axios.get(statusUrl, {
							headers: { Accept: 'application/json' },
							metadata: {
								reqId,
								order,
								name: AcqName.payglocal,
								type: Type.nonseamless,
								steps: Steps.statusCheck,
								evaluateResponse: (responseData) => {
									const status = responseData?.data?.status;
									if (!status) return { customStatusCode: StepStatus.STATUS_FAIL };
									if (status === 'SENT_FOR_CAPTURE') return { customStatusCode: StepStatus.STATUS_SUCCESS };
									if (status === 'SENT_FOR_REFUND') return { customStatusCode: StepStatus.STATUS_REFUND_SUCCESS };
									return { customStatusCode: StepStatus.STATUS_FAIL };
								},
							},
						});
						const txnData = resp?.data;
						const status = txnData?.status;
						if (!status) throw new Error('status missing in PayGlocal status response');
						const failureDetails = PAYGLOCAL_FAILURE_STATUSES.includes(status)
							? toStatusFailureFields(classifyPayglocalFailure(status, txnData))
							: {};
						return {
							success: status === 'SENT_FOR_CAPTURE',
							data: {
								status_code: status,
								acquirer_transaction_id: txnData?.gid || gidFromToken,
								payment_ref: order._id,
								payment_type: '',
								payment_id: txnData?.gid || gidFromToken,
								message: txnData?.detailedMessage || status,
								raw_response: resp,
								...failureDetails,
							},
						};
					}
				}
			}

			// Priority 3: build request URL + auth headers as fallback
			let requestUrl;
			let requestHeaders;

			if (useJwt) {
				const jwsToken = generatePayglocalJWSOnly(credential);
				// Must use GID (not merchantTxnId) for JWT auth
				const gid = order.acquirer_transaction_id || order.temp_order_id;
				requestUrl = `${baseUrl}/gl/v1/payments/${gid}/status`;
				requestHeaders = {
					'Content-Type': 'application/json',
					'x-gl-token-external': jwsToken,
				};
			} else {
				requestUrl = `${baseUrl}/gl/v1/payments/${identifier}/status`;
				requestHeaders = {
					'Content-Type': 'application/json',
					'x-gl-auth': API_KEY,
				};
			}

			const { data: resp } = await axios.get(requestUrl, {
				headers: requestHeaders,
				metadata: {
					reqId,
					order,
					name: AcqName.payglocal,
					type: Type.nonseamless,
					steps: Steps.statusCheck,
					evaluateResponse: (responseData) => {
						const status = responseData?.data?.status;
						if (!status) {
							return { customStatusCode: StepStatus.STATUS_FAIL };
						} else if (status === 'SENT_FOR_CAPTURE') {
							return { customStatusCode: StepStatus.STATUS_SUCCESS };
						} else if (status === 'SENT_FOR_REFUND') {
							return { customStatusCode: StepStatus.STATUS_REFUND_SUCCESS };
						} else {
							return { customStatusCode: StepStatus.STATUS_FAIL };
						}
					},
				},
			});

			const txnData = resp?.data;
			const status = txnData?.status;

			if (!status) {
				return {
					success: false,
					message: 'PayGlocal status check failed: status missing in response.',
					acquirer_down: false,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: 'PayGlocal Status Check Failed: Invalid response.',
					},
				};
			}

			const isSuccess = status === 'SENT_FOR_CAPTURE';

			// Acquirer-wise failure classification: only terminal failure statuses.
			const failureDetails = PAYGLOCAL_FAILURE_STATUSES.includes(status)
				? toStatusFailureFields(classifyPayglocalFailure(status, txnData))
				: {};

			return {
				success: isSuccess,
				data: {
					status_code: status,
					acquirer_transaction_id: txnData?.gid || order.acquirer_transaction_id,
					payment_ref: order._id,
					payment_type: '',
					payment_id: txnData?.gid || order.acquirer_transaction_id,
					message: txnData?.detailedMessage || status,
					raw_response: resp,
					...failureDetails,
				},
			};
		} catch (err) {
			console.error('Error in PayGlocal statusCheck:', err);
			const message = err.response?.data?.message || err.message || 'Unknown error during PayGlocal status check';
			const acquirerDown = err.isAxiosError && !err.response;

			return {
				success: false,
				message,
				acquirer_down: acquirerDown || true,
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					action_url: '',
					form_fields: {},
					method: 'GET',
					errormsg: 'PayGlocal Status Check Failed',
				},
			};
		}
	}

	/**
	 * Initiates a refund for a completed PayGlocal transaction.
	 * Supports full refund (refundType: "F") and partial refund (refundType: "P").
	 * @param {string} reqId
	 * @param {object} order – Should include acquirer_transaction_id (GID).
	 * @param {object} credential – Contains { API_KEY, BASE_URL }.
	 * @param {number} refundAmount – Amount in smallest currency unit (e.g. paise).
	 * @param {object} [refundInfo] – Optional extra info (e.g. refundTxnId).
	 * @returns {Promise<object>}
	 */
	async refund(reqId, order, credential, refundAmount, refundInfo = {}) {
		const { API_KEY, BASE_URL } = credential;
		const baseUrl = (BASE_URL || '').replace(/\/$/, '');
		const useJwt = isJwtAuthEnabled(credential);
		const gid = order.acquirer_transaction_id;

		// Guard: PayGlocal refund requires the payment transaction GID (gl_a... or gl_...)
		// not the order GID (gl_o-...). If the order GID is still the order-level ID it means
		// the payment GID was never persisted after status check — reject early with a clear message.
		if (!gid) {
			return {
				success: false,
				message: 'PayGlocal refund failed: acquirer_transaction_id is missing on the order.',
				acquirer_down: false,
			};
		}

		// Resolve the real payment GID.
		// At createOrder time we store the order-level ID (gl_o- prefix) as acquirer_transaction_id.
		// The actual payment/transaction GID (gl_a... or gl_...) is only known after payment completes.
		// PayGlocal embeds it as x-gl-gid inside the signed token in acquirer_status_url.
		// We extract it here so refund uses the correct GID without requiring a prior status check.
		let paymentGid = gid;
		if (gid.startsWith('gl_o-')) {
			const statusUrl = order.acquirer_status_url;
			let extractedGid = null;

			if (statusUrl) {
				try {
					// The token is the query param value after ?x-gl-token=
					const tokenMatch = statusUrl.match(/[?&]x-gl-token=([^&]+)/);
					if (tokenMatch) {
						const tokenPayload = JSON.parse(
							Buffer.from(tokenMatch[1].split('.')[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')
						);
						extractedGid = tokenPayload?.['x-gl-gid'];
					}
				} catch (e) {
					console.warn('[PayGlocal refund] Failed to extract GID from status URL token:', e.message);
				}
			}

			if (extractedGid && !extractedGid.startsWith('gl_o-')) {
				paymentGid = extractedGid;
				// Persist so future calls (including refund) don't need to re-extract
				await Order.findByIdAndUpdate(order._id, { acquirer_transaction_id: paymentGid });
			} else {
				console.error(
					'[PayGlocal refund] acquirer_transaction_id is an order ID (gl_o- prefix) and real GID could not be extracted. ' +
					'Run a status check first to persist the payment GID.'
				);
				return {
					success: false,
					message:
						'PayGlocal refund failed: the stored transaction ID is an order reference, not a completed payment GID. ' +
						'Please run a status check first to resolve the payment GID.',
					acquirer_down: false,
				};
			}
		}

		// Convert from smallest unit (paise) to main currency unit (rupees)
		const refundAmountInMain = convertRefundAmount(refundAmount, AcqName.payglocal, Type.nonseamless);

		// order.amount is stored in paise; refundAmountInMain is in rupees after conversion.
		// Convert order.amount to rupees for a like-for-like comparison.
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
			let axiosBody;
			let requestHeaders;

			if (useJwt) {
				const { jweToken, jwsToken } = await generatePayglocalTokens(requestBody, credential);
				axiosBody = jweToken;
				requestHeaders = {
					'Content-Type': 'text/plain',
					'x-gl-token-external': jwsToken,
				};
			} else {
				axiosBody = requestBody;
				requestHeaders = {
					'Content-Type': 'application/json',
					'x-gl-auth': API_KEY,
				};
			}

			const response = await axios.post(`${baseUrl}/gl/v1/payments/${paymentGid}/refund`, axiosBody, {
				headers: requestHeaders,
				metadata: {
					reqId,
					order,
					name: AcqName.payglocal,
					type: Type.nonseamless,
					steps: Steps.refundOrder,
					evaluateResponse: (responseData) => {
						const status = responseData?.status || responseData?.data?.status;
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
			console.error('Error in PayGlocal refund:', err);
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
	 * Handles the PayGlocal merchant callback (webhook).
	 * PayGlocal POSTs the transaction result to the merchantCallbackURL after payment.
	 *
	 * For JWT-based auth the transaction status arrives in the `x-gl-token` request header
	 * as a JWS compact token.  To surface it here, callers should include it in webhookData:
	 *   { ...req.body, 'x-gl-token': req.headers['x-gl-token'] }
	 *
	 * @param {object} webhookData – The payload received at the callback URL (body + optional headers).
	 * @returns {Promise<object>}
	 */
	async webhook(webhookData) {
		const acquirerName = `${AcqName.payglocal}_${Type.nonseamless}`;
		try {
			// PayGlocal sends a plain JSON POST to the configured webhook URL.
			// Documented payload fields: gid, merchantId, merchantTxnId, status,
			// amount, currency, paymentMethod, cardBrand, country.
			const gid = webhookData?.gid;
			const merchantTxnId = webhookData?.merchantTxnId;
			const rawStatus = webhookData?.status;

			if (!rawStatus || (!gid && !merchantTxnId)) {
				console.error('Invalid PayGlocal webhook data received:', webhookData);
				return {
					status: false,
					message: 'Invalid webhook data: missing status or transaction identifier',
					error: 'Invalid webhook structure',
					raw_response: webhookData,
					acqName: acquirerName,
				};
			}

			const searchConditions = [];
			if (gid) {
				searchConditions.push({ acquirer_transaction_id: gid }, { temp_order_id: gid });
			}
			if (merchantTxnId) {
				searchConditions.push({ trans_id: merchantTxnId });
			}

			// Acquirer-wise failure classification for terminal failure webhooks
			// (additive — status handling above is unchanged).
			const webhookUpdateSet = { status: rawStatus };
			let webhookFailureDetails = {};
			if (PAYGLOCAL_FAILURE_STATUSES.includes(rawStatus)) {
				const failureInput = classifyPayglocalFailure(rawStatus, webhookData);
				webhookUpdateSet.failure_reason = normalizeFailure({
					...failureInput,
					raw: {
						status: rawStatus,
						errorCode: webhookData?.errorCode || null,
						message: webhookData?.message || webhookData?.statusMessage || null,
					},
				});
				webhookFailureDetails = toStatusFailureFields(failureInput);
			}

			// const order = await Order.findOneAndUpdate(
			// 	{ $or: searchConditions },
			// 	{ $set: webhookUpdateSet },
			// 	{ new: true, lean: true }
			// );
			const order = await Order.findOneAndUpdate(
				{ $or: searchConditions },
				{ new: true, lean: true }
			);

			if (!order) {
				return {
					status: false,
					message: 'Order not found for webhook update',
					status_code: rawStatus,
					amount: webhookData?.amount || '',
					transaction_id: '',
					pay_id: gid || '',
					req_body: webhookData,
					acqName: acquirerName,
				};
			}

			return {
				status: true,
				order,
				status_code: rawStatus,
				amount: webhookData?.amount || '',
				transaction_id: order?.trans_id || '',
				pay_id: gid || '',
				req_body: webhookData,
				acqName: acquirerName,
				...webhookFailureDetails,
			};
		} catch (error) {
			console.error('Error in PayGlocal webhook response:', error);
			return {
				status: false,
				message: 'Error processing PayGlocal webhook',
				error: error.message || 'Unknown error',
				raw_response: webhookData,
				acqName: acquirerName,
			};
		}
	}
}

module.exports = { PayglocalNonSeamlessClient };
