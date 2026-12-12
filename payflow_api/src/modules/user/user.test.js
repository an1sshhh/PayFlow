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
const ActivityLog = require('../../database/models/activityLog.js');
const User = require('../../database/models/user.js');
const { ActivityActions } = require('../../types/activityActions.js');
const { Roles, UserStatus } = require('../../types/roles.js');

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
	let admin;
	let team;
	let other;

	beforeEach(async () => {
		await clearTestDb();
		admin = await createAdmin({ name: 'Platform Admin' });
		team = await createMerchantWithTeam();
		other = await createMerchantWithTeam();
	});

	describe('GET /core/users', () => {
		it('shows an owner the users of their merchant only', async () => {
			const res = await asUser(team.owner).get('/core/users?sort=email');

			expect(res.status).toBe(200);
			expect(res.body.data).toHaveLength(3);
			expect(res.body.data.every((user) => user.merchantId === team.merchant._id)).toBe(true);
			expect(res.body.data.map((user) => user.role).sort()).toEqual(['analyst', 'developer', 'owner']);
			expect(res.body.data.some((user) => 'passwordHash' in user)).toBe(false);
			expect(res.body.pagination.totalItems).toBe(3);
		});

		it('shows an unscoped admin everybody, admins included, and a scoped admin one merchant', async () => {
			const all = await asUser(admin).get('/core/users');
			expect(all.body.pagination.totalItems).toBe(7);
			expect(all.body.data.some((user) => user.role === Roles.ADMIN)).toBe(true);

			const scoped = await asUser(admin, { merchantId: other.merchant._id }).get('/core/users');
			expect(scoped.body.data.map((user) => user.merchantId)).toEqual(Array(3).fill(other.merchant._id));
		});

		it('filters by role, status and q', async () => {
			await createUser({
				merchantId: team.merchant._id,
				role: Roles.DEVELOPER,
				name: 'Zara Quill',
				status: UserStatus.DISABLED,
			});

			const developers = await asUser(team.owner).get('/core/users?role=developer');
			expect(developers.body.data).toHaveLength(2);

			const disabled = await asUser(team.owner).get('/core/users?status=DISABLED');
			expect(disabled.body.data.map((user) => user.name)).toEqual(['Zara Quill']);

			const byName = await asUser(team.owner).get('/core/users?q=quill');
			expect(byName.body.data.map((user) => user.name)).toEqual(['Zara Quill']);

			const byEmail = await asUser(team.owner).get(
				`/core/users?q=${encodeURIComponent(team.analyst.email.toUpperCase())}`
			);
			expect(byEmail.body.data.map((user) => user.id)).toEqual([team.analyst._id]);

			const regexInput = await asUser(team.owner).get('/core/users?q=.*');
			expect(regexInput.body.data).toHaveLength(0);
		});

		it('is refused to developers and analysts, and to an owner naming another merchant', async () => {
			expect((await asUser(team.developer).get('/core/users')).status).toBe(403);
			expect((await asUser(team.analyst).get('/core/users')).status).toBe(403);
			expect((await asUser(team.owner, { merchantId: other.merchant._id }).get('/core/users')).status).toBe(403);
		});

		it('rejects unknown sort fields and filter values', async () => {
			expect((await asUser(team.owner).get('/core/users?sort=passwordHash')).status).toBe(400);
			expect((await asUser(team.owner).get('/core/users?role=superuser')).status).toBe(400);
		});
	});

	describe('POST /core/users', () => {
		const body = (overrides = {}) => ({
			email: 'New.Dev@Example.test',
			name: 'New Developer',
			role: Roles.DEVELOPER,
			password: NEW_PASSWORD,
			...overrides,
		});

		it('lets an owner invite a user to their merchant, who can then sign in', async () => {
			const res = await asUser(team.owner).post('/core/users').send(body());

			expect(res.status).toBe(201);
			expect(res.body.data).toMatchObject({
				email: 'new.dev@example.test',
				name: 'New Developer',
				role: Roles.DEVELOPER,
				merchantId: team.merchant._id,
				status: UserStatus.ACTIVE,
				createdBy: team.owner._id,
				tokenVersion: 0,
			});
			expect(res.body.data).not.toHaveProperty('passwordHash');

			const signIn = await login('new.dev@example.test', NEW_PASSWORD);
			expect(signIn.status).toBe(200);
			expect(signIn.body.data.user.merchantId).toBe(team.merchant._id);

			const entry = await ActivityLog.findOne({
				action: ActivityActions.USER_CREATED,
				resourceId: res.body.data.id,
			}).lean();
			expect(entry).toMatchObject({ merchantId: team.merchant._id, actor: { id: team.owner._id } });
			expect(JSON.stringify(entry)).not.toContain(NEW_PASSWORD);
		});

		it('never lets an owner create an admin or a user of another merchant', async () => {
			const asAdmin = await asUser(team.owner)
				.post('/core/users')
				.send(body({ role: Roles.ADMIN }));
			expect(asAdmin.status).toBe(403);

			const foreign = await asUser(team.owner)
				.post('/core/users')
				.send(body({ merchantId: other.merchant._id }));
			expect(foreign.status).toBe(403);
			expect(await User.countDocuments({ email: 'new.dev@example.test' })).toBe(0);
		});

		it('requires an admin to name the merchant of a merchant role', async () => {
			const missing = await asUser(admin).post('/core/users').send(body());
			expect(missing.status).toBe(400);
			expect(missing.body.error.code).toBe('MERCHANT_REQUIRED');

			const viaHeader = await asUser(admin, { merchantId: other.merchant._id }).post('/core/users').send(body());
			expect(viaHeader.status).toBe(201);
			expect(viaHeader.body.data.merchantId).toBe(other.merchant._id);

			const viaBody = await asUser(admin)
				.post('/core/users')
				.send(body({ email: 'second@example.test', merchantId: team.merchant._id }));
			expect(viaBody.status).toBe(201);
			expect(viaBody.body.data.merchantId).toBe(team.merchant._id);

			const unknown = await asUser(admin)
				.post('/core/users')
				.send(body({ email: 'third@example.test', merchantId: 'mer_doesnotexist00000000' }));
			expect(unknown.status).toBe(404);
			expect(unknown.body.error.code).toBe('MERCHANT_NOT_FOUND');
		});

		it('lets an admin create another admin, who belongs to no merchant', async () => {
			const res = await asUser(admin)
				.post('/core/users')
				.send(body({ email: 'ops@payflow.local', role: Roles.ADMIN }));
			expect(res.status).toBe(201);
			expect(res.body.data).toMatchObject({ role: Roles.ADMIN, merchantId: null });

			const withMerchant = await asUser(admin)
				.post('/core/users')
				.send(body({ email: 'ops2@payflow.local', role: Roles.ADMIN, merchantId: team.merchant._id }));
			expect(withMerchant.status).toBe(400);
			expect(withMerchant.body.error.code).toBe('VALIDATION_ERROR');
		});

		it('answers 409 EMAIL_ALREADY_EXISTS for an email used anywhere on the platform', async () => {
			const res = await asUser(team.owner)
				.post('/core/users')
				.send(body({ email: other.developer.email.toUpperCase() }));
			expect(res.status).toBe(409);
			expect(res.body.error.code).toBe('EMAIL_ALREADY_EXISTS');
		});

		it('lets exactly one of several simultaneous invitations of the same email through', async () => {
			const responses = await Promise.all(
				Array.from({ length: 5 }, () =>
					asUser(team.owner)
						.post('/core/users')
						.send(body({ email: 'race@example.test' }))
				)
			);
			const statuses = responses.map((res) => res.status).sort();
			expect(statuses).toEqual([201, 409, 409, 409, 409]);
			expect(
				responses.filter((res) => res.status === 409).every((res) => res.body.error.code === 'EMAIL_ALREADY_EXISTS')
			).toBe(true);
			expect(await User.countDocuments({ email: 'race@example.test' })).toBe(1);
		});

		it('validates the body (weak password, unknown role, unknown field)', async () => {
			const weak = await asUser(team.owner)
				.post('/core/users')
				.send(body({ password: 'weakpassvalue' }));
			expect(weak.status).toBe(400);
			expect(weak.body.error.details.issues[0].path).toBe('password');
			expect(JSON.stringify(weak.body)).not.toContain('weakpassvalue');

			expect(
				(
					await asUser(team.owner)
						.post('/core/users')
						.send(body({ role: 'root' }))
				).status
			).toBe(400);
			expect(
				(
					await asUser(team.owner)
						.post('/core/users')
						.send(body({ tokenVersion: 3 }))
				).status
			).toBe(400);
		});

		it('is refused to developers and analysts', async () => {
			expect((await asUser(team.developer).post('/core/users').send(body())).status).toBe(403);
			expect((await asUser(team.analyst).post('/core/users').send(body())).status).toBe(403);
			expect(await User.countDocuments({ email: 'new.dev@example.test' })).toBe(0);
		});
	});

	describe('GET /core/users/:userId', () => {
		it('returns a user of the own merchant', async () => {
			const res = await asUser(team.owner).get(`/core/users/${team.developer._id}`);
			expect(res.status).toBe(200);
			expect(res.body.data).toMatchObject({ id: team.developer._id, role: Roles.DEVELOPER });
			expect(res.body.data).not.toHaveProperty('passwordHash');
		});

		it('answers 404 for a user of another merchant and for an admin', async () => {
			const foreign = await asUser(team.owner).get(`/core/users/${other.owner._id}`);
			expect(foreign.status).toBe(404);
			expect(foreign.body.error).toMatchObject({
				code: 'NOT_FOUND',
				details: { resource: 'User', id: other.owner._id },
			});

			expect((await asUser(team.owner).get(`/core/users/${admin._id}`)).status).toBe(404);
		});

		it('lets an admin read anybody, but not across the merchant they selected', async () => {
			expect((await asUser(admin).get(`/core/users/${other.analyst._id}`)).status).toBe(200);
			expect(
				(await asUser(admin, { merchantId: team.merchant._id }).get(`/core/users/${other.analyst._id}`)).status
			).toBe(404);
		});
	});

	describe('PATCH /core/users/:userId', () => {
		it('changes the role and ends the sessions of that user', async () => {
			const res = await asUser(team.owner).patch(`/core/users/${team.developer._id}`).send({ role: Roles.ANALYST });

			expect(res.status).toBe(200);
			expect(res.body.data).toMatchObject({ role: Roles.ANALYST, tokenVersion: 1 });

			const oldToken = await asUser(team.developer).get('/core/auth/me');
			expect(oldToken.status).toBe(401);
			expect(oldToken.body.error.code).toBe('INVALID_TOKEN');

			const entry = await ActivityLog.findOne({
				action: ActivityActions.USER_UPDATED,
				resourceId: team.developer._id,
			}).lean();
			expect(entry.changes).toEqual({ before: { role: Roles.DEVELOPER }, after: { role: Roles.ANALYST } });
		});

		it('renames without ending sessions', async () => {
			const res = await asUser(team.owner).patch(`/core/users/${team.analyst._id}`).send({ name: 'Renamed' });
			expect(res.status).toBe(200);
			expect(res.body.data).toMatchObject({ name: 'Renamed', tokenVersion: 0 });
			expect((await asUser(team.analyst).get('/core/auth/me')).status).toBe(200);
		});

		it('disables a user: the next request is refused with 403 USER_DISABLED', async () => {
			const res = await asUser(team.owner)
				.patch(`/core/users/${team.developer._id}`)
				.send({ status: UserStatus.DISABLED });
			expect(res.status).toBe(200);
			expect(res.body.message).toBe('User disabled');

			const reloaded = await reload(team.developer);
			const next = await asUser(reloaded).get('/core/auth/me');
			expect(next.status).toBe(403);
			expect(next.body.error.code).toBe('USER_DISABLED');

			expect(await ActivityLog.countDocuments({ action: ActivityActions.USER_DISABLED })).toBe(1);
		});

		it('never lets anybody change their own role or status', async () => {
			const role = await asUser(team.owner).patch(`/core/users/${team.owner._id}`).send({ role: Roles.DEVELOPER });
			expect(role.status).toBe(403);
			const status = await asUser(admin).patch(`/core/users/${admin._id}`).send({ status: UserStatus.DISABLED });
			expect(status.status).toBe(403);

			const name = await asUser(team.owner).patch(`/core/users/${team.owner._id}`).send({ name: 'Still Me' });
			expect(name.status).toBe(200);
		});

		it('keeps at least one active owner (409 LAST_OWNER)', async () => {
			const secondOwner = await createUser({ merchantId: team.merchant._id, role: Roles.OWNER });

			// The admin demotes one of two owners: fine. Demoting the remaining one is refused.
			const first = await asUser(admin).patch(`/core/users/${secondOwner._id}`).send({ role: Roles.DEVELOPER });
			expect(first.status).toBe(200);
			const last = await asUser(admin).patch(`/core/users/${team.owner._id}`).send({ role: Roles.DEVELOPER });
			expect(last.status).toBe(409);
			expect(last.body.error.code).toBe('LAST_OWNER');

			const disable = await asUser(admin).patch(`/core/users/${team.owner._id}`).send({ status: UserStatus.DISABLED });
			expect(disable.status).toBe(409);
			expect((await reload(team.owner)).role).toBe(Roles.OWNER);
		});

		it('never leaves a merchant without an owner when two owners demote each other at once', async () => {
			const secondOwner = await createUser({ merchantId: team.merchant._id, role: Roles.OWNER });

			const [a, b] = await Promise.all([
				asUser(team.owner).patch(`/core/users/${secondOwner._id}`).send({ role: Roles.ANALYST }),
				asUser(secondOwner).patch(`/core/users/${team.owner._id}`).send({ role: Roles.ANALYST }),
			]);
			const statuses = [a.status, b.status].sort();
			// The loser is either refused as the last owner, or no longer an owner at all
			// (its token was revoked by the role change of the winner).
			expect(statuses[0]).toBe(200);
			expect([401, 409]).toContain(statuses[1]);
			expect(
				await User.countDocuments({ merchantId: team.merchant._id, role: Roles.OWNER, status: UserStatus.ACTIVE })
			).toBe(1);
		});

		it('keeps admins and merchant roles apart', async () => {
			const promote = await asUser(team.owner).patch(`/core/users/${team.developer._id}`).send({ role: Roles.ADMIN });
			expect(promote.status).toBe(403);

			const otherAdmin = await createAdmin();
			const touchAdmin = await asUser(team.owner).patch(`/core/users/${otherAdmin._id}`).send({ name: 'x' });
			expect(touchAdmin.status).toBe(404);

			const byAdmin = await asUser(admin).patch(`/core/users/${team.developer._id}`).send({ role: Roles.ADMIN });
			expect(byAdmin.status).toBe(422);
			expect((await reload(team.developer)).role).toBe(Roles.DEVELOPER);
		});

		it('answers 404 for a user of another merchant and refuses developers and analysts', async () => {
			const foreign = await asUser(team.owner)
				.patch(`/core/users/${other.developer._id}`)
				.send({ status: UserStatus.DISABLED });
			expect(foreign.status).toBe(404);
			expect((await reload(other.developer)).status).toBe(UserStatus.ACTIVE);

			expect((await asUser(team.analyst).patch(`/core/users/${team.developer._id}`).send({ name: 'x' })).status).toBe(
				403
			);
			expect((await asUser(team.developer).patch(`/core/users/${team.analyst._id}`).send({ name: 'x' })).status).toBe(
				403
			);
		});

		it('validates the body', async () => {
			expect((await asUser(team.owner).patch(`/core/users/${team.developer._id}`).send({})).status).toBe(400);
			expect(
				(await asUser(team.owner).patch(`/core/users/${team.developer._id}`).send({ status: 'GONE' })).status
			).toBe(400);
			expect(
				(await asUser(team.owner).patch(`/core/users/${team.developer._id}`).send({ email: 'a@b.test' })).status
			).toBe(400);
		});
	});

	describe('POST /core/users/:userId/reset-password', () => {
		it('sets a new password and ends the sessions of the user', async () => {
			const res = await asUser(team.owner)
				.post(`/core/users/${team.developer._id}/reset-password`)
				.send({ newPassword: NEW_PASSWORD });

			expect(res.status).toBe(200);
			expect(res.body.data).not.toHaveProperty('passwordHash');
			expect(res.body.data.tokenVersion).toBe(1);

			expect((await asUser(team.developer).get('/core/auth/me')).status).toBe(401);
			expect((await login(team.developer.email, DEFAULT_PASSWORD)).status).toBe(401);
			expect((await login(team.developer.email, NEW_PASSWORD)).status).toBe(200);

			const entry = await ActivityLog.findOne({
				resourceId: team.developer._id,
				'metadata.passwordReset': true,
			}).lean();
			expect(entry).not.toBeNull();
			expect(JSON.stringify(entry)).not.toContain(NEW_PASSWORD);
		});

		it('answers 404 for another merchant, refuses an analyst and a weak password', async () => {
			const foreign = await asUser(team.owner)
				.post(`/core/users/${other.developer._id}/reset-password`)
				.send({ newPassword: NEW_PASSWORD });
			expect(foreign.status).toBe(404);
			expect((await login(other.developer.email, DEFAULT_PASSWORD)).status).toBe(200);

			const analyst = await asUser(team.analyst)
				.post(`/core/users/${team.developer._id}/reset-password`)
				.send({ newPassword: NEW_PASSWORD });
			expect(analyst.status).toBe(403);

			const weak = await asUser(team.owner)
				.post(`/core/users/${team.developer._id}/reset-password`)
				.send({ newPassword: 'short' });
			expect(weak.status).toBe(400);
		});
	});

	describe('DELETE /core/users/:userId', () => {
		it('deletes a user of the own merchant', async () => {
			const res = await asUser(team.owner).delete(`/core/users/${team.analyst._id}`);
			expect(res.status).toBe(200);
			expect(res.body.data).toEqual({ id: team.analyst._id });
			expect(await User.exists({ _id: team.analyst._id })).toBeNull();
			expect((await asUser(team.analyst).get('/core/auth/me')).status).toBe(401);
			expect(await ActivityLog.countDocuments({ action: ActivityActions.USER_DELETED })).toBe(1);
		});

		it('refuses deleting oneself and the last owner', async () => {
			const self = await asUser(team.owner).delete(`/core/users/${team.owner._id}`);
			expect(self.status).toBe(403);

			const last = await asUser(admin).delete(`/core/users/${team.owner._id}`);
			expect(last.status).toBe(409);
			expect(last.body.error.code).toBe('LAST_OWNER');
			expect(await User.exists({ _id: team.owner._id })).not.toBeNull();
		});

		it('answers 404 for another merchant and refuses developers and analysts', async () => {
			expect((await asUser(team.owner).delete(`/core/users/${other.analyst._id}`)).status).toBe(404);
			expect((await asUser(team.developer).delete(`/core/users/${team.analyst._id}`)).status).toBe(403);
			expect((await asUser(team.analyst).delete(`/core/users/${team.developer._id}`)).status).toBe(403);
			expect(await User.countDocuments({})).toBe(7);
		});
	});
});
