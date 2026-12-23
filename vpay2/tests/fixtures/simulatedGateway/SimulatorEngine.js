const { SIM_CALLBACK_JOB, LATENCY_SCALE } = require('./constants.js');
const { DECLINE_CODES, isGatewayErrorCode } = require('./errorCatalog.js');
const config = require('../../../src/config.js');
const { findGatewayByCode } = require('../../../src/database/dbo/gatewayDBO.js');
const { withTransaction, isDuplicateKeyError } = require('../../../src/database/index.js');
const GatewayTransaction = require('../../../src/database/models/gatewayTransaction.js');
const { queue } = require('../../../src/shared/queue/index.js');
const { newId, randomString } = require('../../../src/shared/utils/ids.js');
const { calcFee } = require('../../../src/shared/utils/money.js');
const { sleep } = require('../../../src/shared/utils/sleep.js');
const {
	GatewayErrorCode,
	GatewayOperation,
	GatewayOutcome,
	GatewayTxnKind,
	GatewayTxnStatus,
	isRetryableGatewayError,
} = require('../../../src/types/gatewayOutcome.js');
const { GatewayCallbackTypes } = require('../../../src/types/webhookTypes.js');

/** Share of random timeouts that the gateway processed after all ("late success"). */
const LATE_SUCCESS_RATIO = 0.3;
/** Length of the random part of a gateway reference. */
const REFERENCE_LENGTH = 18;
/** Attempts of the callback job before it is given up (exponential backoff in between). */
const CALLBACK_JOB_MAX_ATTEMPTS = 8;
/** Refunds of one payment contend for the same gateway record: allow more transaction retries. */
const REFUND_TRANSACTION_RETRIES = 12;

const PENDING_SUCCESS = 'SUCCESS';
const PENDING_FAILED = 'FAILED';

/**
 * @typedef {object} SimReply
 * What happened on the gateway's side of one call - before any gateway speaks its own dialect.
 * @property {string} operation       GatewayOperation
 * @property {boolean} answered       false = the gateway did not answer in time (TIMEOUT)
 * @property {'payment'|'refund'|null} entity record the gateway answers with; null = an error body
 * @property {string|null} errorCode  GatewayErrorCode of an error body
 * @property {object|null} payment    the gateway's payment record (lean gateway_transactions row)
 * @property {object|null} refund     the gateway's refund record
 * @property {number} latencyMs       unscaled time the gateway took
 * @property {boolean} replayed       true when an earlier call with the same handle was answered again
 */

/** @returns {SimReply} */
function buildReply(operation, fields = {}) {
	return {
		operation,
		answered: fields.answered ?? true,
		entity: fields.entity ?? null,
		errorCode: fields.errorCode ?? null,
		payment: fields.payment ?? null,
		refund: fields.refund ?? null,
		latencyMs: fields.latencyMs ?? 0,
		replayed: fields.replayed ?? false,
	};
}

/**
 * TEST FIXTURE - never loaded by the application. The brain shared by the simulated gateways the
 * test suite registers explicitly (routing strategies, fallback, circuit breaker, concurrency,
 * reconciliation fixtures). See ./index.js. It decides what a
 * call results in - from the gateway's simulator settings stored in MongoDB, or from the
 * per-request `simulate` hint - and keeps the gateway-side books in `gateway_transactions`
 * (the records settlements are generated from and reconciliation compares against).
 *
 * It knows nothing about native formats: the clients turn a SimReply into their own response
 * body and normalize that body into a GatewayResult.
 */
class SimulatorEngine {
	/** Source of randomness, a method so that tests can script it. @returns {number} [0, 1) */
	random() {
		return Math.random();
	}

	/** @returns {Date} */
	now() {
		return new Date();
	}

	/** @returns {Promise<object|null>} lean gateway document */
	async loadGateway(gatewayCode) {
		return findGatewayByCode(gatewayCode);
	}

	/** @private uniform integer in latencyMinMs..latencyMaxMs */
	pickLatency(simulator = {}) {
		const min = Math.max(0, Math.round(simulator.latencyMinMs ?? 0));
		const max = Math.max(min, Math.round(simulator.latencyMaxMs ?? min));
		return min + Math.floor(this.random() * (max - min + 1));
	}

