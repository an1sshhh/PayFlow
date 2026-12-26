const stateMachine = require('./stateMachine.js');
const paymentDBO = require('../../database/dbo/paymentDBO.js');
const refundDBO = require('../../database/dbo/refundDBO.js');
const { withTransaction } = require('../../database/index.js');
const PaymentEvent = require('../../database/models/paymentEvent.js');
const { recordActivity } = require('../../shared/utils/activity.js');
const { extraLogger } = require('../../shared/utils/logger.js');
const { ActivityActions, ActivityResourceTypes } = require('../../types/activityActions.js');
const { GatewayErrorCode, GatewayOutcome, GatewayTxnStatus } = require('../../types/gatewayOutcome.js');
const { PaymentStatus, canTransition } = require('../../types/paymentStatus.js');
const { RefundStatus } = require('../../types/refundStatus.js');
const { StatusMappingResolution } = require('../../types/statusMapping.js');
const { StepStatus } = require('../../types/stepStatus.js');
const { GatewayCallbackTypes } = require('../../types/webhookTypes.js');
const { resolveStatusCode } = require('../gateway/statusMapping.js');

/**
 * Runtime status mapping (docs/CONTRACT.md 8.6). After every acquirer answer that decides
 * something about a payment or a refund, the acquirer's raw code (`acquirerCode` of the
 * GatewayResult / NormalizedGatewayEvent) is looked up in the gateway's status mapping. The status
 * code it maps to names a payment / refund status (its `abbreviation`):
 *
 *   - the same status the acquirer client concluded itself     -> MATCHED: recorded, nothing changes
 *   - another status that has an existing outcome path from the
 *     current state and is an allowed transition                -> OVERRIDDEN: the answer is rewritten
 *                                                                  so that THAT path runs (the same
 *                                                                  code, ledger and webhook as when
 *                                                                  the client reports it itself)
 *   - another status that cannot be reached from here           -> NOT_APPLIED: the client's outcome
 *                                                                  stands, the timeline says so
 *   - no mapping row, or its status code is unknown / suspended -> UNMAPPED: the client's outcome
 *                                                                  stands; STATUS_MAPPING_FAILED on
 *                                                                  the timeline and an activity entry
 *
 * The mapping never writes a status itself. What it stores on the payment / refund is the answer
 * as mapped: `acquirerCode`, `statusCode`, `statusMessage` (the status code's message for
 * merchants) and `supplierMessage` (the acquirer's own text), written before the transition so the
 * transition's webhook carries them (no version bump: the transition's guard still holds).
 *
 * An answer without an acquirer code (timeout, unreachable, a PayFlow-side result, a gateway that
 * reports none) and an answer that decides nothing (a status read that failed) are not mapped.
 * A late answer (the record has moved past it, or it maps to the record's current status) is
 * silent. The caller holds the payment lock.
 */

/** Where an acquirer answer comes from: decides what it can mean and which paths exist. */
const AnswerSite = Object.freeze({
	AUTHORIZE: 'AUTHORIZE', // the authorize call of an attempt (payment CREATED)
	CAPTURE: 'CAPTURE', // capturePayment (payment AUTHORIZED)
	VOID: 'VOID', // cancelPayment (payment AUTHORIZED or PENDING)
	STATUS: 'STATUS', // a status read: poll job, sweeps, sync
	CALLBACK: 'CALLBACK', // a payment.* event: gateway callback, hosted checkout completion
	REFUND: 'REFUND', // the refund call or a refund status read
	REFUND_CALLBACK: 'REFUND_CALLBACK', // a refund.* event
});

const RecordKind = Object.freeze({ PAYMENT: 'payment', REFUND: 'refund' });

/**
 * Set with a transition PayFlow decides itself (expiry, cancel, manual close): the acquirer's last
 * answer describes the state the payment leaves, not the new one. It stays on the timeline.
 */
const NO_ACQUIRER_STATUS = Object.freeze({
	acquirerCode: null,
	statusCode: null,
	statusMessage: null,
	supplierMessage: null,
});

/* ------------------------------------------------------------------ meaning */

/**
 * What the acquirer client's own result means, as a payment status, at a payment site.
 * @returns {string|null} null when the answer decides nothing (not mapped)
 */
