const http = require('http');

const fc = require('fast-check');

const { sendWebhook } = require('./sender.js');
const { computeRetryDelayMs, verifySignature } = require('./signature.js');
const { checkWebhookUrl, checkWebhookTarget, isPrivateAddress, pinnedLookup } = require('./urlGuard.js');
const config = require('../../config.js');
const { signPayload } = require('../../shared/utils/crypto.js');

describe('urlGuard', () => {
	describe('relaxed mode (development and tests)', () => {
		it('accepts http and loopback receivers', () => {
			for (const url of ['http://localhost:4000/webhooks/sink/ok', 'http://127.0.0.1:9000/x', 'http://10.0.0.5/hook']) {
				expect(checkWebhookUrl(url, { allowInsecure: true })).toEqual({ allowed: true, reason: null });
			}
		});

		it('still refuses what is never a webhook URL', () => {
			expect(checkWebhookUrl('ftp://merchant.example/x', { allowInsecure: true }).allowed).toBe(false);
			expect(checkWebhookUrl('not a url', { allowInsecure: true }).allowed).toBe(false);
			expect(checkWebhookUrl('https://user:pw@merchant.example', { allowInsecure: true }).allowed).toBe(false);
			expect(checkWebhookUrl(`https://merchant.example/${'a'.repeat(2048)}`, { allowInsecure: true }).allowed).toBe(
				false
			);
		});

		it('follows config.webhooks.allowInsecureTargets by default', () => {
			jest.replaceProperty(config.webhooks, 'allowInsecureTargets', true);
			expect(checkWebhookUrl('http://localhost/x').allowed).toBe(true);
			jest.replaceProperty(config.webhooks, 'allowInsecureTargets', false);
			expect(checkWebhookUrl('http://localhost/x').allowed).toBe(false);
		});
	});

	describe('strict mode (production)', () => {
		const strict = { allowInsecure: false };

		it.each([
			['http://merchant.example/hook', 'https'],
			['https://localhost/hook', 'internal host'],
			['https://db.internal/hook', 'internal host'],
			['https://printer.local/hook', 'internal host'],
			['https://intranet/hook', 'internal host'],
			['https://127.0.0.1/hook', 'private'],
			['https://10.20.30.40/hook', 'private'],
			['https://172.16.0.1/hook', 'private'],
			['https://192.168.1.1/hook', 'private'],
			['https://169.254.169.254/latest', 'private'],
			['https://0.0.0.0/hook', 'private'],
			['https://[::1]/hook', 'private'],
			['https://[fd00::1]/hook', 'private'],
			['https://[::ffff:127.0.0.1]/hook', 'private'],
		])('refuses %s', (url, reasonPart) => {
			const verdict = checkWebhookUrl(url, strict);
			expect(verdict.allowed).toBe(false);
			expect(verdict.reason).toContain(reasonPart);
		});

		it('accepts a public https URL', () => {
			expect(checkWebhookUrl('https://merchant.example/webhooks/payflow', strict).allowed).toBe(true);
			expect(checkWebhookUrl('https://93.184.216.34/hook', strict).allowed).toBe(true);
		});

		it('refuses at delivery time a public name that resolves to a private address', async () => {
			const lookup = async () => [{ address: '10.0.0.7', family: 4 }];
			const verdict = await checkWebhookTarget('https://rebind.merchant.example/hook', { ...strict, lookup });
			expect(verdict).toEqual({ allowed: false, reason: 'url resolves to a private or loopback address' });

			const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];
			expect(
				(await checkWebhookTarget('https://merchant.example/hook', { ...strict, lookup: publicLookup })).allowed
			).toBe(true);
		});
	});

	describe('strict mode: DNS failures and rebinding', () => {
		const strict = { allowInsecure: false };
		let server;
		let connections;
		let port;

		beforeAll(async () => {
			connections = 0;
			server = http.createServer((req, res) => res.end('internal secret'));
			server.on('connection', () => {
				connections++;
			});
			await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
			port = server.address().port;
		});
		afterAll(() => new Promise((resolve) => server.close(resolve)));
		beforeEach(() => {
			connections = 0;
		});

		it('fails closed when the host name cannot be resolved', async () => {
			const lookup = async () => {
				throw Object.assign(new Error('queryA ESERVFAIL hook.attacker.test'), { code: 'ESERVFAIL' });
			};
			const verdict = await checkWebhookTarget('https://hook.attacker.test/x', { ...strict, lookup });
			expect(verdict.allowed).toBe(false);
			expect(verdict.reason).toContain('could not be resolved');
		});

		it('the connection is pinned to vetted addresses: a name that re-resolves to a private address is never connected', async () => {
			const rebinding = pinnedLookup({
				...strict,
				resolve: (hostname, options, callback) => callback(null, [{ address: '127.0.0.1', family: 4 }]),
			});
			const result = await sendWebhook({
				url: `http://hook.attacker.test:${port}/x`,
				body: '{}',
				headers: { 'Content-Type': 'application/json' },
				timeoutMs: 2000,
				lookup: rebinding,
			});
			expect(connections).toBe(0);
			expect(result).toMatchObject({ success: false, statusCode: null, responseBody: null });
			expect(result.error).toContain('private or loopback');
		});

		it('strict mode pins every delivery by default (no lookup passed)', async () => {
			jest.replaceProperty(config.webhooks, 'allowInsecureTargets', false);
			const result = await sendWebhook({
				url: `http://localhost:${port}/x`,
				body: '{}',
				headers: { 'Content-Type': 'application/json' },
				timeoutMs: 2000,
			});
			expect(connections).toBe(0);
			expect(result.success).toBe(false);
			expect(result.responseBody).toBeNull();
		});

		it('relaxed mode still delivers to a local receiver', async () => {
			jest.replaceProperty(config.webhooks, 'allowInsecureTargets', true);
			const result = await sendWebhook({
				url: `http://localhost:${port}/x`,
				body: '{}',
				headers: { 'Content-Type': 'application/json' },
				timeoutMs: 2000,
			});
			expect(result).toMatchObject({ success: true, statusCode: 200, responseBody: 'internal secret' });
		});
	});

	it('isPrivateAddress classifies addresses', () => {
		expect(isPrivateAddress('127.0.0.1')).toBe(true);
		expect(isPrivateAddress('8.8.8.8')).toBe(false);
		expect(isPrivateAddress('fe80::1')).toBe(true);
		expect(isPrivateAddress('2606:4700::1111')).toBe(false);
		expect(isPrivateAddress('not-an-ip')).toBe(false);
	});
});

