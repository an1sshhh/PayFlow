const checkoutMethods = require('./checkoutMethods.js');
const { GatewayFactory } = require('./gateways/GatewayFactory.js');
const stateMachine = require('./stateMachine.js');
const statusResolution = require('./statusResolution.js');
const { getMerchantSettings } = require('../../database/dbo/merchantDBO.js');
const paymentAttemptDBO = require('../../database/dbo/paymentAttemptDBO.js');
const paymentDBO = require('../../database/dbo/paymentDBO.js');
const PaymentAttempt = require('../../database/models/paymentAttempt.js');
const { queue } = require('../../shared/queue/index.js');
const { extraLogger } = require('../../shared/utils/logger.js');
const {
	AttemptResolution,
	AttemptStatus,
	GatewayErrorCode,
	GatewayOutcome,
	GatewayTxnStatus,
} = require('../../types/gatewayOutcome.js');
const { JobNames, JobStatus } = require('../../types/jobNames.js');
const { CaptureMode } = require('../../types/paymentMethods.js');
const { PaymentStatus } = require('../../types/paymentStatus.js');
const { StepStatus } = require('../../types/stepStatus.js');
const { GatewayCallbackTypes, WebhookEventTypes } = require('../../types/webhookTypes.js');

/**
 * Late answers of a gateway: a payment that was left PENDING (or AUTHORIZED) is finished by a
 * gateway callback, by the status poll job or by a manual sync. All three arrive here as a
 * NormalizedGatewayEvent, so there is one place that knows what such an answer may change.
 *
 * Every function in this file expects the CALLER TO HOLD the payment lock.
 */

const EventReason = Object.freeze({
	PAYMENT_NOT_FOUND: 'PAYMENT_NOT_FOUND',
	REFUND_NOT_FOUND: 'REFUND_NOT_FOUND',
	ALREADY_FINAL: 'ALREADY_FINAL',
	// The gateway reports the opposite final outcome of what PayFlow booked: logged, never applied.
	GATEWAY_CONFLICT: 'GATEWAY_CONFLICT',
	GATEWAY_MISMATCH: 'GATEWAY_MISMATCH',
	UNSUPPORTED_EVENT: 'UNSUPPORTED_EVENT',
	// The gateway status mapping maps the acquirer's code to the status the payment / refund
	// already has (e.g. PENDING): nothing to apply.
	KEPT_BY_STATUS_MAPPING: 'KEPT_BY_STATUS_MAPPING',
});

const PAYMENT_EVENT_TYPES = [
	GatewayCallbackTypes.PAYMENT_AUTHORIZED,
	GatewayCallbackTypes.PAYMENT_CAPTURED,
	GatewayCallbackTypes.PAYMENT_FAILED,
];

/** @returns {import('./service').GatewayEventResult} */
function notApplied(reason, ids = {}) {
	return { applied: false, paymentId: ids.paymentId ?? null, refundId: ids.refundId ?? null, reason };
}

/** @returns {import('./service').GatewayEventResult} */
function applied(ids = {}) {
	return { applied: true, paymentId: ids.paymentId ?? null, refundId: ids.refundId ?? null, reason: null };
}

/**
 * Translates the answer of `fetchStatus` into the event a callback would have carried.
 * @param {object} payment lean payment (needs gatewayCode, gatewayRef, amount)
 * @param {import('./gateways/IGatewayClient').GatewayResult} result
 * @returns {import('./gateways/IGatewayClient').NormalizedGatewayEvent|null} null while the
 *          gateway has no final answer (still pending, unreachable, unknown transaction)
 */
function eventFromStatusResult(payment, result) {
	let type = null;
	if (result.outcome === GatewayOutcome.SUCCESS && result.gatewayStatus === GatewayTxnStatus.CAPTURED) {
		type = GatewayCallbackTypes.PAYMENT_CAPTURED;
	} else if (result.outcome === GatewayOutcome.SUCCESS && result.gatewayStatus === GatewayTxnStatus.AUTHORIZED) {
		type = GatewayCallbackTypes.PAYMENT_AUTHORIZED;
	} else if (
		result.outcome === GatewayOutcome.FAILED &&
		[GatewayTxnStatus.FAILED, GatewayTxnStatus.VOIDED].includes(result.gatewayStatus)
	) {
		type = GatewayCallbackTypes.PAYMENT_FAILED;
	}
	if (!type) return null;

	return {
		gatewayCode: payment.gatewayCode,
		eventId: `${payment.gatewayRef}:${type}`,
		type,
		gatewayRef: payment.gatewayRef,
		gatewayRefundRef: null,
		paymentId: payment._id,
		refundId: null,
		amount: Number.isSafeInteger(result.amount) ? result.amount : null,
		fee: result.fee ?? null,
		error: result.error ?? null,
		acquirerCode: result.acquirerCode ?? null,
		acquirerMessage: result.acquirerMessage ?? null,
		paidMethod: result.paidMethod ?? null,
		// The status read was already run through the status mapping (statusResolution).
		statusResolved: result.statusResolved === true,
		occurredAt: new Date().toISOString(),
		raw: result.raw ?? {},
	};
}

