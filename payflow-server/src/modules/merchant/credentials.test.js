const { issueMerchantSecret } = require('./credentials.js');
const { provisionMerchant } = require('./service.js');
const {
	useTestDb,
	clearTestDb,
	createAdmin,
	createSuperAdmin,
	createMerchant,
	createApiKey,
	createMerchantWithTeam,
	api,
	asUser,
	asMerchantStored,
} = require('../../../tests/helpers');
const config = require('../../config.js');
const { withTransaction } = require('../../database/index.js');
const ActivityLog = require('../../database/models/activityLog.js');
const ApiKey = require('../../database/models/apiKey.js');
const Merchant = require('../../database/models/merchant.js');
const { maskSensitiveData } = require('../../shared/utils/maskSensitiveData.js');
const { createSecretBox, credentialAad, seal } = require('../../shared/utils/secretBox.js');
const { sleep } = require('../../shared/utils/sleep.js');
const { ActivityActions } = require('../../types/activityActions.js');
const { ApiKeyStatus, MerchantStatus } = require('../../types/roles.js');

const SECRET_PATTERN = /^pf_sk_[0-9A-Za-z]{40}$/;
const NEW_MERCHANT = {
	name: 'Delta Diner',
	contactEmail: 'billing@delta.example',
	firstUser: { email: 'chef@delta.example', name: 'Dev Mehta', password: 'Str0ng!Passw0rd' },
};

/** Every activity log entry, serialised: a plain secret must never be in it. */
async function allActivityText() {
	return JSON.stringify(await ActivityLog.find().lean());
}

