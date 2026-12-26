const fs = require('fs');
const os = require('os');
const path = require('path');

const WinstonLogger = require('./WinstonLogger.js');

describe('WinstonLogger', () => {
	let directory;
	let logger;

	beforeEach(() => {
		directory = fs.mkdtempSync(path.join(os.tmpdir(), 'payflow-log-'));
		logger = new WinstonLogger({ directory, fileName: 'test', appName: 'payflow-server' });
	});
	afterEach(async () => {
		await logger.close();
		fs.rmSync(directory, { recursive: true, force: true });
	});

	const readLog = () =>
		fs
			.readdirSync(directory)
			.filter((name) => /^test_\d.*\.log$/.test(name))
			.map((name) => fs.readFileSync(path.join(directory, name), 'utf8'))
			.join('');

	it('a write error of the log stream neither throws nor stops the logging', async () => {
		const stderr = jest.spyOn(process.stderr, 'write').mockReturnValue(true);
		for (const file of logger.files) {
			expect(() => file.logStream.emit('error', new Error('ENOSPC: no space left'))).not.toThrow();
		}
		// Reported once, not once per line.
		expect(stderr.mock.calls).toEqual([['WinstonLogger: log file error: ENOSPC: no space left\n']]);

		logger.info({ step: 'AFTER_ERROR' });
		await logger.close();
		expect(readLog()).toContain('[AFTER_ERROR]');
	});

	it('an error of the transport itself does not throw either', () => {
		const stderr = jest.spyOn(process.stderr, 'write').mockReturnValue(true);
		expect(() => logger.files[0].emit('error', new Error('EACCES: permission denied'))).not.toThrow();
		expect(() => logger.info({ step: 'AFTER_ERROR' })).not.toThrow();
		expect(stderr).toHaveBeenCalledTimes(1);
	});

	it('masks the structured slots too, and has written every line when close() resolves', async () => {
		logger.warn({ step: 'S', apiEndPoint: 'GET /checkout/pay_1?token=179.abc' }, { ok: true });
		await logger.close();
		expect(readLog()).toContain('[GET /checkout/pay_1?token=***]');
		expect(readLog()).not.toContain('179.abc');
	});
});
