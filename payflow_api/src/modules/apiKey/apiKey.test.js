const express = require('express');
const request = require('supertest');

const {
	useTestDb,
	clearTestDb,
	createAdmin,
	createApiKey,
	createMerchantWithTeam,
	asUser,
} = require('../../../tests/helpers');
const config = require('../../config.js');
const ActivityLog = require('../../database/models/activityLog.js');
const ApiKey = require('../../database/models/apiKey.js');
const Merchant = require('../../database/models/merchant.js');
const { validateMerchant } = require('../../middleware/apiKeyAuth.js');
const { apiErrorHandler } = require('../../middleware/errorHandler.js');
const { hashApiKey } = require('../../shared/utils/crypto.js');
const { sleep } = require('../../shared/utils/sleep.js');
const { ActivityActions } = require('../../types/activityActions.js');
const { ApiKeyStatus, MerchantStatus } = require('../../types/roles.js');

const HOUR_MS = 60 * 60 * 1000;

/**
 * The merchant server API routes belong to another module. To prove what a key created here can
 * and cannot do, the real API-key middleware is mounted on a minimal app that echoes the caller.
 */
function merchantApiProbe() {
	const app = express();
	app.get('/probe', validateMerchant, (req, res) =>
		res.json({ status: true, message: 'OK', data: { merchantId: req.merchantId, keyId: req.apiKey.id }, error: null })
	);
	app.use(apiErrorHandler);
	return (secret) => request(app).get('/probe').set('X-API-Key', secret);
}

async function waitFor(check, timeoutMs = 3000) {
	const started = Date.now();
	while (Date.now() - started < timeoutMs) {
		const value = await check();
		if (value) return value;
		await sleep(25);
	}
	return check();
}

