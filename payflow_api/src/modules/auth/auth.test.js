const jwt = require('jsonwebtoken');

const {
	useTestDb,
	clearTestDb,
	createAdmin,
	createMerchantWithTeam,
	createUser,
	api,
	asUser,
	DEFAULT_PASSWORD,
} = require('../../../tests/helpers');
const config = require('../../config.js');
const { withTransaction } = require('../../database/index.js');
const ActivityLog = require('../../database/models/activityLog.js');
const Merchant = require('../../database/models/merchant.js');
const MerchantSettings = require('../../database/models/merchantSettings.js');
const User = require('../../database/models/user.js');
const { loginAccountKey, loginAccountRateLimiter } = require('../../middleware/rateLimiter.js');
const { verifyPassword } = require('../../shared/utils/crypto.js');
const { ActivityActions } = require('../../types/activityActions.js');
const { MerchantStatus, Roles, UserStatus } = require('../../types/roles.js');

const REGISTRATION = {
	merchantName: 'Blue Kettle Cafe',
	email: 'Founder@BlueKettle.example',
	password: 'Str0ng!Passw0rd',
	name: 'Asha Rao',
};

const withToken = (token) => ({ Authorization: `Bearer ${token}` });
const login = (email, password) => api().post('/core/auth/login').send({ email, password });

