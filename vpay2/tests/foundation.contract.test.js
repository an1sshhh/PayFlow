const { api } = require('./helpers');
const GatewayFactoryModule = require('../src/modules/payment/gateways/GatewayFactory.js');
const IGatewayClient = require('../src/modules/payment/gateways/IGatewayClient.js');
const { JobNames } = require('../src/types/jobNames.js');

/**
 * Guards the shape of the cross-module contract (docs/CONTRACT.md). It checks that things EXIST
 * and are wired, not what they do - so it stays green while modules are being implemented and
 * turns red when somebody renames or removes a contract function or a mount.
 */

const CROSS_MODULE_FUNCTIONS = {
	'../src/modules/routing/service.js': ['rankGateways', 'reportOutcome'],
	'../src/modules/payment/service.js': ['applyGatewayEvent'],
	'../src/modules/refund/service.js': ['applyGatewayEvent'],
	'../src/modules/webhook/service.js': ['dispatchEvent', 'receiveGatewayCallback'],
	'../src/modules/ledger/service.js': ['postCapture', 'postRefund', 'postSettlement', 'getMerchantBalance'],
};

// One real contract endpoint per mount (docs/CONTRACT.md section 13).
const MOUNT_PROBES = [
	['get', '/api/v1/payments'],
	['get', '/api/v1/refunds'],
	['get', '/core/auth/me'],
	['get', '/core/merchants'],
	['get', '/core/users'],
	['get', '/core/merchants/mer_probe0000000000000001/credentials'],
	['get', '/core/activity-logs'],
	['get', '/core/gateways'],
	['get', '/core/routing/rules'],
	['get', '/core/payments'],
	['get', '/core/refunds'],
	['get', '/core/webhooks/endpoints'],
	['get', '/core/ledger/accounts'],
	['get', '/core/settlements'],
	['get', '/core/reconciliation/reports'],
	['get', '/core/dashboard/overview'],
	// Merchants' own webhook URLs (the platform ones answer ROUTE_NOT_FOUND without platform keys).
	['post', '/webhooks/gateways/razorpay/mer_unknown000000000000001'],
	['post', '/webhooks/razorpay/mer_unknown000000000000001'],
];

const JOB_MODULES = ['gateway', 'payment', 'reconciliation', 'refund', 'webhook'];

describe('foundation contract', () => {
	it.each(Object.entries(CROSS_MODULE_FUNCTIONS))('%s exports its cross-module functions', (modulePath, names) => {
		const service = require(modulePath);
		for (const name of names) {
			expect(typeof service[name]).toBe('function');
		}
	});

	it('every module has a service.js that attaches its exports to module.exports', () => {
		const modules = [
			'activityLog',
			'auth',
			'dashboard',
			'gateway',
			'ledger',
			'merchant',
			'payment',
			'paymentMethod',
			'reconciliation',
			'refund',
			'routing',
			'settlement',
			'user',
			'webhook',
		];
		for (const name of modules) {
			const service = require(`../src/modules/${name}/service.js`);
			expect(service).not.toBeNull();
			expect(typeof service).toBe('object');
		}
	});

	it.each(JOB_MODULES)('modules/%s/jobs.js exports registerJobs(queue)', (name) => {
		const jobs = require(`../src/modules/${name}/jobs.js`);
		expect(typeof jobs.registerJobs).toBe('function');
		if (jobs.scheduleRecurringJobs !== undefined) {
			expect(typeof jobs.scheduleRecurringJobs).toBe('function');
		}
	});

	it('defines the job names of the contract', () => {
		expect(JobNames).toMatchObject({
			WEBHOOK_DELIVER: 'webhook.deliver',
			PAYMENT_POLL_STATUS: 'payment.poll_status',
			PAYMENT_RESOLVE_TIMEOUT: 'payment.resolve_timeout',
			PAYMENT_SWEEP_STUCK: 'payment.sweep_stuck',
			REFUND_POLL_STATUS: 'refund.poll_status',
			PAYMENT_AUTO_CAPTURE: 'payment.auto_capture',
			PAYMENT_REVERSE_LATE_CHARGE: 'payment.reverse_late_charge',
			GATEWAY_HEALTH_CHECK: 'gateway.health_check',
			RECONCILIATION_RUN: 'reconciliation.run',
			RECONCILIATION_SYNC: 'reconciliation.sync_transactions',
		});
		// The simulated gateways' callback job is a test fixture, not part of the application.
		expect(JobNames.GATEWAY_SIM_CALLBACK).toBeUndefined();
	});

	it('the gateway client interface declares every operation', () => {
		const methods = [
			'authorize',
			'capture',
			'voidPayment',
			'refund',
			'fetchStatus',
			'fetchRefundStatus',
			'healthCheck',
			'verifyCallback',
			'parseCallback',
			'withCredentials',
		];
		for (const method of methods) {
			expect(typeof IGatewayClient.prototype[method]).toBe('function');
		}
		const { GatewayFactory } = GatewayFactoryModule;
		for (const method of ['register', 'getClient', 'has', 'listCodes']) {
			expect(typeof GatewayFactory[method]).toBe('function');
		}
		expect(() => GatewayFactory.getClient('no_such_gateway')).toThrow(
			expect.objectContaining({ statusCode: 404, code: 'GATEWAY_NOT_FOUND' })
		);
	});

	it.each(MOUNT_PROBES)('%s %s is routed (does not answer ROUTE_NOT_FOUND)', async (method, path) => {
		const res = await api()[method](path);
		// Placeholder routers answer 501; implemented ones answer 401 (no credentials) - anything
		// but the app-level "no such route".
		expect(res.body?.error?.code).not.toBe('ROUTE_NOT_FOUND');
		expect(res.body?.status).toBe(false);
		expect(res.headers['x-request-id']).toBeDefined();
	});

	it('an unknown path answers 404 ROUTE_NOT_FOUND in the error envelope', async () => {
		const res = await api().get('/definitely/not/here');
		expect(res.status).toBe(404);
		expect(res.body).toMatchObject({
			status: false,
			data: null,
			error: { code: 'ROUTE_NOT_FOUND', type: 'NOT_FOUND' },
		});
	});
});
