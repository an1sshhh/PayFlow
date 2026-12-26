const config = require('../../config.js');
const ApiError = require('../../core/ApiError.js');
const { getMerchantSettings } = require('../../database/dbo/merchantDBO.js');
const credentialDBO = require('../../database/dbo/merchantGatewayCredentialDBO.js');
const paymentDBO = require('../../database/dbo/paymentDBO.js');
const refundDBO = require('../../database/dbo/refundDBO.js');
const { isDuplicateKeyError, withTransaction } = require('../../database/index.js');
const Refund = require('../../database/models/refund.js');
const { lockManager, lockKey } = require('../../shared/lock/index.js');
const { queue } = require('../../shared/queue/index.js');
const { recordActivity } = require('../../shared/utils/activity.js');
const { systemContext } = require('../../shared/utils/context.js');
const { canonicalJson, sha256Hex } = require('../../shared/utils/crypto.js');
const { newId } = require('../../shared/utils/ids.js');
const { extraLogger } = require('../../shared/utils/logger.js');
const { formatMinor } = require('../../shared/utils/money.js');
const { parsePagination, parseSort, paginate, dateRangeFilter } = require('../../shared/utils/pagination.js');
const { serialize } = require('../../shared/utils/serialize.js');
const { ok, created, fail, unwrap, page: pageResult } = require('../../shared/utils/serviceResult.js');
const { ActivityActions, ActivityResourceTypes } = require('../../types/activityActions.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');
const { ErrorCodes } = require('../../types/errorCodes.js');
const {
	GatewayErrorCode,
	GatewayOperation,
	GatewayOutcome,
	GatewayTxnStatus,
} = require('../../types/gatewayOutcome.js');
const { JobNames } = require('../../types/jobNames.js');
const { RefundablePaymentStatuses } = require('../../types/paymentStatus.js');
const { RefundStatus } = require('../../types/refundStatus.js');
const { ActorType } = require('../../types/roles.js');
const { StepStatus } = require('../../types/stepStatus.js');
const { GatewayCallbackTypes, WebhookEventTypes } = require('../../types/webhookTypes.js');
const { callGateway } = require('../payment/gatewayCall.js');
// Whole module (not destructured): payment <-> refund <-> webhook services require each other.
const gatewayEvents = require('../payment/gatewayEvents.js');
const { accountReference, callForPayment, resolveForPayment } = require('../payment/merchantAccount.js');
const stateMachine = require('../payment/stateMachine.js');
const statusResolution = require('../payment/statusResolution.js');
const webhookService = require('../webhook/service.js');

/**
 * Refunds (docs/CONTRACT.md 8.4, 13.8, 13.15): full and partial refunds of captured payments.
 *
 * Over-refund protection has three layers, each sufficient on its own for what it guards:
 *   1. the payment lock serializes everything that touches one payment's refunds
 *   2. the RESERVATION is one conditional update (`refunded + pending + amount <= captured`),
 *      so of N simultaneous requests only those that still fit can reserve - with or without the lock
 *   3. reservation, refund document and timeline entry commit in one transaction; so do "processed"
 *      (amounts + ledger + webhook) and "failed" (reservation released + webhook)
 * The gateway call sits between two transactions and is idempotent on the refund id.
 */

const SORT_FIELDS = ['createdAt', 'amount'];

/**
 * The refund poll never gives a refund up as FAILED on its own: a gateway that answers "pending"
 * (Razorpay: still being processed) or does not answer may still pay the refund out, so the refund
 * stays PENDING with its reservation until the gateway reports it processed or failed.
 * The poll runs every pendingPollMs for REFUND_POLL_FAST_ATTEMPTS attempts, then backs off
 * (doubling) to one poll an hour, for about a week in total. A refund still PENDING after the last
 * attempt is left as it is and logged as an error (REFUND_UNRESOLVED); from then on the recurring
 * refund sweep (`refund.sweep_pending`, sweepPendingRefunds) asks the gateway about it every hour,
 * without end, and the gateway's refund.processed / refund.failed callback still finishes it.
 */
const REFUND_POLL_FAST_ATTEMPTS = 20;
const REFUND_POLL_MAX_DELAY_MS = 60 * 60 * 1000;
const REFUND_POLL_SPAN_MS = 7 * 24 * 60 * 60 * 1000;
// The sweep looks at PENDING refunds untouched for this long (and without a live poll job).
const REFUND_SWEEP_AFTER_MS = 60 * 60 * 1000;
const REFUND_SWEEP_BATCH_SIZE = 100;

/**
 * @param {number} attempt 1-based number of the poll that just ran without a final answer
 * @returns {number} milliseconds until the next poll
 */
function refundPollDelayMs(attempt) {
	const fast = Math.max(1, config.payments.pendingPollMs);
	if (attempt <= REFUND_POLL_FAST_ATTEMPTS) return fast;
	const exponent = Math.min(attempt - REFUND_POLL_FAST_ATTEMPTS, 30);
	return Math.min(REFUND_POLL_MAX_DELAY_MS, fast * 2 ** exponent);
}

/** @returns {number} attempts of the refund poll job: enough to keep polling for REFUND_POLL_SPAN_MS */
function refundPollMaxAttempts() {
	let attempts = 1;
	for (let waited = 0; waited < REFUND_POLL_SPAN_MS; attempts++) waited += refundPollDelayMs(attempts);
	return attempts;
}

