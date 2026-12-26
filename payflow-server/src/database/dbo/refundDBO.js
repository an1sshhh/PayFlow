const { RefundStatus } = require('../../types/refundStatus.js');
const Refund = require('../models/refund.js');

/**
 * Data-access helpers for the refunds collection. All of them accept `{ session }` and take part
 * in the caller's transaction.
 */

/**
 * @param {string} refundId
 * @param {{ merchantId?: string|null, session?: import('mongoose').ClientSession }} [options]
 *        merchantId: when given, a refund of another merchant is reported as not found
 * @returns {Promise<object|null>} lean refund
 */
async function findRefundById(refundId, options = {}) {
	const filter = { _id: refundId };
	if (options.merchantId) filter.merchantId = options.merchantId;
	return Refund.findOne(filter)
		.session(options.session ?? null)
		.lean()
		.exec();
}

/** @returns {Promise<object|null>} the refund a gateway refund reference belongs to (lean) */
async function findRefundByGatewayRefundRef(gatewayCode, gatewayRefundRef, options = {}) {
	if (!gatewayRefundRef) return null;
	return Refund.findOne({ gatewayCode, gatewayRefundRef })
		.session(options.session ?? null)
		.lean()
		.exec();
}

/**
 * The refund a payment already has for an Idempotency-Key (second line of defence behind the
 * idempotency middleware: a retried request must never refund twice).
 * @returns {Promise<object|null>} lean refund with its `requestHash` (null on older refunds)
 */
async function findRefundByIdempotencyKey(paymentId, idempotencyKey, options = {}) {
	if (!idempotencyKey) return null;
	return Refund.findOne({ paymentId, idempotencyKey })
		.select('+requestHash')
		.session(options.session ?? null)
		.lean()
		.exec();
}

/** @returns {Promise<object|null>} the refund a merchant gave this reference of its own (lean) */
async function findRefundByMerchantRefundId(merchantId, merchantRefundId, options = {}) {
	if (!merchantRefundId) return null;
	return Refund.findOne({ merchantId, merchantRefundId })
		.session(options.session ?? null)
		.lean()
		.exec();
}

/**
 * @param {object} refund fields of the Refund
 * @param {{ session?: import('mongoose').ClientSession }} [options]
 * @returns {Promise<object>} the stored refund (plain object)
 */
async function createRefund(refund, options = {}) {
	const [created] = await Refund.create([refund], options.session ? { session: options.session } : undefined);
	return created.toObject();
}

/**
 * THE way to finish a refund: one guarded update PENDING -> PROCESSED | FAILED. A `null` result
 * means the refund was not PENDING any more (it has been finished by somebody else).
 * @param {string} refundId
 * @param {{ to: string, set?: object }} change to = RefundStatus.PROCESSED | RefundStatus.FAILED
 * @param {{ session?: import('mongoose').ClientSession }} [options]
 * @returns {Promise<object|null>} the updated lean refund
 */
async function transitionRefund(refundId, change, options = {}) {
	if (![RefundStatus.PROCESSED, RefundStatus.FAILED].includes(change.to)) {
		throw new Error(`transitionRefund: PENDING -> ${change.to} is not an allowed refund transition`);
	}
	return Refund.findOneAndUpdate(
		{ _id: refundId, status: RefundStatus.PENDING },
		{ $set: { ...(change.set || {}), status: change.to }, $inc: { version: 1 } },
		{ returnDocument: 'after', session: options.session ?? null }
	)
		.lean()
		.exec();
}

/**
 * Updates fields of a refund that stays PENDING (the gateway's refund reference once known).
 * @returns {Promise<object|null>} the updated lean refund, or null when it is not PENDING any more
 */
async function updatePendingRefund(refundId, set, options = {}) {
	return Refund.findOneAndUpdate(
		{ _id: refundId, status: RefundStatus.PENDING },
		{ $set: set, $inc: { version: 1 } },
		{ returnDocument: 'after', session: options.session ?? null }
	)
		.lean()
		.exec();
}

/**
 * Stores what the gateway status mapping made of the acquirer's last answer about a refund (as
 * paymentDBO.setAcquirerStatus): neither `version` nor `updatedAt` changes.
 * @param {string} refundId
 * @param {{ acquirerCode: string|null, statusCode: string|null, statusMessage: string|null, supplierMessage: string|null }} fields
 * @param {{ session?: import('mongoose').ClientSession }} [options]
 * @returns {Promise<void>}
 */
async function setAcquirerStatus(refundId, fields, options = {}) {
	await Refund.updateOne(
		{ _id: refundId },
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
 * PENDING refunds not touched for `olderThanMs`, least recently touched first (the refund sweep).
 * @param {number} olderThanMs
 * @param {number} limit
 * @returns {Promise<{ _id: string }[]>}
 */
async function listStalePendingRefunds(olderThanMs, limit) {
	return Refund.find({ status: RefundStatus.PENDING, updatedAt: { $lt: new Date(Date.now() - olderThanMs) } })
		.sort({ updatedAt: 1 })
		.limit(limit)
		.select('_id')
		.lean()
		.exec();
}

/**
 * Stamps `updatedAt` of a refund that is still PENDING (the sweep looked at it), so the next sweep
 * starts with the refunds looked at longest ago. Changes nothing else, not even `version`.
 * @returns {Promise<void>}
 */
async function touchPendingRefund(refundId) {
	await Refund.updateOne(
		{ _id: refundId, status: RefundStatus.PENDING },
		{ $set: { updatedAt: new Date() } },
		{ timestamps: false }
	).exec();
}

/**
 * @param {string} paymentId
 * @param {{ session?: import('mongoose').ClientSession }} [options]
 * @returns {Promise<object[]>} the refunds of a payment, newest first (lean)
 */
async function listRefundsOfPayment(paymentId, options = {}) {
	return Refund.find({ paymentId })
		.sort({ createdAt: -1, _id: -1 })
		.session(options.session ?? null)
		.lean()
		.exec();
}

module.exports = {
	listStalePendingRefunds,
	touchPendingRefund,
	findRefundById,
	findRefundByGatewayRefundRef,
	findRefundByIdempotencyKey,
	findRefundByMerchantRefundId,
	createRefund,
	transitionRefund,
	updatePendingRefund,
	setAcquirerStatus,
	listRefundsOfPayment,
};
