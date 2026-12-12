const { registerSimulatedGateways } = require('../../../tests/fixtures/simulatedGateway');
const {
	asMerchant,
	clearTestDb,
	createGateways,
	createMerchantWithTeam,
	restoreGateways,
	useTestDb,
} = require('../../../tests/helpers');
const GatewayTransaction = require('../../database/models/gatewayTransaction.js');
const PaymentAttempt = require('../../database/models/paymentAttempt.js');
const { queue } = require('../../shared/queue/index.js');
const { ok } = require('../../shared/utils/serviceResult.js');
const ledgerService = require('../ledger/service.js');
const routingService = require('../routing/service.js');
const webhookService = require('../webhook/service.js');

// The app registers the REAL simulated gateway clients; this file never installs fakes.
require('../../app.js');

/**
 * The payment lifecycle against the real simulated gateways (no fakes): what the gateway side
 * (`gateway_transactions`) holds must match what PayFlow recorded. Routing is still mocked
 * (it is another module); ledger and webhooks are spied so this file tests payments only.
 */
describe('payments against the simulated gateways', () => {
	useTestDb('payment_sim');
	beforeAll(() => registerSimulatedGateways());
	let team;

	beforeEach(async () => {
		await clearTestDb();
		restoreGateways();
		team = await createMerchantWithTeam();
		await createGateways();
		jest.spyOn(routingService, 'rankGateways').mockResolvedValue(
			ok({
				strategy: 'PRIORITY',
				source: 'PLATFORM_DEFAULT',
				ruleId: null,
				ruleName: null,
				weights: null,
				selected: 'sim_bravo',
				candidates: ['sim_bravo', 'sim_alpha'].map((gatewayCode, index) => ({
					gatewayCode,
					rank: index + 1,
					score: 1 - index / 2,
					successRate: 0.9,
					estimatedFee: 0,
					healthStatus: 'UP',
					circuitState: 'CLOSED',
				})),
				rejected: [],
				decidedAt: new Date().toISOString(),
			})
		);
		jest.spyOn(routingService, 'reportOutcome').mockResolvedValue(ok({}));
		jest.spyOn(ledgerService, 'postCapture').mockResolvedValue(ok({ capture: {}, fee: null }));
		jest.spyOn(ledgerService, 'postRefund').mockResolvedValue(ok({ transaction: {} }));
		jest.spyOn(webhookService, 'dispatchEvent').mockResolvedValue(ok({ eventId: 'evt_x', deliveryIds: [] }));
	});

	it('falls back after a timeout that the gateway completed late, then voids the late charge', async () => {
		const res = await asMerchant(team.merchant._id, team.apiKeySecret)
			.post('/api/v1/payments')
			.send({
				amount: 250000,
				method: 'upi',
				simulate: { gateways: { sim_bravo: 'TIMEOUT' }, outcome: 'SUCCESS', timeoutCompletes: true },
			});

		expect(res.status).toBe(201);
		expect(res.body.data).toMatchObject({ status: 'CAPTURED', gatewayCode: 'sim_alpha', attemptCount: 2 });

		// Before resolution the customer is charged twice at the gateways ...
		const live = () => GatewayTransaction.find({ kind: 'PAYMENT', status: { $in: ['AUTHORIZED', 'CAPTURED'] } }).lean();
		expect((await live()).map((row) => row.gatewayCode).sort()).toEqual(['sim_alpha', 'sim_bravo']);

		await queue.runUntilIdle({ ignoreRunAt: true, names: ['payment.resolve_timeout'] });

		// ... afterwards only the charge PayFlow reported to the merchant remains.
		const remaining = await live();
		expect(remaining).toHaveLength(1);
		expect(remaining[0]).toMatchObject({ gatewayCode: 'sim_alpha', gatewayRef: res.body.data.gatewayRef });
		const first = await PaymentAttempt.findOne({ paymentId: res.body.data.id, sequence: 1 }).lean();
		expect(first).toMatchObject({ status: 'TIMEOUT', resolution: 'VOIDED' });
	});

	it('authorizes, captures partially and refunds twice; the gateway side agrees', async () => {
		const client = asMerchant(team.merchant._id, team.apiKeySecret);
		const created = await client
			.post('/api/v1/payments')
			.send({ amount: 400000, method: 'card', captureMode: 'manual', simulate: { outcome: 'SUCCESS' } });
		expect(created.body.data.status).toBe('AUTHORIZED');
		const id = created.body.data.id;

		const captured = await client.post(`/api/v1/payments/${id}/capture`).send({ amount: 300000 });
		expect(captured.status).toBe(200);
		expect(captured.body.data).toMatchObject({ status: 'CAPTURED', amountCaptured: 300000 });
		expect(captured.body.data.fees.gatewayFee).toBe(6000); // sim_bravo card fee 2.00 %

		expect((await client.post(`/api/v1/payments/${id}/refunds`).send({ amount: 100000 })).body.data.status).toBe(
			'PROCESSED'
		);
		const over = await client.post(`/api/v1/payments/${id}/refunds`).send({ amount: 200001 });
		expect(over.status).toBe(422);
		const rest = await client.post(`/api/v1/payments/${id}/refunds`).send({});
		expect(rest.body.data).toMatchObject({ status: 'PROCESSED', amount: 200000 });

		const payment = (await client.get(`/api/v1/payments/${id}`)).body.data;
		expect(payment).toMatchObject({ status: 'REFUNDED', amountRefunded: 300000, amountRefundPending: 0 });
		const row = await GatewayTransaction.findOne({ kind: 'PAYMENT', gatewayRef: payment.gatewayRef }).lean();
		expect(row).toMatchObject({ status: 'CAPTURED', amountCaptured: 300000, amountRefunded: 300000 });
		expect(await GatewayTransaction.countDocuments({ kind: 'REFUND', paymentId: id, status: 'PROCESSED' })).toBe(2);
	});
});
