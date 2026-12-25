const fs = require('fs');
const os = require('os');
const nodePath = require('path');
const { Writable } = require('stream');

const { transports } = require('winston');

const { registerCredentialsOnlyGateways } = require('./credentialsOnly.js');
const service = require('./service.js');
const { registerRazorpayMock } = require('../../../tests/fixtures/razorpayMock');
const {
	useTestDb,
	clearTestDb,
	createAdmin,
	createSuperAdmin,
	createMerchantWithTeam,
	createAcquirer,
	createRazorpayGateway,
	RAZORPAY_TEST_FIELDS,
	asUser,
	asMerchantStored,
	api,
	restoreGateways,
} = require('../../../tests/helpers');
const ActivityLog = require('../../database/models/activityLog.js');
const Gateway = require('../../database/models/gateway.js');
const GatewayDowntime = require('../../database/models/gatewayDowntime.js');
const MerchantGatewayCredential = require('../../database/models/merchantGatewayCredential.js');
const PaymentAttempt = require('../../database/models/paymentAttempt.js');
const AppLogger = require('../../shared/loggers/AppLogger.js');
const WinstonLogger = require('../../shared/loggers/WinstonLogger.js');
const { systemContext } = require('../../shared/utils/context.js');
const { credentialAad, open } = require('../../shared/utils/secretBox.js');
const CredentialsOnlyClient = require('../payment/gateways/credentialsOnly/index.js');
const { GatewayFactory } = require('../payment/gateways/GatewayFactory.js');
const IGatewayClient = require('../payment/gateways/IGatewayClient.js');
const { clearMerchantClients } = require('../payment/gateways/merchantClients.js');
const { registerGateways } = require('../payment/gateways/RegisterGateways.js');
const routingService = require('../routing/service.js');

/**
 * Credentials-only acquirers (docs/CONTRACT.md 13.6): created at runtime with POST /core/gateways,
 * they hold credential field definitions and merchants' values and can never take a payment, be
 * routed, be probed or be synced. Real MongoDB, Razorpay on its in-memory mock, no network.
 */

const ctx = systemContext('test', 'credentialsOnly.test');
const CODE = 'acme_pay';
const FIELDS = [
	{ key: 'terminalId', label: 'Terminal ID', secret: false, required: true, help: 'From the acquirer portal' },
	{ key: 'apiSecret', label: 'API secret', secret: true, required: true },
	{ key: 'privateKey', label: 'Private key (PEM)', secret: true, required: false },
];
const body = (overrides = {}) => ({
	code: CODE,
	name: 'Acme Pay',
	description: 'Onboarded from the panel',
	extraCredentialFields: FIELDS,
	...overrides,
});
const acquirersPath = (merchantId) => `/core/merchants/${merchantId}/acquirers`;

// Throwaway values: they authenticate nowhere.
const API_SECRET = 'acme_api_secret_value_for_tests_0001';
/** A PEM-shaped multi-line value of exactly `length` characters (no leading / trailing blank). */
function pemOf(length) {
	const head = '-----BEGIN PRIVATE KEY-----\n';
	const tail = '\n-----END PRIVATE KEY-----';
	let middle = '';
	while (head.length + middle.length + tail.length < length) {
		middle += middle.length % 65 === 64 ? '\n' : 'A';
	}
	return head + middle.slice(0, length - head.length - tail.length - 1) + 'Z' + tail;
}
const PEM = pemOf(4096);
const acmeEntry = (overrides = {}) => ({
	title: 'Acme primary',
	gatewayCode: CODE,
	priority: 5,
	credentials: { terminalId: 'T-000123', apiSecret: API_SECRET, privateKey: PEM },
	...overrides,
});