describe('api keys', () => {
	useTestDb();
	const probe = merchantApiProbe();
	let admin;
	let team;
	let other;

	beforeEach(async () => {
		await clearTestDb();
		admin = await createAdmin();
		team = await createMerchantWithTeam();
		other = await createMerchantWithTeam();
	});

	describe('POST /core/api-keys', () => {
		it('generates a key whose secret is shown once and stored only as a hash', async () => {
			const res = await asUser(team.developer).post('/core/api-keys').send({ name: 'Production server' });

			expect(res.status).toBe(201);
			const key = res.body.data;
			expect(key).toMatchObject({
				merchantId: team.merchant._id,
				name: 'Production server',
				status: ApiKeyStatus.ACTIVE,
				expiresAt: null,
				lastUsedAt: null,
				createdBy: team.developer._id,
				rotatedFromId: null,
			});
			expect(key.id).toMatch(/^key_/);
			expect(key.secret).toMatch(/^pf_sk_[0-9A-Za-z]{40}$/);
			expect(key.prefix).toBe(key.secret.slice(0, 12));
			expect(key.last4).toBe(key.secret.slice(-4));
			expect(key).not.toHaveProperty('keyHash');

			const stored = await ApiKey.findById(key.id).select('+keyHash').lean();
			expect(stored.keyHash).toBe(hashApiKey(key.secret));
			expect(JSON.stringify(stored)).not.toContain(key.secret);

			const entry = await ActivityLog.findOne({ action: ActivityActions.API_KEY_CREATED, resourceId: key.id }).lean();
			expect(entry).toMatchObject({ merchantId: team.merchant._id, actor: { id: team.developer._id } });
			expect(JSON.stringify(entry)).not.toContain(key.secret);

			const auth = await probe(key.secret);
			expect(auth.status).toBe(200);
			expect(auth.body.data).toEqual({ merchantId: team.merchant._id, keyId: key.id });
		});

		it('accepts a future expiry and refuses a past one', async () => {
			const expiresAt = new Date(Date.now() + 2 * HOUR_MS).toISOString();
			const res = await asUser(team.owner).post('/core/api-keys').send({ name: 'Short lived', expiresAt });
			expect(res.status).toBe(201);
			expect(res.body.data.expiresAt).toBe(expiresAt);

			const past = await asUser(team.owner)
				.post('/core/api-keys')
				.send({ name: 'Old', expiresAt: new Date(Date.now() - 1000).toISOString() });
			expect(past.status).toBe(400);
			expect(past.body.error.code).toBe('VALIDATION_ERROR');
		});

		it('validates the body', async () => {
			const missing = await asUser(team.owner).post('/core/api-keys').send({});
			expect(missing.status).toBe(400);
			expect(missing.body.error.details.issues[0].path).toBe('name');

			const unknown = await asUser(team.owner)
				.post('/core/api-keys')
				.send({ name: 'x', merchantId: other.merchant._id });
			expect(unknown.status).toBe(400);
			expect(unknown.body.error.code).toBe('VALIDATION_ERROR');

			const tooLong = await asUser(team.owner)
				.post('/core/api-keys')
				.send({ name: 'x'.repeat(81) });
			expect(tooLong.status).toBe(400);
		});

		it('is refused to an analyst', async () => {
			const res = await asUser(team.analyst).post('/core/api-keys').send({ name: 'Nope' });
			expect(res.status).toBe(403);
			expect(res.body.error.code).toBe('FORBIDDEN');
			expect(await ApiKey.countDocuments({ name: 'Nope' })).toBe(0);
		});

		it('never creates a key for another merchant', async () => {
			const res = await asUser(team.owner, { merchantId: other.merchant._id })
				.post('/core/api-keys')
				.send({ name: 'Sneaky' });
			expect(res.status).toBe(403);
			expect(await ApiKey.countDocuments({ name: 'Sneaky' })).toBe(0);
		});

		it('requires an admin to select a merchant', async () => {
			const unscoped = await asUser(admin).post('/core/api-keys').send({ name: 'Admin key' });
			expect(unscoped.status).toBe(400);
			expect(unscoped.body.error.code).toBe('MERCHANT_REQUIRED');

			const scoped = await asUser(admin, { merchantId: other.merchant._id })
				.post('/core/api-keys')
				.send({ name: 'Admin key' });
			expect(scoped.status).toBe(201);
			expect(scoped.body.data.merchantId).toBe(other.merchant._id);
		});

		it('stops at the active-key limit; revoked and expired keys do not count', async () => {
			const limit = config.apiKeys.maxActivePerMerchant;
			// The team already has one active key.
			for (let i = 1; i < limit; i++) await createApiKey(team.merchant._id, { name: `k${i}` });
			await createApiKey(team.merchant._id, { name: 'revoked', status: ApiKeyStatus.REVOKED });
			await createApiKey(team.merchant._id, { name: 'expired', expiresAt: new Date(Date.now() - 1000) });

			const res = await asUser(team.owner).post('/core/api-keys').send({ name: 'One too many' });
			expect(res.status).toBe(422);
			expect(res.body.error.code).toBe('API_KEY_LIMIT_REACHED');
			expect(res.body.error.details).toEqual({ limit, active: limit });

			// Another merchant is not affected.
			const elsewhere = await asUser(other.owner).post('/core/api-keys').send({ name: 'Fine' });
			expect(elsewhere.status).toBe(201);
		});

		it('keeps the limit under concurrent creation', async () => {
			const limit = config.apiKeys.maxActivePerMerchant;
			const responses = await Promise.all(
				Array.from({ length: limit + 4 }, (_, i) =>
					asUser(team.developer)
						.post('/core/api-keys')
						.send({ name: `burst ${i}` })
				)
			);
			const statuses = responses.map((res) => res.status).sort();
			// One key existed already, so limit - 1 more fit.
			expect(statuses.filter((status) => status === 201)).toHaveLength(limit - 1);
			expect(statuses.filter((status) => status === 422)).toHaveLength(5);
			expect(await ApiKey.countDocuments({ merchantId: team.merchant._id, status: ApiKeyStatus.ACTIVE })).toBe(limit);
		});
	});

	describe('GET /core/api-keys', () => {
		it('lists the keys of the own merchant without secrets or hashes', async () => {
			await createApiKey(team.merchant._id, { name: 'Second', status: ApiKeyStatus.REVOKED });

			const res = await asUser(team.developer).get('/core/api-keys?sort=name');
			expect(res.status).toBe(200);
			expect(res.body.data.map((key) => key.name)).toEqual(['Second', 'Test key']);
			expect(res.body.pagination).toEqual({ currentPage: 1, limit: 20, totalPages: 1, totalItems: 2 });
			for (const key of res.body.data) {
				expect(key.merchantId).toBe(team.merchant._id);
				expect(key).not.toHaveProperty('keyHash');
				expect(key).not.toHaveProperty('secret');
				expect(key.prefix).toMatch(/^pf_sk_/);
				expect(key.last4).toHaveLength(4);
			}

			const revoked = await asUser(team.owner).get('/core/api-keys?status=REVOKED');
			expect(revoked.body.data.map((key) => key.name)).toEqual(['Second']);
		});

		it('shows an unscoped admin every merchant and a scoped admin one', async () => {
			const all = await asUser(admin).get('/core/api-keys');
			expect(all.body.data.map((key) => key.merchantId).sort()).toEqual([team.merchant._id, other.merchant._id].sort());

			const one = await asUser(admin, { merchantId: other.merchant._id }).get('/core/api-keys');
			expect(one.body.data.map((key) => key.merchantId)).toEqual([other.merchant._id]);
		});

		it('is refused to an analyst and rejects a bad sort / status', async () => {
			expect((await asUser(team.analyst).get('/core/api-keys')).status).toBe(403);

			const sort = await asUser(team.owner).get('/core/api-keys?sort=keyHash');
			expect(sort.status).toBe(400);
			expect(sort.body.error.code).toBe('VALIDATION_ERROR');

			const status = await asUser(team.owner).get('/core/api-keys?status=EXPIRED');
			expect(status.status).toBe(400);
		});

		it('never lists another merchant to an owner who names it', async () => {
			const res = await asUser(team.owner).get(`/core/api-keys?merchantId=${other.merchant._id}`);
			expect(res.status).toBe(403);
		});
	});

	describe('DELETE /core/api-keys/:keyId', () => {
		it('revokes a key: it stops authenticating at once', async () => {
			expect((await probe(team.apiKeySecret)).status).toBe(200);

			const res = await asUser(team.developer).delete(`/core/api-keys/${team.apiKey._id}`);
			expect(res.status).toBe(200);
			expect(res.body.data).toMatchObject({
				id: team.apiKey._id,
				status: ApiKeyStatus.REVOKED,
				revokedBy: team.developer._id,
			});
			expect(res.body.data.revokedAt).toEqual(expect.any(String));

			const auth = await probe(team.apiKeySecret);
			expect(auth.status).toBe(401);
			expect(auth.body.error.code).toBe('API_KEY_REVOKED');
			expect(await ActivityLog.countDocuments({ action: ActivityActions.API_KEY_REVOKED })).toBe(1);
		});

		it('is a no-op the second time, also when two revocations race', async () => {
			const responses = await Promise.all([
				asUser(team.owner).delete(`/core/api-keys/${team.apiKey._id}`),
				asUser(team.developer).delete(`/core/api-keys/${team.apiKey._id}`),
				asUser(team.owner).delete(`/core/api-keys/${team.apiKey._id}`),
			]);
			expect(responses.map((res) => res.status)).toEqual([200, 200, 200]);
			expect(responses.every((res) => res.body.data.status === ApiKeyStatus.REVOKED)).toBe(true);
			expect(await ActivityLog.countDocuments({ action: ActivityActions.API_KEY_REVOKED })).toBe(1);
		});

		it('answers 404 for another merchant’s key and leaves it working', async () => {
			const res = await asUser(team.owner).delete(`/core/api-keys/${other.apiKey._id}`);
			expect(res.status).toBe(404);
			expect(res.body.error).toMatchObject({
				code: 'NOT_FOUND',
				details: { resource: 'ApiKey', id: other.apiKey._id },
			});
			expect((await probe(other.apiKeySecret)).status).toBe(200);
		});

		it('is refused to an analyst', async () => {
			const res = await asUser(team.analyst).delete(`/core/api-keys/${team.apiKey._id}`);
			expect(res.status).toBe(403);
			expect((await ApiKey.findById(team.apiKey._id).lean()).status).toBe(ApiKeyStatus.ACTIVE);
		});

		it('lets an admin revoke any key and answers 404 for an unknown one', async () => {
			const res = await asUser(admin).delete(`/core/api-keys/${other.apiKey._id}`);
			expect(res.status).toBe(200);
			expect(res.body.data.status).toBe(ApiKeyStatus.REVOKED);

			const unknown = await asUser(admin).delete('/core/api-keys/key_doesnotexist000000000');
			expect(unknown.status).toBe(404);
		});
	});

	describe('POST /core/api-keys/:keyId/rotate', () => {
		it('issues a new key and keeps the old one alive for the grace period', async () => {
			const before = Date.now();
			const res = await asUser(team.developer).post(`/core/api-keys/${team.apiKey._id}/rotate`).send({});

			expect(res.status).toBe(201);
			const fresh = res.body.data;
			expect(fresh).toMatchObject({
				name: team.apiKey.name,
				rotatedFromId: team.apiKey._id,
				status: ApiKeyStatus.ACTIVE,
			});
			expect(fresh.id).not.toBe(team.apiKey._id);
			expect(fresh.secret).toMatch(/^pf_sk_/);

			const old = await ApiKey.findById(team.apiKey._id).lean();
			expect(old.status).toBe(ApiKeyStatus.ACTIVE);
			const graceMs = old.expiresAt.getTime() - before;
			expect(graceMs).toBeGreaterThanOrEqual(config.apiKeys.rotationGraceMs - 1000);
			expect(graceMs).toBeLessThanOrEqual(config.apiKeys.rotationGraceMs + 5000);

			expect((await probe(team.apiKeySecret)).status).toBe(200);
			expect((await probe(fresh.secret)).status).toBe(200);

			const entry = await ActivityLog.findOne({ action: ActivityActions.API_KEY_ROTATED }).lean();
			expect(entry).toMatchObject({ resourceId: team.apiKey._id, metadata: { newKeyId: fresh.id } });
			expect(JSON.stringify(entry)).not.toContain(fresh.secret);
		});

		it('revokes the old key at once with expireOldInHours 0', async () => {
			const res = await asUser(team.owner)
				.post(`/core/api-keys/${team.apiKey._id}/rotate`)
				.send({ expireOldInHours: 0 });
			expect(res.status).toBe(201);

			const old = await probe(team.apiKeySecret);
			expect(old.status).toBe(401);
			expect(old.body.error.code).toBe('API_KEY_REVOKED');
			expect((await probe(res.body.data.secret)).status).toBe(200);
		});

		it('refuses an expired key with 401 API_KEY_EXPIRED once the grace period is over', async () => {
			const res = await asUser(team.owner)
				.post(`/core/api-keys/${team.apiKey._id}/rotate`)
				.send({ expireOldInHours: 1 });
			expect(res.status).toBe(201);
			// Time travel: the grace period ends.
			await ApiKey.updateOne({ _id: team.apiKey._id }, { $set: { expiresAt: new Date(Date.now() - 1000) } });

			const old = await probe(team.apiKeySecret);
			expect(old.status).toBe(401);
			expect(old.body.error.code).toBe('API_KEY_EXPIRED');
			expect((await probe(res.body.data.secret)).status).toBe(200);
		});

		it('never extends an expiry the key already had', async () => {
			const soon = new Date(Date.now() + 10 * 60 * 1000);
			const { apiKey } = await createApiKey(team.merchant._id, { name: 'Soon', expiresAt: soon });

			const res = await asUser(team.owner).post(`/core/api-keys/${apiKey._id}/rotate`).send({ expireOldInHours: 48 });
			expect(res.status).toBe(201);
			expect((await ApiKey.findById(apiKey._id).lean()).expiresAt.getTime()).toBe(soon.getTime());
		});

		it('rotates a key only once, also under concurrent requests', async () => {
			const responses = await Promise.all(
				Array.from({ length: 4 }, () => asUser(team.owner).post(`/core/api-keys/${team.apiKey._id}/rotate`).send({}))
			);
			const statuses = responses.map((res) => res.status).sort();
			expect(statuses).toEqual([201, 409, 409, 409]);
			expect(await ApiKey.countDocuments({ rotatedFromId: team.apiKey._id })).toBe(1);
		});

		it('refuses a revoked or expired key (409 CONFLICT)', async () => {
			const { apiKey: revoked } = await createApiKey(team.merchant._id, { status: ApiKeyStatus.REVOKED });
			const { apiKey: expired } = await createApiKey(team.merchant._id, { expiresAt: new Date(Date.now() - 1000) });

			for (const key of [revoked, expired]) {
				const res = await asUser(team.owner).post(`/core/api-keys/${key._id}/rotate`).send({});
				expect(res.status).toBe(409);
				expect(res.body.error.code).toBe('CONFLICT');
			}
		});

		it('validates the grace period', async () => {
			for (const expireOldInHours of [-1, 169, 1.5, 'soon']) {
				const res = await asUser(team.owner)
					.post(`/core/api-keys/${team.apiKey._id}/rotate`)
					.send({ expireOldInHours });
				expect(res.status).toBe(400);
			}
		});

		it('answers 404 for another merchant’s key and refuses an analyst', async () => {
			const foreign = await asUser(team.developer).post(`/core/api-keys/${other.apiKey._id}/rotate`).send({});
			expect(foreign.status).toBe(404);
			expect(await ApiKey.countDocuments({ rotatedFromId: other.apiKey._id })).toBe(0);

			const analyst = await asUser(team.analyst).post(`/core/api-keys/${team.apiKey._id}/rotate`).send({});
			expect(analyst.status).toBe(403);
		});
	});

	describe('authentication with a key', () => {
		it('stamps lastUsedAt when the key is used', async () => {
			expect((await probe(team.apiKeySecret)).status).toBe(200);
			const used = await waitFor(async () => (await ApiKey.findById(team.apiKey._id).lean()).lastUsedAt);
			expect(used).toBeInstanceOf(Date);

			const listed = await asUser(team.owner).get('/core/api-keys');
			expect(listed.body.data[0].lastUsedAt).toBe(used.toISOString());
		});

		it('refuses an unknown key and the keys of a suspended merchant', async () => {
			const unknown = await probe(`pf_sk_${'A'.repeat(40)}`);
			expect(unknown.status).toBe(401);
			expect(unknown.body.error.code).toBe('INVALID_API_KEY');

			await Merchant.updateOne({ _id: team.merchant._id }, { $set: { status: MerchantStatus.SUSPENDED } });
			const suspended = await probe(team.apiKeySecret);
			expect(suspended.status).toBe(403);
			expect(suspended.body.error.code).toBe('MERCHANT_SUSPENDED');
		});
	});
});
