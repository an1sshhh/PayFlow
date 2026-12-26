const asyncResolution = require('./asyncResolution.js');
const { callGateway, isCredentialsUnavailable } = require('./gatewayCall.js');
const gatewayEvents = require('./gatewayEvents.js');
const { GatewayFactory } = require('./gateways/GatewayFactory.js');
const { resolveMerchantClient } = require('./gateways/merchantClients.js');
const { accountReference, callForPayment } = require('./merchantAccount.js');
const riskControls = require('./riskControls.js');
const { pendingTimingFor } = require('./sessionTimeout.js');
const stateMachine = require('./stateMachine.js');
const statusResolution = require('./statusResolution.js');
const config = require('../../config.js');
const ApiError = require('../../core/ApiError.js');
const { findActiveMerchantById, getMerchantSettings } = require('../../database/dbo/merchantDBO.js');
const paymentAttemptDBO = require('../../database/dbo/paymentAttemptDBO.js');
const paymentDBO = require('../../database/dbo/paymentDBO.js');
const refundDBO = require('../../database/dbo/refundDBO.js');
const { withTransaction } = require('../../database/index.js');
const Payment = require('../../database/models/payment.js');
const PaymentEvent = require('../../database/models/paymentEvent.js');
const { lockManager, lockKey } = require('../../shared/lock/index.js');
const { recordActivity } = require('../../shared/utils/activity.js');
const { systemContext } = require('../../shared/utils/context.js');
const { newId } = require('../../shared/utils/ids.js');
const { extraLogger } = require('../../shared/utils/logger.js');
const { formatMinor } = require('../../shared/utils/money.js');
const { parsePagination, parseSort, paginate, dateRangeFilter } = require('../../shared/utils/pagination.js');
const { ok, created, fail, unwrap, page: pageResult } = require('../../shared/utils/serviceResult.js');
const { ActivityActions, ActivityResourceTypes } = require('../../types/activityActions.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');
const { ErrorCodes } = require('../../types/errorCodes.js');
const {
	AttemptResolution,
	AttemptStatus,
	GatewayErrorCode,
	GatewayOperation,
	GatewayOutcome,
	GatewayTxnStatus,
	PaymentFailureCode,
} = require('../../types/gatewayOutcome.js');
const { JobStatus } = require('../../types/jobNames.js');
const { CaptureMode } = require('../../types/paymentMethods.js');
const { PaymentStatus } = require('../../types/paymentStatus.js');
const { hasMerchantAccess } = require('../../types/permissions.js');
const { RefundStatus } = require('../../types/refundStatus.js');
const { ActorType } = require('../../types/roles.js');
const { StepStatus } = require('../../types/stepStatus.js');
const { GatewayCallbackTypes, WebhookEventTypes } = require('../../types/webhookTypes.js');
const { acquirerReturnUrl, checkoutRedirect } = require('../checkout/token.js');
const merchantRiskSettings = require('../merchant/riskSettings.js');
const refundService = require('../refund/service.js');
const routingService = require('../routing/service.js');

/**
 * Payment lifecycle (docs/CONTRACT.md sections 8, 13.8, 13.15): create with smart routing and
 * automatic fallback, capture, cancel (void), sync, listing and detail, and the application of
 * late gateway answers.
 *
 * Shape of every mutation: payment lock -> read -> gateway call -> ONE state machine transition
 * (stateMachine.transition: guarded update + timeline + ledger + webhook in one transaction).
 * Gateway calls are never made inside a transaction.
 */

const PANEL_SORT_FIELDS = ['createdAt', 'amount', 'status'];

const STATUS_MESSAGES = Object.freeze({
	[PaymentStatus.CAPTURED]: 'Payment captured',
	[PaymentStatus.AUTHORIZED]: 'Payment authorized',
	[PaymentStatus.PENDING]: 'Payment pending',
	[PaymentStatus.FAILED]: 'Payment failed',
	[PaymentStatus.CANCELLED]: 'Payment cancelled',
});

const lockOptions = () => ({ ttlMs: config.payments.lockTtlMs, waitMs: config.payments.lockWaitMs });

const escapeRegExp = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function paymentNotFound(paymentId) {
	return fail(HttpStatus.NOT_FOUND, 'Payment not found', ErrorCodes.NOT_FOUND, { resource: 'Payment', id: paymentId });
}

function invalidState(payment, message) {
	return fail(HttpStatus.CONFLICT, message, ErrorCodes.INVALID_PAYMENT_STATE, { status: payment.status });
}

function gatewayFailure(action, payment, result) {
	return fail(
		HttpStatus.BAD_GATEWAY,
		`${payment.gatewayCode} could not ${action} the payment: ${result.error?.message ?? 'no answer'}`,
		ErrorCodes.GATEWAY_ERROR,
		{
			gatewayCode: payment.gatewayCode,
			errorCode: result.error?.code ?? GatewayErrorCode.GATEWAY_ERROR,
			retryable: result.retryable,
		}
	);
}

/** Activity log entry for payment actions started by a panel user (never for API keys or jobs). */
async function recordPanelActivity(ctx, action, payment, description, metadata = {}) {
	if (ctx?.actor?.type !== ActorType.USER) return;
	await recordActivity({
		ctx,
		action,
		resourceType: ActivityResourceTypes.PAYMENT,
		resourceId: payment._id,
		merchantId: payment.merchantId,
		description,
		metadata: { amount: payment.amount, currency: payment.currency, status: payment.status, ...metadata },
	});
}

/** The part of a RoutingDecision that is kept on the payment (docs/CONTRACT.md 7.4). */
function routingSnapshot(decision) {
	return {
		strategy: decision.strategy ?? null,
		source: decision.source ?? null,
		ruleId: decision.ruleId ?? null,
		ruleName: decision.ruleName ?? null,
		selected: decision.selected ?? decision.candidates?.[0]?.gatewayCode ?? null,
		candidates: (decision.candidates ?? []).map((candidate) => ({
			gatewayCode: candidate.gatewayCode,
			rank: candidate.rank,
			score: candidate.score,
			successRate: candidate.successRate,
			estimatedFee: candidate.estimatedFee,
			healthStatus: candidate.healthStatus,
		})),
		rejected: (decision.rejected ?? []).map((item) => ({ gatewayCode: item.gatewayCode, reason: item.reason })),
		decidedAt: decision.decidedAt ?? new Date().toISOString(),
	};
}

/** What the gateway answered, in the shape stored on the PaymentAttempt. */
function attemptResultFields(result, status) {
	return {
		status,
		gatewayRef: result.gatewayRef ?? null,
		error: result.error
			? { code: result.error.code, message: result.error.message ?? '', retryable: Boolean(result.retryable) }
			: null,
		latencyMs: result.latencyMs ?? null,
		rawResponse: result.raw ?? null,
		completedAt: new Date(),
	};
}

/** Feeds an attempt's outcome back to routing. A metrics problem must never fail a payment. */
async function reportAttemptOutcome(payment, attempt, result, ctx) {
	try {
		await routingService.reportOutcome({
			gatewayCode: attempt.gatewayCode,
			method: payment.method,
			outcome: result.outcome,
			retryable: result.retryable,
			errorCode: result.error?.code ?? null,
			latencyMs: result.latencyMs ?? 0,
			amount: payment.amount,
			paymentId: payment._id,
			attemptId: attempt._id,
		});
	} catch (error) {
		extraLogger(
			ctx.requestId,
			payment,
			{ message: 'attempt outcome could not be reported to routing', gatewayCode: attempt.gatewayCode, error },
			StepStatus.UNHANDLED_ERROR,
			'error'
		);
	}
}

/**
 * CREATED -> FAILED. Returns the payment as it is afterwards (the failed payment, or - when
 * somebody else moved it meanwhile - whatever it has become).
 */
async function failPayment(payment, failure, ctx, extra = {}) {
	const updated = await stateMachine.transition(
		payment,
		{
			to: PaymentStatus.FAILED,
			set: { ...extra.set, failure, failedAt: new Date() },
			events: extra.events,
			event: {
				type: StepStatus.PAYMENT_FAILED,
				gatewayCode: failure.gatewayCode,
				attemptId: extra.attemptId ?? null,
				message: `Payment failed: ${failure.message}`,
				data: { errorCode: failure.code, retryable: failure.retryable },
			},
			within: extra.within,
			webhook: { type: WebhookEventTypes.PAYMENT_FAILED },
		},
		ctx
	);
	if (!updated) return paymentDBO.findPaymentById(payment._id);
	extraLogger(ctx.requestId, updated, { errorCode: failure.code }, StepStatus.PAYMENT_FAILED, 'warn');
	return updated;
}

/**
 * Starts attempt `sequence`: stores the PaymentAttempt, counts it on the payment and writes
 * ATTEMPT_STARTED - before the gateway is called, so a crash can never leave a call that nobody
 * knows about.
 * @param {{ credentialId: string, fingerprint: string }|null} [acquirerAccount] the merchant's
 *        account the attempt is sent with (null: the merchant has no usable credentials right now)
 * @returns {Promise<{ payment: object, attempt: object }|null>} null when the payment is no longer CREATED
 */
