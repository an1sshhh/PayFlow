const app = require('./app.js');
const { preloadCache } = require('./cache/preloadCache');
const { port } = require('./config.js');
const Database = require('./database/index.js');
const { initCheckoutKeys } = require('./shared/utils/checkoutCrypto.js');

const start = async () => {
	const server = app.listen(port, () => console.log(`Server is running on port ${port}`));
	// Database Connection
	await Database.connect();

	// Preload Cache
	await preloadCache();

	// Start the Express server

	// Graceful shutdown
	const shutdown = async (signal) => {
		server.close(async (err) => {
			if (err) {
				console.error('Error closing server', err);
			}
			await Database.disconnect();
			process.exit(err ? 1 : 0);
		});
	};

	process.on('SIGINT', () => shutdown('SIGINT'));
	process.on('SIGTERM', () => shutdown('SIGTERM'));
};

// Fail closed: without a valid checkout key no payment page can encrypt or decrypt anything.
try {
	initCheckoutKeys();
} catch (err) {
	console.error(`Startup aborted: ${err.message}`);
	process.exit(1);
}

start().catch((err) => {
	console.error('Startup error', err);
});