function paymentAdapterStatus(site, result, options = {}) {
	const { outcome, gatewayStatus } = result;
	switch (site) {
		case AnswerSite.AUTHORIZE:
			if (outcome === GatewayOutcome.SUCCESS)
				return options.capture ? PaymentStatus.CAPTURED : PaymentStatus.AUTHORIZED;
			if (outcome === GatewayOutcome.PENDING) return PaymentStatus.PENDING;
			return outcome === GatewayOutcome.FAILED ? PaymentStatus.FAILED : null;
		case AnswerSite.CAPTURE:
			if (outcome === GatewayOutcome.SUCCESS) return PaymentStatus.CAPTURED;
			return outcome === GatewayOutcome.FAILED ? PaymentStatus.FAILED : null;
		case AnswerSite.VOID:
			if (outcome === GatewayOutcome.SUCCESS) return PaymentStatus.CANCELLED;
			return outcome === GatewayOutcome.FAILED ? PaymentStatus.FAILED : null;
		case AnswerSite.STATUS:
			if (outcome === GatewayOutcome.SUCCESS && gatewayStatus === GatewayTxnStatus.CAPTURED)
				return PaymentStatus.CAPTURED;
			if (outcome === GatewayOutcome.SUCCESS && gatewayStatus === GatewayTxnStatus.AUTHORIZED)
				return PaymentStatus.AUTHORIZED;
			if (outcome === GatewayOutcome.PENDING) return PaymentStatus.PENDING;
			if (outcome === GatewayOutcome.FAILED && gatewayStatus === GatewayTxnStatus.FAILED) return PaymentStatus.FAILED;
			if (outcome === GatewayOutcome.FAILED && gatewayStatus === GatewayTxnStatus.VOIDED)
				return PaymentStatus.CANCELLED;
			return null; // the read itself failed: it says nothing about the payment
		default:
			return null;
	}
}

/**
 * The statuses a mapped answer can select at a payment site from the current status: each one is
 * an outcome path the flow already has. (CAPTURE / VOID: the current status = "the call failed,
 * the payment stays".) A status read that found a capture never selects CANCELLED: money moved.
 * @param {string} site AnswerSite
 * @param {string} current the payment's status
 * @param {{ capture?: boolean, adapterStatus?: string|null }} [options]
 * @returns {string[]}
 */
function paymentPaths(site, current, options = {}) {
	switch (site) {
		case AnswerSite.AUTHORIZE:
			return [
				PaymentStatus.PENDING,
				PaymentStatus.FAILED,
				options.capture ? PaymentStatus.CAPTURED : PaymentStatus.AUTHORIZED,
			];
		case AnswerSite.CAPTURE:
			return [PaymentStatus.CAPTURED, current];
		case AnswerSite.VOID:
			return [PaymentStatus.CANCELLED, current];
		case AnswerSite.STATUS:
			if (current === PaymentStatus.PENDING)
				return [PaymentStatus.PENDING, PaymentStatus.AUTHORIZED, PaymentStatus.CAPTURED, PaymentStatus.FAILED];
			if (current === PaymentStatus.AUTHORIZED)
				return options.adapterStatus === PaymentStatus.CAPTURED
					? [PaymentStatus.AUTHORIZED, PaymentStatus.CAPTURED]
					: [PaymentStatus.AUTHORIZED, PaymentStatus.CAPTURED, PaymentStatus.CANCELLED];
			return [];
		case AnswerSite.CALLBACK:
			if (current === PaymentStatus.PENDING)
				return [PaymentStatus.PENDING, PaymentStatus.AUTHORIZED, PaymentStatus.CAPTURED, PaymentStatus.FAILED];
			if (current === PaymentStatus.AUTHORIZED) return [PaymentStatus.AUTHORIZED, PaymentStatus.CAPTURED];
			return [];
		default:
			return [];
	}
}

const CALLBACK_STATUS = Object.freeze({
	[GatewayCallbackTypes.PAYMENT_AUTHORIZED]: PaymentStatus.AUTHORIZED,
	[GatewayCallbackTypes.PAYMENT_CAPTURED]: PaymentStatus.CAPTURED,
	[GatewayCallbackTypes.PAYMENT_FAILED]: PaymentStatus.FAILED,
	[GatewayCallbackTypes.REFUND_PROCESSED]: RefundStatus.PROCESSED,
	[GatewayCallbackTypes.REFUND_FAILED]: RefundStatus.FAILED,
});

/** @returns {string[]} the refund statuses a mapped answer can select from the current one */
function refundPaths(current) {
	return current === RefundStatus.PENDING ? [RefundStatus.PENDING, RefundStatus.PROCESSED, RefundStatus.FAILED] : [];
}