async function startAttempt(payment, candidate, sequence, capture, ctx, acquirerAccount = null) {
	const attemptId = newId('paymentAttempt');
	return withTransaction(async (session) => {
		// The payment carries the account and the mapped answer of its latest attempt (the one that
		// decides it): a fallback starts without the previous attempt's acquirer code and status code
		// (they stay on that attempt's STATUS_MAPPED / STATUS_MAPPING_FAILED event).
		const updated = await paymentDBO.updatePaymentFields(
			payment._id,
			{
				inc: { attemptCount: 1 },
				set: { acquirerAccount, acquirerCode: null, statusCode: null, statusMessage: null, supplierMessage: null },
			},
			{ session, expectedStatus: PaymentStatus.CREATED }
		);
		if (!updated) return null;
		const attempt = await paymentAttemptDBO.createAttempt(
			{
				_id: attemptId,
				paymentId: payment._id,
				merchantId: payment.merchantId,
				gatewayCode: candidate.gatewayCode,
				sequence,
				isFallback: sequence > 1,
				routingRank: candidate.rank ?? sequence,
				routingScore: candidate.score ?? null,
				status: AttemptStatus.INITIATED,
				amount: payment.amount,
				currency: payment.currency,
				method: payment.method,
				capture,
				acquirerAccount,
			},
			{ session }
		);
		await stateMachine.recordEvent(
			updated,
			{
				type: StepStatus.ATTEMPT_STARTED,
				gatewayCode: candidate.gatewayCode,
				attemptId,
				message: `Attempt ${sequence} started on ${candidate.gatewayCode}`,
				data: { sequence, isFallback: sequence > 1, rank: candidate.rank ?? sequence },
			},
			ctx,
			{ session }
		);
		return { payment: updated, attempt };
	});
}

/**
 * The gateway accepted the payment but PayFlow could not record it (the payment left CREATED
 * while the gateway was working). The charge must not stay: it is voided, and if that does not
 * work right now the resolve job keeps trying.
 */
async function reverseOrphanedCharge(payment, attempt, result, ctx) {
	extraLogger(
		ctx.requestId,
		payment,
		{
			message: 'gateway success could not be applied; reversing',
			attemptId: attempt._id,
			gatewayRef: result.gatewayRef,
		},
		StepStatus.VOID_FAILED,
		'error'
	);
	const voided = await callForPayment(
		payment,
		GatewayOperation.VOID,
		ctx,
		(client) =>
			client.voidPayment(ctx.requestId, {
				paymentId: payment._id,
				merchantId: payment.merchantId,
				gatewayRef: result.gatewayRef,
				currency: payment.currency,
				simulate: null,
			}),
		{ gatewayCode: attempt.gatewayCode, expected: attempt.acquirerAccount ?? null }
	);
	if (voided.outcome === GatewayOutcome.SUCCESS) {
		await paymentAttemptDBO.updateAttempt(attempt._id, attemptResultFields(result, AttemptStatus.SUCCESS));
		await paymentAttemptDBO.resolveAttempt(attempt._id, { resolution: AttemptResolution.VOIDED });
	} else {
		await paymentAttemptDBO.updateAttempt(attempt._id, {
			...attemptResultFields(result, AttemptStatus.TIMEOUT),
			gatewayRef: result.gatewayRef ?? null,
		});
		await asyncResolution.enqueueAttemptResolution(payment._id, attempt._id, { delayMs: 0 });
	}
	return paymentDBO.findPaymentById(payment._id);
}

/** Gateway said SUCCESS: CREATED -> CAPTURED (auto capture) or CREATED -> AUTHORIZED (manual). */
async function completeAuthorization(payment, attempt, result, capture, settings, ctx) {
	const now = new Date();
	const gatewayCode = attempt.gatewayCode;
	const base = { gatewayCode, gatewayRef: result.gatewayRef, amountAuthorized: payment.amount, authorizedAt: now };
	const attemptEvent = {
		type: StepStatus.ATTEMPT_SUCCEEDED,
		gatewayCode,
		attemptId: attempt._id,
		message: `Attempt ${attempt.sequence} succeeded on ${gatewayCode}`,
		data: { gatewayCode, latencyMs: result.latencyMs, gatewayRef: result.gatewayRef },
	};
	const within = (session) =>
		paymentAttemptDBO.updateAttempt(attempt._id, attemptResultFields(result, AttemptStatus.SUCCESS), { session });

	let change;
	if (capture) {
		const fees = stateMachine.computeCaptureFees(payment.amount, result.fee, settings.pricing);
		change = {
			to: PaymentStatus.CAPTURED,
			set: { ...base, amountCaptured: payment.amount, fees, capturedAt: now },
			capture: fees,
			event: {
				type: StepStatus.PAYMENT_CAPTURED,
				gatewayCode,
				attemptId: attempt._id,
				message: `Payment captured on ${gatewayCode}`,
				data: { amount: payment.amount, gatewayFee: fees.gatewayFee, platformFee: fees.platformFee },
			},
			webhook: { type: WebhookEventTypes.PAYMENT_CAPTURED },
		};
	} else {
		change = {
			to: PaymentStatus.AUTHORIZED,
			set: base,
			event: {
				type: StepStatus.PAYMENT_AUTHORIZED,
				gatewayCode,
				attemptId: attempt._id,
				message: `Payment authorized on ${gatewayCode}`,
				data: { amount: payment.amount },
			},
			webhook: { type: WebhookEventTypes.PAYMENT_AUTHORIZED },
		};
	}

	const updated = await stateMachine.transition(payment, { ...change, events: [attemptEvent], within }, ctx);
	if (!updated) return reverseOrphanedCharge(payment, attempt, result, ctx);
	extraLogger(ctx.requestId, updated, { gatewayCode, attempt: attempt.sequence }, change.event.type);
	return updated;
}

/**
 * What the customer has to do to finish a PENDING payment, as stored on the payment and returned
 * to the merchant: a gateway that needs the hosted checkout page gets a short-lived signed link.
 * The link expires with the payment's session timeout when the merchant's acquirer entry sets one
 * (at `pendingExpiresAt`), else config.checkout.tokenTtlSec after it is issued. null = nothing to
 * do; an answer PayFlow cannot act on never gets here (isUsableNextAction).
 * @param {object} payment
 * @param {import('./gateways/IGatewayClient').NextAction|null} nextAction from the GatewayResult
 * @param {{ sessionTimeoutSec: number|null, pendingExpiresAt: Date }} [timing] sessionTimeout.pendingTimingFor()
 * @returns {{ type: string, url: string, expiresAt: Date }|null}
 */
function buildNextAction(payment, nextAction, timing = null) {
	if (!nextAction) return null;
	if (nextAction.type === 'hosted_checkout') {
		return checkoutRedirect(payment._id, { expiresAt: timing?.sessionTimeoutSec ? timing.pendingExpiresAt : null });
	}
	return { type: 'redirect', url: nextAction.url, expiresAt: nextAction.expiresAt ?? null };
}

/** @returns {boolean} false when the gateway asks the customer for something PayFlow cannot offer */
function isUsableNextAction(nextAction) {
	if (!nextAction || nextAction.type === 'hosted_checkout') return true;
	return nextAction.type === 'redirect' && URL.canParse(nextAction.url);
}

/**
 * Gateway said PENDING with a next action PayFlow does not know: nobody could ever pay it, so the
 * payment is not left waiting. It is reversed at the gateway (or by the resolve job when that does
 * not work right now) and FAILED. Not tried on another gateway: this is a fault of the client. The
 * payment keeps the gateway reference: the customer may still approve what the gateway asked for, so
 * the late-charge watch looks after it like after any closed payment.
 */
async function refuseNextAction(payment, attempt, result, ctx) {
	const { gatewayCode } = attempt;
	extraLogger(
		ctx.requestId,
		payment,
		{
			message: 'the gateway client answered PENDING with a next action PayFlow cannot use; reversing',
			gatewayCode,
			attemptId: attempt._id,
			nextActionType: String(result.nextAction.type),
		},
		StepStatus.ATTEMPT_FAILED,
		'error'
	);
	await reverseOrphanedCharge(payment, attempt, result, ctx);
	const failure = {
		code: GatewayErrorCode.GATEWAY_ERROR,
		message: `${gatewayCode} asked for a customer step that is not supported`,
		gatewayCode,
		retryable: false,
	};
	return failPayment(payment, failure, ctx, {
		attemptId: attempt._id,
		set: { gatewayCode, gatewayRef: result.gatewayRef ?? null },
	});
}

/**
 * Gateway said PENDING: CREATED -> PENDING; the callback or the poll job finishes the payment.
 * The session timeout of the merchant's acquirer entry for the gateway the payment is PENDING on
 * (the attempt's: the fallback gateway when one was used) is copied onto the payment here, once:
 * `sessionTimeoutSec` and `pendingExpiresAt` (sessionTimeout.js). Later edits of the entry do not
 * change it.
 */
