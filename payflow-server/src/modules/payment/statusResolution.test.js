const paymentService = require('./service.js');
const { registerSimulatedGateways } = require('../../../tests/fixtures/simulatedGateway');
const {
	asMerchantStored,
	asUser,
	clearTestDb,
	createAdmin,
	createGateways,
	createMerchantWithTeam,
	createPayment,
	installFakeGateways,
	restoreGateways,
	useTestDb,
} = require('../../../tests/helpers');
const ActivityLog = require('../../database/models/activityLog.js');
const GatewayStatusMapping = require('../../database/models/gatewayStatusMapping.js');
const Payment = require('../../database/models/payment.js');
const PaymentEvent = require('../../database/models/paymentEvent.js');
const Refund = require('../../database/models/refund.js');
const StatusCode = require('../../database/models/statusCode.js');
const { ok } = require('../../shared/utils/serviceResult.js');
const { ActivityActions } = require('../../types/activityActions.js');
const { PaymentStatus } = require('../../types/paymentStatus.js');
const { StepStatus } = require('../../types/stepStatus.js');
const { ensureDefaultStatusCodes } = require('../gateway/statusMappingDefaults.js');
const ledgerService = require('../ledger/service.js');
const refundService = require('../refund/service.js');
const routingService = require('../routing/service.js');
const webhookService = require('../webhook/service.js');

// Load the app first: it registers the real gateway clients and the job handlers on load, which
// must happen BEFORE installFakeGateways() replaces the clients.
require('../../app.js');

const CARD = { amount: 500000, currency: 'INR', method: 'card', methodDetails: { cardNetwork: 'visa' } };

/** sim_bravo's status mapping in these tests: acquirer code -> default status code. */
const MAPPING = {
	ok_00: 'CAPTURED',
	auth_00: 'AUTHORIZED',
	review: 'PENDING', // a success the admin wants held as pending
	late_ok: 'CAPTURED', // a refused capture the admin wants booked
	cap_bad: 'FAILED', // a capture the admin calls failed (not a transition an authorized payment can make)
	dcl_51: 'FAILED',
	cb_fail: 'FAILED',
	cb_wait: 'PENDING',
	rf_ok: 'PROCESSED',
	rf_hold: 'PENDING',
	retired: 'OLD', // status code suspended below
};

function decision(codes) {
	return ok({
		strategy: 'PRIORITY',
		source: 'MERCHANT_PRIORITY',
		ruleId: null,
		ruleName: null,
		selected: codes[0],
		candidates: codes.map((gatewayCode, index) => ({ gatewayCode, rank: index + 1, score: 1 })),
		rejected: [],
		decidedAt: new Date().toISOString(),
	});
}