const AUTO_CAPTURE_MAX_ATTEMPTS = 12;
const LATE_CHARGE_MAX_ATTEMPTS = 10;

/** @returns {boolean} true when PayFlow must capture this payment itself once it is authorized */
function needsAutoCapture(payment) {
	if (payment.captureMode !== CaptureMode.AUTO || !GatewayFactory.has(payment.gatewayCode)) return false;
	return GatewayFactory.getClient(payment.gatewayCode).autoCaptureAfterAuthorization === true;
}

/** Enqueues `payment.auto_capture` (inside the transaction that authorized the payment). */
function enqueueAutoCapture(paymentId, session) {
	return queue.enqueue(
		JobNames.PAYMENT_AUTO_CAPTURE,
		{ paymentId },
		{
			dedupeKey: `${JobNames.PAYMENT_AUTO_CAPTURE}:${paymentId}`,
			maxAttempts: AUTO_CAPTURE_MAX_ATTEMPTS,
			session,
		}
	);
}

/**
 * A gateway reports a capture or an authorization on a payment PayFlow already gave up on
 * (FAILED / CANCELLED): the merchant was told the payment did not go through, so the charge must
 * not stay. The job voids it at the gateway (Razorpay: a full refund of what was captured; an
 * authorization is never captured and is released by Razorpay). Never resurrects the payment.
 * One job per payment and event type: a capture reported after the authorization was handled
 * still gets its own reversal. A reversal that gave up (DEAD) is started again.
 * @returns {Promise<string|null>} JobStatus of the reversal: COMPLETED = already reversed
 */
async function enqueueLateChargeReversal(payment, event) {
	const suffix = event.type === GatewayCallbackTypes.PAYMENT_CAPTURED ? '' : `:${event.type}`;
	const { jobId, deduplicated } = await queue.enqueue(
		JobNames.PAYMENT_REVERSE_LATE_CHARGE,
		{ paymentId: payment._id, gatewayCode: payment.gatewayCode, gatewayRef: event.gatewayRef ?? payment.gatewayRef },
		{
			dedupeKey: `${JobNames.PAYMENT_REVERSE_LATE_CHARGE}:${payment._id}${suffix}`,
			maxAttempts: LATE_CHARGE_MAX_ATTEMPTS,
		}
	);
	if (!deduplicated) return JobStatus.QUEUED;
	const job = await queue.getJob(jobId);
	if (job?.status !== JobStatus.DEAD) return job?.status ?? null;
	return (await queue.retry(jobId)).status;
}

/** Marks the attempt the gateway kept pending with what finally happened to it. */
async function resolvePendingAttempt(paymentId, resolution, session) {
	const attempt = await PaymentAttempt.findOne({ paymentId, status: AttemptStatus.PENDING, resolution: null })
		.session(session)
		.lean()
		.exec();
	if (attempt) await paymentAttemptDBO.resolveAttempt(attempt._id, { resolution }, { session });
	return attempt;
}

// A paid method is recorded only for a payment that was paid (AUTHORIZED / CAPTURED): a failed or
// cancelled payment has nothing paid, and its attempts' methods are not stored (docs/CONTRACT.md 8.8).
const PAID_STATUSES = Object.freeze([PaymentStatus.AUTHORIZED, PaymentStatus.CAPTURED]);
const PAID_EVENT_TYPES = Object.freeze([
	GatewayCallbackTypes.PAYMENT_AUTHORIZED,
	GatewayCallbackTypes.PAYMENT_CAPTURED,
]);

/**
 * @private true when an answer that changes no status may still set the paid method: the payment
 * is paid and the acquirer reports a successful attempt. Every answer of a Razorpay order carries
 * the same order id, so a late `payment.failed` of an earlier attempt, or a late charge on a
 * FAILED / CANCELLED payment (being reversed), must not replace the method that was paid.
 */
function describesPaidAttempt(payment, reported) {
	return PAID_STATUSES.includes(payment.status) && PAID_EVENT_TYPES.includes(reported.type);
}

