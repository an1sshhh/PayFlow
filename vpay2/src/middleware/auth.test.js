const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');

const { validateMerchant } = require('./apiKeyAuth.js');
const { authenticate } = require('./auth.js');
const { apiErrorHandler } = require('./errorHandler.js');
const {
	requireRole,
	requireMerchantScope,
	scopeToMerchantParam,
	merchantFilter,
	assertMerchantAccess,
} = require('./roleAccessCheck.js');
const {
	useTestDb,
	clearTestDb,
	createAdmin,
	createSuperAdmin,
	createApiKey,
	createMerchant,
	createMerchantWithTeam,
	bearer,
} = require('../../tests/helpers');
const config = require('../config.js');
const { ApiResponse } = require('../core/ApiResponse.js');
const ApiKey = require('../database/models/apiKey.js');
const Merchant = require('../database/models/merchant.js');
const User = require('../database/models/user.js');
const { buildContext } = require('../shared/utils/context.js');
const { signRefreshToken } = require('../shared/utils/jwt.js');
const { sleep } = require('../shared/utils/sleep.js');
const { ApiKeyStatus, MerchantStatus, Roles, RoleSets, UserStatus } = require('../types/roles.js');

function buildApp() {
	const app = express();
	app.use(express.json());

	const echo = (req, res) =>
		ApiResponse.success(res, {
			user: req.user ?? null,
			actor: req.actor,
			merchantId: req.merchantId ?? null,
			apiKey: req.apiKey ?? null,
			filter: merchantFilter(req),
			ctx: buildContext(req),
		});

	app.get('/api/whoami', validateMerchant, echo);

	app.get('/core/whoami', authenticate, requireRole(...RoleSets.ALL), echo);
	app.post('/core/manage', authenticate, requireRole(RoleSets.STAFF), echo);
	app.post('/core/write', authenticate, requireRole(RoleSets.ALL), requireMerchantScope, echo);
	app.get('/core/super', authenticate, requireRole(RoleSets.SUPER), echo);
	app.get(
		'/core/merchants/:merchantId/settings',
		authenticate,
		requireRole(...RoleSets.ALL),
		scopeToMerchantParam(),
		echo
	);
	app.get('/core/no-auth', requireRole(...RoleSets.ALL), echo);

	app.use(apiErrorHandler);
	return app;
}