/** @returns {boolean} true when the state machine lets a record of `kind` go from -> to (or stay) */
function canMove(kind, from, to) {
	if (from === to) return true;
	if (kind === RecordKind.PAYMENT) return canTransition(from, to);
	return from === RefundStatus.PENDING && [RefundStatus.PROCESSED, RefundStatus.FAILED].includes(to);
}

/* ---------------------------------------------------------------- recording */

/** @private the payment whose timeline gets the entry (a refund's entries go on its payment) */
function timelineOf(input) {
	return input.kind === RecordKind.PAYMENT
		? input.record
		: { _id: input.record.paymentId, merchantId: input.record.merchantId };
}

/** @private true when this entry was already written for the same code in the same state (polls repeat) */
async function alreadyRecorded(input, type) {
	const timeline = timelineOf(input);
	const found = await PaymentEvent.exists({
		paymentId: timeline._id,
		refundId: input.kind === RecordKind.REFUND ? input.record._id : null,
		type,
		'data.acquirerCode': input.acquirerCode,
		'data.currentStatus': input.record.status,
	});
	return Boolean(found);
}

/** @private writes the stored fields and the timeline entry (and the activity entry) together */
async function write(input, fields, event, activity) {
	const timeline = timelineOf(input);
	await withTransaction(async (session) => {
		if (fields) {
			const dbo = input.kind === RecordKind.PAYMENT ? paymentDBO : refundDBO;
			await dbo.setAcquirerStatus(input.record._id, fields, { session });
		}
		await stateMachine.recordEvent(
			timeline,
			{
				...event,
				gatewayCode: input.gatewayCode,
				attemptId: input.attemptId ?? null,
				refundId: input.kind === RecordKind.REFUND ? input.record._id : null,
			},
			input.ctx,
			{ session }
		);
		if (activity) await recordActivity({ ...activity, ctx: input.ctx, session });
	});
}

/** @private event data shared by the three entries */
function eventData(input, extra) {
	return {
		acquirerCode: input.acquirerCode,
		supplierMessage: input.acquirerMessage ?? null,
		adapterStatus: input.adapterStatus,
		currentStatus: input.record.status,
		operation: input.site,
		...extra,
	};
}

/**
 * The core: looks the answer up, records it and says which status (if any) replaces the client's.
 * @param {object} input
 * @param {'payment'|'refund'} input.kind
 * @param {object} input.record lean payment / refund as last read
 * @param {string} input.gatewayCode
 * @param {string|null} input.acquirerCode
 * @param {string|null} input.acquirerMessage
 * @param {string|null} input.adapterStatus what the client's own outcome means
 * @param {string[]} input.paths statuses an existing outcome path leads to from here
 * @param {string} input.site AnswerSite
 * @param {string|null} [input.attemptId]
 * @param {import('../../shared/utils/context').RequestContext} input.ctx
 * @returns {Promise<{ status: string|null, message: string|null, wrote: boolean }>} status: the
 *          status to apply instead of the client's (null = keep the client's outcome)
 */
