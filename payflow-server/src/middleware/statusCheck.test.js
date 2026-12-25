const { registerSimulatedGateways } = require('../../tests/fixtures/simulatedGateway');
const {
	asMerchantStored,
	asUser,
	clearTestDb,
	createGateways,
	createMerchantWithTeam,
	createPayment,
	installFakeGateways,
	restoreGateways,
	useTestDb,
} = require('../../tests/helpers');
const MerchantSettings = require('../database/models/merchantSettings.js');
const ledgerService = require('../modules/ledger/service.js');
const webhookService = require('../modules/webhook/service.js');
const { ok } = require('../shared/utils/serviceResult.js');

// Load the app first: it registers the real gateway clients and the job handlers on load, which
// must happen BEFORE installFakeGateways() replaces the clients.
require('../app.js');

const CARD = {
	amount: 500000,
	currency: 'INR',
	method: 'card',
	methodDetails: { cardNetwork: 'visa', cardLast4: '4242' },
};

describe('Allow Status Check API (merchant settings permissions.allowStatusCheck)', () => {
	useTestDb('statuscheck');
	beforeAll(() => registerSimulatedGateways());
	let team;
	let payment;
	let refund;

	beforeEach(async () => {
		await clearTestDb();
		team = await createMerchantWithTeam();
		await createGateways();
		installFakeGateways();
		jest.spyOn(ledgerService, 'postCapture').mockResolvedValue(ok({ capture: {}, fee: null }));
		jest.spyOn(ledgerService, 'postRefund').mockResolvedValue(ok({ transaction: {} }));
		jest.spyOn(webhookService, 'dispatchEvent').mockResolvedValue(ok({ eventId: 'evt_x', deliveryIds: [] }));

		payment = await createPayment(team.merchant._id);
		const made = await api().post(`/api/v1/payments/${payment._id}/refunds`).send({ amount: 1000 });
		if (made.status !== 200) throw new Error(`refund setup failed: ${made.status}`);
		refund = made.body.data;
	});

	afterEach(() => jest.restoreAllMocks());
	afterAll(() => restoreGateways());

	const api = () => asMerchantStored(team.merchant._id, team.apiKeySecret);
	const statusCheckOff = () =>
		MerchantSettings.updateOne({ merchantId: team.merchant._id }, { $set: { 'permissions.allowStatusCheck': false } });
	const reads = () => [
		'/api/v1/payments',
		`/api/v1/payments/${payment._id}`,
		`/api/v1/payments/${payment._id}/refunds`,
		'/api/v1/refunds',
		`/api/v1/refunds/${refund.id}`,
	];

	it('refuses the five merchant API reads with 403 STATUS_CHECK_NOT_ALLOWED when off', async () => {
		await statusCheckOff();
		for (const path of reads()) {
			const res = await api().get(path);
			expect({ path, status: res.status, code: res.body.error?.code }).toEqual({
				path,
				status: 403,
				code: 'STATUS_CHECK_NOT_ALLOWED',
			});
		}
	});

	it('allows them when on', async () => {
		for (const path of reads()) {
			const res = await api().get(path);
			expect({ path, status: res.status }).toEqual({ path, status: 200 });
		}
	});

	it('never affects the panel', async () => {
		await statusCheckOff();
		expect((await asUser(team.user).get(`/core/payments/${payment._id}`)).status).toBe(200);
		expect((await asUser(team.user).get(`/core/payments/${payment._id}/refunds`)).status).toBe(200);
	});

	it('still creates and captures', async () => {
		await statusCheckOff();
		const created = await api()
			.post('/api/v1/payments')
			.send({ ...CARD, captureMode: 'manual' });
		expect(created.status).toBe(200);
		expect(created.body.data).toMatchObject({ id: expect.stringMatching(/^pay_/), status: 'AUTHORIZED' });

		const captured = await api().post(`/api/v1/payments/${created.body.data.id}/capture`).send({});
		expect(captured.status).toBe(200);
		expect(captured.body.data.status).toBe('CAPTURED');
	});
});