	/** @private really waits the scaled latency (nothing under test) and hands the reply back */
	async finish(reply) {
		const waitMs = Math.round(reply.latencyMs * LATENCY_SCALE);
		if (waitMs > 0) await sleep(waitMs);
		return reply;
	}

	/** @private the outcome a `simulate` hint forces on this gateway, or null */
	hintedOutcome(gatewayCode, simulate) {
		if (!config.simulator.allowHints || !simulate || typeof simulate !== 'object') return null;
		const outcome = simulate.gateways?.[gatewayCode] ?? simulate.outcome ?? null;
		return Object.values(GatewayOutcome).includes(outcome) ? outcome : null;
	}

	/** @private error code of a forced failure */
	hintedErrorCode(simulate, fallback) {
		return isGatewayErrorCode(simulate?.errorCode) ? simulate.errorCode : fallback;
	}

	/** @private the hint, when hints are honoured */
	activeHint(simulate) {
		return config.simulator.allowHints && simulate && typeof simulate === 'object' ? simulate : null;
	}

	/** @private */
	newReference(prefix, refund = false) {
		return `${prefix}_${refund ? 'rf_' : ''}${randomString(REFERENCE_LENGTH)}`;
	}

	/** @private the first identifier that is present selects the payment record */
	async findPaymentRow(gatewayCode, { gatewayRef, attemptId, paymentId } = {}) {
		if (gatewayRef) {
			return GatewayTransaction.findOne({ gatewayCode, gatewayRef, kind: GatewayTxnKind.PAYMENT })
				.sort({ createdAt: 1 })
				.lean()
				.exec();
		}
		if (attemptId) return GatewayTransaction.findOne({ gatewayCode, attemptId }).lean().exec();
		if (paymentId) {
			return GatewayTransaction.findOne({ gatewayCode, paymentId, kind: GatewayTxnKind.PAYMENT })
				.sort({ createdAt: -1 })
				.lean()
				.exec();
		}
		return null;
	}

	/** @private */
	async findRefundRow(gatewayCode, { gatewayRefundRef, refundId } = {}) {
		if (gatewayRefundRef) {
			return GatewayTransaction.findOne({ gatewayCode, gatewayRefundRef, kind: GatewayTxnKind.REFUND }).lean().exec();
		}
		if (refundId) return GatewayTransaction.findOne({ gatewayCode, refundId }).lean().exec();
		return null;
	}

	/**
	 * @private Stores a gateway record. With `callbackType` the record and the job that will
	 * resolve it are written in one transaction. A duplicate key (two calls with the same
	 * attemptId / refundId racing) is reported instead of thrown.
	 * @returns {Promise<{ row: object|null, duplicate: boolean }>}
	 */
	async storeRow(doc, { callbackType } = {}) {
		try {
			if (callbackType) {
				await withTransaction(async (session) => {
					await GatewayTransaction.create([doc], { session });
					await queue.enqueue(
						SIM_CALLBACK_JOB,
						{ gatewayCode: doc.gatewayCode, gatewayTransactionId: doc._id, type: callbackType },
						{
							runAt: doc.pendingResolveAt,
							dedupeKey: `${SIM_CALLBACK_JOB}:${doc._id}`,
							maxAttempts: CALLBACK_JOB_MAX_ATTEMPTS,
							session,
						}
					);
				});
			} else {
				await GatewayTransaction.create(doc);
			}
		} catch (error) {
			if (!isDuplicateKeyError(error)) throw error;
			return { row: null, duplicate: true };
		}
		const row = await GatewayTransaction.findById(doc._id).lean().exec();
		return { row, duplicate: false };
	}

