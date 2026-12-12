const fc = require('fast-check');

const service = require('./service.js');
const { registerSimulatedGateways } = require('../../../tests/fixtures/simulatedGateway');
const {
	useTestDb,
	clearTestDb,
	createAdmin,
	createGateways,
	createMerchantWithTeam,
	api,
	asUser,
} = require('../../../tests/helpers');
const { withTransaction, isTransientTransactionError } = require('../../database/index.js');
const GatewayTransaction = require('../../database/models/gatewayTransaction.js');
const LedgerAccount = require('../../database/models/ledgerAccount.js');
const LedgerTransaction = require('../../database/models/ledgerTransaction.js');
const Payment = require('../../database/models/payment.js');
const { newId } = require('../../shared/utils/ids.js');
const { LedgerDirection, LedgerTxnType, ledgerAccountCode } = require('../../types/ledgerAccounts.js');

const GATEWAY = 'sim_bravo';

/** Stored balance of an account by code (0 when the account does not exist). */
async function balanceOf(code) {
	const account = await LedgerAccount.findOne({ code }).lean();
	return account?.balance ?? 0;
}

async function balances(merchantId, gatewayCode = GATEWAY, currency = 'INR') {
	return {
		receivable: await balanceOf(ledgerAccountCode.gatewayReceivable(gatewayCode, currency)),
		payable: await balanceOf(ledgerAccountCode.merchantPayable(merchantId, currency)),
		revenue: await balanceOf(ledgerAccountCode.platformRevenue(currency)),
		bank: await balanceOf(ledgerAccountCode.platformBank(currency)),
	};
}

function captureInput(merchantId, overrides = {}) {
	return {
		paymentId: newId('payment'),
		merchantId,
		gatewayCode: GATEWAY,
		currency: 'INR',
		amount: 500000,
		gatewayFee: 10000,
		platformFee: 1250,
		...overrides,
	};
}