describe('signature helpers', () => {
	it('verifySignature accepts what PayFlow signs and rejects tampering (property)', () => {
		fc.assert(
			fc.property(fc.string(), fc.string({ minLength: 1 }), (body, extra) => {
				const secret = 'whsec_property_test_secret_000001';
				const header = signPayload(secret, body);
				expect(verifySignature(secret, body, header).valid).toBe(true);
				expect(verifySignature(secret, body + extra, header).valid).toBe(false);
			}),
			{ numRuns: 200 }
		);
	});

	it('verifySignature reports why a header is rejected', () => {
		const secret = 'whsec_reasons_000000000000000001';
		const body = '{"id":"evt_1"}';
		expect(verifySignature(secret, body, undefined).reason).toBe('MISSING_HEADER');
		expect(verifySignature(secret, body, 'v1=abc').reason).toBe('MALFORMED_HEADER');
		const old = signPayload(secret, body, Math.floor(Date.now() / 1000) - 301);
		expect(verifySignature(secret, body, old).reason).toBe('TIMESTAMP_OUT_OF_TOLERANCE');
		expect(verifySignature(secret, body, old, { toleranceSec: 0 }).valid).toBe(true);
	});

	it('computeRetryDelayMs stays within the jittered exponential bounds (property)', () => {
		const { retryBaseMs, retryMaxMs } = config.webhooks;
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 40 }),
				fc.double({ min: 0, max: 1, maxExcluded: true, noNaN: true }),
				(n, r) => {
					const nominal = Math.min(retryMaxMs, retryBaseMs * 2 ** (n - 1));
					const delay = computeRetryDelayMs(n, () => r);
					expect(Number.isInteger(delay)).toBe(true);
					expect(delay).toBeGreaterThanOrEqual(Math.floor(nominal * 0.8));
					expect(delay).toBeLessThanOrEqual(Math.ceil(nominal * 1.2));
				}
			)
		);
	});
});
