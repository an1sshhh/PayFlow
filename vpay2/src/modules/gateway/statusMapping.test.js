const { resolveStatusCode } = require('./statusMapping.js');
const { registerSimulatedGateways } = require('../../../tests/fixtures/simulatedGateway');
const {
	useTestDb,
	clearTestDb,
	createAdmin,
	createSuperAdmin,
	createMerchantWithTeam,
	createRazorpayGateway,
	createGateways,
	asUser,
	restoreGateways,
} = require('../../../tests/helpers');
const ActivityLog = require('../../database/models/activityLog.js');
const GatewayStatusMapping = require('../../database/models/gatewayStatusMapping.js');
const StatusCode = require('../../database/models/statusCode.js');
const { ActivityActions } = require('../../types/activityActions.js');
const { GatewayFactory } = require('../payment/gateways/GatewayFactory.js');
const RazorpayClient = require('../payment/gateways/razorpay/index.js');
const razorpayMapper = require('../payment/gateways/razorpay/mapper.js');

const path = (gatewayCode = 'razorpay') => `/core/gateways/${gatewayCode}/status-mapping`;

const statusCode = (code, overrides = {}) => ({
	code,
	description: `${code} description`,
	abbreviation: code.slice(0, 3),
	message: `${code} message for merchants`,
	...overrides,
});