describe('runtime status mapping', () => {
	useTestDb('status_resolution');
	beforeAll(() => registerSimulatedGateways());
	let team;
	let gateway;
	let mocks;

	beforeEach(async () => {
		await clearTestDb();
		team = await createMerchantWithTeam();
		await createGateways();
		({ sim_bravo: gateway } = installFakeGateways());
		await ensureDefaultStatusCodes();
		await StatusCode.create({
			code: 'OLD',
			description: 'Retired',
			abbreviation: 'CAPTURED',
			message: 'x',
			active: false,
		});
		await GatewayStatusMapping.create({
			gatewayCode: 'sim_bravo',
			mappings: Object.entries(MAPPING).map(([acquirerCode, statusCode]) => ({ acquirerCode, statusCode })),
		});
		mocks = {
			rank: jest.spyOn(routingService, 'rankGateways').mockResolvedValue(decision(['sim_bravo'])),
			report: jest.spyOn(routingService, 'reportOutcome').mockResolvedValue(ok({})),
			postCapture: jest.spyOn(ledgerService, 'postCapture').mockResolvedValue(ok({ capture: {}, fee: null })),
			postRefund: jest.spyOn(ledgerService, 'postRefund').mockResolvedValue(ok({ transaction: {} })),
			// Calls through: the webhook payloads are inspected, the deliveries really stored.
			dispatch: jest.spyOn(webhookService, 'dispatchEvent'),
		};
	});

	afterEach(() => jest.restoreAllMocks());
	afterAll(() => restoreGateways());

	const api = () => asMerchantStored(team.merchant._id, team.apiKeySecret);
	const timeline = async (paymentId) => PaymentEvent.find({ paymentId }).sort({ createdAt: 1, _id: 1 }).lean();
	const dispatched = (type) => mocks.dispatch.mock.calls.map(([input]) => input).filter((input) => input.type === type);

	describe('payments', () => {
		it('records a matching mapping and exposes statusCode, statusMessage and supplierMessage', async () => {
			gateway.script('authorize', { outcome: 'SUCCESS', acquirerCode: 'OK_00', acquirerMessage: 'Approved by issuer' });
			const res = await api().post('/api/v1/payments').send(CARD);

			expect(res.status).toBe(200);
			expect(res.body.data).toMatchObject({
				status: 'CAPTURED',
				acquirerCode: 'OK_00',
				statusCode: 'CAPTURED',
				statusMessage: 'The payment was successful.',
				supplierMessage: 'Approved by issuer',
			});
			expect(mocks.postCapture).toHaveBeenCalledTimes(1);
			const events = await timeline(res.body.data.id);
			const mapped = events.find((event) => event.type === StepStatus.STATUS_MAPPED);
			expect(mapped).toMatchObject({
				gatewayCode: 'sim_bravo',
				message: 'sim_bravo status OK_00 mapped to CAPTURED (CAPTURED)',
				data: {
					acquirerCode: 'OK_00',
					statusCode: 'CAPTURED',
					mappedStatus: 'CAPTURED',
					adapterStatus: 'CAPTURED',
					currentStatus: 'CREATED',
					resolution: 'MATCHED',
					operation: 'AUTHORIZE',
				},
			});
			// The mapping is recorded before the transition it explains.
			const types = events.map((event) => event.type);
			expect(types.indexOf(StepStatus.STATUS_MAPPED)).toBeLessThan(types.indexOf(StepStatus.PAYMENT_CAPTURED));

			const [webhook] = dispatched('payment.captured');
			expect(webhook.data.payment).toMatchObject({
				statusCode: 'CAPTURED',
				statusMessage: 'The payment was successful.',
				supplierMessage: 'Approved by issuer',
			});

			const admin = await createAdmin();
			const panel = await asUser(admin).get(`/core/payments/${res.body.data.id}`);
			expect(panel.body.data).toMatchObject({ statusCode: 'CAPTURED', statusMessage: 'The payment was successful.' });
			const merchantView = await api().get(`/api/v1/payments/${res.body.data.id}`);
			expect(merchantView.body.data).toMatchObject({ statusCode: 'CAPTURED', supplierMessage: 'Approved by issuer' });
		});

		it('moves the payment to a different mapped status when the transition is allowed (same path, no ledger)', async () => {
			gateway.script('authorize', { outcome: 'SUCCESS', acquirerCode: 'review', gatewayRef: 'fake_review' });
			const res = await api().post('/api/v1/payments').send(CARD);

			expect(res.body.data).toMatchObject({ status: 'PENDING', statusCode: 'PENDING', gatewayRef: 'fake_review' });
			expect(mocks.postCapture).not.toHaveBeenCalled();
			expect(dispatched('payment.pending')).toHaveLength(1);
			expect(dispatched('payment.captured')).toHaveLength(0);
			const mapped = (await timeline(res.body.data.id)).find((event) => event.type === StepStatus.STATUS_MAPPED);
			expect(mapped.data).toMatchObject({
				resolution: 'OVERRIDDEN',
				mappedStatus: 'PENDING',
				adapterStatus: 'CAPTURED',
			});
			expect(mapped.message).toBe('sim_bravo status review mapped to PENDING: PENDING applied instead of CAPTURED');
		});

		it('books a capture through the normal capture path when a refused capture maps to CAPTURED', async () => {
			const payment = await createPayment(team.merchant._id, { status: PaymentStatus.AUTHORIZED });
			gateway.script('capture', {
				outcome: 'FAILED',
				retryable: false,
				acquirerCode: 'late_ok',
				error: { code: 'INVALID_REQUEST', message: 'refused' },
			});
			const res = await api().post(`/api/v1/payments/${payment._id}/capture`).send({});

			expect(res.status).toBe(200);
			expect(res.body.data).toMatchObject({ status: 'CAPTURED', amountCaptured: 500000, statusCode: 'CAPTURED' });
			expect(mocks.postCapture).toHaveBeenCalledTimes(1);
			expect(mocks.postCapture.mock.calls[0][0]).toMatchObject({ paymentId: payment._id, amount: 500000 });
			expect(dispatched('payment.captured')).toHaveLength(1);
		});

		it('keeps the acquirer outcome and records why when the mapped status is not an allowed transition', async () => {
			const payment = await createPayment(team.merchant._id, { status: PaymentStatus.AUTHORIZED });
			gateway.script('capture', { outcome: 'SUCCESS', acquirerCode: 'cap_bad', gatewayStatus: 'CAPTURED' });
			const res = await api().post(`/api/v1/payments/${payment._id}/capture`).send({});

			expect(res.body.data.status).toBe('CAPTURED');
			expect(mocks.postCapture).toHaveBeenCalledTimes(1);
			// Not applied: the stored status code stays what it was.
			expect(res.body.data.statusCode).toBeNull();
			const notApplied = (await timeline(payment._id)).find(
				(event) => event.type === StepStatus.STATUS_MAPPING_NOT_APPLIED
			);
			expect(notApplied).toMatchObject({
				message:
					'sim_bravo status cap_bad mapped to FAILED (FAILED), not applied: a payment in AUTHORIZED cannot become FAILED here; kept CAPTURED',
				data: {
					resolution: 'NOT_APPLIED',
					mappedStatus: 'FAILED',
					adapterStatus: 'CAPTURED',
					currentStatus: 'AUTHORIZED',
				},
			});
		});

		it('keeps the acquirer outcome without a mapping: STATUS_MAPPING_FAILED and an activity warning', async () => {
			gateway.script('authorize', { outcome: 'SUCCESS', acquirerCode: 'mystery', acquirerMessage: 'Unknown answer' });
			const res = await api().post('/api/v1/payments').send(CARD);

			expect(res.body.data).toMatchObject({
				status: 'CAPTURED',
				acquirerCode: 'mystery',
				statusCode: null,
				statusMessage: null,
				supplierMessage: 'Unknown answer',
			});
			expect(mocks.postCapture).toHaveBeenCalledTimes(1);
			const failed = (await timeline(res.body.data.id)).find(
				(event) => event.type === StepStatus.STATUS_MAPPING_FAILED
			);
			expect(failed).toMatchObject({
				message: 'sim_bravo status mystery has no status mapping: kept CAPTURED',
				data: { resolution: 'UNMAPPED', statusCode: null, acquirerCode: 'mystery' },
			});
			const activity = await ActivityLog.find({ action: ActivityActions.PAYMENT_STATUS_MAPPING_FAILED }).lean();
			expect(activity).toHaveLength(1);
			expect(activity[0]).toMatchObject({
				resourceType: 'Payment',
				resourceId: res.body.data.id,
				merchantId: team.merchant._id,
				metadata: { gatewayCode: 'sim_bravo', acquirerCode: 'mystery', keptStatus: 'CAPTURED', operation: 'AUTHORIZE' },
			});
		});

		it('treats a suspended status code as no mapping, and never fails a payment for it', async () => {
			gateway.script('authorize', { outcome: 'SUCCESS', acquirerCode: 'retired' });
			const res = await api().post('/api/v1/payments').send(CARD);
			expect(res.body.data).toMatchObject({ status: 'CAPTURED', statusCode: null });
			expect(await PaymentEvent.countDocuments({ type: StepStatus.STATUS_MAPPING_FAILED })).toBe(1);
		});

		it('maps a decline (FAILED) without changing the decline path', async () => {
			gateway.script('authorize', {
				outcome: 'FAILED',
				retryable: false,
				acquirerCode: 'dcl_51',
				acquirerMessage: 'Insufficient funds',
				error: { code: 'INSUFFICIENT_FUNDS', message: 'Insufficient funds' },
			});
			const res = await api().post('/api/v1/payments').send(CARD);
			expect(res.body.data).toMatchObject({
				status: 'FAILED',
				failure: { code: 'INSUFFICIENT_FUNDS' },
				statusCode: 'FAILED',
				statusMessage: 'The transaction was declined or could not be completed.',
				supplierMessage: 'Insufficient funds',
			});
		});

		describe('fallback', () => {
			const RETRYABLE_FAILURE = {
				outcome: 'FAILED',
				retryable: true,
				acquirerCode: 'dcl_51',
				acquirerMessage: 'Issuer unavailable',
				error: { code: 'GATEWAY_ERROR', message: 'Issuer unavailable' },
			};

			beforeEach(() => {
				mocks.rank.mockResolvedValue(decision(['sim_bravo', 'sim_alpha']));
				gateway.script('authorize', RETRYABLE_FAILURE);
			});

			it('drops the failed attempt mapping when the fallback succeeds without an acquirer code', async () => {
				const res = await api().post('/api/v1/payments').send(CARD);
				expect(res.body.data).toMatchObject({
					status: 'CAPTURED',
					gatewayCode: 'sim_alpha',
					acquirerCode: null,
					statusCode: null,
					statusMessage: null,
					supplierMessage: null,
				});
				// The first attempt's mapping stays on the timeline.
				const mapped = (await timeline(res.body.data.id)).filter((event) => event.type === StepStatus.STATUS_MAPPED);
				expect(mapped).toHaveLength(1);
				expect(mapped[0]).toMatchObject({ gatewayCode: 'sim_bravo', data: { acquirerCode: 'dcl_51' } });
			});

			it('describes the last attempt only, when the fallback also fails without an acquirer code', async () => {
				const { sim_alpha: alpha } = installFakeGateways(['sim_alpha']);
				alpha.script('authorize', { ...RETRYABLE_FAILURE, acquirerCode: null, acquirerMessage: null });
				const res = await api().post('/api/v1/payments').send(CARD);
				expect(res.body.data).toMatchObject({
					status: 'FAILED',
					failure: { code: 'ALL_GATEWAYS_FAILED' },
					acquirerCode: null,
					statusCode: null,
				});
			});
		});

		it('ignores answers without an acquirer code (no mapping, nothing recorded)', async () => {
			const res = await api().post('/api/v1/payments').send(CARD);
			expect(res.body.data).toMatchObject({ status: 'CAPTURED', acquirerCode: null, statusCode: null });
			const types = (await timeline(res.body.data.id)).map((event) => event.type);
			expect(types.filter((type) => type.startsWith('STATUS_MAPP'))).toEqual([]);
		});
	});

	describe('callbacks and status reads', () => {
		const event = (payment, fields) => ({
			gatewayCode: 'sim_bravo',
			eventId: `evt_${fields.acquirerCode}`,
			gatewayRef: payment.gatewayRef,
			paymentId: payment._id,
			amount: payment.amount,
			fee: null,
			error: null,
			occurredAt: new Date().toISOString(),
			raw: {},
			...fields,
		});

		it('applies a callback mapped to FAILED through the failure path', async () => {
			const payment = await createPayment(team.merchant._id, { status: PaymentStatus.PENDING, gatewayRef: 'fake_cb1' });
			const result = await paymentService.applyGatewayEvent(
				event(payment, { type: 'payment.captured', acquirerCode: 'cb_fail', acquirerMessage: 'Reversed' })
			);
			expect(result.data).toMatchObject({ applied: true });
			const stored = await Payment.findById(payment._id).lean();
			expect(stored).toMatchObject({ status: 'FAILED', statusCode: 'FAILED', supplierMessage: 'Reversed' });
			expect(stored.failure).toMatchObject({ code: 'GATEWAY_ERROR' });
			expect(mocks.postCapture).not.toHaveBeenCalled();
			const types = (await timeline(payment._id)).map((item) => item.type);
			expect(types).toEqual([
				StepStatus.STATUS_MAPPED,
				StepStatus.GATEWAY_CALLBACK_RECEIVED,
				StepStatus.PAYMENT_FAILED,
			]);
			expect((await timeline(payment._id))[1].message).toBe('sim_bravo reported payment.captured');
		});

		it('keeps a PENDING payment pending when the callback maps to PENDING', async () => {
			const payment = await createPayment(team.merchant._id, { status: PaymentStatus.PENDING, gatewayRef: 'fake_cb2' });
			const result = await paymentService.applyGatewayEvent(
				event(payment, { type: 'payment.captured', acquirerCode: 'cb_wait' })
			);
			expect(result.data).toMatchObject({ applied: false, reason: 'KEPT_BY_STATUS_MAPPING' });
			expect(await Payment.findById(payment._id).lean()).toMatchObject({ status: 'PENDING', statusCode: 'PENDING' });
		});

		it('a capture found by a status read is booked, whatever the mapping says about cancelling', async () => {
			await GatewayStatusMapping.updateOne(
				{ gatewayCode: 'sim_bravo' },
				{ $push: { mappings: { acquirerCode: 'st_void', statusCode: 'CANCELLED' } } }
			);
			const payment = await createPayment(team.merchant._id, {
				status: PaymentStatus.AUTHORIZED,
				gatewayRef: 'fake_st1',
				amountAuthorized: 500000,
			});
			gateway.script('fetchStatus', { gatewayStatus: 'CAPTURED', acquirerCode: 'st_void', amount: 500000 });
			const admin = await createAdmin();
			const synced = await asUser(admin).post(`/core/payments/${payment._id}/sync`).send({});
			expect(synced.body.data.status).toBe('CAPTURED');
			expect(mocks.postCapture).toHaveBeenCalledTimes(1);
			expect((await timeline(payment._id)).map((item) => item.type)).toContain(StepStatus.STATUS_MAPPING_NOT_APPLIED);
		});

		it('records an unmapped status read once, however often it is polled', async () => {
			const payment = await createPayment(team.merchant._id, {
				status: PaymentStatus.PENDING,
				gatewayRef: 'fake_poll',
			});
			const pending = { outcome: 'PENDING', gatewayStatus: 'PENDING', acquirerCode: 'in_flight' };
			gateway.script('fetchStatus', pending, pending, {
				outcome: 'SUCCESS',
				gatewayStatus: 'CAPTURED',
				acquirerCode: 'ok_00',
			});
			const admin = await createAdmin();
			await asUser(admin).post(`/core/payments/${payment._id}/sync`).send({});
			await asUser(admin).post(`/core/payments/${payment._id}/sync`).send({});
			expect(
				await PaymentEvent.countDocuments({ paymentId: payment._id, type: StepStatus.STATUS_MAPPING_FAILED })
			).toBe(1);
			expect(await ActivityLog.countDocuments({ action: ActivityActions.PAYMENT_STATUS_MAPPING_FAILED })).toBe(1);

			const synced = await asUser(admin).post(`/core/payments/${payment._id}/sync`).send({});
			expect(synced.body.data).toMatchObject({ status: 'CAPTURED', statusCode: 'CAPTURED', acquirerCode: 'ok_00' });
		});
	});

	describe('refunds', () => {
		const refundOf = (payment) => api().post(`/api/v1/payments/${payment._id}/refunds`).send({});

		it('maps a processed refund and exposes the fields on the refund and its webhook', async () => {
			const payment = await createPayment(team.merchant._id);
			gateway.script('refund', { outcome: 'SUCCESS', acquirerCode: 'rf_ok', acquirerMessage: 'Refund accepted' });
			const res = await refundOf(payment);

			expect(res.status).toBe(200);
			expect(res.body.data).toMatchObject({
				status: 'PROCESSED',
				statusCode: 'PROCESSED',
				statusMessage: 'The refund was processed by the acquirer.',
				supplierMessage: 'Refund accepted',
			});
			expect(mocks.postRefund).toHaveBeenCalledTimes(1);
			const [webhook] = dispatched('refund.processed');
			expect(webhook.data.refund).toMatchObject({ statusCode: 'PROCESSED', supplierMessage: 'Refund accepted' });
			const mapped = await PaymentEvent.findOne({ paymentId: payment._id, type: StepStatus.STATUS_MAPPED }).lean();
			expect(mapped).toMatchObject({
				refundId: res.body.data.id,
				data: { resolution: 'MATCHED', operation: 'REFUND' },
			});
		});

		it('keeps a refund PENDING when its answer maps to PENDING (no ledger posting), until the poll maps it', async () => {
			const payment = await createPayment(team.merchant._id);
			gateway.script('refund', { outcome: 'SUCCESS', acquirerCode: 'rf_hold' });
			const res = await refundOf(payment);
			expect(res.body.data).toMatchObject({ status: 'PENDING', statusCode: 'PENDING' });
			expect(mocks.postRefund).not.toHaveBeenCalled();
			expect(dispatched('refund.pending')).toHaveLength(1);
			expect(dispatched('refund.pending')[0].data.refund).toMatchObject({ statusCode: 'PENDING' });

			gateway.script('fetchRefundStatus', { outcome: 'SUCCESS', acquirerCode: 'rf_ok', gatewayStatus: 'PROCESSED' });
			const polled = await refundService.pollRefundStatus(res.body.data.id, { requestId: 'test' });
			expect(polled.data).toMatchObject({ resolved: true, status: 'PROCESSED' });
			expect(mocks.postRefund).toHaveBeenCalledTimes(1);
			expect(await Refund.findById(res.body.data.id).lean()).toMatchObject({ statusCode: 'PROCESSED' });
		});

		it('keeps the refund outcome without a mapping: STATUS_MAPPING_FAILED on the timeline and an activity warning', async () => {
			const payment = await createPayment(team.merchant._id);
			gateway.script('refund', { outcome: 'SUCCESS', acquirerCode: 'rf_new_code' });
			const res = await refundOf(payment);
			expect(res.body.data).toMatchObject({ status: 'PROCESSED', statusCode: null, acquirerCode: 'rf_new_code' });
			const failed = await PaymentEvent.findOne({
				paymentId: payment._id,
				type: StepStatus.STATUS_MAPPING_FAILED,
			}).lean();
			expect(failed).toMatchObject({ refundId: res.body.data.id, data: { resolution: 'UNMAPPED' } });
			const activity = await ActivityLog.findOne({ action: ActivityActions.REFUND_STATUS_MAPPING_FAILED }).lean();
			expect(activity).toMatchObject({ resourceType: 'Refund', resourceId: res.body.data.id });
		});

		it('applies a refund callback mapped to the other outcome', async () => {
			const payment = await createPayment(team.merchant._id);
			gateway.script('refund', { outcome: 'PENDING', gatewayRefundRef: 'fake_rf_cb' });
			const res = await refundOf(payment);
			expect(res.body.data.status).toBe('PENDING');
			const result = await refundService.applyGatewayEvent({
				gatewayCode: 'sim_bravo',
				eventId: 'evt_rf',
				type: 'refund.failed',
				gatewayRef: payment.gatewayRef,
				gatewayRefundRef: 'fake_rf_cb',
				refundId: res.body.data.id,
				amount: 500000,
				error: { code: 'GATEWAY_ERROR', message: 'failed' },
				acquirerCode: 'rf_ok',
				occurredAt: new Date().toISOString(),
				raw: {},
			});
			expect(result.data).toMatchObject({ applied: true });
			expect(await Refund.findById(res.body.data.id).lean()).toMatchObject({
				status: 'PROCESSED',
				statusCode: 'PROCESSED',
			});
			expect(mocks.postRefund).toHaveBeenCalledTimes(1);
		});
	});
});