	/** @private decision 4 and 5 of the contract: the hint, else a random draw */
	decideAuthorize(gatewayCode, simulator, simulate) {
		const hinted = this.hintedOutcome(gatewayCode, simulate);
		if (hinted === GatewayOutcome.FAILED) {
			return { outcome: hinted, errorCode: this.hintedErrorCode(simulate, GatewayErrorCode.CARD_DECLINED) };
		}
		if (hinted === GatewayOutcome.TIMEOUT) return { outcome: hinted, completes: simulate.timeoutCompletes === true };
		if (hinted) return { outcome: hinted, forced: true };

		const timeoutRate = simulator.timeoutRate ?? 0;
		const pendingRate = simulator.pendingRate ?? 0;
		const draw = this.random();
		if (draw < timeoutRate) return { outcome: GatewayOutcome.TIMEOUT, completes: this.random() < LATE_SUCCESS_RATIO };
		if (draw < timeoutRate + pendingRate) return { outcome: GatewayOutcome.PENDING };
		if (this.random() < (simulator.successRate ?? 1)) return { outcome: GatewayOutcome.SUCCESS };
		if (this.random() < (simulator.retryableFailureRatio ?? 0)) {
			return { outcome: GatewayOutcome.FAILED, errorCode: GatewayErrorCode.GATEWAY_ERROR };
		}
		const index = Math.min(DECLINE_CODES.length - 1, Math.floor(this.random() * DECLINE_CODES.length));
		return { outcome: GatewayOutcome.FAILED, errorCode: DECLINE_CODES[index] };
	}

	/**
	 * @private how a pending record will resolve, and when. A PENDING forced by a hint resolves as
	 * `simulate.pendingResolution` (default SUCCESS); a randomly drawn one by `pendingSuccessRate`.
	 * @param {object} simulator gateway simulator settings
	 * @param {object|null} simulate the request's hint
	 * @param {Date} now
	 * @param {boolean} forced true when the hint forced the PENDING outcome
	 */
	planPending(simulator, simulate, now, forced) {
		const hint = this.activeHint(simulate);
		let outcome;
		if ([PENDING_SUCCESS, PENDING_FAILED].includes(hint?.pendingResolution)) outcome = hint.pendingResolution;
		else if (forced) outcome = PENDING_SUCCESS;
		else outcome = this.random() < (simulator.pendingSuccessRate ?? 1) ? PENDING_SUCCESS : PENDING_FAILED;
		const resolveMs = Number.isFinite(hint?.pendingResolveMs)
			? hint.pendingResolveMs
			: (simulator.pendingResolveMs ?? 5000);
		const resolveAt = new Date(now.getTime() + Math.round(Math.max(0, resolveMs) * LATENCY_SCALE));
		return { pendingOutcome: outcome, pendingResolveAt: resolveAt };
	}

	/** @private fields of a payment record that was approved */
	approvedFields(gateway, method, amount, capture, now) {
		if (!capture) return { status: GatewayTxnStatus.AUTHORIZED, authorizedAt: now };
		return {
			status: GatewayTxnStatus.CAPTURED,
			amountCaptured: amount,
			fee: calcFee(amount, gateway?.fees?.[method]),
			authorizedAt: now,
			capturedAt: now,
		};
	}

	/** @private why the gateway refuses the request outright, or null */
	requestProblem(gateway, request) {
		const { method, currency, amount } = request;
		if (!gateway.supportedMethods?.includes(method) || !gateway.fees?.[method]) return 'method';
		if (!gateway.supportedCurrencies?.includes(currency)) return 'currency';
		const min = gateway.limits?.minAmount ?? 0;
		const max = gateway.limits?.maxAmount ?? Number.MAX_SAFE_INTEGER;
		if (!Number.isSafeInteger(amount) || amount < min || amount > max) return 'amount';
		return null;
	}