async function resolveAnswer(input) {
	const keep = { status: null, message: null, wrote: false };
	if (!input.acquirerCode || !input.adapterStatus || !input.gatewayCode) return keep;
	const { record, adapterStatus } = input;
	const current = record.status;
	const reachable = (status) => input.paths.includes(status) && canMove(input.kind, current, status);
	const supplierMessage = input.acquirerMessage ?? null;
	const label = `${input.gatewayCode} status ${input.acquirerCode}`;

	const mapped = await resolveStatusCode(input.gatewayCode, input.acquirerCode);
	if (!mapped) {
		if (await alreadyRecorded(input, StepStatus.STATUS_MAPPING_FAILED)) return keep;
		const fields = reachable(adapterStatus)
			? { acquirerCode: input.acquirerCode, statusCode: null, statusMessage: null, supplierMessage }
			: null;
		const description = `${label} has no status mapping: kept ${adapterStatus}`;
		await write(
			input,
			fields,
			{
				type: StepStatus.STATUS_MAPPING_FAILED,
				message: description,
				data: eventData(input, { statusCode: null, mappedStatus: null, resolution: StatusMappingResolution.UNMAPPED }),
			},
			{
				action:
					input.kind === RecordKind.PAYMENT
						? ActivityActions.PAYMENT_STATUS_MAPPING_FAILED
						: ActivityActions.REFUND_STATUS_MAPPING_FAILED,
				resourceType: input.kind === RecordKind.PAYMENT ? ActivityResourceTypes.PAYMENT : ActivityResourceTypes.REFUND,
				resourceId: record._id,
				merchantId: record.merchantId,
				description: `${input.kind === RecordKind.PAYMENT ? 'Payment' : 'Refund'} ${record._id}: ${description}`,
				metadata: {
					gatewayCode: input.gatewayCode,
					acquirerCode: input.acquirerCode,
					keptStatus: adapterStatus,
					operation: input.site,
					paymentId: timelineOf(input)._id,
				},
			}
		);
		extraLogger(
			input.ctx?.requestId,
			record,
			{ message: description, acquirerCode: input.acquirerCode, operation: input.site },
			StepStatus.STATUS_MAPPING_FAILED,
			'warn'
		);
		return { ...keep, wrote: Boolean(fields) };
	}

	const target = String(mapped.abbreviation ?? '')
		.trim()
		.toUpperCase();
	const fields = {
		acquirerCode: input.acquirerCode,
		statusCode: mapped.statusCode,
		statusMessage: mapped.message,
		supplierMessage,
	};
	const unchanged =
		record.acquirerCode === fields.acquirerCode &&
		record.statusCode === fields.statusCode &&
		record.statusMessage === fields.statusMessage &&
		(record.supplierMessage ?? null) === supplierMessage;

	if (target === adapterStatus || reachable(target)) {
		const matched = target === adapterStatus;
		// A late answer (the record has moved past it): the flow ignores it, so does the mapping.
		if (matched && !reachable(adapterStatus)) return keep;
		if (!unchanged) {
			await write(input, fields, {
				type: StepStatus.STATUS_MAPPED,
				message: matched
					? `${label} mapped to ${mapped.statusCode} (${target})`
					: `${label} mapped to ${mapped.statusCode}: ${target} applied instead of ${adapterStatus}`,
				data: eventData(input, {
					statusCode: mapped.statusCode,
					mappedStatus: target,
					resolution: matched ? StatusMappingResolution.MATCHED : StatusMappingResolution.OVERRIDDEN,
				}),
			});
		}
		return { status: matched ? null : target, message: mapped.message, wrote: !unchanged };
	}

	// A late answer that maps to the status the record already has: nothing to apply, nothing to say.
	if (target === current) return keep;
	if (await alreadyRecorded(input, StepStatus.STATUS_MAPPING_NOT_APPLIED)) return keep;
	const description = `${label} mapped to ${mapped.statusCode} (${target}), not applied: a ${input.kind} in ${current} cannot become ${target} here; kept ${adapterStatus}`;
	await write(input, null, {
		type: StepStatus.STATUS_MAPPING_NOT_APPLIED,
		message: description,
		data: eventData(input, {
			statusCode: mapped.statusCode,
			mappedStatus: target,
			resolution: StatusMappingResolution.NOT_APPLIED,
		}),
	});
	extraLogger(
		input.ctx?.requestId,
		record,
		{ message: description, acquirerCode: input.acquirerCode, operation: input.site },
		StepStatus.STATUS_MAPPING_NOT_APPLIED,
		'warn'
	);
	return keep;
}

/**
 * resolveAnswer, but a failure of the mapping itself (database trouble) never costs an acquirer
 * answer: it is logged and the client's outcome stands.
 */
async function safelyResolve(input) {
	try {
		return await resolveAnswer(input);
	} catch (error) {
		extraLogger(
			input.ctx?.requestId,
			input.record,
			{ message: 'status mapping could not be applied; the acquirer outcome is kept', operation: input.site, error },
			StepStatus.UNHANDLED_ERROR,
			'error'
		);
		return { status: null, message: null, wrote: false };
	}
}

/* ---------------------------------------------------------------- rewriting */

/** @private the generic error of a failure the mapping selected over a success */
function mappedError(result, message) {
	return (
		result.error ?? {
			code: GatewayErrorCode.GATEWAY_ERROR,
			message: message || 'The acquirer status maps to a failure',
		}
	);
}

/**
 * The result as if the client had reported `target` itself, so that the existing path of that
 * status runs. Only the decision fields change; refs, amounts, fee, raw stay.
 */
