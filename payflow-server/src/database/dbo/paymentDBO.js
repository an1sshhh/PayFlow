const { PaymentStatus, RefundablePaymentStatuses, canTransition } = require('../../types/paymentStatus.js');
const Payment = require('../models/payment.js');
const PaymentEvent = require('../models/paymentEvent.js');

/**
 * Data-access helpers for the payments collection. They hold the atomic building blocks of the
 * payment state machine and of over-refund protection, so that every writer uses the same guards.
 * All of them accept `{ session }` and take part in the caller's transaction.
 */

/**
 * @param {string} paymentId
 * @param {{ merchantId?: string|null, session?: import('mongoose').ClientSession }} [options]
 *        merchantId: when given, a payment of another merchant is reported as not found
 * @returns {Promise<object|null>} lean payment
 */
async function findPaymentById(paymentId, options = {}) {
	const filter = { _id: paymentId };
	if (options.merchantId) filter.merchantId = options.merchantId;
	return Payment.findOne(filter)
		.session(options.session ?? null)
		.lean()
		.exec();
}

/** @returns {Promise<object|null>} the payment a gateway reference belongs to (lean) */
async function findPaymentByGatewayRef(gatewayCode, gatewayRef, options = {}) {
	if (!gatewayRef) return null;
	return Payment.findOne({ gatewayCode, gatewayRef })
		.session(options.session ?? null)
		.lean()
		.exec();
}

/**
 * The payment a merchant created with an Idempotency-Key.
 * @param {string} merchantId
 * @param {string|null} idempotencyKey null: no key was sent, nothing is found
 * @param {Date} since ignore older payments (their key has expired)
 * @returns {Promise<object|null>} lean payment
 */
async function findPaymentByIdempotencyKey(merchantId, idempotencyKey, since) {
	if (!idempotencyKey) return null;
	return Payment.findOne({ merchantId, idempotencyKey, createdAt: { $gte: since } })
		.sort({ createdAt: -1 })
		.lean()
		.exec();
}

/**
 * THE way to change a payment's status: one guarded, atomic update.
 *
 *   filter { _id, status in `from` }   update { $set: { ...set, status: to }, $inc: { version: 1, ...inc } }
 *
 * A `null` result means the payment was not in an expected status any more (somebody else moved
 * it): re-read and decide - never overwrite.
 *
 * @param {string} paymentId
 * @param {object} change
 * @param {string|string[]} change.from expected current status(es)
 * @param {string} change.to target status; every from -> to pair must be allowed by the state machine
 * @param {object} [change.set] other fields to $set in the same update
 * @param {object} [change.inc] other fields to $inc in the same update
 * @param {{ session?: import('mongoose').ClientSession, expectedVersion?: number }} [options]
 *        expectedVersion: optimistic concurrency - the update only matches while the payment still
 *        carries this `version` (the one the caller read); a miss returns null like a status miss
 * @returns {Promise<object|null>} the updated lean payment, or null when the guard did not match
 * @throws {Error} when a from -> to pair is not an allowed transition (programming error)
 */
async function transitionPayment(paymentId, change, options = {}) {
	const fromList = Array.isArray(change.from) ? change.from : [change.from];
	for (const from of fromList) {
		if (!canTransition(from, change.to)) {
			throw new Error(`transitionPayment: ${from} -> ${change.to} is not an allowed payment transition`);
		}
	}
	const filter = { _id: paymentId, status: { $in: fromList } };
	if (Number.isInteger(options.expectedVersion)) filter.version = options.expectedVersion;
	return Payment.findOneAndUpdate(
		filter,
		{ $set: { ...(change.set || {}), status: change.to }, $inc: { ...(change.inc || {}), version: 1 } },
		{ returnDocument: 'after', session: options.session ?? null }
	)
		.lean()
		.exec();
}

/**
 * Updates fields of a payment WITHOUT changing its status (gatewayCode, attemptCount, routing ...).
 * @param {string} paymentId
 * @param {{ set?: object, inc?: object }} change
 * @param {{ session?: import('mongoose').ClientSession, expectedStatus?: string|string[] }} [options]
 * @returns {Promise<object|null>} the updated lean payment (null when expectedStatus did not match)
 */