	/**
	 * Authorizes (and with `request.capture` captures) a payment. Idempotent on attemptId.
	 * @param {string} gatewayCode
	 * @param {import('../../../src/modules/payment/gateways/IGatewayClient').AuthorizeRequest} request
	 * @param {{ refPrefix: string }} options
	 * @returns {Promise<SimReply>}
	 */
	async authorize(gatewayCode, request, options) {
		const operation = GatewayOperation.AUTHORIZE;
		const gateway = await this.loadGateway(gatewayCode);
		const simulator = gateway?.simulator ?? {};
		const latencyMs = this.pickLatency(simulator);

		// 1. Replay: the same attempt never charges twice.
		const existing = await this.findPaymentRow(gatewayCode, { attemptId: request.attemptId });
		if (existing) {
			return this.finish(buildReply(operation, { entity: 'payment', payment: existing, latencyMs, replayed: true }));
		}
		if (!gateway) {
			return this.finish(buildReply(operation, { errorCode: GatewayErrorCode.GATEWAY_UNAVAILABLE, latencyMs }));
		}

		// 2. Request checks.
		if (this.requestProblem(gateway, request)) {
			return this.finish(buildReply(operation, { errorCode: GatewayErrorCode.INVALID_REQUEST, latencyMs }));
		}

		// 3. Forced down.
		if (simulator.forcedDown) {
			return this.finish(buildReply(operation, { errorCode: GatewayErrorCode.GATEWAY_UNAVAILABLE, latencyMs }));
		}

		// 4 + 5. Hint, else random draw.
		const decision = this.decideAuthorize(gatewayCode, simulator, request.simulate);
		const now = this.now();
		const capture = request.capture !== false;
		const base = {
			_id: newId('gatewayTransaction'),
			gatewayCode,
			kind: GatewayTxnKind.PAYMENT,
			gatewayRef: this.newReference(options.refPrefix),
			paymentId: request.paymentId,
			attemptId: request.attemptId ?? null,
			merchantId: request.merchantId ?? null,
			method: request.method,
			currency: request.currency,
			amount: request.amount,
		};

		if (decision.outcome === GatewayOutcome.TIMEOUT) {
			// The caller gives up after the gateway timeout; a "late success" was processed anyway.
			if (decision.completes) {
				await this.storeRow({
					...base,
					...this.approvedFields(gateway, request.method, request.amount, capture, now),
				});
			}
			return this.finish(buildReply(operation, { answered: false, latencyMs: config.gateways.timeoutMs }));
		}

		if (decision.outcome === GatewayOutcome.FAILED && isRetryableGatewayError(decision.errorCode)) {
			// The gateway never registered the payment: no record, no reference.
			return this.finish(buildReply(operation, { errorCode: decision.errorCode, latencyMs }));
		}

		let doc;
		let callbackType;
		if (decision.outcome === GatewayOutcome.SUCCESS) {
			doc = { ...base, ...this.approvedFields(gateway, request.method, request.amount, capture, now) };
		} else if (decision.outcome === GatewayOutcome.PENDING) {
			const plan = this.planPending(simulator, request.simulate, now, decision.forced === true);
			doc = { ...base, status: GatewayTxnStatus.PENDING, captureOnResolve: capture, ...plan };
			callbackType =
				plan.pendingOutcome === PENDING_FAILED
					? GatewayCallbackTypes.PAYMENT_FAILED
					: capture
						? GatewayCallbackTypes.PAYMENT_CAPTURED
						: GatewayCallbackTypes.PAYMENT_AUTHORIZED;
		} else {
			doc = { ...base, status: GatewayTxnStatus.FAILED, errorCode: decision.errorCode, failedAt: now };
		}

		const stored = await this.storeRow(doc, { callbackType });
		if (stored.duplicate) {
			// A concurrent call with the same attemptId won: answer with ITS record.
			const winner = await this.findPaymentRow(gatewayCode, { attemptId: request.attemptId });
			return this.finish(buildReply(operation, { entity: 'payment', payment: winner, latencyMs, replayed: true }));
		}
		return this.finish(buildReply(operation, { entity: 'payment', payment: stored.row, latencyMs }));
	}

	/**
	 * Captures an authorized payment.
	 * @param {string} gatewayCode
	 * @param {import('../../../src/modules/payment/gateways/IGatewayClient').CaptureRequest} request
	 * @returns {Promise<SimReply>}
	 */
	async capture(gatewayCode, request) {
		const operation = GatewayOperation.CAPTURE;
		const gateway = await this.loadGateway(gatewayCode);
		const simulator = gateway?.simulator ?? {};
		const latencyMs = this.pickLatency(simulator);
		const failWith = (errorCode, payment = null) =>
			this.finish(buildReply(operation, { errorCode, payment, latencyMs }));

		if (!gateway || simulator.forcedDown) return failWith(GatewayErrorCode.GATEWAY_UNAVAILABLE);
		const hinted = this.hintedOutcome(gatewayCode, request.simulate);
		if (hinted === GatewayOutcome.FAILED) {
			return failWith(this.hintedErrorCode(request.simulate, GatewayErrorCode.GATEWAY_ERROR));
		}
		const timesOut = hinted === GatewayOutcome.TIMEOUT;
		if (timesOut && request.simulate.timeoutCompletes !== true) {
			return this.finish(buildReply(operation, { answered: false, latencyMs: config.gateways.timeoutMs }));
		}

		const row = await this.findPaymentRow(gatewayCode, { gatewayRef: request.gatewayRef });
		if (!row) return failWith(GatewayErrorCode.TRANSACTION_NOT_FOUND);
		if (row.status !== GatewayTxnStatus.AUTHORIZED) return failWith(GatewayErrorCode.INVALID_STATE, row);
		const amount = request.amount ?? row.amount;
		if (!Number.isSafeInteger(amount) || amount < 1) return failWith(GatewayErrorCode.INVALID_REQUEST, row);
		if (amount > row.amount) return failWith(GatewayErrorCode.AMOUNT_EXCEEDS_AUTHORIZED, row);

		const captured = await GatewayTransaction.findOneAndUpdate(
			{ _id: row._id, status: GatewayTxnStatus.AUTHORIZED },
			{
				$set: {
					status: GatewayTxnStatus.CAPTURED,
					amountCaptured: amount,
					fee: calcFee(amount, gateway.fees?.[row.method]),
					capturedAt: this.now(),
				},
			},
			{ returnDocument: 'after' }
		)
			.lean()
			.exec();
		// Lost a race against another capture / void of the same payment.
		if (!captured) return failWith(GatewayErrorCode.INVALID_STATE, row);
		if (timesOut) {
			return this.finish(buildReply(operation, { answered: false, latencyMs: config.gateways.timeoutMs }));
		}
		return this.finish(buildReply(operation, { entity: 'payment', payment: captured, latencyMs }));
	}