const lockOptions = () => ({ ttlMs: config.payments.lockTtlMs, waitMs: config.payments.lockWaitMs });

function paymentNotFound(paymentId) {
	return fail(HttpStatus.NOT_FOUND, 'Payment not found', ErrorCodes.NOT_FOUND, { resource: 'Payment', id: paymentId });
}

function refundNotFound(refundId) {
	return fail(HttpStatus.NOT_FOUND, 'Refund not found', ErrorCodes.NOT_FOUND, { resource: 'Refund', id: refundId });
}

function exceedsAvailable(available) {
	return fail(
		HttpStatus.UNPROCESSABLE_ENTITY,
		available > 0
			? `The refund amount exceeds what can still be refunded (${available})`
			: 'Nothing is left to refund on this payment',
		ErrorCodes.REFUND_AMOUNT_EXCEEDS_AVAILABLE,
		{ available }
	);
}

/** What makes a repeated refund request the same one (Refund.requestHash). */
function refundRequestHash(input) {
	return sha256Hex(
		canonicalJson({
			amount: input.amount ?? null,
			reason: input.reason || null,
			merchantRefundId: input.merchantRefundId || null,
		})
	);
}

/**
 * The answer to a refund request that was made before: the refund its Idempotency-Key created (a
 * replay), or a failure when the key belongs to another request or the merchant already used the
 * merchantRefundId.
 * @returns {Promise<object|null>} lean refund or failed ServiceResult; null for a new request
 */
async function findRepeatedRefund(payment, input, requestHash, ctx) {
	const replayed = await refundDBO.findRefundByIdempotencyKey(payment._id, ctx.idempotencyKey);
	if (replayed) {
		const { requestHash: storedHash, ...refund } = replayed;
		if (!storedHash || storedHash === requestHash) return refund;
		return fail(
			HttpStatus.UNPROCESSABLE_ENTITY,
			'The Idempotency-Key was already used for a different refund of this payment. Use a new key for a new request.',
			ErrorCodes.IDEMPOTENCY_KEY_REUSED,
			{ refundId: refund._id }
		);
	}
	const taken = await refundDBO.findRefundByMerchantRefundId(payment.merchantId, input.merchantRefundId);
	if (!taken) return null;
	return fail(
		HttpStatus.CONFLICT,
		'A refund with this merchantRefundId already exists',
		ErrorCodes.DUPLICATE_MERCHANT_REFUND_ID,
		{ merchantRefundId: taken.merchantRefundId, refundId: taken._id, paymentId: taken.paymentId }
	);
}

const refundPollDedupeKey = (refundId) => `${JobNames.REFUND_POLL_STATUS}:${refundId}`;

/** Enqueues (once per refund) the job that finishes a refund whose outcome is not known yet. */
async function enqueueRefundPoll(refundId, options = {}) {
	return queue.enqueue(
		JobNames.REFUND_POLL_STATUS,
		{ refundId },
		{
			delayMs: config.payments.pendingPollMs,
			dedupeKey: refundPollDedupeKey(refundId),
			maxAttempts: refundPollMaxAttempts(),
			session: options.session,
		}
	);
}

function refundWebhookData(refund, payment) {
	return { refund: serialize(refund), payment: serialize(payment) };
}

/**
 * PENDING -> PROCESSED: the refund, the payment's amounts and status, the ledger posting, the
 * timeline entry and the merchant webhook in ONE transaction. The caller holds the payment lock.
 * @returns {Promise<{ refund: object, payment: object }|null>} null when the refund was not PENDING any more
 */
async function completeRefund(refund, details, ctx) {
	return withTransaction(async (session) => {
		const updatedRefund = await refundDBO.transitionRefund(
			refund._id,
			{
				to: RefundStatus.PROCESSED,
				set: { gatewayRefundRef: details.gatewayRefundRef ?? refund.gatewayRefundRef ?? null, processedAt: new Date() },
			},
			{ session }
		);
		if (!updatedRefund) return null;

		const payment = await paymentDBO.findPaymentById(refund.paymentId, { session });
		const updatedPayment = await stateMachine.transition(
			payment,
			{
				refund: { op: stateMachine.RefundOperation.APPLY, amount: refund.amount, refundId: refund._id },
				event: {
					type: StepStatus.REFUND_PROCESSED,
					gatewayCode: refund.gatewayCode,
					refundId: refund._id,
					message: `Refund of ${formatMinor(refund.amount, refund.currency)} processed`,
					data: { amount: refund.amount, gatewayRefundRef: updatedRefund.gatewayRefundRef },
				},
				webhook: {
					type: WebhookEventTypes.REFUND_PROCESSED,
					refundId: refund._id,
					data: (updated) => refundWebhookData(updatedRefund, updated),
				},
			},
			ctx,
			{ session }
		);
		if (!updatedPayment) {
			// The reservation this refund stands on is gone: refuse to book it (aborts the transaction).
			throw new Error(`Refund ${refund._id}: no reservation of ${refund.amount} on payment ${refund.paymentId}`);
		}
		return { refund: updatedRefund, payment: updatedPayment };
	});
}

