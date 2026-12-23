const paymentDBO = require('../../database/dbo/paymentDBO.js');
const { withTransaction } = require('../../database/index.js');
const Chargeback = require('../../database/models/chargeback.js');
const { recordActivity } = require('../../shared/utils/activity.js');
const { extraLogger } = require('../../shared/utils/logger.js');
const { formatMinor } = require('../../shared/utils/money.js');
const { ok, created, fail } = require('../../shared/utils/serviceResult.js');
const { ActivityActions, ActivityResourceTypes } = require('../../types/activityActions.js');
const { ChargebackStatus } = require('../../types/chargebackStatus.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');
const { ErrorCodes } = require('../../types/errorCodes.js');
const { PaymentStatus } = require('../../types/paymentStatus.js');
const { ActorType } = require('../../types/roles.js');
const { StepStatus } = require('../../types/stepStatus.js');
const stateMachine = require('../payment/stateMachine.js');

/**
 * Chargebacks (docs/CONTRACT.md 8.11): case tracking of a dispute raised against a captured
 * payment. One per payment; OPEN -> WON | LOST. Nothing is posted to the ledger, the payment's
 * status does not change and no merchant webhook is sent. Every change is written to the
 * payment's timeline and, for panel users, to the activity log.
 */

/** Payments a chargeback may be raised against: money was captured and not all of it refunded. */
const CHARGEABLE_STATUSES = Object.freeze([PaymentStatus.CAPTURED, PaymentStatus.PARTIALLY_REFUNDED]);

const DUPLICATE_KEY = 11000;

function paymentNotFound(paymentId) {
	return fail(HttpStatus.NOT_FOUND, 'Payment not found', ErrorCodes.NOT_FOUND, { resource: 'Payment', id: paymentId });
}

function chargebackNotFound(paymentId) {
	return fail(HttpStatus.NOT_FOUND, 'The payment has no chargeback', ErrorCodes.NOT_FOUND, {
		resource: 'Chargeback',
		paymentId,
	});
}

function chargebackExists(paymentId) {
	return fail(HttpStatus.CONFLICT, 'The payment already has a chargeback', ErrorCodes.CHARGEBACK_EXISTS, {
		paymentId,
	});
}

function actorOf(ctx) {
	return { type: ctx?.actor?.type ?? ActorType.SYSTEM, id: ctx?.actor?.id ?? 'system' };
}

/** @returns {object} the log / activity context of a chargeback */
function logContext(chargeback) {
	return {
		merchantId: chargeback.merchantId,
		paymentId: chargeback.paymentId,
		amount: chargeback.amount,
		currency: chargeback.currency,
		status: chargeback.status,
	};
}

async function recordPanelActivity(ctx, action, chargeback, description, metadata = {}) {
	if (ctx?.actor?.type !== ActorType.USER) return;
	await recordActivity({
		ctx,
		action,
		resourceType: ActivityResourceTypes.CHARGEBACK,
		resourceId: chargeback._id,
		merchantId: chargeback.merchantId,
		description,
		metadata: {
			paymentId: chargeback.paymentId,
			amount: chargeback.amount,
			currency: chargeback.currency,
			...metadata,
		},
	});
}

/**
 * The chargeback of a payment, or null when it has none.
 * @param {string} paymentId
 * @param {import('../../shared/utils/context').RequestContext} ctx merchant users see their own payments only
 * @returns {Promise<object>} 200 -> Chargeback | null; fails with 404 NOT_FOUND (payment)
 */
async function getPaymentChargeback(paymentId, ctx) {
	const payment = await paymentDBO.findPaymentById(paymentId, { merchantId: ctx.merchantId });
	if (!payment) return paymentNotFound(paymentId);
	const chargeback = await Chargeback.findOne({ paymentId }).lean().exec();
	return ok(chargeback ?? null, chargeback ? 'Chargeback' : 'The payment has no chargeback');
}

/**
 * Raises the chargeback of a captured payment.
 * @param {string} paymentId
 * @param {{ amount?: number, reason: string }} input amount in minor units, defaults to what is
 *        still captured (amountCaptured - amountRefunded)
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} 201 -> Chargeback; fails with 404 NOT_FOUND, 409 INVALID_PAYMENT_STATE,
 *          409 CHARGEBACK_EXISTS, 422 CHARGEBACK_AMOUNT_EXCEEDS_AVAILABLE
 */
