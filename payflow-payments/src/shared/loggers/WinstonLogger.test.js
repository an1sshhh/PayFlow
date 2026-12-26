const fs = require('fs');

// A transport that writes nothing, so the real constructor can run without touching the disk
jest.mock('winston-daily-rotate-file', () => {
	const Transport = require('winston-transport');
	return class SilentTransport extends Transport {
		log(info, callback) {
			callback();
		}
	};
});

const WinstonLogger = require('./WinstonLogger.js');

// processLogData is pure; build the instance without the constructor so no log files are opened.
const logger = Object.create(WinstonLogger.prototype);

describe('WinstonLogger.processLogData — raw message size cap', () => {
	const { MAX_RAW_MESSAGE_LENGTH } = WinstonLogger;

	it('leaves a message under the limit untouched', () => {
		const { rawMessage } = logger.processLogData({ reqId: 'r1' }, { status: 'ok' });
		expect(rawMessage).toBe('{"status":"ok"}');
	});

	it('cuts a message over the limit and records its original length', () => {
		const { rawMessage } = logger.processLogData({ reqId: 'r1' }, { filler: 'x'.repeat(MAX_RAW_MESSAGE_LENGTH * 2) });

		expect(rawMessage.length).toBeLessThan(MAX_RAW_MESSAGE_LENGTH + 60);
		expect(rawMessage).toMatch(/\.\.\.\[TRUNCATED:\d+chars\]$/);
	});

	it('masks before cutting, so a secret before the cut never appears', () => {
		const payload = { password: 'Sup3rSecretValue!', filler: 'x'.repeat(MAX_RAW_MESSAGE_LENGTH * 2) };
		const { rawMessage } = logger.processLogData({ reqId: 'r1' }, payload);

		expect(rawMessage).not.toContain('Sup3rSecretValue!');
	});

	it('does not touch the structured fields', () => {
		const data = { reqId: 'r1', step: 'S', payflowTxnId: 'T1', merchantOrderToken: 'M1' };
		const processed = logger.processLogData(data, 'x'.repeat(MAX_RAW_MESSAGE_LENGTH + 1));

		expect(processed).toMatchObject({ reqId: 'r1', step: 'S', payflowTxnId: 'T1', merchantOrderToken: 'M1' });
	});
});

describe('WinstonLogger — a failing log write', () => {
	it('is reported but never rethrown, so it cannot take the process down', () => {
		jest.spyOn(fs, 'existsSync').mockReturnValue(true);
		const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

		const real = new WinstonLogger('/not/used', 'test');
		const transport = real.winstonLogger.transports[0];

		// Node throws an 'error' event that has no listener; this is what a full disk produces
		expect(real.winstonLogger.listenerCount('error')).toBeGreaterThan(0);
		expect(() => transport.emit('error', new Error('ENOSPC: no space left on device'))).not.toThrow();
		expect(errorSpy).toHaveBeenCalledWith('WinstonLogger: log transport error:', 'ENOSPC: no space left on device');

		fs.existsSync.mockRestore();
		errorSpy.mockRestore();
	});
});
