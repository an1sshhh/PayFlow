/**
 * Makes a PayFlow-branded copy of the panel source in local/.build, which build-client.js then builds.
 * src/ and public/ stay exact copies of the original. Brand files are in client/brand.
 */
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const client = path.join(__dirname, 'client');
const brand = path.join(client, 'brand');
const work = path.join(__dirname, '.build');

const read = (file) => fs.readFileSync(file, 'utf8');
const inWork = (file) => path.join(work, file);

/** Replaces text that must exist, so a change in the original source fails the build instead of losing the brand. */
function edit(file, pairs) {
	let text = read(inWork(file));
	for (const [from, to] of pairs) {
		const next = text.replace(from, () => to);
		if (next === text) throw new Error(`Branding: ${from} not found in ${file}`);
		text = next;
	}
	fs.writeFileSync(inWork(file), text);
}

function append(file, brandFile) {
	fs.appendFileSync(inWork(file), read(path.join(brand, brandFile)));
}

// ── Colours ─────────────────────────────────────────────────────────────────
function toHsl(hex) {
	const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
	const max = Math.max(r, g, b);
	const min = Math.min(r, g, b);
	const d = max - min;
	const l = (max + min) / 2;
	if (!d) return [0, 0, l];
	const s = d / (1 - Math.abs(2 * l - 1));
	const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
	return [h * 60, s, l];
}

function toHex(h, s, l) {
	const f = (n) => {
		const k = (n + h / 30) % 12;
		const v = l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
		return Math.round(v * 255).toString(16).padStart(2, '0');
	};
	return `#${f(0)}${f(8)}${f(4)}`;
}

/** PayFlow has no red: styles use its amber set, charts and statuses in code use navy. Violet becomes blue or teal. */
function brandColour(hex, isCode) {
	const [h, s, l] = toHsl(hex);
	if (s < 0.25) return null;
	if (h < 16 || h > 338) {
		if (isCode) return toHex(212, 0.4, l > 0.8 ? l : l * 0.62);
		if (l > 0.9) return '#fcf4e3';
		if (l > 0.72) return '#ebd39e';
		return l < 0.33 ? '#8a5a12' : '#9a6418';
	}
	if (h >= 235 && h <= 338 && l > 0.15 && l < 0.985) return h < 252 ? toHex(215, 0.7, l * 0.85) : toHex(168, 0.55, l * 0.75 + (l > 0.85 ? 0.23 : 0));
	return null;
}

function recolour(text, isCode) {
	return text
		.replace(/#([0-9a-f]{6}|[0-9a-f]{3})\b(?!-)/gi, (match, hex) => {
			const full = hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex;
			return brandColour(full, isCode) ?? match;
		})
		.replace(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?=[,)])/g, (match, ...c) => {
			const [h, s] = toHsl(c.slice(0, 3).map((v) => Number(v).toString(16).padStart(2, '0')).join(''));
			if (s < 0.25 || !(h < 16 || h > 338)) return match;
			return match.replace(/\(.*/, isCode ? '(34, 54, 77' : '(183, 121, 31');
		})
		.replace(/(\bcolor:\s*)red\b/g, '$1#8a5a12');
}

// ── Names and fonts ─────────────────────────────────────────────────────────
const rename = (text) => text.replace(/\bVe[Pp]ay\b/g, 'PayFlow').replace(/\bVEPAY\b/g, 'PAYFLOW').replace(/alt="Vernost"/g, 'alt="PayFlow"');
const refont = (text) => text.replace(/(font-family:\s*)'?Inter'?(?:\s*,[^;}"!]*)?(?=\s*[;}"!])/g, "$1'Inter', Arial, Helvetica, sans-serif");

// "... Subscription Vepay" here is a value looked up in the database, not a label.
const KEEP_NAMES = new Set(['subscription.component.ts']);
// Colours the user picks from: accents in the theme menu, text colours in the editor.
const KEEP_COLOURS = new Set(['theme-preferences.service.ts', 'vms-rich-text-editor.component.ts']);

function brandSource(dir) {
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const file = path.join(dir, entry.name);
		if (entry.isDirectory()) brandSource(file);
		if (!/\.(ts|html|s?css)$/.test(entry.name) || entry.name.endsWith('.spec.ts')) continue;
		const before = read(file);
		let text = before;
		if (!KEEP_COLOURS.has(entry.name)) text = recolour(text, entry.name.endsWith('.ts'));
		if (!KEEP_NAMES.has(entry.name)) text = rename(text);
		// The @font-face named Inter (dirham sign) has to keep its plain name.
		text = text.split(/(@font-face\s*{[^}]*})/).map((part) => (part.startsWith('@font-face') ? part : refont(part))).join('');
		if (text !== before) fs.writeFileSync(file, text);
	}
}

