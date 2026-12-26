const { GatewayFactory } = require('./gateways/GatewayFactory.js');
const ApiError = require('../../core/ApiError.js');
const paymentDBO = require('../../database/dbo/paymentDBO.js');
const { withTransaction } = require('../../database/index.js');
const { queue } = require('../../shared/queue/index.js');
const { calcFee } = require('../../shared/utils/money.js');
const { serialize } = require('../../shared/utils/serialize.js');
const { unwrap } = require('../../shared/utils/serviceResult.js');
const { ErrorCodes } = require('../../types/errorCodes.js');
const { JobNames } = require('../../types/jobNames.js');
const { PaymentStatus, canTransition } = require('../../types/paymentStatus.js');
const { ActorType } = require('../../types/roles.js');
const ledgerService = require('../ledger/service.js');
const webhookService = require('../webhook/service.js');

/**
 * The payment state machine. `transition()` is the ONLY function that changes the status or the
 * money fields of a payment once it exists. One call = one MongoDB transaction containing:
 *
 *   1. the guarded update of the payment (expected status + expected version -> optimistic
 *      concurrency; a miss changes nothing and returns null)
 *   2. the timeline entry (PaymentEvent)
 *   3. the ledger posting, when money moves (capture, processed refund)
 *   4. the caller's related writes (`change.within`: attempt, refund, jobs)
 *   5. the merchant webhook: deliveries and their jobs are stored in the same transaction
 *      (transactional outbox) and sent after the commit
 *
 * so a payment can never be CAPTURED without its ledger entry, and a merchant is never told about
 * a state change that did not commit.
 */

const RefundOperation = Object.freeze({ RESERVE: 'RESERVE', APPLY: 'APPLY', RELEASE: 'RELEASE' });

// Queue priority of `payment.poll_status` jobs: after every other job (0), so that many open
// checkouts never hold back captures, reversals and webhooks. The queue keeps a share of its claims
// for overdue ones, so a backlog of the others does not stop them either.
const STATUS_POLL_PRIORITY = 10;

/** @returns {boolean} true when the payment's acquirer may still charge it after PayFlow closed it */
function canChargeAfterClose(payment) {
	if (!payment.gatewayCode || !payment.gatewayRef || !GatewayFactory.has(payment.gatewayCode)) return false;
	return GatewayFactory.getClient(payment.gatewayCode).canChargeAfterClose;
}

let lastEventAt = 0;

/**
 * Timestamps for timeline entries that never repeat inside this process, so that entries written
 * within the same millisecond keep the order in which they were written.
 * @returns {Date}
 */
function nextEventTime() {
	const now = Date.now();
	lastEventAt = now > lastEventAt ? now : lastEventAt + 1;
	return new Date(lastEventAt);
}

/** @returns {{ type: string, id: string }} who acts, for PaymentEvent.actor and createdBy */
function actorOf(ctx) {
	return { type: ctx?.actor?.type ?? ActorType.SYSTEM, id: ctx?.actor?.id ?? 'system' };
}

/**
 * Appends one entry to the timeline of a payment.
 * @param {{ _id: string, merchantId: string }} payment
 * @param {{ type: string, message?: string, data?: object, fromStatus?: string|null, toStatus?: string|null,
 *           gatewayCode?: string|null, attemptId?: string|null, refundId?: string|null }} event
 * @param {import('../../shared/utils/context').RequestContext} [ctx]
 * @param {{ session?: import('mongoose').ClientSession }} [opts]
 * @returns {Promise<object>} the stored event
 */
async function recordEvent(payment, event, ctx, opts = {}) {
	return paymentDBO.appendPaymentEvent(
		{
			paymentId: payment._id,
			merchantId: payment.merchantId,
			type: event.type,
			fromStatus: event.fromStatus ?? null,
			toStatus: event.toStatus ?? null,
			gatewayCode: event.gatewayCode ?? null,
			attemptId: event.attemptId ?? null,
			refundId: event.refundId ?? null,
			message: event.message ?? '',
			data: event.data ?? {},
			actor: actorOf(ctx),
			createdAt: nextEventTime(),
		},
		{ session: opts.session }
	);
}

/**
 * Fees of a capture (docs/CONTRACT.md 8.1). The gateway fee is what the gateway reported; the
 * platform fee is the merchant's pricing, capped so that both together never exceed the capture.
 * @param {number} amountCaptured minor units
 * @param {number|null|undefined} gatewayFee minor units reported by the gateway
 * @param {{ platformFeeBps?: number, platformFeeFixed?: number }} [pricing] MerchantSettings.pricing
 * @returns {{ gatewayFee: number, platformFee: number, totalFee: number }}
 */
function computeCaptureFees(amountCaptured, gatewayFee, pricing = {}) {
	const reported = Number.isSafeInteger(gatewayFee) && gatewayFee > 0 ? gatewayFee : 0;
	const cappedGatewayFee = Math.min(reported, amountCaptured);
	const platformFee = Math.min(
		calcFee(amountCaptured, { percentBps: pricing.platformFeeBps ?? 0, fixed: pricing.platformFeeFixed ?? 0 }),
		amountCaptured - cappedGatewayFee
	);
	return { gatewayFee: cappedGatewayFee, platformFee, totalFee: cappedGatewayFee + platformFee };
}

/**
 * @throws {ApiError} 409 INVALID_PAYMENT_STATE when the state machine does not allow from -> to
 */
function assertTransition(payment, to) {
	if (!canTransition(payment.status, to)) {
		throw ApiError.conflict(
			`A payment in status ${payment.status} cannot become ${to}`,
			ErrorCodes.INVALID_PAYMENT_STATE,
			{ status: payment.status, target: to }
		);
	}
}