function rewritePaymentResult(site, result, target, current, message) {
	const success = (gatewayStatus) => ({
		...result,
		outcome: GatewayOutcome.SUCCESS,
		gatewayStatus,
		retryable: false,
		error: null,
		nextAction: null,
	});
	const failure = (gatewayStatus) => ({
		...result,
		outcome: GatewayOutcome.FAILED,
		gatewayStatus,
		retryable: false,
		error: mappedError(result, message),
		nextAction: null,
	});
	if ((site === AnswerSite.CAPTURE || site === AnswerSite.VOID) && target === current) {
		return failure(result.gatewayStatus); // the call did not go through: the payment stays
	}
	if (site === AnswerSite.VOID && target === PaymentStatus.CANCELLED) return success(GatewayTxnStatus.VOIDED);
	switch (target) {
		case PaymentStatus.AUTHORIZED:
			return success(GatewayTxnStatus.AUTHORIZED);
		case PaymentStatus.CAPTURED:
			return success(GatewayTxnStatus.CAPTURED);
		case PaymentStatus.PENDING:
			return {
				...result,
				outcome: GatewayOutcome.PENDING,
				gatewayStatus: GatewayTxnStatus.PENDING,
				retryable: false,
				error: null,
				nextAction: result.outcome === GatewayOutcome.PENDING ? (result.nextAction ?? null) : null,
			};
		case PaymentStatus.CANCELLED:
			return failure(GatewayTxnStatus.VOIDED);
		default:
			return failure(GatewayTxnStatus.FAILED);
	}
}

/* ---------------------------------------------------------------- payments */

/**
 * Runs a payment GatewayResult through the gateway's status mapping (see the top of this file).
 *
 *   const result = await statusResolution.resolvePaymentResult(payment, answer, ctx, AnswerSite.CAPTURE);
 *
 * @param {object} payment lean payment as last read (its status is the current state)
 * @param {import('./gateways/IGatewayClient').GatewayResult} result the client's answer
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @param {string} site AnswerSite.AUTHORIZE | CAPTURE | VOID | STATUS
 * @param {{ capture?: boolean, attemptId?: string|null }} [options] AUTHORIZE: the attempt and
 *        whether it captures
 * @returns {Promise<import('./gateways/IGatewayClient').GatewayResult & { statusResolved: true }>}
 *          the result to act on: the client's own, or the one the mapping selected
 */
async function resolvePaymentResult(payment, result, ctx, site, options = {}) {
	if (!result || result.statusResolved) return result;
	const adapterStatus = paymentAdapterStatus(site, result, options);
	const outcome = await safelyResolve({
		kind: RecordKind.PAYMENT,
		record: payment,
		gatewayCode: result.gatewayCode ?? payment.gatewayCode,
		acquirerCode: result.acquirerCode ?? null,
		acquirerMessage: result.acquirerMessage ?? null,
		adapterStatus,
		paths: paymentPaths(site, payment.status, { ...options, adapterStatus }),
		site,
		attemptId: options.attemptId ?? null,
		ctx,
	});
	const effective = outcome.status
		? rewritePaymentResult(site, result, outcome.status, payment.status, outcome.message)
		: result;
	return { ...effective, statusResolved: true };
}

/**
 * Runs a `payment.*` gateway event (callback, hosted checkout completion) through the mapping.
 * An event built from a status read that was already resolved (`statusResolved`) passes as is.
 * @param {object} payment lean payment as last read
 * @param {import('./gateways/IGatewayClient').NormalizedGatewayEvent} event
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object|null>} the event to apply; null = the mapping keeps the payment as it is
 */
async function resolvePaymentEvent(payment, event, ctx) {
	if (!event || event.statusResolved) return event;
	const adapterStatus = CALLBACK_STATUS[event.type] ?? null;
	const outcome = await safelyResolve({
		kind: RecordKind.PAYMENT,
		record: payment,
		gatewayCode: event.gatewayCode,
		acquirerCode: event.acquirerCode ?? null,
		acquirerMessage: event.acquirerMessage ?? null,
		adapterStatus,
		paths: paymentPaths(AnswerSite.CALLBACK, payment.status),
		site: AnswerSite.CALLBACK,
		ctx,
	});
	if (!outcome.status) return { ...event, statusResolved: true };
	const types = {
		[PaymentStatus.AUTHORIZED]: GatewayCallbackTypes.PAYMENT_AUTHORIZED,
		[PaymentStatus.CAPTURED]: GatewayCallbackTypes.PAYMENT_CAPTURED,
		[PaymentStatus.FAILED]: GatewayCallbackTypes.PAYMENT_FAILED,
	};
	if (outcome.status === payment.status || !types[outcome.status]) return null;
	return {
		...event,
		type: types[outcome.status],
		error: outcome.status === PaymentStatus.FAILED ? mappedError(event, outcome.message) : event.error,
		statusResolved: true,
	};
}