describe('merchant credentials (MID + secret) and merchant API auth', () => {
	useTestDb();
	let admin;
	let superAdmin;
	let team;
	let other;

	beforeEach(async () => {
		await clearTestDb();
		[admin, superAdmin, team, other] = await Promise.all([
			createAdmin(),
			createSuperAdmin(),
			createMerchantWithTeam(),
			createMerchantWithTeam(),
		]);
	});

	describe('POST /core/merchants issues the secret', () => {
		it('POST /core/merchants as admin returns credentials.secret starting pf_sk_', async () => {
			const res = await asUser(admin).post('/core/merchants').send(NEW_MERCHANT);

			expect(res.status).toBe(201);
			expect(res.headers['cache-control']).toBe('no-store');
			const { merchant, settings, user, credentials } = res.body.data;
			expect(merchant).toMatchObject({ id: expect.stringMatching(/^mer_/), name: 'Delta Diner', status: 'ACTIVE' });
			expect(settings).toMatchObject({ merchantId: merchant.id });
			expect(user).toMatchObject({ email: 'chef@delta.example', role: 'merchant', merchantId: merchant.id });
			expect(user.passwordHash).toBeUndefined();
			expect(credentials).toEqual({
				mid: merchant.id,
				secret: expect.stringMatching(SECRET_PATTERN),
			});

			// Stored once, as a hash and an encrypted copy, named "Merchant secret".
			const keys = await ApiKey.find({ merchantId: merchant.id }).select('+keyHash +sealedSecret').lean();
			expect(keys).toHaveLength(1);
			expect(JSON.stringify(keys)).not.toContain(credentials.secret);
			expect(keys[0]).toMatchObject({ name: 'Merchant secret', status: ApiKeyStatus.ACTIVE, createdBy: admin._id });
			expect(keys[0].keyHash).toMatch(/^[0-9a-f]{64}$/);

			// A following read says only that it can be viewed.
			const read = await asUser(admin).get(`/core/merchants/${merchant.id}/credentials`);
			expect(read.status).toBe(200);
			expect(read.body.data).toEqual({
				mid: merchant.id,
				secretAvailable: true,
				createdAt: expect.any(String),
				lastUsedAt: null,
			});
			const revealed = await asUser(admin).post(`/core/merchants/${merchant.id}/credentials/reveal`);
			expect(revealed.body.data).toEqual({ secret: credentials.secret });

			// No other response and no activity log entry ever carries the plain secret.
			const others = await Promise.all([
				asUser(admin).get(`/core/merchants/${merchant.id}`),
				asUser(admin).get('/core/merchants'),
				asUser(admin).get('/core/activity-logs?limit=100'),
			]);
			for (const response of [read, ...others]) {
				const text = JSON.stringify(response.body);
				expect(text).not.toContain('pf_sk_');
				expect(text).not.toContain(credentials.secret.slice(-4));
				expect(text).not.toContain('sealedSecret');
			}
			expect(await allActivityText()).not.toContain(credentials.secret);
			expect(await allActivityText()).not.toContain('Str0ng!Passw0rd');
		});

		it('the secret works on GET /api/v1/payments with both headers', async () => {
			const created = await asUser(admin).post('/core/merchants').send(NEW_MERCHANT);
			const { mid, secret } = created.body.data.credentials;

			const res = await asMerchantStored(mid, secret).get('/api/v1/payments');
			expect(res.status).toBe(200);
			expect(res.body.data).toEqual([]);
		});

		it('firstUser missing -> 400 and nothing is created', async () => {
			const before = await Merchant.countDocuments();
			const res = await asUser(admin)
				.post('/core/merchants')
				.send({ name: 'Delta Diner', contactEmail: 'b@d.example' });

			expect(res.status).toBe(400);
			expect(res.body.error.code).toBe('VALIDATION_ERROR');
			expect(res.body.error.details.issues.map((issue) => issue.path)).toContain('firstUser');
			expect(await Merchant.countDocuments()).toBe(before);
		});

		it('refuses the old owner field', async () => {
			const { firstUser, ...rest } = NEW_MERCHANT;
			const res = await asUser(admin)
				.post('/core/merchants')
				.send({ ...rest, owner: firstUser });
			expect(res.status).toBe(400);
		});
	});

	it('the /core/api-keys endpoints are gone', async () => {
		for (const [method, path] of [
			['get', '/core/api-keys'],
			['post', '/core/api-keys'],
		]) {
			const res = await asUser(superAdmin)[method](path).send({ name: 'x' });
			expect(res.status).toBe(404);
			expect(res.body.error.code).toBe('ROUTE_NOT_FOUND');
		}
	});

	describe('GET /core/merchants/:merchantId/credentials', () => {
		it('merchant user cannot GET credentials', async () => {
			const own = await asUser(team.user).get(`/core/merchants/${team.merchant._id}/credentials`);
			expect(own.status).toBe(403);
			expect(own.body.error.code).toBe('FORBIDDEN');
		});

		it('answers 404 MERCHANT_NOT_FOUND for an unknown merchant', async () => {
			const read = await asUser(admin).get('/core/merchants/mer_doesNotExist0000000001/credentials');
			expect(read.status).toBe(404);
			expect(read.body.error.code).toBe('MERCHANT_NOT_FOUND');
		});

		it('shows the last use of the secret', async () => {
			await asMerchantStored(team.merchant._id, team.apiKeySecret).get('/api/v1/payments');
			let data;
			for (let i = 0; i < 200 && !data?.lastUsedAt; i++) {
				data = (await asUser(admin).get(`/core/merchants/${team.merchant._id}/credentials`)).body.data;
			}
			expect(data.lastUsedAt).toEqual(expect.any(String));
		});
	});

	describe('POST /core/merchants/:merchantId/credentials/reveal', () => {
		const reveal = (user, merchantId = team.merchant._id) =>
			asUser(user).post(`/core/merchants/${merchantId}/credentials/reveal`);

		it('is limited to 20 views in 15 minutes per user, whichever merchant is named', async () => {
			config.rateLimit.enabled = true;
			try {
				for (let view = 0; view < 20; view++) {
					expect((await reveal(admin, view % 2 ? other.merchant._id : team.merchant._id)).status).toBe(200);
				}
				const refused = await reveal(admin);
				expect(refused.status).toBe(429);
				expect(refused.body.error.code).toBe('RATE_LIMITED');
				expect(JSON.stringify(refused.body)).not.toContain('pf_sk_');
				expect((await reveal(superAdmin)).status).toBe(200); // another user has its own count
				expect(await ActivityLog.countDocuments({ action: ActivityActions.MERCHANT_SECRET_VIEWED })).toBe(21);
			} finally {
				config.rateLimit.enabled = false;
			}
		});

		it('returns the secret to staff, uncached, and audits the view without the secret', async () => {
			for (const user of [admin, superAdmin]) {
				const res = await reveal(user);
				expect(res.status).toBe(200);
				expect(res.body.data).toEqual({ secret: team.apiKeySecret });
				expect(res.headers['cache-control']).toBe('no-store');
				// What the request logger writes of this response.
				expect(JSON.stringify(maskSensitiveData({ response: res.body }))).not.toContain('pf_sk_');
			}

			const entries = await ActivityLog.find({ action: ActivityActions.MERCHANT_SECRET_VIEWED })
				.sort({ createdAt: 1 })
				.lean();
			expect(entries.map((entry) => entry.actor.id)).toEqual([admin._id, superAdmin._id]);
			expect(entries[0]).toMatchObject({
				merchantId: team.merchant._id,
				resourceType: 'Merchant',
				resourceId: team.merchant._id,
				metadata: { apiKeyId: team.apiKey._id },
			});
			expect(await allActivityText()).not.toContain('pf_sk_');
		});

		it('refuses a merchant user', async () => {
			const res = await reveal(team.user);
			expect(res.status).toBe(403);
			expect(res.body.error.code).toBe('FORBIDDEN');
			expect(JSON.stringify(res.body)).not.toContain(team.apiKeySecret);
			expect(await ActivityLog.countDocuments({ action: ActivityActions.MERCHANT_SECRET_VIEWED })).toBe(0);
		});

		it('returns nothing when the view cannot be audited', async () => {
			const create = jest.spyOn(ActivityLog, 'create').mockRejectedValue(new Error('no audit'));
			try {
				const res = await reveal(admin);
				expect(res.status).toBe(500);
				expect(JSON.stringify(res.body)).not.toContain(team.apiKeySecret);
			} finally {
				create.mockRestore();
			}
		});

		it('unknown merchant -> 404 MERCHANT_NOT_FOUND', async () => {
			const res = await reveal(admin, 'mer_doesNotExist0000000001');
			expect(res.status).toBe(404);
			expect(res.body.error.code).toBe('MERCHANT_NOT_FOUND');
		});

		it('no active secret, no stored copy or an unreadable one -> 404 MERCHANT_SECRET_UNAVAILABLE', async () => {
			const id = { _id: team.apiKey._id };
			const { sealedSecret: foreign } = await ApiKey.findById(other.apiKey._id).select('+sealedSecret').lean();
			// A gateway credential box of this merchant is not a merchant secret box.
			const gatewayBox = seal({ secret: 'x' }, credentialAad(team.merchant._id, 'merchant-secret'));
			for (const update of [
				{ sealedSecret: null },
				{ sealedSecret: foreign },
				{ sealedSecret: gatewayBox },
				{ status: ApiKeyStatus.REVOKED },
			]) {
				await ApiKey.updateOne(id, { $set: update });
				const res = await reveal(admin);
				expect(res.status).toBe(404);
				expect(res.body.error.code).toBe('MERCHANT_SECRET_UNAVAILABLE');
				const read = await asUser(admin).get(`/core/merchants/${team.merchant._id}/credentials`);
				expect(read.body.data.secretAvailable).toBe(false);
			}
			expect(await ActivityLog.countDocuments({ action: ActivityActions.MERCHANT_SECRET_VIEWED })).toBe(0);
		});
	});

	it('the secret cannot be regenerated: the route is gone', async () => {
		const res = await asUser(superAdmin).post(`/core/merchants/${team.merchant._id}/credentials/regenerate`);
		expect(res.status).toBe(404);
		expect(res.body.error.code).toBe('ROUTE_NOT_FOUND');
		expect((await asMerchantStored(team.merchant._id, team.apiKeySecret).get('/api/v1/payments')).status).toBe(200);
	});

	it('the database refuses a second active secret for one merchant', async () => {
		await expect(createApiKey(team.merchant._id)).rejects.toMatchObject({ code: 11000 });
	});

	describe('a secret issued before encrypted copies were stored', () => {
		const storedBox = async (id) => (await ApiKey.findById(id).select('+sealedSecret').lean()).sealedSecret ?? null;
		let legacy;

		beforeEach(async () => {
			// As stored then: without the field.
			await ApiKey.collection.updateOne({ _id: team.apiKey._id }, { $unset: { sealedSecret: '' } });
			legacy = { id: team.apiKey._id, mid: team.merchant._id, secret: team.apiKeySecret };
		});

		it('is captured by the next successful API call, once', async () => {
			const updates = jest.spyOn(ApiKey, 'updateOne');
			const captures = () => updates.mock.calls.filter(([, update]) => update.$set.sealedSecret !== undefined);
			try {
				expect((await asMerchantStored(legacy.mid, legacy.secret).get('/api/v1/payments')).status).toBe(200);
				let box = null;
				for (let i = 0; i < 500 && !box; i++) {
					await sleep(10);
					box = await storedBox(legacy.id);
				}
				expect(box).toEqual({ v: 1, iv: expect.any(String), tag: expect.any(String), data: expect.any(String) });
				expect(captures()).toHaveLength(1);

				const res = await asUser(admin).post(`/core/merchants/${legacy.mid}/credentials/reveal`);
				expect(res.body.data).toEqual({ secret: legacy.secret });

				await asMerchantStored(legacy.mid, legacy.secret).get('/api/v1/payments').expect(200);
				expect(captures()).toHaveLength(1);
				expect(await storedBox(legacy.id)).toEqual(box);
			} finally {
				updates.mockRestore();
			}
		});

		it('replaces a stored copy that can no longer be opened (changed encryption key)', async () => {
			const foreign = createSecretBox(Buffer.alloc(32, 7)).seal(
				{ secret: legacy.secret },
				`merchant-secret|${legacy.mid}`
			);
			await ApiKey.updateOne({ _id: legacy.id }, { $set: { sealedSecret: foreign } });
			const reveal = () => asUser(admin).post(`/core/merchants/${legacy.mid}/credentials/reveal`);
			expect((await reveal()).status).toBe(404);

			await asMerchantStored(legacy.mid, legacy.secret).get('/api/v1/payments').expect(200);
			let box = foreign;
			for (let i = 0; i < 500 && box.iv === foreign.iv; i++) {
				await sleep(10);
				box = await storedBox(legacy.id);
			}
			expect((await reveal()).body.data).toEqual({ secret: legacy.secret });
		});

		it('is not captured by a refused call', async () => {
			const updates = jest.spyOn(ApiKey, 'updateOne');
			try {
				await asMerchantStored(other.merchant._id, legacy.secret).get('/api/v1/payments').expect(401);
				await asMerchantStored(legacy.mid, `pf_sk_${'A'.repeat(40)}`)
					.get('/api/v1/payments')
					.expect(401);
				await Merchant.updateOne({ _id: legacy.mid }, { $set: { status: MerchantStatus.SUSPENDED } });
				await asMerchantStored(legacy.mid, legacy.secret).get('/api/v1/payments').expect(403);
				expect(updates).not.toHaveBeenCalled();
			} finally {
				updates.mockRestore();
			}
			expect(await storedBox(legacy.id)).toBeNull();
		});

		it('a failing capture does not fail the request', async () => {
			const updates = jest.spyOn(ApiKey, 'updateOne').mockImplementation(() => ({
				exec: () => Promise.reject(new Error('database down')),
			}));
			try {
				const res = await asMerchantStored(legacy.mid, legacy.secret).get('/api/v1/payments');
				expect(res.status).toBe(200);
				expect(updates).toHaveBeenCalled();
			} finally {
				updates.mockRestore();
			}
		});
	});

	describe('issueMerchantSecret fixedSecret', () => {
		const FIXED = 'pf_sk_FixedSecretForDevelopmentOnly000000000001';

		it('uses a fixed secret outside production', async () => {
			const merchantId = (await createMerchant())._id;
			const secret = await withTransaction((session) =>
				issueMerchantSecret(merchantId, { actor: { id: admin._id } }, { session, fixedSecret: FIXED })
			);
			expect(secret).toBe(FIXED);
			expect((await asMerchantStored(merchantId, FIXED).get('/api/v1/payments')).status).toBe(200);
			const revealed = await asUser(admin).post(`/core/merchants/${merchantId}/credentials/reveal`);
			expect(revealed.body.data).toEqual({ secret: FIXED });
		});

		it('provisionMerchant passes it through (the seed) and refuses it in production', async () => {
			const ctx = { actor: { type: 'system', id: 'seed' } };
			const result = await provisionMerchant(NEW_MERCHANT, ctx, { fixedSecret: FIXED });
			expect(result.statusCode).toBe(201);
			expect(result.data.credentials).toEqual({ secret: FIXED, mid: result.data.merchant._id });

			const again = await provisionMerchant(
				{ ...NEW_MERCHANT, firstUser: { ...NEW_MERCHANT.firstUser, email: 'other@delta.example' } },
				ctx,
				{ fixedSecret: FIXED }
			);
			expect(again).toMatchObject({ success: false, statusCode: 409 });

			const restore = jest.replaceProperty(config, 'isProd', true);
			try {
				const fresh = 'pf_sk_FixedSecretForDevelopmentOnly000000000002';
				await expect(
					provisionMerchant(
						{ ...NEW_MERCHANT, firstUser: { ...NEW_MERCHANT.firstUser, email: 'prod@delta.example' } },
						ctx,
						{ fixedSecret: fresh }
					)
				).rejects.toThrow(/production/);
			} finally {
				restore.restore();
			}
			expect(await Merchant.countDocuments({ name: 'Delta Diner' })).toBe(1);
		});

		it('is refused in production', async () => {
			const restore = jest.replaceProperty(config, 'isProd', true);
			try {
				await expect(
					withTransaction((session) => issueMerchantSecret(other.merchant._id, {}, { session, fixedSecret: FIXED }))
				).rejects.toThrow(/production/);
			} finally {
				restore.restore();
			}
			expect(await ApiKey.countDocuments({ merchantId: other.merchant._id, status: ApiKeyStatus.ACTIVE })).toBe(1);
		});
	});

	describe('merchant API authentication (X-Merchant-Id + X-Merchant-Secret)', () => {
		const call = (headers) => api().get('/api/v1/payments').set(headers);

		it('missing X-Merchant-Secret -> 401 UNAUTHENTICATED', async () => {
			for (const headers of [{ 'X-Merchant-Id': team.merchant._id }, { 'X-Merchant-Secret': team.apiKeySecret }, {}]) {
				const res = await call(headers);
				expect(res.status).toBe(401);
				expect(res.body.error.code).toBe('UNAUTHENTICATED');
			}
		});

		it('X-API-Key alone -> 401 UNAUTHENTICATED; a Bearer secret is not accepted either', async () => {
			const apiKey = await call({ 'X-API-Key': team.apiKeySecret });
			expect(apiKey.status).toBe(401);
			expect(apiKey.body.error.code).toBe('UNAUTHENTICATED');

			const bearer = await call({ Authorization: `Bearer ${team.apiKeySecret}` });
			expect(bearer.status).toBe(401);
			expect(bearer.body.error.code).toBe('UNAUTHENTICATED');
		});

		it('merchant A secret with merchant B MID -> 401 INVALID_CREDENTIALS', async () => {
			const res = await asMerchantStored(other.merchant._id, team.apiKeySecret).get('/api/v1/payments');
			expect(res.status).toBe(401);
			expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
			expect(res.body.data).toBeNull();
		});

		it('unknown secret -> 401 INVALID_CREDENTIALS, with the same message as the mismatch', async () => {
			const mismatch = await asMerchantStored(other.merchant._id, team.apiKeySecret).get('/api/v1/payments');
			const failures = await Promise.all([
				asMerchantStored(team.merchant._id, `pf_sk_${'A'.repeat(40)}`).get('/api/v1/payments'),
				asMerchantStored(team.merchant._id, 'pf_sk_short').get('/api/v1/payments'),
				asMerchantStored(team.merchant._id, 'not-a-secret').get('/api/v1/payments'),
				asMerchantStored('mer_doesNotExist0000000001', team.apiKeySecret).get('/api/v1/payments'),
			]);
			for (const res of failures) {
				expect(res.status).toBe(401);
				expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
				expect(res.body.message).toBe(mismatch.body.message);
			}
		});

		it('suspended merchant -> 403 MERCHANT_SUSPENDED', async () => {
			await Merchant.updateOne({ _id: team.merchant._id }, { $set: { status: MerchantStatus.SUSPENDED } });
			const res = await asMerchantStored(team.merchant._id, team.apiKeySecret).get('/api/v1/payments');
			expect(res.status).toBe(403);
			expect(res.body.error.code).toBe('MERCHANT_SUSPENDED');
		});

		it("maskSensitiveData({ 'x-merchant-secret': 'pf_sk_x' }) masks the value", () => {
			expect(maskSensitiveData({ 'x-merchant-secret': 'pf_sk_x' })).toEqual({ 'x-merchant-secret': '***' });
			expect(maskSensitiveData({ headers: { 'X-Merchant-Secret': team.apiKeySecret } })).toEqual({
				headers: { 'X-Merchant-Secret': '***' },
			});
		});

		it('CORS preflight allows X-Merchant-Secret', async () => {
			const res = await api()
				.options('/api/v1/payments')
				.set('Origin', config.corsOrigins[0])
				.set('Access-Control-Request-Method', 'GET')
				.set('Access-Control-Request-Headers', 'x-merchant-id,x-merchant-secret');

			expect(res.status).toBe(204);
			const allowed = res.headers['access-control-allow-headers'].toLowerCase().split(',');
			expect(allowed).toEqual(expect.arrayContaining(['x-merchant-id', 'x-merchant-secret']));
			expect(allowed).not.toContain('x-api-key');
		});
	});
});
