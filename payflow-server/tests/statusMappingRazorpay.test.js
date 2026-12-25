/**
 * Runtime status mapping with the seeded defaults on the real Razorpay client (Razorpay mock, no
 * network): the default mapping reproduces the client's own outcomes, every answer is recorded
 * as MATCHED, and an admin's edit of the mapping takes effect on the next answer.
 */
const { registerRazorpayMock } = require('./fixtures/razorpayMock');
const {
	useTestDb,
	clearTestDb,
	api,
	asMerchantStored,
	asUser,
	createSuperAdmin,
	createMerchantWithTeam,
	createRazorpayGateway,
	restoreGateways,
} = require('./helpers');
const ActivityLog = require('../src/database/models/activityLog.js');
const Payment = require('../src/database/models/payment.js');
const PaymentEvent = require('../src/database/models/paymentEvent.js');
const webhookService = require('../src/modules/webhook/service.js');
const { StepStatus } = require('../src/types/stepStatus.js');

const CARD = { amount: 300000, currency: 'INR', method: 'card' };

describe('status mapping on Razorpay (seeded defaults)', () => {
	useTestDb('status_mapping_razorpay');
	let team;
	let superAdmin;
	let mock;
	let dispatch;

	beforeEach(async () => {
		await clearTestDb();
		[team, superAdmin] = await Promise.all([createMerchantWithTeam(), createSuperAdmin()]);
		await createRazorpayGateway();
		({ mock } = registerRazorpayMock());
		dispatch = jest.spyOn(webhookService, 'dispatchEvent');
	});
	afterEach(() => {
		jest.restoreAllMocks();
		restoreGateways();
	});

	const merchant = () => asMerchantStored(team.merchant._id, team.apiKeySecret);
	const mappingEvents = (paymentId) =>
		PaymentEvent.find({ paymentId, type: { $regex: /^STATUS_MAPP/ } })
			.sort({ createdAt: 1, _id: 1 })
			.lean();

	async function create(fields = {}) {
		const created = await merchant()
			.post('/api/v1/payments')
			.send({ ...CARD, ...fields });
		expect(created.status).toBe(200);
		return created.body.data;
	}

	async function complete(payment, outcome, details = {}) {
		const token = new URL(payment.nextAction.url).searchParams.get('token');
		const { checkout } = mock.customerPays(payment.gatewayRef, { outcome, ...details });
		const body = checkout ? { token, ...checkout } : { token, status: 'failed' };
		const done = await api().post(`/checkout/${payment.id}/complete`).type('form').send(body);
		expect(done.status).toBe(303);
		return Payment.findById(payment.id).lean();
	}

	it('a paid payment: created -> PENDING, authorized -> AUTHORIZED, captured -> CAPTURED, all MATCHED', async () => {
		const created = await create();
		expect(created).toMatchObject({ status: 'PENDING', acquirerCode: 'created', statusCode: 'PENDING' });

		const payment = await complete(created, 'authorized');
		expect(payment).toMatchObject({ status: 'CAPTURED', statusCode: 'CAPTURED', acquirerCode: 'captured' });
		expect(payment.statusMessage).toBe('The payment was successful.');

		const events = await mappingEvents(payment._id);
		expect(events.map((event) => [event.type, event.data.acquirerCode, event.data.resolution])).toEqual([
			[StepStatus.STATUS_MAPPED, 'created', 'MATCHED'],
			[StepStatus.STATUS_MAPPED, 'authorized', 'MATCHED'],
			[StepStatus.STATUS_MAPPED, 'captured', 'MATCHED'],
		]);
		expect(await ActivityLog.countDocuments({ action: /status_mapping_failed$/ })).toBe(0);

		const captured = dispatch.mock.calls.map(([input]) => input).find((input) => input.type === 'payment.captured');
		expect(captured.data.payment).toMatchObject({ statusCode: 'CAPTURED', acquirerCode: 'captured' });
	});

	it('a declined payment keeps the failure reason as the acquirer code and the decline text as supplier message', async () => {
		const created = await create();
		const payment = await complete(created, 'failed', {
			errorReason: 'insufficient_funds',
			errorDescription: 'Not enough balance',
		});
		expect(payment).toMatchObject({
			status: 'FAILED',
			failure: { code: 'INSUFFICIENT_FUNDS' },
			acquirerCode: 'insufficient_funds',
			statusCode: 'FAILED',
			supplierMessage: 'Not enough balance',
		});
		const types = (await mappingEvents(payment._id)).map((event) => event.type);
		expect(types).not.toContain(StepStatus.STATUS_MAPPING_FAILED);
		expect(types).not.toContain(StepStatus.STATUS_MAPPING_NOT_APPLIED);
	});

	it("follows an admin's edit of the mapping, and falls back to the client's outcome when a row is removed", async () => {
		const current = await asUser(superAdmin).get('/core/gateways/razorpay/status-mapping');
		expect(current.body.data.mappings).toHaveLength(45);
		// authorized -> PENDING: an authorization is held as pending (no capture is booked).
		const edited = current.body.data.mappings
			.filter((row) => row.acquirerCode !== 'created')
			.map((row) => (row.acquirerCode === 'authorized' ? { ...row, statusCode: 'PENDING' } : row));
		const saved = await asUser(superAdmin).put('/core/gateways/razorpay/status-mapping').send({ mappings: edited });
		expect(saved.status).toBe(200);

		const created = await create();
		// No row for `created` any more: the client's PENDING stands.
		expect(created).toMatchObject({ status: 'PENDING', statusCode: null, acquirerCode: 'created' });
		const payment = await complete(created, 'authorized');
		expect(payment).toMatchObject({ status: 'PENDING', statusCode: 'PENDING', acquirerCode: 'authorized' });

		const events = await mappingEvents(payment._id);
		expect(events.map((event) => [event.type, event.data.resolution])).toEqual([
			[StepStatus.STATUS_MAPPING_FAILED, 'UNMAPPED'],
			[StepStatus.STATUS_MAPPED, 'OVERRIDDEN'],
		]);
		expect(await ActivityLog.countDocuments({ action: 'payment.status_mapping_failed' })).toBe(1);
		expect(mock.callsTo('POST', /\/capture$/)).toHaveLength(0);
	});
});
