const { spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HANDLERS_PATH = path.resolve(__dirname, 'fatalHandlers.js');
const LOGGER_PATH = path.resolve(__dirname, '../loggers/AppLogger.js');

/**
 * The handlers end the process, so each case runs in a Node process of its own, in a directory
 * without a .env file, with its log files in a temporary directory.
 */
describe('registerFatalHandlers', () => {
	let directory;

	beforeEach(() => {
		directory = fs.mkdtempSync(path.join(os.tmpdir(), 'payflow-fatal-'));
	});
	afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

	function run(body) {
		const script = `const { registerFatalHandlers } = require(${JSON.stringify(HANDLERS_PATH)});
const AppLogger = require(${JSON.stringify(LOGGER_PATH)});
let stops = 0;
const shutdown = async (reason, options) => {
	process.stdout.write('stop ' + ++stops + ' ' + options.exitCode + ';');
	await new Promise((resolve) => setTimeout(resolve, 50));
	await AppLogger.close();
	process.exit(options.exitCode);
};
${body}`;
		const result = spawnSync(process.execPath, ['-e', script], {
			cwd: directory,
			env: {
				PATH: process.env.PATH,
				NODE_ENV: 'development',
				LOG_CONSOLE: 'false',
				LOG_DIR: directory,
				GATEWAY_CREDENTIALS_KEY: crypto.randomBytes(32).toString('base64'),
			},
			encoding: 'utf8',
		});
		const log = fs
			.readdirSync(directory)
			.filter((name) => name.includes('_error_') && name.endsWith('.log'))
			.map((name) => fs.readFileSync(path.join(directory, name), 'utf8'))
			.join('');
		return { ...result, log };
	}

	it.each([
		['unhandled rejection', "Promise.reject(new Error('boom'));"],
		['uncaught exception', "setImmediate(() => { throw new Error('boom'); });"],
	])('%s: one line in the log file and on stderr, shutdown, exit 1', (reason, failure) => {
		const result = run(`registerFatalHandlers(shutdown);\n${failure}`);
		expect(result.status).toBe(1);
		expect(result.stdout).toBe('stop 1 1;');
		expect(result.stderr).toContain(`PayFlow API ${reason}: Error: boom`);
		expect(result.log.match(/UNHANDLED_ERROR/g)).toHaveLength(1);
		expect(result.log).toContain('boom');
	});

	it('a second error while stopping, and a failing shutdown, do not start it again', () => {
		const again = run(`registerFatalHandlers(shutdown);
setImmediate(() => { throw new Error('first'); });
setTimeout(() => { throw new Error('second'); }, 20);`);
		expect(again.status).toBe(1);
		expect(again.stdout).toBe('stop 1 1;');
		expect(again.stderr).toContain('second');

		const broken = run(`registerFatalHandlers(async () => { throw new Error('shutdown failed'); });
Promise.reject(new Error('boom'));`);
		expect(broken.status).toBe(1);
	});
});
