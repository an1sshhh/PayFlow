const app = require('./app.js');
const config = require('./config.js');
const { ensureDefaultGateways } = require('./database/dbo/gatewayDBO.js');
const Database = require('./database/index.js');
const WebhookEndpoint = require('./database/models/webhookEndpoint.js');
const { registerCredentialsOnlyGateways } = require('./modules/gateway/credentialsOnly.js');
const { ensureDefaultStatusMappings } = require('./modules/gateway/statusMappingDefaults.js');
const { migrateAcquirerEntries } = require('./modules/merchant/acquirers.js');
const { migratePaymentsEnabled } = require('./modules/merchant/migration.js');
const { ensureDefaultPaymentMethods } = require('./modules/paymentMethod/defaults.js');
const { migrateManualRouting } = require('./modules/routing/migration.js');
const { validateSuperAdmin, syncSuperAdmin } = require('./modules/user/superAdmin.js');
const AppLogger = require('./shared/loggers/AppLogger.js');
const { queue } = require('./shared/queue/index.js');
const { scheduleRecurringJobs } = require('./shared/queue/RegisterJobs.js');
const { registerFatalHandlers } = require('./shared/utils/fatalHandlers.js');
const { listen } = require('./shared/utils/listen.js');
const { StepStatus } = require('./types/stepStatus.js');

let server = null;
let shuttingDown = false;

/**
 * Shutdown: stop accepting requests, let running jobs finish, close the database, exit.
 * @param {string} reason signal or failure, for the log
 * @param {{ exitCode?: number, timeoutMs?: number }} [options] timeoutMs: exit 1 when it takes longer
 */
const shutdown = async (reason, { exitCode = 0, timeoutMs = 20000 } = {}) => {
	if (shuttingDown) return;
	shuttingDown = true;
	AppLogger.info({ step: StepStatus.SERVER_STOPPED }, { message: `shutting down: ${reason}` });

	const forceExit = setTimeout(() => process.exit(1), timeoutMs);
	forceExit.unref();

	const closeError = server ? await new Promise((resolve) => server.close(resolve)) : null;
	try {
		await queue.stop({ timeoutMs: 10000 });
		await Database.disconnect();
	} catch (stopError) {
		AppLogger.error({ step: StepStatus.SERVER_STOPPED }, { message: 'error during shutdown', error: stopError });
	}
	await AppLogger.close();
	process.exit(closeError ? 1 : exitCode);
};

const fail = registerFatalHandlers(shutdown);

const start = async () => {
	// Database first: indexes are correctness-critical (idempotency, locks, job dedupe, ledger).
	const credentials = validateSuperAdmin();
	await Database.connect();
	await Database.ensureIndexes();
	await syncSuperAdmin(credentials);
	await ensureDefaultGateways();
	// Acquirers created at runtime (credentials only): the registry is per process.
	await registerCredentialsOnlyGateways();
	// Default status codes and acquirer status mappings (insert-if-missing, never overwritten).
	await ensureDefaultStatusMappings();
	// Default payment-method masters: card networks, UPI apps, banks, wallets (insert-if-missing,
	// never overwritten).
	await ensureDefaultPaymentMethods();
	// Remove old signing material before serving endpoint records.
	await WebhookEndpoint.collection.updateMany(
		{
			$or: [
				{ secret: { $exists: true } },
				{ secretLast4: { $exists: true } },
				{ previousSecret: { $exists: true } },
				{ previousSecretExpiresAt: { $exists: true } },
			],
		},
		{ $unset: { secret: '', secretLast4: '', previousSecret: '', previousSecretExpiresAt: '' } }
	);
	await migrateAcquirerEntries();
	// The merchant setting allowPayin became paymentsEnabled (idempotent, keeps the value).
	await migratePaymentsEnabled();
	// Routing is manual: rules become PRIORITY and the merchant's default strategy and weights go
	// (idempotent).
	await migrateManualRouting();

	// HTTP server, before the worker: a process that cannot listen must not run jobs either.
	server = await listen(app, config.port);
	AppLogger.info(
		{ step: StepStatus.SERVER_STARTED },
		{ message: `PayFlow API is running on port ${config.port}`, environment: config.environment }
	);

	// Background job worker
	if (config.jobs.enabled) {
		await scheduleRecurringJobs();
		queue.start();
	}

	process.on('SIGINT', () => shutdown('SIGINT'));
	process.on('SIGTERM', () => shutdown('SIGTERM'));
};

start().catch((error) => fail('failed to start', error));