/**
 * PENDING -> FAILED: the refund, the release of its reservation, the timeline entry and the
 * merchant webhook in one transaction. The caller holds the payment lock.
 * @param {string|null} [gatewayRefundRef] the gateway's refund id, when its answer names one
 * @returns {Promise<{ refund: object, payment: object }|null>} null when the refund was not PENDING any more
 */
async function rejectRefund(refund, error, ctx, gatewayRefundRef) {
	const failure = {
		code: error?.code ?? GatewayErrorCode.GATEWAY_ERROR,
		message: error?.message ?? 'The refund failed',
		retryable: Boolean(error?.retryable),
	};
	return withTransaction(async (session) => {
		const updatedRefund = await refundDBO.transitionRefund(
			refund._id,
			{
				to: RefundStatus.FAILED,
				set: { gatewayRefundRef: gatewayRefundRef ?? refund.gatewayRefundRef ?? null, failure, failedAt: new Date() },
			},
			{ session }
		);
		if (!updatedRefund) return null;

		const payment = await paymentDBO.findPaymentById(refund.paymentId, { session });
		const updatedPayment = await stateMachine.transition(
			payment,
			{
				refund: { op: stateMachine.RefundOperation.RELEASE, amount: refund.amount, refundId: refund._id },
				event: {
					type: StepStatus.REFUND_FAILED,
					gatewayCode: refund.gatewayCode,
					refundId: refund._id,
					message: `Refund of ${formatMinor(refund.amount, refund.currency)} failed: ${failure.message}`,
					data: { amount: refund.amount, errorCode: failure.code },
				},
				webhook: {
					type: WebhookEventTypes.REFUND_FAILED,
					refundId: refund._id,
					data: (updated) => refundWebhookData(updatedRefund, updated),
				},
			},
			ctx,
			{ session }
		);
		if (!updatedPayment) {
			throw new Error(`Refund ${refund._id}: no reservation of ${refund.amount} on payment ${refund.paymentId}`);
		}
		return { refund: updatedRefund, payment: updatedPayment };
	});
}

/** Stores the gateway's refund id on a PENDING refund once an answer names it. */
async function rememberGatewayRefundRef(refund, result, options = {}) {
	if (!result.gatewayRefundRef || result.gatewayRefundRef === refund.gatewayRefundRef) return refund;
	const set = { gatewayRefundRef: result.gatewayRefundRef };
	return (await refundDBO.updatePendingRefund(refund._id, set, options)) ?? refund;
}

/**
 * The gateway has no final answer yet: the refund stays PENDING with its reservation, the
 * merchant is told once (`refund.pending`) and the poll job takes over.
 */
async function keepRefundPending(refund, result) {
	return withTransaction(async (session) => {
		const current = await rememberGatewayRefundRef(refund, result, { session });
		const payment = await paymentDBO.findPaymentById(refund.paymentId, { session });
		unwrap(
			await webhookService.dispatchEvent(
				{
					merchantId: refund.merchantId,
					type: WebhookEventTypes.REFUND_PENDING,
					data: refundWebhookData(current, payment),
					paymentId: refund.paymentId,
					refundId: refund._id,
				},
				{ session }
			)
		);
		await enqueueRefundPoll(refund._id, { session });
		return current;
	});
}

/**
 * Sends (or repeats) a refund with the merchant's own credentials: the resolution made for it
 * (createRefund), or the merchant's CURRENT account (a repeat from the poll; an account change
 * against `refund.acquirerAccount` is noted on the payment's timeline).
 */
async function sendRefundToGateway(refund, ctx, resolved) {
	const invoke = (client) =>
		client.refund(ctx.requestId, {
			paymentId: refund.paymentId,
			refundId: refund._id,
			merchantId: refund.merchantId,
			gatewayRef: refund.gatewayRef,
			amount: refund.amount,
			currency: refund.currency,
			reason: refund.reason,
			simulate: refund.simulate,
		});
	if (resolved) {
		return callGateway(refund.gatewayCode, GatewayOperation.REFUND, ctx.requestId, invoke, {
			merchantId: refund.merchantId,
			paymentId: refund.paymentId,
			refundId: refund._id,
			resolved,
		});
	}
	return callForRefund(refund, GatewayOperation.REFUND, ctx, invoke);
}

/** @private the refund's payment (whose timeline gets an account change) */
async function paymentOfRefund(refund) {
	const payment = (await paymentDBO.findPaymentById(refund.paymentId)) ?? { _id: refund.paymentId };
	return { ...payment, merchantId: refund.merchantId };
}

/** @private the gateway and account a follow-up call about a refund belongs to (merchantAccount.js) */
const refundAccount = (refund) => ({
	gatewayCode: refund.gatewayCode,
	expected: refund.acquirerAccount ?? null,
	refundId: refund._id,
});

/** @private callForPayment() about a refund: the refund's gateway and account, on its payment's timeline */
async function callForRefund(refund, operation, ctx, invoke) {
	return callForPayment(await paymentOfRefund(refund), operation, ctx, invoke, refundAccount(refund));
}

/**
 * true when a FAILED answer of a refund call is the gateway's decision: the refund is reported
 * failed (`gatewayStatus` FAILED) or refused for a reason that a repeat would not change
 * (`retryable: false`: invalid state, more than captured, a validation error). A retryable failure
 * (outage, 5xx, rate limit, client error) does not prove the gateway did NOT pay the refund out,
 * so it never releases the reservation: the refund stays PENDING and the poll finds out.
 */
