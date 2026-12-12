const { SimGatewayCodes, SIM_CALLBACK_JOB } = require('./constants.js');
const { registerSimulatedGateways, deliverSimulatedCallback } = require('./index.js');
const { simulatorEngine } = require('./SimulatorEngine.js');
const config = require('../../../src/config.js');
const Gateway = require('../../../src/database/models/gateway.js');
const GatewayTransaction = require('../../../src/database/models/gatewayTransaction.js');
const Job = require('../../../src/database/models/job.js');
const { GatewayFactory } = require('../../../src/modules/payment/gateways/GatewayFactory.js');
const webhookService = require('../../../src/modules/webhook/service.js');
const { queue } = require('../../../src/shared/queue/index.js');
const { registerJobs } = require('../../../src/shared/queue/RegisterJobs.js');
const { newId } = require('../../../src/shared/utils/ids.js');
const { calcFee } = require('../../../src/shared/utils/money.js');
const { fail, ok } = require('../../../src/shared/utils/serviceResult.js');
const { useTestDb, clearTestDb, createGateways } = require('../../helpers');

/*
 * Tests of the TEST FIXTURE simulated gateways (tests/fixtures/simulatedGateway): the routing,
 * fallback, circuit-breaker, concurrency and reconciliation tests rely on their behaviour.
 */

const PREFIX = { sim_bravo: 'simb_', sim_charlie: 'simc_', sim_alpha: 'sima_' };

/** A gateway-native fingerprint of each dialect, to prove results are normalized from native bodies. */
const NATIVE_MARKER = {
	sim_bravo: (raw) => raw.body.entity === 'payment' || raw.body.entity === 'refund' || Boolean(raw.body.error?.reason),
	sim_charlie: (raw) => ['payment_intent', 'refund'].includes(raw.body.object) || Boolean(raw.body.error?.type),
	sim_alpha: (raw) => typeof raw.body.status === 'number',
};

function authorizeRequest(fields = {}) {
	return {
		paymentId: newId('payment'),
		attemptId: newId('paymentAttempt'),
		merchantId: 'mer_test0000000000000000001',
		amount: 100000,
		currency: 'INR',
		method: 'card',
		methodDetails: { cardNetwork: 'visa', cardLast4: '4242' },
		capture: true,
		simulate: { outcome: 'SUCCESS' },
		...fields,
	};
}

const runCallbacks = () => queue.runUntilIdle({ ignoreRunAt: true, names: [SIM_CALLBACK_JOB] });