	/**
	 * Voids an authorization, abandons a pending payment, or reverses a capture that nobody was
	 * told about (a late success that has neither been refunded nor settled).
	 * @param {string} gatewayCode
	 * @param {import('../../../src/modules/payment/gateways/IGatewayClient').VoidRequest} request
	 * @returns {Promise<SimReply>}
	 */
	async voidPayment(gatewayCode, request) {
		const operation = GatewayOperation.VOID;
		const gateway = await this.loadGateway(gatewayCode);
		const simulator = gateway?.simulator ?? {};
		const latencyMs = this.pickLatency(simulator);
		const failWith = (errorCode, payment = null) =>
			this.finish(buildReply(operation, { errorCode, payment, latencyMs }));

		if (!gateway || simulator.forcedDown) return failWith(GatewayErrorCode.GATEWAY_UNAVAILABLE);
		const hinted = this.hintedOutcome(gatewayCode, request.simulate);
		if (hinted === GatewayOutcome.FAILED) {
			return failWith(this.hintedErrorCode(request.simulate, GatewayErrorCode.GATEWAY_ERROR));
		}
		const timesOut = hinted === GatewayOutcome.TIMEOUT;
		if (timesOut && request.simulate.timeoutCompletes !== true) {
			return this.finish(buildReply(operation, { answered: false, latencyMs: config.gateways.timeoutMs }));
		}

		const row = await this.findPaymentRow(gatewayCode, { gatewayRef: request.gatewayRef });
		if (!row) return failWith(GatewayErrorCode.TRANSACTION_NOT_FOUND);

		const voided = await GatewayTransaction.findOneAndUpdate(
			{
				_id: row._id,
				$or: [
					{ status: { $in: [GatewayTxnStatus.AUTHORIZED, GatewayTxnStatus.PENDING] } },
					{ status: GatewayTxnStatus.CAPTURED, amountRefunded: 0, settlementId: null },
				],
			},
			{ $set: { status: GatewayTxnStatus.VOIDED, voidedAt: this.now(), amountCaptured: 0, fee: 0 } },
			{ returnDocument: 'after' }
		)
			.lean()
			.exec();
		if (!voided) return failWith(GatewayErrorCode.INVALID_STATE, row);
		if (timesOut) {
			return this.finish(buildReply(operation, { answered: false, latencyMs: config.gateways.timeoutMs }));
		}
		return this.finish(buildReply(operation, { entity: 'payment', payment: voided, latencyMs }));
	}

	/**
	 * @private Books a refund against the payment record: the conditional `$inc` is what keeps
	 * the gateway from ever refunding more than it captured, however many refunds race.
	 * @returns {Promise<object|null>} the updated payment record, or null when it cannot be refunded
	 */
	async bookRefund(paymentRowId, amount, session) {
		return GatewayTransaction.findOneAndUpdate(
			{
				_id: paymentRowId,
				status: GatewayTxnStatus.CAPTURED,
				$expr: { $gte: [{ $subtract: ['$amountCaptured', '$amountRefunded'] }, amount] },
			},
			{ $inc: { amountRefunded: amount } },
			{ returnDocument: 'after', session }
		)
			.lean()
			.exec();
	}