function isFinalRefundFailure(result) {
	return (
		result.outcome === GatewayOutcome.FAILED && (result.gatewayStatus === GatewayTxnStatus.FAILED || !result.retryable)
	);
}

const isNotFound = (result) =>
	result.outcome === GatewayOutcome.FAILED && result.error?.code === GatewayErrorCode.TRANSACTION_NOT_FOUND;

/** @private logs an answer that does not say what happened to the refund, and turns it into "unknown" */
function undecided(refund, result, message, ctx) {
	extraLogger(
		ctx.requestId,
		refund,
		{
			message: `${message}; left PENDING with its reservation`,
			gatewayCode: refund.gatewayCode,
			gatewayRefundRef: refund.gatewayRefundRef ?? result.gatewayRefundRef ?? null,
			errorCode: result.error?.code ?? null,
		},
		StepStatus.REFUND_UNRESOLVED,
		'warn'
	);
	return { ...result, outcome: GatewayOutcome.TIMEOUT };
}

/**
 * Repeats a refund call the gateway knows nothing about (idempotent on the refund id). The merchant
 * may have changed its account since the refund was first sent, and the account asked now cannot know
 * what the other one did: its refusal ("no such payment", or any refusal that is not a failed refund)
 * never fails the refund, which would release the reservation of money that may have been paid out.
 */
async function resendRefund(refund, ctx) {
	const resolved = await resolveForPayment(await paymentOfRefund(refund), ctx, refundAccount(refund)).catch(
		() => undefined
	);
	const result = await sendRefundToGateway(refund, ctx, resolved);
	if (!isFinalRefundFailure(result)) return result;

	if (isNotFound(result)) return undecided(refund, result, 'the gateway does not know the refunded payment', ctx);
	const sentWith = refund.acquirerAccount?.fingerprint;
	const otherAccount = Boolean(sentWith) && resolved?.account?.fingerprint !== sentWith;
	if (otherAccount && result.gatewayStatus !== GatewayTxnStatus.FAILED) {
		return undecided(refund, result, 'refused by another acquirer account than the refund was sent with', ctx);
	}
	return result;
}

/**
 * Applies the answer of the gateway's refund call (or of a repeated one) to a PENDING refund.
 * @returns {Promise<object>} the refund as it is afterwards
 */
async function applyRefundResult(reserved, answer, ctx, options = {}) {
	// The gateway's status mapping may select another outcome path (docs/CONTRACT.md 8.6).
	const { result, refund } = await statusResolution.resolveRefundResult(reserved, answer, ctx, {
		finalFailure: isFinalRefundFailure(answer),
	});
	if (result.outcome === GatewayOutcome.SUCCESS) {
		const done = await completeRefund(refund, { gatewayRefundRef: result.gatewayRefundRef }, ctx);
		if (done) extraLogger(ctx.requestId, done.refund, { gatewayCode: refund.gatewayCode }, StepStatus.REFUND_PROCESSED);
	} else if (isFinalRefundFailure(result)) {
		const done = await rejectRefund(
			refund,
			{ ...result.error, retryable: result.retryable },
			ctx,
			result.gatewayRefundRef
		);
		if (done) {
			extraLogger(
				ctx.requestId,
				done.refund,
				{ gatewayCode: refund.gatewayCode, errorCode: result.error?.code ?? null },
				StepStatus.REFUND_FAILED,
				'warn'
			);
		}
	} else {
		if (result.outcome === GatewayOutcome.FAILED) {
			extraLogger(
				ctx.requestId,
				refund,
				{
					message: 'refund call failed without a decision from the gateway; kept PENDING until it is known',
					gatewayCode: refund.gatewayCode,
					errorCode: result.error?.code ?? null,
				},
				StepStatus.GATEWAY_RESPONSE,
				'warn'
			);
		}
		if (options.alreadyAnnounced) await rememberGatewayRefundRef(refund, result);
		else await keepRefundPending(refund, result);
	}
	return refundDBO.findRefundById(refund._id);
}

/**
 * Refunds a captured payment, fully or partially (docs/CONTRACT.md 8.4). Used by
 * `POST /api/v1/payments/:paymentId/refunds` and `POST /core/payments/:paymentId/refunds`.
 *
 * A refund the gateway rejects is NOT a failure of this function: the result is `201` with the
 * refund in status FAILED. With an Idempotency-Key the same refund is returned for a repeated
 * request, however the first one ended. A `merchantRefundId` is accepted once per merchant.
 *
 * @param {string|null} merchantId the caller's merchant scope (null: admin without a merchant)
 * @param {{ paymentId: string, amount?: number, reason?: string|null, merchantRefundId?: string|null,
 *          metadata?: object, simulate?: object|null }} input
 *        amount defaults to everything that can still be refunded
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<{ success: boolean, statusCode: number, message: string, data: object|null }>}
 *          201 -> Refund (PROCESSED | PENDING | FAILED); fails with 404 NOT_FOUND,
 *          409 REFUND_NOT_ALLOWED (status, MERCHANT_REFUND_DISABLED, ACQUIRER_REFUND_DISABLED),
 *          409 DUPLICATE_MERCHANT_REFUND_ID, 422 REFUND_AMOUNT_EXCEEDS_AVAILABLE,
 *          422 IDEMPOTENCY_KEY_REUSED
 * @throws {ApiError} 409 RESOURCE_LOCKED when the payment is busy
 */