describe('simulated gateway clients', () => {
	useTestDb();
	let gateways;

	beforeAll(() => {
		registerJobs();
		registerSimulatedGateways();
	});

	beforeEach(async () => {
		await clearTestDb();
		gateways = await createGateways();
	});

	describe.each(SimGatewayCodes)('%s', (code) => {
		const client = () => GatewayFactory.getClient(code);
		const feeOf = (amount) => calcFee(amount, gateways[code].fees.card);

		it('authorize + capture in one call: SUCCESS, CAPTURED, fee from the gateway settings', async () => {
			const request = authorizeRequest();
			const result = await client().authorize('req_test', request);
			expect(result).toMatchObject({
				outcome: 'SUCCESS',
				operation: 'AUTHORIZE',
				gatewayCode: code,
				retryable: false,
				gatewayStatus: 'CAPTURED',
				amount: 100000,
				fee: feeOf(100000),
				error: null,
			});
			expect(result.gatewayRef.startsWith(PREFIX[code])).toBe(true);
			expect(result.gatewayRef).toHaveLength(PREFIX[code].length + 18);
			expect(NATIVE_MARKER[code](result.raw)).toBe(true);
			const row = await GatewayTransaction.findOne({ gatewayCode: code, attemptId: request.attemptId }).lean();
			expect(row).toMatchObject({
				kind: 'PAYMENT',
				status: 'CAPTURED',
				gatewayRef: result.gatewayRef,
				paymentId: request.paymentId,
				amount: 100000,
				amountCaptured: 100000,
				fee: feeOf(100000),
			});
			expect(row.capturedAt).toBeInstanceOf(Date);
		});

		it('authorize only, then a partial capture; a second capture is refused', async () => {
			const authorized = await client().authorize('req_test', authorizeRequest({ capture: false }));
			expect(authorized).toMatchObject({ outcome: 'SUCCESS', gatewayStatus: 'AUTHORIZED', fee: null, amount: 100000 });

			const captured = await client().capture('req_test', {
				paymentId: 'pay_x',
				merchantId: 'mer_x',
				gatewayRef: authorized.gatewayRef,
				amount: 60000,
				currency: 'INR',
			});
			expect(captured).toMatchObject({
				outcome: 'SUCCESS',
				operation: 'CAPTURE',
				gatewayStatus: 'CAPTURED',
				amount: 60000,
				fee: feeOf(60000),
			});

			const again = await client().capture('req_test', {
				gatewayRef: authorized.gatewayRef,
				amount: 1000,
				currency: 'INR',
			});
			expect(again).toMatchObject({ outcome: 'FAILED', retryable: false, error: { code: 'INVALID_STATE' } });
		});

		it('capture above the authorized amount fails with AMOUNT_EXCEEDS_AUTHORIZED', async () => {
			const authorized = await client().authorize('req_test', authorizeRequest({ capture: false }));
			const result = await client().capture('req_test', {
				gatewayRef: authorized.gatewayRef,
				amount: 100001,
				currency: 'INR',
			});
			expect(result).toMatchObject({
				outcome: 'FAILED',
				error: { code: 'AMOUNT_EXCEEDS_AUTHORIZED' },
				retryable: false,
			});
		});

		it('a decline is FAILED, not retryable, with the reference on record', async () => {
			const request = authorizeRequest({ simulate: { outcome: 'FAILED', errorCode: 'INSUFFICIENT_FUNDS' } });
			const result = await client().authorize('req_test', request);
			expect(result).toMatchObject({
				outcome: 'FAILED',
				retryable: false,
				gatewayStatus: 'FAILED',
				error: { code: 'INSUFFICIENT_FUNDS', message: expect.any(String) },
			});
			expect(result.gatewayRef.startsWith(PREFIX[code])).toBe(true);
			expect(NATIVE_MARKER[code](result.raw)).toBe(true);
			const row = await GatewayTransaction.findOne({ attemptId: request.attemptId }).lean();
			expect(row).toMatchObject({ status: 'FAILED', errorCode: 'INSUFFICIENT_FUNDS' });
		});

		it.each([
			'CARD_DECLINED',
			'EXPIRED_CARD',
			'INVALID_CARD',
			'AUTHENTICATION_FAILED',
			'FRAUD_SUSPECTED',
			'LIMIT_EXCEEDED',
		])('decline %s round-trips through the native vocabulary', async (errorCode) => {
			const result = await client().authorize(
				'req_test',
				authorizeRequest({ simulate: { outcome: 'FAILED', errorCode } })
			);
			expect(result.error.code).toBe(errorCode);
			expect(result.retryable).toBe(false);
		});

		it('a retryable failure never reaches the books: no reference, no record', async () => {
			for (const errorCode of ['GATEWAY_ERROR', 'RATE_LIMITED']) {
				const request = authorizeRequest({ simulate: { outcome: 'FAILED', errorCode } });
				const result = await client().authorize('req_test', request);
				expect(result).toMatchObject({
					outcome: 'FAILED',
					retryable: true,
					gatewayRef: null,
					error: { code: errorCode },
				});
				expect(NATIVE_MARKER[code](result.raw)).toBe(true);
			}
			expect(await GatewayTransaction.countDocuments()).toBe(0);
		});

		it('forced down: GATEWAY_UNAVAILABLE, retryable, no record - and the health probe says unhealthy', async () => {
			await Gateway.collection.updateOne({ code }, { $set: { 'simulator.forcedDown': true } });
			const result = await client().authorize('req_test', authorizeRequest());
			expect(result).toMatchObject({
				outcome: 'FAILED',
				retryable: true,
				gatewayRef: null,
				error: { code: 'GATEWAY_UNAVAILABLE' },
			});
			expect(await GatewayTransaction.countDocuments()).toBe(0);
			expect(await client().healthCheck('req_test')).toEqual({
				healthy: false,
				latencyMs: expect.any(Number),
				error: 'gateway unavailable',
			});
		});

		it('an unsupported request is refused as INVALID_REQUEST (not retryable)', async () => {
			const request =
				code === 'sim_charlie' ? authorizeRequest({ method: 'upi' }) : authorizeRequest({ currency: 'USD' });
			const result = await client().authorize('req_test', request);
			expect(result).toMatchObject({ outcome: 'FAILED', retryable: false, error: { code: 'INVALID_REQUEST' } });
			const tooSmall = await client().authorize('req_test', authorizeRequest({ amount: 1 }));
			expect(tooSmall.error.code).toBe('INVALID_REQUEST');
		});

		it('a timeout: retryable, no reference; nothing on record unless the gateway processed it late', async () => {
			const lost = await client().authorize('req_test', authorizeRequest({ simulate: { outcome: 'TIMEOUT' } }));
			expect(lost).toMatchObject({
				outcome: 'TIMEOUT',
				retryable: true,
				gatewayRef: null,
				error: { code: 'GATEWAY_TIMEOUT' },
				latencyMs: config.gateways.timeoutMs,
			});
			expect(await GatewayTransaction.countDocuments()).toBe(0);

			// "Late success": PayFlow gave up, the gateway charged anyway. fetchStatus finds it, void reverses it.
			const request = authorizeRequest({ simulate: { outcome: 'TIMEOUT', timeoutCompletes: true } });
			const late = await client().authorize('req_test', request);
			expect(late.outcome).toBe('TIMEOUT');
			const status = await client().fetchStatus('req_test', { attemptId: request.attemptId });
			expect(status).toMatchObject({
				outcome: 'SUCCESS',
				operation: 'FETCH_STATUS',
				gatewayStatus: 'CAPTURED',
				fee: feeOf(100000),
			});
			const voided = await client().voidPayment('req_test', { gatewayRef: status.gatewayRef, currency: 'INR' });
			expect(voided).toMatchObject({ outcome: 'SUCCESS', operation: 'VOID', gatewayStatus: 'VOIDED' });
			const after = await client().fetchStatus('req_test', { gatewayRef: status.gatewayRef });
			expect(after).toMatchObject({ outcome: 'FAILED', gatewayStatus: 'VOIDED', error: { code: 'INVALID_STATE' } });
		});

		it('fetchStatus of an unknown payment: TRANSACTION_NOT_FOUND, not retryable', async () => {
			const result = await client().fetchStatus('req_test', { gatewayRef: `${PREFIX[code]}unknown` });
			expect(result).toMatchObject({ outcome: 'FAILED', retryable: false, error: { code: 'TRANSACTION_NOT_FOUND' } });
			const refund = await client().fetchRefundStatus('req_test', { refundId: 'ref_unknown' });
			expect(refund.error.code).toBe('TRANSACTION_NOT_FOUND');
		});

		it('authorize is idempotent on attemptId, also under concurrency', async () => {
			const request = authorizeRequest();
			const results = await Promise.all(Array.from({ length: 6 }, () => client().authorize('req_test', request)));
			const refs = new Set(results.map((result) => result.gatewayRef));
			expect(refs.size).toBe(1);
			expect(results.every((result) => result.outcome === 'SUCCESS')).toBe(true);
			expect(await GatewayTransaction.countDocuments({ attemptId: request.attemptId })).toBe(1);
			const replay = await client().authorize('req_test', { ...request, simulate: { outcome: 'FAILED' } });
			expect(replay).toMatchObject({ outcome: 'SUCCESS', gatewayRef: [...refs][0] });
		});

		it('refunds: processed, idempotent on refundId, never more than captured', async () => {
			const payment = await client().authorize('req_test', authorizeRequest());
			const refundId = newId('refund');
			const refund = await client().refund('req_test', {
				paymentId: 'pay_x',
				refundId,
				merchantId: 'mer_x',
				gatewayRef: payment.gatewayRef,
				amount: 40000,
				currency: 'INR',
			});
			expect(refund).toMatchObject({
				outcome: 'SUCCESS',
				operation: 'REFUND',
				gatewayStatus: 'PROCESSED',
				gatewayRef: payment.gatewayRef,
				amount: 40000,
				fee: 0,
			});
			expect(refund.gatewayRefundRef.startsWith(`${PREFIX[code]}rf_`)).toBe(true);

			const replay = await client().refund('req_test', {
				refundId,
				gatewayRef: payment.gatewayRef,
				amount: 40000,
				currency: 'INR',
			});
			expect(replay.gatewayRefundRef).toBe(refund.gatewayRefundRef);
			const paymentRow = await GatewayTransaction.findOne({ gatewayRef: payment.gatewayRef, kind: 'PAYMENT' }).lean();
			expect(paymentRow.amountRefunded).toBe(40000);

			const tooMuch = await client().refund('req_test', {
				refundId: newId('refund'),
				gatewayRef: payment.gatewayRef,
				amount: 60001,
				currency: 'INR',
			});
			expect(tooMuch).toMatchObject({
				outcome: 'FAILED',
				retryable: false,
				error: { code: 'REFUND_EXCEEDS_CAPTURED' },
			});

			const status = await client().fetchRefundStatus('req_test', { refundId });
			expect(status).toMatchObject({
				outcome: 'SUCCESS',
				gatewayStatus: 'PROCESSED',
				gatewayRefundRef: refund.gatewayRefundRef,
			});
			const byRef = await client().fetchRefundStatus('req_test', { gatewayRefundRef: refund.gatewayRefundRef });
			expect(byRef.outcome).toBe('SUCCESS');
		});

		it('concurrent refunds can never exceed the captured amount', async () => {
			const payment = await client().authorize('req_test', authorizeRequest());
			const results = await Promise.all(
				Array.from({ length: 6 }, () =>
					client().refund('req_test', {
						refundId: newId('refund'),
						gatewayRef: payment.gatewayRef,
						amount: 30000,
						currency: 'INR',
					})
				)
			);
			const succeeded = results.filter((result) => result.outcome === 'SUCCESS');
			expect(succeeded).toHaveLength(3);
			expect(
				results
					.filter((result) => result.outcome === 'FAILED')
					.every((result) => result.error.code === 'REFUND_EXCEEDS_CAPTURED')
			).toBe(true);
			const paymentRow = await GatewayTransaction.findOne({ gatewayRef: payment.gatewayRef, kind: 'PAYMENT' }).lean();
			expect(paymentRow.amountRefunded).toBe(90000);
			expect(await GatewayTransaction.countDocuments({ kind: 'REFUND', status: 'PROCESSED' })).toBe(3);
		});

		it('a pending payment resolves through a signed native callback delivered by the job', async () => {
			const received = [];
			jest
				.spyOn(webhookService, 'receiveGatewayCallback')
				.mockImplementation(async (gatewayCode, rawBody, signature) => {
					const target = GatewayFactory.getClient(gatewayCode);
					received.push({
						valid: target.verifyCallback(rawBody, signature),
						event: target.parseCallback(rawBody),
						rawBody,
					});
					return ok({ status: 'PROCESSED', inboundEventId: 'ige_test' });
				});

			const request = authorizeRequest({ simulate: { outcome: 'PENDING', pendingResolution: 'SUCCESS' } });
			const pending = await client().authorize('req_test', request);
			expect(pending).toMatchObject({ outcome: 'PENDING', retryable: false, gatewayStatus: 'PENDING', error: null });
			const row = await GatewayTransaction.findOne({ attemptId: request.attemptId }).lean();
			expect(row).toMatchObject({ status: 'PENDING', pendingOutcome: 'SUCCESS', captureOnResolve: true });
			const job = await Job.findOne({ dedupeKey: `gateway.sim_callback:${row._id}` }).lean();
			expect(job.payload).toEqual({ gatewayCode: code, gatewayTransactionId: row._id, type: 'payment.captured' });

			expect(await runCallbacks()).toBe(1);
			expect(received).toHaveLength(1);
			expect(received[0].valid).toBe(true);
			expect(received[0].event).toMatchObject({
				gatewayCode: code,
				eventId: `${pending.gatewayRef}:payment.captured`,
				type: 'payment.captured',
				gatewayRef: pending.gatewayRef,
				gatewayRefundRef: null,
				paymentId: request.paymentId,
				refundId: null,
				amount: 100000,
				fee: feeOf(100000),
				error: null,
			});
			expect(typeof received[0].event.occurredAt).toBe('string');
			// Each gateway speaks its own dialect on the wire.
			expect(received[0].rawBody).not.toContain('"type":"payment.captured"');

			const status = await client().fetchStatus('req_test', { gatewayRef: pending.gatewayRef });
			expect(status).toMatchObject({ outcome: 'SUCCESS', gatewayStatus: 'CAPTURED' });
		});

		it('a pending payment that fails resolves as payment.failed with an error', async () => {
			const events = [];
			jest.spyOn(webhookService, 'receiveGatewayCallback').mockImplementation(async (gatewayCode, rawBody) => {
				events.push(GatewayFactory.getClient(gatewayCode).parseCallback(rawBody));
				return ok({ status: 'PROCESSED', inboundEventId: 'ige_test' });
			});
			await client().authorize(
				'req_test',
				authorizeRequest({ capture: false, simulate: { outcome: 'PENDING', pendingResolution: 'FAILED' } })
			);
			await runCallbacks();
			expect(events[0]).toMatchObject({ type: 'payment.failed', error: { code: 'AUTHENTICATION_FAILED' } });
		});

		it('an authorize-only pending payment resolves as payment.authorized', async () => {
			const events = [];
			jest.spyOn(webhookService, 'receiveGatewayCallback').mockImplementation(async (gatewayCode, rawBody) => {
				events.push(GatewayFactory.getClient(gatewayCode).parseCallback(rawBody));
				return ok({ status: 'PROCESSED', inboundEventId: 'ige_test' });
			});
			await client().authorize('req_test', authorizeRequest({ capture: false, simulate: { outcome: 'PENDING' } }));
			await runCallbacks();
			expect(events[0]).toMatchObject({ type: 'payment.authorized', amount: 100000, fee: null });
		});

		it('a pending refund resolves through a refund.processed callback', async () => {
			const events = [];
			jest.spyOn(webhookService, 'receiveGatewayCallback').mockImplementation(async (gatewayCode, rawBody) => {
				events.push(GatewayFactory.getClient(gatewayCode).parseCallback(rawBody));
				return ok({ status: 'PROCESSED', inboundEventId: 'ige_test' });
			});
			const payment = await client().authorize('req_test', authorizeRequest());
			const refundId = newId('refund');
			const pending = await client().refund('req_test', {
				paymentId: 'pay_x',
				refundId,
				gatewayRef: payment.gatewayRef,
				amount: 25000,
				currency: 'INR',
				simulate: { outcome: 'PENDING' },
			});
			expect(pending).toMatchObject({ outcome: 'PENDING', gatewayStatus: 'PENDING' });
			await runCallbacks();
			expect(events[0]).toMatchObject({
				type: 'refund.processed',
				gatewayRef: payment.gatewayRef,
				gatewayRefundRef: pending.gatewayRefundRef,
				refundId,
				amount: 25000,
			});
			const paymentRow = await GatewayTransaction.findOne({ gatewayRef: payment.gatewayRef, kind: 'PAYMENT' }).lean();
			expect(paymentRow.amountRefunded).toBe(25000);
		});

		it('verifyCallback rejects a tampered body or a missing signature; parseCallback rejects garbage', async () => {
			let captured;
			jest
				.spyOn(webhookService, 'receiveGatewayCallback')
				.mockImplementation(async (gatewayCode, rawBody, signature) => {
					captured = { rawBody, signature };
					return ok({ status: 'PROCESSED', inboundEventId: 'ige_test' });
				});
			await client().authorize('req_test', authorizeRequest({ simulate: { outcome: 'PENDING' } }));
			await runCallbacks();
			expect(client().verifyCallback(captured.rawBody, captured.signature)).toBe(true);
			expect(client().verifyCallback(`${captured.rawBody} `, captured.signature)).toBe(false);
			expect(client().verifyCallback(captured.rawBody, null)).toBe(false);
			expect(client().verifyCallback('', captured.signature)).toBe(false);
			expect(() => client().parseCallback('not json')).toThrow(/not valid JSON/);
			expect(() => client().parseCallback('[1]')).toThrow(/JSON object/);
			expect(() => client().parseCallback('{"id":"x"}')).toThrow(/unsupported callback event/);
		});
	});

	describe('gateway.sim_callback job', () => {
		const client = () => GatewayFactory.getClient('sim_bravo');

		it('re-running the job is harmless: same event id, the record resolves once', async () => {
			const events = [];
			jest.spyOn(webhookService, 'receiveGatewayCallback').mockImplementation(async (gatewayCode, rawBody) => {
				events.push(GatewayFactory.getClient(gatewayCode).parseCallback(rawBody).eventId);
				return ok({ status: events.length === 1 ? 'PROCESSED' : 'DUPLICATE', inboundEventId: 'ige_test' });
			});
			const request = authorizeRequest({ simulate: { outcome: 'PENDING' } });
			await client().authorize('req_test', request);
			const row = await GatewayTransaction.findOne({ attemptId: request.attemptId }).lean();
			const payload = { gatewayCode: 'sim_bravo', gatewayTransactionId: row._id, type: 'payment.captured' };
			const first = await deliverSimulatedCallback(payload, { requestId: 'job_1' });
			const second = await deliverSimulatedCallback(payload, { requestId: 'job_2' });
			expect(first.status).toBe('PROCESSED');
			expect(second.status).toBe('DUPLICATE');
			expect(events[0]).toBe(events[1]);
		});

		it('a voided pending payment announces nothing; a missing record is ignored', async () => {
			const spy = jest.spyOn(webhookService, 'receiveGatewayCallback');
			const request = authorizeRequest({ simulate: { outcome: 'PENDING' } });
			const pending = await client().authorize('req_test', request);
			await client().voidPayment('req_test', { gatewayRef: pending.gatewayRef, currency: 'INR' });
			await runCallbacks();
			expect(spy).not.toHaveBeenCalled();
			await expect(
				deliverSimulatedCallback({ gatewayTransactionId: 'gtx_missing' }, { requestId: 'x' })
			).resolves.toMatchObject({
				status: 'MISSING',
			});
		});

		it('a refused callback kills the job; a server error is retried', async () => {
			jest
				.spyOn(webhookService, 'receiveGatewayCallback')
				.mockResolvedValueOnce(fail(401, 'bad signature', 'WEBHOOK_SIGNATURE_INVALID'))
				.mockResolvedValueOnce(fail(500, 'boom', 'INTERNAL_ERROR'));
			await client().authorize('req_test', authorizeRequest({ simulate: { outcome: 'PENDING' } }));
			await client().authorize('req_test', authorizeRequest({ simulate: { outcome: 'PENDING' } }));
			// Both jobs are due at once (latency scale 0); the retried one is then delayed by its backoff.
			expect(await queue.runUntilIdle({ names: [SIM_CALLBACK_JOB] })).toBe(2);
			const jobs = await Job.find({ name: SIM_CALLBACK_JOB }).lean();
			const statuses = jobs.map((job) => job.status).sort();
			expect(statuses).toEqual(['DEAD', 'QUEUED']);
			expect(jobs.find((job) => job.status === 'QUEUED').attempts).toBe(1);
		});
	});

	describe('random draw (no hint)', () => {
		const simulator = { timeoutRate: 0.1, pendingRate: 0.2, successRate: 0.5, retryableFailureRatio: 0.3 };
		const draw = (...values) => {
			const spy = jest.spyOn(simulatorEngine, 'random');
			for (const value of values) spy.mockReturnValueOnce(value);
			return simulatorEngine.decideAuthorize('sim_bravo', simulator, null);
		};

		it('follows the configured rates in the contract order', () => {
			expect(draw(0.05, 0.9)).toEqual({ outcome: 'TIMEOUT', completes: false });
			expect(draw(0.05, 0.1)).toEqual({ outcome: 'TIMEOUT', completes: true });
			expect(draw(0.25)).toEqual({ outcome: 'PENDING' });
			expect(draw(0.5, 0.4)).toEqual({ outcome: 'SUCCESS' });
			expect(draw(0.5, 0.6, 0.1)).toEqual({ outcome: 'FAILED', errorCode: 'GATEWAY_ERROR' });
			expect(draw(0.5, 0.6, 0.9, 0)).toEqual({ outcome: 'FAILED', errorCode: 'CARD_DECLINED' });
			expect(draw(0.5, 0.6, 0.9, 0.99)).toEqual({ outcome: 'FAILED', errorCode: 'FRAUD_SUSPECTED' });
		});

		it('ignores hints when they are not allowed', async () => {
			const original = config.simulator.allowHints;
			config.simulator.allowHints = false;
			try {
				await Gateway.collection.updateOne({ code: 'sim_bravo' }, { $set: { 'simulator.successRate': 1 } });
				const result = await GatewayFactory.getClient('sim_bravo').authorize(
					'req_test',
					authorizeRequest({ simulate: { outcome: 'FAILED', errorCode: 'CARD_DECLINED' } })
				);
				expect(result.outcome).toBe('SUCCESS');
			} finally {
				config.simulator.allowHints = original;
			}
		});

		it('per-gateway hints win over the global outcome', async () => {
			const simulate = { outcome: 'FAILED', gateways: { sim_alpha: 'SUCCESS' } };
			const alpha = await GatewayFactory.getClient('sim_alpha').authorize('req_test', authorizeRequest({ simulate }));
			const bravo = await GatewayFactory.getClient('sim_bravo').authorize('req_test', authorizeRequest({ simulate }));
			expect(alpha.outcome).toBe('SUCCESS');
			expect(bravo).toMatchObject({ outcome: 'FAILED', error: { code: 'CARD_DECLINED' } });
		});
	});
});
