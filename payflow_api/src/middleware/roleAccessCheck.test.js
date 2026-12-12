const express = require('express');
const request = require('supertest');

const { authenticate } = require('./auth.js');
const { apiErrorHandler } = require('./errorHandler.js');
const { requireRole, scopeToMerchantParam, isStaff } = require('./roleAccessCheck.js');
const {
	useTestDb,
	clearTestDb,
	createAdmin,
	createSuperAdmin,
	createMerchantWithTeam,
	bearer,
} = require('../../tests/helpers');
const { ApiResponse } = require('../core/ApiResponse.js');
const { buildContext } = require('../shared/utils/context.js');
const { RoleSets, StaffRoles, isStaffRole, Roles } = require('../types/roles.js');

function buildApp() {
	const app = express();
	const echo = (req, res) =>
		ApiResponse.success(res, { merchantId: req.merchantId ?? null, staff: isStaff(req), ctx: buildContext(req) });

	app.get('/all', authenticate, requireRole(RoleSets.ALL), echo);
	app.get('/super', authenticate, requireRole(RoleSets.SUPER), echo);
	app.get('/merchants/:merchantId', authenticate, requireRole(RoleSets.ALL), scopeToMerchantParam(), echo);
	app.use(apiErrorHandler);
	return app;
}

describe('roleAccessCheck', () => {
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

	const get = (path, user, headers = {}) => request(app).get(path).set('Authorization', bearer(user)).set(headers);

	it('exposes the role groups', () => {
		expect(StaffRoles).toEqual([Roles.SUPER_ADMIN, Roles.ADMIN]);
		expect(RoleSets.ALL).toEqual([Roles.SUPER_ADMIN, Roles.ADMIN, Roles.MERCHANT]);
		expect(RoleSets.STAFF).toEqual(StaffRoles);
		expect(RoleSets.SUPER).toEqual([Roles.SUPER_ADMIN]);
		expect(isStaffRole(Roles.ADMIN)).toBe(true);
		expect(isStaffRole(Roles.MERCHANT)).toBe(false);
	});

	it('admin and super_admin are unscoped: req.merchantId = X-Merchant-Id or null', async () => {
		for (const user of [admin, superAdmin]) {
			const all = await get('/all', user);
			expect(all.status).toBe(200);
			expect(all.body.data.merchantId).toBeNull();
			expect(all.body.data.staff).toBe(true);
			expect(all.body.data.ctx).toMatchObject({ isStaff: true, isSuperAdmin: user.role === Roles.SUPER_ADMIN });

			const named = await get('/all', user, { 'X-Merchant-Id': team.merchant._id });
			expect(named.body.data.merchantId).toBe(team.merchant._id);
		}
	});

	it('merchant user is pinned to own merchantId and gets 403 FORBIDDEN naming another merchant', async () => {
		const own = await get('/all', team.user);
		expect(own.status).toBe(200);
		expect(own.body.data.merchantId).toBe(team.merchant._id);
		expect(own.body.data.ctx).toMatchObject({ isStaff: false, isSuperAdmin: false });

		const header = await get('/all', team.user, { 'X-Merchant-Id': other.merchant._id });
		expect(header.status).toBe(403);
		expect(header.body.error.code).toBe('FORBIDDEN');

		const query = await get(`/all?merchantId=${other.merchant._id}`, team.user);
		expect(query.status).toBe(403);
		expect(query.body.error.code).toBe('FORBIDDEN');
	});

	it('requireRole(RoleSets.SUPER) refuses admin with 403', async () => {
		const refused = await get('/super', admin);
		expect(refused.status).toBe(403);
		expect(refused.body.error.code).toBe('FORBIDDEN');
		expect((await get('/super', superAdmin)).status).toBe(200);
		expect((await get('/super', team.user)).status).toBe(403);
	});

	it('scopeToMerchantParam lets both staff roles name any merchant', async () => {
		for (const user of [admin, superAdmin]) {
			const res = await get(`/merchants/${other.merchant._id}`, user);
			expect(res.status).toBe(200);
			expect(res.body.data.merchantId).toBe(other.merchant._id);
		}
		expect((await get(`/merchants/${team.merchant._id}`, team.user)).status).toBe(200);
		expect((await get(`/merchants/${other.merchant._id}`, team.user)).status).toBe(403);
	});
});