	/**
	 * Refunds (part of) a captured payment. Idempotent on refundId.
	 * @param {string} gatewayCode
	 * @param {import('../../../src/modules/payment/gateways/IGatewayClient').RefundRequest} request
	 * @param {{ refPrefix: string }} options
	 * @returns {Promise<SimReply>}
	 */
	async refund(gatewayCode, request, options) {
		const operation = GatewayOperation.REFUND;
		const gateway = await this.loadGateway(gatewayCode);
		const simulator = gateway?.simulator ?? {};
		const latencyMs = this.pickLatency(simulator);
		const failWith = (errorCode, payment = null) =>
			this.finish(buildReply(operation, { errorCode, payment, latencyMs }));
		const replay = (refund) =>
			this.finish(buildReply(operation, { entity: 'refund', refund, latencyMs, replayed: true }));

		// Replay: the same refundId never refunds twice.
		const existing = await this.findRefundRow(gatewayCode, { refundId: request.refundId });
		if (existing) return replay(existing);

		if (!gateway || simulator.forcedDown) return failWith(GatewayErrorCode.GATEWAY_UNAVAILABLE);

		const paymentRow = await this.findPaymentRow(gatewayCode, { gatewayRef: request.gatewayRef });
		if (!paymentRow) return failWith(GatewayErrorCode.TRANSACTION_NOT_FOUND);
		if (paymentRow.status !== GatewayTxnStatus.CAPTURED) return failWith(GatewayErrorCode.INVALID_STATE, paymentRow);
		const amount = request.amount;
		if (!Number.isSafeInteger(amount) || amount < 1) return failWith(GatewayErrorCode.INVALID_REQUEST, paymentRow);
		if (amount > paymentRow.amountCaptured - paymentRow.amountRefunded) {
			return failWith(GatewayErrorCode.REFUND_EXCEEDS_CAPTURED, paymentRow);
		}

		const now = this.now();
		const base = {
			_id: newId('gatewayTransaction'),
			gatewayCode,
			kind: GatewayTxnKind.REFUND,
			gatewayRef: paymentRow.gatewayRef,
			gatewayRefundRef: this.newReference(options.refPrefix, true),
			paymentId: paymentRow.paymentId,
			refundId: request.refundId ?? null,
			merchantId: request.merchantId ?? paymentRow.merchantId,
			method: paymentRow.method,
			currency: paymentRow.currency,
			amount,
			fee: 0,
		};
		const afterDuplicate = async () => replay(await this.findRefundRow(gatewayCode, { refundId: request.refundId }));

		const hinted = this.hintedOutcome(gatewayCode, request.simulate);
		if (hinted === GatewayOutcome.FAILED) {
			const errorCode = this.hintedErrorCode(request.simulate, GatewayErrorCode.GATEWAY_ERROR);
			// A retryable failure never reached the gateway's books; a refusal is on record.
			if (isRetryableGatewayError(errorCode)) return failWith(errorCode, paymentRow);
			const stored = await this.storeRow({ ...base, status: GatewayTxnStatus.FAILED, errorCode, failedAt: now });
			if (stored.duplicate) return afterDuplicate();
			return this.finish(buildReply(operation, { entity: 'refund', refund: stored.row, latencyMs }));
		}
		const timesOut = hinted === GatewayOutcome.TIMEOUT;
		if (timesOut && request.simulate.timeoutCompletes !== true) {
			return this.finish(buildReply(operation, { answered: false, latencyMs: config.gateways.timeoutMs }));
		}
		if (hinted === GatewayOutcome.PENDING) {
			const plan = this.planPending(simulator, request.simulate, now, true);
			const stored = await this.storeRow(
				{ ...base, status: GatewayTxnStatus.PENDING, ...plan },
				{
					callbackType:
						plan.pendingOutcome === PENDING_FAILED
							? GatewayCallbackTypes.REFUND_FAILED
							: GatewayCallbackTypes.REFUND_PROCESSED,
				}
			);
			if (stored.duplicate) return afterDuplicate();
			return this.finish(buildReply(operation, { entity: 'refund', refund: stored.row, latencyMs }));
		}

		// Processed: the refund record and the payment record change together or not at all.
		let booked;
		try {
			booked = await withTransaction(
				async (session) => {
					const payment = await this.bookRefund(paymentRow._id, amount, session);
					if (!payment) return null;
					await GatewayTransaction.create([{ ...base, status: GatewayTxnStatus.PROCESSED, processedAt: now }], {
						session,
					});
					return payment;
				},
				{ maxRetries: REFUND_TRANSACTION_RETRIES }
			);
		} catch (error) {
			if (!isDuplicateKeyError(error)) throw error;
			return afterDuplicate();
		}
		if (!booked) {
			const current = await GatewayTransaction.findById(paymentRow._id).lean().exec();
			const errorCode =
				current?.status === GatewayTxnStatus.CAPTURED
					? GatewayErrorCode.REFUND_EXCEEDS_CAPTURED
					: GatewayErrorCode.INVALID_STATE;
			return failWith(errorCode, current);
		}
		if (timesOut) {
			return this.finish(buildReply(operation, { answered: false, latencyMs: config.gateways.timeoutMs }));
		}
		const refund = await GatewayTransaction.findById(base._id).lean().exec();
		return this.finish(buildReply(operation, { entity: 'refund', refund, payment: booked, latencyMs }));
	}

