const fs = require('fs');
const os = require('os');
const nodePath = require('path');
const { Writable } = require('stream');

const mongoose = require('mongoose');
const { transports } = require('winston');

const acquirers = require('./acquirers.js');
const { registerRazorpayMock, MOCK_CREDENTIALS } = require('../../../tests/fixtures/razorpayMock');
const { registerSimulatedGateways } = require('../../../tests/fixtures/simulatedGateway');
const {
	useTestDb,
	clearTestDb,
	createAdmin,
	createSuperAdmin,
	createMerchantWithTeam,
	createAcquirer,
	createPayment,
	createRazorpayGateway,
	RAZORPAY_TEST_FIELDS,
	asUser,
	restoreGateways,
} = require('../../../tests/helpers');
const config = require('../../config.js');
const credentialDBO = require('../../database/dbo/merchantGatewayCredentialDBO.js');
const ActivityLog = require('../../database/models/activityLog.js');
const Job = require('../../database/models/job.js');
const MerchantGatewayCredential = require('../../database/models/merchantGatewayCredential.js');
const MerchantSettings = require('../../database/models/merchantSettings.js');
const PaymentAttempt = require('../../database/models/paymentAttempt.js');
const Refund = require('../../database/models/refund.js');
const AppLogger = require('../../shared/loggers/AppLogger.js');
const WinstonLogger = require('../../shared/loggers/WinstonLogger.js');
const { queue } = require('../../shared/queue/index.js');
const { systemContext } = require('../../shared/utils/context.js');
const { credentialAad, open, seal } = require('../../shared/utils/secretBox.js');
const { ActivityActions } = require('../../types/activityActions.js');
const { JobNames } = require('../../types/jobNames.js');
const { resolveMerchantClient, accountFingerprint } = require('../payment/gateways/merchantClients.js');
const RazorpayClient = require('../payment/gateways/razorpay');

const VALID = Object.freeze({ ...MOCK_CREDENTIALS });
// Secret values the mock does not know: Razorpay answers 401.
const UNKNOWN = Object.freeze({
	keyId: 'rzp_test_SomebodyElse01',
	keySecret: 'unknown_key_secret_value_0001',
});
const ALL_SECRETS = [VALID.keySecret, UNKNOWN.keySecret];

test('verification and merchant clients use only approved Razorpay endpoints', async () => {
	const apiBaseUrl = 'https://approved.invalid/v1';
	const previous = config.razorpay.allowedBaseUrls;
	try {
		config.razorpay.allowedBaseUrls = [apiBaseUrl + '/', 'http://invalid.example'];
		const fetchImpl = jest.fn(async () => new Response('{"items":[]}', { status: 200 }));
		const client = new RazorpayClient({ fetchImpl });
		const values = { ...VALID, apiBaseUrl };
		await client.verifyCredentials('verification', values);
		expect(fetchImpl.mock.calls[0][0]).toBe(apiBaseUrl + '/payments?count=1');
		expect(client.withCredentials(values).settings.apiBaseUrl).toBe(apiBaseUrl);
		expect(client.withCredentials({ ...values, apiBaseUrl: 'http://invalid.example' })).toBeNull();
	} finally {
		config.razorpay.allowedBaseUrls = previous;
	}
});

const path = (merchantId) => `/core/merchants/${merchantId}/acquirers`;
const hint = (secret) => `•••• ${secret.slice(-4)}`;
const razorpayEntry = (overrides = {}) => ({
	title: 'Razorpay primary',
	gatewayCode: 'razorpay',
	priority: 1,
	credentials: { ...VALID },
	...overrides,
});

/** Fails when any plain secret value of this file appears in `text`. */
function expectNoSecret(text) {
	for (const secret of ALL_SECRETS) expect(text).not.toContain(secret);
}

/** Test-only: what an entry stores, opened the way the merchant client resolver opens it. */
async function storedCredentials(merchantId, gatewayCode) {
	const record = await MerchantGatewayCredential.collection.findOne({ merchantId, gatewayCode });
	if (!record) return null;
	let secrets;
	try {
		secrets = open(record.secret, credentialAad(merchantId, record.gatewayCode));
	} catch {
		throw new Error('credentials could not be decrypted');
	}
	return { publicValues: { ...(record.publicValues ?? {}) }, secrets, updatedAt: record.updatedAt };
}

