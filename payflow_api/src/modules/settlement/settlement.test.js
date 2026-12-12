const service = require('./service.js');
const { registerSimulatedGateways } = require('../../../tests/fixtures/simulatedGateway');
const {
	useTestDb,
	clearTestDb,
	createAdmin,
	createSuperAdmin,
	createGateways,
	createMerchantWithTeam,
	createPayment,
	asUser,
} = require('../../../tests/helpers');
const GatewayTransaction = require('../../database/models/gatewayTransaction.js');
const LedgerAccount = require('../../database/models/ledgerAccount.js');
const LedgerTransaction = require('../../database/models/ledgerTransaction.js');
const Refund = require('../../database/models/refund.js');
const Settlement = require('../../database/models/settlement.js');
const SettlementItem = require('../../database/models/settlementItem.js');
const { lockManager, lockKey } = require('../../shared/lock/index.js');
const { newId, randomString } = require('../../shared/utils/ids.js');
const { GatewayTxnKind, GatewayTxnStatus } = require('../../types/gatewayOutcome.js');
const { LedgerTxnType, ledgerAccountCode } = require('../../types/ledgerAccounts.js');
const { RefundStatus } = require('../../types/refundStatus.js');
const ledgerService = require('../ledger/service.js');

const GATEWAY = 'sim_bravo';

/** A captured payment as the payment module leaves it: payment, gateway row and ledger postings. */
async function capturedPayment(merchantId, { amount = 500000, fee = 10000, platformFee = 1250, capturedAt } = {}) {
	const at = capturedAt ?? new Date(Date.now() - 60000);
	const gatewayRef = `simb_${randomString(18)}`;
	const payment = await createPayment(merchantId, {
		amount,
		gatewayCode: GATEWAY,
		gatewayRef,
		capturedAt: at,
		fees: { gatewayFee: fee, platformFee, totalFee: fee + platformFee },
	});
	const row = await GatewayTransaction.create({
		gatewayCode: GATEWAY,
		kind: GatewayTxnKind.PAYMENT,
		gatewayRef,
		paymentId: payment._id,
		attemptId: newId('paymentAttempt'),
		merchantId,
		method: 'card',
		currency: 'INR',
		amount,
		amountCaptured: amount,
		fee,
		status: GatewayTxnStatus.CAPTURED,
		authorizedAt: at,
		capturedAt: at,
	});
	await ledgerService.postCapture({
		paymentId: payment._id,
		merchantId,
		gatewayCode: GATEWAY,
		currency: 'INR',
		amount,
		gatewayFee: fee,
		platformFee,
	});
	return { payment, row: row.toObject() };
}

/** A processed refund of a captured payment: refund, gateway row and ledger posting. */
async function processedRefund(payment, amount, { processedAt } = {}) {
	const at = processedAt ?? new Date(Date.now() - 30000);
	const gatewayRefundRef = `simb_rf_${randomString(18)}`;
	const refund = await Refund.create({
		paymentId: payment._id,
		merchantId: payment.merchantId,
		gatewayCode: GATEWAY,
		gatewayRef: payment.gatewayRef,
		gatewayRefundRef,
		amount,
		currency: 'INR',
		status: RefundStatus.PROCESSED,
		processedAt: at,
		createdBy: { type: 'system', id: 'test' },
	});
	const row = await GatewayTransaction.create({
		gatewayCode: GATEWAY,
		kind: GatewayTxnKind.REFUND,
		gatewayRef: payment.gatewayRef,
		gatewayRefundRef,
		paymentId: payment._id,
		refundId: refund._id,
		merchantId: payment.merchantId,
		currency: 'INR',
		amount,
		status: GatewayTxnStatus.PROCESSED,
		processedAt: at,
	});
	await ledgerService.postRefund({
		refundId: refund._id,
		paymentId: payment._id,
		merchantId: payment.merchantId,
		gatewayCode: GATEWAY,
		currency: 'INR',
		amount,
	});
	return { refund: refund.toObject(), row: row.toObject() };
}

async function balanceOf(code) {
	return (await LedgerAccount.findOne({ code }).lean())?.balance ?? 0;
}