async function createRefund(merchantId, input, ctx) {
	const { paymentId } = input;
	const visible = await paymentDBO.findPaymentById(paymentId, { merchantId });
	if (!visible) return paymentNotFound(paymentId);

	const refund = await lockManager.withLock(
		lockKey.payment(paymentId),
		async () => {
			const payment = await paymentDBO.findPaymentById(paymentId);
			if (!payment) return paymentNotFound(paymentId);

			const requestHash = refundRequestHash(input);
			const earlier = await findRepeatedRefund(payment, input, requestHash, ctx);
			if (earlier) return earlier;

			if (!RefundablePaymentStatuses.includes(payment.status)) {
				return fail(
					HttpStatus.CONFLICT,
					`Only a captured payment can be refunded (status is ${payment.status})`,
					ErrorCodes.REFUND_NOT_ALLOWED,
					{ status: payment.status }
				);
			}
			// The merchant may forbid every refund (allowRefund is false).
			const settings = await getMerchantSettings(payment.merchantId);
			if (settings.permissions.allowRefund === false) {
				return fail(HttpStatus.CONFLICT, 'Refunds are turned off for this merchant', ErrorCodes.REFUND_NOT_ALLOWED, {
					reason: 'MERCHANT_REFUND_DISABLED',
				});
			}
			// The merchant's acquirer entry for the payment's gateway may forbid refunds (Allow
			// Refund off).
			const acquirer = await credentialDBO.findOne(payment.merchantId, payment.gatewayCode);
			if (acquirer?.allowRefund === false) {
				return fail(
					HttpStatus.CONFLICT,
					`Refunds are turned off for this merchant's ${payment.gatewayCode} acquirer`,
					ErrorCodes.REFUND_NOT_ALLOWED,
					{ gatewayCode: payment.gatewayCode, reason: 'ACQUIRER_REFUND_DISABLED' }
				);
			}
			// The refund goes out with the merchant's own account. Without usable credentials (entry
			// removed, disabled, unverified) nothing is reserved and nothing is sent.
			const resolved = await resolveForPayment(payment, ctx);
			if (!resolved.ok) {
				return fail(HttpStatus.SERVICE_UNAVAILABLE, resolved.message, ErrorCodes.GATEWAY_UNAVAILABLE, {
					gatewayCode: payment.gatewayCode,
					reason: resolved.reason,
				});
			}
			const available = paymentDBO.refundableAmount(payment);
			const amount = input.amount ?? available;
			if (available === 0 || amount > available) return exceedsAvailable(available);

			const refundId = newId('refund');
			const reserve = async (session) => {
				const updatedPayment = await stateMachine.transition(
					payment,
					{
						refund: { op: stateMachine.RefundOperation.RESERVE, amount, refundId },
						event: {
							type: StepStatus.REFUND_CREATED,
							gatewayCode: payment.gatewayCode,
							refundId,
							message: `Refund of ${formatMinor(amount, payment.currency)} requested`,
							data: { amount, reason: input.reason || null },
						},
						within: async (innerSession) => {
							await refundDBO.createRefund(
								{
									_id: refundId,
									paymentId,
									merchantId: payment.merchantId,
									gatewayCode: payment.gatewayCode,
									gatewayRef: payment.gatewayRef,
									amount,
									currency: payment.currency,
									status: RefundStatus.PENDING,
									reason: input.reason || null,
									metadata: input.metadata ?? {},
									merchantRefundId: input.merchantRefundId || null,
									idempotencyKey: ctx.idempotencyKey ?? null,
									requestHash,
									acquirerAccount: accountReference(resolved.account),
									createdBy: stateMachine.actorOf(ctx),
									simulate: config.simulator.allowHints ? (input.simulate ?? null) : null,
								},
								{ session: innerSession }
							);
							// Enqueued with the reservation: if this process stops before the gateway
							// answered, the poll job still finishes the refund (or releases the reservation).
							await enqueueRefundPoll(refundId, { session: innerSession });
						},
					},
					ctx,
					{ session }
				);
				if (!updatedPayment) return null;
				return refundDBO.findRefundById(refundId, { session });
			};
			let reserved;
			try {
				reserved = await withTransaction(reserve);
			} catch (error) {
				// The lock is per payment: of two payments refunded at once with the same merchantRefundId
				// the unique index lets one through, the other reserved nothing.
				const repeated = isDuplicateKeyError(error) ? await findRepeatedRefund(payment, input, requestHash, ctx) : null;
				if (!repeated) throw error;
				return repeated;
			}
			if (!reserved) {
				const current = await paymentDBO.findPaymentById(paymentId);
				return exceedsAvailable(current ? paymentDBO.refundableAmount(current) : 0);
			}
			extraLogger(ctx.requestId, reserved, { gatewayCode: reserved.gatewayCode }, StepStatus.REFUND_CREATED);

			const result = await sendRefundToGateway(reserved, ctx, resolved);
			return applyRefundResult(reserved, result, ctx);
		},
		lockOptions()
	);

	if (refund.success === false) return refund;

	if (ctx?.actor?.type === ActorType.USER) {
		await recordActivity({
			ctx,
			action: ActivityActions.REFUND_CREATED,
			resourceType: ActivityResourceTypes.REFUND,
			resourceId: refund._id,
			merchantId: refund.merchantId,
			description: `Refund of ${formatMinor(refund.amount, refund.currency)} for payment ${paymentId} (${refund.status})`,
			metadata: { paymentId, amount: refund.amount, currency: refund.currency, status: refund.status },
		});
	}
	const messages = {
		[RefundStatus.PROCESSED]: 'Refund processed',
		[RefundStatus.PENDING]: 'Refund pending',
		[RefundStatus.FAILED]: 'Refund failed',
	};
	return created(refund, messages[refund.status] ?? 'Refund created');
}