async function markPending(payment, attempt, result, ctx) {
	const gatewayCode = attempt.gatewayCode;
	const timing = await pendingTimingFor(payment, gatewayCode, ctx);
	const updated = await stateMachine.transition(
		payment,
		{
			to: PaymentStatus.PENDING,
			set: {
				gatewayCode,
				gatewayRef: result.gatewayRef,
				nextAction: buildNextAction(payment, result.nextAction, timing),
				sessionTimeoutSec: timing.sessionTimeoutSec,
				pendingExpiresAt: timing.pendingExpiresAt,
			},
			events: [
				{
					type: StepStatus.ATTEMPT_PENDING,
					gatewayCode,
					attemptId: attempt._id,
					message: `Attempt ${attempt.sequence} is pending on ${gatewayCode}`,
					data: { gatewayCode, latencyMs: result.latencyMs, gatewayRef: result.gatewayRef },
				},
			],
			event: {
				type: StepStatus.PAYMENT_PENDING,
				gatewayCode,
				attemptId: attempt._id,
				message: `Payment is pending on ${gatewayCode}`,
				data: {
					gatewayRef: result.gatewayRef,
					sessionTimeoutSec: timing.sessionTimeoutSec,
					pendingExpiresAt: timing.pendingExpiresAt,
				},
			},
			within: async (session) => {
				await paymentAttemptDBO.updateAttempt(attempt._id, attemptResultFields(result, AttemptStatus.PENDING), {
					session,
				});
				await asyncResolution.enqueuePendingPoll(payment._id, { session, maxAgeMs: timing.maxAgeMs });
			},
			webhook: { type: WebhookEventTypes.PAYMENT_PENDING },
		},
		ctx
	);
	if (!updated) return reverseOrphanedCharge(payment, attempt, result, ctx);
	extraLogger(ctx.requestId, updated, { gatewayCode, attempt: attempt.sequence }, StepStatus.PAYMENT_PENDING);
	return updated;
}

/**
 * A TIMEOUT or a retryable failure: the attempt is closed, the payment stays CREATED and the next
 * candidate (if any) is tried. A timed-out attempt also gets its `payment.resolve_timeout` job.
 */
async function recordRetryableAttempt(payment, attempt, result, nextCandidate, ctx) {
	const timedOut = result.outcome === GatewayOutcome.TIMEOUT;
	const errorCode =
		result.error?.code ?? (timedOut ? GatewayErrorCode.GATEWAY_TIMEOUT : GatewayErrorCode.GATEWAY_ERROR);
	const step = timedOut ? StepStatus.ATTEMPT_TIMEOUT : StepStatus.ATTEMPT_FAILED;

	await withTransaction(async (session) => {
		await paymentAttemptDBO.updateAttempt(
			attempt._id,
			attemptResultFields(result, timedOut ? AttemptStatus.TIMEOUT : AttemptStatus.FAILED),
			{ session }
		);
		await stateMachine.recordEvent(
			payment,
			{
				type: step,
				gatewayCode: attempt.gatewayCode,
				attemptId: attempt._id,
				message: timedOut
					? `Attempt ${attempt.sequence} timed out on ${attempt.gatewayCode}`
					: `Attempt ${attempt.sequence} failed on ${attempt.gatewayCode}: ${result.error?.message ?? errorCode}`,
				data: { gatewayCode: attempt.gatewayCode, errorCode, latencyMs: result.latencyMs, retryable: true },
			},
			ctx,
			{ session }
		);
		if (timedOut) await asyncResolution.enqueueAttemptResolution(payment._id, attempt._id, { session });
		if (nextCandidate) {
			await stateMachine.recordEvent(
				payment,
				{
					type: StepStatus.FALLBACK_TRIGGERED,
					gatewayCode: nextCandidate.gatewayCode,
					attemptId: attempt._id,
					message: `Falling back from ${attempt.gatewayCode} to ${nextCandidate.gatewayCode}`,
					data: { fromGateway: attempt.gatewayCode, toGateway: nextCandidate.gatewayCode, reason: errorCode },
				},
				ctx,
				{ session }
			);
		}
	});

	extraLogger(ctx.requestId, payment, { gatewayCode: attempt.gatewayCode, errorCode }, step, 'warn');
	if (nextCandidate) {
		extraLogger(
			ctx.requestId,
			payment,
			{ fromGateway: attempt.gatewayCode, toGateway: nextCandidate.gatewayCode, reason: errorCode },
			StepStatus.FALLBACK_TRIGGERED,
			'warn'
		);
	}
	return errorCode;
}

/**
 * Routing + the attempt loop of a new payment (docs/CONTRACT.md 8.2, steps 3 and 4). Runs under
 * the payment lock. Returns the payment in its resulting state.
 */
async function processNewPayment(created, input, settings, ctx) {
	let payment = created;
	const capture = payment.captureMode === CaptureMode.AUTO;
	const noGateway = (message) => ({
		code: PaymentFailureCode.NO_GATEWAY_AVAILABLE,
		message,
		gatewayCode: null,
		retryable: true,
	});

	let decision;
	try {
		decision = unwrap(
			await routingService.rankGateways(
				{
					merchantId: payment.merchantId,
					amount: payment.amount,
					currency: payment.currency,
					method: payment.method,
					cardNetwork: input.methodDetails?.cardNetwork ?? null,
					preferredGateway: input.routing?.preferredGateway ?? null,
					excludeGateways: input.routing?.excludeGateways ?? [],
					paymentId: payment._id,
				},
				ctx
			)
		);
	} catch (error) {
		extraLogger(ctx.requestId, payment, { message: 'routing failed', error }, StepStatus.ROUTING_DECIDED, 'error');
		return failPayment(payment, noGateway('No payment gateway could be selected for this payment'), ctx);
	}

	const candidates = decision.candidates ?? [];
	const snapshot = routingSnapshot(decision);
	payment = await withTransaction(async (session) => {
		const updated = await paymentDBO.updatePaymentFields(
			payment._id,
			{ set: { routing: snapshot } },
			{ session, expectedStatus: PaymentStatus.CREATED }
		);
		if (!updated) return null;
		await stateMachine.recordEvent(
			updated,
			{
				type: StepStatus.ROUTING_DECIDED,
				gatewayCode: snapshot.selected,
				message: snapshot.selected
					? `Routing selected ${snapshot.selected} (${snapshot.strategy})`
					: 'Routing found no gateway for this payment',
				data: {
					strategy: snapshot.strategy,
					source: snapshot.source,
					ruleId: snapshot.ruleId,
					candidates: snapshot.candidates.map((candidate) => candidate.gatewayCode),
					rejected: snapshot.rejected,
				},
			},
			ctx,
			{ session }
		);
		return updated;
	});
	if (!payment) return paymentDBO.findPaymentById(created._id);
	extraLogger(
		ctx.requestId,
		payment,
		{ strategy: snapshot.strategy, source: snapshot.source, selected: snapshot.selected },
		StepStatus.ROUTING_DECIDED
	);

	if (candidates.length === 0) {
		return failPayment(payment, noGateway('No payment gateway is available for this payment'), ctx);
	}

	const configured = Math.min(
		settings.routing?.maxAttempts ?? config.payments.maxAttempts,
		config.payments.maxAttempts
	);
	const maxAttempts =
		settings.routing?.fallbackEnabled === false ? 1 : Math.max(1, Math.min(configured, candidates.length));

	let last = null;
	for (let index = 0; index < maxAttempts; index++) {
		const candidate = candidates[index];
		const nextCandidate = index + 1 < maxAttempts ? candidates[index + 1] : null;

		// The merchant's own account with this acquirer (routing checked its entry; it may have been
		// disabled since: then the attempt fails retryable without a call, and the next one is tried).
		const resolved = await resolveMerchantClient(candidate.gatewayCode, payment.merchantId);
		const started = await startAttempt(
			payment,
			candidate,
			index + 1,
			capture,
			ctx,
			resolved.ok ? accountReference(resolved.account) : null
		);
		if (!started) return paymentDBO.findPaymentById(created._id);
		payment = started.payment;
		const { attempt } = started;

		const answer = await callGateway(
			candidate.gatewayCode,
			GatewayOperation.AUTHORIZE,
			ctx.requestId,
			(client) =>
				client.authorize(ctx.requestId, {
					paymentId: payment._id,
					attemptId: attempt._id,
					merchantId: payment.merchantId,
					amount: payment.amount,
					currency: payment.currency,
					method: payment.method,
					methodDetails: payment.methodDetails,
					capture,
					simulate: payment.simulate,
					// For acquirers that take the payment on their own page.
					returnUrl: acquirerReturnUrl(payment._id),
					customer: payment.customer,
					description: payment.description,
					orderId: payment.orderId,
				}),
			{ merchantId: payment.merchantId, paymentId: payment._id, resolved }
		);
		// Routing learns what the acquirer did (not a call that was never made for want of the
		// merchant's credentials); the payment follows the gateway's status mapping.
		if (!isCredentialsUnavailable(answer)) await reportAttemptOutcome(payment, attempt, answer, ctx);
		const result = await statusResolution.resolvePaymentResult(
			payment,
			answer,
			ctx,
			statusResolution.AnswerSite.AUTHORIZE,
			{ capture, attemptId: attempt._id }
		);

		if (result.outcome === GatewayOutcome.SUCCESS) {
			return completeAuthorization(payment, attempt, result, capture, settings, ctx);
		}
		if (result.outcome === GatewayOutcome.PENDING) {
			if (!isUsableNextAction(result.nextAction)) return refuseNextAction(payment, attempt, result, ctx);
			return markPending(payment, attempt, result, ctx);
		}
		if (result.outcome === GatewayOutcome.FAILED && !result.retryable) {
			// A decline is a decision about this payment: it is never retried on another gateway.
			const code = result.error?.code ?? GatewayErrorCode.GATEWAY_ERROR;
			const message = result.error?.message ?? 'The payment was declined';
			return failPayment(payment, { code, message, gatewayCode: candidate.gatewayCode, retryable: false }, ctx, {
				attemptId: attempt._id,
				events: [
					{
						type: StepStatus.ATTEMPT_FAILED,
						gatewayCode: candidate.gatewayCode,
						attemptId: attempt._id,
						message: `Attempt ${attempt.sequence} was declined by ${candidate.gatewayCode}: ${message}`,
						data: {
							gatewayCode: candidate.gatewayCode,
							errorCode: code,
							latencyMs: result.latencyMs,
							retryable: false,
						},
					},
				],
				within: (session) =>
					paymentAttemptDBO.updateAttempt(attempt._id, attemptResultFields(result, AttemptStatus.FAILED), {
						session,
					}),
			});
		}

		const errorCode = await recordRetryableAttempt(payment, attempt, result, nextCandidate, ctx);
		last = { gatewayCode: candidate.gatewayCode, errorCode, message: result.error?.message ?? errorCode };
	}

	const attemptsMade = payment.attemptCount;
	const failure =
		attemptsMade <= 1
			? { code: last.errorCode, message: last.message, gatewayCode: last.gatewayCode, retryable: true }
			: {
					code: PaymentFailureCode.ALL_GATEWAYS_FAILED,
					message: `All ${attemptsMade} gateways that were tried failed; the last error was ${last.errorCode}`,
					gatewayCode: last.gatewayCode,
					retryable: true,
				};
	return failPayment(payment, failure, ctx);
}