describe('credentials-only acquirers', () => {
	useTestDb();
	let admin;
	let superAdmin;
	let team;
	let mock;
	let fetchSpy;

	const create = (overrides) => asUser(superAdmin).post('/core/gateways').send(body(overrides));
	const merchant = () => asMerchantStored(team.merchant._id, team.apiKeySecret);
	async function storedEntry(merchantId = team.merchant._id) {
		const record = await MerchantGatewayCredential.collection.findOne({ merchantId, gatewayCode: CODE });
		if (!record) return null;
		return { record, secrets: open(record.secret, credentialAad(merchantId, CODE)) };
	}

	beforeEach(async () => {
		await clearTestDb();
		clearMerchantClients();
		({ mock } = registerRazorpayMock());
		await createRazorpayGateway({ extraCredentialFields: RAZORPAY_TEST_FIELDS });
		[admin, superAdmin, team] = await Promise.all([
			createAdmin(),
			createSuperAdmin(),
			createMerchantWithTeam({ acquirers: [] }),
		]);
		// Anything that reaches the real network fails the test that caused it.
		fetchSpy = jest.spyOn(global, 'fetch');
	});

	afterEach(() => {
		const networkCalls = fetchSpy.mock.calls.length;
		jest.restoreAllMocks();
		// A client registered at runtime must never leak into another test.
		restoreGateways();
		clearMerchantClients();
		if (GatewayFactory.has(CODE)) throw new Error(`the ${CODE} client leaked out of the test`);
		if (networkCalls > 0) throw new Error(`the test reached the network (${networkCalls} fetch calls)`);
	});

	describe('POST /core/gateways', () => {
		it('creates the row, registers the generic client and records the activity (definitions only)', async () => {
			const res = await create({ code: '  Acme_Pay ' });
			expect(res.status).toBe(201);
			expect(res.body).toMatchObject({ status: true, message: 'Gateway created', error: null });
			expect(res.body.data).toMatchObject({
				id: expect.stringMatching(/^gw_/),
				code: CODE,
				name: 'Acme Pay',
				description: 'Onboarded from the panel',
				credentialsOnly: true,
				enabled: false,
				priority: 100,
				supportedMethods: [],
				supportedCurrencies: [],
				fees: { card: null, upi: null, netbanking: null, wallet: null },
				health: { status: 'UP' },
				circuit: { state: 'CLOSED' },
				configuration: { configured: false, status: 'credentials only' },
			});
			expect(res.body.data.extraCredentialFields).toEqual([
				FIELDS[0],
				{ ...FIELDS[1], help: '' },
				{ ...FIELDS[2], help: '' },
			]);

			const row = await Gateway.findOne({ code: CODE }).lean();
			expect(row).toMatchObject({ credentialsOnly: true, enabled: false, priority: 100, name: 'Acme Pay' });
			expect(row.extraCredentialFields.map((field) => field.key)).toEqual(['terminalId', 'apiSecret', 'privateKey']);

			const client = GatewayFactory.getClient(CODE);
			expect(client).toBeInstanceOf(CredentialsOnlyClient);
			expect(client.code).toBe(CODE);

			// Same shape as GET one.
			const one = await asUser(admin).get(`/core/gateways/${CODE}`);
			expect(one.status).toBe(200);
			expect(one.body.data).toEqual(res.body.data);

			const activity = await ActivityLog.find({ action: 'gateway.created' }).lean();
			expect(activity).toHaveLength(1);
			expect(activity[0]).toMatchObject({
				merchantId: null,
				resourceType: 'Gateway',
				resourceId: res.body.data.id,
				actor: { id: superAdmin._id },
			});
			expect(activity[0].changes.before).toBeNull();
			expect(activity[0].changes.after).toMatchObject({ code: CODE, name: 'Acme Pay', credentialsOnly: true });
			expect(activity[0].changes.after.extraCredentialFields.map((field) => field.key)).toEqual([
				'terminalId',
				'apiSecret',
				'privateKey',
			]);
			// Definitions only: no key other than those of a field definition.
			for (const field of activity[0].changes.after.extraCredentialFields) {
				expect(Object.keys(field).sort()).toEqual(['help', 'key', 'label', 'required', 'secret']);
			}
			expect(JSON.stringify(activity)).not.toContain(API_SECRET);
		});

		it('defaults: no description, no fields; the Razorpay row is not a credentials-only one', async () => {
			const res = await asUser(superAdmin).post('/core/gateways').send({ code: CODE, name: ' Acme ' });
			expect(res.status).toBe(201);
			expect(res.body.data).toMatchObject({
				name: 'Acme',
				description: '',
				extraCredentialFields: [],
				credentialsOnly: true,
			});
			const razorpay = await asUser(admin).get('/core/gateways/razorpay');
			expect(razorpay.body.data.credentialsOnly).toBe(false);
		});

		it('a row stored before the field existed is returned with credentialsOnly false, by every gateway response', async () => {
			// Lean reads apply no schema default: this is the Razorpay row of an existing database.
			await Gateway.collection.updateOne({ code: 'razorpay' }, { $unset: { credentialsOnly: '' } });
			expect(await Gateway.collection.findOne({ code: 'razorpay' })).not.toHaveProperty('credentialsOnly');

			const one = await asUser(admin).get('/core/gateways/razorpay');
			expect(one.body.data.credentialsOnly).toBe(false);
			const list = await asUser(admin).get('/core/gateways');
			expect(list.body.data.map((gateway) => [gateway.code, gateway.credentialsOnly])).toEqual([['razorpay', false]]);
			const patched = await asUser(superAdmin).patch('/core/gateways/razorpay').send({ description: 'Test mode' });
			expect(patched.status).toBe(200);
			expect(patched.body.data.credentialsOnly).toBe(false);
			const checked = await asUser(superAdmin).post('/core/gateways/razorpay/health-check');
			expect(checked.status).toBe(200);
			expect(checked.body.data.gateway.credentialsOnly).toBe(false);
			const reset = await asUser(superAdmin).post('/core/gateways/razorpay/circuit/reset');
			expect(reset.status).toBe(200);
			expect(reset.body.data.credentialsOnly).toBe(false);
			// Reading never writes the field back.
			expect(await Gateway.collection.findOne({ code: 'razorpay' })).not.toHaveProperty('credentialsOnly');
		});

		it('is listed by GET /core/gateways, /options and /integrations with its credential fields', async () => {
			expect((await create()).status).toBe(201);

			const list = await asUser(admin).get('/core/gateways');
			expect(list.status).toBe(200);
			expect(list.body.data.map((gateway) => gateway.code).sort()).toEqual([CODE, 'razorpay']);
			expect(list.body.data.find((gateway) => gateway.code === CODE)).toMatchObject({
				credentialsOnly: true,
				enabled: false,
				configuration: { configured: false, status: 'credentials only' },
			});

			const options = await asUser(team.user).get('/core/gateways/options');
			expect(options.body.data).toContainEqual({ code: CODE, name: 'Acme Pay', enabled: false });

			const integrations = await asUser(admin).get('/core/gateways/integrations');
			expect(integrations.status).toBe(200);
			expect(integrations.body.data.map((entry) => entry.code)).toEqual([CODE, 'razorpay']);
			expect(integrations.body.data[0]).toEqual({
				code: CODE,
				name: 'Acme Pay',
				usesMerchantCredentials: true,
				credentialFields: [FIELDS[0], { ...FIELDS[1], help: '' }, { ...FIELDS[2], help: '' }],
				statusCodes: [],
			});
		});

		it('401 anonymous; 403 admin and merchant user; nothing is created', async () => {
			const anonymous = await api().post('/core/gateways').send(body());
			expect(anonymous.status).toBe(401);
			for (const caller of [admin, team.user]) {
				const res = await asUser(caller).post('/core/gateways').send(body());
				expect(res.status).toBe(403);
				expect(res.body.error.code).toBe('FORBIDDEN');
			}
			expect(await Gateway.countDocuments({ code: CODE })).toBe(0);
			expect(GatewayFactory.has(CODE)).toBe(false);
			expect(await ActivityLog.countDocuments({ action: 'gateway.created' })).toBe(0);
		});

		it('400 for a bad or reserved code, a missing name, an unknown key and bad field definitions', async () => {
			const refused = [
				{ code: 'a' }, // too short
				{ code: '1acme' }, // must start with a letter
				{ code: 'acme-pay' },
				{ code: 'acme pay' },
				{ code: `a${'b'.repeat(40)}` }, // 41 characters
				{ code: 'options' },
				{ code: 'Integrations' },
				{ code: 'registered' }, // summary keys of the /health gateway check
				{ code: ' Configured ' },
				{ code: 'constructor' },
				{ code: undefined },
				{ name: undefined },
				{ name: '   ' },
				{ name: 'n'.repeat(81) },
				{ description: 'd'.repeat(301) },
				{ enabled: true },
				{ credentialsOnly: false },
				{ priority: 1 },
				{ supportedMethods: ['card'] },
				{ fees: { card: { percentBps: 100, fixed: 0 } } },
				{ extraCredentialFields: [{ key: 'bad key', label: 'Bad', secret: true, required: true }] },
				{ extraCredentialFields: [{ key: 'token', label: 'Token', secret: true }] },
				{ extraCredentialFields: [{ key: 'token', label: 'Token', secret: true, required: true, value: 'x' }] },
				{ extraCredentialFields: [FIELDS[0], FIELDS[0]] },
			];
			for (const overrides of refused) {
				const res = await create(overrides);
				expect([JSON.stringify(overrides), res.status]).toEqual([JSON.stringify(overrides), 400]);
				expect(res.body.error.code).toBe('VALIDATION_ERROR');
			}

			// Field rules shared with PATCH (fieldError): keys unique ignoring case, apiBaseUrl reserved.
			const sameKey = await create({
				extraCredentialFields: [
					{ key: 'token', label: 'Token', secret: true, required: true },
					{ key: 'TOKEN', label: 'Token again', secret: true, required: false },
				],
			});
			expect(sameKey.status).toBe(400);
			expect(sameKey.body.error).toMatchObject({
				code: 'VALIDATION_ERROR',
				details: { issues: [{ path: 'extraCredentialFields', message: 'Each field key must be unique' }] },
			});
			for (const key of ['apiBaseUrl', 'APIBASEURL', 'apibaseurl']) {
				const res = await create({
					extraCredentialFields: [{ key, label: 'Endpoint', secret: false, required: true }],
				});
				expect(res.status).toBe(400);
				expect(res.body.error.details.issues).toEqual([
					{ path: 'extraCredentialFields', message: 'apiBaseUrl is reserved for the approved payment endpoint' },
				]);
			}

			expect(await Gateway.countDocuments({ code: { $ne: 'razorpay' } })).toBe(0);
			expect(GatewayFactory.listCodes()).toEqual(['razorpay']);
			expect(await ActivityLog.countDocuments({ action: 'gateway.created' })).toBe(0);
		});

		it('409 GATEWAY_ALREADY_EXISTS for an existing row and for the code of a registered client', async () => {
			expect((await create()).status).toBe(201);
			const again = await create({ name: 'Another name' });
			expect(again.status).toBe(409);
			expect(again.body.error.code).toBe('GATEWAY_ALREADY_EXISTS');
			expect((await Gateway.findOne({ code: CODE }).lean()).name).toBe('Acme Pay');

			// A row without a client (its process has not registered it yet) is still taken.
			await Gateway.create({ code: 'orphan_row', name: 'Orphan' });
			const orphan = await create({ code: 'orphan_row' });
			expect(orphan.status).toBe(409);
			expect(orphan.body.error.code).toBe('GATEWAY_ALREADY_EXISTS');
			expect(GatewayFactory.has('orphan_row')).toBe(false);

			// A code-backed client is never shadowed: with its row ...
			const razorpay = await create({ code: 'razorpay' });
			expect(razorpay.status).toBe(409);
			expect(razorpay.body.error.code).toBe('GATEWAY_ALREADY_EXISTS');
			// ... and without one.
			await Gateway.deleteOne({ code: 'razorpay' });
			const noRow = await create({ code: 'RAZORPAY' });
			expect(noRow.status).toBe(409);
			expect(noRow.body.error.code).toBe('GATEWAY_ALREADY_EXISTS');
			expect(await Gateway.countDocuments({ code: 'razorpay' })).toBe(0);
			expect(GatewayFactory.getClient('razorpay')).not.toBeInstanceOf(CredentialsOnlyClient);

			expect(await ActivityLog.countDocuments({ action: 'gateway.created' })).toBe(1);
		});

		it('two simultaneous creations of one code: one 201, one 409, one row', async () => {
			const results = await Promise.all([create(), create()]);
			expect(results.map((res) => res.status).sort()).toEqual([201, 409]);
			expect(results.find((res) => res.status === 409).body.error.code).toBe('GATEWAY_ALREADY_EXISTS');
			expect(await Gateway.countDocuments({ code: CODE })).toBe(1);
			expect(await ActivityLog.countDocuments({ action: 'gateway.created' })).toBe(1);
		});

		it('PATCH keeps working on the row; credentialsOnly cannot be patched', async () => {
			expect((await create()).status).toBe(201);
			const url = `/core/gateways/${CODE}`;
			const patched = await asUser(superAdmin)
				.patch(url)
				.send({
					name: 'Acme Payments',
					description: 'Renamed',
					enabled: true,
					extraCredentialFields: [...FIELDS, { key: 'region', label: 'Region', secret: false, required: false }],
				});
			expect(patched.status).toBe(200);
			expect(patched.body.data).toMatchObject({ name: 'Acme Payments', enabled: true, credentialsOnly: true });
			expect(patched.body.data.extraCredentialFields.map((field) => field.key)).toContain('region');

			const flag = await asUser(superAdmin).patch(url).send({ credentialsOnly: false });
			expect(flag.status).toBe(400);
			const endpoint = await asUser(superAdmin)
				.patch(url)
				.send({ extraCredentialFields: [{ key: 'apiBaseUrl', label: 'Endpoint', secret: false, required: true }] });
			expect(endpoint.status).toBe(400);
			expect((await Gateway.findOne({ code: CODE }).lean()).credentialsOnly).toBe(true);

			// Enabled or not, it is still not configured.
			expect(GatewayFactory.isConfigured(CODE)).toBe(false);
			expect((await asUser(admin).get(url)).body.data.configuration).toEqual({
				configured: false,
				status: 'credentials only',
			});
		});
	});

	describe('merchant entries (PUT /core/merchants/:id/acquirers)', () => {
		let verifySpy;

		beforeEach(async () => {
			await create().expect(201);
			verifySpy = jest.spyOn(GatewayFactory.getClient(CODE), 'verifyCredentials');
		});

		it('stores the values with the secrets sealed, unverified, and never asks the acquirer', async () => {
			expect(PEM).toHaveLength(4096);
			expect(PEM.split('\n').length).toBeGreaterThan(10);

			const res = await asUser(admin)
				.put(acquirersPath(team.merchant._id))
				.send({ acquirers: [acmeEntry()] });
			expect(res.status).toBe(200);
			expect(res.body.data.acquirers).toHaveLength(1);
			expect(res.body.data.acquirers[0]).toMatchObject({
				gatewayCode: CODE,
				title: 'Acme primary',
				priority: 5,
				active: true,
				verifiedAt: null,
				webhookUrl: null,
				credentials: { terminalId: 'T-000123' },
			});
			expect([...res.body.data.acquirers[0].secretsStored].sort()).toEqual(['apiSecret', 'privateKey']);
			for (const text of [res.text, (await asUser(admin).get(acquirersPath(team.merchant._id))).text]) {
				expect(text).not.toContain(API_SECRET);
				expect(text).not.toContain('BEGIN PRIVATE KEY');
			}
			expect(verifySpy).not.toHaveBeenCalled();

			// Stored: sealed, intact (every line break of the 4096-character value), never verified.
			const { record, secrets } = await storedEntry();
			expect(record.verifiedAt).toBeNull();
			expect(record.status).toBe('ACTIVE');
			expect(record.publicValues).toEqual({ terminalId: 'T-000123' });
			expect(secrets).toEqual({ apiSecret: API_SECRET, privateKey: PEM });
			const raw = JSON.stringify(record);
			expect(raw).not.toContain(API_SECRET);
			expect(raw).not.toContain('BEGIN PRIVATE KEY');

			const activity = JSON.stringify(await ActivityLog.find().lean());
			expect(activity).toContain('merchant.acquirers_updated');
			expect(activity).not.toContain(API_SECRET);
			expect(activity).not.toContain('BEGIN PRIVATE KEY');
		});

		it('an unchanged PUT writes nothing and still verifies nothing; a changed secret is stored unverified', async () => {
			const url = acquirersPath(team.merchant._id);
			await asUser(admin)
				.put(url)
				.send({ acquirers: [acmeEntry()] })
				.expect(200);
			const first = await storedEntry();
			const activityCount = await ActivityLog.countDocuments({ action: 'merchant.acquirers_updated' });

			// Secrets left blank (as the panel does) and resent in full: neither is a change.
			for (const credentials of [{ terminalId: 'T-000123' }, acmeEntry().credentials]) {
				const res = await asUser(admin)
					.put(url)
					.send({ acquirers: [acmeEntry({ credentials })] });
				expect(res.status).toBe(200);
				expect(res.body.message).toBe('Acquirers saved (nothing changed)');
				expect(res.body.data.acquirers[0].verifiedAt).toBeNull();
			}
			const second = await storedEntry();
			expect(second.record.updatedAt).toEqual(first.record.updatedAt);
			expect(second.record.secret).toEqual(first.record.secret);
			expect(await ActivityLog.countDocuments({ action: 'merchant.acquirers_updated' })).toBe(activityCount);

			const rotated = await asUser(admin)
				.put(url)
				.send({ acquirers: [acmeEntry({ credentials: { terminalId: 'T-000123', apiSecret: `${API_SECRET}_v2` } })] });
			expect(rotated.status).toBe(200);
			expect(rotated.body.data.acquirers[0].verifiedAt).toBeNull();
			const third = await storedEntry();
			expect(third.secrets).toEqual({ apiSecret: `${API_SECRET}_v2`, privateKey: PEM });
			expect(third.record.verifiedAt).toBeNull();
			expect(verifySpy).not.toHaveBeenCalled();
		});

		it('refuses a value of 4097 characters, an unknown field and a missing required field', async () => {
			const url = acquirersPath(team.merchant._id);
			const tooLong = await asUser(admin)
				.put(url)
				.send({ acquirers: [acmeEntry({ credentials: { ...acmeEntry().credentials, privateKey: pemOf(4097) } })] });
			expect(tooLong.status).toBe(400);
			expect(tooLong.body.error.code).toBe('VALIDATION_ERROR');
			expect(tooLong.text).not.toContain('BEGIN PRIVATE KEY');

			const unknown = await asUser(admin)
				.put(url)
				.send({ acquirers: [acmeEntry({ credentials: { ...acmeEntry().credentials, other: 'x' } })] });
			expect(unknown.status).toBe(400);
			expect(unknown.body.error.details.issues[0].path).toBe('acquirers.0.credentials.other');

			const missing = await asUser(admin)
				.put(url)
				.send({ acquirers: [acmeEntry({ credentials: { terminalId: 'T-000123' } })] });
			expect(missing.status).toBe(400);
			expect(missing.body.error.details.issues[0].path).toBe('acquirers.0.credentials.apiSecret');

			expect(await storedEntry()).toBeNull();
			expect(verifySpy).not.toHaveBeenCalled();
		});

		it('saved next to a Razorpay entry: Razorpay is verified with its own client, the other is not', async () => {
			const res = await asUser(admin)
				.put(acquirersPath(team.merchant._id))
				.send({
					acquirers: [
						{ title: 'Razorpay', gatewayCode: 'razorpay', priority: 1, credentials: { ...mock.credentials } },
						acmeEntry(),
					],
				});
			expect(res.status).toBe(200);
			const byCode = Object.fromEntries(res.body.data.acquirers.map((entry) => [entry.gatewayCode, entry]));
			expect(byCode.razorpay.verifiedAt).toEqual(expect.any(String));
			expect(byCode[CODE].verifiedAt).toBeNull();
			expect(mock.calls.length).toBeGreaterThan(0);
			expect(verifySpy).not.toHaveBeenCalled();
		});

		it('no log line carries a secret (the real Winston sink, every level)', async () => {
			const directory = fs.mkdtempSync(nodePath.join(os.tmpdir(), 'payflow-log-test-'));
			const sink = new WinstonLogger({ directory, fileName: 'test', level: 'debug' });
			sink.winstonLogger.clear();
			const lines = [];
			const memory = new Writable({
				write(chunk, _encoding, callback) {
					lines.push(chunk.toString('utf8'));
					callback();
				},
			});
			sink.winstonLogger.add(new transports.Stream({ stream: memory, level: 'debug' }));
			AppLogger.loggers.push(sink);
			try {
				await asUser(admin)
					.put(acquirersPath(team.merchant._id))
					.send({ acquirers: [acmeEntry()] })
					.expect(200);
				await asUser(admin)
					.put(acquirersPath(team.merchant._id))
					.send({ acquirers: [acmeEntry({ credentials: { terminalId: 'T-000123', privateKey: pemOf(4097) } })] })
					.expect(400);
				await asUser(admin).get(acquirersPath(team.merchant._id)).expect(200);
				await new Promise((resolve) => setImmediate(resolve));
			} finally {
				AppLogger.loggers.splice(AppLogger.loggers.indexOf(sink), 1);
				sink.close();
				fs.rmSync(directory, { recursive: true, force: true });
			}
			expect(lines.length).toBeGreaterThan(0);
			const text = lines.join('');
			expect(text).toContain('/acquirers');
			expect(text).not.toContain(API_SECRET);
			expect(text).not.toContain('BEGIN PRIVATE KEY');
		});
	});

	describe('never used for a payment', () => {
		beforeEach(async () => {
			await create().expect(201);
			// Everything an admin could do to make it look routable: enabled, first priority, methods,
			// currencies and fees on the row, and an ACTIVE entry of the merchant.
			await asUser(superAdmin)
				.patch(`/core/gateways/${CODE}`)
				.send({
					enabled: true,
					priority: 1,
					supportedMethods: ['card', 'upi'],
					supportedCurrencies: ['INR'],
					fees: { card: { percentBps: 10, fixed: 0 }, upi: { percentBps: 10, fixed: 0 } },
				})
				.expect(200);
			await asUser(admin)
				.put(acquirersPath(team.merchant._id))
				.send({ acquirers: [acmeEntry({ priority: 1 })] })
				.expect(200);
			await createAcquirer(team.merchant._id, 'razorpay', { priority: 2 });
		});

		it('a payment is created on Razorpay; the decision rejects the acquirer as GATEWAY_NOT_CONFIGURED', async () => {
			const client = GatewayFactory.getClient(CODE);
			const authorizeSpy = jest.spyOn(client, 'authorize');

			const res = await merchant().post('/api/v1/payments').send({ amount: 300000, currency: 'INR', method: 'card' });
			expect(res.status).toBe(200);
			expect(res.body.data).toMatchObject({ status: 'PENDING', gatewayCode: 'razorpay' });
			expect(res.body.data.routing.rejected).toEqual([
				expect.objectContaining({ gatewayCode: CODE, reason: 'GATEWAY_NOT_CONFIGURED' }),
			]);
			expect(mock.ownerOf(res.body.data.gatewayRef)).toBe(mock.credentials.keyId);
			expect(await PaymentAttempt.distinct('gatewayCode')).toEqual(['razorpay']);
			expect(authorizeSpy).not.toHaveBeenCalled();
		});

		it('still rejected when the merchant entry is forced to look verified (the factory guard alone)', async () => {
			await MerchantGatewayCredential.collection.updateOne(
				{ merchantId: team.merchant._id, gatewayCode: CODE },
				{ $set: { verifiedAt: new Date() } }
			);
			const decision = await routingService.rankGateways(
				{ merchantId: team.merchant._id, amount: 300000, currency: 'INR', method: 'card', dryRun: true },
				ctx
			);
			expect(decision.data.candidates.map((entry) => entry.gatewayCode)).toEqual(['razorpay']);
			expect(decision.data.rejected).toEqual([
				{ gatewayCode: CODE, reason: 'GATEWAY_NOT_CONFIGURED', detail: 'Not usable: credentials only' },
			]);
		});

		it('with no other acquirer the payment fails without an attempt (nothing is sent anywhere)', async () => {
			await MerchantGatewayCredential.deleteOne({ merchantId: team.merchant._id, gatewayCode: 'razorpay' });
			const res = await merchant().post('/api/v1/payments').send({ amount: 300000, currency: 'INR', method: 'upi' });
			expect(res.status).toBe(200);
			expect(res.body.data).toMatchObject({ status: 'FAILED', failure: { code: 'NO_GATEWAY_AVAILABLE' } });
			expect(res.body.data.routing.rejected.map((entry) => [entry.gatewayCode, entry.reason]).sort()).toEqual([
				[CODE, 'GATEWAY_NOT_CONFIGURED'],
				['razorpay', 'NO_MERCHANT_ACQUIRER'],
			]);
			expect(await PaymentAttempt.countDocuments()).toBe(0);
			expect(mock.calls).toHaveLength(0);
		});

		it('the health job and the manual health check do not probe it and never mark it DOWN', async () => {
			// Even a merchant entry that looks verified gives the probe nothing to use.
			await MerchantGatewayCredential.collection.updateOne(
				{ merchantId: team.merchant._id, gatewayCode: CODE },
				{ $set: { verifiedAt: new Date() } }
			);
			const healthSpy = jest.spyOn(GatewayFactory.getClient(CODE), 'healthCheck');
			expect(GatewayFactory.listCodes()).toContain(CODE);
			expect(GatewayFactory.isConfigured(CODE)).toBe(false);
			expect(GatewayFactory.listConfiguredCodes()).toEqual(['razorpay']);

			for (let round = 0; round < 3; round++) {
				const job = await service.runHealthChecks(ctx);
				expect(job.data.notConfigured).toContain(CODE);
				expect(job.data.results.map((entry) => entry.gatewayCode)).not.toContain(CODE);

				const manual = await asUser(superAdmin).post(`/core/gateways/${CODE}/health-check`);
				expect(manual.status).toBe(200);
				expect(manual.body.data.probe).toMatchObject({ healthy: false, error: 'no merchant credentials' });
				expect(manual.body.data.gateway.health).toMatchObject({ status: 'UP', consecutiveFailures: 0 });
			}
			expect(healthSpy).not.toHaveBeenCalled();
			const row = await Gateway.findOne({ code: CODE }).lean();
			expect(row.health).toMatchObject({ status: 'UP', consecutiveFailures: 0, lastCheckedAt: null, lastDownAt: null });
			expect(row.circuit.state).toBe('CLOSED');
			expect(await GatewayDowntime.countDocuments({ gatewayCode: CODE })).toBe(0);

			const health = await api().get('/health');
			expect(health.status).toBe(200);
			expect(health.body.data.checks.gateways.configured).toEqual(['razorpay']);
			expect(health.body.data.checks.gateways[CODE]).toEqual({ configured: false, status: 'credentials only' });
		});
	});

	describe('in a process that has not registered the client yet (created by another process)', () => {
		beforeEach(async () => {
			await create().expect(201);
			await asUser(superAdmin).patch(`/core/gateways/${CODE}`).send({ enabled: true }).expect(200);
			// The registry is per process: this is what every other API process sees until its next boot.
			GatewayFactory.unregister(CODE);
			if (GatewayFactory.has(CODE)) throw new Error(`the ${CODE} client is still registered`);
		});

		it('the manual health check and the health job never count the missing client as a failed probe', async () => {
			for (let round = 0; round < 3; round++) {
				const manual = await asUser(superAdmin).post(`/core/gateways/${CODE}/health-check`);
				expect(manual.status).toBe(200);
				expect(manual.body.message).toBe('Gateway not probed: no platform keys and no merchant credentials');
				expect(manual.body.data.probe).toMatchObject({ healthy: false, error: 'no merchant credentials' });
				expect(manual.body.data.gateway.health).toMatchObject({ status: 'UP', consecutiveFailures: 0 });

				const job = await service.runHealthChecks(ctx);
				expect(job.data.notConfigured).toContain(CODE);
				expect(job.data.results.map((entry) => entry.gatewayCode)).not.toContain(CODE);
			}
			const row = await Gateway.findOne({ code: CODE }).lean();
			expect(row.health).toMatchObject({ status: 'UP', consecutiveFailures: 0, lastCheckedAt: null, lastDownAt: null });
			expect(await GatewayDowntime.countDocuments({ gatewayCode: CODE })).toBe(0);
			expect(GatewayFactory.has(CODE)).toBe(false);
		});

		it('the row is listed as "no client registered" and stays out of /health', async () => {
			const one = await asUser(admin).get(`/core/gateways/${CODE}`);
			expect(one.body.data).toMatchObject({
				credentialsOnly: true,
				configuration: { configured: false, status: 'no client registered' },
			});
			const health = await api().get('/health');
			expect(health.body.data.checks.gateways.registered).toEqual(['razorpay']);
			expect(health.body.data.checks.gateways[CODE]).toBeUndefined();
		});
	});

	describe('registerCredentialsOnlyGateways() (boot)', () => {
		class CodeBackedClient extends IGatewayClient {
			get code() {
				return 'backed_pay';
			}
		}

		it('registers the stored credentials-only rows, ignores ordinary rows and keeps code-backed clients', async () => {
			expect((await create()).status).toBe(201);
			expect((await create({ code: 'zeta_pay', name: 'Zeta Pay' })).status).toBe(201);
			// A credentials-only row for which an integration was written since.
			await Gateway.create({ code: 'backed_pay', name: 'Backed Pay', credentialsOnly: true, enabled: false });
			// An ordinary row without a client (an integration removed from the code).
			await Gateway.create({ code: 'plain_row', name: 'Plain row' });

			// A new process: only what the code registers.
			GatewayFactory.clear();
			registerGateways();
			const backed = new CodeBackedClient();
			GatewayFactory.register('backed_pay', backed);
			expect(GatewayFactory.listCodes().sort()).toEqual(['backed_pay', 'razorpay']);
			const razorpay = GatewayFactory.getClient('razorpay');

			expect(await registerCredentialsOnlyGateways()).toEqual([CODE, 'zeta_pay']);
			expect(GatewayFactory.listCodes().sort()).toEqual([CODE, 'backed_pay', 'razorpay', 'zeta_pay']);
			expect(GatewayFactory.getClient(CODE)).toBeInstanceOf(CredentialsOnlyClient);
			expect(GatewayFactory.getClient('zeta_pay').code).toBe('zeta_pay');
			expect(GatewayFactory.getClient('backed_pay')).toBe(backed);
			expect(GatewayFactory.getClient('razorpay')).toBe(razorpay);
			expect(GatewayFactory.has('plain_row')).toBe(false);
			expect(GatewayFactory.listConfiguredCodes().sort()).toEqual(['backed_pay', 'razorpay']);

			// Idempotent: nothing left to register, nothing replaced.
			const acme = GatewayFactory.getClient(CODE);
			expect(await registerCredentialsOnlyGateways()).toEqual([]);
			expect(GatewayFactory.getClient(CODE)).toBe(acme);

			// The panel works again for the acquirer after the "restart".
			const one = await asUser(admin).get(`/core/gateways/${CODE}`);
			expect(one.body.data.configuration).toEqual({ configured: false, status: 'credentials only' });
		});

		it('registers nothing when no credentials-only row exists', async () => {
			await Gateway.create({ code: 'plain_row', name: 'Plain row' });
			expect(await registerCredentialsOnlyGateways()).toEqual([]);
			expect(GatewayFactory.listCodes()).toEqual(['razorpay']);
		});
	});
});
