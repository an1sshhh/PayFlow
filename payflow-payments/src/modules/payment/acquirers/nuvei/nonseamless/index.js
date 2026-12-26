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
	CASHIER_PATH,
	CASHIER_VERSION,
	NUVEI_REFUND_FAILURE_STATUSES,
	NUVEI_REFUND_SUCCESS_STATUSES,
	apiUrl,
	buildApiChecksum,
	buildCashierChecksum,
	classifyNuveiFailure,
	formatAmount,
	isFailureStatus,
	isSuccessStatus,
	mapNuveiRefundStatus,
	nuveiTimestamp,
	resolveBaseUrl,
	verifyDmnChecksum,
} = require('../utils/nuveiProtocol.js');

// Nuvei (ex-SafeCharge) non-seamless client — the Cashier hosted payment page.
//
// Flow: build the Cashier query string, checksum it, and redirect the customer
// to `/ppp/purchase.do`. Nuvei collects the card, runs 3DS on its own page, and
// returns the customer to our response URL while posting a DMN (Direct Merchant
// Notification) to the webhook route. This is the shape of the Stripe Checkout
// Session flow: one redirect out, one redirect back, one asynchronous
// notification.
//
// Unlike Stripe there is no pre-created session object to poll — the Nuvei
// transaction id only exists once the customer has paid, so it is learned from
// the DMN (or the response URL) and persisted as `acquirer_transaction_id`.
// Everything downstream (status check, refund, refund status) keys off it.
//
// TODO(go-live): confirm against the merchant's Nuvei account —
//   - Cashier field list and checksum ORDER (see buildCashierParams below); the
//     checksum hashes values in the exact order they are sent, so adding or
//     reordering a field silently breaks it.
//   - Whether the account uses the Cashier redirect at all, or Simply Connect /
//     the Web SDK (which would need an EJS view, not a redirect).
//   - The transaction-lookup endpoint used by statusCheck. Nuvei exposes
//     transaction lookup as `getTransactionDetails.do` on some accounts and via
//     the separate Reporting API on others; set TRANSACTION_DETAILS_URL to
//     whichever the merchant is provisioned for. Without it, statusCheck falls
//     back to the DMN values already persisted on the order.
//   - DMN delivery method (POST form-encoded is assumed) and whether
//     `advanceResponseChecksum` is enabled.

class NuveiNonSeamlessClient extends IAcquirerClient {
	constructor() {
		super(AcqName.nuvei, Type.nonseamless);
	}

	/**
	 * Builds the ordered Cashier request. Order matters twice over: it is the
	 * order the parameters are sent in AND the order their values are hashed in,
	 * so the array is the single source of truth for both.
	 * @param {object} order - The order document (MongoDB).
	 * @param {object} credential - Contains { MERCHANT_ID, MERCHANT_SITE_ID, SECRET_KEY }.
	 * @returns {Array<[string, string]>} ordered [key, value] pairs, checksum last
	 */
	buildCashierParams(order, credential) {
		const responseUrl = `${appUrl}/core/payment/response/${order._id}`;
		const notifyUrl = credential.NOTIFY_URL || `${appUrl}/core/acquirer_webhook/nuveinsl`;
		const amount = formatAmount(order.amount);
		const itemName = order.ord_title || order.desc || `Order ${order.trans_id}`;

		const params = [
			['merchant_id', credential.MERCHANT_ID],
			['merchant_site_id', credential.MERCHANT_SITE_ID],
			['version', CASHIER_VERSION],
			['currency', String(order.curr_code || '').toUpperCase()],
			['total_amount', amount],
			['numberofitems', '1'],
			['item_name_1', itemName],
			['item_amount_1', amount],
			['item_quantity_1', '1'],
			['merchant_unique_id', order.trans_id],
			['user_token_id', order.customer_email || order.trans_id],
			['time_stamp', nuveiTimestamp()],
			['notify_url', notifyUrl],
			['success_url', responseUrl],
			['error_url', responseUrl],
			['pending_url', responseUrl],
			['back_url', order.fail_url || responseUrl],
		];

		params.push([
			'checksum',
			buildCashierChecksum(
				credential.SECRET_KEY,
				params.map(([, value]) => value)
			),
		]);
		return params;
	}