/**
 * Inserts a new payment (CREATED) with its PAYMENT_CREATED event, in one transaction. A payment
 * that reached velocity thresholds also gets its VELOCITY_THRESHOLD_REACHED event and one
 * activity entry `payment.velocity_threshold_reached` there.
 * @returns {Promise<object>} the payment (lean)
 */
async function insertPayment(merchantId, input, { currency, captureMode }, thresholds, ctx) {
	const createdPayment = await withTransaction(async (session) => {
		const [doc] = await Payment.create(
			[
				{
					merchantId,
					orderId: input.orderId || null,
					amount: input.amount,
					currency,
					status: PaymentStatus.CREATED,
					method: input.method,
					methodDetails: input.methodDetails ?? {},
					captureMode,
					customer: input.customer ?? {},
					description: input.description || null,
					metadata: input.metadata ?? {},
					idempotencyKey: ctx.idempotencyKey ?? null,
					source: ctx.source,
					createdBy: stateMachine.actorOf(ctx),
					simulate: config.simulator.allowHints ? (input.simulate ?? null) : null,
					returnUrl: input.returnUrl || null,
				},
			],
			{ session }
		);
		const payment = doc.toObject();
		await stateMachine.recordEvent(
			payment,
			{
				type: StepStatus.PAYMENT_CREATED,
				toStatus: PaymentStatus.CREATED,
				message: `Payment of ${formatMinor(payment.amount, payment.currency)} created`,
				data: { amount: payment.amount, currency, method: payment.method, captureMode, source: ctx.source },
			},
			ctx,
			{ session }
		);
		if (thresholds.length > 0) {
			const message = riskControls.thresholdMessage(thresholds, currency);
			await stateMachine.recordEvent(
				payment,
				{ type: StepStatus.VELOCITY_THRESHOLD_REACHED, message, data: { thresholds } },
				ctx,
				{ session }
			);
			await recordActivity({
				ctx,
				session,
				action: ActivityActions.PAYMENT_VELOCITY_THRESHOLD_REACHED,
				resourceType: ActivityResourceTypes.PAYMENT,
				resourceId: payment._id,
				merchantId,
				description: `Payment ${payment._id}: ${message}`,
				metadata: { amount: payment.amount, currency, method: payment.method, thresholds },
			});
		}
		return payment;
	});
	extraLogger(
		ctx.requestId,
		createdPayment,
		{ method: createdPayment.method, captureMode: createdPayment.captureMode },
		StepStatus.PAYMENT_CREATED
	);
	if (thresholds.length > 0) {
		extraLogger(ctx.requestId, createdPayment, { thresholds }, StepStatus.VELOCITY_THRESHOLD_REACHED, 'warn');
	}
	return createdPayment;
}

/**
 * The payment an earlier request with the same Idempotency-Key created. The middleware replays
 * finished requests; this covers the ones it has no answer for (the process died, a 5xx, an
 * expired lock), so that a retry never creates a second payment.
 * @returns {Promise<{ payment: object, repeated: true }|object|null>} null: the key is new; a
 *          failed ServiceResult (422 IDEMPOTENCY_KEY_REUSED) when the earlier payment is another one
 * @throws {ApiError} 409 IDEMPOTENCY_IN_PROGRESS while the earlier payment is still CREATED
 */
async function findRepeatedPayment(merchantId, input, currency, ctx) {
	const since = new Date(Date.now() - config.idempotency.ttlMs);
	const payment = await paymentDBO.findPaymentByIdempotencyKey(merchantId, ctx.idempotencyKey, since);
	if (!payment) return null;
	const same =
		payment.amount === input.amount &&
		payment.currency === currency &&
		payment.method === input.method &&
		payment.orderId === (input.orderId || null);
	if (!same) {
		return fail(
			HttpStatus.UNPROCESSABLE_ENTITY,
			'The Idempotency-Key was already used for a different payment. Use a new key for a new payment.',
			ErrorCodes.IDEMPOTENCY_KEY_REUSED,
			{ paymentId: payment._id }
		);
	}
	if (payment.status === PaymentStatus.CREATED) {
		throw new ApiError(
			HttpStatus.CONFLICT,
			'The payment of this Idempotency-Key is still being processed. Retry shortly.',
			ErrorCodes.IDEMPOTENCY_IN_PROGRESS,
			{ paymentId: payment._id },
			{ 'Retry-After': '1' }
		);
	}
	return { payment, repeated: true };
}

/**
 * Checks a new payment (amount limits, then the risk controls of section 8.9: monitoring rules,
 * velocity limits) and inserts it. While the merchant's velocity limits apply, the check and the
 * insert hold the merchant's velocity lock (a refused payment is failed inside it too, so it never
 * counts toward a total).
 * @returns {Promise<{ payment: object, refused: boolean }|object>} or a failed ServiceResult
 *          (422 AMOUNT_OUT_OF_RANGE; nothing is stored)
 */
async function admitPayment(merchantId, input, { settings, currency, captureMode }, ctx) {
	const { minAmount, maxAmount } = settings.limits;
	if (input.amount < minAmount || input.amount > maxAmount) {
		return fail(
			HttpStatus.UNPROCESSABLE_ENTITY,
			`amount must be between ${formatMinor(minAmount, currency)} and ${formatMinor(maxAmount, currency)}`,
			ErrorCodes.AMOUNT_OUT_OF_RANGE,
			{ minAmount, maxAmount }
		);
	}

	const risk = await merchantRiskSettings.loadRiskSettings(merchantId);
	const draft = {
		merchantId,
		amount: input.amount,
		currency,
		method: input.method,
		methodDetails: input.methodDetails ?? {},
		customer: input.customer ?? {},
	};
	const rule = riskControls.evaluateRules(risk.monitoringRules, draft, ctx);
	const velocityApplies = riskControls.limitsApply(risk.velocityLimits, currency);
	const admit = async () => {
		const velocity =
			!rule && velocityApplies
				? await riskControls.checkVelocity(risk.velocityLimits, draft)
				: { refusal: null, thresholds: [] };
		const inserted = await insertPayment(merchantId, input, { currency, captureMode }, velocity.thresholds, ctx);
		if (!rule && !velocity.refusal) return { payment: inserted, refused: false };
		const refusal = riskControls.refusalOf({ rule, velocity: velocity.refusal }, currency);
		extraLogger(ctx.requestId, inserted, { failure: refusal.failure.details }, refusal.event.type, 'warn');
		const failed = await failPayment(inserted, refusal.failure, ctx, { events: [refusal.event] });
		return { payment: failed, refused: true };
	};
	return velocityApplies ? lockManager.withLock(lockKey.merchantVelocity(merchantId), admit, lockOptions()) : admit();
}

/**
 * Creates a payment and processes it: routing, primary gateway, automatic fallback
 * (docs/CONTRACT.md 8.2). Used by `POST /api/v1/payments` and `POST /core/payments`.
 *
 * A declined or failed payment is NOT a failure of this function: the result is `201` with the
 * payment in status FAILED and `failure` set. A repeated Idempotency-Key gives the payment the
 * first request created, in its current state.
 *
 * @param {string} merchantId
 * @param {object} input validated CreatePaymentInput (src/schema/payment.js)
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<{ success: boolean, statusCode: number, message: string, data: object|null }>}
 *          201 -> Payment (CAPTURED | AUTHORIZED | PENDING | FAILED); fails with 422 AMOUNT_OUT_OF_RANGE,
 *          403 MERCHANT_SUSPENDED, 422 IDEMPOTENCY_KEY_REUSED,
 *          503 GATEWAY_NOT_CONFIGURED (no usable gateway client is registered at all). A merchant
 *          without a usable acquirer entry gets a FAILED payment (routing: NO_MERCHANT_ACQUIRER); a payment
 *          the merchant's risk controls refuse is a FAILED payment too (RISK_RULE_BLOCKED,
 *          VELOCITY_LIMIT_EXCEEDED; no gateway call). 409 RESOURCE_LOCKED when the merchant's velocity
 *          lock (or the lock of the Idempotency-Key) stays busy longer than config.payments.lockWaitMs
 *          (nothing is stored).
 * @throws {ApiError} 409 IDEMPOTENCY_IN_PROGRESS while the payment of the same key is being created
 */
