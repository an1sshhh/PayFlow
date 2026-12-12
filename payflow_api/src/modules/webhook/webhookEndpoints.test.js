const {
	useTestDb,
	clearTestDb,
	createMerchantWithTeam,
	createAdmin,
	api,
	asUser,
} = require('../../../tests/helpers/index.js');
const config = require('../../config.js');
const ActivityLog = require('../../database/models/activityLog.js');
const WebhookEndpoint = require('../../database/models/webhookEndpoint.js');
const { ActivityActions } = require('../../types/activityActions.js');
const { SubscribableWebhookEventTypes } = require('../../types/webhookTypes.js');

const BASE = '/core/webhooks';
const VALID_BODY = Object.freeze({
	url: 'https://merchant.example/webhooks/payflow',
	events: ['payment.captured', 'refund.processed'],
	description: 'Order service',
});

describe('webhook endpoints (/core/webhooks/endpoints)', () => {
	useTestDb();
	let team;
	let otherTeam;
	let admin;

	beforeEach(async () => {
		await clearTestDb();
		[team, otherTeam, admin] = await Promise.all([createMerchantWithTeam(), createMerchantWithTeam(), createAdmin()]);
	});

	const createAs = (user, body = VALID_BODY, options) => asUser(user, options).post(`${BASE}/endpoints`).send(body);

	describe('GET /event-types', () => {
		it('lists the subscribable types with descriptions for every role', async () => {
			const res = await asUser(team.analyst).get(`${BASE}/event-types`);
			expect(res.status).toBe(200);
			expect(res.body.status).toBe(true);
			expect(res.body.data.map((item) => item.type)).toEqual(SubscribableWebhookEventTypes);
			expect(res.body.data.every((item) => item.description.length > 0)).toBe(true);
			expect(res.body.data.map((item) => item.type)).not.toContain('webhook.test');
		});

		it('requires authentication', async () => {
			const res = await api().get(`${BASE}/event-types`);
			expect(res.status).toBe(401);
		});
	});

	describe('POST /endpoints', () => {
		it('creates an endpoint and returns the generated secret once', async () => {
			const res = await createAs(team.owner);

			expect(res.status).toBe(201);
			expect(res.body.message).toBe('Webhook endpoint created');
			const endpoint = res.body.data;
			expect(endpoint).toMatchObject({
				merchantId: team.merchant._id,
				url: VALID_BODY.url,
				events: ['payment.captured', 'refund.processed'],
				description: 'Order service',
				status: 'ENABLED',
				consecutiveFailures: 0,
				createdBy: team.owner._id,
			});
			expect(endpoint.id).toMatch(/^whe_/);
			expect(endpoint.secret).toMatch(/^whsec_/);
			expect(endpoint.secretLast4).toBe(endpoint.secret.slice(-4));
			expect(endpoint).not.toHaveProperty('previousSecret');
			expect(endpoint).not.toHaveProperty('_id');

			const stored = await WebhookEndpoint.findById(endpoint.id).select('+secret').lean();
			expect(stored.secret).toBe(endpoint.secret);

			const activity = await ActivityLog.findOne({ action: ActivityActions.WEBHOOK_ENDPOINT_CREATED }).lean();
			expect(activity).toMatchObject({ resourceId: endpoint.id, merchantId: team.merchant._id });
			expect(JSON.stringify(activity)).not.toContain(endpoint.secret);
		});

		it('never returns the secret afterwards (get and list)', async () => {
			const created = (await createAs(team.developer)).body.data;

			const get = await asUser(team.analyst).get(`${BASE}/endpoints/${created.id}`);
			expect(get.status).toBe(200);
			expect(get.body.data).not.toHaveProperty('secret');
			expect(get.body.data.secretLast4).toBe(created.secretLast4);

			const list = await asUser(team.analyst).get(`${BASE}/endpoints`);
			expect(list.status).toBe(200);
			expect(list.body.data).toHaveLength(1);
			expect(list.body.data[0]).not.toHaveProperty('secret');
			expect(list.body.pagination).toEqual({ currentPage: 1, limit: 20, totalPages: 1, totalItems: 1 });
		});

		it('collapses a subscription containing "*" to ["*"] and orders types canonically', async () => {
			const all = await createAs(team.owner, { url: VALID_BODY.url, events: ['payment.failed', '*'] });
			expect(all.body.data.events).toEqual(['*']);

			const some = await createAs(team.owner, { url: VALID_BODY.url, events: ['refund.failed', 'payment.pending'] });
			expect(some.body.data.events).toEqual(['payment.pending', 'refund.failed']);
		});

		it('accepts a localhost http receiver outside production (configurable guard)', async () => {
			const res = await createAs(team.owner, { url: 'http://127.0.0.1:9999/hook', events: ['*'] });
			expect(res.status).toBe(201);
		});

		it('refuses unsafe targets when insecure targets are not allowed', async () => {
			jest.replaceProperty(config.webhooks, 'allowInsecureTargets', false);

			for (const url of [
				'http://merchant.example/hook',
				'https://localhost/hook',
				'https://127.0.0.1/hook',
				'https://10.1.2.3/hook',
				'https://169.254.169.254/latest/meta-data',
				'https://[::1]/hook',
				'https://intranet/hook',
				'https://user:pass@merchant.example/hook',
			]) {
				const res = await createAs(team.owner, { url, events: ['*'] });
				expect({ url, status: res.status, code: res.body.error?.code }).toEqual({
					url,
					status: 400,
					code: 'VALIDATION_ERROR',
				});
				expect(res.body.error.details.issues[0].path).toBe('url');
			}
			const okRes = await createAs(team.owner, { url: 'https://merchant.example/hook', events: ['*'] });
			expect(okRes.status).toBe(201);
		});

		it.each([
			['missing url', { events: ['*'] }, 'url'],
			['empty events', { url: VALID_BODY.url, events: [] }, 'events'],
			['unknown event type', { url: VALID_BODY.url, events: ['payment.exploded'] }, 'events.0'],
			['test event is not subscribable', { url: VALID_BODY.url, events: ['webhook.test'] }, 'events.0'],
			['ftp url', { url: 'ftp://merchant.example/x', events: ['*'] }, 'url'],
			['unknown field', { ...VALID_BODY, secret: 'whsec_mine' }, 'secret'],
		])('rejects %s with 400 VALIDATION_ERROR', async (_label, body, path) => {
			const res = await createAs(team.owner, body);
			expect(res.status).toBe(400);
			expect(res.body.error.code).toBe('VALIDATION_ERROR');
			expect(res.body.error.details.issues.map((issue) => issue.path)).toContain(path);
		});

		it('refuses the analyst role', async () => {
			const res = await createAs(team.analyst);
			expect(res.status).toBe(403);
			expect(res.body.error.code).toBe('FORBIDDEN');
		});

		it('requires an admin to select a merchant', async () => {
			const without = await createAs(admin);
			expect(without.status).toBe(400);
			expect(without.body.error.code).toBe('MERCHANT_REQUIRED');

			const withMerchant = await createAs(admin, VALID_BODY, { merchantId: team.merchant._id });
			expect(withMerchant.status).toBe(201);
			expect(withMerchant.body.data.merchantId).toBe(team.merchant._id);
		});

		it('enforces the per-merchant limit, also under concurrent creates', async () => {
			const limit = config.webhooks.maxEndpointsPerMerchant;
			const results = await Promise.all(Array.from({ length: limit + 3 }, () => createAs(team.owner)));

			const statuses = results.map((res) => res.status);
			expect(statuses.filter((status) => status === 201)).toHaveLength(limit);
			const refused = results.filter((res) => res.status !== 201);
			expect(refused).toHaveLength(3);
			for (const res of refused) {
				expect(res.status).toBe(422);
				expect(res.body.error.code).toBe('WEBHOOK_ENDPOINT_LIMIT_REACHED');
			}
			expect(await WebhookEndpoint.countDocuments({ merchantId: team.merchant._id })).toBe(limit);

			// Another merchant is not affected.
			expect((await createAs(otherTeam.owner)).status).toBe(201);
		});
	});

	describe('GET /endpoints', () => {
		it('is merchant-scoped, filters by status and lets an admin see every merchant', async () => {
			const mine = (await createAs(team.owner)).body.data;
			await createAs(otherTeam.owner);
			await asUser(team.owner).patch(`${BASE}/endpoints/${mine.id}`).send({ status: 'DISABLED' });
			await createAs(team.owner);

			const list = await asUser(team.analyst).get(`${BASE}/endpoints`);
			expect(list.body.data).toHaveLength(2);
			expect(list.body.data.every((item) => item.merchantId === team.merchant._id)).toBe(true);

			const disabled = await asUser(team.analyst).get(`${BASE}/endpoints?status=DISABLED`);
			expect(disabled.body.data.map((item) => item.id)).toEqual([mine.id]);

			const everything = await asUser(admin).get(`${BASE}/endpoints`);
			expect(everything.body.pagination.totalItems).toBe(3);

			const selected = await asUser(admin, { merchantId: otherTeam.merchant._id }).get(`${BASE}/endpoints`);
			expect(selected.body.data).toHaveLength(1);
			expect(selected.body.data[0].merchantId).toBe(otherTeam.merchant._id);
		});

		it('rejects a sort field that is not whitelisted and an unknown status', async () => {
			const sort = await asUser(team.owner).get(`${BASE}/endpoints?sort=-url`);
			expect(sort.status).toBe(400);
			expect(sort.body.error.code).toBe('VALIDATION_ERROR');

			const status = await asUser(team.owner).get(`${BASE}/endpoints?status=BROKEN`);
			expect(status.status).toBe(400);
		});

		it('forbids naming another merchant', async () => {
			const res = await asUser(team.owner, { merchantId: otherTeam.merchant._id }).get(`${BASE}/endpoints`);
			expect(res.status).toBe(403);
		});
	});

	describe('single endpoint operations', () => {
		let endpoint;
		let foreign;

		beforeEach(async () => {
			endpoint = (await createAs(team.owner)).body.data;
			foreign = (await createAs(otherTeam.owner)).body.data;
		});

		it('GET returns 404 for another merchant and for a malformed id', async () => {
			const res = await asUser(team.owner).get(`${BASE}/endpoints/${foreign.id}`);
			expect(res.status).toBe(404);
			expect(res.body.error).toMatchObject({ code: 'NOT_FOUND', details: { resource: 'WebhookEndpoint' } });

			const bad = await asUser(team.owner).get(`${BASE}/endpoints/not-an-id`);
			expect(bad.status).toBe(400);
		});

		it('PATCH updates the fields and records the change', async () => {
			const res = await asUser(team.developer)
				.patch(`${BASE}/endpoints/${endpoint.id}`)
				.send({
					url: 'https://merchant.example/v2/hooks',
					events: ['payment.failed'],
					description: null,
					status: 'DISABLED',
				});
			expect(res.status).toBe(200);
			expect(res.body.data).toMatchObject({
				url: 'https://merchant.example/v2/hooks',
				events: ['payment.failed'],
				description: '',
				status: 'DISABLED',
				secretLast4: endpoint.secretLast4,
			});
			expect(res.body.data).not.toHaveProperty('secret');

			const activity = await ActivityLog.findOne({ action: ActivityActions.WEBHOOK_ENDPOINT_UPDATED }).lean();
			expect(activity.changes.before.status).toBe('ENABLED');
			expect(activity.changes.after.status).toBe('DISABLED');
		});

		it('PATCH re-enabling an endpoint resets its failure streak', async () => {
			await WebhookEndpoint.updateOne({ _id: endpoint.id }, { $set: { status: 'DISABLED', consecutiveFailures: 7 } });
			const res = await asUser(team.owner).patch(`${BASE}/endpoints/${endpoint.id}`).send({ status: 'ENABLED' });
			expect(res.body.data).toMatchObject({ status: 'ENABLED', consecutiveFailures: 0 });
		});

		it('PATCH validates the body, refuses analysts and other merchants', async () => {
			const empty = await asUser(team.owner).patch(`${BASE}/endpoints/${endpoint.id}`).send({});
			expect(empty.status).toBe(400);
			const badStatus = await asUser(team.owner).patch(`${BASE}/endpoints/${endpoint.id}`).send({ status: 'PAUSED' });
			expect(badStatus.status).toBe(400);
			const analyst = await asUser(team.analyst).patch(`${BASE}/endpoints/${endpoint.id}`).send({ status: 'DISABLED' });
			expect(analyst.status).toBe(403);
			const other = await asUser(team.owner).patch(`${BASE}/endpoints/${foreign.id}`).send({ status: 'DISABLED' });
			expect(other.status).toBe(404);
			expect((await WebhookEndpoint.findById(foreign.id).lean()).status).toBe('ENABLED');
		});

		it('DELETE removes the endpoint and answers { id }', async () => {
			const other = await asUser(team.owner).delete(`${BASE}/endpoints/${foreign.id}`);
			expect(other.status).toBe(404);

			const res = await asUser(team.owner).delete(`${BASE}/endpoints/${endpoint.id}`);
			expect(res.status).toBe(200);
			expect(res.body.data).toEqual({ id: endpoint.id });
			expect(await WebhookEndpoint.findById(endpoint.id)).toBeNull();

			const again = await asUser(team.owner).delete(`${BASE}/endpoints/${endpoint.id}`);
			expect(again.status).toBe(404);
		});

		it('rotate-secret issues a new secret once and keeps the old one for the grace period', async () => {
			const before = Date.now();
			const res = await asUser(team.developer).post(`${BASE}/endpoints/${endpoint.id}/rotate-secret`);
			expect(res.status).toBe(200);
			expect(res.body.message).toBe('Webhook secret rotated');
			const rotated = res.body.data;
			expect(rotated.secret).toMatch(/^whsec_/);
			expect(rotated.secret).not.toBe(endpoint.secret);
			expect(rotated.secretLast4).toBe(rotated.secret.slice(-4));
			expect(rotated).not.toHaveProperty('previousSecret');
			const expiresAt = new Date(rotated.previousSecretExpiresAt).getTime();
			expect(expiresAt).toBeGreaterThanOrEqual(before + config.webhooks.secretRotationGraceMs - 1000);

			const stored = await WebhookEndpoint.findById(endpoint.id).select('+secret +previousSecret').lean();
			expect(stored.secret).toBe(rotated.secret);
			expect(stored.previousSecret).toBe(endpoint.secret);

			const activity = await ActivityLog.findOne({ action: ActivityActions.WEBHOOK_ENDPOINT_SECRET_ROTATED }).lean();
			expect(activity.resourceId).toBe(endpoint.id);
			expect(JSON.stringify(activity)).not.toContain(rotated.secret);
		});

		it('rotate-secret refuses analysts and other merchants', async () => {
			expect((await asUser(team.analyst).post(`${BASE}/endpoints/${endpoint.id}/rotate-secret`)).status).toBe(403);
			expect((await asUser(team.owner).post(`${BASE}/endpoints/${foreign.id}/rotate-secret`)).status).toBe(404);
		});
	});
});