describe('ledger', () => {
	useTestDb();
	beforeAll(() => registerSimulatedGateways());
	let team;
	let other;
	let admin;

	beforeEach(async () => {
		await clearTestDb();
		await createGateways();
		[team, other, admin] = await Promise.all([createMerchantWithTeam(), createMerchantWithTeam(), createAdmin()]);
	});

	describe('postings', () => {
		it('follows the worked example: capture, fees, refund and settlement leave the books balanced', async () => {
			const merchantId = team.merchant._id;
			const input = captureInput(merchantId);

			const captured = await service.postCapture(input);
			expect(captured).toMatchObject({ success: true, statusCode: 200 });
			expect(captured.data.capture).toMatchObject({
				type: LedgerTxnType.PAYMENT_CAPTURE,
				idempotencyKey: `payment_capture:${input.paymentId}`,
				totalAmount: 500000,
				merchantId,
				gatewayCode: GATEWAY,
				paymentId: input.paymentId,
			});
			expect(captured.data.capture.lines).toEqual([
				expect.objectContaining({
					accountCode: `gateway_receivable:${GATEWAY}:INR`,
					direction: LedgerDirection.DEBIT,
					amount: 500000,
				}),
				expect.objectContaining({
					accountCode: `merchant_payable:${merchantId}:INR`,
					direction: LedgerDirection.CREDIT,
					amount: 500000,
				}),
			]);
			expect(captured.data.fee).toMatchObject({
				type: LedgerTxnType.PAYMENT_FEE,
				idempotencyKey: `payment_fee:${input.paymentId}`,
				totalAmount: 11250,
			});
			expect(captured.data.fee.lines.map((line) => [line.direction, line.amount])).toEqual([
				['DEBIT', 11250],
				['CREDIT', 10000],
				['CREDIT', 1250],
			]);
			expect(await balances(merchantId)).toEqual({ receivable: 490000, payable: 488750, revenue: 1250, bank: 0 });

			const refund = await service.postRefund({
				refundId: newId('refund'),
				paymentId: input.paymentId,
				merchantId,
				gatewayCode: GATEWAY,
				currency: 'INR',
				amount: 100000,
			});
			expect(refund.data.transaction).toMatchObject({ type: LedgerTxnType.REFUND, totalAmount: 100000 });
			expect(await balances(merchantId)).toEqual({ receivable: 390000, payable: 388750, revenue: 1250, bank: 0 });

			const settlement = await service.postSettlement({
				settlementId: newId('settlement'),
				gatewayCode: GATEWAY,
				currency: 'INR',
				netAmount: 390000,
			});
			expect(settlement.data.transaction).toMatchObject({
				type: LedgerTxnType.GATEWAY_SETTLEMENT,
				totalAmount: 390000,
			});
			expect(await balances(merchantId)).toEqual({ receivable: 0, payable: 388750, revenue: 1250, bank: 390000 });

			const trial = await service.getTrialBalance({ currency: 'INR' });
			expect(trial.data).toMatchObject({
				currency: 'INR',
				balanced: true,
				totalDebits: 1001250,
				totalCredits: 1001250,
			});
			const verification = await service.verifyBalances();
			expect(verification.data).toMatchObject({ consistent: true, balanced: true, mismatches: [] });
		});

		it('creates the chart of accounts on first use with the right type and normal side', async () => {
			await service.postCapture(captureInput(team.merchant._id));

			const accounts = await LedgerAccount.find({}).sort({ code: 1 }).lean();
			expect(accounts.map((account) => [account.kind, account.type, account.normalSide, account.ownerType])).toEqual([
				['GATEWAY_RECEIVABLE', 'ASSET', 'DEBIT', 'GATEWAY'],
				['MERCHANT_PAYABLE', 'LIABILITY', 'CREDIT', 'MERCHANT'],
				['PLATFORM_REVENUE', 'REVENUE', 'CREDIT', 'PLATFORM'],
			]);
			const payable = accounts.find((account) => account.kind === 'MERCHANT_PAYABLE');
			expect(payable).toMatchObject({
				_id: expect.stringMatching(/^acc_/),
				ownerId: team.merchant._id,
				name: `Payable to ${team.merchant.name} (INR)`,
				currency: 'INR',
				entryCount: 2,
				debitTotal: 11250,
				creditTotal: 500000,
			});
			expect(payable.lastPostedAt).toBeInstanceOf(Date);
		});

		it('posts no fee entry when both fees are zero and omits zero lines', async () => {
			const zeroFees = await service.postCapture(captureInput(team.merchant._id, { gatewayFee: 0, platformFee: 0 }));
			expect(zeroFees.data.fee).toBeNull();

			const gatewayFeeOnly = await service.postCapture(captureInput(team.merchant._id, { platformFee: 0 }));
			expect(gatewayFeeOnly.data.fee.lines).toHaveLength(2);
			expect(gatewayFeeOnly.data.fee.totalAmount).toBe(10000);
			expect(await LedgerTransaction.countDocuments({})).toBe(3);
		});

		it('posts a negative settlement in the opposite direction and nothing for a zero settlement', async () => {
			const zero = await service.postSettlement({
				settlementId: newId('settlement'),
				gatewayCode: GATEWAY,
				currency: 'INR',
				netAmount: 0,
			});
			expect(zero).toMatchObject({ success: true, data: { transaction: null } });
			expect(await LedgerTransaction.countDocuments({})).toBe(0);

			const negative = await service.postSettlement({
				settlementId: newId('settlement'),
				gatewayCode: GATEWAY,
				currency: 'INR',
				netAmount: -2500,
			});
			expect(negative.data.transaction.lines.map((line) => [line.accountCode, line.direction, line.amount])).toEqual([
				[`gateway_receivable:${GATEWAY}:INR`, 'DEBIT', 2500],
				['platform_bank:INR', 'CREDIT', 2500],
			]);
			expect(await balances(team.merchant._id)).toMatchObject({ receivable: 2500, bank: -2500 });
		});

		it('rejects an unbalanced posting and stores nothing', async () => {
			const result = await service.postTransaction({
				type: LedgerTxnType.ADJUSTMENT,
				idempotencyKey: 'adjustment:unbalanced',
				currency: 'INR',
				lines: [
					{ account: { kind: 'PLATFORM_BANK', ownerId: null }, direction: 'DEBIT', amount: 1000 },
					{ account: { kind: 'PLATFORM_REVENUE', ownerId: null }, direction: 'CREDIT', amount: 999 },
				],
			});

			expect(result).toMatchObject({
				success: false,
				statusCode: 500,
				code: 'LEDGER_UNBALANCED',
				details: { debits: 1000, credits: 999 },
			});
			expect(await LedgerTransaction.countDocuments({})).toBe(0);
			expect(await LedgerAccount.countDocuments({})).toBe(0);
		});

		it('rejects a posting with fewer than two lines, a bad amount or an unknown currency', async () => {
			const base = { type: LedgerTxnType.ADJUSTMENT, idempotencyKey: 'adjustment:bad', currency: 'INR' };
			const bank = { kind: 'PLATFORM_BANK', ownerId: null };
			const revenue = { kind: 'PLATFORM_REVENUE', ownerId: null };

			const oneLine = await service.postTransaction({
				...base,
				lines: [{ account: bank, direction: 'DEBIT', amount: 100 }],
			});
			expect(oneLine).toMatchObject({ success: false, code: 'LEDGER_UNBALANCED' });

			for (const amount of [0, -5, 10.5, '100']) {
				const result = await service.postTransaction({
					...base,
					lines: [
						{ account: bank, direction: 'DEBIT', amount },
						{ account: revenue, direction: 'CREDIT', amount },
					],
				});
				expect(result).toMatchObject({ success: false, statusCode: 422, code: 'UNPROCESSABLE' });
			}

			const currency = await service.postCapture(captureInput(team.merchant._id, { currency: 'EUR' }));
			expect(currency).toMatchObject({ success: false, statusCode: 422, code: 'LEDGER_CURRENCY_MISMATCH' });

			const fees = await service.postCapture(
				captureInput(team.merchant._id, { amount: 100, gatewayFee: 90, platformFee: 20 })
			);
			expect(fees).toMatchObject({ success: false, statusCode: 422, code: 'UNPROCESSABLE' });
			expect(await LedgerTransaction.countDocuments({})).toBe(0);
		});

		it('the model refuses an unbalanced transaction on its own (backstop)', async () => {
			const unbalanced = new LedgerTransaction({
				type: LedgerTxnType.ADJUSTMENT,
				idempotencyKey: 'adjustment:model',
				currency: 'INR',
				totalAmount: 500,
				lines: [
					{ accountId: 'acc_a', accountCode: 'platform_bank:INR', direction: 'DEBIT', amount: 500 },
					{ accountId: 'acc_b', accountCode: 'platform_revenue:INR', direction: 'CREDIT', amount: 400 },
				],
			});
			await expect(unbalanced.validate()).rejects.toThrow(/unbalanced/);
		});

		it('refuses to mix currencies in one transaction', async () => {
			await service.postCapture(captureInput(team.merchant._id));
			const inrBank = await LedgerAccount.findOne({ code: `gateway_receivable:${GATEWAY}:INR` }).lean();

			const result = await service.postTransaction({
				type: LedgerTxnType.ADJUSTMENT,
				idempotencyKey: 'adjustment:mixed',
				currency: 'USD',
				lines: [
					{ accountId: inrBank._id, direction: 'DEBIT', amount: 100 },
					{ account: { kind: 'PLATFORM_REVENUE', ownerId: null }, direction: 'CREDIT', amount: 100 },
				],
			});

			expect(result).toMatchObject({ success: false, statusCode: 422, code: 'LEDGER_CURRENCY_MISMATCH' });
			expect(await LedgerTransaction.countDocuments({ idempotencyKey: 'adjustment:mixed' })).toBe(0);
			expect(await LedgerAccount.countDocuments({ currency: 'USD' })).toBe(0);
		});
	});

	describe('idempotency', () => {
		it('posts a retried capture and a retried refund exactly once', async () => {
			const merchantId = team.merchant._id;
			const input = captureInput(merchantId);
			const refundInput = {
				refundId: newId('refund'),
				paymentId: input.paymentId,
				merchantId,
				gatewayCode: GATEWAY,
				currency: 'INR',
				amount: 40000,
			};

			const first = await service.postCapture(input);
			const second = await service.postCapture(input);
			const refundOne = await service.postRefund(refundInput);
			const refundTwo = await service.postRefund(refundInput);

			expect(second.data.capture._id).toBe(first.data.capture._id);
			expect(second.data.fee._id).toBe(first.data.fee._id);
			expect(refundTwo.data.transaction._id).toBe(refundOne.data.transaction._id);
			expect(await LedgerTransaction.countDocuments({})).toBe(3);
			expect(await balances(merchantId)).toEqual({ receivable: 450000, payable: 448750, revenue: 1250, bank: 0 });
		});

		it('posts once when the same capture is posted by many callers at the same time', async () => {
			const merchantId = team.merchant._id;
			const input = captureInput(merchantId);

			const results = await Promise.all(Array.from({ length: 12 }, () => service.postCapture(input)));

			expect(results.every((result) => result.success)).toBe(true);
			expect(new Set(results.map((result) => result.data.capture._id)).size).toBe(1);
			expect(new Set(results.map((result) => result.data.fee._id)).size).toBe(1);
			expect(await LedgerTransaction.countDocuments({})).toBe(2);
			expect(await balances(merchantId)).toEqual({ receivable: 490000, payable: 488750, revenue: 1250, bank: 0 });
			expect((await service.verifyBalances()).data.consistent).toBe(true);
		});

		it('keeps the first posting when the same key arrives with different amounts', async () => {
			const input = captureInput(team.merchant._id);
			await service.postCapture(input);
			const replay = await service.postCapture({ ...input, amount: 900000 });

			expect(replay.data.capture.totalAmount).toBe(500000);
			expect(await balances(team.merchant._id)).toMatchObject({ receivable: 490000 });
		});
	});

	describe('transactions and sessions', () => {
		it('joins the caller transaction: a rollback leaves no entry and no balance', async () => {
			const merchantId = team.merchant._id;
			const input = captureInput(merchantId);

			await expect(
				withTransaction(async (session) => {
					const result = await service.postCapture(input, { session });
					expect(result.success).toBe(true);
					await Payment.create(
						[
							{
								_id: input.paymentId,
								merchantId,
								amount: input.amount,
								method: 'card',
								createdBy: { type: 'system', id: 'test' },
							},
						],
						{ session }
					);
					throw new Error('the payment transition failed');
				})
			).rejects.toThrow('the payment transition failed');

			expect(await LedgerTransaction.countDocuments({})).toBe(0);
			expect(await Payment.countDocuments({})).toBe(0);
			expect(await balances(merchantId)).toEqual({ receivable: 0, payable: 0, revenue: 0, bank: 0 });
		});

		it('joins the caller transaction: a commit stores entry, balances and the caller write together', async () => {
			const merchantId = team.merchant._id;
			const input = captureInput(merchantId);

			await withTransaction(async (session) => {
				await service.postCapture(input, { session });
				// Not visible outside the transaction before the commit.
				expect(await LedgerTransaction.countDocuments({})).toBe(0);
				await Payment.create(
					[
						{
							_id: input.paymentId,
							merchantId,
							amount: input.amount,
							method: 'card',
							createdBy: { type: 'system', id: 'test' },
						},
					],
					{ session }
				);
			});

			expect(await LedgerTransaction.countDocuments({ paymentId: input.paymentId })).toBe(2);
			expect(await Payment.countDocuments({ _id: input.paymentId })).toBe(1);
			expect(await balances(merchantId)).toMatchObject({ receivable: 490000, payable: 488750 });
		});

		it('rolls the capture entry back when the fee entry cannot be posted', async () => {
			const input = captureInput(team.merchant._id);
			const create = LedgerTransaction.create.bind(LedgerTransaction);
			jest.spyOn(LedgerTransaction, 'create').mockImplementation(async (docs, options) => {
				if (docs[0].type === LedgerTxnType.PAYMENT_FEE) throw new Error('disk full');
				return create(docs, options);
			});

			await expect(service.postCapture(input)).rejects.toThrow('disk full');

			expect(await LedgerTransaction.countDocuments({})).toBe(0);
			expect(await balances(team.merchant._id)).toEqual({ receivable: 0, payable: 0, revenue: 0, bank: 0 });
		});
	});

	describe('concurrency', () => {
		it('keeps every balance equal to the sum of its entries under concurrent postings', async () => {
			const merchants = [team.merchant._id, other.merchant._id];
			const captures = Array.from({ length: 30 }, (_, index) =>
				captureInput(merchants[index % 2], {
					gatewayCode: index % 3 === 0 ? 'sim_alpha' : GATEWAY,
					amount: 10000 + index * 137,
					gatewayFee: 200 + index,
					platformFee: 25 + (index % 4),
				})
			);

			const posted = await Promise.all(captures.map((input) => service.postCapture(input)));
			expect(posted.every((result) => result.success)).toBe(true);

			// Refunds and settlements racing with each other on the same accounts.
			const refunds = captures.slice(0, 12).map((input) =>
				service.postRefund({
					refundId: newId('refund'),
					paymentId: input.paymentId,
					merchantId: input.merchantId,
					gatewayCode: input.gatewayCode,
					currency: 'INR',
					amount: 1000,
				})
			);
			const settlements = [GATEWAY, 'sim_alpha', GATEWAY].map((gatewayCode, index) =>
				service.postSettlement({
					settlementId: newId('settlement'),
					gatewayCode,
					currency: 'INR',
					netAmount: 5000 * (index + 1),
				})
			);
			const second = await Promise.all([...refunds, ...settlements]);
			expect(second.every((result) => result.success)).toBe(true);

			const verification = await service.verifyBalances();
			expect(verification.data).toMatchObject({
				consistent: true,
				balanced: true,
				mismatches: [],
				orphanAccountIds: [],
			});
			expect(await LedgerTransaction.countDocuments({})).toBe(30 * 2 + 12 + 3);

			const expectedPayable = (merchantId) =>
				captures
					.filter((input) => input.merchantId === merchantId)
					.reduce((sum, input) => sum + input.amount - input.gatewayFee - input.platformFee, 0) -
				captures.slice(0, 12).filter((input) => input.merchantId === merchantId).length * 1000;
			expect(await balanceOf(ledgerAccountCode.merchantPayable(merchants[0], 'INR'))).toBe(
				expectedPayable(merchants[0])
			);
			expect(await balanceOf(ledgerAccountCode.merchantPayable(merchants[1], 'INR'))).toBe(
				expectedPayable(merchants[1])
			);

			const trial = await service.getTrialBalance({ currency: 'INR' });
			expect(trial.data.balanced).toBe(true);
			expect(trial.data.totalDebits).toBe(trial.data.totalCredits);
		});

		/** A WriteConflict as the driver reports it inside a transaction. */
		function writeConflict() {
			const error = new Error('Write conflict during plan execution and yielding is disabled.');
			error.code = 112;
			error.codeName = 'WriteConflict';
			error.errorLabels = ['TransientTransactionError'];
			return error;
		}

		/** Makes the next `count` account updates (every call when `count` is Infinity) lose a write conflict. */
		function conflictOnAccountUpdates(count) {
			const bulkWrite = LedgerAccount.bulkWrite.bind(LedgerAccount);
			const state = { conflicts: 0 };
			jest.spyOn(LedgerAccount, 'bulkWrite').mockImplementation(async (ops, options) => {
				if (state.conflicts < count) {
					state.conflicts++;
					throw writeConflict();
				}
				return bulkWrite(ops, options);
			});
			return state;
		}

		it('posts exactly once when a posting loses more write conflicts than the attempt cap', async () => {
			// Under load, concurrent postings on the same hot accounts (gateway receivable, platform
			// revenue) made a posting lose more than 15 conflicts in a row, and the raw WriteConflict
			// reached the caller. Retrying is bounded by time now, not by the attempt count.
			const merchantId = team.merchant._id;
			const input = captureInput(merchantId);
			const state = conflictOnAccountUpdates(17);

			const result = await service.postCapture(input);

			expect(state.conflicts).toBe(17);
			expect(result).toMatchObject({ success: true, statusCode: 200 });
			expect(await LedgerTransaction.countDocuments({ paymentId: input.paymentId })).toBe(2);
			expect(await balances(merchantId)).toEqual({ receivable: 490000, payable: 488750, revenue: 1250, bank: 0 });
			expect((await service.verifyBalances()).data.consistent).toBe(true);
		});

		it('reports a write conflict that outlives the retries as a retryable 409, never a raw driver error', async () => {
			const input = captureInput(team.merchant._id);
			conflictOnAccountUpdates(Infinity);

			// Joined transaction with a single attempt: the conflict leaves the ledger at once.
			const error = await withTransaction((session) => service.postCapture(input, { session }), {
				maxRetries: 1,
			}).catch((caught) => caught);

			expect(error).toMatchObject({ statusCode: 409, code: 'CONCURRENT_MODIFICATION' });
			expect(error.isApiError).toBe(true);
			// Still labelled transient, so a caller's withTransaction() re-runs its body.
			expect(isTransientTransactionError(error)).toBe(true);
			expect(error.cause).toMatchObject({ codeName: 'WriteConflict' });
			jest.restoreAllMocks();
			expect(await LedgerTransaction.countDocuments({})).toBe(0);
			expect(await LedgerAccount.countDocuments({ balance: { $ne: 0 } })).toBe(0);
		});

		it('debits always equal credits after any sequence of postings (property)', async () => {
			const operation = fc.oneof(
				fc.record({
					kind: fc.constant('capture'),
					merchant: fc.integer({ min: 0, max: 1 }),
					gateway: fc.constantFrom(GATEWAY, 'sim_charlie', 'sim_alpha'),
					amount: fc.integer({ min: 1, max: 100_000_000 }),
					gatewayFeeBps: fc.integer({ min: 0, max: 500 }),
					platformFeeBps: fc.integer({ min: 0, max: 100 }),
				}),
				fc.record({
					kind: fc.constant('refund'),
					target: fc.nat(),
					share: fc.integer({ min: 1, max: 100 }),
				}),
				fc.record({
					kind: fc.constant('settlement'),
					gateway: fc.constantFrom(GATEWAY, 'sim_charlie', 'sim_alpha'),
					netAmount: fc.integer({ min: -5_000_000, max: 50_000_000 }),
				}),
				fc.record({ kind: fc.constant('replay'), target: fc.nat() })
			);

			await fc.assert(
				fc.asyncProperty(fc.array(operation, { minLength: 1, maxLength: 12 }), async (operations) => {
					await Promise.all([LedgerTransaction.deleteMany({}), LedgerAccount.deleteMany({})]);
					const merchants = [team.merchant._id, other.merchant._id];
					const captured = [];

					for (const op of operations) {
						if (op.kind === 'capture') {
							const input = captureInput(merchants[op.merchant], {
								gatewayCode: op.gateway,
								amount: op.amount,
								gatewayFee: Math.floor((op.amount * op.gatewayFeeBps) / 10000),
								platformFee: Math.floor((op.amount * op.platformFeeBps) / 10000),
							});
							expect((await service.postCapture(input)).success).toBe(true);
							captured.push(input);
						} else if (op.kind === 'refund' && captured.length > 0) {
							const payment = captured[op.target % captured.length];
							const amount = Math.max(1, Math.floor((payment.amount * op.share) / 100));
							const result = await service.postRefund({
								refundId: newId('refund'),
								paymentId: payment.paymentId,
								merchantId: payment.merchantId,
								gatewayCode: payment.gatewayCode,
								currency: 'INR',
								amount,
							});
							expect(result.success).toBe(true);
						} else if (op.kind === 'settlement') {
							const result = await service.postSettlement({
								settlementId: newId('settlement'),
								gatewayCode: op.gateway,
								currency: 'INR',
								netAmount: op.netAmount,
							});
							expect(result.success).toBe(true);
						} else if (op.kind === 'replay' && captured.length > 0) {
							expect((await service.postCapture(captured[op.target % captured.length])).success).toBe(true);
						}
					}

					const transactions = await LedgerTransaction.find({}).lean();
					for (const transaction of transactions) {
						const debits = transaction.lines.filter((line) => line.direction === 'DEBIT');
						const credits = transaction.lines.filter((line) => line.direction === 'CREDIT');
						const sum = (lines) => lines.reduce((total, line) => total + line.amount, 0);
						expect(transaction.lines.length).toBeGreaterThanOrEqual(2);
						expect(sum(debits)).toBe(sum(credits));
						expect(transaction.totalAmount).toBe(sum(debits));
					}

					const trial = (await service.getTrialBalance({ currency: 'INR' })).data;
					expect(trial.totalDebits).toBe(trial.totalCredits);
					expect(trial.balanced).toBe(true);
					// Assets = liabilities + revenue, account by account from the stored balances.
					const byType = (type) =>
						trial.accounts
							.filter((account) => account.type === type)
							.reduce((total, account) => total + account.balance, 0);
					expect(byType('ASSET')).toBe(byType('LIABILITY') + byType('REVENUE'));
					expect((await service.verifyBalances()).data.consistent).toBe(true);
				}),
				{ numRuns: 15 }
			);
		});
	});

	describe('corrections and integrity', () => {
		it('corrects with a reversing ADJUSTMENT entry and never changes the original', async () => {
			const merchantId = team.merchant._id;
			const { data } = await service.postCapture(captureInput(merchantId, { gatewayFee: 0, platformFee: 0 }));
			const before = await LedgerTransaction.findById(data.capture._id).lean();

			const reversal = await service.reverseTransaction(data.capture._id, { reason: 'posted to the wrong merchant' });
			const again = await service.reverseTransaction(data.capture._id, { reason: 'posted to the wrong merchant' });

			expect(reversal.data).toMatchObject({ alreadyPosted: false });
			expect(reversal.data.transaction).toMatchObject({
				type: LedgerTxnType.ADJUSTMENT,
				totalAmount: 500000,
				metadata: { reverses: data.capture._id },
			});
			expect(reversal.data.transaction.lines.map((line) => line.direction)).toEqual(['CREDIT', 'DEBIT']);
			expect(again.data).toMatchObject({ alreadyPosted: true });
			expect(again.data.transaction._id).toBe(reversal.data.transaction._id);

			expect(await LedgerTransaction.findById(data.capture._id).lean()).toEqual(before);
			expect(await LedgerTransaction.countDocuments({})).toBe(2);
			expect(await balances(merchantId)).toEqual({ receivable: 0, payable: 0, revenue: 0, bank: 0 });
			expect((await service.verifyBalances()).data.consistent).toBe(true);

			const missing = await service.reverseTransaction(newId('ledgerTransaction'));
			expect(missing).toMatchObject({ success: false, statusCode: 404, code: 'NOT_FOUND' });
		});

		it('detects account totals that drifted from the journal and rebuilds them', async () => {
			const merchantId = team.merchant._id;
			await service.postCapture(captureInput(merchantId));
			const code = ledgerAccountCode.merchantPayable(merchantId, 'INR');
			await LedgerAccount.updateOne({ code }, { $inc: { balance: 777, creditTotal: 777 } });

			const broken = await service.verifyBalances({ currency: 'INR' });
			expect(broken.data.consistent).toBe(false);
			expect(broken.data.mismatches).toEqual([
				expect.objectContaining({
					code,
					stored: expect.objectContaining({ balance: 488750 + 777, creditTotal: 500000 + 777 }),
					computed: { debitTotal: 11250, creditTotal: 500000, balance: 488750, entryCount: 2 },
				}),
			]);

			const rebuilt = await service.rebuildBalances({ currency: 'INR' });
			expect(rebuilt.data.repairedAccounts).toHaveLength(1);
			expect(rebuilt.data.repairedAccounts[0]).toMatchObject({ code, after: { balance: 488750 } });
			expect(await balanceOf(code)).toBe(488750);
			expect((await service.verifyBalances()).data.consistent).toBe(true);
			expect((await service.rebuildBalances()).data.repairedAccounts).toEqual([]);
		});
	});

	describe('getMerchantBalance', () => {
		it('returns zeros for a merchant without postings and the payable balance afterwards', async () => {
			const merchantId = team.merchant._id;
			const empty = await service.getMerchantBalance(merchantId);
			expect(empty.data).toEqual({
				merchantId,
				currency: 'INR',
				accountId: null,
				balance: 0,
				totalCredits: 0,
				totalDebits: 0,
				lastPostedAt: null,
			});

			await service.postCapture(captureInput(merchantId));
			const balance = await service.getMerchantBalance(merchantId, 'INR');
			expect(balance.data).toMatchObject({
				merchantId,
				currency: 'INR',
				accountId: expect.stringMatching(/^acc_/),
				balance: 488750,
				totalCredits: 500000,
				totalDebits: 11250,
			});
			expect((await service.getMerchantBalance(merchantId, 'USD')).data.balance).toBe(0);
		});
	});

	describe('HTTP /core/ledger', () => {
		let mine;
		let theirs;

		beforeEach(async () => {
			mine = captureInput(team.merchant._id);
			theirs = captureInput(other.merchant._id, { amount: 200000, gatewayFee: 4000, platformFee: 500 });
			await service.postCapture(mine);
			await service.postCapture(theirs);
			await service.postSettlement({
				settlementId: newId('settlement'),
				gatewayCode: GATEWAY,
				currency: 'INR',
				netAmount: 100000,
			});
		});

		it('requires authentication', async () => {
			const res = await api().get('/core/ledger/accounts');
			expect(res.status).toBe(401);
			expect(res.body).toMatchObject({ status: false, error: { code: 'UNAUTHENTICATED' } });
		});

		it('lists only the merchant payable account to a merchant user and everything to an admin', async () => {
			const own = await asUser(team.analyst).get('/core/ledger/accounts');
			expect(own.status).toBe(200);
			expect(own.body.pagination).toMatchObject({ currentPage: 1, totalItems: 1 });
			expect(own.body.data).toEqual([
				expect.objectContaining({
					id: expect.stringMatching(/^acc_/),
					code: `merchant_payable:${team.merchant._id}:INR`,
					kind: 'MERCHANT_PAYABLE',
					balance: 488750,
				}),
			]);
			expect(own.body.data[0]._id).toBeUndefined();

			const all = await asUser(admin).get('/core/ledger/accounts');
			expect(all.body.pagination.totalItems).toBe(5);
			expect(all.body.data.map((account) => account.code)).toEqual(
				[...all.body.data.map((account) => account.code)].sort()
			);

			const scopedAdmin = await asUser(admin, { merchantId: other.merchant._id }).get('/core/ledger/accounts');
			expect(scopedAdmin.body.data.map((account) => account.ownerId)).toEqual([other.merchant._id]);

			const platformOnly = await asUser(team.owner).get('/core/ledger/accounts?ownerType=PLATFORM');
			expect(platformOnly.body.data).toEqual([]);
		});

		it('filters and sorts the account list', async () => {
			const byKind = await asUser(admin).get('/core/ledger/accounts?kind=MERCHANT_PAYABLE&sort=-balance');
			expect(byKind.body.data.map((account) => account.balance)).toEqual([488750, 195500]);

			const paged = await asUser(admin).get('/core/ledger/accounts?limit=2&page=2');
			expect(paged.body.data).toHaveLength(2);
			expect(paged.body.pagination).toEqual({ currentPage: 2, limit: 2, totalPages: 3, totalItems: 5 });

			const badSort = await asUser(admin).get('/core/ledger/accounts?sort=name');
			expect(badSort.status).toBe(400);
			expect(badSort.body.error).toMatchObject({ code: 'VALIDATION_ERROR' });

			const badKind = await asUser(admin).get('/core/ledger/accounts?kind=CASH');
			expect(badKind.status).toBe(400);
			expect(badKind.body.error.code).toBe('VALIDATION_ERROR');
		});

		it('returns an account and its statement, and hides other merchants accounts', async () => {
			const account = await LedgerAccount.findOne({ code: `merchant_payable:${team.merchant._id}:INR` }).lean();
			const foreign = await LedgerAccount.findOne({ code: `merchant_payable:${other.merchant._id}:INR` }).lean();
			const platform = await LedgerAccount.findOne({ code: 'platform_revenue:INR' }).lean();

			const detail = await asUser(team.developer).get(`/core/ledger/accounts/${account._id}`);
			expect(detail.status).toBe(200);
			expect(detail.body.data).toMatchObject({ id: account._id, balance: 488750, entryCount: 2 });

			const entries = await asUser(team.developer).get(`/core/ledger/accounts/${account._id}/entries`);
			expect(entries.status).toBe(200);
			expect(entries.body.pagination.totalItems).toBe(2);
			expect(entries.body.data.map((entry) => [entry.type, entry.direction, entry.amount]).sort()).toEqual(
				[
					['PAYMENT_CAPTURE', 'CREDIT', 500000],
					['PAYMENT_FEE', 'DEBIT', 11250],
				].sort()
			);
			expect(entries.body.data[0]).toEqual({
				transactionId: expect.stringMatching(/^ltx_/),
				type: expect.any(String),
				direction: expect.any(String),
				amount: expect.any(Number),
				currency: 'INR',
				description: expect.any(String),
				paymentId: mine.paymentId,
				refundId: null,
				settlementId: null,
				postedAt: expect.any(String),
			});

			const future = new Date(Date.now() + 3600_000).toISOString();
			const none = await asUser(team.developer).get(`/core/ledger/accounts/${account._id}/entries?from=${future}`);
			expect(none.body.data).toEqual([]);
			expect(none.body.pagination.totalItems).toBe(0);

			for (const hidden of [foreign, platform]) {
				const res = await asUser(team.developer).get(`/core/ledger/accounts/${hidden._id}`);
				expect(res.status).toBe(404);
				expect(res.body.error).toMatchObject({ code: 'NOT_FOUND', details: { resource: 'LedgerAccount' } });
				const statement = await asUser(team.developer).get(`/core/ledger/accounts/${hidden._id}/entries`);
				expect(statement.status).toBe(404);
			}

			const adminView = await asUser(admin).get(`/core/ledger/accounts/${platform._id}/entries`);
			expect(adminView.status).toBe(200);
			expect(adminView.body.pagination.totalItems).toBe(2);

			const malformed = await asUser(admin).get('/core/ledger/accounts/not-an-id');
			expect(malformed.status).toBe(400);
		});

		it('lists ledger transactions scoped to the merchant, with filters', async () => {
			const own = await asUser(team.owner).get('/core/ledger/transactions');
			expect(own.status).toBe(200);
			expect(own.body.pagination.totalItems).toBe(2);
			expect(own.body.data.every((transaction) => transaction.merchantId === team.merchant._id)).toBe(true);

			const all = await asUser(admin).get('/core/ledger/transactions');
			expect(all.body.pagination.totalItems).toBe(5);

			const fees = await asUser(admin).get(
				'/core/ledger/transactions?type=PAYMENT_FEE,GATEWAY_SETTLEMENT&sort=totalAmount'
			);
			expect(fees.body.data.map((transaction) => transaction.totalAmount)).toEqual([4500, 11250, 100000]);

			const byPayment = await asUser(admin).get(`/core/ledger/transactions?paymentId=${theirs.paymentId}`);
			expect(byPayment.body.data.map((transaction) => transaction.type).sort()).toEqual([
				'PAYMENT_CAPTURE',
				'PAYMENT_FEE',
			]);

			const foreignFilter = await asUser(team.owner).get(`/core/ledger/transactions?paymentId=${theirs.paymentId}`);
			expect(foreignFilter.body.data).toEqual([]);

			const usd = await asUser(admin).get('/core/ledger/transactions?currency=USD');
			expect(usd.body.data).toEqual([]);

			const badType = await asUser(admin).get('/core/ledger/transactions?type=PAYMENT_CAPTURE,NOPE');
			expect(badType.status).toBe(400);

			const crossMerchant = await asUser(team.owner).get(`/core/ledger/transactions?merchantId=${other.merchant._id}`);
			expect(crossMerchant.status).toBe(403);
		});

		it('returns one transaction, and 404 for another merchant or a platform-only one', async () => {
			const ownTxn = await LedgerTransaction.findOne({ paymentId: mine.paymentId, type: 'PAYMENT_FEE' }).lean();
			const foreignTxn = await LedgerTransaction.findOne({ paymentId: theirs.paymentId }).lean();
			const settlementTxn = await LedgerTransaction.findOne({ type: 'GATEWAY_SETTLEMENT' }).lean();

			const res = await asUser(team.analyst).get(`/core/ledger/transactions/${ownTxn._id}`);
			expect(res.status).toBe(200);
			expect(res.body.data).toMatchObject({
				id: ownTxn._id,
				type: 'PAYMENT_FEE',
				idempotencyKey: `payment_fee:${mine.paymentId}`,
				totalAmount: 11250,
				lines: [
					{ direction: 'DEBIT', amount: 11250 },
					{ direction: 'CREDIT', amount: 10000 },
					{ direction: 'CREDIT', amount: 1250 },
				],
			});

			for (const hidden of [foreignTxn, settlementTxn]) {
				const denied = await asUser(team.analyst).get(`/core/ledger/transactions/${hidden._id}`);
				expect(denied.status).toBe(404);
				expect(denied.body.error).toMatchObject({ code: 'NOT_FOUND', details: { resource: 'LedgerTransaction' } });
			}
			expect((await asUser(admin).get(`/core/ledger/transactions/${settlementTxn._id}`)).status).toBe(200);
			expect((await asUser(admin).get(`/core/ledger/transactions/${newId('ledgerTransaction')}`)).status).toBe(404);
		});

		it('reports the merchant balance with its available and pending parts', async () => {
			// The gateway still holds the money of this capture: everything is pending.
			await GatewayTransaction.create({
				gatewayCode: GATEWAY,
				kind: 'PAYMENT',
				gatewayRef: 'simb_balance00000000001',
				paymentId: mine.paymentId,
				merchantId: team.merchant._id,
				currency: 'INR',
				amount: 500000,
				amountCaptured: 500000,
				fee: 10000,
				status: 'CAPTURED',
				capturedAt: new Date(),
			});
			await Payment.create({
				_id: mine.paymentId,
				merchantId: team.merchant._id,
				amount: 500000,
				amountCaptured: 500000,
				status: 'CAPTURED',
				method: 'card',
				fees: { gatewayFee: 10000, platformFee: 1250, totalFee: 11250 },
				createdBy: { type: 'system', id: 'test' },
			});

			const pending = await asUser(team.owner).get('/core/ledger/balance');
			expect(pending.status).toBe(200);
			expect(pending.body.data).toMatchObject({
				merchantId: team.merchant._id,
				currency: 'INR',
				balance: 488750,
				totalCredits: 500000,
				totalDebits: 11250,
				pendingBalance: 488750,
				availableBalance: 0,
			});

			await GatewayTransaction.updateOne(
				{ paymentId: mine.paymentId },
				{ $set: { settlementId: 'stl_done', settledAt: new Date() } }
			);
			const available = await asUser(team.owner).get('/core/ledger/balance?currency=INR');
			expect(available.body.data).toMatchObject({ balance: 488750, pendingBalance: 0, availableBalance: 488750 });

			const unscoped = await asUser(admin).get('/core/ledger/balance');
			expect(unscoped.status).toBe(400);
			expect(unscoped.body.error.code).toBe('MERCHANT_REQUIRED');

			const scoped = await asUser(admin, { merchantId: other.merchant._id }).get('/core/ledger/balance');
			expect(scoped.body.data).toMatchObject({ merchantId: other.merchant._id, balance: 195500 });

			const usd = await asUser(team.owner).get('/core/ledger/balance?currency=usd');
			expect(usd.body.data).toMatchObject({ currency: 'USD', balance: 0, accountId: null });
		});

		it('serves a trial balance that nets to zero to admins only', async () => {
			const res = await asUser(admin).get('/core/ledger/trial-balance');
			expect(res.status).toBe(200);
			expect(res.body.data).toMatchObject({ currency: 'INR', balanced: true });
			expect(res.body.data.totalDebits).toBe(res.body.data.totalCredits);
			expect(res.body.data.totalDebits).toBe(500000 + 11250 + 200000 + 4500 + 100000);
			expect(res.body.data.accounts).toHaveLength(5);
			expect(res.body.data.accounts[0]).toEqual({
				id: expect.stringMatching(/^acc_/),
				code: `gateway_receivable:${GATEWAY}:INR`,
				kind: 'GATEWAY_RECEIVABLE',
				type: 'ASSET',
				normalSide: 'DEBIT',
				debitTotal: 700000,
				creditTotal: 114000,
				balance: 586000,
			});

			const empty = await asUser(admin).get('/core/ledger/trial-balance?currency=AED');
			expect(empty.body.data).toEqual({
				currency: 'AED',
				totalDebits: 0,
				totalCredits: 0,
				balanced: true,
				accounts: [],
			});

			for (const user of [team.owner, team.developer, team.analyst]) {
				const denied = await asUser(user).get('/core/ledger/trial-balance');
				expect(denied.status).toBe(403);
				expect(denied.body.error.code).toBe('FORBIDDEN');
			}
		});
	});
});