async function createPayment(merchantId, input, ctx) {
	const configured = GatewayFactory.listConfiguredCodes();
	if (configured.length === 0) {
		// Not a payment failure: the platform has no acquirer client it can use at all (clients whose
		// merchants bring their own credentials always count). Nothing is stored.
		const acquirers = Object.fromEntries(
			GatewayFactory.listClients().map((client) => [client.code, client.configurationStatus()?.status ?? 'unknown'])
		);
		return fail(
			HttpStatus.SERVICE_UNAVAILABLE,
			'No payment gateway is configured on this PayFlow installation',
			ErrorCodes.GATEWAY_NOT_CONFIGURED,
			{ gateways: acquirers }
		);
	}
	if (!(await findActiveMerchantById(merchantId))) {
		return fail(HttpStatus.FORBIDDEN, 'The merchant account is suspended', ErrorCodes.MERCHANT_SUSPENDED);
	}
	const settings = await getMerchantSettings(merchantId);
	const currency = input.currency ?? settings.defaultCurrency;
	const captureMode = input.captureMode ?? settings.captureMode ?? CaptureMode.AUTO;

	const admit = () => admitPayment(merchantId, input, { settings, currency, captureMode }, ctx);
	const admitted = ctx.idempotencyKey
		? await lockManager.withLock(
				lockKey.paymentIdempotency(merchantId, ctx.idempotencyKey),
				async () => (await findRepeatedPayment(merchantId, input, currency, ctx)) ?? admit(),
				lockOptions()
			)
		: await admit();
	if (admitted.success === false) return admitted;
	if (admitted.repeated) {
		return created(admitted.payment, STATUS_MESSAGES[admitted.payment.status] ?? 'Payment created');
	}

	const payment = admitted.refused
		? admitted.payment
		: await lockManager.withLock(
				lockKey.payment(admitted.payment._id),
				() => processNewPayment(admitted.payment, input, settings, ctx),
				{ ttlMs: config.payments.lockTtlMs }
			);

	await recordPanelActivity(
		ctx,
		ActivityActions.PAYMENT_CREATED,
		payment,
		`Test payment of ${formatMinor(payment.amount, payment.currency)} created (${payment.status})`,
		{ gatewayCode: payment.gatewayCode, attemptCount: payment.attemptCount }
	);
	return created(payment, STATUS_MESSAGES[payment.status] ?? 'Payment created');
}

/**
 * Whether the payment's acquirer can capture less than the authorized amount. An acquirer that is
 * no longer registered is given the benefit of the doubt: the capture call reports its own error.
 */
function supportsPartialCapture(gatewayCode) {
	if (!gatewayCode || !GatewayFactory.has(gatewayCode)) return true;
	return GatewayFactory.getClient(gatewayCode).supportsPartialCapture !== false;
}

/**
 * After a capture or void whose answer is unknown (timeout) or contradictory (the gateway says
 * the transaction is not in a state for it): ask the gateway what it actually holds.
 * @returns {Promise<import('./gateways/IGatewayClient').GatewayResult|null>} null when not needed
 */
async function fetchTruthAfter(result, payment, ctx) {
	const unknown =
		result.outcome === GatewayOutcome.TIMEOUT ||
		(result.outcome === GatewayOutcome.FAILED && result.error?.code === GatewayErrorCode.INVALID_STATE);
	if (!unknown) return null;
	return callForPayment(payment, GatewayOperation.FETCH_STATUS, ctx, (client) =>
		client.fetchStatus(ctx.requestId, { gatewayRef: payment.gatewayRef })
	);
}

/**
 * Captures an authorized payment, fully or partially (docs/CONTRACT.md 8.3). One capture per
 * payment: a partial capture releases the rest of the authorization. An acquirer without partial
 * capture (`supportsPartialCapture` false: Razorpay) only takes the full authorized amount; any
 * other amount is refused with 422 CAPTURE_AMOUNT_INVALID before the acquirer is called.
 *
 * @param {string} paymentId
 * @param {{ amount?: number }} input amount defaults to the authorized amount
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<{ success: boolean, statusCode: number, message: string, data: object|null }>}
 *          200 -> Payment; fails with 404 NOT_FOUND, 409 INVALID_PAYMENT_STATE (also when the
 *          capture finds the authorization released: the payment is then CANCELLED,
 *          details.reason AUTHORIZATION_RELEASED), 422 CAPTURE_AMOUNT_INVALID, 502 GATEWAY_ERROR
 * @throws {ApiError} 409 RESOURCE_LOCKED when the payment is busy
 */
async function capturePayment(paymentId, input, ctx) {
	const visible = await paymentDBO.findPaymentById(paymentId, { merchantId: ctx.merchantId });
	if (!visible) return paymentNotFound(paymentId);

	return lockManager.withLock(
		lockKey.payment(paymentId),
		async () => {
			const payment = await paymentDBO.findPaymentById(paymentId);
			if (!payment) return paymentNotFound(paymentId);
			if (payment.status !== PaymentStatus.AUTHORIZED) {
				return invalidState(payment, `Only an authorized payment can be captured (status is ${payment.status})`);
			}
			const amount = input?.amount ?? payment.amountAuthorized;
			if (!Number.isSafeInteger(amount) || amount < 1 || amount > payment.amountAuthorized) {
				return fail(
					HttpStatus.UNPROCESSABLE_ENTITY,
					`The capture amount must be between 1 and the authorized amount (${payment.amountAuthorized})`,
					ErrorCodes.CAPTURE_AMOUNT_INVALID,
					{ amount, amountAuthorized: payment.amountAuthorized }
				);
			}
			if (amount !== payment.amountAuthorized && !supportsPartialCapture(payment.gatewayCode)) {
				// Refused here, before the call: the acquirer would refuse it too, and the merchant
				// would see an upstream 502 for what is a validation problem.
				return fail(
					HttpStatus.UNPROCESSABLE_ENTITY,
					`${payment.gatewayCode} captures the full authorized amount only (${payment.amountAuthorized})`,
					ErrorCodes.CAPTURE_AMOUNT_INVALID,
					{ amount, amountAuthorized: payment.amountAuthorized, partialCaptureSupported: false }
				);
			}

			let result = await callForPayment(payment, GatewayOperation.CAPTURE, ctx, (client) =>
				client.capture(ctx.requestId, {
					paymentId: payment._id,
					merchantId: payment.merchantId,
					gatewayRef: payment.gatewayRef,
					amount,
					currency: payment.currency,
					simulate: payment.simulate,
				})
			);
			const truth = await fetchTruthAfter(result, payment, ctx);
			if (truth?.outcome === GatewayOutcome.SUCCESS && truth.gatewayStatus === GatewayTxnStatus.CAPTURED) {
				// The capture did reach the gateway: what the gateway holds is the result.
				result = truth;
			}
			result = await statusResolution.resolvePaymentResult(payment, result, ctx, statusResolution.AnswerSite.CAPTURE);
			// What the gateway reports as captured is booked, never only what was asked: a gateway can
			// answer from a capture that already happened (a retry, an account that auto-captures).
			let amountCaptured = amount;
			if (result.outcome === GatewayOutcome.SUCCESS && Number.isSafeInteger(result.amount) && result.amount > 0) {
				amountCaptured = Math.min(result.amount, payment.amountAuthorized);
				if (amountCaptured !== amount) {
					extraLogger(
						ctx.requestId,
						payment,
						{
							message: 'gateway captured a different amount than requested; booking the gateway amount',
							requested: amount,
							gatewayAmount: result.amount,
							amountCaptured,
						},
						StepStatus.PAYMENT_CAPTURED,
						'warn'
					);
				}
			}

			if (result.outcome !== GatewayOutcome.SUCCESS) {
				const captureFailed = {
					type: StepStatus.CAPTURE_FAILED,
					gatewayCode: payment.gatewayCode,
					message: `Capture failed on ${payment.gatewayCode}: ${result.error?.message ?? result.outcome}`,
					data: {
						amount,
						errorCode: result.error?.code ?? null,
						outcome: result.outcome,
						retryable: result.retryable,
					},
				};
				if (asyncResolution.isReleasedAuthorization(truth)) {
					// The acquirer released the authorization without a capture (Razorpay refunds an
					// uncaptured payment): it can never be captured, so the payment is CANCELLED now
					// instead of answering 502 on every attempt.
					return cancelReleasedOnCapture(payment, truth, captureFailed, ctx);
				}
				await stateMachine.recordEvent(payment, captureFailed, ctx);
				extraLogger(
					ctx.requestId,
					payment,
					{ gatewayCode: payment.gatewayCode, errorCode: result.error?.code ?? null },
					StepStatus.CAPTURE_FAILED,
					'warn'
				);
				return gatewayFailure('capture', payment, result);
			}

			const settings = await getMerchantSettings(payment.merchantId);
			const fees = stateMachine.computeCaptureFees(amountCaptured, result.fee, settings.pricing);
			const updated = await stateMachine.transition(
				payment,
				{
					to: PaymentStatus.CAPTURED,
					set: { amountCaptured, fees, capturedAt: new Date() },
					capture: fees,
					event: {
						type: StepStatus.PAYMENT_CAPTURED,
						gatewayCode: payment.gatewayCode,
						message: `Payment captured on ${payment.gatewayCode}`,
						data: {
							amount: amountCaptured,
							amountAuthorized: payment.amountAuthorized,
							gatewayFee: fees.gatewayFee,
							platformFee: fees.platformFee,
						},
					},
					webhook: { type: WebhookEventTypes.PAYMENT_CAPTURED },
				},
				ctx
			);
			if (!updated) {
				return fail(
					HttpStatus.CONFLICT,
					'The payment was changed by another operation. Retry the request.',
					ErrorCodes.CONCURRENT_MODIFICATION,
					{ paymentId }
				);
			}
			extraLogger(ctx.requestId, updated, { gatewayCode: updated.gatewayCode }, StepStatus.PAYMENT_CAPTURED);
			await recordPanelActivity(
				ctx,
				ActivityActions.PAYMENT_CAPTURED,
				updated,
				`Payment ${updated._id} captured (${formatMinor(amountCaptured, updated.currency)})`,
				{ amountCaptured }
			);
			return ok(updated, 'Payment captured');
		},
		lockOptions()
	);
}

