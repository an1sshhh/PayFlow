/**
 * Regression guard for the checkout public-key cutover: the old shared-key decrypt must not be
 * reachable from any browser-originated request, and the old browser key must not ship anywhere.
 * Plain source scans, so they fail loudly if someone re-introduces either.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '../../..');
const SRC = path.join(ROOT, 'src');

const walk = (dir) =>
	fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : walk(full);
		return entry.name.endsWith('.js') && !entry.name.endsWith('.test.js') ? [full] : [];
	});

const rel = (file) => path.relative(ROOT, file);

describe('server cutover', () => {
	const sources = walk(SRC).filter((file) => !file.endsWith(path.join('shared', 'utils', 'encrypt.js')));

	it('no source file decrypts a browser payload with the old shared key', () => {
		const offenders = sources.filter((file) => {
			const text = fs.readFileSync(file, 'utf8');
			return (
				/\bdecrypt\(\s*(req\.body|reqBody|body)\.payload\b/.test(text) ||
				/\bdecryptJSON\(\s*req\.body\.encrypted_data\b/.test(text)
			);
		});
		expect(offenders.map(rel)).toEqual([]);
	});

	it('the Adobe handlers verify through the checkout module for both audiences', () => {
		const text = fs.readFileSync(path.join(SRC, 'modules/adobe/indigo_pg.adobe.js'), 'utf8');
		expect(text).toContain('decryptCheckoutPayload');
		expect(text).toContain('AUD.ADOBE_PAY_NOW');
		expect(text).toContain('AUD.ADOBE_PAGE_LOAD');
	});
});

describe('browser cutover', () => {
	const PUBLIC = path.join(ROOT, 'public');
	const PUBLIC_JS = path.join(PUBLIC, 'js');
	const VIEWS = path.join(ROOT, 'views');
	const SHARED_SCRIPT = 'payflow-checkout-crypto.js';

	// Browser scripts that used the shared key, with the number of encryptJSON call sites each has.
	const CALL_SITES = {
		'checkout_enbd.js': 5,
		'checkout_enbd1.js': 4,
		'checkout_bookingBash.js': 4,
		'checkout_bookingBash1.js': 3,
		'arabbank-checkout.js': 3,
		'horizon-checkout.js': 3,
		'nexus-checkout.js': 3,
		'checkout.js': 3,
		'vpbank-checkout.js': 2,
		'mbank_tab.js': 1,
		'tez_tab.js': 1,
		'secureCardTokenPayment.js': 1,
		'tabCardTokenPayment.js': 1,
	};

	// Built from pieces so this test file does not itself contain the key it forbids.
	const OLD_KEY = ['264af9', '0afc5ffea92cbd76c533', 'fbb20d3ab02bc1d7e2b9', 'e74e217b9fa647f4c6'].join('');
	const TEXT_EXTENSIONS = new Set(['.js', '.ejs', '.html', '.backup', '.json', '.map', '.txt', '.md']);

	const walkAll = (dir) =>
		fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : walkAll(full);
			return TEXT_EXTENSIONS.has(path.extname(entry.name)) ? [full] : [];
		});
	const read = (file) => fs.readFileSync(file, 'utf8');

	// Source text of every cryptoUtils.encryptJSON( ... ) call, found by balancing parentheses.
	const encryptCalls = (text) => {
		const needle = 'cryptoUtils.encryptJSON(';
		const calls = [];
		let from = 0;
		for (;;) {
			const at = text.indexOf(needle, from);
			if (at === -1) return calls;
			let depth = 1;
			let quote = null;
			let i = at + needle.length;
			for (; i < text.length && depth > 0; i += 1) {
				const ch = text[i];
				if (quote) {
					if (ch === '\\') i += 1;
					else if (ch === quote) quote = null;
				} else if (ch === '"' || ch === "'" || ch === '`') quote = ch;
				else if (ch === '(') depth += 1;
				else if (ch === ')') depth -= 1;
			}
			calls.push(text.slice(at, i));
			from = i;
		}
	};

	it('the old browser key appears in no file under public/, views/ or src/', () => {
		const offenders = [PUBLIC, VIEWS, SRC].flatMap(walkAll).filter((file) => read(file).includes(OLD_KEY));
		expect(offenders.map(rel)).toEqual([]);
	});

	it('the web-served backup copy of checkout_enbd.js is gone', () => {
		expect(fs.existsSync(path.join(PUBLIC_JS, 'checkout_enbd.js.backup'))).toBe(false);
	});

	it.each(Object.keys(CALL_SITES))('%s defines no inline CryptoUtils', (name) => {
		const text = read(path.join(PUBLIC_JS, name));
		expect(text).not.toMatch(/class\s+CryptoUtils\b/);
		expect(text).not.toMatch(/new\s+CryptoUtils\(/);
		expect(text).not.toMatch(/CryptoUtils\.prototype/);
	});

	it.each(Object.entries(CALL_SITES))(
		'%s: every encryptJSON call passes a known aud and a tid',
		(name, expectedCalls) => {
			const calls = encryptCalls(read(path.join(PUBLIC_JS, name)));
			expect(calls).toHaveLength(expectedCalls);
			for (const call of calls) {
				expect(call).toMatch(/aud:\s*CheckoutCrypto\.AUD\.[A-Z_]+/);
				expect(call).toMatch(/tid:\s*String\(/);
			}
		}
	);

	describe('views', () => {
		const pageScript = (name) => new RegExp(`<script[^>]*\\ssrc="[^"]*/js/${name.replace('.', '\\.')}(\\?[^"]*)?"`);
		// A script tag inside an HTML comment is not loaded, so it needs no shared module.
		const live = (file) => read(file).replace(/<!--[\s\S]*?-->/g, '');
		const loading = walkAll(VIEWS)
			.filter((file) => file.endsWith('.ejs'))
			.filter((file) => Object.keys(CALL_SITES).some((name) => pageScript(name).test(live(file))));

		it('finds the views that load these scripts', () => {
			expect(loading.length).toBeGreaterThanOrEqual(15);
		});

		it.each(loading.map((file) => [rel(file), file]))(
			'%s versions every page script so a stale cached copy cannot linger',
			(_label, file) => {
				const text = live(file);
				const tags = Object.keys(CALL_SITES)
					.map((name) => text.match(new RegExp(`<script[^>]*\\ssrc="[^"]*/js/${name.replace('.', '\\.')}[^"]*"`)))
					.filter(Boolean)
					.map((match) => match[0]);
				expect(tags.length).toBeGreaterThan(0);
				expect(tags.filter((tag) => !/\.js\?v=[\w.-]+"/.test(tag))).toEqual([]);
			}
		);

		it.each(loading.map((file) => [rel(file), file]))(
			'%s loads the shared module before its first page script',
			(_label, file) => {
				const text = live(file);
				const shared = text.search(
					new RegExp(`<script[^>]*\\ssrc="[^"]*/js/${SHARED_SCRIPT.replace('.', '\\.')}(\\?[^"]*)?"`)
				);
				const firstPage = Math.min(
					...Object.keys(CALL_SITES)
						.map((name) => text.search(pageScript(name)))
						.filter((at) => at >= 0)
				);
				expect(shared).toBeGreaterThanOrEqual(0);
				expect(shared).toBeLessThan(firstPage);
			}
		);
	});
});