/** @returns {boolean} true when a final refund is reported with the opposite final outcome */
function contradictsFinalState(refund, event) {
	return (
		(refund.status === RefundStatus.FAILED && event.type === GatewayCallbackTypes.REFUND_PROCESSED) ||
		(refund.status === RefundStatus.PROCESSED && event.type === GatewayCallbackTypes.REFUND_FAILED)
	);
}

/**
 * Applies a normalized gateway event of type `refund.*` to its refund (docs/CONTRACT.md 8.5):
 * PENDING -> PROCESSED (payment amounts, ledger posting, webhook) or PENDING -> FAILED
 * (reservation released, webhook), in one transaction under the payment lock.
 *
 * Called by webhook/service.js (inbound gateway callbacks) and by this module's own poll job.
 * Must be idempotent. A precondition that is not met is NOT a failure: the result is a success
 * with `data.applied = false` and `data.reason`. An outcome that contradicts a final refund
 * (processed reported for a FAILED refund, failed for a PROCESSED one) is not applied either: it
 * is logged as an error and answered with reason GATEWAY_CONFLICT (stored on the inbound event).
 *
 * @param {import('../payment/gateways/IGatewayClient').NormalizedGatewayEvent} event type
 *        refund.processed | refund.failed
 * @param {import('../../shared/utils/context').RequestContext} [ctx]
 * @returns {Promise<{ success: true, statusCode: 200, message: string,
 *           data: import('../payment/service').GatewayEventResult }>}
 */
async function applyGatewayEvent(event, ctx) {
	const describe = (result) =>
		ok(result, result.applied ? 'Gateway event applied' : `Gateway event not applied: ${result.reason}`);

	const supported = [GatewayCallbackTypes.REFUND_PROCESSED, GatewayCallbackTypes.REFUND_FAILED];
	if (!event || !supported.includes(event.type))
		return describe(gatewayEvents.notApplied(gatewayEvents.EventReason.UNSUPPORTED_EVENT));

	const found = event.refundId
		? await refundDBO.findRefundById(event.refundId)
		: await refundDBO.findRefundByGatewayRefundRef(event.gatewayCode, event.gatewayRefundRef);
	if (!found) return describe(gatewayEvents.notApplied(gatewayEvents.EventReason.REFUND_NOT_FOUND));

	const ids = { paymentId: found.paymentId, refundId: found._id };
	if (event.gatewayCode !== found.gatewayCode || (event.gatewayRef && event.gatewayRef !== found.gatewayRef)) {
		return describe(gatewayEvents.notApplied(gatewayEvents.EventReason.GATEWAY_MISMATCH, ids));
	}

	const base = ctx ?? systemContext('', 'gateway');
	const gatewayCtx = { ...base, actor: { type: ActorType.GATEWAY, id: String(event.gatewayCode) } };

	const result = await lockManager.withLock(
		lockKey.payment(found.paymentId),
		async () => {
			const refund = await refundDBO.findRefundById(found._id);
			if (refund && refund.status !== RefundStatus.PENDING && contradictsFinalState(refund, event)) {
				// The gateway reports the opposite of what PayFlow booked (e.g. a refund an earlier
				// version failed on a poll timeout was processed after all): never ignore that silently.
				extraLogger(
					gatewayCtx.requestId,
					refund,
					{
						message: 'gateway reports a refund outcome that contradicts the final PayFlow status; manual review needed',
						eventType: event.type,
						eventId: event.eventId ?? null,
						gatewayRefundRef: event.gatewayRefundRef ?? refund.gatewayRefundRef ?? null,
						failureCode: refund.failure?.code ?? null,
					},
					StepStatus.REFUND_GATEWAY_CONFLICT,
					'error'
				);
				return gatewayEvents.notApplied(gatewayEvents.EventReason.GATEWAY_CONFLICT, ids);
			}
			if (!refund || refund.status !== RefundStatus.PENDING)
				return gatewayEvents.notApplied(gatewayEvents.EventReason.ALREADY_FINAL, ids);
			// The gateway's status mapping may select the other outcome, or keep the refund PENDING.
			const mapped = await statusResolution.resolveRefundEvent(refund, event, gatewayCtx);
			if (!mapped) return gatewayEvents.notApplied(gatewayEvents.EventReason.KEPT_BY_STATUS_MAPPING, ids);
			const done =
				mapped.type === GatewayCallbackTypes.REFUND_PROCESSED
					? await completeRefund(refund, { gatewayRefundRef: mapped.gatewayRefundRef }, gatewayCtx)
					: await rejectRefund(refund, { ...mapped.error, retryable: false }, gatewayCtx, mapped.gatewayRefundRef);
			if (!done) return gatewayEvents.notApplied(gatewayEvents.EventReason.ALREADY_FINAL, ids);
			extraLogger(
				gatewayCtx.requestId,
				done.refund,
				{ eventType: mapped.type, eventId: event.eventId ?? null },
				mapped.type === GatewayCallbackTypes.REFUND_PROCESSED ? StepStatus.REFUND_PROCESSED : StepStatus.REFUND_FAILED
			);
			return gatewayEvents.applied(ids);
		},
		lockOptions()
	);
	return describe(result);
}

