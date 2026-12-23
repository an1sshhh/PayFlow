const { syncSuperAdmin, validateSuperAdmin } = require('./superAdmin.js');
const { api, clearTestDb, createAdmin, useTestDb } = require('../../../tests/helpers');
const config = require('../../config.js');
const User = require('../../database/models/user.js');
const { Roles } = require('../../types/roles.js');

describe('server-managed Super Admin', () => {
	useTestDb();
	beforeEach(async () => {
		await clearTestDb();
	});

	const login = (credentials) => api().post('/core/auth/login').send(credentials);

	it('rejects missing or invalid settings without including credentials in errors', () => {
		const original = { ...config.superAdmin };
		try {
			config.superAdmin.email = '';
			expect(validateSuperAdmin).toThrow(/SUPER_EMAIL/);
			config.superAdmin.email = ' ROOT@EXAMPLE.TEST ';
			expect(validateSuperAdmin().email).toBe('root@example.test');
			config.superAdmin.password = 'weak';
			expect(validateSuperAdmin).toThrow('SUPER_PASS is required and must meet the panel password policy');
		} finally {
			Object.assign(config.superAdmin, original);
		}
		expect(JSON.stringify(config)).not.toContain(original.password);
	});

	it('provisions once across concurrent starts and keeps existing sessions on an unchanged restart', async () => {
		const credentials = validateSuperAdmin();
		await Promise.all([syncSuperAdmin(credentials), syncSuperAdmin(credentials)]);
		const session = await login(credentials);
		expect(session.status).toBe(200);
		expect(session.body.data.user).toMatchObject({ role: Roles.SUPER_ADMIN, merchantId: null });
		await syncSuperAdmin(credentials);
		expect(await User.countDocuments({ role: Roles.SUPER_ADMIN })).toBe(1);
		const me = await api().get('/core/auth/me').auth(session.body.data.tokens.accessToken, { type: 'bearer' });
		expect(me.status).toBe(200);
	});

	it('rotates credentials in place, revoking previous access and refresh tokens', async () => {
		const credentials = validateSuperAdmin();
		await syncSuperAdmin(credentials);
		const { user, tokens } = (await login(credentials)).body.data;
		const rotated = { ...credentials, password: 'Changed#Pass42' };
		await syncSuperAdmin(rotated);
		expect((await login(credentials)).status).toBe(401);
		expect((await api().get('/core/auth/me').auth(tokens.accessToken, { type: 'bearer' })).status).toBe(401);
		expect((await api().post('/core/auth/refresh').send({ refreshToken: tokens.refreshToken })).status).toBe(401);
		expect((await login(rotated)).body.data.user.id).toBe(user.id);
		const renamed = { ...rotated, email: 'renamed@example.test' };
		await syncSuperAdmin(renamed);
		expect((await login(rotated)).status).toBe(401);
		expect((await login(renamed)).body.data.user.id).toBe(user.id);
	});

	it('never takes over an ordinary account with the configured address', async () => {
		const credentials = validateSuperAdmin();
		const admin = await createAdmin({ email: credentials.email });
		await expect(syncSuperAdmin(credentials)).rejects.toThrow(/SUPER_EMAIL/);
		expect((await User.findById(admin._id)).role).toBe(Roles.ADMIN);
	});
});