/* ----------------------------------------------------------------- refunds */

/**
 * Runs the answer of a refund call or a refund status read through the mapping.
 * @param {object} refund lean refund as last read
 * @param {import('./gateways/IGatewayClient').GatewayResult} result
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @param {{ finalFailure: boolean }} options finalFailure: the client's FAILED is the acquirer's
 *        decision (anything else that is not SUCCESS / PENDING decides nothing and is not mapped)
 * @returns {Promise<{ result: object, refund: object }>} the result to act on and the refund as it
 *          is now (re-read when the mapping stored something on it)
 */
async function resolveRefundResult(refund, result, ctx, options) {
	if (!result || result.statusResolved) return { result, refund };
	let adapterStatus = null;
	if (result.outcome === GatewayOutcome.SUCCESS) adapterStatus = RefundStatus.PROCESSED;
	else if (result.outcome === GatewayOutcome.PENDING) adapterStatus = RefundStatus.PENDING;
	else if (result.outcome === GatewayOutcome.FAILED && options.finalFailure) adapterStatus = RefundStatus.FAILED;

	const outcome = await safelyResolve({
		kind: RecordKind.REFUND,
		record: refund,
		gatewayCode: result.gatewayCode ?? refund.gatewayCode,
		acquirerCode: result.acquirerCode ?? null,
		acquirerMessage: result.acquirerMessage ?? null,
		adapterStatus,
		paths: refundPaths(refund.status),
		site: AnswerSite.REFUND,
		ctx,
	});
	const current = outcome.wrote ? ((await refundDBO.findRefundById(refund._id)) ?? refund) : refund;
	let effective = result;
	if (outcome.status === RefundStatus.PROCESSED) {
		effective = { ...result, outcome: GatewayOutcome.SUCCESS, gatewayStatus: GatewayTxnStatus.PROCESSED, error: null };
	} else if (outcome.status === RefundStatus.PENDING) {
		effective = { ...result, outcome: GatewayOutcome.PENDING, gatewayStatus: GatewayTxnStatus.PENDING, error: null };
	} else if (outcome.status === RefundStatus.FAILED) {
		effective = {
			...result,
			outcome: GatewayOutcome.FAILED,
			gatewayStatus: GatewayTxnStatus.FAILED,
			error: mappedError(result, outcome.message),
		};
	}
	return {
		result: { ...effective, retryable: outcome.status ? false : effective.retryable, statusResolved: true },
		refund: current,
	};
}

/**
 * Runs a `refund.*` gateway event through the mapping.
 * @param {object} refund lean refund (PENDING)
 * @param {import('./gateways/IGatewayClient').NormalizedGatewayEvent} event
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object|null>} the event to apply; null = the mapping keeps the refund PENDING
 */
async function resolveRefundEvent(refund, event, ctx) {
	if (!event || event.statusResolved) return event;
	const outcome = await safelyResolve({
		kind: RecordKind.REFUND,
		record: refund,
		gatewayCode: event.gatewayCode,
		acquirerCode: event.acquirerCode ?? null,
		acquirerMessage: event.acquirerMessage ?? null,
		adapterStatus: CALLBACK_STATUS[event.type] ?? null,
		paths: refundPaths(refund.status),
		site: AnswerSite.REFUND_CALLBACK,
		ctx,
	});
	if (!outcome.status) return { ...event, statusResolved: true };
	if (outcome.status === RefundStatus.PROCESSED) {
		return { ...event, type: GatewayCallbackTypes.REFUND_PROCESSED, statusResolved: true };
	}
	if (outcome.status === RefundStatus.FAILED) {
		return {
			...event,
			type: GatewayCallbackTypes.REFUND_FAILED,
			error: mappedError(event, outcome.message),
			statusResolved: true,
		};
	}
	return null;
}

Object.assign(module.exports, {
	AnswerSite,
	NO_ACQUIRER_STATUS,
	resolvePaymentResult,
	resolvePaymentEvent,
	resolveRefundResult,
	resolveRefundEvent,
	paymentAdapterStatus,
	paymentPaths,
});