describe('merchant acquirers (staff API)', () => {
	useTestDb();
	let admin;
	let superAdmin;
	let team;
	let mock;

	beforeEach(async () => {
		await clearTestDb();
		({ mock } = registerRazorpayMock());
		registerSimulatedGateways();
		await createRazorpayGateway({ extraCredentialFields: RAZORPAY_TEST_FIELDS });
		[admin, superAdmin, team] = await Promise.all([
			createAdmin(),
			createSuperAdmin(),
			createMerchantWithTeam({ acquirers: [] }),
		]);
	});

	afterEach(() => {
		jest.restoreAllMocks();
		restoreGateways();
	});

	it('removes retired credentials on startup and preserves the merchant API keys and custom fields', async () => {
		const merchantId = team.merchant._id;
		await createAcquirer(merchantId, 'razorpay');
		const secrets = { keySecret: VALID.keySecret, clientToken: 'custom', webhookSecret: 'retired' };
		await MerchantGatewayCredential.collection.updateOne(
			{ merchantId, gatewayCode: 'razorpay' },
			{ $set: { secret: seal(secrets, credentialAad(merchantId, 'razorpay')), 'hints.webhookSecret': null } }
		);
		await acquirers.migrateAcquirerEntries();
		await acquirers.migrateAcquirerEntries();
		const stored = await storedCredentials(merchantId, 'razorpay');
		expect(stored.publicValues).toEqual({ keyId: VALID.keyId });
		expect(stored.secrets).toEqual({ keySecret: VALID.keySecret, clientToken: 'custom' });
		const record = await MerchantGatewayCredential.collection.findOne({ merchantId, gatewayCode: 'razorpay' });
		expect(record.hints).not.toHaveProperty('webhookSecret');
		expect(record.status).toBe('ACTIVE');
	});

	it('verifies the MID and Password form, encrypts the password and uses the same account at checkout', async () => {
		const url = '/core/gateways/razorpay';
		const definitions = [
			{ key: 'mid', label: 'MID', secret: false, required: true },
			{ key: 'password', label: 'Password', secret: true, required: true },
			{ key: 'statusUrl', label: 'Status_URL', secret: false, required: true },
			{ key: 'paymentUrl', label: 'Payment_URL', secret: false, required: true },
			{ key: 'captureUrl', label: 'Capture_URL', secret: false, required: true },
		];
		const configure = (fields) => asUser(superAdmin).patch(url).send({ extraCredentialFields: fields });
		await configure(definitions.map((field) => ({ ...field, secret: false }))).expect(400);
		await configure(definitions).expect(200);

		const credentials = {
			mid: VALID.keyId,
			password: VALID.keySecret,
			statusUrl: 'https://example.test/orders',
			paymentUrl: 'https://example.test/checkout',
			captureUrl: 'https://example.test/payments',
		};
		const save = (values) =>
			asUser(admin)
				.put(path(team.merchant._id))
				.send({ acquirers: [razorpayEntry({ credentials: values })] });
		const invalid = await save({ ...credentials, mid: 'invalid' }).expect(400);
		expect(invalid.body.error.details.issues[0].path).toBe('acquirers.0.credentials.mid');
		await save({ ...credentials, password: UNKNOWN.keySecret }).expect(422);
		const saved = await save(credentials).expect(200);
		expect(saved.body.data.acquirers[0].secretsStored).toEqual(['password']);
		expect(saved.body.data.acquirers[0].credentials).not.toHaveProperty('password');
		expectNoSecret(JSON.stringify(saved.body));
		await save({ ...credentials, password: '' }).expect(200);
		expect(mock.callsTo('GET', '/payments')).toHaveLength(2);
		const stored = await storedCredentials(team.merchant._id, 'razorpay');
		expect(stored.publicValues).not.toHaveProperty('password');
		expect(stored.secrets).toEqual({ password: VALID.keySecret });
		const resolved = await resolveMerchantClient('razorpay', team.merchant._id);
		expect(resolved.ok).toBe(true);
		expect(resolved.client.checkoutOptions.keyId).toBe(VALID.keyId);
		expect(resolved.client.settings.apiBaseUrl).toBe(config.razorpay.apiBaseUrl);
		expect(resolved.account.fingerprint).toBe(accountFingerprint('razorpay', { keyId: VALID.keyId }));
	});

	it('starts empty and keeps stored credentials until their fields are configured', async () => {
		const url = '/core/gateways/razorpay';
		await asUser(superAdmin).patch(url).send({ extraCredentialFields: [] }).expect(200);
		const save = () =>
			asUser(admin)
				.put(path(team.merchant._id))
				.send({ acquirers: [razorpayEntry({ credentials: {} })] });
		await save().expect(400);
		expect(mock.calls).toHaveLength(0);
		await createAcquirer(team.merchant._id, 'razorpay');
		const saved = await save().expect(200);
		expect(saved.body.data.acquirers[0].credentials).toEqual({});
		expect(saved.body.data.acquirers[0].hints).toEqual({});
		expect((await storedCredentials(team.merchant._id, 'razorpay')).secrets.keySecret).toBe(VALID.keySecret);
		await asUser(superAdmin).patch(url).send({ extraCredentialFields: RAZORPAY_TEST_FIELDS }).expect(200);
		const result = await asUser(admin).get(path(team.merchant._id)).expect(200);
		expect(result.body.data.acquirers[0].credentials).toEqual({ keyId: VALID.keyId });
		expect(result.body.data.acquirers[0].secretsStored).toEqual(['keySecret']);
		expectNoSecret(JSON.stringify(result.body));
	});

	it('configures merchant fields per gateway, protects secrets and checks allowed API roots', async () => {
		const url = '/core/gateways/razorpay';
		const fields = [
			{ key: 'apiBaseUrl', label: 'Payment endpoint', required: true, secret: false },
			{ key: 'clientToken', label: 'Client token', required: true, secret: true },
			{ key: 'baseUrl', label: 'Base URL', required: false, secret: false },
		];
		const patch = (definitions) =>
			asUser(superAdmin)
				.patch(url)
				.send({ extraCredentialFields: [...RAZORPAY_TEST_FIELDS, ...definitions] });
		expect((await asUser(admin).patch(url).send({ extraCredentialFields: fields })).status).toBe(403);
		for (const key of ['keyId', 'KeySecret', 'webhookSecret', 'constructor', 'bad.key', '__proto__', 'prototype']) {
			expect((await patch([{ ...fields[2], key }])).status).toBe(400);
		}
		expect((await patch([fields[1], fields[1]])).status).toBe(400);
		expect((await patch(fields)).status).toBe(200);
		const info = await asUser(admin).get('/core/gateways/integrations');
		const merged = info.body.data.find((g) => g.code === 'razorpay').credentialFields;
		expect(merged.map((f) => f.key)).toEqual(['keyId', 'keySecret', 'apiBaseUrl', 'clientToken', 'baseUrl']);
		const apiBaseUrl = config.razorpay.apiBaseUrl;
		expect(merged[2].options).toContainEqual({ value: apiBaseUrl, label: apiBaseUrl });
		const save = (extras) =>
			asUser(admin)
				.put(path(team.merchant._id))
				.send({ acquirers: [razorpayEntry({ credentials: { ...VALID, ...extras } })] });
		const clientToken = 'custom_test_token_1234';
		expect((await save({ apiBaseUrl })).status).toBe(400);
		expect((await save({ apiBaseUrl: 'https://example.invalid/v1', clientToken })).status).toBe(400);
		expect(mock.calls).toHaveLength(0);
		expect(merged[4].label).toBe('Base URL');
		expect(merged[4].options).toBeUndefined();
		const baseUrl = 'https://merchant.invalid/custom';
		const saved = await save({ apiBaseUrl, clientToken, baseUrl });
		expect(saved.status).toBe(200);
		expect(saved.body.data.acquirers[0].credentials).toEqual({ keyId: VALID.keyId, apiBaseUrl, baseUrl });
		expect(saved.body.data.acquirers[0].secretsStored).toContain('clientToken');
		expect(JSON.stringify(saved.body)).not.toContain(clientToken);
		expect((await save({ apiBaseUrl, baseUrl })).status).toBe(200);
		expect((await storedCredentials(team.merchant._id, 'razorpay')).secrets.clientToken).toBe(clientToken);
		expect((await patch(fields.slice(0, 1))).status).toBe(400);
		expect((await patch(fields.map((field) => ({ ...field, secret: false })))).status).toBe(400);
		expect(JSON.stringify(await ActivityLog.find({}).lean())).not.toContain(clientToken);
	});
	describe('GET /core/merchants/:merchantId/acquirers', () => {
		it('a merchant without entries has an empty list and payments on', async () => {
			const res = await asUser(admin).get(path(team.merchant._id));
			expect(res.status).toBe(200);
			expect(res.body.data).toEqual({ paymentsEnabled: true, acquirers: [] });
		});

		it('merchant users get 403 for GET and PUT, even on their own merchant', async () => {
			const asMerchantUser = asUser(team.user);
			expect((await asMerchantUser.get(path(team.merchant._id))).status).toBe(403);
			expect((await asMerchantUser.put(path(team.merchant._id)).send({ acquirers: [razorpayEntry()] })).status).toBe(
				403
			);
			expect(mock.calls).toHaveLength(0);
		});

		it('an unknown merchant answers 404 MERCHANT_NOT_FOUND', async () => {
			const get = await asUser(admin).get(path('mer_doesnotexist0000000001'));
			expect(get.status).toBe(404);
			expect(get.body.error.code).toBe('MERCHANT_NOT_FOUND');
			const put = await asUser(admin)
				.put(path('mer_doesnotexist0000000001'))
				.send({ acquirers: [razorpayEntry()] });
			expect(put.status).toBe(404);
			expect(mock.calls).toHaveLength(0);
		});
	});

	describe('PUT /core/merchants/:merchantId/acquirers', () => {
		it('saves verified entries: public values in plain text, secrets as hints only, sorted by priority', async () => {
			const before = Date.now();
			const res = await asUser(admin)
				.put(path(team.merchant._id))
				.send({
					paymentsEnabled: true,
					acquirers: [
						razorpayEntry({ priority: 5, allowRefund: false, sessionTimeout: 15 }),
						{ title: 'Bravo backup', gatewayCode: 'sim_bravo', priority: 2, active: false },
					],
				});

			expect(res.status).toBe(200);
			expect(res.body.message).toBe('Acquirers saved');
			const [bravo, razorpay] = res.body.data.acquirers;
			expect(res.body.data.paymentsEnabled).toBe(true);
			expect(bravo).toMatchObject({
				title: 'Bravo backup',
				gatewayCode: 'sim_bravo',
				gatewayName: 'sim_bravo',
				priority: 2,
				active: false,
				allowRefund: true,
				sessionTimeout: 0,
				credentials: {},
				hints: {},
				secretsStored: [],
				webhookUrl: `${config.publicBaseUrl}/webhooks/gateways/sim_bravo/${team.merchant._id}`,
			});
			expect(bravo.verifiedAt).toEqual(expect.any(String)); // nothing to verify
			expect(razorpay).toEqual({
				title: 'Razorpay primary',
				gatewayCode: 'razorpay',
				gatewayName: 'Razorpay',
				priority: 5,
				active: true,
				allowRefund: false,
				sessionTimeout: 15,
				credentials: { keyId: VALID.keyId },
				hints: { keySecret: hint(VALID.keySecret) },
				secretsStored: ['keySecret'],
				verifiedAt: expect.any(String),
				updatedAt: expect.any(String),
				webhookUrl: null,
			});
			expect(new Date(razorpay.verifiedAt).getTime()).toBeGreaterThanOrEqual(before - 1000);
			expectNoSecret(JSON.stringify(res.body));

			// One authenticated read with the merchant's keys.
			expect(mock.callsTo('GET', '/payments')).toEqual([
				expect.objectContaining({ query: { count: '1' }, keyId: VALID.keyId }),
			]);
			const list = await asUser(superAdmin).get(path(team.merchant._id));
			expect(list.body.data).toEqual(res.body.data);
			expectNoSecret(JSON.stringify(list.body));
		});

		it('refuses malformed lists with issue paths; no acquirer call, nothing stored', async () => {
			const cases = [
				[{ acquirers: [razorpayEntry(), razorpayEntry({ title: 'Again', priority: 2 })] }, 'acquirers.1.gatewayCode'],
				[
					{ acquirers: [razorpayEntry(), { title: 'Bravo', gatewayCode: 'sim_bravo', priority: 1 }] },
					'acquirers.1.priority',
				],
				[{ acquirers: [razorpayEntry({ gatewayCode: 'nopay' })] }, 'acquirers.0.gatewayCode'],
				[{ acquirers: [razorpayEntry({ priority: 0 })] }, 'acquirers.0.priority'],
				[{ acquirers: [razorpayEntry({ priority: 1000 })] }, 'acquirers.0.priority'],
				[{ acquirers: [razorpayEntry({ priority: 1.5 })] }, 'acquirers.0.priority'],
				[{ acquirers: [razorpayEntry({ title: '' })] }, 'acquirers.0.title'],
				[{ acquirers: [razorpayEntry({ title: 'a{b}' })] }, 'acquirers.0.title'],
				[{ acquirers: [razorpayEntry({ title: 'x'.repeat(101) })] }, 'acquirers.0.title'],
				[{ acquirers: [razorpayEntry({ sessionTimeout: 1441 })] }, 'acquirers.0.sessionTimeout'],
				[{ acquirers: [razorpayEntry({ verify: false })] }, 'acquirers.0.verify'],
				[{ acquirers: [razorpayEntry()], skipVerification: true }, 'skipVerification'],
				[{ paymentsEnabled: 'yes', acquirers: [] }, 'paymentsEnabled'],
				[{}, 'acquirers'],
				[
					{ acquirers: [razorpayEntry({ credentials: { ...VALID, keyId: 'rzp_live_Abc123' } })] },
					'acquirers.0.credentials.keyId',
				],
				[
					{ acquirers: [razorpayEntry({ credentials: { ...VALID, keyId: 'pk_test_Abc123' } })] },
					'acquirers.0.credentials.keyId',
				],
				[
					{ acquirers: [razorpayEntry({ credentials: { ...VALID, merchantKey: 'x' } })] },
					'acquirers.0.credentials.merchantKey',
				],
				[
					{ acquirers: [razorpayEntry({ credentials: { ...VALID, webhookSecret: 'obsolete' } })] },
					'acquirers.0.credentials.webhookSecret',
				],
				[
					{ acquirers: [razorpayEntry({ credentials: { ...VALID, keySecret: '' } })] },
					'acquirers.0.credentials.keySecret',
				],
				[
					{ acquirers: [razorpayEntry({ credentials: { ...VALID, keySecret: 42 } })] },
					'acquirers.0.credentials.keySecret',
				],
			];
			for (const [body, issuePath] of cases) {
				const res = await asUser(admin).put(path(team.merchant._id)).send(body);
				expect({ issuePath, status: res.status }).toEqual({ issuePath, status: 400 });
				expect(res.body.error.code).toBe('VALIDATION_ERROR');
				expect(res.body.error.details.issues.map((issue) => issue.path)).toContain(issuePath);
				expectNoSecret(JSON.stringify(res.body));
			}
			expect(mock.calls).toHaveLength(0);
			expect(await MerchantGatewayCredential.countDocuments()).toBe(0);
		});

		it('keys the acquirer rejects (401): 422 GATEWAY_CREDENTIALS_REJECTED for that entry, nothing stored', async () => {
			const res = await asUser(admin)
				.put(path(team.merchant._id))
				.send({
					acquirers: [
						{ title: 'Bravo', gatewayCode: 'sim_bravo', priority: 1 },
						razorpayEntry({ priority: 2, credentials: { ...UNKNOWN } }),
					],
				});

			expect(res.status).toBe(422);
			expect(res.body.error.code).toBe('GATEWAY_CREDENTIALS_REJECTED');
			expect(res.body.error.details).toMatchObject({
				gatewayCode: 'razorpay',
				index: 1,
				issues: [{ path: 'acquirers.1.credentials', message: expect.any(String) }],
			});
			expect(mock.callsTo('GET', '/payments')).toEqual([expect.objectContaining({ keyId: UNKNOWN.keyId })]);
			expect(await MerchantGatewayCredential.countDocuments()).toBe(0);
			expect(await ActivityLog.countDocuments({ action: ActivityActions.MERCHANT_ACQUIRERS_UPDATED })).toBe(0);
			expectNoSecret(JSON.stringify(res.body));
		});

		it('an acquirer that cannot be reached: 503 GATEWAY_UNAVAILABLE, nothing stored', async () => {
			mock.failNext({ method: 'GET', path: '/payments' }, 'network');
			const down = await asUser(admin)
				.put(path(team.merchant._id))
				.send({ acquirers: [razorpayEntry()] });
			expect(down.status).toBe(503);
			expect(down.body.error.code).toBe('GATEWAY_UNAVAILABLE');

			mock.failNext({ method: 'GET', path: '/payments' }, 'timeout');
			const timeout = await asUser(admin)
				.put(path(team.merchant._id))
				.send({ acquirers: [razorpayEntry()] });
			expect(timeout.status).toBe(503);

			expect(await MerchantGatewayCredential.countDocuments()).toBe(0);
			expectNoSecret(JSON.stringify([down.body, timeout.body]));
		});

		it('a blank secret keeps the stored one; unchanged verified credentials are not verified again', async () => {
			await asUser(admin)
				.put(path(team.merchant._id))
				.send({ acquirers: [razorpayEntry()] })
				.expect(200);
			expect(mock.callsTo('GET', '/payments')).toHaveLength(1);

			// Only the title, priority, status and permission change: no acquirer call.
			const reordered = await asUser(admin)
				.put(path(team.merchant._id))
				.send({
					acquirers: [
						razorpayEntry({
							title: 'Renamed',
							priority: 9,
							active: false,
							allowRefund: false,
							credentials: { keyId: VALID.keyId, keySecret: '' },
						}),
					],
				});
			expect(reordered.status).toBe(200);
			expect(reordered.body.data.acquirers[0]).toMatchObject({
				title: 'Renamed',
				priority: 9,
				active: false,
				allowRefund: false,
				secretsStored: ['keySecret'],
			});
			expect(mock.callsTo('GET', '/payments')).toHaveLength(1);

			const rotated = await asUser(admin)
				.put(path(team.merchant._id))
				.send({ acquirers: [razorpayEntry({ credentials: { ...UNKNOWN } })] });
			expect(rotated.status).toBe(422);
			expect((await asUser(admin).get(path(team.merchant._id))).body.data.acquirers[0]).toMatchObject({
				active: false,
				credentials: { keyId: VALID.keyId },
				hints: { keySecret: hint(VALID.keySecret) },
			});
			expect((await storedCredentials(team.merchant._id, 'razorpay')).secrets).toEqual({ keySecret: VALID.keySecret });

			// The same list again changes nothing and writes nothing.
			const count = await ActivityLog.countDocuments({ action: ActivityActions.MERCHANT_ACQUIRERS_UPDATED });
			const same = await asUser(admin)
				.put(path(team.merchant._id))
				.send({
					acquirers: [
						razorpayEntry({
							title: 'Renamed',
							priority: 9,
							active: false,
							allowRefund: false,
							credentials: { keyId: VALID.keyId },
						}),
					],
				});
			expect(same.status).toBe(200);
			expect(mock.callsTo('GET', '/payments')).toHaveLength(2);
			expect(await ActivityLog.countDocuments({ action: ActivityActions.MERCHANT_ACQUIRERS_UPDATED })).toBe(count);
		});

		it('a stored entry that was never verified is verified on the next save', async () => {
			await createAcquirer(team.merchant._id, 'razorpay', { priority: 1, verifiedAt: null });
			const res = await asUser(admin)
				.put(path(team.merchant._id))
				.send({ acquirers: [razorpayEntry({ credentials: { keyId: VALID.keyId } })] });
			expect(res.status).toBe(200);
			expect(res.body.data.acquirers[0].verifiedAt).toEqual(expect.any(String));
			expect(mock.callsTo('GET', '/payments')).toHaveLength(1);
		});

		it('a save that waited while another one stored a new secret: 409, the new secret stays', async () => {
			const merchantId = team.merchant._id;
			await createAcquirer(merchantId, 'razorpay', {
				secrets: { keySecret: 'retired_key_secret_0001' },
				verifiedAt: null,
			});
			// While this request verifies the stored (old) secret, somebody else saves the new one.
			jest.spyOn(RazorpayClient.prototype, 'verifyCredentials').mockImplementationOnce(async () => {
				await createAcquirer(merchantId, 'razorpay');
				return { ok: true };
			});
			const res = await asUser(admin)
				.put(path(merchantId))
				.send({ acquirers: [razorpayEntry({ priority: 7, credentials: { keyId: VALID.keyId, keySecret: '' } })] });
			expect(res.status).toBe(409);
			expect(res.body.error.code).toBe('CONCURRENT_MODIFICATION');
			expect((await storedCredentials(merchantId, 'razorpay')).secrets.keySecret).toBe(VALID.keySecret);
			expect((await MerchantGatewayCredential.findOne({ merchantId }).lean()).priority).toBe(1);
			expect(await ActivityLog.countDocuments({ action: ActivityActions.MERCHANT_ACQUIRERS_UPDATED })).toBe(0);
		});

		it('two saves at the same moment: one wins, the other gets 409', async () => {
			const merchantId = team.merchant._id;
			await createAcquirer(merchantId, 'razorpay');
			const list = credentialDBO.listByMerchant;
			const waiting = [];
			// Both requests have read the list before either writes.
			jest.spyOn(credentialDBO, 'listByMerchant').mockImplementation(async (id, options = {}) => {
				const records = await list(id, options);
				if (options.withSecret && !options.session) {
					await new Promise((resolve) => {
						waiting.push(resolve);
						if (waiting.length === 2) waiting.forEach((release) => release());
					});
				}
				return records;
			});
			const save = (priority) =>
				asUser(admin)
					.put(path(merchantId))
					.send({ acquirers: [razorpayEntry({ priority })] });
			const results = await Promise.all([save(3), save(4)]);
			expect(results.map((res) => res.status).sort()).toEqual([200, 409]);
			expect(results.find((res) => res.status === 409).body.error.code).toBe('CONCURRENT_MODIFICATION');
		});

		describe('while payments or refunds use the account', () => {
			const OTHER = Object.freeze({ keyId: 'rzp_test_OtherAccount01', keySecret: 'other_account_key_secret_0001' });
			const account = (keyId = VALID.keyId) => ({
				credentialId: 'mgc_test',
				fingerprint: accountFingerprint('razorpay', { keyId }),
			});
			const openPayment = (status, overrides = {}) =>
				createPayment(team.merchant._id, {
					status,
					gatewayCode: 'razorpay',
					acquirerAccount: account(),
					...overrides,
				});
			const save = (acquirerList) => asUser(admin).put(path(team.merchant._id)).send({ acquirers: acquirerList });

			beforeEach(async () => {
				await createAcquirer(team.merchant._id, 'razorpay');
				({ mock } = registerRazorpayMock(
					{},
					{ accounts: [VALID, { ...VALID, keySecret: 'rotated_secret_0001' }, OTHER] }
				));
			});

			it('another key id or a removed entry: 409 ACQUIRER_ACCOUNT_IN_USE with the counts, nothing saved', async () => {
				await openPayment('CREATED');
				await openPayment('PENDING');
				await openPayment('AUTHORIZED');
				const captured = await openPayment('CAPTURED');
				await Refund.create({
					paymentId: captured._id,
					merchantId: team.merchant._id,
					amount: 100,
					currency: 'INR',
					gatewayCode: 'razorpay',
					gatewayRef: 'order_test',
					createdBy: { type: 'SYSTEM', id: 'test' },
					status: 'PENDING',
					acquirerAccount: account(),
				});
				for (const list of [[razorpayEntry({ credentials: { ...OTHER } })], []]) {
					const res = await save(list);
					expect(res.status).toBe(409);
					expect(res.body.error).toMatchObject({
						code: 'ACQUIRER_ACCOUNT_IN_USE',
						details: { gatewayCode: 'razorpay', openPayments: 3, pendingRefunds: 1, openCharges: 0 },
					});
					expect(res.body.message).toContain('open payments: 3, pending refunds: 1');
				}
				expect((await storedCredentials(team.merchant._id, 'razorpay')).publicValues).toEqual({ keyId: VALID.keyId });
				expect(await ActivityLog.countDocuments({ action: ActivityActions.MERCHANT_ACQUIRERS_UPDATED })).toBe(0);
			});

			describe('charges PayFlow still has to give back through the account', () => {
				const enqueue = async (name, payload, status) => {
					const { jobId } = await queue.enqueue(name, payload, { delayMs: 60000 });
					await Job.collection.updateOne({ _id: jobId }, { $set: { status } });
				};
				const timedOutAttempt = (payment, fields = {}) =>
					PaymentAttempt.create({
						paymentId: payment._id,
						merchantId: team.merchant._id,
						gatewayCode: 'razorpay',
						sequence: 1,
						amount: 1000,
						currency: 'INR',
						method: 'card',
						status: 'TIMEOUT',
						acquirerAccount: account(),
						...fields,
					});
				const expectBlocked = async (openCharges) => {
					for (const list of [[razorpayEntry({ credentials: { ...OTHER } })], []]) {
						const res = await save(list);
						expect(res.status).toBe(409);
						expect(res.body.error).toMatchObject({ code: 'ACQUIRER_ACCOUNT_IN_USE', details: { openCharges } });
					}
				};

				it.each(['QUEUED', 'ACTIVE', 'DEAD'])('a %s reversal of a late charge blocks', async (status) => {
					const payment = await openPayment('CANCELLED');
					await enqueue(JobNames.PAYMENT_REVERSE_LATE_CHARGE, { paymentId: payment._id }, status);
					await expectBlocked(1);
				});

				it('an unresolved attempt on an acquirer the payment moved away from blocks', async () => {
					const payment = await openPayment('CAPTURED', { gatewayCode: 'sim_bravo', acquirerAccount: null });
					const attempt = await timedOutAttempt(payment);
					await enqueue(JobNames.PAYMENT_RESOLVE_TIMEOUT, { paymentId: payment._id, attemptId: attempt._id }, 'QUEUED');
					await expectBlocked(1);
				});

				it('finished work, another account and the late-charge watch do not; the watch is reported', async () => {
					const reversed = await openPayment('CANCELLED');
					await enqueue(JobNames.PAYMENT_REVERSE_LATE_CHARGE, { paymentId: reversed._id }, 'COMPLETED');
					const elsewhere = await openPayment('FAILED', { acquirerAccount: account(OTHER.keyId) });
					await enqueue(JobNames.PAYMENT_REVERSE_LATE_CHARGE, { paymentId: elsewhere._id }, 'QUEUED');
					// The resolve job gave up: a block would never end.
					const attempt = await timedOutAttempt(reversed);
					await enqueue(JobNames.PAYMENT_RESOLVE_TIMEOUT, { paymentId: reversed._id, attemptId: attempt._id }, 'DEAD');
					const watched = await openPayment('CANCELLED');
					await enqueue(JobNames.PAYMENT_POLL_STATUS, { paymentId: watched._id, checkLateCharge: true }, 'QUEUED');

					await save([razorpayEntry({ credentials: { ...OTHER } })]).expect(200);
					const entry = await ActivityLog.findOne({ action: ActivityActions.MERCHANT_ACQUIRERS_UPDATED }).lean();
					expect(entry.metadata.closedPaymentsStillWatched).toBe(1);
				});
			});

			it('a new secret, other settings and switching off stay allowed', async () => {
				await openPayment('AUTHORIZED');
				const rotated = { keyId: VALID.keyId, keySecret: 'rotated_secret_0001' };
				await save([razorpayEntry({ title: 'Renamed', active: false, credentials: rotated })]).expect(200);
				expect((await storedCredentials(team.merchant._id, 'razorpay')).secrets.keySecret).toBe(rotated.keySecret);
			});

			it('finished payments, other accounts and other merchants do not block a change', async () => {
				const other = await createMerchantWithTeam({ acquirers: [] });
				await openPayment('CAPTURED');
				await openPayment('FAILED');
				await openPayment('PENDING', { acquirerAccount: account(OTHER.keyId) });
				await openPayment('PENDING', { acquirerAccount: null });
				await createPayment(other.merchant._id, {
					status: 'PENDING',
					gatewayCode: 'razorpay',
					acquirerAccount: account(),
				});
				const res = await save([razorpayEntry({ credentials: { ...OTHER } })]);
				expect(res.status).toBe(200);
			});
		});

		it('entries left out are deleted; paymentsEnabled is stored; one activity entry with before / after, no secret', async () => {
			await asUser(admin)
				.put(path(team.merchant._id))
				.send({ acquirers: [razorpayEntry(), { title: 'Bravo', gatewayCode: 'sim_bravo', priority: 2 }] })
				.expect(200);

			const heard = [];
			const stop = acquirers.onCredentialsChanged((change) => heard.push(change));
			let res;
			try {
				res = await asUser(admin)
					.put(path(team.merchant._id))
					.send({ paymentsEnabled: false, acquirers: [{ title: 'Bravo', gatewayCode: 'sim_bravo', priority: 1 }] });
			} finally {
				stop();
			}
			expect(res.status).toBe(200);
			expect(res.body.data.paymentsEnabled).toBe(false);
			expect(res.body.data.acquirers.map((entry) => entry.gatewayCode)).toEqual(['sim_bravo']);
			expect(await storedCredentials(team.merchant._id, 'razorpay')).toBeNull();
			expect((await MerchantSettings.findOne({ merchantId: team.merchant._id }).lean()).paymentsEnabled).toBe(false);
			// Every written entry and every removed one is announced (merchant clients are rebuilt).
			expect(heard).toEqual(
				expect.arrayContaining([
					{ merchantId: team.merchant._id, gatewayCode: 'razorpay' },
					{ merchantId: team.merchant._id, gatewayCode: 'sim_bravo' },
				])
			);
			expect(heard).toHaveLength(2);

			const entries = await ActivityLog.find({ action: ActivityActions.MERCHANT_ACQUIRERS_UPDATED })
				.sort({ createdAt: 1, _id: 1 })
				.lean();
			expect(entries).toHaveLength(2);
			expect(entries[0]).toMatchObject({
				merchantId: team.merchant._id,
				resourceType: 'Merchant',
				actor: expect.objectContaining({ id: admin._id }),
				metadata: {
					saved: ['razorpay', 'sim_bravo'],
					removed: [],
					changedFields: { razorpay: ['keyId', 'keySecret'] },
				},
			});
			expect(entries[1].changes.before).toMatchObject({
				paymentsEnabled: true,
				acquirers: [
					expect.objectContaining({ gatewayCode: 'razorpay', credentials: { keyId: VALID.keyId } }),
					expect.objectContaining({ gatewayCode: 'sim_bravo', priority: 2 }),
				],
			});
			expect(entries[1].changes.after).toEqual({
				paymentsEnabled: false,
				acquirers: [expect.objectContaining({ gatewayCode: 'sim_bravo', priority: 1 })],
			});
			expect(entries[1].metadata).toMatchObject({ saved: ['sim_bravo'], removed: ['razorpay'] });
			expectNoSecret(JSON.stringify(await ActivityLog.find().lean()));
		});

		it('the stored box is encrypted and bound to (merchant, gateway) by its AAD', async () => {
			await asUser(admin)
				.put(path(team.merchant._id))
				.send({ acquirers: [razorpayEntry()] })
				.expect(200);

			const collection = mongoose.connection.db.collection('merchant_gateway_credentials');
			const raw = await collection.findOne({ merchantId: team.merchant._id });
			expect(raw.secret).toEqual({ v: 1, iv: expect.any(String), tag: expect.any(String), data: expect.any(String) });
			const decoded = Buffer.from(raw.secret.data, 'base64').toString('latin1');
			for (const secret of [VALID.keySecret]) {
				expect(raw.secret.data).not.toContain(secret);
				expect(decoded).not.toContain(secret);
			}
			expectNoSecret(JSON.stringify(raw));
			expect(raw).toMatchObject({
				publicValues: { keyId: VALID.keyId },
				hints: { keySecret: VALID.keySecret.slice(-4) },
				title: 'Razorpay primary',
				priority: 1,
				allowRefund: true,
				sessionTimeout: 0,
			});

			// The same box copied onto another merchant does not open there.
			const other = await createMerchantWithTeam({ acquirers: [] });
			const { _id: ignored, ...copy } = raw;
			await collection.insertOne({ ...copy, _id: 'mgc_copied000000000000001', merchantId: other.merchant._id });
			await expect(storedCredentials(other.merchant._id, 'razorpay')).rejects.toThrow(
				'credentials could not be decrypted'
			);
			expect(ignored).toBeDefined();
		});

		it('a secret shorter than 12 characters gets no hint (shown or stored)', async () => {
			const eleven = 'Sh0rt!Secr.';
			expect(acquirers.HINT_MIN_SECRET_LENGTH).toBe(12);
			restoreGateways();
			({ mock } = registerRazorpayMock({}, { accounts: [{ keyId: VALID.keyId, keySecret: eleven }] }));

			const res = await asUser(admin)
				.put(path(team.merchant._id))
				.send({
					acquirers: [razorpayEntry({ credentials: { keyId: VALID.keyId, keySecret: eleven } })],
				});
			expect(res.status).toBe(200);
			expect(res.body.data.acquirers[0]).toMatchObject({
				hints: { keySecret: null },
				secretsStored: ['keySecret'],
			});
			const raw = await mongoose.connection.db
				.collection('merchant_gateway_credentials')
				.findOne({ merchantId: team.merchant._id });
			expect(raw.hints).toEqual({ keySecret: null });
			for (const text of [JSON.stringify(res.body), JSON.stringify(raw.hints)]) {
				expect(text).not.toContain(eleven);
				expect(text).not.toContain(eleven);
				expect(text).not.toContain(eleven.slice(-4));
			}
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
					.put(path(team.merchant._id))
					.send({ acquirers: [razorpayEntry()] })
					.expect(200);
				await asUser(admin)
					.put(path(team.merchant._id))
					.send({ acquirers: [razorpayEntry({ credentials: { ...UNKNOWN } })] })
					.expect(422);
				// The mock authenticates the request before applying a network failure.
				({ mock } = registerRazorpayMock({}, { accounts: [VALID, UNKNOWN] }));
				mock.failNext({ method: 'GET', path: '/payments' }, 'network');
				await asUser(admin)
					.put(path(team.merchant._id))
					.send({
						acquirers: [razorpayEntry({ credentials: { ...UNKNOWN } })],
					})
					.expect(503);
				await asUser(admin).get(path(team.merchant._id)).expect(200);
				await new Promise((resolve) => setImmediate(resolve));
			} finally {
				AppLogger.loggers.splice(AppLogger.loggers.indexOf(sink), 1);
				sink.close();
				fs.rmSync(directory, { recursive: true, force: true });
			}
			expect(lines.length).toBeGreaterThan(0);
			expect(lines.join('')).toContain('/acquirers');
			expectNoSecret(lines.join(''));
		});
	});

	describe('service', () => {
		it('{ verify: false } trusts the values (seed, factories) and is refused in production', async () => {
			const ctx = systemContext('test', 'test');
			const input = {
				acquirers: [{ ...razorpayEntry(), active: true, allowRefund: true, sessionTimeout: 0 }],
			};
			const isProd = config.isProd;
			config.isProd = true;
			try {
				await expect(acquirers.replaceAcquirers(team.merchant._id, input, ctx, { verify: false })).rejects.toThrow(
					/production/
				);
			} finally {
				config.isProd = isProd;
			}
			expect(await MerchantGatewayCredential.countDocuments()).toBe(0);

			const saved = await acquirers.replaceAcquirers(team.merchant._id, input, ctx, { verify: false });
			expect(saved.success).toBe(true);
			expect(saved.data.acquirers[0].verifiedAt).toEqual(expect.any(Date));
			expect(mock.calls).toHaveLength(0);
		});

		it('migrateAcquirerEntries gives old records a title and priority and folds in routing.enabledGateways', async () => {
			const other = await createMerchantWithTeam({ acquirers: [] });
			await createAcquirer(team.merchant._id, 'sim_bravo', { priority: 1 });
			await createAcquirer(team.merchant._id, 'razorpay', { priority: 2 });
			await createAcquirer(other.merchant._id, 'sim_alpha', { priority: 3 });
			const collection = mongoose.connection.db.collection('merchant_gateway_credentials');
			// Records as the retired gateway-credentials API wrote them.
			await collection.updateMany(
				{ merchantId: team.merchant._id },
				{ $unset: { title: '', priority: '', allowRefund: '', sessionTimeout: '' } }
			);
			await mongoose.connection.db
				.collection('merchant_settings')
				.updateOne({ merchantId: team.merchant._id }, { $set: { 'routing.enabledGateways': ['razorpay'] } });
			await mongoose.connection.db
				.collection('merchant_settings')
				.updateOne({ merchantId: other.merchant._id }, { $set: { 'routing.enabledGateways': [] } });

			expect(await acquirers.migrateAcquirerEntries()).toEqual({
				titled: 2,
				prioritized: 2,
				disabled: 1,
				settingsCleaned: 2,
			});
			const entries = await collection.find({ merchantId: team.merchant._id }).sort({ gatewayCode: 1 }).toArray();
			expect(entries).toEqual([
				expect.objectContaining({
					gatewayCode: 'razorpay',
					title: 'Razorpay',
					priority: 1,
					status: 'ACTIVE',
					allowRefund: true,
					sessionTimeout: 0,
				}),
				expect.objectContaining({ gatewayCode: 'sim_bravo', title: 'sim_bravo', priority: 2, status: 'DISABLED' }),
			]);
			expect(await collection.findOne({ merchantId: other.merchant._id })).toMatchObject({
				priority: 3,
				status: 'ACTIVE',
			});
			expect(
				await mongoose.connection.db
					.collection('merchant_settings')
					.countDocuments({ 'routing.enabledGateways': { $exists: true } })
			).toBe(0);
			expect(await acquirers.migrateAcquirerEntries()).toEqual({
				titled: 0,
				prioritized: 0,
				disabled: 0,
				settingsCleaned: 0,
			});
		});
	});
});