	/**
	 * Current state of a payment on the gateway's side. A pending record that is due is resolved first.
	 * @param {string} gatewayCode
	 * @param {import('../../../src/modules/payment/gateways/IGatewayClient').FetchStatusRequest} request
	 * @returns {Promise<SimReply>}
	 */
	async fetchStatus(gatewayCode, request) {
		const operation = GatewayOperation.FETCH_STATUS;
		const gateway = await this.loadGateway(gatewayCode);
		const latencyMs = this.pickLatency(gateway?.simulator);
		let row = await this.findPaymentRow(gatewayCode, request);
		if (!row) {
			return this.finish(buildReply(operation, { errorCode: GatewayErrorCode.TRANSACTION_NOT_FOUND, latencyMs }));
		}
		if (this.isDue(row)) row = await this.resolvePending(row._id);
		return this.finish(buildReply(operation, { entity: 'payment', payment: row, latencyMs }));
	}

	/**
	 * Current state of a refund on the gateway's side.
	 * @param {string} gatewayCode
	 * @param {import('../../../src/modules/payment/gateways/IGatewayClient').FetchRefundStatusRequest} request
	 * @returns {Promise<SimReply>}
	 */
	async fetchRefundStatus(gatewayCode, request) {
		const operation = GatewayOperation.FETCH_REFUND_STATUS;
		const gateway = await this.loadGateway(gatewayCode);
		const latencyMs = this.pickLatency(gateway?.simulator);
		let row = await this.findRefundRow(gatewayCode, request);
		if (!row || row.kind !== GatewayTxnKind.REFUND) {
			return this.finish(buildReply(operation, { errorCode: GatewayErrorCode.TRANSACTION_NOT_FOUND, latencyMs }));
		}
		if (this.isDue(row)) row = await this.resolvePending(row._id);
		return this.finish(buildReply(operation, { entity: 'refund', refund: row, latencyMs }));
	}

	/**
	 * Liveness of the gateway.
	 * @param {string} gatewayCode
	 * @returns {Promise<import('../../../src/modules/payment/gateways/IGatewayClient').GatewayHealth>}
	 */
	async healthCheck(gatewayCode) {
		const gateway = await this.loadGateway(gatewayCode);
		if (!gateway) return { healthy: false, latencyMs: 0, error: 'gateway is not configured' };
		const latencyMs = this.pickLatency(gateway.simulator);
		await this.finish({ latencyMs });
		const forcedDown = gateway.simulator?.forcedDown === true;
		return { healthy: !forcedDown, latencyMs, error: forcedDown ? 'gateway unavailable' : null };
	}

	/** @private a pending record whose resolve time has passed */
	isDue(row) {
		return (
			row.status === GatewayTxnStatus.PENDING &&
			row.pendingResolveAt instanceof Date &&
			row.pendingResolveAt.getTime() <= this.now().getTime()
		);
	}

