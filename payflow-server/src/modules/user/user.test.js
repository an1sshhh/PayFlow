const {
	useTestDb,
	clearTestDb,
	createAdmin,
	createMerchant,
	createMerchantWithTeam,
	createSuperAdmin,
	api,
	asUser,
	DEFAULT_PASSWORD,
} = require('../../../tests/helpers');
const ActivityLog = require('../../database/models/activityLog.js');
const User = require('../../database/models/user.js');
const { ActivityActions } = require('../../types/activityActions.js');
const { Roles, UserStatus, MerchantStatus } = require('../../types/roles.js');

const NEW_PASSWORD = 'Fresh#Pass42';

async function login(email, password) {
	return api().post('/core/auth/login').send({ email, password });
}

/** The user as stored now (tokenVersion included), usable with asUser(). */
async function reload(user) {
	return User.findById(user._id).lean();
}

describe('users', () => {
	useTestDb();
	let superAdmin;
	let admin;
	let team;
	let other;

	beforeEach(async () => {
		await clearTestDb();
		superAdmin = await createSuperAdmin({ name: 'Root' });
		admin = await createAdmin({ name: 'Platform Admin' });
		team = await createMerchantWithTeam();
		other = await createMerchantWithTeam();
	});

	const body = (overrides = {}) => ({
		email: 'New.User@Example.test',
		name: 'New User',
		role: Roles.MERCHANT,
		password: NEW_PASSWORD,
		merchantId: team.merchant._id,
		...overrides,
	});

	describe('merchant panel access', () => {
		it('enforces selected permissions on direct requests and revokes sessions on changes', async () => {
			const merchantAccess = { role: 'USER', permissions: ['transactions'] };
			const res = await asUser(admin).post('/core/users').send(body({ merchantAccess }));
			expect(res.status).toBe(201);
			const { id, email } = res.body.data;
			expect(res.body.data.merchantAccess).toEqual(merchantAccess);
			const session = (await login(email, NEW_PASSWORD)).body.data;
			expect(session.permissions.map((p) => p.childLabel)).toEqual(['Overview', 'Transactions', 'Test Payment']);
			const get = (path) => api().get(path).auth(session.tokens.accessToken, { type: 'bearer' });
			expect((await get('/core/payments')).status).toBe(200);
			for (const path of [
				'/core/ledger/transactions',
				'/core/payments/pay_123/refunds',
				'/core/webhooks/endpoints',
				'/core/merchants/' + team.merchant._id,
			]) {
				expect((await get(path)).status).toBe(403);
			}
			expect(
				(
					await api()
						.post('/core/payments/pay_123/refunds')
						.auth(session.tokens.accessToken, { type: 'bearer' })
						.send({})
				).status
			).toBe(403);
			const changed = await asUser(admin)
				.patch('/core/users/' + id)
				.send({ merchantAccess: { role: 'ADMIN', permissions: [] } });
			expect(changed.status).toBe(200);
			expect((await get('/core/payments')).status).toBe(401);
			const refreshed = (await login(email, NEW_PASSWORD)).body.data;
			expect(refreshed.user.role).toBe(Roles.MERCHANT);
			const read = (path) => api().get(path).auth(refreshed.tokens.accessToken, { type: 'bearer' });
			expect((await read('/core/ledger/transactions')).status).toBe(200);
			expect((await read('/core/users')).status).toBe(403);
			expect((await read('/core/merchants/' + other.merchant._id)).status).toBe(403);
			const restricted = await asUser(admin)
				.patch('/core/users/' + id)
				.send({ merchantAccess: { role: 'USER', permissions: [] } });
			expect(restricted.status).toBe(200);
			expect((await login(email, NEW_PASSWORD)).body.data.permissions.map((p) => p.childLabel)).toEqual(['Overview']);
		});

		it('rejects unknown permissions and prevents access settings on platform staff', async () => {
			const invalid = await asUser(admin)
				.post('/core/users')
				.send(body({ merchantAccess: { role: 'USER', permissions: ['users'] } }));
			expect(invalid.status).toBe(400);
			const staff = await asUser(superAdmin)
				.patch('/core/users/' + admin._id)
				.send({ merchantAccess: { role: 'ADMIN', permissions: [] } });
			expect(staff.status).toBe(403);
		});
	});

	describe('GET /core/users', () => {
		it('shows staff everybody, and a staff member who selected a merchant that merchant only', async () => {
			const all = await asUser(admin).get('/core/users');
			expect(all.status).toBe(200);
			expect(all.body.pagination.totalItems).toBe(6);
			expect(all.body.data.some((user) => user.role === Roles.SUPER_ADMIN)).toBe(true);
			expect(all.body.data.some((user) => 'passwordHash' in user)).toBe(false);

			const scoped = await asUser(admin, { merchantId: other.merchant._id }).get('/core/users');
			expect(scoped.body.data.map((user) => user.merchantId)).toEqual(Array(2).fill(other.merchant._id));
		});

		it('filters by role, status and q, and escapes regex input', async () => {
			await createAdmin({ name: 'Zara Quill', status: UserStatus.DISABLED });

			const admins = await asUser(admin).get('/core/users?role=admin');
			expect(admins.body.data).toHaveLength(2);
			const disabled = await asUser(admin).get('/core/users?status=DISABLED');
			expect(disabled.body.data.map((user) => user.name)).toEqual(['Zara Quill']);
			const byName = await asUser(admin).get('/core/users?q=quill');
			expect(byName.body.data.map((user) => user.name)).toEqual(['Zara Quill']);
			expect((await asUser(admin).get('/core/users?q=.*')).body.data).toHaveLength(0);
		});

		it('rejects unknown sort fields and filter values', async () => {
			expect((await asUser(admin).get('/core/users?sort=passwordHash')).status).toBe(400);
			expect((await asUser(admin).get('/core/users?role=owner')).status).toBe(400);
		});

		it('refuses a merchant user calling /core/users', async () => {
			expect((await asUser(team.user).get('/core/users')).status).toBe(403);
			expect((await asUser(team.user).post('/core/users').send(body())).status).toBe(403);
			expect((await asUser(team.user).get(`/core/users/${team.user2._id}`)).status).toBe(403);
			expect((await asUser(team.user).patch(`/core/users/${team.user2._id}`).send({ name: 'x' })).status).toBe(403);
			expect((await asUser(team.user).delete(`/core/users/${team.user2._id}`)).status).toBe(403);
		});
	});

	describe('POST /core/users', () => {
		it('admin creates a merchant user for any merchant, who can then sign in', async () => {
			const res = await asUser(admin).post('/core/users').send(body());

			expect(res.status).toBe(201);
			expect(res.body.data).toMatchObject({
				email: 'new.user@example.test',
				role: Roles.MERCHANT,
				merchantId: team.merchant._id,
				status: UserStatus.ACTIVE,
				createdBy: admin._id,
				tokenVersion: 0,
			});
			expect(res.body.data).not.toHaveProperty('passwordHash');

			const forOther = await asUser(admin)
				.post('/core/users')
				.send(body({ email: 'second@example.test', merchantId: other.merchant._id }));
			expect(forOther.status).toBe(201);

			const signIn = await login('new.user@example.test', NEW_PASSWORD);
			expect(signIn.status).toBe(200);
			expect(signIn.body.data.user.merchantId).toBe(team.merchant._id);

			const entry = await ActivityLog.findOne({
				action: ActivityActions.USER_CREATED,
				resourceId: res.body.data.id,
			}).lean();
			expect(entry).toMatchObject({ merchantId: team.merchant._id, actor: { id: admin._id } });
			expect(JSON.stringify(entry)).not.toContain(NEW_PASSWORD);
		});

		it('admin cannot create an admin or super_admin', async () => {
			for (const role of [Roles.ADMIN, Roles.SUPER_ADMIN]) {
				const res = await asUser(admin)
					.post('/core/users')
					.send(body({ role, merchantId: undefined }));
				expect(res.status).toBe(403);
				expect(res.body.error.code).toBe('FORBIDDEN');
			}
			expect(await User.countDocuments({ email: 'new.user@example.test' })).toBe(0);
		});

		it('super_admin creates an admin with no merchant', async () => {
			const res = await asUser(superAdmin)
				.post('/core/users')
				.send(body({ email: 'ops@payflow.local', role: Roles.ADMIN, merchantId: undefined }));
			expect(res.status).toBe(201);
			expect(res.body.data).toMatchObject({ role: Roles.ADMIN, merchantId: null });
		});

		it('rejects a merchant user without merchantId and a staff user with one', async () => {
			const missing = await asUser(admin)
				.post('/core/users')
				.send(body({ merchantId: undefined }));
			expect(missing.status).toBe(400);
			expect(missing.body.error.code).toBe('VALIDATION_ERROR');

			const staff = await asUser(superAdmin)
				.post('/core/users')
				.send(body({ role: Roles.ADMIN }));
			expect(staff.status).toBe(400);
			expect(staff.body.error.code).toBe('VALIDATION_ERROR');
		});

		it('answers 404 for an unknown merchant and 409 MERCHANT_SUSPENDED for a suspended one', async () => {
			const unknown = await asUser(admin)
				.post('/core/users')
				.send(body({ merchantId: 'mer_doesnotexist00000000' }));
			expect(unknown.status).toBe(404);
			expect(unknown.body.error.code).toBe('MERCHANT_NOT_FOUND');

			const suspended = await createMerchant({ status: MerchantStatus.SUSPENDED });
			const res = await asUser(admin)
				.post('/core/users')
				.send(body({ merchantId: suspended._id }));
			expect(res.status).toBe(409);
			expect(res.body.error.code).toBe('MERCHANT_SUSPENDED');
			expect(await User.countDocuments({ email: 'new.user@example.test' })).toBe(0);
		});

		it('answers 409 EMAIL_ALREADY_EXISTS, and lets exactly one simultaneous invitation through', async () => {
			const dup = await asUser(admin)
				.post('/core/users')
				.send(body({ email: other.user.email.toUpperCase() }));
			expect(dup.status).toBe(409);
			expect(dup.body.error.code).toBe('EMAIL_ALREADY_EXISTS');

			const responses = await Promise.all(
				Array.from({ length: 5 }, () =>
					asUser(admin)
						.post('/core/users')
						.send(body({ email: 'race@example.test' }))
				)
			);
			expect(responses.map((res) => res.status).sort()).toEqual([201, 409, 409, 409, 409]);
			expect(await User.countDocuments({ email: 'race@example.test' })).toBe(1);
		});

		it('validates the body (weak password, unknown role, unknown field)', async () => {
			const weak = await asUser(admin)
				.post('/core/users')
				.send(body({ password: 'weakpassvalue' }));
			expect(weak.status).toBe(400);
			expect(weak.body.error.details.issues[0].path).toBe('password');
			expect(JSON.stringify(weak.body)).not.toContain('weakpassvalue');

			expect(
				(
					await asUser(admin)
						.post('/core/users')
						.send(body({ role: 'owner' }))
				).status
			).toBe(400);
			expect(
				(
					await asUser(admin)
						.post('/core/users')
						.send(body({ tokenVersion: 3 }))
				).status
			).toBe(400);
		});
	});

	describe('GET /core/users/:userId', () => {
		it('returns any user to staff, and 404 across a selected merchant', async () => {
			const res = await asUser(admin).get(`/core/users/${other.user._id}`);
			expect(res.status).toBe(200);
			expect(res.body.data).toMatchObject({ id: other.user._id, role: Roles.MERCHANT });
			expect(res.body.data).not.toHaveProperty('passwordHash');

			expect((await asUser(admin).get(`/core/users/${superAdmin._id}`)).status).toBe(200);
			const scoped = await asUser(admin, { merchantId: team.merchant._id }).get(`/core/users/${other.user._id}`);
			expect(scoped.status).toBe(404);
			expect(scoped.body.error).toMatchObject({ code: 'NOT_FOUND', details: { resource: 'User', id: other.user._id } });
		});
	});

	describe('PATCH /core/users/:userId', () => {
		it('lets admin rename and disable a merchant user, ending sessions on disable', async () => {
			const rename = await asUser(admin).patch(`/core/users/${team.user._id}`).send({ name: 'Renamed' });
			expect(rename.status).toBe(200);
			expect(rename.body.data).toMatchObject({ name: 'Renamed', tokenVersion: 0 });
			expect((await asUser(team.user).get('/core/auth/me')).status).toBe(200);

			const res = await asUser(admin).patch(`/core/users/${team.user._id}`).send({ status: UserStatus.DISABLED });
			expect(res.status).toBe(200);
			expect(res.body.message).toBe('User disabled');
			const next = await asUser(await reload(team.user)).get('/core/auth/me');
			expect(next.status).toBe(403);
			expect(next.body.error.code).toBe('USER_DISABLED');
			expect(await ActivityLog.countDocuments({ action: ActivityActions.USER_DISABLED })).toBe(1);
		});

		it('admin cannot promote a merchant user to admin', async () => {
			for (const role of [Roles.ADMIN, Roles.SUPER_ADMIN]) {
				const res = await asUser(admin).patch(`/core/users/${team.user._id}`).send({ role });
				expect(res.status).toBe(403);
			}
			expect((await reload(team.user)).role).toBe(Roles.MERCHANT);
		});

		it('admin cannot update a staff user', async () => {
			const other_admin = await createAdmin();
			for (const target of [superAdmin, other_admin, admin]) {
				const res = await asUser(admin).patch(`/core/users/${target._id}`).send({ name: 'x' });
				expect(res.status).toBe(403);
			}
		});

		it('super_admin edits staff users and cannot move a user between staff and merchant roles', async () => {
			const rename = await asUser(superAdmin).patch(`/core/users/${admin._id}`).send({ name: 'Renamed Admin' });
			expect(rename.status).toBe(200);

			const promote = await asUser(superAdmin).patch(`/core/users/${admin._id}`).send({ role: Roles.SUPER_ADMIN });
			expect(promote.status).toBe(403);
			expect((await reload(admin)).role).toBe(Roles.ADMIN);

			const cross = await asUser(superAdmin).patch(`/core/users/${team.user._id}`).send({ role: Roles.ADMIN });
			expect(cross.status).toBe(422);
			expect((await reload(team.user)).role).toBe(Roles.MERCHANT);
		});

		it('keeps the last active super_admin (409 LAST_SUPER_ADMIN)', async () => {
			const disable = await asUser(superAdmin)
				.patch(`/core/users/${superAdmin._id}`)
				.send({ status: UserStatus.DISABLED });
			expect(disable.status).toBe(409);
			expect(disable.body.error.code).toBe('LAST_SUPER_ADMIN');
			expect(disable.body.message).toBe('At least one active Super Admin must remain');

			const demote = await asUser(superAdmin).patch(`/core/users/${superAdmin._id}`).send({ role: Roles.ADMIN });
			expect(demote.status).toBe(409);
			expect(demote.body.error.code).toBe('LAST_SUPER_ADMIN');
			expect((await reload(superAdmin)).role).toBe(Roles.SUPER_ADMIN);
		});

		it('rejects additional Super Admins in the API and the database', async () => {
			const res = await asUser(superAdmin)
				.post('/core/users')
				.send(body({ role: Roles.SUPER_ADMIN, merchantId: undefined }));
			expect(res.status).toBe(403);
			await expect(createSuperAdmin()).rejects.toMatchObject({ code: 11000 });
		});

		it('rejects Super Admin password changes and resets', async () => {
			const reset = await asUser(superAdmin)
				.post('/core/users/' + superAdmin._id + '/reset-password')
				.send({ newPassword: NEW_PASSWORD });
			expect(reset.status).toBe(403);
			const change = await asUser(superAdmin)
				.post('/core/auth/change-password')
				.send({ currentPassword: DEFAULT_PASSWORD, newPassword: NEW_PASSWORD });
			expect(change.status).toBe(403);
			expect((await reload(superAdmin)).tokenVersion).toBe(0);
		});

		it('validates the body and does not accept merchantId', async () => {
			const path = `/core/users/${team.user._id}`;
			expect((await asUser(admin).patch(path).send({})).status).toBe(400);
			expect((await asUser(admin).patch(path).send({ status: 'GONE' })).status).toBe(400);
			expect((await asUser(admin).patch(path).send({ merchantId: other.merchant._id })).status).toBe(400);
			expect((await asUser(admin).patch(path).send({ role: 'owner' })).status).toBe(400);
		});
	});

	describe('POST /core/users/:userId/reset-password', () => {
		it('lets admin reset a merchant user, ending their sessions', async () => {
			const res = await asUser(admin)
				.post(`/core/users/${team.user._id}/reset-password`)
				.send({ newPassword: NEW_PASSWORD });

			expect(res.status).toBe(200);
			expect(res.body.data).not.toHaveProperty('passwordHash');
			expect(res.body.data.tokenVersion).toBe(1);
			expect((await asUser(team.user).get('/core/auth/me')).status).toBe(401);
			expect((await login(team.user.email, DEFAULT_PASSWORD)).status).toBe(401);
			expect((await login(team.user.email, NEW_PASSWORD)).status).toBe(200);

			const entry = await ActivityLog.findOne({ resourceId: team.user._id, 'metadata.passwordReset': true }).lean();
			expect(entry).not.toBeNull();
			expect(JSON.stringify(entry)).not.toContain(NEW_PASSWORD);

			const weak = await asUser(admin)
				.post(`/core/users/${team.user2._id}/reset-password`)
				.send({ newPassword: 'short' });
			expect(weak.status).toBe(400);
		});

		it('admin cannot reset the password of a staff user; super_admin can', async () => {
			const denied = await asUser(admin)
				.post(`/core/users/${superAdmin._id}/reset-password`)
				.send({ newPassword: NEW_PASSWORD });
			expect(denied.status).toBe(403);
			expect((await reload(superAdmin)).tokenVersion).toBe(0);

			const allowed = await asUser(superAdmin)
				.post(`/core/users/${admin._id}/reset-password`)
				.send({ newPassword: NEW_PASSWORD });
			expect(allowed.status).toBe(200);
			expect((await reload(admin)).tokenVersion).toBe(1);
			expect((await login(admin.email, DEFAULT_PASSWORD)).status).toBe(401);
			expect((await login(admin.email, NEW_PASSWORD)).status).toBe(200);
		});
	});

	describe('DELETE /core/users/:userId', () => {
		it('lets admin delete a merchant user, even the last one of a merchant', async () => {
			const res = await asUser(admin).delete(`/core/users/${team.user._id}`);
			expect(res.status).toBe(200);
			expect(res.body.data).toEqual({ id: team.user._id });
			expect(await User.exists({ _id: team.user._id })).toBeNull();
			expect((await asUser(team.user).get('/core/auth/me')).status).toBe(401);
			expect(await ActivityLog.countDocuments({ action: ActivityActions.USER_DELETED })).toBe(1);

			expect((await asUser(admin).delete(`/core/users/${team.user2._id}`)).status).toBe(200);
		});

		it('admin cannot delete a staff user', async () => {
			expect((await asUser(admin).delete(`/core/users/${superAdmin._id}`)).status).toBe(403);
			expect((await asUser(admin).delete(`/core/users/${admin._id}`)).status).toBe(403);
			expect(await User.exists({ _id: superAdmin._id })).not.toBeNull();
		});

		it('keeps the last active super_admin', async () => {
			const last = await asUser(superAdmin).delete(`/core/users/${superAdmin._id}`);
			expect(last.status).toBe(409);
			expect(last.body.error.code).toBe('LAST_SUPER_ADMIN');
			expect(await User.exists({ _id: superAdmin._id })).not.toBeNull();
		});

		it('answers 404 for an unknown user', async () => {
			expect((await asUser(admin).delete('/core/users/usr_doesnotexist0000000')).status).toBe(404);
		});
	});
});
