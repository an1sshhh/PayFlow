/**
 * Live traffic generator: plays a merchant's backend against a RUNNING PayFlow API through the
 * public merchant API only (X-Merchant-Id + X-Merchant-Secret), so the dashboard, routing metrics
 * and webhook deliveries move while you watch the admin panel.
 *
 * With Razorpay (the acquirer PayFlow ships) a payment is created PENDING with a Razorpay TEST
 * order and answered with `ref_link` - the hosted checkout page a customer pays on in a browser.
 * This script has no browser: it creates orders (and prints a few checkout links to open by hand); it never pays.
 * Orders are created with the merchant's own Razorpay keys (its acquirer entry); a merchant
 * without a usable Razorpay entry gets FAILED payments (NO_MERCHANT_ACQUIRER). Keep --count small:
 * with real test keys every payment is a real Razorpay test-mode order.
 *
 *   npm start                                                  # first terminal
 *   npm run simulate -- --count 5                              # 5 orders, then a summary
 *   npm run simulate -- --duration 60 --rate 0.5               # one order every 2 s for a minute
 *
 * Options (all optional):
 *   --url <base url>          default http://localhost:4000
 *   --merchant <merchant id>  default: the seeded demo merchant
 *   --key <merchant secret>   default: the seeded development secret of that merchant
 *   --count <n>               payments to send (ignored when --duration is set), default 10
 *   --duration <seconds>      keep sending for this long instead of a fixed count
 *   --rate <per second>       upper bound on new payments per second, default 5 (0 = no limit)
 *   --concurrency <n>         payments in flight at once, default 4
 *   --manual-rate <0..1>      share of card payments with captureMode "manual", default 0.15
 *   --capture-delay <ms>      wait before capturing a manual payment, default 1500
 *   --refund-rate <0..1>      share of captured payments refunded (full or partial), default 0.1
 *   --retry-rate <0..1>       share of creates re-sent with the same Idempotency-Key, default 0.05
 *   --links <n>               checkout links to print at the end, default 3
 *
 * It never touches the database and never talks to Razorpay itself (PayFlow does).
 */
const { randomUUID } = require('crypto');

const DEFAULTS = {
	url: 'http://localhost:4000',
	merchant: 'mer_demo000000000000000001',
	key: 'pf_sk_DemoKeyPayFlowLocalDevelopment0000000001',
	count: 10,
	duration: 0,
	rate: 5,
	concurrency: 4,
	'manual-rate': 0.15,
	'capture-delay': 1500,
	'refund-rate': 0.1,
	'retry-rate': 0.05,
	links: 3,
};