/**
 * Body of the `refund.poll_status` job: finishes a refund that is still PENDING.
 *
 *   gateway processed it / rejected it       -> PROCESSED / FAILED
 *   gateway never received the refund call   -> the call is repeated with the same refund id. Not when
 *                                               the gateway's refund id is known (it did receive it);
 *                                               a repeat another account refuses decides nothing
 *                                               (resendRefund)
 *   gateway has no answer yet / pending      -> `resolved: false` (the job runs again later). The
 *                                               refund is never FAILED for want of an answer: on
 *                                               the job's last attempt it stays PENDING with its
 *                                               reservation (REFUND_UNRESOLVED) and the refund
 *                                               sweep keeps asking (sweepPendingRefunds)
 *
 * Also the body of each refund the sweep asks about.
 *
 * @param {string} refundId
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @param {{ isLastAttempt?: boolean }} [options]
 * @returns {Promise<{ success: true, statusCode: 200, message: string,
 *           data: { resolved: boolean, status: string|null } }>}
 * @throws {ApiError} 409 RESOURCE_LOCKED while the payment is busy (the job retries)
 */
async function pollRefundStatus(refundId, ctx, options = {}) {
	const found = await refundDBO.findRefundById(refundId);
	if (!found || found.status !== RefundStatus.PENDING) {
		return ok({ resolved: true, status: found?.status ?? null }, 'Refund is final');
	}

	const outcome = await lockManager.withLock(
		lockKey.payment(found.paymentId),
		async () => {
			const refund = await refundDBO.findRefundById(refundId);
			if (!refund || refund.status !== RefundStatus.PENDING) {
				return { resolved: true, status: refund?.status ?? null };
			}

			let result = await callForRefund(refund, GatewayOperation.FETCH_REFUND_STATUS, ctx, (client) =>
				client.fetchRefundStatus(ctx.requestId, {
					...(refund.gatewayRefundRef ? { gatewayRefundRef: refund.gatewayRefundRef } : {}),
					refundId: refund._id,
					gatewayRef: refund.gatewayRef,
					paymentId: refund.paymentId,
				})
			);
			if (isNotFound(result) && (refund.gatewayRefundRef || result.gatewayRefundRef)) {
				// The gateway gave this refund an id, so it did receive it: the account asked now is another one.
				result = undecided(refund, result, 'the gateway no longer finds a refund it had accepted', ctx);
			} else if (isNotFound(result)) {
				// The original call never reached the gateway: send it again (idempotent on the refund id).
				result = await resendRefund(refund, ctx);
			} else if (result.outcome === GatewayOutcome.FAILED && result.gatewayStatus !== GatewayTxnStatus.FAILED) {
				// The status call itself failed: that says nothing about the refund.
				result = { ...result, outcome: GatewayOutcome.TIMEOUT };
			}

			const current = await applyRefundResult(refund, result, ctx, { alreadyAnnounced: true });
			if (current.status === RefundStatus.PENDING && options.isLastAttempt) {
				// Releasing the reservation now could refund the same money twice if the gateway pays
				// this refund out later: it stays PENDING until the gateway says what happened.
				reportUnresolvedRefund(current, ctx, 'refund is still pending at the gateway after the last poll', {
					gatewayOutcome: result.outcome,
				});
			}
			return { resolved: current.status !== RefundStatus.PENDING, status: current.status };
		},
		lockOptions()
	);
	return ok(outcome, outcome.resolved ? `Refund is ${outcome.status}` : 'Refund is still pending');
}

/**
 * Logs a refund the poll job leaves PENDING (error REFUND_UNRESOLVED): from now on only the refund
 * sweep and the gateway's callback finish it.
 * @param {object} refund lean refund
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @param {string} reason
 * @param {object} [extra]
 */
function reportUnresolvedRefund(refund, ctx, reason, extra = {}) {
	extraLogger(
		ctx.requestId,
		refund,
		{
			message: `${reason}; left PENDING with its reservation, the refund sweep asks the gateway every hour`,
			gatewayCode: refund.gatewayCode,
			gatewayRefundRef: refund.gatewayRefundRef ?? null,
			...extra,
		},
		StepStatus.REFUND_UNRESOLVED,
		'error'
	);
}

/**
 * Called by the poll job when its last attempt could not run (the payment lock was busy).
 * @param {string} refundId
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @param {string} reason
 */