async function createChargeback(paymentId, input, ctx) {
	const payment = await paymentDBO.findPaymentById(paymentId, { merchantId: ctx.merchantId });
	if (!payment) return paymentNotFound(paymentId);
	if (!CHARGEABLE_STATUSES.includes(payment.status)) {
		return fail(
			HttpStatus.CONFLICT,
			`A chargeback can be raised on a captured payment only (status is ${payment.status})`,
			ErrorCodes.INVALID_PAYMENT_STATE,
			{ status: payment.status }
		);
	}
	const available = payment.amountCaptured - payment.amountRefunded;
	const amount = input.amount ?? available;
	if (amount < 1 || amount > available) {
		return fail(
			HttpStatus.UNPROCESSABLE_ENTITY,
			`The chargeback amount must be between 1 and ${available} (captured minus refunded)`,
			ErrorCodes.CHARGEBACK_AMOUNT_EXCEEDS_AVAILABLE,
			{ amount, available }
		);
	}
	if (await Chargeback.exists({ paymentId })) return chargebackExists(paymentId);

	let chargeback;
	try {
		chargeback = await withTransaction(async (session) => {
			const [doc] = await Chargeback.create(
				[
					{
						paymentId,
						merchantId: payment.merchantId,
						amount,
						currency: payment.currency,
						reason: input.reason,
						createdBy: actorOf(ctx),
					},
				],
				{ session }
			);
			await stateMachine.recordEvent(
				payment,
				{
					type: StepStatus.CHARGEBACK_OPENED,
					message: `Chargeback of ${formatMinor(amount, payment.currency)} opened: ${input.reason}`,
					data: { chargebackId: doc._id, amount, reason: input.reason },
				},
				ctx,
				{ session }
			);
			return doc.toObject();
		});
	} catch (error) {
		if (error?.code === DUPLICATE_KEY) return chargebackExists(paymentId);
		throw error;
	}

	extraLogger(ctx.requestId, logContext(chargeback), { chargebackId: chargeback._id }, StepStatus.CHARGEBACK_OPENED);
	await recordPanelActivity(
		ctx,
		ActivityActions.CHARGEBACK_CREATED,
		chargeback,
		`Chargeback opened on payment ${paymentId}`,
		{ reason: input.reason }
	);
	return created(chargeback, 'Chargeback opened');
}

/**
 * Resolves the OPEN chargeback of a payment as WON or LOST.
 * @param {string} paymentId
 * @param {{ status: 'WON'|'LOST', resolutionNote: string }} input
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} 200 -> Chargeback; fails with 404 NOT_FOUND, 409 CHARGEBACK_RESOLVED,
 *          409 CONCURRENT_MODIFICATION
 */
async function resolveChargeback(paymentId, input, ctx) {
	const payment = await paymentDBO.findPaymentById(paymentId, { merchantId: ctx.merchantId });
	if (!payment) return paymentNotFound(paymentId);
	const current = await Chargeback.findOne({ paymentId }).lean().exec();
	if (!current) return chargebackNotFound(paymentId);
	if (current.status !== ChargebackStatus.OPEN) {
		return fail(HttpStatus.CONFLICT, `The chargeback is already ${current.status}`, ErrorCodes.CHARGEBACK_RESOLVED, {
			status: current.status,
		});
	}

	const updated = await withTransaction(async (session) => {
		const doc = await Chargeback.findOneAndUpdate(
			{ _id: current._id, status: ChargebackStatus.OPEN, version: current.version },
			{
				$set: {
					status: input.status,
					resolutionNote: input.resolutionNote,
					resolvedBy: actorOf(ctx),
					resolvedAt: new Date(),
				},
				$inc: { version: 1 },
			},
			{ returnDocument: 'after', session }
		)
			.lean()
			.exec();
		if (!doc) return null;
		await stateMachine.recordEvent(
			payment,
			{
				type: StepStatus.CHARGEBACK_RESOLVED,
				message: `Chargeback ${input.status === ChargebackStatus.WON ? 'won' : 'lost'}: ${input.resolutionNote}`,
				data: { chargebackId: doc._id, outcome: input.status, resolutionNote: input.resolutionNote },
			},
			ctx,
			{ session }
		);
		return doc;
	});
	if (!updated) {
		return fail(
			HttpStatus.CONFLICT,
			'The chargeback was changed by another operation. Reload it and retry.',
			ErrorCodes.CONCURRENT_MODIFICATION,
			{ paymentId }
		);
	}

	extraLogger(ctx.requestId, logContext(updated), { chargebackId: updated._id }, StepStatus.CHARGEBACK_RESOLVED);
	await recordPanelActivity(
		ctx,
		ActivityActions.CHARGEBACK_RESOLVED,
		updated,
		`Chargeback on payment ${paymentId} ${input.status === ChargebackStatus.WON ? 'won' : 'lost'}`,
		{ outcome: input.status, resolutionNote: input.resolutionNote }
	);
	return ok(updated, 'Chargeback resolved');
}

module.exports = { getPaymentChargeback, createChargeback, resolveChargeback };
