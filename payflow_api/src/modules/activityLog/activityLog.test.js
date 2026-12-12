const { useTestDb, clearTestDb, createAdmin, createMerchantWithTeam, api, asUser } = require('../../../tests/helpers');
const ActivityLog = require('../../database/models/activityLog.js');
const { recordActivity } = require('../../shared/utils/activity.js');
const { systemContext } = require('../../shared/utils/context.js');
const { ActivityActions, ActivityResourceTypes } = require('../../types/activityActions.js');
const { Roles } = require('../../types/roles.js');

describe('activity log', () => {
	useTestDb();
	let admin;
	let team;
	let other;
	let teamKeyId;
	let platformEntry;

	beforeEach(async () => {
		await clearTestDb();
		admin = await createAdmin();
		team = await createMerchantWithTeam();
		other = await createMerchantWithTeam();

		// Activity of both merchants, written as the modules write it ...
		const actorOf = (user) => ({ type: 'user', id: user._id, email: user.email, role: user.role });
		const record = (user, merchant, action, resourceType, resourceId, description) =>
			recordActivity({
				ctx: { ...systemContext('req_test', 'test'), actor: actorOf(user), merchantId: merchant._id },
				action,
				resourceType,
				resourceId,
				description,
			});
		teamKeyId = 'key_test000000000000000001';
		await record(
			team.user2,
			team.merchant,
			ActivityActions.API_KEY_CREATED,
			ActivityResourceTypes.API_KEY,
			teamKeyId,
			'API key "Checkout server" created'
		);
		await record(
			team.user,
			team.merchant,
			ActivityActions.USER_UPDATED,
			ActivityResourceTypes.USER,
			team.user2._id,
			'User "Renamed" updated'
		);
		await record(
			other.user,
			other.merchant,
			ActivityActions.API_KEY_CREATED,
			ActivityResourceTypes.API_KEY,
			'key_test000000000000000002',
			'API key "Other server" created'
		);
		await api().post('/core/auth/login').send({ email: team.user.email, password: 'Wrong#Pass1' });
		// ... and one platform-level entry that belongs to no merchant.
		platformEntry = await recordActivity({
			ctx: systemContext('job_test', 'gateway.health_check'),
			action: ActivityActions.GATEWAY_HEALTH_CHECKED,
			resourceType: ActivityResourceTypes.GATEWAY,
			resourceId: 'gw_test',
			merchantId: null,
			description: 'Gateway sim_bravo checked',
		});
	});

	// Activity log is a staff tool: an admin narrows it to one merchant with X-Merchant-Id.
	const asTeam = () => asUser(admin, { merchantId: team.merchant._id });

	describe('GET /core/activity-logs', () => {
		it('shows staff scoped to a merchant the entries of that merchant only, newest first', async () => {
			const res = await asTeam().get('/core/activity-logs');

			expect(res.status).toBe(200);
			expect(res.body.data.map((entry) => entry.action)).toEqual([
				ActivityActions.AUTH_LOGIN_FAILED,
				ActivityActions.USER_UPDATED,
				ActivityActions.API_KEY_CREATED,
			]);
			expect(res.body.data.every((entry) => entry.merchantId === team.merchant._id)).toBe(true);
			expect(res.body.pagination).toEqual({ currentPage: 1, limit: 20, totalPages: 1, totalItems: 3 });
		});

		it('masks the actor email and never stores secrets', async () => {
			const res = await asTeam().get(`/core/activity-logs?resourceId=${teamKeyId}`);
			const [entry] = res.body.data;
			expect(entry.actor).toMatchObject({ type: 'user', id: team.user2._id, role: Roles.MERCHANT });
			expect(entry.actor.email).toMatch(/^.{1,2}\*\*\*@example\.test$/);
			expect(entry).toMatchObject({ resourceType: 'ApiKey', description: 'API key "Checkout server" created' });
			expect(entry.requestId).toEqual(expect.any(String));
			expect(JSON.stringify(res.body)).not.toMatch(/pf_sk_[0-9A-Za-z]{20,}/);

			const failed = await asTeam().get('/core/activity-logs?action=auth.login_failed');
			expect(failed.body.data[0].metadata).toMatchObject({ reason: 'INVALID_CREDENTIALS' });
			expect(JSON.stringify(failed.body)).not.toContain('Wrong#Pass1');
		});

		it('shows an unscoped admin everything, platform entries included', async () => {
			const all = await asUser(admin).get('/core/activity-logs?limit=100');
			expect(all.body.pagination.totalItems).toBe(5);
			expect(all.body.data.map((entry) => entry.id)).toContain(platformEntry._id);

			const scoped = await asUser(admin, { merchantId: other.merchant._id }).get('/core/activity-logs');
			expect(scoped.body.data.map((entry) => entry.action)).toEqual([ActivityActions.API_KEY_CREATED]);
		});

		it('filters by action (csv), resource, actor, text and date range', async () => {
			const byActions = await asTeam().get('/core/activity-logs?action=api_key.created,user.updated');
			expect(byActions.body.data).toHaveLength(2);

			const byType = await asTeam().get('/core/activity-logs?resourceType=User');
			expect(byType.body.data.map((entry) => entry.action).sort()).toEqual([
				ActivityActions.AUTH_LOGIN_FAILED,
				ActivityActions.USER_UPDATED,
			]);

			const byActor = await asTeam().get(`/core/activity-logs?actorId=${team.user._id}`);
			expect(byActor.body.data.map((entry) => entry.action).sort()).toEqual([
				ActivityActions.AUTH_LOGIN_FAILED,
				ActivityActions.USER_UPDATED,
			]);

			const byText = await asTeam().get('/core/activity-logs?q=CHECKOUT');
			expect(byText.body.data.map((entry) => entry.resourceId)).toEqual([teamKeyId]);

			const regexInput = await asTeam().get('/core/activity-logs?q=(.*)');
			expect(regexInput.body.data).toHaveLength(0);

			const future = new Date(Date.now() + 60_000).toISOString();
			const none = await asTeam().get(`/core/activity-logs?from=${future}`);
			expect(none.body.data).toHaveLength(0);
			const upToNow = await asTeam().get(`/core/activity-logs?to=${future}`);
			expect(upToNow.body.data).toHaveLength(3);
		});

		it('pages and sorts ascending on request', async () => {
			const first = await asTeam().get('/core/activity-logs?limit=2&sort=createdAt');
			expect(first.body.data.map((entry) => entry.action)).toEqual([
				ActivityActions.API_KEY_CREATED,
				ActivityActions.USER_UPDATED,
			]);
			expect(first.body.pagination).toEqual({ currentPage: 1, limit: 2, totalPages: 2, totalItems: 3 });
		});

		it('rejects unknown filters values and sort fields', async () => {
			expect((await asTeam().get('/core/activity-logs?action=api_key.stolen')).status).toBe(400);
			expect((await asTeam().get('/core/activity-logs?resourceType=Secret')).status).toBe(400);
			expect((await asTeam().get('/core/activity-logs?sort=action')).status).toBe(400);
			expect((await asTeam().get('/core/activity-logs?actorId=$where')).status).toBe(400);
		});

		it('is refused to merchant users, also when they name their own or another merchant', async () => {
			expect((await asUser(team.user).get('/core/activity-logs')).status).toBe(403);
			expect((await asUser(team.user2).get('/core/activity-logs')).status).toBe(403);
			expect((await asUser(team.user, { merchantId: other.merchant._id }).get('/core/activity-logs')).status).toBe(403);
			expect((await api().get('/core/activity-logs')).status).toBe(401);
		});
	});

	describe('GET /core/activity-logs/:activityId', () => {
		it('returns an entry of the own merchant', async () => {
			const entry = await ActivityLog.findOne({ resourceId: teamKeyId }).lean();
			const res = await asTeam().get(`/core/activity-logs/${entry._id}`);
			expect(res.status).toBe(200);
			expect(res.body.data).toMatchObject({ id: entry._id, action: ActivityActions.API_KEY_CREATED });
			expect(res.body.data.actor.email).toContain('***');
		});

		it('answers 404 for another merchant’s entry and for a platform entry', async () => {
			const foreign = await ActivityLog.findOne({ merchantId: other.merchant._id }).lean();
			const res = await asTeam().get(`/core/activity-logs/${foreign._id}`);
			expect(res.status).toBe(404);
			expect(res.body.error).toMatchObject({
				code: 'NOT_FOUND',
				details: { resource: 'ActivityLog', id: foreign._id },
			});

			expect((await asTeam().get(`/core/activity-logs/${platformEntry._id}`)).status).toBe(404);
		});

		it('lets an admin read any entry and refuses a merchant user', async () => {
			expect((await asUser(admin).get(`/core/activity-logs/${platformEntry._id}`)).status).toBe(200);
			const foreign = await ActivityLog.findOne({ merchantId: other.merchant._id }).lean();
			expect((await asUser(admin).get(`/core/activity-logs/${foreign._id}`)).status).toBe(200);
			expect(
				(await asUser(admin, { merchantId: team.merchant._id }).get(`/core/activity-logs/${foreign._id}`)).status
			).toBe(404);

			expect((await asUser(team.user2).get(`/core/activity-logs/${platformEntry._id}`)).status).toBe(403);
		});
	});
});