async function updatePayment(payment, change, session) {
	if (change.refund) {
		const { op, amount } = change.refund;
		if (op === RefundOperation.RESERVE) return paymentDBO.reserveRefundAmount(payment._id, amount, { session });
		if (op === RefundOperation.APPLY) return paymentDBO.applyRefundAmount(payment._id, amount, { session });
		if (op === RefundOperation.RELEASE) return paymentDBO.releaseRefundAmount(payment._id, amount, { session });
		throw new Error(`transition: unknown refund operation "${op}"`);
	}
	assertTransition(payment, change.to);
	// The hosted checkout link only means something while the payment is PENDING.
	const set =
		payment.status === PaymentStatus.PENDING && change.to !== PaymentStatus.PENDING
			? { ...(change.set ?? {}), nextAction: null }
			: change.set;
	return paymentDBO.transitionPayment(
		payment._id,
		{ from: payment.status, to: change.to, set, inc: change.inc },
		{ session, expectedVersion: payment.version }
	);
}

/**
 * Performs one state change of a payment.
 *
 * Exactly one of `change.to` (status transition) and `change.refund` (refund amounts: reserve,
 * apply, release - the status follows from the amounts) is given.
 *
 * @param {object} payment the payment AS LAST READ by the caller (lean): its `status` and
 *        `version` are the expectation the update is guarded with
 * @param {object} change
 * @param {string} [change.to] target PaymentStatus
 * @param {object} [change.set] other fields to set with the transition
 * @param {object} [change.inc] other fields to increment with the transition
 * @param {{ op: 'RESERVE'|'APPLY'|'RELEASE', amount: number, refundId: string }} [change.refund]
 * @param {object} change.event the timeline entry of this change `{ type, message, data,
 *        gatewayCode, attemptId, refundId }` (fromStatus / toStatus are filled in)
 * @param {object[]} [change.events] further timeline entries written BEFORE `change.event`
 * @param {{ gatewayFee: number, platformFee: number }} [change.capture] post the capture of the
 *        updated payment's `amountCaptured` to the ledger
 * @param {(session: import('mongoose').ClientSession, updated: object) => Promise<unknown>} [change.within]
 *        related writes of the same transaction; its return value is passed to `change.webhook.data`
 * @param {{ type: string, refundId?: string|null, data?: (updated: object, extra: unknown) => object }} [change.webhook]
 *        merchant event to dispatch; `data` defaults to `{ payment }`
 * @param {import('../../shared/utils/context').RequestContext} [ctx]
 * @param {{ session?: import('mongoose').ClientSession }} [opts] join an open transaction
 * @returns {Promise<object|null>} the updated payment (lean), or null when the payment was no
 *          longer in the expected state: NOTHING was written, the caller re-reads and decides
 * @throws {ApiError} 409 INVALID_PAYMENT_STATE for a transition the state machine does not allow
 */
async function transition(payment, change, ctx, opts = {}) {
	return withTransaction(
		async (session) => {
			const updated = await updatePayment(payment, change, session);
			if (!updated) return null;

			for (const extra of change.events ?? []) {
				await recordEvent(updated, extra, ctx, { session });
			}
			await recordEvent(updated, { ...change.event, fromStatus: payment.status, toStatus: updated.status }, ctx, {
				session,
			});

			if (change.capture) {
				unwrap(
					await ledgerService.postCapture(
						{
							paymentId: updated._id,
							merchantId: updated.merchantId,
							gatewayCode: updated.gatewayCode,
							currency: updated.currency,
							amount: updated.amountCaptured,
							gatewayFee: change.capture.gatewayFee,
							platformFee: change.capture.platformFee,
						},
						{ session }
					)
				);
			}
			if (change.refund?.op === RefundOperation.APPLY) {
				unwrap(
					await ledgerService.postRefund(
						{
							refundId: change.refund.refundId,
							paymentId: updated._id,
							merchantId: updated.merchantId,
							gatewayCode: updated.gatewayCode,
							currency: updated.currency,
							amount: change.refund.amount,
						},
						{ session }
					)
				);
			}

			const extra = change.within ? await change.within(session, updated) : undefined;

			// A closed order can still be paid. Check it independently of the pending poll,
			// which may already be running or have finished before the cancellation. A payment that
			// never left CREATED has a gateway reference only when its open order was refused.
			if (
				[PaymentStatus.CREATED, PaymentStatus.PENDING, PaymentStatus.AUTHORIZED].includes(payment.status) &&
				[PaymentStatus.FAILED, PaymentStatus.CANCELLED].includes(updated.status) &&
				canChargeAfterClose(updated)
			) {
				const intervalMs = 5 * 60 * 1000;
				await queue.enqueue(
					JobNames.PAYMENT_POLL_STATUS,
					{ paymentId: updated._id, checkLateCharge: true },
					{
						session,
						dedupeKey: JobNames.PAYMENT_POLL_STATUS + ':late:' + updated._id,
						delayMs: intervalMs,
						maxAttempts: 288,
						priority: STATUS_POLL_PRIORITY,
					}
				);
			}

			if (change.webhook) {
				const data = change.webhook.data ? change.webhook.data(updated, extra) : { payment: serialize(updated) };
				unwrap(
					await webhookService.dispatchEvent(
						{
							merchantId: updated.merchantId,
							type: change.webhook.type,
							data,
							paymentId: updated._id,
							refundId: change.webhook.refundId ?? null,
						},
						{ session }
					)
				);
			}
			return updated;
		},
		{ session: opts.session }
	);
}

Object.assign(module.exports, {
	RefundOperation,
	STATUS_POLL_PRIORITY,
	transition,
	recordEvent,
	assertTransition,
	computeCaptureFees,
	actorOf,
	nextEventTime,
});
