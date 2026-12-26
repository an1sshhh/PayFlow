const { spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const dotenv = require('dotenv');

/**
 * src/config.js under different environments. Each case loads the config in a fresh Node process
 * with a controlled environment, from a directory without a .env file (so the project's .env, and
 * the secrets in it, are never read).
 */

const CONFIG_PATH = path.resolve(__dirname, 'config.js');
const NO_DOTENV_CWD = path.parse(process.cwd()).root;

const strong = () => crypto.randomBytes(32).toString('hex');

const DEFAULT_PICK =
	'{ environment: c.environment, isProd: c.isProd, allowInsecureTargets: c.webhooks.allowInsecureTargets }';

/** @returns {{ status: number, stdout: string, stderr: string, config: object|null }} */
function loadConfig(env, pick = DEFAULT_PICK) {
	const script = `const c = require(${JSON.stringify(CONFIG_PATH)});
process.stdout.write(JSON.stringify(${pick}));`;
	const result = spawnSync(process.execPath, ['-e', script], {
		cwd: NO_DOTENV_CWD,
		env: { PATH: process.env.PATH, ...env },
		encoding: 'utf8',
	});
	let config = null;
	try {
		config = result.status === 0 ? JSON.parse(result.stdout) : null;
	} catch {
		config = null;
	}
	return { status: result.status, stdout: result.stdout, stderr: result.stderr, config };
}

// The gateway credentials master key is required in every environment.
const GATEWAY_KEY = crypto.randomBytes(32).toString('base64');
const withKey = (env) => ({ GATEWAY_CREDENTIALS_KEY: GATEWAY_KEY, ...env });

const strongSecrets = () => ({
	JWT_ACCESS_SECRET: strong(),
	JWT_REFRESH_SECRET: strong(),
	CHECKOUT_TOKEN_SECRET: strong(),
	GATEWAY_CREDENTIALS_KEY: GATEWAY_KEY,
});

describe('config', () => {
	it('refuses to start in production without signing secrets (no public defaults)', () => {
		const result = loadConfig({ NODE_ENV: 'production' });
		expect(result.status).not.toBe(0);
		for (const name of ['JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET', 'CHECKOUT_TOKEN_SECRET']) {
			expect(result.stderr).toContain(name);
		}
	});

	it('refuses the placeholders of .env.example, short secrets and a shared access / refresh secret', () => {
		const placeholders = loadConfig({
			NODE_ENV: 'production',
			JWT_ACCESS_SECRET: 'change-me-access-secret-min-32-chars-long!!',
			JWT_REFRESH_SECRET: 'change-me-refresh-secret-min-32-chars-long!',
			CHECKOUT_TOKEN_SECRET: strong(),
		});
		expect(placeholders.status).not.toBe(0);
		expect(placeholders.stderr).toContain('JWT_ACCESS_SECRET');

		const short = loadConfig({ NODE_ENV: 'production', ...strongSecrets(), CHECKOUT_TOKEN_SECRET: 'short-secret' });
		expect(short.status).not.toBe(0);
		expect(short.stderr).toContain('CHECKOUT_TOKEN_SECRET');

		const shared = strong();
		const reused = loadConfig({
			NODE_ENV: 'production',
			...strongSecrets(),
			JWT_ACCESS_SECRET: shared,
			JWT_REFRESH_SECRET: shared,
		});
		expect(reused.status).not.toBe(0);
		expect(reused.stderr).toContain('JWT_REFRESH_SECRET');
	});

	it('never prints a secret value when it refuses one', () => {
		const secret = 'change-me-access-secret-min-32-chars-long!!';
		const result = loadConfig({ NODE_ENV: 'production', JWT_ACCESS_SECRET: secret });
		expect(result.stderr).not.toContain(secret);
	});

	it('starts in production with strong secrets; webhook targets are strict', () => {
		const result = loadConfig({ NODE_ENV: 'production', ...strongSecrets() });
		expect(result.status).toBe(0);
		expect(result.config).toEqual({ environment: 'production', isProd: true, allowInsecureTargets: false });
	});

	it('an unset or unknown NODE_ENV is treated as production, never as development', () => {
		expect(loadConfig({}).status).not.toBe(0);
		expect(loadConfig({ ...strongSecrets() }).config).toEqual({
			environment: 'production',
			isProd: true,
			allowInsecureTargets: false,
		});
		expect(loadConfig({ NODE_ENV: 'staging', ...strongSecrets() }).config).toMatchObject({
			isProd: true,
			allowInsecureTargets: false,
		});
	});

	it('development and test keep their defaults only when asked for explicitly', () => {
		expect(loadConfig(withKey({ NODE_ENV: 'development' })).config).toEqual({
			environment: 'development',
			isProd: false,
			allowInsecureTargets: true,
		});
		expect(loadConfig(withKey({ NODE_ENV: 'test' })).config).toMatchObject({ isProd: false });
	});

	it('config throws when GATEWAY_CREDENTIALS_KEY is missing or 31 bytes', () => {
		const generate = "node -e \"console.log(require('crypto').randomBytes(32).toString('base64'))\"";
		for (const environment of ['development', 'test', 'production']) {
			const base = environment === 'production' ? strongSecrets() : {};
			const missing = loadConfig({ ...base, NODE_ENV: environment, GATEWAY_CREDENTIALS_KEY: '' });
			expect(missing.status).not.toBe(0);
			expect(missing.stderr).toContain('GATEWAY_CREDENTIALS_KEY is not set');
			expect(missing.stderr).toContain(generate);
		}

		const short = crypto.randomBytes(31).toString('base64');
		const tooShort = loadConfig({ NODE_ENV: 'development', GATEWAY_CREDENTIALS_KEY: short });
		expect(tooShort.status).not.toBe(0);
		expect(tooShort.stderr).toContain('GATEWAY_CREDENTIALS_KEY must be 32 bytes, base64 encoded');
		expect(tooShort.stderr).not.toContain(short);

		const long = crypto.randomBytes(33).toString('base64');
		expect(loadConfig({ NODE_ENV: 'development', GATEWAY_CREDENTIALS_KEY: long }).status).not.toBe(0);
		const notBase64 = 'k'.repeat(43) + '!';
		const garbage = loadConfig({ NODE_ENV: 'development', GATEWAY_CREDENTIALS_KEY: notBase64 });
		expect(garbage.status).not.toBe(0);
		expect(garbage.stderr).not.toContain(notBase64);
	});

	it('loads a valid GATEWAY_CREDENTIALS_KEY as a 32-byte buffer', () => {
		const script = `const c = require(${JSON.stringify(CONFIG_PATH)});
process.stdout.write(String(Buffer.isBuffer(c.gatewayCredentials.key) && c.gatewayCredentials.key.equals(Buffer.from(process.env.GATEWAY_CREDENTIALS_KEY, 'base64'))));`;
		const result = spawnSync(process.execPath, ['-e', script], {
			cwd: NO_DOTENV_CWD,
			env: { PATH: process.env.PATH, NODE_ENV: 'development', GATEWAY_CREDENTIALS_KEY: ` ${GATEWAY_KEY} ` },
			encoding: 'utf8',
		});
		expect(result.status).toBe(0);
		expect(result.stdout).toBe('true');
	});

	describe('TRUST_PROXY', () => {
		const trustProxy = (value) =>
			loadConfig(withKey({ NODE_ENV: 'development', TRUST_PROXY: value }), '{ list: c.trustProxy }');

		it('defaults to loopback and accepts range names, addresses and CIDR ranges', () => {
			expect(trustProxy('').config).toEqual({ list: ['loopback'] });
			expect(trustProxy('loopback, 10.0.0.5, 10.1.0.0/16, fd00::/8').config).toEqual({
				list: ['loopback', '10.0.0.5', '10.1.0.0/16', 'fd00::/8'],
			});
		});

		it.each(['true', '1', 'all', '0.0.0.0/0', '::/0', '10.0.0.0/33', '10.0.0.5/', 'loopback,lb.example.com', ','])(
			'refuses to start with "%s"',
			(value) => {
				const result = trustProxy(value);
				expect(result.status).not.toBe(0);
				expect(result.stderr).toContain('TRUST_PROXY must be');
			}
		);
	});

	it('refuses a RATE_LIMIT_MERCHANT_MAX that is not a whole number of at least 1', () => {
		const load = (value) =>
			loadConfig(withKey({ NODE_ENV: 'development', RATE_LIMIT_MERCHANT_MAX: value }), 'c.rateLimit');
		expect(load('').config).toMatchObject({ max: 600, merchantMax: 1200 });
		expect(load('50').config).toMatchObject({ merchantMax: 50 });
		for (const value of ['0', '-1', '10x', 'none']) {
			expect(load(value).stderr).toContain('RATE_LIMIT_MERCHANT_MAX must be');
		}
	});

	it('.env.example loads, names the local "payflow" database and matches the defaults', () => {
		const example = dotenv.parse(fs.readFileSync(path.resolve(__dirname, '../.env.example')));
		const pick = '{ uri: c.db.uri, trustProxy: c.trustProxy, webhooks: c.webhooks, rateLimit: c.rateLimit }';
		const sample = loadConfig({ ...example, ...withKey({}) }, pick);
		expect(sample.config.uri).toBe('mongodb://127.0.0.1:27017/payflow?replicaSet=rs0');
		expect(sample.config).toEqual(loadConfig(withKey({ NODE_ENV: 'development' }), pick).config);
		expect(sample.config.webhooks.maxAttempts).toBe(14);
	});
});