/**
 * A capture found that the acquirer released the authorization (confirmed by a status read):
 * AUTHORIZED -> CANCELLED with CAPTURE_FAILED on the timeline, `payment.cancelled` to the merchant,
 * and the caller gets 409 INVALID_PAYMENT_STATE (the payment can no longer be captured).
 */
async function cancelReleasedOnCapture(payment, truth, captureFailed, ctx) {
	const cancelled = await asyncResolution.cancelReleasedAuthorization(payment, truth, ctx, {
		events: [captureFailed],
	});
	if (!cancelled) {
		return fail(
			HttpStatus.CONFLICT,
			'The payment was changed by another operation. Retry the request.',
			ErrorCodes.CONCURRENT_MODIFICATION,
			{ paymentId: payment._id }
		);
	}
	return fail(
		HttpStatus.CONFLICT,
		`${payment.gatewayCode} released the authorization without a capture: the payment is now ${cancelled.status}`,
		ErrorCodes.INVALID_PAYMENT_STATE,
		{ status: cancelled.status, reason: asyncResolution.AUTHORIZATION_RELEASED }
	);
}

/**
 * Cancels a payment that has not been captured: voids the authorization, or abandons a pending
 * payment (docs/CONTRACT.md 8.3). Nothing was captured, so there is no ledger posting.
 *
 * @param {string} paymentId
 * @param {{ reason?: string|null }} input
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<{ success: boolean, statusCode: number, message: string, data: object|null }>}
 *          200 -> Payment (CANCELLED); fails with 404 NOT_FOUND, 409 INVALID_PAYMENT_STATE, 502 GATEWAY_ERROR
 * @throws {ApiError} 409 RESOURCE_LOCKED when the payment is busy
 */
async function cancelPayment(paymentId, input, ctx) {
	const visible = await paymentDBO.findPaymentById(paymentId, { merchantId: ctx.merchantId });
	if (!visible) return paymentNotFound(paymentId);

	return lockManager.withLock(
		lockKey.payment(paymentId),
		async () => {
			const payment = await paymentDBO.findPaymentById(paymentId);
			if (!payment) return paymentNotFound(paymentId);
			if (![PaymentStatus.AUTHORIZED, PaymentStatus.PENDING].includes(payment.status)) {
				return invalidState(
					payment,
					`Only an authorized or pending payment can be cancelled (status is ${payment.status})`
				);
			}
			const reason = input?.reason || null;

			const answer = await callForPayment(payment, GatewayOperation.VOID, ctx, (client) =>
				client.voidPayment(ctx.requestId, {
					paymentId: payment._id,
					merchantId: payment.merchantId,
					gatewayRef: payment.gatewayRef,
					currency: payment.currency,
					simulate: payment.simulate,
				})
			);
			const result = await statusResolution.resolvePaymentResult(
				payment,
				answer,
				ctx,
				statusResolution.AnswerSite.VOID
			);
			const truth = await fetchTruthAfter(result, payment, ctx);
			const voided =
				result.outcome === GatewayOutcome.SUCCESS ||
				(truth?.outcome === GatewayOutcome.FAILED && truth.gatewayStatus === GatewayTxnStatus.VOIDED);

			if (!voided) {
				await stateMachine.recordEvent(
					payment,
					{
						type: StepStatus.VOID_FAILED,
						gatewayCode: payment.gatewayCode,
						message: `Cancellation failed on ${payment.gatewayCode}: ${result.error?.message ?? result.outcome}`,
						data: { errorCode: result.error?.code ?? null, outcome: result.outcome, retryable: result.retryable },
					},
					ctx
				);
				extraLogger(
					ctx.requestId,
					payment,
					{ gatewayCode: payment.gatewayCode, errorCode: result.error?.code ?? null },
					StepStatus.VOID_FAILED,
					'warn'
				);
				return gatewayFailure('cancel', payment, result);
			}

			const updated = await stateMachine.transition(
				payment,
				{
					to: PaymentStatus.CANCELLED,
					set: { cancelledAt: new Date(), ...statusResolution.NO_ACQUIRER_STATUS },
					event: {
						type: StepStatus.PAYMENT_CANCELLED,
						gatewayCode: payment.gatewayCode,
						message: reason ? `Payment cancelled: ${reason}` : 'Payment cancelled',
						data: { reason, previousStatus: payment.status },
					},
					within: async (session) => {
						if (payment.status !== PaymentStatus.PENDING) return;
						const attempts = await paymentAttemptDBO.listAttemptsOfPayment(payment._id, { session });
						const pending = attempts.find((item) => item.status === AttemptStatus.PENDING && !item.resolution);
						if (pending) {
							await paymentAttemptDBO.resolveAttempt(
								pending._id,
								{ resolution: AttemptResolution.VOIDED },
								{ session }
							);
						}
					},
					webhook: { type: WebhookEventTypes.PAYMENT_CANCELLED },
				},
				ctx
			);
			if (!updated) {
				return fail(
					HttpStatus.CONFLICT,
					'The payment was changed by another operation. Retry the request.',
					ErrorCodes.CONCURRENT_MODIFICATION,
					{ paymentId }
				);
			}
			extraLogger(ctx.requestId, updated, { gatewayCode: updated.gatewayCode }, StepStatus.PAYMENT_CANCELLED);
			await recordPanelActivity(ctx, ActivityActions.PAYMENT_CANCELLED, updated, `Payment ${updated._id} cancelled`, {
				reason,
			});
			return ok(updated, 'Payment cancelled');
		},
		lockOptions()
	);
}

/** Statuses a staff user may close a stuck payment from, and the statuses it may be closed to. */
const MANUAL_CLOSE_FROM = Object.freeze([PaymentStatus.CREATED, PaymentStatus.PENDING]);
const MANUAL_CLOSE_EVENTS = Object.freeze({
	[PaymentStatus.FAILED]: { step: StepStatus.PAYMENT_FAILED, webhook: WebhookEventTypes.PAYMENT_FAILED },
	[PaymentStatus.CANCELLED]: { step: StepStatus.PAYMENT_CANCELLED, webhook: WebhookEventTypes.PAYMENT_CANCELLED },
});

/**
 * Closes a stuck payment by hand (panel, staff only, docs/CONTRACT.md 8.10): a PENDING payment,
 * or a CREATED one older than `config.payments.stuckAfterMs` (a younger one may still be
 * routing), becomes FAILED (`failure.code` MANUALLY_CLOSED) or CANCELLED. No gateway is called
 * and no money moves; a charge the acquirer reports later is reversed by the late-charge job. An
 * unresolved PENDING attempt is resolved FAILED. The merchant's webhook is sent only when
 * `input.notifyMerchant`.
 *
 * @param {string} paymentId
 * @param {{ status: 'FAILED'|'CANCELLED', note: string, notifyMerchant: boolean }} input
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<{ success: boolean, statusCode: number, message: string, data: object|null }>}
 *          200 -> Payment; fails with 404 NOT_FOUND, 409 INVALID_PAYMENT_STATE,
 *          409 CONCURRENT_MODIFICATION
 * @throws {ApiError} 409 RESOURCE_LOCKED when the payment is busy
 */