describe('settlements', () => {
	useTestDb();
	beforeAll(() => registerSimulatedGateways());
	let team;
	let superAdmin;
	let admin;

	beforeEach(async () => {
		await clearTestDb();
		await createGateways();
		[team, superAdmin, admin] = await Promise.all([createMerchantWithTeam(), createSuperAdmin(), createAdmin()]);
	});

	describe('POST /core/settlements/generate', () => {
		it('settles captured payments minus fees and refunds, posts the ledger entry and balances the books', async () => {
			const merchantId = team.merchant._id;
			const first = await capturedPayment(merchantId, { amount: 500000, fee: 10000 });
			const second = await capturedPayment(merchantId, { amount: 300000, fee: 6000, platformFee: 750 });
			const refund = await processedRefund(first.payment, 100000);

			const res = await asUser(superAdmin).post('/core/settlements/generate').send({ gatewayCode: GATEWAY });

			expect(res.status).toBe(201);
			expect(res.body.status).toBe(true);
			const settlement = res.body.data;
			expect(settlement).toMatchObject({
				gatewayCode: GATEWAY,
				currency: 'INR',
				status: 'POSTED',
				grossAmount: 800000,
				feeAmount: 16000,
				refundAmount: 100000,
				netAmount: 684000,
				paymentCount: 2,
				refundCount: 1,
				createdBy: superAdmin._id,
			});
			expect(settlement.id).toMatch(/^stl_/);
			expect(settlement.reference).toMatch(/^STL-SIM_BRAVO-\d{8}-\d{4}$/);
			expect(settlement.ledgerTransactionId).toMatch(/^ltx_/);
			expect(new Date(settlement.periodStart).getTime()).toBe(first.row.capturedAt.getTime());

			const items = await SettlementItem.find({ settlementId: settlement.id }).lean();
			expect(items).toHaveLength(3);
			const byTxn = Object.fromEntries(items.map((item) => [item.gatewayTransactionId, item]));
			expect(byTxn[first.row._id]).toMatchObject({ kind: 'PAYMENT', amount: 500000, fee: 10000, net: 490000 });
			expect(byTxn[second.row._id]).toMatchObject({ kind: 'PAYMENT', amount: 300000, fee: 6000, net: 294000 });
			expect(byTxn[refund.row._id]).toMatchObject({
				kind: 'REFUND',
				amount: 100000,
				fee: 0,
				net: -100000,
				refundId: refund.refund._id,
			});

			const rows = await GatewayTransaction.find({}).lean();
			expect(rows.every((row) => row.settlementId === settlement.id && row.settledAt instanceof Date)).toBe(true);

			const posting = await LedgerTransaction.findById(settlement.ledgerTransactionId).lean();
			expect(posting).toMatchObject({
				type: LedgerTxnType.GATEWAY_SETTLEMENT,
				idempotencyKey: `gateway_settlement:${settlement.id}`,
				settlementId: settlement.id,
				totalAmount: 684000,
			});
			// Everything the gateway held has been paid out: the receivable is back to zero.
			expect(await balanceOf(ledgerAccountCode.gatewayReceivable(GATEWAY, 'INR'))).toBe(0);
			expect(await balanceOf(ledgerAccountCode.platformBank('INR'))).toBe(684000);

			const trial = await asUser(superAdmin).get('/core/ledger/trial-balance');
			expect(trial.body.data).toMatchObject({ balanced: true });
			expect(trial.body.data.totalDebits).toBe(trial.body.data.totalCredits);
			const integrity = await ledgerService.verifyBalances({});
			expect(integrity.data).toMatchObject({ consistent: true, balanced: true });
		});

		it('settles each gateway transaction once: a second generation has nothing to settle', async () => {
			await capturedPayment(team.merchant._id);
			const firstRun = await asUser(superAdmin).post('/core/settlements/generate').send({ gatewayCode: GATEWAY });
			expect(firstRun.status).toBe(201);

			const secondRun = await asUser(superAdmin).post('/core/settlements/generate').send({ gatewayCode: GATEWAY });
			expect(secondRun.status).toBe(422);
			expect(secondRun.body.error.code).toBe('NOTHING_TO_SETTLE');
			expect(await Settlement.countDocuments()).toBe(1);
		});

		it('only takes what happened before periodEnd', async () => {
			const old = await capturedPayment(team.merchant._id, { capturedAt: new Date(Date.now() - 3 * 3600000) });
			await capturedPayment(team.merchant._id, { capturedAt: new Date(Date.now() - 60000) });
			const periodEnd = new Date(Date.now() - 3600000).toISOString();

			const res = await asUser(superAdmin).post('/core/settlements/generate').send({ gatewayCode: GATEWAY, periodEnd });

			expect(res.status).toBe(201);
			expect(res.body.data).toMatchObject({ paymentCount: 1, grossAmount: 500000, periodEnd });
			const settled = await GatewayTransaction.find({ settlementId: { $ne: null } }).lean();
			expect(settled.map((row) => row._id)).toEqual([old.row._id]);
		});

		it('posts a negative net in the opposite direction when refunds exceed captures', async () => {
			const { payment } = await capturedPayment(team.merchant._id, { amount: 500000, fee: 10000 });
			expect((await asUser(superAdmin).post('/core/settlements/generate').send({ gatewayCode: GATEWAY })).status).toBe(
				201
			);
			await processedRefund(payment, 200000);

			const res = await asUser(superAdmin).post('/core/settlements/generate').send({ gatewayCode: GATEWAY });

			expect(res.status).toBe(201);
			expect(res.body.data).toMatchObject({ grossAmount: 0, refundAmount: 200000, netAmount: -200000, refundCount: 1 });
			const posting = await LedgerTransaction.findById(res.body.data.ledgerTransactionId).lean();
			expect(posting.lines).toEqual([
				expect.objectContaining({
					accountCode: `gateway_receivable:${GATEWAY}:INR`,
					direction: 'DEBIT',
					amount: 200000,
				}),
				expect.objectContaining({ accountCode: 'platform_bank:INR', direction: 'CREDIT', amount: 200000 }),
			]);
			expect(await balanceOf(ledgerAccountCode.gatewayReceivable(GATEWAY, 'INR'))).toBe(0);
			expect((await ledgerService.getTrialBalance({})).data.balanced).toBe(true);
		});

		it('ignores records that are not settleable: other gateway, other currency, not captured', async () => {
			await GatewayTransaction.create([
				{
					gatewayCode: 'sim_charlie',
					gatewayRef: 'simc_x',
					paymentId: newId('payment'),
					currency: 'INR',
					amount: 1000,
					amountCaptured: 1000,
					status: GatewayTxnStatus.CAPTURED,
					capturedAt: new Date(),
				},
				{
					gatewayCode: GATEWAY,
					gatewayRef: 'simb_y',
					paymentId: newId('payment'),
					currency: 'INR',
					amount: 1000,
					status: GatewayTxnStatus.AUTHORIZED,
				},
				{
					gatewayCode: GATEWAY,
					gatewayRef: 'simb_z',
					paymentId: newId('payment'),
					currency: 'INR',
					amount: 1000,
					status: GatewayTxnStatus.VOIDED,
				},
			]);
			const res = await asUser(superAdmin).post('/core/settlements/generate').send({ gatewayCode: GATEWAY });
			expect(res.status).toBe(422);
			expect(res.body.error.code).toBe('NOTHING_TO_SETTLE');
		});

		it('answers 404 GATEWAY_NOT_FOUND, 400 for bad bodies and 403 for non-admins', async () => {
			const unknown = await asUser(superAdmin).post('/core/settlements/generate').send({ gatewayCode: 'nowhere_sim' });
			expect(unknown.status).toBe(404);
			expect(unknown.body.error.code).toBe('GATEWAY_NOT_FOUND');

			const missing = await asUser(superAdmin).post('/core/settlements/generate').send({});
			expect(missing.status).toBe(400);
			expect(missing.body.error.code).toBe('VALIDATION_ERROR');

			const future = await asUser(superAdmin)
				.post('/core/settlements/generate')
				.send({ gatewayCode: GATEWAY, periodEnd: new Date(Date.now() + 86400000).toISOString() });
			expect(future.status).toBe(400);

			const extra = await asUser(superAdmin)
				.post('/core/settlements/generate')
				.send({ gatewayCode: GATEWAY, amount: 5 });
			expect(extra.status).toBe(400);

			for (const caller of [team.user, admin]) {
				const refused = await asUser(caller).post('/core/settlements/generate').send({ gatewayCode: GATEWAY });
				expect(refused.status).toBe(403);
			}
			expect((await asUser(team.user2).get('/core/settlements')).status).toBe(403);
			expect((await asUser(admin).get('/core/settlements')).status).toBe(200);
		});

		it('answers 409 RESOURCE_LOCKED while another generation for the gateway holds the lock', async () => {
			await capturedPayment(team.merchant._id);
			const handle = await lockManager.acquire(lockKey.settlement(GATEWAY), { ttlMs: 10000 });
			try {
				const res = await asUser(superAdmin).post('/core/settlements/generate').send({ gatewayCode: GATEWAY });
				expect(res.status).toBe(409);
				expect(res.body.error.code).toBe('RESOURCE_LOCKED');
			} finally {
				await lockManager.release(handle);
			}
			expect(await GatewayTransaction.countDocuments({ settlementId: null })).toBe(1);
		});
	});

	describe('concurrency', () => {
		it('concurrent generations settle every gateway transaction exactly once', async () => {
			for (let index = 0; index < 5; index++) await capturedPayment(team.merchant._id, { amount: 100000 + index });

			const responses = await Promise.all(
				Array.from({ length: 4 }, () =>
					asUser(superAdmin).post('/core/settlements/generate').send({ gatewayCode: GATEWAY })
				)
			);

			const statuses = responses.map((res) => res.status);
			expect(statuses.filter((status) => status === 201)).toHaveLength(1);
			expect(statuses.every((status) => [201, 409, 422].includes(status))).toBe(true);
			expect(await SettlementItem.countDocuments()).toBe(5);
			expect(await LedgerTransaction.countDocuments({ type: LedgerTxnType.GATEWAY_SETTLEMENT })).toBe(1);
		});

		it('settles each record once even when the lock is bypassed (unique index + guarded update)', async () => {
			for (let index = 0; index < 6; index++) await capturedPayment(team.merchant._id, { amount: 200000 });
			jest.spyOn(lockManager, 'withLock').mockImplementation((key, fn) => fn());

			const outcomes = await Promise.allSettled(
				Array.from({ length: 4 }, () => service.generateSettlement({ gatewayCode: GATEWAY }, { requestId: 'test' }))
			);

			const settlements = await Settlement.find({}).lean();
			const items = await SettlementItem.find({}).lean();
			expect(items).toHaveLength(6);
			expect(new Set(items.map((item) => item.gatewayTransactionId)).size).toBe(6);
			expect(settlements.reduce((sum, settlement) => sum + settlement.netAmount, 0)).toBe(6 * (200000 - 10000));
			expect(outcomes.filter((outcome) => outcome.status === 'fulfilled' && outcome.value.success)).toHaveLength(
				settlements.length
			);
			expect(await balanceOf(ledgerAccountCode.gatewayReceivable(GATEWAY, 'INR'))).toBe(0);
			expect((await ledgerService.verifyBalances({})).data.consistent).toBe(true);
		});
	});

	describe('reads', () => {
		it('lists pending amounts per gateway', async () => {
			const { payment } = await capturedPayment(team.merchant._id, { amount: 500000, fee: 10000 });
			await processedRefund(payment, 50000);

			const res = await asUser(superAdmin).get('/core/settlements/pending');

			expect(res.status).toBe(200);
			expect(res.body.data).toEqual([
				{
					gatewayCode: GATEWAY,
					currency: 'INR',
					paymentCount: 1,
					refundCount: 1,
					grossAmount: 500000,
					feeAmount: 10000,
					refundAmount: 50000,
					netAmount: 440000,
				},
			]);
			await asUser(superAdmin).post('/core/settlements/generate').send({ gatewayCode: GATEWAY });
			expect((await asUser(superAdmin).get('/core/settlements/pending')).body.data).toEqual([]);
		});

		it('lists, filters and reads settlements and their items', async () => {
			const { payment } = await capturedPayment(team.merchant._id);
			const generated = (await asUser(superAdmin).post('/core/settlements/generate').send({ gatewayCode: GATEWAY }))
				.body.data;
			await processedRefund(payment, 1000);
			await asUser(superAdmin).post('/core/settlements/generate').send({ gatewayCode: GATEWAY });

			const list = await asUser(superAdmin).get('/core/settlements?sort=netAmount');
			expect(list.status).toBe(200);
			expect(list.body.pagination).toMatchObject({ currentPage: 1, totalItems: 2 });
			expect(list.body.data.map((item) => item.netAmount)).toEqual([-1000, 490000]);

			const filtered = await asUser(superAdmin).get('/core/settlements?gatewayCode=sim_charlie');
			expect(filtered.body.data).toEqual([]);
			const badSort = await asUser(superAdmin).get('/core/settlements?sort=reference');
			expect(badSort.status).toBe(400);

			const one = await asUser(superAdmin).get(`/core/settlements/${generated.id}`);
			expect(one.status).toBe(200);
			expect(one.body.data.reference).toBe(generated.reference);

			const items = await asUser(superAdmin).get(`/core/settlements/${generated.id}/items?kind=PAYMENT`);
			expect(items.status).toBe(200);
			expect(items.body.data).toHaveLength(1);
			expect(items.body.data[0]).toMatchObject({ paymentId: payment._id, net: 490000 });

			const missing = await asUser(superAdmin).get(`/core/settlements/${newId('settlement')}`);
			expect(missing.status).toBe(404);
			expect(missing.body.error.details).toMatchObject({ resource: 'Settlement' });
			const missingItems = await asUser(superAdmin).get(`/core/settlements/${newId('settlement')}/items`);
			expect(missingItems.status).toBe(404);
			const badId = await asUser(superAdmin).get('/core/settlements/not-an-id');
			expect(badId.status).toBe(400);
		});
	});
});