/**
 * @private the paid method an answer carries, prepared for storing (null: nothing new). A failure
 * to read the masters / services must not stop the answer from being applied: it is logged and
 * the paid method is skipped (a later answer brings it again).
 */
async function preparePaidMethod(payment, reported, ctx) {
	if (!reported?.paidMethod) return null;
	try {
		// The client CLASS's static code table only (no instance, no credentials, no call).
		const codeTable = GatewayFactory.clientClass(payment.gatewayCode);
		return await checkoutMethods.preparePaidMethod(payment, reported.paidMethod, codeTable);
	} catch (error) {
		extraLogger(
			ctx?.requestId,
			payment,
			{ message: 'paid method could not be prepared', error: error.message },
			StepStatus.PAID_METHOD_MISMATCH,
			'warn'
		);
		return null;
	}
}

/**
 * Applies a `payment.*` gateway event to a payment (docs/CONTRACT.md 8.5). The caller holds the
 * payment lock. Applying the same event again changes nothing (`ALREADY_FINAL`).
 *
 * @param {string} paymentId
 * @param {import('./gateways/IGatewayClient').NormalizedGatewayEvent} reported the event as the
 *        gateway reported it (the status mapping may turn it into another one)
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @param {{ fromCallback?: boolean }} [options] fromCallback: the event arrived as an inbound
 *        gateway callback (adds GATEWAY_CALLBACK_RECEIVED to the timeline)
 * @returns {Promise<import('./service').GatewayEventResult>}
 */