async function changePaymentStatus(paymentId, input, ctx) {
	const visible = await paymentDBO.findPaymentById(paymentId, { merchantId: ctx.merchantId });
	if (!visible) return paymentNotFound(paymentId);

	return lockManager.withLock(
		lockKey.payment(paymentId),
		async () => {
			const payment = await paymentDBO.findPaymentById(paymentId);
			if (!payment) return paymentNotFound(paymentId);
			if (!MANUAL_CLOSE_FROM.includes(payment.status)) {
				return invalidState(
					payment,
					`Only a created or pending payment can be closed by hand (status is ${payment.status})`
				);
			}
			const age = Date.now() - new Date(payment.createdAt).getTime();
			if (payment.status === PaymentStatus.CREATED && age < config.payments.stuckAfterMs) {
				return invalidState(payment, 'The payment is still being created. Try again in a few minutes.');
			}

			const { status, note, notifyMerchant } = input;
			const { step, webhook } = MANUAL_CLOSE_EVENTS[status];
			const now = new Date();
			const message = `Payment closed by hand as ${status}: ${note}`;
			const set =
				status === PaymentStatus.FAILED
					? {
							failure: {
								code: PaymentFailureCode.MANUALLY_CLOSED,
								message: note,
								gatewayCode: payment.gatewayCode ?? null,
								retryable: false,
							},
							failedAt: now,
						}
					: { cancelledAt: now };

			const updated = await stateMachine.transition(
				payment,
				{
					to: status,
					set: { ...set, ...statusResolution.NO_ACQUIRER_STATUS },
					event: {
						type: step,
						gatewayCode: payment.gatewayCode ?? null,
						message,
						data: { manual: true, note, notifyMerchant, previousStatus: payment.status },
					},
					within: async (session) => {
						const attempts = await paymentAttemptDBO.listAttemptsOfPayment(payment._id, { session });
						const pending = attempts.find((item) => item.status === AttemptStatus.PENDING && !item.resolution);
						if (pending) {
							await paymentAttemptDBO.resolveAttempt(
								pending._id,
								{ resolution: AttemptResolution.FAILED },
								{ session }
							);
						}
					},
					webhook: notifyMerchant ? { type: webhook } : undefined,
				},
				ctx
			);
			if (!updated) {
				return fail(
					HttpStatus.CONFLICT,
					'The payment was changed by another operation. Retry the request.',
					ErrorCodes.CONCURRENT_MODIFICATION,
					{ paymentId }
				);
			}
			extraLogger(ctx.requestId, updated, { manual: true, previousStatus: payment.status }, step);
			await recordPanelActivity(
				ctx,
				ActivityActions.PAYMENT_STATUS_CHANGED,
				updated,
				`Payment ${updated._id} closed by hand as ${status}`,
				{ fromStatus: payment.status, toStatus: status, note, notifyMerchant }
			);
			return ok(updated, STATUS_MESSAGES[status]);
		},
		lockOptions()
	);
}

/** @private the answer of a sync that found a charge on a FAILED / CANCELLED payment */
function lateChargeMessage(payment, reversal) {
	const found = `The acquirer reports a charge on this ${payment.status} payment`;
	return reversal === JobStatus.COMPLETED
		? `${found}. It was already reversed`
		: `${found}. Its reversal is queued (what was already refunded is not refunded again)`;
}

/**
 * Asks the gateway about the PENDING refunds of a payment, exactly like `refund.poll_status`. Each
 * one takes the payment lock itself; one that is busy or fails is left to its poll job.
 * @returns {Promise<string>} what to add to the sync message; '' without pending refunds
 */
async function syncPendingRefunds(paymentId, ctx) {
	const refunds = await refundDBO.listRefundsOfPayment(paymentId);
	const pending = refunds.filter((refund) => refund.status === RefundStatus.PENDING);
	let finished = 0;
	for (const refund of pending) {
		try {
			const { data } = await refundService.pollRefundStatus(refund._id, ctx);
			if (data.resolved) finished++;
		} catch (error) {
			if (ApiError.isApiError(error) && error.code === ErrorCodes.RESOURCE_LOCKED) continue;
			extraLogger(ctx.requestId, refund, { operation: 'sync', error }, StepStatus.UNHANDLED_ERROR, 'error');
		}
	}
	return pending.length > 0 ? `. Pending refunds: ${finished} of ${pending.length} finished` : '';
}

/**
 * Asks the gateway for the truth about a payment (panel only, docs/CONTRACT.md 8.3). A PENDING
 * payment is finished exactly as a gateway callback would finish it; an AUTHORIZED payment the
 * gateway captured is booked as CAPTURED, one whose authorization it released without a capture is
 * CANCELLED; a charge found on a FAILED / CANCELLED payment is reversed (section 8.10). Any other
 * status is left alone. Always writes STATUS_SYNCED to the timeline, then asks about the payment's
 * PENDING refunds.
 *
 * @param {string} paymentId
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<{ success: boolean, statusCode: number, message: string, data: object|null }>}
 *          200 -> Payment; fails with 404 NOT_FOUND, 409 INVALID_PAYMENT_STATE (no gateway yet)
 * @throws {ApiError} 409 RESOURCE_LOCKED when the payment is busy
 */
async function syncPayment(paymentId, ctx) {
	const visible = await paymentDBO.findPaymentById(paymentId, { merchantId: ctx.merchantId });
	if (!visible) return paymentNotFound(paymentId);

	const synced = await lockManager.withLock(
		lockKey.payment(paymentId),
		async () => {
			const payment = await paymentDBO.findPaymentById(paymentId);
			if (!payment) return paymentNotFound(paymentId);
			if (!payment.gatewayCode || !payment.gatewayRef) {
				return invalidState(payment, 'The payment has not reached a gateway, there is nothing to synchronize');
			}

			const answer = await callForPayment(payment, GatewayOperation.FETCH_STATUS, ctx, (client) =>
				client.fetchStatus(ctx.requestId, { gatewayRef: payment.gatewayRef })
			);
			const result = await statusResolution.resolvePaymentResult(
				payment,
				answer,
				ctx,
				statusResolution.AnswerSite.STATUS
			);

			let changed = false;
			let lateCharge = null;
			const event = gatewayEvents.eventFromStatusResult(payment, result);
			if (payment.status === PaymentStatus.PENDING) {
				if (event) changed = (await gatewayEvents.applyPaymentEvent(payment._id, event, ctx)).applied;
			} else if (payment.status === PaymentStatus.AUTHORIZED) {
				const outcome = await asyncResolution.applyStatusToAuthorized(payment, result, ctx);
				changed = outcome.captured || outcome.cancelled;
			} else if (
				[PaymentStatus.FAILED, PaymentStatus.CANCELLED].includes(payment.status) &&
				event?.type === GatewayCallbackTypes.PAYMENT_CAPTURED
			) {
				const { reversal } = await gatewayEvents.applyPaymentEvent(payment._id, event, ctx);
				lateCharge = lateChargeMessage(payment, reversal);
			}

			const current = await paymentDBO.findPaymentById(paymentId);
			await stateMachine.recordEvent(
				current,
				{
					type: StepStatus.STATUS_SYNCED,
					gatewayCode: payment.gatewayCode,
					fromStatus: payment.status,
					toStatus: current.status,
					message: changed
						? `Status synchronized with ${payment.gatewayCode}: ${payment.status} -> ${current.status}`
						: `Status checked with ${payment.gatewayCode}: ${lateCharge ?? 'no change'}`,
					data: {
						gatewayStatus: result.gatewayStatus ?? null,
						changed,
						...(lateCharge ? { lateCharge: true } : {}),
						outcome: result.outcome,
						errorCode: result.error?.code ?? null,
					},
				},
				ctx
			);
			extraLogger(
				ctx.requestId,
				current,
				{ gatewayStatus: result.gatewayStatus ?? null, changed },
				StepStatus.STATUS_SYNCED
			);
			await recordPanelActivity(
				ctx,
				ActivityActions.PAYMENT_SYNCED,
				current,
				`Payment ${current._id} synchronized with ${payment.gatewayCode}`,
				{ gatewayStatus: result.gatewayStatus ?? null, changed }
			);
			return ok(current, changed ? `Payment is now ${current.status}` : (lateCharge ?? 'Payment is up to date'));
		},
		lockOptions()
	);
	if (!synced.success || !hasMerchantAccess(ctx.merchantAccess, 'refunds')) return synced;

	const refunds = await syncPendingRefunds(paymentId, ctx);
	return refunds ? ok(await paymentDBO.findPaymentById(paymentId), synced.message + refunds) : synced;
}

/**
 * Captures a payment PayFlow captures itself (an acquirer with autoCaptureAfterAuthorization,
 * merchant captureMode auto) once it is AUTHORIZED - body of the `payment.auto_capture` job and
 * the last step of the hosted checkout. Idempotent: a payment that is no longer AUTHORIZED (the
 * capture already happened, a webhook beat us, it was cancelled) is left alone.
 *
 * @param {string} paymentId
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<{ captured: boolean, status: string|null, retry: boolean, reason?: string }>}
 *          retry true = the capture failed in a way worth trying again (the job retries)
 * @throws {ApiError} 409 RESOURCE_LOCKED while the payment is busy
 */
async function autoCapturePayment(paymentId, ctx) {
	const payment = await paymentDBO.findPaymentById(paymentId);
	if (!payment) return { captured: false, status: null, retry: false, reason: 'payment not found' };
	if (payment.status !== PaymentStatus.AUTHORIZED || payment.captureMode !== CaptureMode.AUTO) {
		return { captured: false, status: payment.status, retry: false, reason: 'nothing to capture' };
	}
	const result = await capturePayment(paymentId, {}, { ...ctx, merchantId: null });
	if (result.success) return { captured: true, status: result.data.status, retry: false };
	const current = await paymentDBO.findPaymentById(paymentId);
	const stillAuthorized = current?.status === PaymentStatus.AUTHORIZED;
	return {
		captured: false,
		status: current?.status ?? null,
		retry: stillAuthorized && result.code === ErrorCodes.GATEWAY_ERROR && result.details?.retryable !== false,
		reason: result.message,
	};
}

/**
 * Body of `payment.reverse_late_charge`: a gateway reported a capture on a payment that is FAILED
 * or CANCELLED. The charge is voided at the gateway (the merchant was told it did not happen);
 * the payment itself is never resurrected.
 * @returns {Promise<{ reversed: boolean, reason?: string }>}
 */