describe('auth', () => {
	useTestDb();

	beforeEach(async () => {
		await clearTestDb();
	});

	describe('POST /core/auth/register', () => {
		it('creates the merchant, its default settings and the owner, and signs the owner in', async () => {
			const res = await api().post('/core/auth/register').send(REGISTRATION);

			expect(res.status).toBe(201);
			expect(res.body).toMatchObject({ status: true, error: null });
			const { user, merchant, tokens, permissions } = res.body.data;
			expect(user).toMatchObject({
				email: 'founder@bluekettle.example',
				name: 'Asha Rao',
				role: Roles.OWNER,
				status: UserStatus.ACTIVE,
				merchantId: merchant.id,
			});
			expect(merchant).toEqual({
				id: expect.stringMatching(/^mer_/),
				name: 'Blue Kettle Cafe',
				slug: 'blue-kettle-cafe',
				status: MerchantStatus.ACTIVE,
			});
			expect(tokens).toMatchObject({ tokenType: 'Bearer', expiresIn: config.jwt.accessTtlSec });
			expect(permissions).toContainEqual({
				parentLabel: 'Settings',
				childLabel: 'Users',
				canView: true,
				canWrite: true,
			});
			expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|Str0ng!Passw0rd/);

			const storedUser = await User.findById(user.id).select('+passwordHash').lean();
			expect(storedUser.passwordHash).not.toBe(REGISTRATION.password);
			expect(await verifyPassword(REGISTRATION.password, storedUser.passwordHash)).toBe(true);
			const storedMerchant = await Merchant.findById(merchant.id).lean();
			expect(storedMerchant).toMatchObject({ contactEmail: 'founder@bluekettle.example', status: 'ACTIVE' });
			const settings = await MerchantSettings.findOne({ merchantId: merchant.id }).lean();
			expect(settings).toMatchObject({
				defaultCurrency: 'INR',
				captureMode: 'auto',
				routing: { defaultStrategy: 'SUCCESS_RATE', enabledGateways: [], fallbackEnabled: true, maxAttempts: 3 },
				pricing: { platformFeeBps: config.platform.defaultFeeBps, platformFeeFixed: 0 },
			});

			const actions = (await ActivityLog.find({ merchantId: merchant.id }).lean()).map((entry) => entry.action);
			expect(actions.sort()).toEqual([ActivityActions.AUTH_REGISTERED, ActivityActions.MERCHANT_CREATED].sort());

			// The returned access token is a working session.
			const me = await api().get('/core/auth/me').set(withToken(tokens.accessToken));
			expect(me.status).toBe(200);
			expect(me.body.data.user.id).toBe(user.id);
		});

		it('rejects an invalid body without echoing the password', async () => {
			const res = await api()
				.post('/core/auth/register')
				.send({ ...REGISTRATION, password: 'alllowercase', merchantName: 'x', extra: true });

			expect(res.status).toBe(400);
			expect(res.body.error.code).toBe('VALIDATION_ERROR');
			const paths = res.body.error.details.issues.map((issue) => issue.path);
			expect(paths).toEqual(expect.arrayContaining(['merchantName', 'password', 'extra']));
			expect(JSON.stringify(res.body)).not.toContain('alllowercase');
			expect(await Merchant.countDocuments()).toBe(0);
		});

		it.each([['Short1!'], ['nouppercase1!'], ['NOLOWERCASE1!'], ['NoDigits!!'], ['NoSymbol123']])(
			'refuses the weak password %s',
			async (password) => {
				const res = await api()
					.post('/core/auth/register')
					.send({ ...REGISTRATION, password });
				expect(res.status).toBe(400);
				expect(res.body.error.details.issues[0].path).toBe('password');
			}
		);

		it('answers 409 EMAIL_ALREADY_EXISTS for a known email and leaves nothing behind', async () => {
			await api().post('/core/auth/register').send(REGISTRATION);

			const res = await api()
				.post('/core/auth/register')
				.send({ ...REGISTRATION, merchantName: 'Another Shop', email: 'FOUNDER@bluekettle.example' });

			expect(res.status).toBe(409);
			expect(res.body).toMatchObject({ status: false, data: null, error: { code: 'EMAIL_ALREADY_EXISTS' } });
			expect(await Merchant.countDocuments()).toBe(1);
			expect(await MerchantSettings.countDocuments()).toBe(1);
			expect(await User.countDocuments()).toBe(1);
		});

		it('lets exactly one of several simultaneous registrations of the same email through', async () => {
			const responses = await Promise.all(
				Array.from({ length: 8 }, () => api().post('/core/auth/register').send(REGISTRATION))
			);

			const statuses = responses.map((res) => res.status).sort();
			expect(statuses).toEqual([201, 409, 409, 409, 409, 409, 409, 409]);
			for (const res of responses.filter((item) => item.status === 409)) {
				expect(res.body.error.code).toBe('EMAIL_ALREADY_EXISTS');
			}
			// No half-created account: one user, one merchant, one settings document.
			expect(await User.countDocuments()).toBe(1);
			expect(await Merchant.countDocuments()).toBe(1);
			expect(await MerchantSettings.countDocuments()).toBe(1);
			const [user] = await User.find().lean();
			const [merchant] = await Merchant.find().lean();
			expect(user.merchantId).toBe(merchant._id);
		});

		it('answers 409 (not 500) while a concurrent registration of the same email is slow to commit', async () => {
			// Under load the winning registration's transaction can hold the new user's email
			// uncommitted for longer than a plain transaction retry budget. The loser sees a write
			// conflict (TransientTransactionError), not a duplicate key error; it must still end in
			// 409 EMAIL_ALREADY_EXISTS once the winner commits.
			let markInserted;
			const inserted = new Promise((resolve) => {
				markInserted = resolve;
			});
			let release;
			const held = new Promise((resolve) => {
				release = resolve;
			});
			const winner = withTransaction(async (session) => {
				await User.create(
					[
						{
							email: REGISTRATION.email.toLowerCase(),
							name: 'Winner',
							role: Roles.OWNER,
							merchantId: 'mer_concurrent_winner',
							passwordHash: 'not-a-real-hash',
						},
					],
					{ session }
				);
				markInserted();
				await held;
			});
			await inserted;

			const loser = api().post('/core/auth/register').send(REGISTRATION);
			const timer = setTimeout(release, 1500);
			const [res] = await Promise.all([loser, winner]);
			clearTimeout(timer);

			expect(res.status).toBe(409);
			expect(res.body.error.code).toBe('EMAIL_ALREADY_EXISTS');
			expect(await User.countDocuments()).toBe(1);
			expect(await Merchant.countDocuments()).toBe(0);
			expect(await MerchantSettings.countDocuments()).toBe(0);
		});

		it('gives merchants that register the same name at the same time distinct slugs', async () => {
			const responses = await Promise.all(
				Array.from({ length: 6 }, (_, index) =>
					api()
						.post('/core/auth/register')
						.send({ ...REGISTRATION, email: `founder${index}@bluekettle.example` })
				)
			);

			expect(responses.map((res) => res.status)).toEqual([201, 201, 201, 201, 201, 201]);
			const slugs = responses.map((res) => res.body.data.merchant.slug);
			expect(new Set(slugs).size).toBe(6);
			for (const slug of slugs) expect(slug).toMatch(/^blue-kettle-cafe(-\d+)?$/);
		});
	});

	describe('POST /core/auth/login', () => {
		let team;

		beforeEach(async () => {
			team = await createMerchantWithTeam();
		});

		it('throttles failed sign-ins per account, however many IP addresses they come from', async () => {
			jest.replaceProperty(config.rateLimit, 'enabled', true);
			const max = config.rateLimit.authAccountMax;
			let ip = 0;
			const from = (request) => request.set('X-Forwarded-For', `203.0.113.${++ip}`);
			const attempt = (email, password) => from(api().post('/core/auth/login')).send({ email, password });

			const statuses = [];
			for (let i = 0; i < max + 3; i++) {
				// Case and spacing variants are the same account.
				const email = i % 2 === 0 ? team.owner.email : ` ${team.owner.email.toUpperCase()} `;
				statuses.push((await attempt(email, 'wrong-password-1')).status);
			}
			expect(statuses.slice(0, max)).toEqual(Array(max).fill(401));
			expect(statuses.slice(max)).toEqual([429, 429, 429]);

			// Even the right password is refused while the account is throttled ...
			const locked = await attempt(team.owner.email, DEFAULT_PASSWORD);
			expect(locked.status).toBe(429);
			expect(locked.body.error.code).toBe('RATE_LIMITED');
			// ... and other accounts are not affected.
			expect((await attempt(team.analyst.email, 'wrong-password-1')).status).toBe(401);
			expect((await attempt(team.developer.email, DEFAULT_PASSWORD)).status).toBe(200);
		});

		it('an attacker who throttles an account does not lock its user out of a network they signed in from before', async () => {
			jest.replaceProperty(config.rateLimit, 'enabled', true);
			const max = config.rateLimit.authAccountMax;
			const attempt = (ip, password) =>
				api().post('/core/auth/login').set('X-Forwarded-For', ip).send({ email: team.owner.email, password });

			// The owner signs in from the office network as usual (the network is remembered, never returned).
			const usual = await attempt('198.51.100.7', DEFAULT_PASSWORD);
			expect(usual.status).toBe(200);
			expect(JSON.stringify(usual.body)).not.toMatch(/knownLoginNetworks|198\.51\.100\.7/);
			const me = await api().get('/core/auth/me').set(withToken(usual.body.data.tokens.accessToken));
			expect(JSON.stringify(me.body)).not.toMatch(/knownLoginNetworks|198\.51\.100\.7/);

			// Somebody who knows the email floods it with wrong passwords from elsewhere.
			const flood = [];
			for (let i = 0; i < max + 2; i++) flood.push((await attempt(`203.0.113.${i + 1}`, 'wrong-password-1')).status);
			expect(flood.slice(max)).toEqual([429, 429]);
			// A new network is still refused, even with the right password (no oracle for the attacker) ...
			expect((await attempt('203.0.113.200', DEFAULT_PASSWORD)).status).toBe(429);
			// ... but the owner, from the network they signed in from before, is not locked out.
			expect((await attempt('198.51.100.7', DEFAULT_PASSWORD)).status).toBe(200);
			// Failures from that network are still throttled, in their own bucket.
			const own = [];
			for (let i = 0; i < max + 1; i++) own.push((await attempt('198.51.100.7', 'wrong-password-1')).status);
			expect(own.slice(0, max)).toEqual(Array(max).fill(401));
			expect(own[max]).toBe(429);
		});

		it('requests that never check a password do not count against the account, and their keys stay small', async () => {
			jest.replaceProperty(config.rateLimit, 'enabled', true);
			const max = config.rateLimit.authAccountMax;
			const statuses = [];
			for (let i = 0; i < max + 2; i++) {
				const res = await api()
					.post('/core/auth/login')
					.set('X-Forwarded-For', `192.0.2.${i + 1}`)
					.send({ email: team.analyst.email });
				statuses.push(res.status);
			}
			expect(statuses).toEqual(Array(max + 2).fill(400));
			const wrong = await api()
				.post('/core/auth/login')
				.set('X-Forwarded-For', '192.0.2.200')
				.send({ email: team.analyst.email, password: 'wrong-password-1' });
			expect(wrong.status).toBe(401);

			// An oversized "email" is a validation error: it is never stored as a limiter key.
			const huge = `${'a'.repeat(60 * 1024)}@example.test`;
			const res = await api()
				.post('/core/auth/login')
				.set('X-Forwarded-For', '192.0.2.201')
				.send({ email: huge, password: 'wrong-password-1' });
			expect(res.status).toBe(400);
			expect(await loginAccountRateLimiter.getKey(`login:${huge}`)).toBeUndefined();
			const key = await loginAccountKey({
				ip: '192.0.2.202',
				body: { email: team.analyst.email, password: 'x' },
			});
			expect(key.length).toBeLessThanOrEqual(100);
			expect(key).not.toContain(team.analyst.email);
		});

		it('signs a user in and stamps lastLoginAt', async () => {
			const res = await login(team.owner.email.toUpperCase(), DEFAULT_PASSWORD);

			expect(res.status).toBe(200);
			expect(res.body.data.user).toMatchObject({ id: team.owner._id, role: Roles.OWNER });
			expect(res.body.data.user.lastLoginAt).toEqual(expect.any(String));
			expect(res.body.data.merchant).toMatchObject({ id: team.merchant._id, slug: team.merchant.slug });
			expect(res.body.data.tokens.accessToken).toEqual(expect.any(String));
			expect(res.body.data.tokens.refreshToken).toEqual(expect.any(String));
			expect(JSON.stringify(res.body)).not.toContain('passwordHash');

			const stored = await User.findById(team.owner._id).lean();
			expect(stored.lastLoginAt).toBeInstanceOf(Date);
			const entry = await ActivityLog.findOne({ action: ActivityActions.AUTH_LOGIN }).lean();
			expect(entry).toMatchObject({ merchantId: team.merchant._id, actor: { type: 'user', id: team.owner._id } });
		});

		it('returns the permissions of the role (an analyst only reads)', async () => {
			const res = await login(team.analyst.email, DEFAULT_PASSWORD);

			const transactions = res.body.data.permissions.find(
				(entry) => entry.parentLabel === 'Payments' && entry.childLabel === 'Transactions'
			);
			expect(transactions).toEqual({
				parentLabel: 'Payments',
				childLabel: 'Transactions',
				canView: true,
				canWrite: false,
			});
			expect(res.body.data.permissions.some((entry) => entry.childLabel === 'API Keys')).toBe(false);
		});

		it('signs a platform admin in without a merchant, also with an internal email domain', async () => {
			await createAdmin({ email: 'admin@payflow.local' });

			const res = await login('admin@payflow.local', DEFAULT_PASSWORD);

			expect(res.status).toBe(200);
			expect(res.body.data.merchant).toBeNull();
			expect(res.body.data.user).toMatchObject({ role: Roles.ADMIN, merchantId: null });
		});

		it('answers a wrong password and an unknown email identically (401 INVALID_CREDENTIALS)', async () => {
			const wrongPassword = await login(team.owner.email, 'Wrong@12345');
			const unknownEmail = await login('nobody@example.test', DEFAULT_PASSWORD);

			for (const res of [wrongPassword, unknownEmail]) {
				expect(res.status).toBe(401);
				expect(res.body).toMatchObject({ status: false, data: null, error: { code: 'INVALID_CREDENTIALS' } });
			}
			expect(wrongPassword.body.message).toBe(unknownEmail.body.message);

			const failures = await ActivityLog.find({ action: ActivityActions.AUTH_LOGIN_FAILED }).lean();
			expect(failures).toHaveLength(2);
			// The attempted address is recorded, shortened.
			expect(failures.map((entry) => entry.metadata.email)).toEqual(
				expect.arrayContaining([expect.stringContaining('***')])
			);
			expect(JSON.stringify(failures)).not.toContain('Wrong@12345');
		});

		it('refuses a disabled user (403 USER_DISABLED)', async () => {
			await User.updateOne({ _id: team.developer._id }, { $set: { status: UserStatus.DISABLED } });

			const res = await login(team.developer.email, DEFAULT_PASSWORD);

			expect(res.status).toBe(403);
			expect(res.body.error.code).toBe('USER_DISABLED');
		});

		it('does not reveal that an account is disabled to somebody who does not know the password', async () => {
			await User.updateOne({ _id: team.developer._id }, { $set: { status: UserStatus.DISABLED } });

			const res = await login(team.developer.email, 'Wrong@12345');

			expect(res.status).toBe(401);
			expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
		});

		it('refuses the users of a suspended merchant (403 MERCHANT_SUSPENDED)', async () => {
			await Merchant.updateOne({ _id: team.merchant._id }, { $set: { status: MerchantStatus.SUSPENDED } });

			const res = await login(team.owner.email, DEFAULT_PASSWORD);

			expect(res.status).toBe(403);
			expect(res.body.error.code).toBe('MERCHANT_SUSPENDED');
		});

		it('validates the body', async () => {
			const res = await api().post('/core/auth/login').send({ email: 'not-an-email' });

			expect(res.status).toBe(400);
			expect(res.body.error.code).toBe('VALIDATION_ERROR');
			expect(res.body.error.details.issues.map((issue) => issue.path)).toEqual(['email', 'password']);
		});
	});

	describe('POST /core/auth/refresh', () => {
		let team;
		let session;

		beforeEach(async () => {
			team = await createMerchantWithTeam();
			session = (await login(team.owner.email, DEFAULT_PASSWORD)).body.data;
		});

		it('issues a new working token pair', async () => {
			const res = await api().post('/core/auth/refresh').send({ refreshToken: session.tokens.refreshToken });

			expect(res.status).toBe(200);
			expect(res.body.data.user.id).toBe(team.owner._id);
			expect(res.body.data.merchant.id).toBe(team.merchant._id);
			expect(res.body.data.permissions.length).toBeGreaterThan(0);
			const me = await api().get('/core/auth/me').set(withToken(res.body.data.tokens.accessToken));
			expect(me.status).toBe(200);
		});

		it('refuses an access token, a forged token and garbage (401 INVALID_TOKEN)', async () => {
			const forged = jwt.sign({ tv: 0, type: 'refresh' }, 'another-secret-another-secret-another', {
				issuer: config.jwt.issuer,
				subject: team.owner._id,
				expiresIn: 600,
			});

			for (const refreshToken of [session.tokens.accessToken, forged, 'garbage']) {
				const res = await api().post('/core/auth/refresh').send({ refreshToken });
				expect(res.status).toBe(401);
				expect(res.body.error.code).toBe('INVALID_TOKEN');
			}
		});

		it('refuses an expired refresh token (401 TOKEN_EXPIRED)', async () => {
			const expired = jwt.sign({ tv: 0, type: 'refresh' }, config.jwt.refreshSecret, {
				issuer: config.jwt.issuer,
				subject: team.owner._id,
				expiresIn: -10,
			});

			const res = await api().post('/core/auth/refresh').send({ refreshToken: expired });

			expect(res.status).toBe(401);
			expect(res.body.error.code).toBe('TOKEN_EXPIRED');
		});

		it('refuses the refresh token of a user who was disabled or whose merchant was suspended', async () => {
			await User.updateOne({ _id: team.owner._id }, { $set: { status: UserStatus.DISABLED } });
			const disabled = await api().post('/core/auth/refresh').send({ refreshToken: session.tokens.refreshToken });
			expect(disabled.status).toBe(403);
			expect(disabled.body.error.code).toBe('USER_DISABLED');

			await User.updateOne({ _id: team.owner._id }, { $set: { status: UserStatus.ACTIVE } });
			await Merchant.updateOne({ _id: team.merchant._id }, { $set: { status: MerchantStatus.SUSPENDED } });
			const suspended = await api().post('/core/auth/refresh').send({ refreshToken: session.tokens.refreshToken });
			expect(suspended.status).toBe(403);
			expect(suspended.body.error.code).toBe('MERCHANT_SUSPENDED');
		});

		it('refuses the refresh token of a deleted user (401 INVALID_TOKEN)', async () => {
			await User.deleteOne({ _id: team.owner._id });

			const res = await api().post('/core/auth/refresh').send({ refreshToken: session.tokens.refreshToken });

			expect(res.status).toBe(401);
			expect(res.body.error.code).toBe('INVALID_TOKEN');
		});
	});

	describe('POST /core/auth/logout', () => {
		it('ends every session of the user: access and refresh tokens stop working', async () => {
			const team = await createMerchantWithTeam();
			const first = (await login(team.owner.email, DEFAULT_PASSWORD)).body.data.tokens;
			const second = (await login(team.owner.email, DEFAULT_PASSWORD)).body.data.tokens;

			const res = await api().post('/core/auth/logout').set(withToken(first.accessToken));

			expect(res.status).toBe(200);
			expect(res.body).toMatchObject({ status: true, data: null });
			for (const tokens of [first, second]) {
				const me = await api().get('/core/auth/me').set(withToken(tokens.accessToken));
				expect(me.status).toBe(401);
				expect(me.body.error.code).toBe('INVALID_TOKEN');
				const refreshed = await api().post('/core/auth/refresh').send({ refreshToken: tokens.refreshToken });
				expect(refreshed.status).toBe(401);
				expect(refreshed.body.error.code).toBe('INVALID_TOKEN');
			}
			expect(await ActivityLog.countDocuments({ action: ActivityActions.AUTH_LOGOUT })).toBe(1);

			// Signing in again works.
			expect((await login(team.owner.email, DEFAULT_PASSWORD)).status).toBe(200);
		});

		it('needs a session', async () => {
			const res = await api().post('/core/auth/logout');
			expect(res.status).toBe(401);
			expect(res.body.error.code).toBe('UNAUTHENTICATED');
		});
	});

	describe('GET /core/auth/me', () => {
		it('returns the user, the merchant and the permissions', async () => {
			const team = await createMerchantWithTeam();

			const res = await asUser(team.developer).get('/core/auth/me');

			expect(res.status).toBe(200);
			expect(Object.keys(res.body.data).sort()).toEqual(['merchant', 'permissions', 'user']);
			expect(res.body.data.user).toMatchObject({ id: team.developer._id, role: Roles.DEVELOPER });
			expect(res.body.data.user.passwordHash).toBeUndefined();
			expect(res.body.data.merchant).toEqual({
				id: team.merchant._id,
				name: team.merchant.name,
				slug: team.merchant.slug,
				status: 'ACTIVE',
			});
			expect(res.body.data.permissions).toContainEqual({
				parentLabel: 'Settings',
				childLabel: 'API Keys',
				canView: true,
				canWrite: true,
			});
		});

		it('returns a null merchant for a platform admin', async () => {
			const admin = await createAdmin();

			const res = await asUser(admin).get('/core/auth/me');

			expect(res.status).toBe(200);
			expect(res.body.data.merchant).toBeNull();
			expect(res.body.data.permissions).toContainEqual({
				parentLabel: 'Admin',
				childLabel: 'Merchants',
				canView: true,
				canWrite: true,
			});
		});

		it('answers 401 without a token', async () => {
			const res = await api().get('/core/auth/me');
			expect(res.status).toBe(401);
			expect(res.body.error.code).toBe('UNAUTHENTICATED');
		});
	});

	describe('POST /core/auth/change-password', () => {
		const NEW_PASSWORD = 'Next#Passw0rd9';
		let user;
		let tokens;

		beforeEach(async () => {
			const team = await createMerchantWithTeam();
			user = await createUser({ merchantId: team.merchant._id, role: Roles.ANALYST });
			tokens = (await login(user.email, DEFAULT_PASSWORD)).body.data.tokens;
		});

		it('changes the password, ends the old sessions and returns fresh tokens', async () => {
			const res = await api()
				.post('/core/auth/change-password')
				.set(withToken(tokens.accessToken))
				.send({ currentPassword: DEFAULT_PASSWORD, newPassword: NEW_PASSWORD });

			expect(res.status).toBe(200);
			expect(Object.keys(res.body.data)).toEqual(['tokens']);

			const oldSession = await api().get('/core/auth/me').set(withToken(tokens.accessToken));
			expect(oldSession.status).toBe(401);
			const newSession = await api().get('/core/auth/me').set(withToken(res.body.data.tokens.accessToken));
			expect(newSession.status).toBe(200);

			expect((await login(user.email, DEFAULT_PASSWORD)).status).toBe(401);
			expect((await login(user.email, NEW_PASSWORD)).status).toBe(200);

			const entry = await ActivityLog.findOne({ action: ActivityActions.AUTH_PASSWORD_CHANGED }).lean();
			expect(entry.actor.id).toBe(user._id);
			expect(JSON.stringify(entry)).not.toContain(NEW_PASSWORD);
		});

		it('refuses a wrong current password (401 INVALID_CREDENTIALS) and keeps the session', async () => {
			const res = await api()
				.post('/core/auth/change-password')
				.set(withToken(tokens.accessToken))
				.send({ currentPassword: 'Wrong@12345', newPassword: NEW_PASSWORD });

			expect(res.status).toBe(401);
			expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
			expect((await api().get('/core/auth/me').set(withToken(tokens.accessToken))).status).toBe(200);
			expect((await login(user.email, DEFAULT_PASSWORD)).status).toBe(200);
		});

		it('refuses a weak new password and one equal to the current password', async () => {
			const weak = await api()
				.post('/core/auth/change-password')
				.set(withToken(tokens.accessToken))
				.send({ currentPassword: DEFAULT_PASSWORD, newPassword: 'weak' });
			expect(weak.status).toBe(400);
			expect(weak.body.error.details.issues[0].path).toBe('newPassword');

			const same = await api()
				.post('/core/auth/change-password')
				.set(withToken(tokens.accessToken))
				.send({ currentPassword: DEFAULT_PASSWORD, newPassword: DEFAULT_PASSWORD });
			expect(same.status).toBe(400);
			expect(same.body.error.code).toBe('VALIDATION_ERROR');
			expect(JSON.stringify(same.body)).not.toContain(DEFAULT_PASSWORD);
		});
	});
});