function prepare() {
	fs.rmSync(work, { recursive: true, force: true });
	for (const item of ['src', 'public', 'tsconfig.json', 'tsconfig.app.json']) {
		fs.cpSync(path.join(root, item), inWork(item), { recursive: true });
	}
	fs.copyFileSync(path.join(client, 'angular.json'), inWork('angular.json'));
	fs.copyFileSync(path.join(client, 'view_service.local.ts'), inWork('src/app/shared/view_service.ts'));

	brandSource(inWork('src'));

	const reportLogo = path.join(brand, 'public/brand/logo-report.svg');
	const reportLogoUri = `data:image/svg+xml;base64,${fs.readFileSync(reportLogo).toString('base64')}`;
	const dataUri = /data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+/;

	fs.cpSync(path.join(brand, 'public'), inWork('public'), { recursive: true });
	fs.copyFileSync(path.join(brand, 'public/icons/icon-192x192.png'), inWork('public/logo.png'));
	fs.copyFileSync(reportLogo, inWork('src/assets/images/vepaylogo.svg'));
	fs.copyFileSync(path.join(brand, 'public/icons/icon-192x192.png'), inWork('src/assets/images/cmpnylogo.png'));
	fs.copyFileSync(path.join(brand, 'auth-showcase.component.ts'), inWork('src/app/modules/auth/shared/auth-showcase.component.ts'));

	edit('src/index.html', [
		['<title>PayFlow Admin</title>', '<title>PayFlow</title>'],
		['type="image/png" href="/favicon.ico"', 'type="image/svg+xml" href="/brand/favicon.svg"'],
		['PayFlow administration panel — Vernost loyalty-funded payment orchestration.', 'PayFlow payment orchestration and smart routing panel'],
		['name="theme-color" content="#1A5FBE"', 'name="theme-color" content="#0d1b2a"'],
		[/\s*<!-- Google Fonts: Inter -->\s*<link[^>]*>/, ''],
	]);
	// A favicon uploaded in the panel's site settings still wins; the server sends an empty body when there is none.
	edit('src/app/app.component.ts', [
		[
			/link\.href = (`[^`]*`);/,
			"const uploaded = new Image();\n      uploaded.onload = () => { link.type = ''; link.href = uploaded.src; };\n      uploaded.src = `${environment.apiUrl}/base/site/image/fevicon.png`;",
		],
	]);
	edit('src/app/layouts/sidebar/sidebar.component.ts', [
		["'/assets/images/vepaylogo.svg'", "event.target.classList.contains('collapsed-logo') ? '/brand/favicon.svg' : '/brand/logo-on-dark.svg'"],
	]);
	for (const file of [
		'layouts/main-layout.component.ts',
		'modules/auth/login/login.component.ts',
		'modules/auth/forgot-password/forgot-password.component.ts',
		'modules/auth/reset-password/reset-password.component.ts',
		'modules/auth/otp-verification/otp-verification.component.ts',
		'modules/auth/merchant-change-password/merchant-change-password.component.ts',
	]) edit(`src/app/${file}`, [["'/assets/images/vepaylogo.svg'", "'/brand/logo.svg'"]]);
	edit('src/app/shared/services/theme-preferences.service.ts', [["'Vernost Blue'", "'PayFlow Blue'"]]);
	edit('src/app/reports/eod-report/eod-report.component.ts', [[dataUri, reportLogoUri]]);
	edit('src/app/reports-server/reports/enbd-eod/enbd-eod.component.ts', [[dataUri, reportLogoUri]]);
	edit('src/app/reports/recon-txn-compare/recon-compare-report-pdf.ts', [
		['RED: RGB = [200, 30, 30]', 'RED: RGB = [138, 90, 18]'],
		['VIOLET: RGB = [99, 72, 200]', 'VIOLET: RGB = [31, 138, 112]'],
		["label(doc, 'vepay'", "label(doc, 'PayFlow'"],
	]);
	edit('src/assets/vms_images/view.svg', [[/#6B46C1/gi, '#1a5fbe']]);
	// New cache names, so browsers drop the old logo and icons.
	edit('public/sw.js', [["CACHE_VERSION = 'v2'", "CACHE_VERSION = 'payflow-1'"]]);

	append('src/styles.scss', 'theme.scss');
	append('src/app/layouts/sidebar/sidebar.component.css', 'sidebar.css');
	append('src/app/layouts/main-layout.component.scss', 'layout.scss');
	append('src/app/modules/auth/shared/auth-shell.scss', 'auth-shell.scss');
	return work;
}

module.exports = { prepare };
