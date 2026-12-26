const fs = require('fs');
const os = require('os');
const path = require('path');

// Small limits for this file, set before src/config.js is loaded.
process.env.RATE_LIMIT_MAX = '6';
process.env.RATE_LIMIT_MERCHANT_MAX = '2';

const { registerRazorpayMock } = require('./fixtures/razorpayMock');
const {
	useTestDb,
	api,
	asMerchant,
	createMerchantWithTeam,
	createRazorpayGateway,
	restoreGateways,
} = require('./helpers');
const config = require('../src/config.js');
const AppLogger = require('../src/shared/loggers/AppLogger.js');
const WinstonLogger = require('../src/shared/loggers/WinstonLogger.js');
const { StepStatus } = require('../src/types/stepStatus.js');

/** The middleware order of app.js (docs/CONTRACT.md 1.2): request id, CORS, limiter, parsers, logger. */
describe('request pipeline', () => {
	useTestDb();

	let ip = 0;
	let team;
	let logged;

	beforeAll(async () => {
		await createRazorpayGateway();
		team = await createMerchantWithTeam();
	});
	beforeEach(() => {
		ip++;
		logged = [];
		for (const level of ['info', 'warn', 'error']) {
			jest.spyOn(AppLogger, level).mockImplementation((data, raw) => logged.push({ level, data, raw }));
		}
	});

	const badBody = () =>
		api()
			.post('/core/auth/login?token=179.abc')
			.set('X-Forwarded-For', `198.51.100.${ip}`)
			.set('Origin', config.corsOrigins[0])
			.set('Content-Type', 'application/json')
			.send('{"email": ');

	it('a body that cannot be parsed is answered with a request id and CORS headers, and logged', async () => {
		const res = await badBody().expect(400);
		expect(res.headers['x-request-id']).toMatch(/^[\w-]{8,64}$/);
		expect(res.headers['access-control-allow-origin']).toBe(config.corsOrigins[0]);
		expect(logged.map(({ data }) => data)).toEqual([
			expect.objectContaining({
				step: StepStatus.REQUEST_REJECTED,
				reqId: res.headers['x-request-id'],
				apiEndPoint: 'POST /core/auth/login',
				statusCode: 400,
			}),
		]);
	});

	it('unreadable bodies are rate limited; the refused request stays visible in the log', async () => {
		jest.replaceProperty(config.rateLimit, 'enabled', true);
		for (let i = 0; i < config.rateLimit.max; i++) await badBody().expect(400);
		logged.length = 0;
		const res = await badBody().expect(429);
		expect(res.headers['x-request-id']).toBeTruthy();
		expect(res.headers['access-control-allow-origin']).toBe(config.corsOrigins[0]);
		expect(logged[0]).toMatchObject({
			level: 'warn',
			data: {
				step: StepStatus.RATE_LIMIT_EXCEEDED,
				reqId: res.headers['x-request-id'],
				apiEndPoint: 'POST /core/auth/login',
			},
		});
	});

	it('the merchant API is limited per merchant, across addresses and both routers', async () => {
		jest.replaceProperty(config.rateLimit, 'enabled', true);
		const other = await createMerchantWithTeam();
		const get = (who, url, address) =>
			asMerchant(who.merchant._id, who.apiKeySecret).get(url).set('X-Forwarded-For', address);
		await get(team, '/api/v1/payments', '192.0.2.1').expect(200);
		await get(team, '/api/v1/refunds', '192.0.2.2').expect(200);
		const limited = await get(team, '/api/v1/payments', '192.0.2.3').expect(429);
		expect(limited.body.error).toMatchObject({ code: 'RATE_LIMITED', details: { limit: 2 } });
		await get(other, '/api/v1/payments', '192.0.2.3').expect(200);
	});

	it('the create-payment log line does not hold a working checkout link', async () => {
		const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'payflow-pipeline-'));
		const sink = new WinstonLogger({ directory, fileName: 'test' });
		for (const level of ['info', 'warn', 'error']) {
			AppLogger[level].mockImplementation((data, raw) => sink[level](data, raw));
		}
		registerRazorpayMock();
		try {
			const res = await asMerchant(team.merchant._id, team.apiKeySecret)
				.post('/api/v1/payments')
				.send({ amount: 300000, currency: 'INR', method: 'card', customer: { email: 'asha.rao@example.com' } });
			expect(res.status).toBe(200);
			const token = new URL(res.body.ref_link).searchParams.get('token');
			await api().get(`/checkout/${res.body.transaction_id}?token=${token}`).expect(200);
			await sink.close();

			const log = fs
				.readdirSync(directory)
				.filter((name) => name.endsWith('.log'))
				.map((name) => fs.readFileSync(path.join(directory, name), 'utf8'))
				.join('');
			expect(log).toContain(`/checkout/${res.body.transaction_id}?token=***`);
			expect(log).not.toContain(token);
			expect(log).not.toContain('asha.rao');
		} finally {
			restoreGateways();
			await sink.close();
			fs.rmSync(directory, { recursive: true, force: true });
		}
	});
});
