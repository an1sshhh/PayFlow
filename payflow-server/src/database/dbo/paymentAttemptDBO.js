const { AttemptStatus } = require('../../types/gatewayOutcome.js');
const PaymentAttempt = require('../models/paymentAttempt.js');

/**
 * Data-access helpers for the payment_attempts collection: one document per authorize call to
 * one gateway. All of them accept `{ session }` and take part in the caller's transaction.
 */

/**
 * @param {object} attempt fields of the PaymentAttempt (paymentId, merchantId, gatewayCode, sequence ...)
 * @param {{ session?: import('mongoose').ClientSession }} [options]
 * @returns {Promise<object>} the stored attempt (plain object)
 */
async function createAttempt(attempt, options = {}) {
	const [created] = await PaymentAttempt.create([attempt], options.session ? { session: options.session } : undefined);
	return created.toObject();
}

/**
 * @param {string} attemptId
 * @param {{ paymentId?: string, session?: import('mongoose').ClientSession }} [options]
 *        paymentId: when given, an attempt of another payment is reported as not found
 * @returns {Promise<object|null>} lean attempt
 */
async function findAttemptById(attemptId, options = {}) {
	const filter = { _id: attemptId };
	if (options.paymentId) filter.paymentId = options.paymentId;
	return PaymentAttempt.findOne(filter)
		.session(options.session ?? null)
		.lean()
		.exec();
}

/**
 * @param {string} paymentId
 * @param {{ session?: import('mongoose').ClientSession }} [options]
 * @returns {Promise<object[]>} the attempts of a payment in the order they were made
 */
async function listAttemptsOfPayment(paymentId, options = {}) {
	return PaymentAttempt.find({ paymentId })
		.sort({ sequence: 1 })
		.session(options.session ?? null)
		.lean()
		.exec();
}

/**
 * Stores what the gateway answered for an attempt.
 * @param {string} attemptId
 * @param {object} set fields to $set (status, gatewayRef, error, latencyMs, rawResponse, completedAt ...)
 * @param {{ session?: import('mongoose').ClientSession }} [options]
 * @returns {Promise<object|null>} the updated lean attempt
 */
async function updateAttempt(attemptId, set, options = {}) {
	return PaymentAttempt.findOneAndUpdate(
		{ _id: attemptId },
		{ $set: set },
		{ returnDocument: 'after', session: options.session ?? null }
	)
		.lean()
		.exec();
}

/**
 * Records the final truth of an attempt whose outcome was unknown or pending. Guarded on
 * `resolution: null`, so an attempt is resolved exactly once however many jobs try.
 * @param {string} attemptId
 * @param {{ resolution: string, gatewayRef?: string|null }} change resolution = AttemptResolution
 * @param {{ session?: import('mongoose').ClientSession }} [options]
 * @returns {Promise<object|null>} the updated lean attempt, or null when it was resolved before
 */
async function resolveAttempt(attemptId, change, options = {}) {
	const set = { resolution: change.resolution, resolvedAt: new Date() };
	if (change.gatewayRef) set.gatewayRef = change.gatewayRef;
	return PaymentAttempt.findOneAndUpdate(
		{ _id: attemptId, resolution: null },
		{ $set: set },
		{ returnDocument: 'after', session: options.session ?? null }
	)
		.lean()
		.exec();
}

/**
 * Attempts of a payment whose real outcome at the gateway is not known yet: the call timed out,
 * or the process stopped before the answer was stored.
 * @param {string} paymentId
 * @param {{ session?: import('mongoose').ClientSession }} [options]
 * @returns {Promise<object[]>} lean attempts by sequence
 */
async function listUnresolvedAttempts(paymentId, options = {}) {
	return PaymentAttempt.find({
		paymentId,
		status: { $in: [AttemptStatus.INITIATED, AttemptStatus.TIMEOUT] },
		resolution: null,
	})
		.sort({ sequence: 1 })
		.session(options.session ?? null)
		.lean()
		.exec();
}

module.exports = {
	createAttempt,
	findAttemptById,
	listAttemptsOfPayment,
	updateAttempt,
	resolveAttempt,
	listUnresolvedAttempts,
};