describe('gateway status mapping and integrations', () => {
	useTestDb();
	let admin;
	let superAdmin;
	let team;

	beforeEach(async () => {
		await clearTestDb();
		restoreGateways();
		[admin, superAdmin, team] = await Promise.all([createAdmin(), createSuperAdmin(), createMerchantWithTeam()]);
		// Without the seeded default status codes and mapping: these tests start from nothing.
		await createRazorpayGateway({}, { statusMapping: false });
		await StatusCode.create([statusCode('SUCCESS'), statusCode('DECLINED'), statusCode('RETIRED', { active: false })]);
	});

	afterAll(() => restoreGateways());

	describe('GET /core/gateways/:gatewayCode/status-mapping', () => {
		it('answers an empty mapping before anything is saved', async () => {
			const res = await asUser(admin).get(path());
			expect(res.status).toBe(200);
			expect(res.body.data).toEqual({ gatewayCode: 'razorpay', mappings: [], updatedAt: null });
		});

		it('answers 404 GATEWAY_NOT_FOUND for an unknown gateway, 400 for a malformed code', async () => {
			const res = await asUser(admin).get(path('nope'));
			expect(res.status).toBe(404);
			expect(res.body.error.code).toBe('GATEWAY_NOT_FOUND');
			const put = await asUser(superAdmin).put(path('nope')).send({ mappings: [] });
			expect(put.status).toBe(404);
			expect(put.body.error.code).toBe('GATEWAY_NOT_FOUND');
			const malformed = await asUser(admin).get(path('Bad-Code!'));
			expect(malformed.status).toBe(400);
		});

		it('refuses merchant users (403)', async () => {
			expect((await asUser(team.user).get(path())).status).toBe(403);
		});
	});

	describe('PUT /core/gateways/:gatewayCode/status-mapping', () => {
		const rows = [
			{ acquirerCode: ' captured ', statusCode: 'success', description: 'Payment captured' },
			{ acquirerCode: 'card_declined', transactionCode: 'AUTH', statusCode: ' Declined ' },
		];

		it('is super admin only: admin and merchant users get 403 and nothing is stored', async () => {
			for (const user of [admin, team.user]) {
				const res = await asUser(user).put(path()).send({ mappings: rows });
				expect(res.status).toBe(403);
				expect(res.body.error.code).toBe('FORBIDDEN');
			}
			expect(await GatewayStatusMapping.countDocuments({})).toBe(0);
		});

		it('creates, then replaces the whole list; codes trimmed, status codes upper-case', async () => {
			const first = await asUser(superAdmin).put(path()).send({ mappings: rows });
			expect(first.status).toBe(200);
			expect(first.body.data).toEqual({
				gatewayCode: 'razorpay',
				mappings: [
					{ acquirerCode: 'captured', transactionCode: '', statusCode: 'SUCCESS', description: 'Payment captured' },
					{ acquirerCode: 'card_declined', transactionCode: 'AUTH', statusCode: 'DECLINED', description: '' },
				],
				updatedAt: expect.any(String),
			});
			const stored = await GatewayStatusMapping.findOne({ gatewayCode: 'razorpay' }).lean();
			expect(stored._id).toMatch(/^gsm_[0-9A-Za-z]{22}$/);
			expect(stored.updatedBy).toBe(superAdmin._id);

			const second = await asUser(superAdmin)
				.put(path())
				.send({ mappings: [{ acquirerCode: 'failed', statusCode: 'DECLINED' }] });
			expect(second.status).toBe(200);
			expect(second.body.data.mappings).toEqual([
				{ acquirerCode: 'failed', transactionCode: '', statusCode: 'DECLINED', description: '' },
			]);
			expect(await GatewayStatusMapping.countDocuments({})).toBe(1);

			const read = await asUser(admin).get(path());
			expect(read.body.data.mappings).toHaveLength(1);

			const cleared = await asUser(superAdmin).put(path()).send({ mappings: [] });
			expect(cleared.status).toBe(200);
			expect(cleared.body.data.mappings).toEqual([]);
			expect(cleared.body.data.updatedAt).toEqual(expect.any(String));

			const activity = await ActivityLog.find({ action: ActivityActions.GATEWAY_STATUS_MAPPING_UPDATED })
				.sort({ createdAt: 1, _id: 1 })
				.lean();
			expect(activity.map((entry) => entry.changes)).toEqual([
				{ before: { mappingCount: 0 }, after: { mappingCount: 2 } },
				{ before: { mappingCount: 2 }, after: { mappingCount: 1 } },
				{ before: { mappingCount: 1 }, after: { mappingCount: 0 } },
			]);
			expect(activity[0]).toMatchObject({
				resourceType: 'Gateway',
				merchantId: null,
				metadata: { gatewayCode: 'razorpay' },
			});
		});

		it('refuses acquirer codes repeated case-insensitively (400, path mappings.<i>.acquirerCode)', async () => {
			const res = await asUser(superAdmin)
				.put(path())
				.send({
					mappings: [
						{ acquirerCode: 'failed', statusCode: 'DECLINED' },
						{ acquirerCode: 'captured', statusCode: 'SUCCESS' },
						{ acquirerCode: 'FAILED', statusCode: 'DECLINED' },
					],
				});
			expect(res.status).toBe(400);
			expect(res.body.error.code).toBe('VALIDATION_ERROR');
			expect(res.body.error.details.issues).toEqual([
				{ path: 'mappings.2.acquirerCode', message: expect.stringContaining('mappings[0].acquirerCode') },
			]);
			expect(await GatewayStatusMapping.countDocuments({})).toBe(0);
		});

		it('refuses unknown and suspended status codes (400, path mappings.<i>.statusCode); nothing is saved', async () => {
			await asUser(superAdmin)
				.put(path())
				.send({ mappings: [{ acquirerCode: 'captured', statusCode: 'SUCCESS' }] });
			const res = await asUser(superAdmin)
				.put(path())
				.send({
					mappings: [
						{ acquirerCode: 'captured', statusCode: 'SUCCESS' },
						{ acquirerCode: 'failed', statusCode: 'NOPE' },
						{ acquirerCode: 'created', statusCode: 'retired' },
					],
				});
			expect(res.status).toBe(400);
			expect(res.body.error.code).toBe('VALIDATION_ERROR');
			expect(res.body.error.details.issues).toEqual([
				{ path: 'mappings.1.statusCode', message: expect.stringMatching(/NOPE is not a known status code/) },
				{ path: 'mappings.2.statusCode', message: expect.stringMatching(/RETIRED is suspended/) },
			]);
			const stored = await GatewayStatusMapping.findOne({ gatewayCode: 'razorpay' }).lean();
			expect(stored.mappings).toHaveLength(1);
		});

		it('validates the shape of every row and the size of the list', async () => {
			const res = await asUser(superAdmin)
				.put(path())
				.send({
					mappings: [
						{ statusCode: 'SUCCESS' },
						{ acquirerCode: 'x'.repeat(65), statusCode: 'bad code' },
						{ acquirerCode: 'ok', statusCode: 'SUCCESS', description: 'a {b}', extra: 1 },
						{ acquirerCode: 'ok2', statusCode: 'SUCCESS', transactionCode: 't'.repeat(65) },
					],
				});
			expect(res.status).toBe(400);
			expect(res.body.error.details.issues.map((issue) => issue.path).sort()).toEqual([
				'mappings.0.acquirerCode',
				'mappings.1.acquirerCode',
				'mappings.1.statusCode',
				'mappings.2.description',
				'mappings.2.extra',
				'mappings.3.transactionCode',
			]);
			const missing = await asUser(superAdmin).put(path()).send({});
			expect(missing.status).toBe(400);
			expect(missing.body.error.details.issues[0].path).toBe('mappings');
			const tooMany = await asUser(superAdmin)
				.put(path())
				.send({
					mappings: Array.from({ length: 501 }, (_, index) => ({ acquirerCode: `c${index}`, statusCode: 'SUCCESS' })),
				});
			expect(tooMany.status).toBe(400);
			expect(tooMany.body.error.details.issues[0].path).toBe('mappings');
		});

		it('accepts 500 rows', async () => {
			const res = await asUser(superAdmin)
				.put(path())
				.send({
					mappings: Array.from({ length: 500 }, (_, index) => ({ acquirerCode: `c${index}`, statusCode: 'SUCCESS' })),
				});
			expect(res.status).toBe(200);
			expect(res.body.data.mappings).toHaveLength(500);
		});
	});

	describe('resolveStatusCode', () => {
		beforeEach(async () => {
			await GatewayStatusMapping.create({
				gatewayCode: 'razorpay',
				mappings: [
					{ acquirerCode: 'captured', statusCode: 'SUCCESS', description: 'row description' },
					{ acquirerCode: 'Card_Declined', statusCode: 'DECLINED' },
					{ acquirerCode: 'created', statusCode: 'RETIRED' },
					{ acquirerCode: 'orphan', statusCode: 'GONE' },
				],
			});
		});

		it('resolves an acquirer code case-insensitively to the status code, its description and message', async () => {
			await expect(resolveStatusCode('razorpay', 'CARD_DECLINED')).resolves.toEqual({
				statusCode: 'DECLINED',
				abbreviation: 'DEC',
				description: 'DECLINED description',
				message: 'DECLINED message for merchants',
			});
			await expect(resolveStatusCode('razorpay', ' captured ')).resolves.toEqual({
				statusCode: 'SUCCESS',
				abbreviation: 'SUC',
				description: 'SUCCESS description',
				message: 'SUCCESS message for merchants',
			});
		});

		it('returns null for an unknown acquirer code, gateway, suspended or missing status code, or no input', async () => {
			await expect(resolveStatusCode('razorpay', 'refunded')).resolves.toBeNull();
			await expect(resolveStatusCode('other', 'captured')).resolves.toBeNull();
			await expect(resolveStatusCode('razorpay', 'created')).resolves.toBeNull();
			await expect(resolveStatusCode('razorpay', 'orphan')).resolves.toBeNull();
			await expect(resolveStatusCode('razorpay', '')).resolves.toBeNull();
			await expect(resolveStatusCode('razorpay', null)).resolves.toBeNull();
			await expect(resolveStatusCode(undefined, 'captured')).resolves.toBeNull();
		});

		it('follows a suspension and a reactivation of the status code', async () => {
			await StatusCode.updateOne({ code: 'SUCCESS' }, { $set: { active: false } });
			await expect(resolveStatusCode('razorpay', 'captured')).resolves.toBeNull();
			await StatusCode.updateOne({ code: 'SUCCESS' }, { $set: { active: true } });
			await expect(resolveStatusCode('razorpay', 'captured')).resolves.toMatchObject({ statusCode: 'SUCCESS' });
		});
	});

	describe('GET /core/gateways/integrations', () => {
		it('lists every registered client with its credential fields and acquirer status codes, never a value', async () => {
			const res = await asUser(admin).get('/core/gateways/integrations');
			expect(res.status).toBe(200);
			expect(res.body.pagination).toBeUndefined();
			expect(res.body.data.map((entry) => entry.code)).toEqual(GatewayFactory.listCodes().sort());
			const razorpay = res.body.data.find((entry) => entry.code === 'razorpay');
			expect(Object.keys(razorpay).sort()).toEqual(['code', 'credentialFields', 'name', 'statusCodes']);
			expect(razorpay.name).toBe('Razorpay');
			expect(razorpay.credentialFields).toEqual(JSON.parse(JSON.stringify(RazorpayClient.credentialFields)));
			expect(razorpay.credentialFields.map((field) => field.key)).toEqual(['keyId', 'keySecret', 'webhookSecret']);
			for (const field of razorpay.credentialFields) {
				expect(
					Object.keys(field).every((key) => ['key', 'label', 'secret', 'required', 'pattern', 'help'].includes(key))
				).toBe(true);
				expect(field).not.toHaveProperty('value');
			}
			const codes = razorpay.statusCodes.map((entry) => entry.code);
			expect(codes).toEqual(
				expect.arrayContaining([
					'created',
					'authorized',
					'captured',
					'refunded',
					'failed',
					'pending',
					'processed',
					'BAD_REQUEST_ERROR',
					'GATEWAY_ERROR',
					'SERVER_ERROR',
					'card_declined',
					'insufficient_funds',
				])
			);
			expect(new Set(codes.map((code) => code.toLowerCase())).size).toBe(codes.length);
			// Every code the mapper tells apart is offered.
			const lowerCodes = codes.map((code) => code.toLowerCase());
			for (const raw of [
				...Object.values(razorpayMapper.RazorpayPaymentStatus),
				...Object.values(razorpayMapper.RazorpayRefundStatus),
				...Object.values(razorpayMapper.RazorpayApiErrorCode),
				...Object.keys(razorpayMapper.REASON_CODES),
			]) {
				expect(lowerCodes).toContain(raw.toLowerCase());
			}
			for (const entry of razorpay.statusCodes) {
				expect(Object.keys(entry).sort()).toEqual(['code', 'description']);
				expect(entry.description).toEqual(expect.any(String));
			}
		});

		it('includes every registered client: one without declarations has empty lists', async () => {
			registerSimulatedGateways();
			await createGateways();
			const res = await asUser(admin).get('/core/gateways/integrations');
			expect(res.status).toBe(200);
			const codes = res.body.data.map((entry) => entry.code);
			expect(codes).toEqual([...codes].sort());
			expect(codes).toEqual(expect.arrayContaining(['razorpay', 'sim_alpha', 'sim_bravo', 'sim_charlie']));
			const sim = res.body.data.find((entry) => entry.code === 'sim_alpha');
			expect(sim).toEqual({ code: 'sim_alpha', name: 'Sim Alpha', credentialFields: [], statusCodes: [] });
		});

		it('is not read as a gateway code, and is staff only', async () => {
			expect((await asUser(superAdmin).get('/core/gateways/integrations')).status).toBe(200);
			expect((await asUser(team.user).get('/core/gateways/integrations')).status).toBe(403);
		});
	});
});