async function reportUnresolvedRefundById(refundId, ctx, reason) {
	const refund = await refundDBO.findRefundById(refundId);
	if (refund?.status === RefundStatus.PENDING) reportUnresolvedRefund(refund, ctx, reason);
}

/**
 * Body of `refund.sweep_pending` (recurring, hourly): the safety net behind `refund.poll_status`,
 * which ends after about a week (its DEAD document is purged later). PENDING refunds untouched for
 * REFUND_SWEEP_AFTER_MS, least recently looked at first, REFUND_SWEEP_BATCH_SIZE per run:
 *   - a live (queued / active) poll job -> left to that job
 *   - otherwise asked exactly like the poll job does (pollRefundStatus): processed / failed at the
 *     gateway -> PROCESSED / FAILED; never sent -> sent again; still unknown -> stays PENDING
 *     (warning REFUND_UNRESOLVED) and is asked again on a later run, without end
 * A payment busy right now is left for the next run; one refund that cannot be handled never stops
 * the sweep. Every refund looked at is stamped (`updatedAt`) so the next run moves on.
 *
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<{ examined: number, resolved: number, stillPending: number, skipped: number, errors: number }>}
 */
async function sweepPendingRefunds(ctx) {
	const summary = { examined: 0, resolved: 0, stillPending: 0, skipped: 0, errors: 0 };
	const due = await refundDBO.listStalePendingRefunds(REFUND_SWEEP_AFTER_MS, REFUND_SWEEP_BATCH_SIZE);

	for (const { _id: refundId } of due) {
		summary.examined++;
		try {
			if (await queue.hasLiveJob(refundPollDedupeKey(refundId))) {
				summary.skipped++;
			} else {
				const { data } = await pollRefundStatus(refundId, ctx);
				if (data.resolved) {
					summary.resolved++;
				} else {
					summary.stillPending++;
					const refund = await refundDBO.findRefundById(refundId);
					extraLogger(
						ctx.requestId,
						refund ?? { refundId },
						{
							message: 'refund is still pending at the gateway; the sweep asks again on its next run',
							gatewayCode: refund?.gatewayCode ?? null,
							gatewayRefundRef: refund?.gatewayRefundRef ?? null,
						},
						StepStatus.REFUND_UNRESOLVED,
						'warn'
					);
				}
			}
		} catch (error) {
			if (ApiError.isApiError(error) && error.code === ErrorCodes.RESOURCE_LOCKED) {
				summary.skipped++;
			} else {
				summary.errors++;
				extraLogger(
					ctx.requestId,
					{ refundId },
					{ sweep: 'REFUND_PENDING', error },
					StepStatus.UNHANDLED_ERROR,
					'error'
				);
			}
		}
		await refundDBO.touchPendingRefund(refundId);
	}
	return summary;
}

/**
 * Lists refunds of the caller's scope (docs/CONTRACT.md 13.15), newest first by default.
 * Filters: status[], paymentId, merchantRefundId (exact), from / to.
 *
 * @param {object} query validated query (src/schema/refund.js)
 * @param {import('../../shared/utils/context').RequestContext} ctx ctx.merchantId null = all merchants (admin)
 * @returns {Promise<object>} page of Refund; fails with 400 VALIDATION_ERROR for an unknown sort field
 */
async function listRefunds(query, ctx) {
	const { page, limit } = parsePagination(query);
	const { sort } = parseSort(query.sort, SORT_FIELDS);
	if (!sort) {
		const message = `sort must be one of: ${SORT_FIELDS.join(', ')} (prefix with - for descending)`;
		return fail(HttpStatus.BAD_REQUEST, message, ErrorCodes.VALIDATION_ERROR, {
			issues: [{ path: 'sort', message }],
		});
	}

	const filter = {
		...(ctx.merchantId ? { merchantId: ctx.merchantId } : {}),
		...dateRangeFilter(query.from, query.to),
	};
	if (query.status?.length) filter.status = { $in: query.status };
	if (query.paymentId) filter.paymentId = query.paymentId;
	if (query.merchantRefundId) filter.merchantRefundId = query.merchantRefundId;

	const { items, pagination } = await paginate(Refund, filter, { page, limit, sort });
	return pageResult(items, pagination);
}

/**
 * @param {string} refundId
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} 200 -> Refund; 404 NOT_FOUND (also for another merchant's refund)
 */
async function getRefund(refundId, ctx) {
	const refund = await refundDBO.findRefundById(refundId, { merchantId: ctx.merchantId });
	if (!refund) return refundNotFound(refundId);
	return ok(refund);
}

/**
 * @param {string} paymentId
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} 200 -> Refund[] of the payment, newest first (not paginated); 404 NOT_FOUND
 */
async function listPaymentRefunds(paymentId, ctx) {
	const payment = await paymentDBO.findPaymentById(paymentId, { merchantId: ctx.merchantId });
	if (!payment) return paymentNotFound(paymentId);
	return ok(await refundDBO.listRefundsOfPayment(paymentId));
}

Object.assign(module.exports, {
	refundPollDelayMs,
	refundPollMaxAttempts,
	createRefund,
	applyGatewayEvent,
	pollRefundStatus,
	reportUnresolvedRefundById,
	sweepPendingRefunds,
	listRefunds,
	getRefund,
	listPaymentRefunds,
});