async function applyPaymentEvent(paymentId, reported, ctx, options = {}) {
	const payment = await paymentDBO.findPaymentById(paymentId);
	if (!payment) return notApplied(EventReason.PAYMENT_NOT_FOUND);
	const ids = { paymentId: payment._id };

	if (!PAYMENT_EVENT_TYPES.includes(reported.type)) return notApplied(EventReason.UNSUPPORTED_EVENT, ids);
	if (
		reported.gatewayCode !== payment.gatewayCode ||
		(reported.gatewayRef && reported.gatewayRef !== payment.gatewayRef)
	) {
		return notApplied(EventReason.GATEWAY_MISMATCH, ids);
	}
	// The gateway's status mapping may select another outcome path (docs/CONTRACT.md 8.6).
	const event = await statusResolution.resolvePaymentEvent(payment, reported, ctx);
	// The method the customer paid with (docs/CONTRACT.md 8.8): stored with a transition to
	// AUTHORIZED / CAPTURED below, or on its own when a successful attempt's answer changes no status
	// of a paid payment. Never changes the outcome.
	if (!event) {
		if (describesPaidAttempt(payment, reported)) {
			await checkoutMethods.recordPaidMethod(payment, await preparePaidMethod(payment, reported, ctx), ctx);
		}
		return notApplied(EventReason.KEPT_BY_STATUS_MAPPING, ids);
	}

	const now = new Date();
	const events = options.fromCallback
		? [
				{
					type: StepStatus.GATEWAY_CALLBACK_RECEIVED,
					gatewayCode: payment.gatewayCode,
					message: `${payment.gatewayCode} reported ${reported.type}`,
					data: { eventId: reported.eventId ?? null, type: reported.type },
				},
			]
		: [];
	let change = null;

	if (event.type === GatewayCallbackTypes.PAYMENT_AUTHORIZED && payment.status === PaymentStatus.PENDING) {
		change = {
			to: PaymentStatus.AUTHORIZED,
			set: { amountAuthorized: payment.amount, authorizedAt: now },
			event: {
				type: StepStatus.PAYMENT_AUTHORIZED,
				gatewayCode: payment.gatewayCode,
				message: `Payment authorized on ${payment.gatewayCode}`,
				data: { amount: payment.amount },
			},
			within: async (session) => {
				await resolvePendingAttempt(payment._id, AttemptResolution.SUCCESS, session);
				if (needsAutoCapture(payment)) await enqueueAutoCapture(payment._id, session);
			},
			webhook: { type: WebhookEventTypes.PAYMENT_AUTHORIZED },
		};
	} else if (
		event.type === GatewayCallbackTypes.PAYMENT_CAPTURED &&
		[PaymentStatus.PENDING, PaymentStatus.AUTHORIZED].includes(payment.status)
	) {
		const amountAuthorized = payment.status === PaymentStatus.AUTHORIZED ? payment.amountAuthorized : payment.amount;
		const reportedAmount = Number.isSafeInteger(event.amount) && event.amount > 0 ? event.amount : null;
		const amountCaptured = Math.min(reportedAmount ?? amountAuthorized, amountAuthorized);
		// A partial capture is booked as such. More than authorized, or no amount at all: the
		// authorized amount is booked, and the log and the timeline say so.
		const differs = reportedAmount !== amountAuthorized;
		if (differs) {
			extraLogger(
				ctx?.requestId,
				payment,
				{
					message: 'the captured amount the gateway reported is not the authorized amount',
					reportedAmount,
					amountAuthorized,
					amountCaptured,
				},
				StepStatus.GATEWAY_CALLBACK_RECEIVED,
				'warn'
			);
		}
		const settings = await getMerchantSettings(payment.merchantId);
		const fees = stateMachine.computeCaptureFees(amountCaptured, event.fee, settings.pricing);
		change = {
			to: PaymentStatus.CAPTURED,
			set: { amountAuthorized, amountCaptured, fees, capturedAt: now, authorizedAt: payment.authorizedAt ?? now },
			event: {
				type: StepStatus.PAYMENT_CAPTURED,
				gatewayCode: payment.gatewayCode,
				message:
					`Payment captured on ${payment.gatewayCode}` +
					(differs ? ' (the reported amount is not the authorized amount)' : ''),
				data: {
					amount: amountCaptured,
					gatewayFee: fees.gatewayFee,
					platformFee: fees.platformFee,
					...(differs ? { reportedAmount, amountAuthorized } : {}),
				},
			},
			capture: fees,
			within: (session) => resolvePendingAttempt(payment._id, AttemptResolution.SUCCESS, session),
			webhook: { type: WebhookEventTypes.PAYMENT_CAPTURED },
		};
	} else if (event.type === GatewayCallbackTypes.PAYMENT_FAILED && payment.status === PaymentStatus.PENDING) {
		const code = event.error?.code ?? GatewayErrorCode.GATEWAY_ERROR;
		const message = event.error?.message ?? `Payment failed on ${payment.gatewayCode}`;
		change = {
			to: PaymentStatus.FAILED,
			set: { failure: { code, message, gatewayCode: payment.gatewayCode, retryable: false }, failedAt: now },
			event: {
				type: StepStatus.PAYMENT_FAILED,
				gatewayCode: payment.gatewayCode,
				message: `Payment failed on ${payment.gatewayCode}: ${message}`,
				data: { errorCode: code },
			},
			within: (session) => resolvePendingAttempt(payment._id, AttemptResolution.FAILED, session),
			webhook: { type: WebhookEventTypes.PAYMENT_FAILED },
		};
	}

	if (!change) {
		const lateCharge =
			[GatewayCallbackTypes.PAYMENT_CAPTURED, GatewayCallbackTypes.PAYMENT_AUTHORIZED].includes(event.type) &&
			[PaymentStatus.FAILED, PaymentStatus.CANCELLED].includes(payment.status) &&
			payment.gatewayRef &&
			(!event.gatewayRef || event.gatewayRef === payment.gatewayRef);
		if (lateCharge) {
			const reversal = await enqueueLateChargeReversal(payment, event);
			extraLogger(
				ctx?.requestId,
				payment,
				{
					message: `${event.type} reported for a payment that is already final; reversal ${reversal}`,
					eventId: event.eventId,
				},
				StepStatus.GATEWAY_CALLBACK_RECEIVED,
				'warn'
			);
			return { ...notApplied(EventReason.ALREADY_FINAL, ids), reversal };
		}
		if (describesPaidAttempt(payment, reported)) {
			await checkoutMethods.recordPaidMethod(payment, await preparePaidMethod(payment, reported, ctx), ctx);
		}
		return notApplied(EventReason.ALREADY_FINAL, ids);
	}

	const paid = PAID_STATUSES.includes(change.to) ? await preparePaidMethod(payment, reported, ctx) : null;
	if (paid) {
		const within = change.within;
		change.set = { ...change.set, paidMethod: paid.paidMethod };
		change.within = async (session, updated) => {
			const extra = within ? await within(session, updated) : undefined;
			await checkoutMethods.writeMismatch(updated, paid, ctx, session);
			return extra;
		};
	}

	const updated = await stateMachine.transition(payment, { ...change, events }, ctx);
	if (!updated) return notApplied(EventReason.ALREADY_FINAL, ids);

	extraLogger(ctx?.requestId, updated, { eventType: event.type, eventId: event.eventId ?? null }, change.event.type);
	return applied(ids);
}

Object.assign(module.exports, {
	EventReason,
	applyPaymentEvent,
	eventFromStatusResult,
	notApplied,
	applied,
	needsAutoCapture,
});