function parseArgs(argv) {
	const options = { ...DEFAULTS };
	for (let i = 0; i < argv.length; i++) {
		const name = argv[i].replace(/^--/, '');
		if (!(name in DEFAULTS))
			throw new Error(`Unknown option "${argv[i]}" (see the header of scripts/simulateTraffic.js)`);
		const value = argv[++i];
		if (value === undefined) throw new Error(`Option --${name} needs a value`);
		if (typeof DEFAULTS[name] === 'number') {
			options[name] = Number(value);
			if (!Number.isFinite(options[name]) || options[name] < 0)
				throw new Error(`Option --${name} must be a number >= 0`);
		} else {
			options[name] = value;
		}
	}
	options.url = options.url.replace(/\/+$/, '');
	return options;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const rand = (min, max) => min + Math.random() * (max - min);
const randInt = (min, max) => Math.floor(rand(min, max + 1));
const chance = (p) => Math.random() < p;
const pick = (items) => items[Math.floor(Math.random() * items.length)];
const digits = (length) => Array.from({ length }, () => randInt(0, 9)).join('');

function pickWeighted(entries) {
	const total = entries.reduce((sum, [, weight]) => sum + weight, 0);
	let roll = Math.random() * total;
	for (const [value, weight] of entries) {
		roll -= weight;
		if (roll < 0) return value;
	}
	return entries[entries.length - 1][0];
}

const NAMES = [
	'Aarav Shah',
	'Diya Menon',
	'Kabir Rao',
	'Meera Iyer',
	'Rohan Das',
	'Ananya Nair',
	'Vikram Joshi',
	'Isha Patel',
];
const methodDetails = {
	card: () => ({
		cardNetwork: pickWeighted([
			['visa', 45],
			['mastercard', 30],
			['rupay', 20],
			['amex', 5],
		]),
		cardLast4: digits(4),
	}),
	upi: () => ({ upiVpa: `shopper${digits(4)}@okbank` }),
	netbanking: () => ({ bankCode: pick(['HDFC', 'ICIC', 'SBIN', 'UTIB']) }),
	wallet: () => ({ walletProvider: pick(['paytm', 'phonepe', 'amazonpay']) }),
};

/** INR amount in paise: mostly small tickets, sometimes large ones. */
function inrAmount() {
	const roll = Math.random();
	if (roll < 0.6) return randInt(199, 1999) * 100;
	if (roll < 0.9) return randInt(2000, 9999) * 100;
	return randInt(10000, 60000) * 100;
}

function buildPayment(options, index) {
	const method = pickWeighted([
		['card', 45],
		['upi', 35],
		['netbanking', 12],
		['wallet', 8],
	]);
	const orderId = `SIM-${Date.now().toString(36).toUpperCase()}-${index}`;
	const name = pick(NAMES);
	const body = {
		amount: inrAmount(),
		currency: 'INR',
		method,
		methodDetails: methodDetails[method](),
		orderId,
		customer: { name, email: `${name.split(' ')[0].toLowerCase()}${digits(3)}@example.com` },
		description: `Order ${orderId}`,
		metadata: { channel: pick(['web', 'android', 'ios']), generator: 'simulateTraffic' },
	};
	if (method === 'card' && chance(options['manual-rate'])) body.captureMode = 'manual';
	return { body };
}

async function call(options, method, path, body, idempotencyKey) {
	const startedAt = Date.now();
	const headers = {
		'Content-Type': 'application/json',
		'X-Merchant-Id': options.merchant,
		'X-Merchant-Secret': options.key,
	};
	if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
	try {
		const response = await fetch(`${options.url}${path}`, {
			method,
			headers,
			body: body === undefined ? undefined : JSON.stringify(body),
			signal: AbortSignal.timeout(30000),
		});
		const json = await response.json().catch(() => null);
		return {
			httpStatus: response.status,
			body: json,
			ms: Date.now() - startedAt,
			replayed: response.headers.get('idempotent-replayed') === 'true',
		};
	} catch (error) {
		return { httpStatus: 0, body: null, ms: Date.now() - startedAt, networkError: error.message };
	}
}

function createStats() {
	const counters = new Map();
	return {
		counters,
		latencies: [],
		links: [],
		sent: 0,
		lastError: null,
		count(name) {
			counters.set(name, (counters.get(name) || 0) + 1);
		},
		fail(result, what) {
			this.count(
				result.httpStatus === 0
					? `${what}: network error`
					: `${what}: HTTP ${result.httpStatus} ${result.body?.error?.code ?? ''}`.trim()
			);
			this.lastError = result.networkError ?? result.body?.message ?? null;
		},
	};
}

async function runOne(options, index, stats) {
	const { body } = buildPayment(options, index);
	const key = randomUUID();
	const created = await call(options, 'POST', '/api/v1/payments', body, key);
	stats.latencies.push(created.ms);
	if (!created.body?.transaction_id) return stats.fail(created, 'create');

	const { transaction_id: paymentId, ref_link: link } = created.body;
	const checked = await call(options, 'GET', `/api/v1/payments/${paymentId}`);
	if (!checked.body?.transactionId) return stats.fail(checked, 'status check');
	let { status } = checked.body;
	stats.count(`payment ${status}`);
	if (link && stats.links.length < options.links) stats.links.push(link);

	if (chance(options['retry-rate'])) {
		// The client "lost" the answer and sends the same request again: PayFlow replays it.
		const retry = await call(options, 'POST', '/api/v1/payments', body, key);
		stats.count(retry.replayed && retry.body?.transaction_id === paymentId ? 'idempotent replay' : 'replay MISMATCH');
	}

	if (status === 'AUTHORIZED') {
		await sleep(options['capture-delay']);
		// Razorpay captures the full authorized amount only.
		const capture = await call(options, 'POST', `/api/v1/payments/${paymentId}/capture`, {}, randomUUID());
		if (!capture.body?.status) return stats.fail(capture, 'capture');
		status = capture.body.data.status;
		stats.count('capture');
	}

	if (['CAPTURED', 'PARTIAL_REFUNDED'].includes(status) && chance(options['refund-rate'])) {
		const full = chance(0.5);
		const refundBody = { reason: pick(['customer request', 'item returned']) };
		if (!full) refundBody.amount = Math.max(100, Math.round((body.amount * rand(0.2, 0.5)) / 100) * 100);
		const refund = await call(options, 'POST', `/api/v1/payments/${paymentId}/refunds`, refundBody, randomUUID());
		if (!refund.body?.status) return stats.fail(refund, 'refund');
		stats.count(`refund ${refund.body.status_code}${full ? ' (full)' : ' (partial)'}`);
	}
	return undefined;
}

function percentile(sorted, fraction) {
	if (sorted.length === 0) return 0;
	return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))];
}

