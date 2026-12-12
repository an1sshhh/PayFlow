const { issueMerchantSecret } = require('./credentials.js');
const { provisionMerchant } = require('./service.js');
const {
	useTestDb,
	clearTestDb,
	createAdmin,
	createSuperAdmin,
	createMerchantWithTeam,
	api,
	asUser,
	asMerchant,
} = require('../../../tests/helpers');
const config = require('../../config.js');
const { withTransaction } = require('../../database/index.js');
const ActivityLog = require('../../database/models/activityLog.js');
const ApiKey = require('../../database/models/apiKey.js');
const Merchant = require('../../database/models/merchant.js');
const { maskSensitiveData } = require('../../shared/utils/maskSensitiveData.js');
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
		it('POST /core/merchants as admin returns credentials.secret starting pf_sk_ once', async () => {
			const res = await asUser(admin).post('/core/merchants').send(NEW_MERCHANT);

			expect(res.status).toBe(201);
			const { merchant, settings, user, credentials } = res.body.data;
			expect(merchant).toMatchObject({ id: expect.stringMatching(/^mer_/), name: 'Delta Diner', status: 'ACTIVE' });
			expect(settings).toMatchObject({ merchantId: merchant.id });
			expect(user).toMatchObject({ email: 'chef@delta.example', role: 'merchant', merchantId: merchant.id });
			expect(user.passwordHash).toBeUndefined();
			expect(credentials).toEqual({
				mid: merchant.id,
				secret: expect.stringMatching(SECRET_PATTERN),
				prefix: credentials.secret.slice(0, 12),
				last4: credentials.secret.slice(-4),
			});

			// Stored once, as a hash, named "Merchant secret".
			const keys = await ApiKey.find({ merchantId: merchant.id }).select('+keyHash').lean();
			expect(keys).toHaveLength(1);
			expect(keys[0]).toMatchObject({ name: 'Merchant secret', status: ApiKeyStatus.ACTIVE, createdBy: admin._id });
			expect(keys[0].keyHash).toMatch(/^[0-9a-f]{64}$/);

			// A following read shows prefix / last 4 only.
			const read = await asUser(admin).get(`/core/merchants/${merchant.id}/credentials`);
			expect(read.status).toBe(200);
			expect(read.body.data).toEqual({
				mid: merchant.id,
				prefix: credentials.prefix,
				last4: credentials.last4,
				createdAt: expect.any(String),
				lastUsedAt: null,
			});
			expect(read.body.data).not.toHaveProperty('secret');

			// No other response and no activity log entry ever carries the plain secret.
			const others = await Promise.all([
				asUser(admin).get(`/core/merchants/${merchant.id}`),
				asUser(admin).get('/core/merchants'),
				asUser(admin).get('/core/activity-logs?limit=100'),
			]);
			for (const response of [read, ...others]) {
				expect(JSON.stringify(response.body)).not.toContain(credentials.secret);
			}
			expect(await allActivityText()).not.toContain(credentials.secret);
			expect(await allActivityText()).not.toContain('Str0ng!Passw0rd');
		});

		it('the secret works on GET /api/v1/payments with both headers', async () => {
			const created = await asUser(admin).post('/core/merchants').send(NEW_MERCHANT);
			const { mid, secret } = created.body.data.credentials;

			const res = await asMerchant(mid, secret).get('/api/v1/payments');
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

			const regenerate = await asUser(team.user).post(`/core/merchants/${team.merchant._id}/credentials/regenerate`);
			expect(regenerate.status).toBe(403);
			expect(await ApiKey.countDocuments({ merchantId: team.merchant._id, status: ApiKeyStatus.ACTIVE })).toBe(1);
		});

		it('answers 404 MERCHANT_NOT_FOUND for an unknown merchant', async () => {
			const read = await asUser(admin).get('/core/merchants/mer_doesNotExist0000000001/credentials');
			expect(read.status).toBe(404);
			expect(read.body.error.code).toBe('MERCHANT_NOT_FOUND');

			const regenerate = await asUser(admin).post('/core/merchants/mer_doesNotExist0000000001/credentials/regenerate');
			expect(regenerate.status).toBe(404);
		});

		it('shows the last use of the secret', async () => {
			await asMerchant(team.merchant._id, team.apiKeySecret).get('/api/v1/payments');
			let data;
			for (let i = 0; i < 200 && !data?.lastUsedAt; i++) {
				data = (await asUser(admin).get(`/core/merchants/${team.merchant._id}/credentials`)).body.data;
			}
			expect(data.lastUsedAt).toEqual(expect.any(String));
		});
	});

	describe('POST /core/merchants/:merchantId/credentials/regenerate', () => {
		it('regenerate: old secret -> 401, new secret -> 200, activity log has an entry', async () => {
			const res = await asUser(superAdmin).post(`/core/merchants/${team.merchant._id}/credentials/regenerate`);

			expect(res.status).toBe(200);
			const { secret } = res.body.data;
			expect(res.body.data).toEqual({
				mid: team.merchant._id,
				secret: expect.stringMatching(SECRET_PATTERN),
				prefix: secret.slice(0, 12),
				last4: secret.slice(-4),
				createdAt: expect.any(String),
			});

			const old = await asMerchant(team.merchant._id, team.apiKeySecret).get('/api/v1/payments');
			expect(old.status).toBe(401);
			expect(old.body.error.code).toBe('INVALID_CREDENTIALS');
			expect((await asMerchant(team.merchant._id, secret).get('/api/v1/payments')).status).toBe(200);

			const revoked = await ApiKey.findById(team.apiKey._id).lean();
			expect(revoked).toMatchObject({ status: ApiKeyStatus.REVOKED, revokedBy: superAdmin._id });
			expect(revoked.revokedAt).toBeInstanceOf(Date);

			const entries = await ActivityLog.find({ action: ActivityActions.MERCHANT_CREDENTIALS_REGENERATED }).lean();
			expect(entries).toHaveLength(1);
			expect(entries[0]).toMatchObject({
				merchantId: team.merchant._id,
				resourceType: 'Merchant',
				resourceId: team.merchant._id,
				actor: { id: superAdmin._id },
			});
			expect(await allActivityText()).not.toContain(secret);
			expect(await allActivityText()).not.toContain(team.apiKeySecret);

			// The secret is never shown again.
			const read = await asUser(admin).get(`/core/merchants/${team.merchant._id}/credentials`);
			expect(read.body.data).toMatchObject({ prefix: secret.slice(0, 12), last4: secret.slice(-4) });
			expect(JSON.stringify(read.body)).not.toContain(secret);
			const logs = await asUser(admin).get('/core/activity-logs?limit=100');
			expect(JSON.stringify(logs.body)).not.toContain(secret);
		});

		it('never leaves two active secrets, even under concurrent regenerations', async () => {
			const responses = await Promise.all(
				Array.from({ length: 5 }, () =>
					asUser(admin).post(`/core/merchants/${team.merchant._id}/credentials/regenerate`)
				)
			);
			expect(responses.map((res) => res.status)).toEqual([200, 200, 200, 200, 200]);

			const active = await ApiKey.find({ merchantId: team.merchant._id, status: ApiKeyStatus.ACTIVE }).lean();
			expect(active).toHaveLength(1);
			const working = [];
			for (const res of responses) {
				const check = await asMerchant(team.merchant._id, res.body.data.secret).get('/api/v1/payments');
				if (check.status === 200) working.push(res.body.data.prefix);
			}
			expect(working).toEqual([active[0].prefix]);
			// The other merchant is untouched.
			expect((await asMerchant(other.merchant._id, other.apiKeySecret).get('/api/v1/payments')).status).toBe(200);
		});

		it('the database refuses a second active secret for one merchant', async () => {
			await expect(
				ApiKey.create({
					merchantId: team.merchant._id,
					name: 'Second',
					keyHash: 'f'.repeat(64),
					prefix: 'pf_sk_xxxxxx',
					last4: 'xxxx',
				})
			).rejects.toMatchObject({ code: 11000 });
		});
	});

	describe('issueMerchantSecret fixedSecret', () => {
		const FIXED = 'pf_sk_FixedSecretForDevelopmentOnly000000000001';

		it('uses a fixed secret outside production', async () => {
			const merchantId = other.merchant._id;
			const { apiKey, secret } = await withTransaction((session) =>
				issueMerchantSecret(merchantId, { actor: { id: admin._id } }, { session, fixedSecret: FIXED })
			);
			expect(secret).toBe(FIXED);
			expect(apiKey).toMatchObject({ prefix: FIXED.slice(0, 12), last4: FIXED.slice(-4), name: 'Merchant secret' });
			expect(apiKey.keyHash).toBeUndefined();
			expect((await asMerchant(merchantId, FIXED).get('/api/v1/payments')).status).toBe(200);
			expect((await asMerchant(merchantId, other.apiKeySecret).get('/api/v1/payments')).status).toBe(401);
		});

		it('provisionMerchant passes it through (the seed) and refuses it in production', async () => {
			const ctx = { actor: { type: 'system', id: 'seed' } };
			const result = await provisionMerchant(NEW_MERCHANT, ctx, { fixedSecret: FIXED });
			expect(result.statusCode).toBe(201);
			expect(result.data.credentials).toMatchObject({ secret: FIXED, mid: result.data.merchant._id });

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
			const res = await asMerchant(other.merchant._id, team.apiKeySecret).get('/api/v1/payments');
			expect(res.status).toBe(401);
			expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
			expect(res.body.data).toBeNull();
		});

		it('unknown secret -> 401 INVALID_CREDENTIALS, with the same message as the mismatch', async () => {
			const mismatch = await asMerchant(other.merchant._id, team.apiKeySecret).get('/api/v1/payments');
			const failures = await Promise.all([
				asMerchant(team.merchant._id, `pf_sk_${'A'.repeat(40)}`).get('/api/v1/payments'),
				asMerchant(team.merchant._id, 'pf_sk_short').get('/api/v1/payments'),
				asMerchant(team.merchant._id, 'not-a-secret').get('/api/v1/payments'),
				asMerchant('mer_doesNotExist0000000001', team.apiKeySecret).get('/api/v1/payments'),
			]);
			for (const res of failures) {
				expect(res.status).toBe(401);
				expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
				expect(res.body.message).toBe(mismatch.body.message);
			}
		});

		it('suspended merchant -> 403 MERCHANT_SUSPENDED', async () => {
			await Merchant.updateOne({ _id: team.merchant._id }, { $set: { status: MerchantStatus.SUSPENDED } });
			const res = await asMerchant(team.merchant._id, team.apiKeySecret).get('/api/v1/payments');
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
