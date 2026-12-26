const { StepStatus } = require('../../types/stepStatus.js');
const AppLogger = require('../loggers/AppLogger.js');

// Jobs, leases and transactions survive an abrupt stop, so a failed process does not linger.
const FATAL_SHUTDOWN_MS = 5000;

/**
 * Ends the process after an error nobody handled (unhandledRejection, uncaughtException): one line
 * in the log and on stderr, then the normal shutdown with a short deadline and exit code 1. The
 * process never keeps running in an unknown state. Further errors while it stops go to stderr only,
 * so a failing logger cannot start this again.
 *
 * @param {(reason: string, options: { exitCode: number, timeoutMs: number }) => Promise<void>} shutdown
 * @returns {(reason: string, error: unknown) => void} the same treatment for an error the caller caught
 */
function registerFatalHandlers(shutdown) {
	let failing = false;

	const fail = (reason, error) => {
		process.stderr.write(`PayFlow API ${reason}: ${error?.stack || error}\n`);
		if (failing) return;
		failing = true;
		// Also covers a shutdown that is already running, hangs or fails itself.
		process.exitCode = 1;
		setTimeout(() => process.exit(1), FATAL_SHUTDOWN_MS);
		AppLogger.error({ step: StepStatus.UNHANDLED_ERROR }, { message: reason, error, stack: error?.stack });
		Promise.resolve(shutdown(reason, { exitCode: 1, timeoutMs: FATAL_SHUTDOWN_MS })).catch(() => process.exit(1));
	};

	process.on('unhandledRejection', (error) => fail('unhandled rejection', error));
	process.on('uncaughtException', (error) => fail('uncaught exception', error));
	return fail;
}

module.exports = { registerFatalHandlers };