	/**
	 * Redirects the customer to the Nuvei Cashier hosted payment page.
	 * @param {string} reqId - Request id for logging.
	 * @param {object} order - The order document (MongoDB).
	 * @param {object} merchantInfo - Merchant details (unused here, kept for signature).
	 * @param {object} credential - Contains { MERCHANT_ID, MERCHANT_SITE_ID, SECRET_KEY, BASE_URL }.
	 * @returns {Promise<object>} { success, render_type, render_data, action_url } or an error render.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		const { MERCHANT_ID, MERCHANT_SITE_ID, SECRET_KEY } = credential || {};
		if (!MERCHANT_ID || !MERCHANT_SITE_ID || !SECRET_KEY) {
			await this.persistCreateOrderFailure(order, 'MISSING_CREDENTIALS', 'Missing required Nuvei credentials');
			return this.createErrorResponse('Nuvei configuration error');
		}

		try {
			const params = this.buildCashierParams(order, credential);
			const query = new URLSearchParams(params).toString();
			const actionUrl = `${resolveBaseUrl(credential)}${credential.CASHIER_PATH || CASHIER_PATH}?${query}`;

			// The Cashier is a stateless redirect: nothing is created server-side
			// until the customer pays, so our own request reference is what links the
			// redirect to the DMN that comes back (`merchant_unique_id`).
			await Order.updateOne({ _id: order._id }, { temp_order_id: order.trans_id });

			return {
				success: true,
				orderCreated: true,
				render_type: viewTypes.REDIRECT,
				render_data: { action_url: actionUrl },
				action_url: actionUrl,
				acquirer_type: `${AcqName.nuvei}_${Type.nonseamless}`,
			};
		} catch (error) {
			console.error('Error in Nuvei createOrder:', error.message);
			await this.persistCreateOrderFailure(order, 'CREATE_ORDER_EXCEPTION', error.message || 'Nuvei checkout failed', {
				source: FAILURE_SOURCES.OUR_END,
			});
			return this.createErrorResponse('Payment processing error');
		}
	}

	/**
	 * Reads the transaction status and reconciles any existing refunds.
	 *
	 * Resolution order for the Nuvei transaction id: the id persisted from a
	 * previous status check or DMN, then the DMN payload itself. With an id and
	 * a reachable lookup endpoint the live status wins; otherwise the DMN values
	 * already on the order are reported, because for a hosted page the DMN is the
	 * authoritative record PayFlow holds.
	 * @param {string} reqId - Request id for logging.
	 * @param {object} order - Should carry acquirer_transaction_id or callbackdata.
	 * @param {object} credential - Contains { MERCHANT_ID, MERCHANT_SITE_ID, SECRET_KEY, BASE_URL }.
	 * @returns {Promise<object>} { success, data }
	 */
	async statusCheck(reqId, order, credential) {
		try {
			const transactionId = this.resolveTransactionId(order);
			const details = transactionId
				? await this.fetchTransactionDetails(reqId, order, credential, transactionId)
				: null;
			const source = details || this.statusFromCallback(order);

			if (!source) {
				return this.statusFailure('STATUS_CHECK_ERROR', 'No Nuvei transaction reference available', order, {
					source: FAILURE_SOURCES.OUR_END,
					code: 'NO_TRANSACTION_REFERENCE',
					message: 'No Nuvei transaction reference available for status check',
					step: FAILURE_STEPS.STATUS_CHECK,
				});
			}

			const status = source.transactionStatus || source.Status || '';
			const resolvedId = source.transactionId || source.TransactionID || transactionId || '';
			if (resolvedId && resolvedId !== order.acquirer_transaction_id) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: resolvedId });
			}

			const success = isSuccessStatus(status);
			const failureDetails = isFailureStatus(status)
				? toStatusFailureFields(classifyNuveiFailure(source, FAILURE_STEPS.AUTHORIZATION))
				: {};

			// Refund reconciliation, identical in intent to the Airwallex NSL client:
			// fetchAndUpdateRefunds writes the refund records and the order, and the
			// returned in-memory array (not a DB re-read) decides what status_code the
			// caller sees, so an idempotent re-poll still reports correctly.
			const refundStatus = await this.resolveRefundStatus(reqId, order, credential);

			return {
				success,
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
	 * Refunds a settled transaction (full or partial) via `refundTransaction.do`.
	 *
	 * Nuvei answers synchronously with APPROVED/DECLINED/ERROR for card refunds,
	 * but the record is still reconciled by `fetchAndUpdateRefunds` on the next
	 * status check so an asynchronous PENDING cannot strand the refund.
	 * @param {string} reqId - Request id for logging.
	 * @param {object} order - Must resolve to a Nuvei transaction id.
	 * @param {object} credential - Contains { MERCHANT_ID, MERCHANT_SITE_ID, SECRET_KEY, BASE_URL }.
	 * @param {number} refundAmount - Refund amount in MINOR units (system convention).
	 * @returns {Promise<object>} { success, status_code, refundid, raw_response } or an error object.
	 */
	async refund(reqId, order, credential, refundAmount) {
		try {
			const relatedTransactionId = this.resolveTransactionId(order);
			if (!relatedTransactionId) {
				throw new Error('No Nuvei transaction reference available for refund');
			}

			const response = await this.postRefund(reqId, order, credential, refundAmount, relatedTransactionId);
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
	 * Posts the refund request. Split out of `refund` so the seamless client can
	 * be read side by side with it and so tests can drive the HTTP layer alone.
	 * @param {string} reqId - Request id for logging.
	 * @param {object} order - The order document.
	 * @param {object} credential - Merchant Nuvei credential.
	 * @param {number} refundAmount - Refund amount in MINOR units.
	 * @param {string} relatedTransactionId - Nuvei id of the transaction being refunded.
	 * @returns {Promise<object>} the axios response
	 */
	async postRefund(reqId, order, credential, refundAmount, relatedTransactionId) {
		const timeStamp = nuveiTimestamp();
		const clientRequestId = `${order.trans_id}_refund_${timeStamp}`;
		const amount = formatAmount(convertRefundAmount(refundAmount, AcqName.nuvei, Type.nonseamless));
		const currency = String(order.curr_code || '').toUpperCase();

		// Documented checksum order for refundTransaction: merchantId,
		// merchantSiteId, clientRequestId, clientUniqueId, amount, currency,
		// relatedTransactionId, authCode, comment, urlDetails, timeStamp, secret.
		// The optional members are sent empty and therefore hash as ''.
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

		return axios.post(apiUrl(credential, 'refundTransaction.do', 'REFUND_URL'), payload, {
			headers: { 'Content-Type': 'application/json' },
			metadata: {
				reqId,
				order,
				orderId: order._id,
				name: AcqName.nuvei,
				type: Type.nonseamless,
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
	}

	/**
	 * Refund status check — reconciles every local refund record for the order
	 * against Nuvei and returns the app-level status the caller should report,
	 * or '' when there is nothing to reconcile.
	 *
	 * Runs when the caller flagged a refund poll (`order.refundCheck`, set by
	 * order/service.js when a refund record exists) or the order is already in a
	 * refund state, mirroring the Airwallex and CCAvenue clients.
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
			// A refund is known to exist but could not be reconciled — keep the
			// current refund status rather than letting the payment status (which
			// Nuvei leaves APPROVED after a refund) overwrite it.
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
			// Refund records and order.amount are both MINOR units.
			const totalRefunded = succeeded.reduce((sum, refund) => sum + Number(refund.amount || 0), 0);
			const totalAmount = Number(succeeded[0]?.total_amount || order.amount || 0);
			return Math.round(totalRefunded) >= Math.round(totalAmount) ? 'REFUNDED' : 'PARTIAL_REFUNDED';
		}
		return '';
	}

	/**
	 * Reconciles local refund records against Nuvei's view of each refund
	 * transaction, in the shape of Razorpay's / Airwallex's `fetchAndUpdateRefunds`.
	 *
	 * Each REFUND_PENDING / REFUND_FAILED record is looked up by its
	 * `acq_refund_id` (the Nuvei refund transactionId) and the resolved status is
	 * written back to the refund record and the order. The status-guarded update
	 * is the idempotency lock: only the poll that actually transitions the record
	 * increments `refunded_amount`, so a racing status check cannot double count.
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
					// Nuvei could not be asked about this refund — leave it pending
					// rather than guessing a terminal state.
					updatedRefunds.push(current);
					continue;
				}

				const rawStatus = String(details.transactionStatus || details.Status || '').toUpperCase();
				const resolved = mapNuveiRefundStatus(rawStatus);
				updatedRefunds.push(await this.applyRefundStatus(order, current, resolved, rawStatus));
			}

			return { success: true, refunds: updatedRefunds };
		} catch (error) {
			console.error('Error in fetchAndUpdateRefunds (Nuvei NSL):', error.message);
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

			// Flip the record first — the status guard is what makes the order
			// increment happen exactly once.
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
	 * Processes an inbound DMN into the normalized webhook shape.
	 *
	 * The DMN is form-encoded and flat (not JSON), so the fields are read off the
	 * body directly. `verified` reports the `advanceResponseChecksum` result;
	 * `success` additionally requires an approved status, matching the Airwallex
	 * client, so an unsigned notification cannot mark an order paid.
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
	 * Builds a status payload from the DMN already persisted on the order. Used
	 * when no live lookup is available — for a hosted page the DMN is the
	 * authoritative record PayFlow holds.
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
	 * Looks a transaction up with Nuvei. Returns null (never throws) when the
	 * lookup is unavailable or errors, so callers can fall back to the DMN.
	 * @param {string} reqId - Request id for logging.
	 * @param {object} order - The order document.
	 * @param {object} credential - Merchant Nuvei credential.
	 * @param {string} transactionId - Nuvei transaction id to look up.
	 * @param {string} [step] - Logging step; defaults to the status-check step.
	 * @returns {Promise<object|null>} the transaction payload, or null
	 */
	async fetchTransactionDetails(reqId, order, credential, transactionId, step) {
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
						type: Type.nonseamless,
						steps: step || Steps.statusCheck,
					},
				}
			);
			const data = response.data || {};
			// A request-level rejection carries no transaction status; treat it as
			// "no answer" so the DMN fallback runs instead of reporting an error.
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
			render_data: { view_name: 'error', action_url: '', form_fields: {}, method: 'GET', errormsg },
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
	 * Persists a createOrder failure_reason. Some createOrder callers do not
	 * persist the flat failure_* fields from the return object.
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

module.exports = { NuveiNonSeamlessClient };