function printSummary(stats, startedAt) {
	const seconds = (Date.now() - startedAt) / 1000;
	const sorted = [...stats.latencies].sort((a, b) => a - b);
	console.log('');
	console.log(
		`Sent ${stats.sent} payments in ${seconds.toFixed(1)} s (${(stats.sent / Math.max(seconds, 0.001)).toFixed(2)} / s)`
	);
	console.log('');
	for (const [name, count] of [...stats.counters.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
		console.log(`  ${String(count).padStart(5)}  ${name}`);
	}
	console.log('');
	console.log(
		`Create payment latency  p50 ${percentile(sorted, 0.5)} ms   p95 ${percentile(sorted, 0.95)} ms   max ${sorted[sorted.length - 1] ?? 0} ms`
	);
	if (stats.links.length > 0) {
		console.log('');
		console.log('Hosted checkout links (open in a browser to pay with a Razorpay test card / UPI id):');
		for (const link of stats.links) console.log(`  ${link}`);
	}
	if (stats.lastError) console.log(`Last error: ${stats.lastError}`);
}

async function main() {
	const options = parseArgs(process.argv.slice(2));
	const stats = createStats();
	const startedAt = Date.now();

	const health = await call(options, 'GET', '/health/live');
	if (health.httpStatus !== 200) {
		throw new Error(`No PayFlow API answers at ${options.url} - start it with "npm start"`);
	}
	const deadline = options.duration > 0 ? startedAt + options.duration * 1000 : null;
	console.log(
		deadline
			? `Sending traffic to ${options.url} for ${options.duration} s (rate <= ${options.rate || 'unlimited'}/s, concurrency ${options.concurrency}) ... Ctrl+C prints the summary`
			: `Sending ${options.count} payments to ${options.url} (rate <= ${options.rate || 'unlimited'}/s, concurrency ${options.concurrency}) ...`
	);

	let stopping = false;
	process.once('SIGINT', () => {
		stopping = true;
	});

	// Paces the starts of new payments to at most `rate` per second, shared by all workers.
	const spacingMs = options.rate > 0 ? 1000 / options.rate : 0;
	let nextStartAt = Date.now();
	const takeSlot = async () => {
		const now = Date.now();
		const startAt = Math.max(now, nextStartAt);
		nextStartAt = startAt + spacingMs;
		if (startAt > now) await sleep(startAt - now);
	};
	const more = () => !stopping && (deadline ? Date.now() < deadline : stats.sent < options.count);

	let lastReport = Date.now();
	const worker = async () => {
		while (more()) {
			const index = stats.sent++;
			await takeSlot();
			await runOne(options, index, stats);
			if (deadline && Date.now() - lastReport > 10000) {
				lastReport = Date.now();
				console.log(`  ... ${stats.sent} payments sent`);
			}
		}
	};
	await Promise.all(Array.from({ length: Math.max(1, Math.floor(options.concurrency)) }, worker));
	printSummary(stats, startedAt);
}

main().catch((error) => {
	console.error(error.message);
	process.exitCode = 1;
});