async function reverseLateCharge({ paymentId, gatewayCode, gatewayRef }, ctx) {
	const payment = await paymentDBO.findPaymentById(paymentId);
	if (!payment || ![PaymentStatus.FAILED, PaymentStatus.CANCELLED].includes(payment.status)) {
		return { reversed: false, reason: 'payment is not failed or cancelled' };
	}
	const code = gatewayCode ?? payment.gatewayCode;
	const ref = gatewayRef ?? payment.gatewayRef;
	const result = await callForPayment(
		payment,
		GatewayOperation.VOID,
		ctx,
		(client) =>
			client.voidPayment(ctx.requestId, {
				paymentId: payment._id,
				merchantId: payment.merchantId,
				gatewayRef: ref,
				currency: payment.currency,
				simulate: null,
			}),
		{ gatewayCode: code }
	);
	if (result.outcome !== GatewayOutcome.SUCCESS) {
		await stateMachine.recordEvent(
			payment,
			{
				type: StepStatus.VOID_FAILED,
				gatewayCode: code,
				message: `A late charge on ${code} could not be reversed yet: ${result.error?.message ?? result.outcome}`,
				data: { gatewayRef: ref, errorCode: result.error?.code ?? null, lateCharge: true },
			},
			ctx
		);
		return { reversed: false, reason: result.error?.message ?? result.outcome };
	}
	await stateMachine.recordEvent(
		payment,
		{
			type: StepStatus.TIMEOUT_RESOLVED,
			gatewayCode: code,
			message: `A charge ${code} reported after the payment was ${payment.status.toLowerCase()} was reversed`,
			data: { gatewayRef: ref, resolution: AttemptResolution.VOIDED, lateCharge: true, raw: result.raw ?? null },
		},
		ctx
	);
	extraLogger(
		ctx.requestId,
		payment,
		{ gatewayCode: code, gatewayRef: ref, lateCharge: true },
		StepStatus.TIMEOUT_RESOLVED,
		'warn'
	);
	return { reversed: true };
}

/**
 * @typedef {object} GatewayEventResult
 * @property {boolean} applied          true when the event changed a payment / refund
 * @property {string|null} paymentId
 * @property {string|null} refundId
 * @property {string|null} reason       when not applied: PAYMENT_NOT_FOUND | REFUND_NOT_FOUND |
 *                                      ALREADY_FINAL | GATEWAY_CONFLICT | GATEWAY_MISMATCH | UNSUPPORTED_EVENT
 * @property {string|null} [reversal]   late charge on a FAILED / CANCELLED payment: JobStatus of its reversal
 */

/**
 * Applies a normalized gateway event of type `payment.*` to its payment (docs/CONTRACT.md 8.5):
 * takes the payment lock, re-reads the payment and performs the transition + ledger posting +
 * webhook dispatch in one transaction.
 *
 * Called by webhook/service.js (inbound gateway callbacks) and by this module's own poll jobs.
 * Must be idempotent: the same event applied twice changes nothing the second time.
 * A precondition that is not met is NOT a failure: the result is a success with
 * `data.applied = false` and `data.reason`.
 *
 * @param {import('./gateways/IGatewayClient').NormalizedGatewayEvent} event type payment.authorized |
 *        payment.captured | payment.failed
 * @param {import('../../shared/utils/context').RequestContext} [ctx]
 * @returns {Promise<{ success: true, statusCode: 200, message: string, data: GatewayEventResult }>}
 */
async function applyGatewayEvent(event, ctx) {
	const describe = (result) =>
		ok(result, result.applied ? 'Gateway event applied' : `Gateway event not applied: ${result.reason}`);

	if (!event || typeof event.type !== 'string' || !event.type.startsWith('payment.')) {
		return describe(gatewayEvents.notApplied(gatewayEvents.EventReason.UNSUPPORTED_EVENT));
	}

	const payment = event.paymentId
		? await paymentDBO.findPaymentById(event.paymentId)
		: await paymentDBO.findPaymentByGatewayRef(event.gatewayCode, event.gatewayRef);
	if (!payment) return describe(gatewayEvents.notApplied(gatewayEvents.EventReason.PAYMENT_NOT_FOUND));

	// On the timeline the gateway is the one who acted, whoever carried its message here.
	const base = ctx ?? systemContext('', 'gateway');
	const gatewayCtx = { ...base, actor: { type: ActorType.GATEWAY, id: String(event.gatewayCode) } };

	const result = await lockManager.withLock(
		lockKey.payment(payment._id),
		() => gatewayEvents.applyPaymentEvent(payment._id, event, gatewayCtx, { fromCallback: true }),
		lockOptions()
	);
	return describe(result);
}

/**
 * Lists payments of the caller's scope (docs/CONTRACT.md 13.8 / 13.15), newest first by default.
 * Filters: status[], method[], gatewayCode[], currency, source, amountMin, amountMax, orderId,
 * q (payment id, order id, gateway reference or customer e-mail), from / to.
 *
 * @param {object} query validated query (src/schema/payment.js)
 * @param {import('../../shared/utils/context').RequestContext} ctx ctx.merchantId null = all merchants (admin)
 * @param {{ sortable?: string[] }} [options] fields `sort` may name (default createdAt, amount, status)
 * @returns {Promise<object>} page of Payment; fails with 400 VALIDATION_ERROR for an unknown sort field
 */
async function listPayments(query, ctx, options = {}) {
	const sortable = options.sortable ?? PANEL_SORT_FIELDS;
	const { page, limit } = parsePagination(query);
	const { sort } = parseSort(query.sort, sortable);
	if (!sort) {
		const message = `sort must be one of: ${sortable.join(', ')} (prefix with - for descending)`;
		return fail(HttpStatus.BAD_REQUEST, message, ErrorCodes.VALIDATION_ERROR, {
			issues: [{ path: 'sort', message }],
		});
	}

	const filter = {
		...(ctx.merchantId ? { merchantId: ctx.merchantId } : {}),
		...dateRangeFilter(query.from, query.to),
	};
	if (query.status?.length) filter.status = { $in: query.status };
	if (query.method?.length) filter.method = { $in: query.method };
	if (query.gatewayCode?.length) filter.gatewayCode = { $in: query.gatewayCode };
	if (query.currency) filter.currency = query.currency;
	if (query.source) filter.source = query.source;
	if (query.orderId) filter.orderId = query.orderId;
	if (query.amountMin !== undefined || query.amountMax !== undefined) {
		filter.amount = {};
		if (query.amountMin !== undefined) filter.amount.$gte = query.amountMin;
		if (query.amountMax !== undefined) filter.amount.$lte = query.amountMax;
	}
	if (query.q) {
		filter.$or = [
			{ _id: query.q },
			{ orderId: query.q },
			{ gatewayRef: query.q },
			{ 'customer.email': new RegExp(escapeRegExp(query.q), 'i') },
		];
	}

	const { items, pagination } = await paginate(Payment, filter, { page, limit, sort });
	return pageResult(items, pagination);
}

/**
 * @param {string} paymentId
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} 200 -> Payment; 404 NOT_FOUND (also for another merchant's payment)
 */
async function getPayment(paymentId, ctx) {
	const payment = await paymentDBO.findPaymentById(paymentId, { merchantId: ctx.merchantId });
	if (!payment) return paymentNotFound(paymentId);
	return ok(payment);
}

function listEventsOfPayment(paymentId) {
	return PaymentEvent.find({ paymentId }).sort({ createdAt: 1, _id: 1 }).lean().exec();
}

/**
 * The panel's detail page in one call: the payment with its attempts (by sequence), its timeline
 * (oldest first), its refunds (newest first) and - on the payment itself - the routing decision.
 *
 * @param {string} paymentId
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} 200 -> PaymentDetail; 404 NOT_FOUND
 */
async function getPaymentDetail(paymentId, ctx) {
	const payment = await paymentDBO.findPaymentById(paymentId, { merchantId: ctx.merchantId });
	if (!payment) return paymentNotFound(paymentId);
	const [attempts, events, refunds] = await Promise.all([
		paymentAttemptDBO.listAttemptsOfPayment(paymentId),
		listEventsOfPayment(paymentId),
		hasMerchantAccess(ctx.merchantAccess, 'refunds') ? refundDBO.listRefundsOfPayment(paymentId) : [],
	]);
	return ok({ ...payment, attempts, events, refunds });
}

/**
 * @param {string} paymentId
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} 200 -> PaymentAttempt[] by sequence; 404 NOT_FOUND
 */
async function listPaymentAttempts(paymentId, ctx) {
	const payment = await paymentDBO.findPaymentById(paymentId, { merchantId: ctx.merchantId });
	if (!payment) return paymentNotFound(paymentId);
	return ok(await paymentAttemptDBO.listAttemptsOfPayment(paymentId));
}

/**
 * @param {string} paymentId
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} 200 -> PaymentEvent[] oldest first; 404 NOT_FOUND
 */
async function listPaymentEvents(paymentId, ctx) {
	const payment = await paymentDBO.findPaymentById(paymentId, { merchantId: ctx.merchantId });
	if (!payment) return paymentNotFound(paymentId);
	return ok(await listEventsOfPayment(paymentId));
}

Object.assign(module.exports, {
	createPayment,
	capturePayment,
	cancelPayment,
	changePaymentStatus,
	syncPayment,
	applyGatewayEvent,
	autoCapturePayment,
	reverseLateCharge,
	listPayments,
	getPayment,
	getPaymentDetail,
	listPaymentAttempts,
	listPaymentEvents,
});
