const { spawnSync } = require('child_process');
const crypto = require('crypto');
const path = require('path');

/**
 * src/config.js under different environments. Each case loads the config in a fresh Node process
 * with a controlled environment, from a directory without a .env file (so the project's .env, and
 * the secrets in it, are never read).
 */

const CONFIG_PATH = path.resolve(__dirname, 'config.js');
const NO_DOTENV_CWD = path.parse(process.cwd()).root;

const strong = () => crypto.randomBytes(32).toString('hex');

/** @returns {{ status: number, stdout: string, stderr: string, config: object|null }} */
function loadConfig(env) {
	const script = `const c = require(${JSON.stringify(CONFIG_PATH)});
process.stdout.write(JSON.stringify({ environment: c.environment, isProd: c.isProd,
	allowInsecureTargets: c.webhooks.allowInsecureTargets }));`;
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

const strongSecrets = () => ({
	JWT_ACCESS_SECRET: strong(),
	JWT_REFRESH_SECRET: strong(),
	CHECKOUT_TOKEN_SECRET: strong(),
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
		expect(loadConfig({ NODE_ENV: 'development' }).config).toEqual({
			environment: 'development',
			isProd: false,
			allowInsecureTargets: true,
		});
		expect(loadConfig({ NODE_ENV: 'test' }).config).toMatchObject({ isProd: false });
	});
});
