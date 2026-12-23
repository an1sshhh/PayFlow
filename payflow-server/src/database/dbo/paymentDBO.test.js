const {
	applyRefundAmount,
	appendPaymentEvent,
	findPaymentById,
	refundableAmount,
	releaseRefundAmount,
	reserveRefundAmount,
	transitionPayment,
	updatePaymentFields,
} = require('./paymentDBO.js');
const { useTestDb, createMerchant, createPayment } = require('../../../tests/helpers');
const { PaymentStatus, canTransition, PaymentTransitions } = require('../../types/paymentStatus.js');
const { StepStatus } = require('../../types/stepStatus.js');
const { withTransaction } = require('../index.js');
const LedgerTransaction = require('../models/ledgerTransaction.js');
const Payment = require('../models/payment.js');
const PaymentEvent = require('../models/paymentEvent.js');

describe('paymentDBO', () => {
	useTestDb();

	let merchant;

	beforeAll(async () => {
		merchant = await createMerchant();
	});

	describe('state machine', () => {
		it('allows exactly the transitions of the contract', () => {
			const allowed = [];
			for (const from of Object.values(PaymentStatus)) {
				for (const to of Object.values(PaymentStatus)) {
					if (canTransition(from, to)) allowed.push(`${from}>${to}`);
				}
			}
			expect(allowed.sort()).toEqual(
				[
					'CREATED>PENDING',
					'CREATED>AUTHORIZED',
					'CREATED>CAPTURED',
					'CREATED>FAILED',
					'CREATED>CANCELLED',
					'PENDING>AUTHORIZED',
					'PENDING>CAPTURED',
					'PENDING>FAILED',
					'PENDING>CANCELLED',
					'AUTHORIZED>CAPTURED',
					'AUTHORIZED>CANCELLED',
					'CAPTURED>PARTIALLY_REFUNDED',
					'CAPTURED>REFUNDED',
					'PARTIALLY_REFUNDED>PARTIALLY_REFUNDED',
					'PARTIALLY_REFUNDED>REFUNDED',
				].sort()
			);
			expect(PaymentTransitions.FAILED).toEqual([]);
			expect(canTransition('NOPE', 'CAPTURED')).toBe(false);
		});

		it('transitionPayment moves a payment only from an expected status', async () => {
			const payment = await createPayment(merchant._id, { status: PaymentStatus.AUTHORIZED });

			const captured = await transitionPayment(payment._id, {
				from: PaymentStatus.AUTHORIZED,
				to: PaymentStatus.CAPTURED,
				set: { amountCaptured: payment.amount, capturedAt: new Date() },
			});
			expect(captured).toMatchObject({ status: 'CAPTURED', amountCaptured: 500000, version: payment.version + 1 });

			// The guard no longer matches: nothing is written, null is returned.
			const again = await transitionPayment(payment._id, {
				from: PaymentStatus.AUTHORIZED,
				to: PaymentStatus.CANCELLED,
			});
			expect(again).toBeNull();
			expect((await findPaymentById(payment._id)).status).toBe('CAPTURED');
		});

		it('transitionPayment refuses transitions the state machine does not allow', async () => {
			const payment = await createPayment(merchant._id, { status: PaymentStatus.FAILED });
			await expect(
				transitionPayment(payment._id, { from: PaymentStatus.FAILED, to: PaymentStatus.CAPTURED })
			).rejects.toThrow(/not an allowed payment transition/);
			await expect(
				transitionPayment(payment._id, {
					from: [PaymentStatus.AUTHORIZED, PaymentStatus.CAPTURED],
					to: PaymentStatus.CAPTURED,
				})
			).rejects.toThrow(/CAPTURED -> CAPTURED/);
		});

		it('lets exactly one of two concurrent capture / cancel calls win', async () => {
			const payment = await createPayment(merchant._id, { status: PaymentStatus.AUTHORIZED });
			const results = await Promise.all([
				transitionPayment(payment._id, { from: PaymentStatus.AUTHORIZED, to: PaymentStatus.CAPTURED }),
				transitionPayment(payment._id, { from: PaymentStatus.AUTHORIZED, to: PaymentStatus.CANCELLED }),
				transitionPayment(payment._id, { from: PaymentStatus.AUTHORIZED, to: PaymentStatus.CAPTURED }),
			]);
			expect(results.filter(Boolean)).toHaveLength(1);
		});

		it('findPaymentById hides payments of other merchants', async () => {
			const payment = await createPayment(merchant._id);
			expect(await findPaymentById(payment._id, { merchantId: merchant._id })).not.toBeNull();
			expect(await findPaymentById(payment._id, { merchantId: 'mer_other' })).toBeNull();
		});

		it('updatePaymentFields changes fields without touching the status', async () => {
			const payment = await createPayment(merchant._id, { status: PaymentStatus.CREATED });
			const updated = await updatePaymentFields(
				payment._id,
				{ set: { gatewayCode: 'sim_charlie' }, inc: { attemptCount: 1 } },
				{ expectedStatus: PaymentStatus.CREATED }
			);
			expect(updated).toMatchObject({ status: 'CREATED', gatewayCode: 'sim_charlie', attemptCount: 1 });
			expect(
				await updatePaymentFields(
					payment._id,
					{ set: { gatewayCode: 'x' } },
					{ expectedStatus: PaymentStatus.CAPTURED }
				)
			).toBeNull();
		});

		it('appendPaymentEvent stores a timeline entry', async () => {
			const payment = await createPayment(merchant._id);
			const event = await appendPaymentEvent({
				paymentId: payment._id,
				merchantId: merchant._id,
				type: StepStatus.PAYMENT_CAPTURED,
				fromStatus: PaymentStatus.AUTHORIZED,
				toStatus: PaymentStatus.CAPTURED,
				gatewayCode: 'sim_bravo',
				message: 'Payment captured',
				actor: { type: 'system', id: 'test' },
			});
			expect(event._id).toMatch(/^pev_/);
			expect(await PaymentEvent.countDocuments({ paymentId: payment._id })).toBe(1);
		});
	});

	describe('over-refund protection', () => {
		it('reserves, applies and releases refund amounts', async () => {
			const payment = await createPayment(merchant._id, { amount: 500000 });

			const reserved = await reserveRefundAmount(payment._id, 100000);
			expect(reserved).toMatchObject({ amountRefundPending: 100000, amountRefunded: 0, status: 'CAPTURED' });
			expect(refundableAmount(reserved)).toBe(400000);

			const partial = await applyRefundAmount(payment._id, 100000);
			expect(partial).toMatchObject({
				status: 'PARTIALLY_REFUNDED',
				amountRefunded: 100000,
				amountRefundPending: 0,
				refundedAt: null,
			});

			// A failed refund gives its reservation back.
			await reserveRefundAmount(payment._id, 50000);
			const released = await releaseRefundAmount(payment._id, 50000);
			expect(released).toMatchObject({ amountRefundPending: 0, amountRefunded: 100000 });
			expect(await releaseRefundAmount(payment._id, 1)).toBeNull();

			// Refunding the rest completes the payment.
			expect(await reserveRefundAmount(payment._id, 400001)).toBeNull();
			await reserveRefundAmount(payment._id, 400000);
			const full = await applyRefundAmount(payment._id, 400000);
			expect(full).toMatchObject({ status: 'REFUNDED', amountRefunded: 500000, amountRefundPending: 0 });
			expect(full.refundedAt).toBeInstanceOf(Date);

			expect(await reserveRefundAmount(payment._id, 1)).toBeNull();
			expect(await applyRefundAmount(payment._id, 1)).toBeNull();
		});

		it('never lets concurrent refunds reserve more than was captured', async () => {
			const payment = await createPayment(merchant._id, { amount: 100000 });

			// 20 simultaneous refunds of 30000 against 100000: at most 3 fit.
			const results = await Promise.all(Array.from({ length: 20 }, () => reserveRefundAmount(payment._id, 30000)));
			const winners = results.filter(Boolean);
			expect(winners).toHaveLength(3);

			const stored = await findPaymentById(payment._id);
			expect(stored.amountRefundPending).toBe(90000);
			expect(stored.amountRefunded + stored.amountRefundPending).toBeLessThanOrEqual(stored.amountCaptured);

			// Applying them concurrently keeps the totals exact.
			await Promise.all(winners.map(() => applyRefundAmount(payment._id, 30000)));
			const after = await findPaymentById(payment._id);
			expect(after).toMatchObject({ status: 'PARTIALLY_REFUNDED', amountRefunded: 90000, amountRefundPending: 0 });
		});

		it('refuses refunds on payments that were not captured and invalid amounts', async () => {
			const authorized = await createPayment(merchant._id, { status: PaymentStatus.AUTHORIZED });
			expect(await reserveRefundAmount(authorized._id, 100)).toBeNull();
			await expect(reserveRefundAmount(authorized._id, 0)).rejects.toThrow(TypeError);
			await expect(reserveRefundAmount(authorized._id, 10.5)).rejects.toThrow(TypeError);
			await expect(applyRefundAmount(authorized._id, -5)).rejects.toThrow(TypeError);
		});
	});

	describe('withTransaction', () => {
		it('commits all writes together and rolls all of them back on an error', async () => {
			const payment = await createPayment(merchant._id, { status: PaymentStatus.AUTHORIZED });

			await expect(
				withTransaction(async (session) => {
					await transitionPayment(
						payment._id,
						{ from: PaymentStatus.AUTHORIZED, to: PaymentStatus.CAPTURED },
						{ session }
					);
					await appendPaymentEvent(
						{
							paymentId: payment._id,
							merchantId: merchant._id,
							type: StepStatus.PAYMENT_CAPTURED,
							actor: { type: 'system', id: 'test' },
						},
						{ session }
					);
					throw new Error('ledger posting failed');
				})
			).rejects.toThrow('ledger posting failed');

			expect((await findPaymentById(payment._id)).status).toBe('AUTHORIZED');
			expect(await PaymentEvent.countDocuments({ paymentId: payment._id })).toBe(0);

			const result = await withTransaction(async (session) => {
				const updated = await transitionPayment(
					payment._id,
					{ from: PaymentStatus.AUTHORIZED, to: PaymentStatus.CAPTURED },
					{ session }
				);
				// Reads inside the transaction see its own writes.
				expect((await findPaymentById(payment._id, { session })).status).toBe('CAPTURED');
				return updated;
			});
			expect(result.status).toBe('CAPTURED');
			expect((await Payment.findById(payment._id).lean()).status).toBe('CAPTURED');
		});

		it('joins an outer session instead of starting a nested transaction', async () => {
			const payment = await createPayment(merchant._id, { status: PaymentStatus.AUTHORIZED });
			await expect(
				withTransaction(async (outer) => {
					await withTransaction(
						async (inner) => {
							expect(inner).toBe(outer);
							await transitionPayment(
								payment._id,
								{ from: PaymentStatus.AUTHORIZED, to: PaymentStatus.CANCELLED },
								{ session: inner }
							);
						},
						{ session: outer }
					);
					throw new Error('outer fails');
				})
			).rejects.toThrow('outer fails');
			expect((await findPaymentById(payment._id)).status).toBe('AUTHORIZED');
		});
	});

	describe('ledger transaction invariant', () => {
		const line = (direction, amount) => ({
			accountId: 'acc_test',
			accountCode: 'TEST',
			direction,
			amount,
		});
		const base = () => ({
			merchantId: merchant._id,
			type: 'CAPTURE',
			currency: 'INR',
			description: 'test',
			totalAmount: 500000,
			idempotencyKey: `test:${Math.random()}`,
		});

		it('rejects a transaction whose debits and credits differ', async () => {
			await expect(
				LedgerTransaction.create({ ...base(), lines: [line('DEBIT', 500000), line('CREDIT', 499999)] })
			).rejects.toThrow(/balance|debit/i);
			await expect(LedgerTransaction.create({ ...base(), lines: [line('DEBIT', 500000)] })).rejects.toThrow();
		});

		it('accepts a balanced transaction and rejects a duplicate idempotency key', async () => {
			const doc = { ...base(), lines: [line('DEBIT', 500000), line('CREDIT', 490000), line('CREDIT', 10000)] };
			const created = await LedgerTransaction.create(doc);
			expect(created._id).toMatch(/^ltx_/);
			await expect(LedgerTransaction.create(doc)).rejects.toMatchObject({ code: 11000 });
		});
	});
});