async function updatePaymentFields(paymentId, change, options = {}) {
	const filter = { _id: paymentId };
	if (options.expectedStatus) {
		filter.status = { $in: Array.isArray(options.expectedStatus) ? options.expectedStatus : [options.expectedStatus] };
	}
	const update = {};
	if (change.set && Object.keys(change.set).length > 0) update.$set = change.set;
	update.$inc = { ...(change.inc || {}), version: 1 };
	return Payment.findOneAndUpdate(filter, update, { returnDocument: 'after', session: options.session ?? null })
		.lean()
		.exec();
}

/**
 * Notes that payment.sweep_authorized asked the acquirer about an AUTHORIZED payment. Bookkeeping
 * only: neither `version` nor `updatedAt` changes.
 * @param {string} paymentId
 * @param {Date} at
 * @returns {Promise<boolean>} false when the payment is no longer AUTHORIZED
 */
async function markAuthorizationChecked(paymentId, at) {
	const result = await Payment.updateOne(
		{ _id: paymentId, status: PaymentStatus.AUTHORIZED },
		{ $set: { authorizationCheckedAt: at } },
		{ timestamps: false }
	).exec();
	return result.modifiedCount === 1;
}

/**
 * Notes that payment.sweep_stuck asked the acquirer about an expired PENDING payment. Bookkeeping
 * only, like markAuthorizationChecked.
 * @param {string} paymentId
 * @param {Date} at
 */
async function markPendingChecked(paymentId, at) {
	await Payment.updateOne(
		{ _id: paymentId, status: PaymentStatus.PENDING },
		{ $set: { pendingCheckedAt: at } },
		{ timestamps: false }
	).exec();
}

/**
 * Stores what the gateway status mapping made of the acquirer's last answer
 * (acquirerCode, statusCode, statusMessage, supplierMessage). Bookkeeping next to the state
 * machine: neither `version` nor `updatedAt` changes, so a transition guarded by the version the
 * caller read still applies.
 * @param {string} paymentId
 * @param {{ acquirerCode: string|null, statusCode: string|null, statusMessage: string|null, supplierMessage: string|null }} fields
 * @param {{ session?: import('mongoose').ClientSession }} [options]
 * @returns {Promise<void>}
 */
async function setAcquirerStatus(paymentId, fields, options = {}) {
	await Payment.updateOne(
		{ _id: paymentId },
		{
			$set: {
				acquirerCode: fields.acquirerCode ?? null,
				statusCode: fields.statusCode ?? null,
				statusMessage: fields.statusMessage ?? null,
				supplierMessage: fields.supplierMessage ?? null,
			},
		},
		{ timestamps: false, session: options.session ?? null }
	).exec();
}

/**
 * Stores the method the customer actually paid with (docs/CONTRACT.md 8.8). Bookkeeping next to
 * the state machine like setAcquirerStatus: no status change, no `version` bump. A state change
 * that learns it at the same time sets it with the transition instead (so its webhook carries it).
 * @param {string} paymentId
 * @param {object} paidMethod { method, acquirerMethod, bankCode, walletCode, cardNetwork, cardType }
 * @param {{ session?: import('mongoose').ClientSession }} [options]
 */
async function setPaidMethod(paymentId, paidMethod, options = {}) {
	await Payment.updateOne(
		{ _id: paymentId },
		{ $set: { paidMethod } },
		{ timestamps: false, session: options.session ?? null }
	).exec();
}

/**
 * Appends one entry to the payment timeline.
 * @param {object} event
 * @param {string} event.paymentId
 * @param {string} event.merchantId
 * @param {string} event.type StepStatus value (PaymentEventTypes)
 * @param {string|null} [event.fromStatus]
 * @param {string|null} [event.toStatus]
 * @param {string|null} [event.gatewayCode]
 * @param {string|null} [event.attemptId]
 * @param {string|null} [event.refundId]
 * @param {string} [event.message] one human readable line
 * @param {object} [event.data]
 * @param {{ type: string, id: string }} event.actor
 * @param {Date} [event.createdAt] position on the timeline; defaults to now. Writers that append
 *        several events within the same millisecond pass increasing values to keep their order.
 * @param {{ session?: import('mongoose').ClientSession }} [options]
 * @returns {Promise<object>} the stored event (lean)
 */
async function appendPaymentEvent(event, options = {}) {
	const doc = {
		paymentId: event.paymentId,
		merchantId: event.merchantId,
		type: event.type,
		fromStatus: event.fromStatus ?? null,
		toStatus: event.toStatus ?? null,
		gatewayCode: event.gatewayCode ?? null,
		attemptId: event.attemptId ?? null,
		refundId: event.refundId ?? null,
		message: event.message ?? '',
		data: event.data ?? {},
		actor: { type: event.actor.type, id: event.actor.id },
	};
	if (event.createdAt instanceof Date) doc.createdAt = event.createdAt;
	const [created] = await PaymentEvent.create([doc], options.session ? { session: options.session } : undefined);
	return created.toObject();
}