	/**
	 * Resolves a pending gateway record to its planned outcome. Idempotent and safe to race:
	 * the status change is a guarded update, so the record is resolved exactly once whoever
	 * gets there first (the callback job, or a fetchStatus call).
	 * @param {string} gatewayTransactionId
	 * @returns {Promise<object|null>} the record after resolution (lean), null when it does not exist
	 */
	async resolvePending(gatewayTransactionId) {
		const row = await GatewayTransaction.findById(gatewayTransactionId).lean().exec();
		if (!row || row.status !== GatewayTxnStatus.PENDING) return row;
		const now = this.now();
		const succeeds = row.pendingOutcome !== PENDING_FAILED;

		if (row.kind === GatewayTxnKind.REFUND) return this.resolvePendingRefund(row, succeeds, now);

		let set;
		if (!succeeds) {
			set = { status: GatewayTxnStatus.FAILED, errorCode: GatewayErrorCode.AUTHENTICATION_FAILED, failedAt: now };
		} else {
			const gateway = await this.loadGateway(row.gatewayCode);
			set = this.approvedFields(gateway, row.method, row.amount, row.captureOnResolve, now);
		}
		await GatewayTransaction.updateOne({ _id: row._id, status: GatewayTxnStatus.PENDING }, { $set: set }).exec();
		return GatewayTransaction.findById(row._id).lean().exec();
	}

	/** @private */
	async resolvePendingRefund(row, succeeds, now) {
		const failed = (errorCode) => ({ status: GatewayTxnStatus.FAILED, errorCode, failedAt: now });
		if (!succeeds) {
			await GatewayTransaction.updateOne(
				{ _id: row._id, status: GatewayTxnStatus.PENDING },
				{ $set: failed(GatewayErrorCode.INSUFFICIENT_FUNDS) }
			).exec();
			return GatewayTransaction.findById(row._id).lean().exec();
		}

		await withTransaction(
			async (session) => {
				const claimed = await GatewayTransaction.findOneAndUpdate(
					{ _id: row._id, status: GatewayTxnStatus.PENDING },
					{ $set: { status: GatewayTxnStatus.PROCESSED, processedAt: now } },
					{ returnDocument: 'after', session }
				)
					.lean()
					.exec();
				// Somebody else resolved it in the meantime.
				if (!claimed) return;
				const parent = await GatewayTransaction.findOne({
					gatewayCode: row.gatewayCode,
					gatewayRef: row.gatewayRef,
					kind: GatewayTxnKind.PAYMENT,
				})
					.sort({ createdAt: 1 })
					.session(session)
					.lean()
					.exec();
				const booked = parent ? await this.bookRefund(parent._id, row.amount, session) : null;
				if (!booked) {
					// Nothing left to refund on the gateway's side: the refund fails instead.
					await GatewayTransaction.updateOne(
						{ _id: row._id },
						{ $set: { ...failed(GatewayErrorCode.REFUND_EXCEEDS_CAPTURED), processedAt: null } },
						{ session }
					).exec();
				}
			},
			{ maxRetries: REFUND_TRANSACTION_RETRIES }
		);
		return GatewayTransaction.findById(row._id).lean().exec();
	}

	/**
	 * The callback a gateway sends for a record that started out pending and has resolved.
	 * @param {object} row gateway_transactions row
	 * @returns {string|null} GatewayCallbackTypes value, null when there is nothing to announce
	 */
	callbackTypeFor(row) {
		if (!row || !row.pendingOutcome) return null;
		if (row.kind === GatewayTxnKind.REFUND) {
			if (row.status === GatewayTxnStatus.PROCESSED) return GatewayCallbackTypes.REFUND_PROCESSED;
			if (row.status === GatewayTxnStatus.FAILED) return GatewayCallbackTypes.REFUND_FAILED;
			return null;
		}
		if (row.status === GatewayTxnStatus.CAPTURED) return GatewayCallbackTypes.PAYMENT_CAPTURED;
		if (row.status === GatewayTxnStatus.AUTHORIZED) return GatewayCallbackTypes.PAYMENT_AUTHORIZED;
		if (row.status === GatewayTxnStatus.FAILED) return GatewayCallbackTypes.PAYMENT_FAILED;
		return null;
	}
}

const simulatorEngine = new SimulatorEngine();

module.exports = { SimulatorEngine, simulatorEngine, buildReply, LATE_SUCCESS_RATIO };
