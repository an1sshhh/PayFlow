const HealthCheckService = require('./service.js');
const { api, useTestDb } = require('../../../tests/helpers');
const Database = require('../../database/index.js');

describe('health module', () => {
	useTestDb();

	it('GET /health reports a healthy instance in the response envelope', async () => {
		const res = await api().get('/health');

		expect(res.status).toBe(200);
		expect(res.body).toMatchObject({
			status: true,
			message: 'System is healthy',
			error: null,
			data: {
				status: 'healthy',
				service: 'payflow-server',
				environment: 'test',
				checks: {
					database: { connected: true },
					jobs: { enabled: false, workerRunning: false },
					gateways: { registered: expect.any(Array) },
					disk: { usagePercent: expect.any(Number) },
				},
			},
		});
		expect(typeof res.body.data.timestamp).toBe('string');
		expect(res.body.data.checks.database.latencyMs).toEqual(expect.any(Number));
	});

	it('GET /health/status is an alias of GET /health', async () => {
		const res = await api().get('/health/status');
		expect(res.status).toBe(200);
		expect(res.body.data.status).toBe('healthy');
	});

	it('GET /health/live answers without touching the database', async () => {
		const spy = jest.spyOn(Database, 'healthCheck');
		const res = await api().get('/health/live');

		expect(res.status).toBe(200);
		expect(res.body.data).toMatchObject({ status: 'alive', uptimeSec: expect.any(Number) });
		expect(spy).not.toHaveBeenCalled();
	});

	it('GET /health/ready is 200 when the database answers', async () => {
		const res = await api().get('/health/ready');
		expect(res.status).toBe(200);
		expect(res.body.data).toMatchObject({ status: 'ready', checks: { database: { connected: true } } });
	});

	it('answers 503 with the checks when the database is unreachable', async () => {
		jest.spyOn(Database, 'healthCheck').mockResolvedValue(false);

		const health = await api().get('/health');
		expect(health.status).toBe(503);
		expect(health.body).toMatchObject({
			status: false,
			message: 'System is unhealthy',
			data: null,
			error: {
				code: 'SERVICE_UNAVAILABLE',
				type: 'SERVICE_UNAVAILABLE',
				details: { status: 'unhealthy', checks: { database: { connected: false } } },
			},
		});

		const ready = await api().get('/health/ready');
		expect(ready.status).toBe(503);
		expect(ready.body.error.details).toMatchObject({ status: 'not_ready' });

		// Liveness is unaffected.
		expect((await api().get('/health/live')).status).toBe(200);
	});

	it('reports a full disk as unhealthy', async () => {
		jest.spyOn(HealthCheckService, 'checkDiskSpace').mockReturnValue({ usagePercent: 99, threshold: 95 });
		const res = await api().get('/health');
		expect(res.status).toBe(503);
	});

	it('sets X-Request-Id on every response and echoes a caller supplied one', async () => {
		const generated = await api().get('/health/live');
		expect(generated.headers['x-request-id']).toEqual(expect.stringMatching(/\S{8,}/));

		const supplied = await api().get('/health/live').set('X-Request-Id', 'req-from-client-123');
		expect(supplied.headers['x-request-id']).toBe('req-from-client-123');
	});

	it('sends security headers and no X-Powered-By', async () => {
		const res = await api().get('/health/live');
		expect(res.headers['x-powered-by']).toBeUndefined();
		expect(res.headers['x-content-type-options']).toBe('nosniff');
	});

	it('tolerates repeated query parameters', async () => {
		const res = await api().get('/health/live?x=1&x=2');
		expect(res.status).toBe(200);
	});
});

describe('API documentation', () => {
	it('GET /docs/openapi.json serves the merged OpenAPI document', async () => {
		const res = await api().get('/docs/openapi.json');

		expect(res.status).toBe(200);
		expect(res.body.openapi).toMatch(/^3\./);
		expect(res.body.info.title).toBe('PayFlow API');
		expect(res.body.paths['/health']).toBeDefined();
		expect(res.body.components.securitySchemes).toMatchObject({
			MerchantIdAuth: { type: 'apiKey', in: 'header', name: 'X-Merchant-Id' },
			MerchantSecretAuth: { type: 'apiKey', in: 'header', name: 'X-Merchant-Secret' },
			BearerAuth: { type: 'http', scheme: 'bearer' },
		});
	});

	it('GET /docs serves the Swagger UI page', async () => {
		const res = await api().get('/docs/');
		expect(res.status).toBe(200);
		expect(res.headers['content-type']).toMatch(/text\/html/);
		expect(res.text).toContain('swagger-ui');
	});
});