/**
 * Over-refund protection, step 1: atomically RESERVE `amount` on the payment.
 * The conditional update is the concurrency guard - of N simultaneous refunds only those that
 * still fit into `amountCaptured - amountRefunded - amountRefundPending` succeed.
 *
 * @param {string} paymentId
 * @param {number} amount minor units, > 0
 * @param {{ session?: import('mongoose').ClientSession }} [options]
 * @returns {Promise<object|null>} the updated lean payment, or null when the payment is not
 *          refundable or the amount exceeds what is still available
 */
async function reserveRefundAmount(paymentId, amount, options = {}) {
	if (!Number.isSafeInteger(amount) || amount <= 0)
		throw new TypeError('reserveRefundAmount: amount must be a positive integer');
	return Payment.findOneAndUpdate(
		{
			_id: paymentId,
			status: { $in: RefundablePaymentStatuses },
			$expr: { $lte: [{ $add: ['$amountRefunded', '$amountRefundPending', amount] }, '$amountCaptured'] },
		},
		{ $inc: { amountRefundPending: amount, version: 1 } },
		{ returnDocument: 'after', session: options.session ?? null }
	)
		.lean()
		.exec();
}

/**
 * Over-refund protection, step 2a: the refund was PROCESSED. Moves `amount` from
 * amountRefundPending to amountRefunded and sets the status to REFUNDED (fully refunded, also
 * stamps refundedAt) or PARTIALLY_REFUNDED - all in one atomic update.
 *
 * @returns {Promise<object|null>} the updated payment, or null when there was no such reservation
 */
async function applyRefundAmount(paymentId, amount, options = {}) {
	if (!Number.isSafeInteger(amount) || amount <= 0)
		throw new TypeError('applyRefundAmount: amount must be a positive integer');
	const fullyRefunded = { $gte: [{ $add: ['$amountRefunded', amount] }, '$amountCaptured'] };
	// Native collection: an aggregation-pipeline update, so that the new status is computed from
	// the document's own values inside the same atomic operation.
	return Payment.collection.findOneAndUpdate(
		{ _id: paymentId, status: { $in: RefundablePaymentStatuses }, amountRefundPending: { $gte: amount } },
		[
			{
				$set: {
					status: { $cond: [fullyRefunded, PaymentStatus.REFUNDED, PaymentStatus.PARTIALLY_REFUNDED] },
					refundedAt: { $cond: [fullyRefunded, '$$NOW', '$refundedAt'] },
					amountRefunded: { $add: ['$amountRefunded', amount] },
					amountRefundPending: { $subtract: ['$amountRefundPending', amount] },
					version: { $add: ['$version', 1] },
					updatedAt: '$$NOW',
				},
			},
		],
		{ returnDocument: 'after', session: options.session ?? undefined }
	);
}

/**
 * Over-refund protection, step 2b: the refund FAILED. Gives the reserved `amount` back.
 * @returns {Promise<object|null>} the updated lean payment, or null when there was no such reservation
 */
async function releaseRefundAmount(paymentId, amount, options = {}) {
	if (!Number.isSafeInteger(amount) || amount <= 0)
		throw new TypeError('releaseRefundAmount: amount must be a positive integer');
	return Payment.findOneAndUpdate(
		{ _id: paymentId, amountRefundPending: { $gte: amount } },
		{ $inc: { amountRefundPending: -amount, version: 1 } },
		{ returnDocument: 'after', session: options.session ?? null }
	)
		.lean()
		.exec();
}

/** @returns {number} what can still be refunded: amountCaptured - amountRefunded - amountRefundPending */
function refundableAmount(payment) {
	return Math.max(
		0,
		(payment.amountCaptured ?? 0) - (payment.amountRefunded ?? 0) - (payment.amountRefundPending ?? 0)
	);
}

module.exports = {
	findPaymentById,
	findPaymentByGatewayRef,
	findPaymentByIdempotencyKey,
	transitionPayment,
	updatePaymentFields,
	markAuthorizationChecked,
	markPendingChecked,
	setAcquirerStatus,
	setPaidMethod,
	appendPaymentEvent,
	reserveRefundAmount,
	applyRefundAmount,
	releaseRefundAmount,
	refundableAmount,
};