describe('authentication and access control middleware', () => {
	useTestDb();

	const app = buildApp();
	let team;
	let other;
	let admin;
	let superAdmin;

	beforeEach(async () => {
		await clearTestDb();
		[team, other, admin, superAdmin] = await Promise.all([
			createMerchantWithTeam(),
			createMerchantWithTeam(),
			createAdmin(),
			createSuperAdmin(),
		]);
	});

	describe('authenticate (panel JWT)', () => {
		it('accepts a valid access token and attaches user, actor and merchant scope', async () => {
			const res = await request(app).get('/core/whoami').set('Authorization', bearer(team.user));

			expect(res.status).toBe(200);
			expect(res.body.data.user).toEqual({
				id: team.user._id,
				email: team.user.email,
				name: team.user.name,
				role: 'merchant',
				merchantId: team.merchant._id,
				status: 'ACTIVE',
			});
			expect(res.body.data.actor).toEqual({
				type: 'user',
				id: team.user._id,
				email: team.user.email,
				role: 'merchant',
			});
			expect(res.body.data.merchantId).toBe(team.merchant._id);
			expect(res.body.data.filter).toEqual({ merchantId: team.merchant._id });
			expect(res.body.data.ctx).toMatchObject({
				merchantId: team.merchant._id,
				role: 'merchant',
				isStaff: false,
				isSuperAdmin: false,
				source: 'panel',
				idempotencyKey: null,
			});
		});

		it('rejects a request without a token with 401 UNAUTHENTICATED', async () => {
			const res = await request(app).get('/core/whoami');
			expect(res.status).toBe(401);
			expect(res.body).toMatchObject({
				status: false,
				data: null,
				error: { code: 'UNAUTHENTICATED', type: 'UNAUTHORIZED' },
			});
		});

		it('rejects malformed, wrongly signed and wrong-type tokens with 401 INVALID_TOKEN', async () => {
			const forged = jwt.sign({ role: 'admin', merchantId: null, tv: 0, type: 'access' }, 'not-the-secret', {
				issuer: config.jwt.issuer,
				subject: admin._id,
			});
			const wrongIssuer = jwt.sign({ role: 'admin', tv: 0, type: 'access' }, config.jwt.accessSecret, {
				issuer: 'someone-else',
				subject: admin._id,
			});
			const unsigned = jwt.sign({ role: 'admin', tv: 0, type: 'access' }, '', {
				algorithm: 'none',
				issuer: config.jwt.issuer,
				subject: admin._id,
			});
			const tokens = ['garbage', forged, wrongIssuer, unsigned, signRefreshToken(team.user)];

			for (const token of tokens) {
				const res = await request(app).get('/core/whoami').set('Authorization', `Bearer ${token}`);
				expect(res.status).toBe(401);
				expect(res.body.error.code).toBe('INVALID_TOKEN');
			}
		});

		it('rejects an expired token with 401 TOKEN_EXPIRED', async () => {
			const expired = jwt.sign(
				{ role: 'merchant', merchantId: team.merchant._id, tv: 0, type: 'access' },
				config.jwt.accessSecret,
				{ issuer: config.jwt.issuer, subject: team.user._id, expiresIn: -10 }
			);
			const res = await request(app).get('/core/whoami').set('Authorization', `Bearer ${expired}`);
			expect(res.status).toBe(401);
			expect(res.body.error.code).toBe('TOKEN_EXPIRED');
		});

		it('rejects a token issued before the user tokenVersion changed (logout / password change)', async () => {
			const token = bearer(team.user);
			await User.updateOne({ _id: team.user._id }, { $inc: { tokenVersion: 1 } });

			const res = await request(app).get('/core/whoami').set('Authorization', token);
			expect(res.status).toBe(401);
			expect(res.body.error.code).toBe('INVALID_TOKEN');
		});

		it('rejects a token of a deleted user', async () => {
			const token = bearer(team.user2);
			await User.deleteOne({ _id: team.user2._id });
			const res = await request(app).get('/core/whoami').set('Authorization', token);
			expect(res.status).toBe(401);
			expect(res.body.error.code).toBe('INVALID_TOKEN');
		});

		it('rejects a disabled user with 403 USER_DISABLED', async () => {
			await User.updateOne({ _id: team.user2._id }, { $set: { status: UserStatus.DISABLED } });
			const res = await request(app).get('/core/whoami').set('Authorization', bearer(team.user2));
			expect(res.status).toBe(403);
			expect(res.body.error.code).toBe('USER_DISABLED');
		});

		it('rejects users of a suspended merchant with 403 MERCHANT_SUSPENDED, but not admins', async () => {
			await Merchant.updateOne({ _id: team.merchant._id }, { $set: { status: MerchantStatus.SUSPENDED } });

			const res = await request(app).get('/core/whoami').set('Authorization', bearer(team.user));
			expect(res.status).toBe(403);
			expect(res.body.error.code).toBe('MERCHANT_SUSPENDED');

			const adminRes = await request(app)
				.get('/core/whoami')
				.set('Authorization', bearer(admin))
				.set('X-Merchant-Id', team.merchant._id);
			expect(adminRes.status).toBe(200);
		});

		it('uses role and merchant from the database, not from the token claims', async () => {
			// The token says "super_admin"; the user was demoted to admin afterwards.
			const superAdmin = await createSuperAdmin();
			const token = bearer(superAdmin);
			await User.updateOne({ _id: superAdmin._id }, { $set: { role: Roles.ADMIN } });

			const res = await request(app).get('/core/super').set('Authorization', token);
			expect(res.status).toBe(403);
			expect(res.body.error.code).toBe('FORBIDDEN');
		});

		it('does not accept merchant credentials on a panel route', async () => {
			const res = await request(app)
				.get('/core/whoami')
				.set('Authorization', `Bearer ${team.apiKeySecret}`)
				.set('X-Merchant-Id', team.merchant._id)
				.set('X-Merchant-Secret', team.apiKeySecret);
			expect(res.status).toBe(401);
			expect(res.body.error.code).toBe('UNAUTHENTICATED');
		});
	});

	describe('requireRole and merchant scoping', () => {
		it('allows listed roles and denies the others with 403 FORBIDDEN', async () => {
			expect((await request(app).post('/core/manage').set('Authorization', bearer(admin))).status).toBe(200);
			expect((await request(app).post('/core/manage').set('Authorization', bearer(superAdmin))).status).toBe(200);

			for (const user of [team.user, team.user2]) {
				const res = await request(app).post('/core/manage').set('Authorization', bearer(user));
				expect(res.status).toBe(403);
				expect(res.body.error).toMatchObject({ code: 'FORBIDDEN', type: 'FORBIDDEN' });
			}

			expect((await request(app).post('/core/write').set('Authorization', bearer(team.user2))).status).toBe(200);
			expect((await request(app).get('/core/super').set('Authorization', bearer(superAdmin))).status).toBe(200);
			expect((await request(app).get('/core/super').set('Authorization', bearer(admin))).status).toBe(403);
			expect((await request(app).get('/core/super').set('Authorization', bearer(team.user))).status).toBe(403);
		});

		it('answers 401 when used without authenticate', async () => {
			const res = await request(app).get('/core/no-auth');
			expect(res.status).toBe(401);
		});

		it('forbids a merchant user from naming another merchant by header or query', async () => {
			const byHeader = await request(app)
				.get('/core/whoami')
				.set('Authorization', bearer(team.user))
				.set('X-Merchant-Id', other.merchant._id);
			expect(byHeader.status).toBe(403);
			expect(byHeader.body.error.code).toBe('FORBIDDEN');

			const byQuery = await request(app)
				.get(`/core/whoami?merchantId=${other.merchant._id}`)
				.set('Authorization', bearer(team.user2));
			expect(byQuery.status).toBe(403);

			// Naming their own merchant is fine.
			const own = await request(app)
				.get(`/core/whoami?merchantId=${team.merchant._id}`)
				.set('Authorization', bearer(team.user2));
			expect(own.status).toBe(200);
			expect(own.body.data.merchantId).toBe(team.merchant._id);
		});

		it('lets an admin work across all merchants or select one', async () => {
			const all = await request(app).get('/core/whoami').set('Authorization', bearer(admin));
			expect(all.status).toBe(200);
			expect(all.body.data.merchantId).toBeNull();
			expect(all.body.data.filter).toEqual({});
			expect(all.body.data.ctx).toMatchObject({ isStaff: true, isSuperAdmin: false, role: 'admin', merchantId: null });

			const byHeader = await request(app)
				.get('/core/whoami')
				.set('Authorization', bearer(admin))
				.set('X-Merchant-Id', other.merchant._id);
			expect(byHeader.body.data.merchantId).toBe(other.merchant._id);
			expect(byHeader.body.data.filter).toEqual({ merchantId: other.merchant._id });

			const byQuery = await request(app)
				.get(`/core/whoami?merchantId=${team.merchant._id}`)
				.set('Authorization', bearer(admin));
			expect(byQuery.body.data.merchantId).toBe(team.merchant._id);
		});

		it('answers 404 MERCHANT_NOT_FOUND when staff name an unknown merchant', async () => {
			const res = await request(app)
				.get('/core/whoami')
				.set('Authorization', bearer(superAdmin))
				.set('X-Merchant-Id', 'mer_doesnotexist');
			expect(res.status).toBe(404);
			expect(res.body.error.code).toBe('MERCHANT_NOT_FOUND');
		});

		it('requireMerchantScope: an admin must select a merchant, merchant users always have one', async () => {
			const unscoped = await request(app).post('/core/write').set('Authorization', bearer(admin));
			expect(unscoped.status).toBe(400);
			expect(unscoped.body.error.code).toBe('MERCHANT_REQUIRED');

			const scoped = await request(app)
				.post('/core/write')
				.set('Authorization', bearer(admin))
				.set('X-Merchant-Id', team.merchant._id);
			expect(scoped.status).toBe(200);

			expect((await request(app).post('/core/write').set('Authorization', bearer(team.user))).status).toBe(200);
		});

		it('scopeToMerchantParam: the path merchant is the scope; other merchants are forbidden to non-admins', async () => {
			const own = await request(app)
				.get(`/core/merchants/${team.merchant._id}/settings`)
				.set('Authorization', bearer(team.user));
			expect(own.status).toBe(200);
			expect(own.body.data.merchantId).toBe(team.merchant._id);

			const foreign = await request(app)
				.get(`/core/merchants/${other.merchant._id}/settings`)
				.set('Authorization', bearer(team.user));
			expect(foreign.status).toBe(403);

			const asAdmin = await request(app)
				.get(`/core/merchants/${other.merchant._id}/settings`)
				.set('Authorization', bearer(admin));
			expect(asAdmin.status).toBe(200);
			expect(asAdmin.body.data.merchantId).toBe(other.merchant._id);
		});

		it('assertMerchantAccess hides resources of other merchants behind a 404', () => {
			expect(() => assertMerchantAccess({ merchantId: 'mer_a' }, 'mer_a', 'Payment', 'pay_1')).not.toThrow();
			expect(() => assertMerchantAccess({ merchantId: null }, 'mer_b', 'Payment', 'pay_1')).not.toThrow();
			expect(() => assertMerchantAccess({ merchantId: 'mer_a' }, 'mer_b', 'Payment', 'pay_1')).toThrow(
				expect.objectContaining({ statusCode: 404, code: 'NOT_FOUND', message: 'Payment not found' })
			);
		});
	});

	describe('validateMerchant (X-Merchant-Id + X-Merchant-Secret)', () => {
		const whoami = (merchantId, secret) =>
			request(app).get('/api/whoami').set('X-Merchant-Id', merchantId).set('X-Merchant-Secret', secret);

		/** The 401 every wrong credential gets: same code, same message. */
		async function expectInvalid(merchantId, secret) {
			const res = await whoami(merchantId, secret);
			expect(res.status).toBe(401);
			expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
			expect(res.body.message).toBe('The merchant credentials are invalid');
		}

		it('accepts the MID with its secret and attaches merchant, key and actor', async () => {
			const res = await whoami(team.merchant._id, team.apiKeySecret);

			expect(res.status).toBe(200);
			expect(res.body.data.merchantId).toBe(team.merchant._id);
			expect(res.body.data.actor).toEqual({ type: 'api_key', id: team.apiKey._id });
			expect(res.body.data.apiKey).toEqual({
				id: team.apiKey._id,
				merchantId: team.merchant._id,
				name: team.apiKey.name,
				prefix: team.apiKey.prefix,
			});
			expect(res.body.data.user).toBeNull();
			expect(res.body.data.ctx).toMatchObject({ source: 'api', role: null, isStaff: false });
			// Nothing secret leaks into the request context.
			expect(JSON.stringify(res.body)).not.toContain(team.apiKeySecret);
		});

		it('stamps lastUsedAt', async () => {
			expect((await whoami(team.merchant._id, team.apiKeySecret)).status).toBe(200);

			let stored = null;
			for (let i = 0; i < 500 && !stored?.lastUsedAt; i++) {
				await sleep(10);
				stored = await ApiKey.findById(team.apiKey._id).lean();
			}
			expect(stored.lastUsedAt).toBeInstanceOf(Date);
		});

		it('stores only the hash of the secret', async () => {
			const stored = await ApiKey.findById(team.apiKey._id).select('+keyHash').lean();
			expect(stored.keyHash).toMatch(/^[0-9a-f]{64}$/);
			expect(stored.keyHash).not.toContain(team.apiKeySecret);
			expect(team.apiKeySecret.startsWith(stored.prefix)).toBe(true);
			expect(team.apiKeySecret.endsWith(stored.last4)).toBe(true);
		});

		it('rejects a missing header with 401 UNAUTHENTICATED', async () => {
			const cases = [
				request(app).get('/api/whoami'),
				request(app).get('/api/whoami').set('X-Merchant-Id', team.merchant._id),
				request(app).get('/api/whoami').set('X-Merchant-Secret', team.apiKeySecret),
				request(app).get('/api/whoami').set('X-Merchant-Id', '  ').set('X-Merchant-Secret', team.apiKeySecret),
			];
			for (const res of await Promise.all(cases)) {
				expect(res.status).toBe(401);
				expect(res.body.error.code).toBe('UNAUTHENTICATED');
			}
		});

		it('no longer accepts X-API-Key or a Bearer secret', async () => {
			const apiKey = await request(app).get('/api/whoami').set('X-API-Key', team.apiKeySecret);
			const bearerKey = await request(app).get('/api/whoami').set('Authorization', `Bearer ${team.apiKeySecret}`);
			const withMid = await request(app)
				.get('/api/whoami')
				.set('X-Merchant-Id', team.merchant._id)
				.set('X-API-Key', team.apiKeySecret);
			for (const res of [apiKey, bearerKey, withMid]) {
				expect(res.status).toBe(401);
				expect(res.body.error.code).toBe('UNAUTHENTICATED');
			}
		});

		it('rejects unknown and malformed secrets with 401 INVALID_CREDENTIALS', async () => {
			const unknown = `pf_sk_${'A'.repeat(40)}`;
			for (const secret of [unknown, 'pf_sk_short', 'not-a-key', bearer(team.user).slice(7)]) {
				await expectInvalid(team.merchant._id, secret);
			}
		});

		it('rejects a revoked secret with 401 INVALID_CREDENTIALS', async () => {
			await ApiKey.updateOne({ _id: team.apiKey._id }, { $set: { status: ApiKeyStatus.REVOKED } });
			await expectInvalid(team.merchant._id, team.apiKeySecret);
		});

		it('rejects an expired secret with 401 INVALID_CREDENTIALS and accepts one that expires later', async () => {
			const expiredMerchant = await createMerchant();
			const expired = await createApiKey(expiredMerchant._id, { expiresAt: new Date(Date.now() - 1000) });
			await expectInvalid(expiredMerchant._id, expired.secret);

			const laterMerchant = await createMerchant();
			const later = await createApiKey(laterMerchant._id, { expiresAt: new Date(Date.now() + 60000) });
			expect((await whoami(laterMerchant._id, later.secret)).status).toBe(200);
		});

		it('rejects a secret whose merchant no longer exists with 401 INVALID_CREDENTIALS', async () => {
			await Merchant.deleteOne({ _id: team.merchant._id });
			await expectInvalid(team.merchant._id, team.apiKeySecret);
		});

		it('rejects secrets of a suspended merchant with 403 MERCHANT_SUSPENDED', async () => {
			const suspended = await createMerchant({ status: MerchantStatus.SUSPENDED });
			const key = await createApiKey(suspended._id);
			const res = await whoami(suspended._id, key.secret);
			expect(res.status).toBe(403);
			expect(res.body.error.code).toBe('MERCHANT_SUSPENDED');
		});

		it("refuses merchant A's secret with merchant B's MID: 401, neither merchant's data", async () => {
			await expectInvalid(other.merchant._id, team.apiKeySecret);
			await expectInvalid(team.merchant._id, other.apiKeySecret);

			const a = await whoami(team.merchant._id, team.apiKeySecret);
			const b = await whoami(other.merchant._id, other.apiKeySecret);
			expect(a.body.data.merchantId).toBe(team.merchant._id);
			expect(b.body.data.merchantId).toBe(other.merchant._id);
		});
	});
});
