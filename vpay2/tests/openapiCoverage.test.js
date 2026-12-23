/**
 * Every route the API serves is documented at /docs, and every documented operation exists.
 * Walks the Express routers mounted in src/app.js and compares their method + path pairs with the
 * merged OpenAPI document (src/docs/openapi.yaml + src/docs/paths/*.yaml).
 */
const { api } = require('./helpers');
const { buildOpenApiDocument } = require('../src/docs/index.js');

// Mount -> router file, exactly as src/app.js mounts them (health and docs included).
const MOUNTS = [
	['/health', '../src/modules/health/route.js'],
	['/api/v1/payments', '../src/modules/payment/apiRoute.js'],
	['/api/v1/refunds', '../src/modules/refund/apiRoute.js'],
	['/core/auth', '../src/modules/auth/route.js'],
	['/core/merchants', '../src/modules/merchant/route.js'],
	['/core/users', '../src/modules/user/route.js'],
	['/core/activity-logs', '../src/modules/activityLog/route.js'],
	['/core/gateways', '../src/modules/gateway/route.js'],
	['/core/routing', '../src/modules/routing/route.js'],
	['/core/status-codes', '../src/modules/statusCode/route.js'],
	['/core/payment-methods', '../src/modules/paymentMethod/route.js'],
	['/core/payments', '../src/modules/payment/route.js'],
	['/core/refunds', '../src/modules/refund/route.js'],
	['/core/webhooks', '../src/modules/webhook/route.js'],
	['/core/ledger', '../src/modules/ledger/route.js'],
	['/core/settlements', '../src/modules/settlement/route.js'],
	['/core/reconciliation', '../src/modules/reconciliation/route.js'],
	['/core/dashboard', '../src/modules/dashboard/route.js'],
	['/webhooks', '../src/modules/webhook/inboundRoute.js'],
	['/checkout', '../src/modules/checkout/route.js'],
];

const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete'];

/** `/:paymentId/refunds` under `/core/payments` -> `/core/payments/{paymentId}/refunds` */
function toOpenApiPath(mount, routePath) {
	const joined = routePath === '/' ? mount : `${mount}${routePath}`;
	return joined.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
}

function servedOperations() {
	const operations = [];
	for (const [mount, file] of MOUNTS) {
		const router = require(file);
		for (const layer of router.stack) {
			if (!layer.route) continue;
			for (const method of Object.keys(layer.route.methods)) {
				if (!HTTP_METHODS.includes(method)) continue;
				operations.push(`${method.toUpperCase()} ${toOpenApiPath(mount, layer.route.path)}`);
			}
		}
	}
	return operations.sort();
}

function documentedOperations(document) {
	const operations = [];
	for (const [path, item] of Object.entries(document.paths)) {
		for (const method of Object.keys(item)) {
			if (HTTP_METHODS.includes(method)) operations.push(`${method.toUpperCase()} ${path}`);
		}
	}
	return operations.sort();
}

describe('OpenAPI coverage', () => {
	// Loading the app first makes sure every router is fully built the way the server builds it.
	beforeAll(() => require('../src/app.js'));

	it('documents every served endpoint and nothing that is not served', () => {
		const document = buildOpenApiDocument();
		const served = servedOperations();
		const documented = documentedOperations(document);

		expect(served.length).toBeGreaterThan(90);
		expect(served.filter((operation) => !documented.includes(operation))).toEqual([]);
		expect(documented.filter((operation) => !served.includes(operation))).toEqual([]);
	});

	it('gives every documented operation a summary and at least one success response', () => {
		const document = buildOpenApiDocument();
		const incomplete = [];
		for (const [path, item] of Object.entries(document.paths)) {
			for (const [method, operation] of Object.entries(item)) {
				if (!HTTP_METHODS.includes(method)) continue;
				const hasSuccess = Object.keys(operation.responses || {}).some((code) => /^2\d\d$/.test(code));
				if (!operation.summary || !hasSuccess) incomplete.push(`${method.toUpperCase()} ${path}`);
			}
		}
		expect(incomplete).toEqual([]);
	});

	it('resolves every $ref inside the merged document', () => {
		const document = buildOpenApiDocument();
		const missing = [];
		const resolve = (ref) =>
			ref
				.replace(/^#\//, '')
				.split('/')
				.reduce((node, key) => (node ? node[key.replace(/~1/g, '/').replace(/~0/g, '~')] : undefined), document);
		const walk = (node) => {
			if (Array.isArray(node)) return node.forEach(walk);
			if (!node || typeof node !== 'object') return undefined;
			if (typeof node.$ref === 'string' && resolve(node.$ref) === undefined) missing.push(node.$ref);
			return Object.values(node).forEach(walk);
		};
		walk(document);
		expect([...new Set(missing)]).toEqual([]);
	});

	it('serves the Swagger UI and the merged document', async () => {
		const json = await api().get('/docs/openapi.json');
		expect(json.status).toBe(200);
		expect(json.body.openapi).toMatch(/^3\./);
		const ui = await api().get('/docs/');
		expect(ui.status).toBe(200);
		expect(ui.text).toContain('swagger');
	});

	it('allows the admin panel origin through CORS', async () => {
		const preflight = await api()
			.options('/core/payments')
			.set('Origin', 'http://localhost:4200')
			.set('Access-Control-Request-Method', 'POST')
			.set('Access-Control-Request-Headers', 'authorization,idempotency-key,x-merchant-id');
		expect(preflight.status).toBe(204);
		expect(preflight.headers['access-control-allow-origin']).toBe('http://localhost:4200');
		expect(preflight.headers['access-control-allow-headers']).toMatch(/Idempotency-Key/);

		const foreign = await api().get('/health/live').set('Origin', 'http://evil.example');
		expect(foreign.headers['access-control-allow-origin']).toBeUndefined();
	});
});
