/**
 * Generates two weeks of realistic platform history THROUGH the real services (payment, checkout,
 * refund, gateway, settlement, reconciliation) and the real background jobs, on a virtual clock
 * that walks from 14 days ago to now. Every record therefore carries a consistent historical
 * timestamp: payments, attempts, events, gateway transactions, ledger postings, metric buckets,
 * webhook deliveries and their retries, settlements and reconciliation reports.
 *
 * The acquirer is Razorpay - the REAL RazorpayClient, with its HTTP transport swapped for the
 * in-memory Razorpay mock the test suite uses (tests/fixtures/razorpayMock): no network, no keys.
 * Everything it creates is marked as DEMO data so nobody mistakes it for a real Razorpay record:
 * Razorpay receipts are prefixed `demo_`, Razorpay notes and the payments' metadata carry
 * `demo: 'true'`, mock ids contain `DEMO`, and gateway_transactions rows have `demo: true`.
 *
 * The timeline (one ordered list of actions):
 *  - payments spread over 14 days with a daily rhythm (Indian business hours), all methods, INR;
 *    each is created PENDING with a Razorpay order, then the customer acts on the hosted checkout
 *    page: pays (the completion is verified and captured), is declined, cancels, or pays and closes
 *    the browser (Razorpay's signed webhook finishes the payment, PayFlow captures it)
 *  - manual-capture payments captured or cancelled a little later
 *  - refunds (full and partial, some twice, some pending until Razorpay's refund.processed webhook)
 *  - a 45-minute Razorpay outage 4 days ago (the mock answers 503): failed payments, an open
 *    circuit, health checks marking the gateway DOWN, a recorded downtime and the recovery
 *  - a settlement every night from the Razorpay records (the last two days stay unsettled)
 *  - a clean reconciliation report two days ago (synced from Razorpay first)
 * and, at the real current time, two injected discrepancies found by a final reconciliation run.
 */
const { seedContext } = require('./seedContext.js');
const clock = require('./virtualClock.js');
const {
	GatewayDowntime,
	GatewayMetric,
	GatewayTransaction,
	Job,
	LedgerTransaction,
	Payment,
	ReconciliationReport,
	Refund,
	Settlement,
	WebhookDelivery,
} = require('../../src/database/models/index.js');
const checkoutService = require('../../src/modules/checkout/service.js');
const gatewayService = require('../../src/modules/gateway/service.js');
const { GatewayFactory } = require('../../src/modules/payment/gateways/GatewayFactory.js');
const RazorpayClient = require('../../src/modules/payment/gateways/razorpay/index.js');
const paymentService = require('../../src/modules/payment/service.js');
const reconciliationService = require('../../src/modules/reconciliation/service.js');
const refundService = require('../../src/modules/refund/service.js');
const settlementService = require('../../src/modules/settlement/service.js');
const webhookService = require('../../src/modules/webhook/service.js');
const { validateCancelPayment, validateCapturePayment, validateCreatePayment } = require('../../src/schema/payment.js');
const { validateInjectDiscrepancy, validateStartRun } = require('../../src/schema/reconciliation.js');
const { validateCreateRefund } = require('../../src/schema/refund.js');
const { validateGenerateSettlement } = require('../../src/schema/settlement.js');
const { queue } = require('../../src/shared/queue/index.js');
const { systemContext } = require('../../src/shared/utils/context.js');
const { JobNames, JobStatus } = require('../../src/types/jobNames.js');
const { PaymentStatus } = require('../../src/types/paymentStatus.js');
const { createRazorpayMock } = require('../../tests/fixtures/razorpayMock/index.js');

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const IST_OFFSET_MS = 330 * MINUTE; // the demo merchant's customers live in UTC+05:30
const HISTORY_DAYS = 14;

// Jobs the seed runs right after each action. The poll jobs of PENDING payments and refunds are
// not: run eagerly they would exhaust their attempts in a loop. Every seeded payment is finished by
// the customer's action, every pending refund by Razorpay's refund.processed webhook.
const RESOLUTION_JOBS = [
	JobNames.PAYMENT_AUTO_CAPTURE,
	JobNames.PAYMENT_RESOLVE_TIMEOUT,
	JobNames.PAYMENT_REVERSE_LATE_CHARGE,
];

/** Declines a customer can run into on Razorpay Checkout (error_reason values). */
const DECLINE_REASONS = [
	'payment_declined',
	'insufficient_funds',
	'card_expired',
	'incorrect_otp',
	'payment_risk_check_failed',
	'transaction_limit_exceeded',
];

// ---------------------------------------------------------------------------------------------
// Random data
// ---------------------------------------------------------------------------------------------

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

const FIRST_NAMES = [
	'Aarav',
	'Diya',
	'Kabir',
	'Meera',
	'Rohan',
	'Ananya',
	'Vikram',
	'Isha',
	'Arjun',
	'Neha',
	'Sanjay',
	'Priya',
	'Farhan',
	'Lakshmi',
	'Dev',
	'Zoya',
	'Nikhil',
	'Tara',
];
const LAST_NAMES = [
	'Sharma',
	'Iyer',
	'Patel',
	'Reddy',
	'Nair',
	'Gupta',
	'Khan',
	'Menon',
	'Das',
	'Joshi',
	'Kulkarni',
	'Bose',
	'Singh',
	'Rao',
];
const PRODUCTS = [
	'Running shoes',
	'Cotton kurta',
	'Wireless earbuds',
	'Coffee beans 1kg',
	'Yoga mat',
	'Desk lamp',
	'Backpack',
	'Smart watch',
	'Cookware set',
	'Book bundle',
	'Gift card',
	'Monthly subscription',
];

// Card networks and the rest of the method details, per method.
const METHODS = [
	['card', 45],
	['upi', 35],
	['netbanking', 12],
	['wallet', 8],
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
	upi: () => ({ upiVpa: `${pick(FIRST_NAMES).toLowerCase()}${digits(3)}@okbank` }),
	netbanking: () => ({ bankCode: pick(['HDFC', 'ICIC', 'SBIN', 'UTIB', 'KKBK']) }),
	wallet: () => ({ walletProvider: pick(['paytm', 'phonepe', 'amazonpay', 'mobikwik']) }),
};

/** INR amount in paise: mostly everyday tickets, sometimes large ones. */
function inrAmount() {
	const roll = Math.random();
	if (roll < 0.6) return randInt(199, 1999) * 100;
	if (roll < 0.9) return randInt(2000, 9999) * 100;
	if (roll < 0.99) return randInt(10000, 49999) * 100;
	return randInt(50000, 200000) * 100;
}

function customer() {
	const first = pick(FIRST_NAMES);
	const last = pick(LAST_NAMES);
	return {
		name: `${first} ${last}`,
		email: `${first}.${last}${randInt(1, 99)}@example.com`.toLowerCase(),
		phone: `+91${pick(['98', '97', '91', '88', '70'])}${digits(8)}`,
	};
}

// ---------------------------------------------------------------------------------------------
// Timeline
// ---------------------------------------------------------------------------------------------

/** Start of the IST calendar day `daysAgo` days before today, as a UTC timestamp. */
function istMidnight(daysAgo) {
	const istNow = clock.realNow() + IST_OFFSET_MS;
	return Math.floor(istNow / DAY) * DAY - IST_OFFSET_MS - daysAgo * DAY;
}

/** A moment of a past day following the daily rhythm of online shopping (IST hours). */
function businessMoment(daysAgo) {
	const hour = pickWeighted([
		...[0, 1, 2, 3, 4, 5, 6].map((h) => [h, 0.25]),
		...[7, 8, 9].map((h) => [h, 1]),
		...[10, 11, 12, 13].map((h) => [h, 2]),
		...[14, 15, 16, 17].map((h) => [h, 1.6]),
		...[18, 19, 20, 21, 22].map((h) => [h, 2.4]),
		[23, 0.8],
	]);
	return istMidnight(daysAgo) + hour * HOUR + randInt(0, HOUR - 1);
}

class Timeline {
	constructor() {
		this.actions = [];
		this.sequence = 0;
	}

	/** Adds an action; actions run in time order (insertion order for equal times). */
	at(time, label, run) {
		const action = { time, order: this.sequence++, label, run };
		let low = 0;
		let high = this.actions.length;
		while (low < high) {
			const mid = (low + high) >> 1;
			const other = this.actions[mid];
			if (other.time < time || (other.time === time && other.order < action.order)) low = mid + 1;
			else high = mid;
		}
		this.actions.splice(low, 0, action);
	}

	next() {
		return this.actions.shift();
	}
}

// ---------------------------------------------------------------------------------------------
// Razorpay (the real client on the in-memory mock)
// ---------------------------------------------------------------------------------------------

/**
 * Replaces the app's Razorpay client for the duration of the seed with a demo client whose HTTP
 * layer is the Razorpay mock. Payments use the demo merchant's own account (its acquirer entry);
 * the mock plays that account (`credentials`: accepts its keys, signs Checkout answers and webhooks
 * with its secrets). The demo client itself holds no platform keys. Returns the mock.
 * @param {{ keyId: string, keySecret: string, webhookSecret: string }} credentials
 */
function installDemoRazorpay(credentials) {
	const mock = createRazorpayMock({ demo: true, credentials });
	const client = new RazorpayClient({
		keyId: '',
		keySecret: '',
		webhookSecret: '',
		fetchImpl: mock.fetch,
		demo: true,
		requestTimeoutMs: 5000,
		maxRetries: 0,
	});
	GatewayFactory.register('razorpay', client);
	return mock;
}

// ---------------------------------------------------------------------------------------------
// Generator
// ---------------------------------------------------------------------------------------------

/**
 * @param {object} input
 * @param {object} input.merchant the demo merchant
 * @param {object} input.admin    the platform admin user
 * @param {{ owner: object, developer: object }} input.users
 * @param {object} input.apiKey   the merchant's API key document
 * @param {object} input.razorpayCredentials the demo merchant's Razorpay account (the mock plays it)
 * @param {number} input.count    number of regular payments (an outage burst is added)
 * @param {(line: string) => void} [input.log]
 * @returns {Promise<{ lines: [string, string|number][] }>} summary for the console
 */
async function generateHistory({ merchant, admin, users, apiKey, razorpayCredentials, count, log = () => undefined }) {
	const endMs = clock.realNow() - 5 * MINUTE;
	const timeline = new Timeline();
	const problems = [];
	const stats = { created: 0, captures: 0, cancels: 0, refunds: 0, settlements: 0, webhooks: 0 };
	let orderSequence = 1000;
	const mock = installDemoRazorpay(razorpayCredentials);

	const adminCtx = () => seedContext.user(admin, null);
	const record = (label, error) => {
		problems.push(`${label}: ${error?.message || error}`);
	};

	/** Runs everything the last action queued: captures, timeouts, refund polls, webhooks. */
	async function runQueuedWork() {
		try {
			await queue.runUntilIdle({ names: RESOLUTION_JOBS, ignoreRunAt: true, maxJobs: 200 });
		} catch (error) {
			record('background jobs', error);
		}
		await deliverWebhooks();
	}

	/**
	 * Delivers the queued merchant webhooks. Retries are due after their backoff delay, so the
	 * virtual clock is moved forward to each retry: attempts carry realistic timestamps.
	 */
	async function deliverWebhooks() {
		for (let round = 0; round < 20; round++) {
			try {
				await queue.runUntilIdle({ names: [JobNames.WEBHOOK_DELIVER], maxJobs: 500 });
			} catch (error) {
				record('webhook delivery', error);
				return;
			}
			const next = await Job.findOne({ name: JobNames.WEBHOOK_DELIVER, status: JobStatus.QUEUED })
				.sort({ runAt: 1 })
				.select('runAt')
				.lean();
			if (!next) return;
			const dueMs = new Date(next.runAt).getTime() + 1;
			if (dueMs > clock.realNow()) return; // a retry in the real future: the API server's worker sends it
			clock.advanceTo(dueMs);
		}
	}

	/** A Razorpay webhook, signed by the mock, delivered the way POST /webhooks/razorpay/:merchantId does it. */
	async function deliverRazorpayWebhook(event, entities) {
		const hook = mock.webhook(event, entities);
		const ctx = systemContext(`seed_${clock.now()}`, 'razorpay.webhook');
		const result = await webhookService.receiveGatewayCallback(
			'razorpay',
			hook.rawBody,
			hook.signature,
			ctx,
			{ eventId: hook.eventId },
			{ merchantId: merchant._id }
		);
		if (!result.success) record(`webhook ${event}`, result.message);
		else stats.webhooks++;
	}

	const checkoutCtx = () => systemContext(`seed_${clock.now()}`, 'checkout');
	const tokenOf = (payment) => new URL(payment.nextAction.url).searchParams.get('token');

	async function capture(paymentId) {
		const payment = await Payment.findById(paymentId).lean();
		if (payment?.status !== PaymentStatus.AUTHORIZED) return;
		// Razorpay captures the full authorized amount only.
		const result = await paymentService.capturePayment(
			paymentId,
			validateCapturePayment({}).data,
			seedContext.apiKey(apiKey)
		);
		if (!result.success) return record(`capture ${paymentId}`, result.message);
		stats.captures++;
		scheduleRefunds(result.data);
	}

	async function cancel(paymentId) {
		const payment = await Payment.findById(paymentId).lean();
		if (payment?.status !== PaymentStatus.AUTHORIZED) return;
		const input = validateCancelPayment({
			reason: pick(['customer abandoned the order', 'stock unavailable', 'duplicate order']),
		}).data;
		const result = await paymentService.cancelPayment(paymentId, input, seedContext.apiKey(apiKey));
		if (!result.success) return record(`cancel ${paymentId}`, result.message);
		stats.cancels++;
	}

	async function refund(paymentId, share, followUp) {
		const payment = await Payment.findById(paymentId).lean();
		if (![PaymentStatus.CAPTURED, PaymentStatus.PARTIALLY_REFUNDED].includes(payment?.status)) return;
		const available = payment.amountCaptured - payment.amountRefunded - payment.amountRefundPending;
		if (available < 100) return;
		const body = { reason: pick(['customer request', 'item returned', 'damaged in transit', 'order cancelled']) };
		if (share < 1) body.amount = Math.max(100, Math.min(available, Math.round((available * share) / 100) * 100));
		const validation = validateCreateRefund(body);
		if (!validation.success) return record(`refund ${paymentId}`, validation.message);
		// Some refunds stay pending at Razorpay for a while and are announced by refund.processed.
		const slow = chance(0.2);
		if (slow) mock.nextRefunds('pending');
		const result = await refundService.createRefund(
			merchant._id,
			{ ...validation.data, paymentId },
			seedContext.apiKey(apiKey)
		);
		if (!result.success) return record(`refund ${paymentId}`, result.message);
		stats.refunds++;
		// paymentDBO stamps refundedAt / updatedAt with the database clock: keep them on the timeline.
		const virtualNow = new Date(clock.now());
		await Payment.collection.updateOne(
			{ _id: paymentId, refundedAt: { $gt: virtualNow } },
			{ $set: { refundedAt: virtualNow } }
		);
		await Payment.collection.updateOne(
			{ _id: paymentId, updatedAt: { $gt: virtualNow } },
			{ $set: { updatedAt: virtualNow } }
		);
		if (slow && result.data.status === 'PENDING' && result.data.gatewayRefundRef) {
			const refundRef = result.data.gatewayRefundRef;
			const at = Math.min(clock.now() + rand(30 * MINUTE, 6 * HOUR), endMs);
			timeline.at(at, `refund processed ${refundRef}`, async () => {
				const entity = mock.settleRefund(refundRef, 'processed');
				await deliverRazorpayWebhook('refund.processed', { refund: entity, payment: mock.payment(entity.payment_id) });
			});
		}
		if (followUp) {
			const at = clock.now() + rand(HOUR, 2 * DAY);
			if (at < endMs) timeline.at(at, `second refund ${paymentId}`, () => refund(paymentId, rand(0.3, 0.6), false));
		}
	}

	function scheduleRefunds(payment) {
		if (payment.status !== PaymentStatus.CAPTURED || !chance(0.13)) return;
		const at = clock.now() + rand(2 * HOUR, 3 * DAY);
		if (at >= endMs) return;
		const full = chance(0.55);
		timeline.at(at, `refund ${payment._id}`, () =>
			refund(payment._id, full ? 1 : rand(0.2, 0.5), !full && chance(0.35))
		);
	}

	/** After the customer acted: manual captures and cancellations later, refunds of captured ones. */
	function followUp(payment) {
		if (payment.status === PaymentStatus.AUTHORIZED) {
			if (Math.random() < 0.86) {
				const at = clock.now() + rand(5 * MINUTE, 2 * HOUR);
				if (at < endMs) timeline.at(at, `capture ${payment._id}`, () => capture(payment._id));
			} else {
				const at = clock.now() + rand(10 * MINUTE, 5 * HOUR);
				if (at < endMs) timeline.at(at, `cancel ${payment._id}`, () => cancel(payment._id));
			}
		} else {
			scheduleRefunds(payment);
		}
	}

	/**
	 * What the customer does on the hosted checkout page after the merchant created the payment:
	 *   82 % pay (Checkout's signed answer is verified, read back from Razorpay and captured),
	 *    7 % are declined, 4 % cancel on the page, 4 % pay and close the browser (Razorpay's
	 *    webhook finishes the payment), 3 % pay with an account that auto-captures (webhook).
	 */
	async function customerActs(payment) {
		const roll = Math.random();
		const method = payment.method === 'card' ? 'card' : payment.method;
		if (roll < 0.82) {
			const { checkout } = mock.customerPays(payment.gatewayRef, { method });
			const page = await checkoutService.completeCheckout(
				payment._id,
				{ token: tokenOf(payment), ...checkout },
				checkoutCtx()
			);
			if (!page.redirect) record(`checkout ${payment._id}`, page.locals?.message ?? page.status);
		} else if (roll < 0.89) {
			mock.customerPays(payment.gatewayRef, { method, outcome: 'failed', errorReason: pick(DECLINE_REASONS) });
			await checkoutService.completeCheckout(payment._id, { token: tokenOf(payment), status: 'failed' }, checkoutCtx());
		} else if (roll < 0.93) {
			await checkoutService.cancelCheckout(payment._id, { token: tokenOf(payment) }, checkoutCtx());
		} else if (roll < 0.97) {
			const { payment: entity } = mock.customerPays(payment.gatewayRef, { method });
			await deliverRazorpayWebhook('payment.authorized', { payment: entity });
		} else {
			const { payment: entity } = mock.customerPays(payment.gatewayRef, { method, outcome: 'captured' });
			await deliverRazorpayWebhook('payment.captured', { payment: entity });
			await deliverRazorpayWebhook('order.paid', { payment: entity, order: mock.order(payment.gatewayRef) });
		}
		await queue.runUntilIdle({ names: [JobNames.PAYMENT_AUTO_CAPTURE], ignoreRunAt: true, maxJobs: 20 });
		return Payment.findById(payment._id).lean();
	}

	/** One payment as the merchant's checkout (or, sometimes, the panel's test page) sends it. */
	async function createPayment({ outage = false } = {}) {
		const method = outage ? pick(['card', 'card', 'netbanking', 'wallet']) : pickWeighted(METHODS);
		const orderId = `ORD-${++orderSequence}`;
		const product = pick(PRODUCTS);
		const body = {
			amount: inrAmount(),
			currency: 'INR',
			method,
			methodDetails: methodDetails[method](),
			orderId,
			customer: customer(),
			description: `${product} - ${orderId}`,
			// Seeded demo data, never a real Razorpay payment.
			metadata: { channel: pick(['web', 'android', 'ios']), product, demo: 'true' },
			returnUrl: `https://demo-store.example.com/orders/${orderId}/done`,
		};
		if (method === 'card' && chance(0.15)) body.captureMode = 'manual';

		const validation = validateCreatePayment(body);
		if (!validation.success) return record(`payment ${orderId}`, validation.message);
		const fromPanel = chance(0.03);
		const ctx = fromPanel ? seedContext.user(users.developer, merchant._id) : seedContext.apiKey(apiKey);
		const result = await paymentService.createPayment(merchant._id, validation.data, ctx);
		if (!result.success) return record(`payment ${orderId}`, result.message);
		stats.created++;

		let payment = result.data;
		if (payment.status === PaymentStatus.PENDING && payment.nextAction) {
			// The customer is on the hosted checkout page a few seconds later.
			clock.advanceTo(clock.now() + randInt(20, 180) * 1000);
			payment = await customerActs(payment);
		}
		followUp(payment);
	}

	function setOutage(down) {
		if (down) {
			// Razorpay answers 503 to everything until the outage ends.
			mock.failNext(
				{ method: 'POST', path: '/orders' },
				{ status: 503, body: { error: { code: 'SERVER_ERROR', description: 'Service unavailable' } } },
				{ times: 100000 }
			);
			mock.failNext(
				{ method: 'GET', path: '/orders' },
				{ status: 503, body: { error: { code: 'SERVER_ERROR', description: 'Service unavailable' } } },
				{ times: 100000 }
			);
		} else {
			mock.clearFaults();
		}
	}

	async function healthChecks() {
		const result = await gatewayService.runHealthChecks(
			systemContext(`seed_${clock.now()}`, JobNames.GATEWAY_HEALTH_CHECK)
		);
		if (!result.success) record('health check', result.message);
	}

	async function settleAll(periodEndMs) {
		const input = validateGenerateSettlement({
			gatewayCode: 'razorpay',
			currency: 'INR',
			periodEnd: new Date(periodEndMs).toISOString(),
		});
		if (!input.success) return record('settlement', input.message);
		const result = await settlementService.generateSettlement(input.data, adminCtx());
		if (result.success) stats.settlements++;
		else if (result.code !== 'NOTHING_TO_SETTLE') record('settlement razorpay INR', result.message);
	}

	async function reconcile() {
		const result = await reconciliationService.startRun(validateStartRun({}).data, adminCtx());
		if (!result.success) return record('reconciliation', result.message);
		await queue.runUntilIdle({ names: [JobNames.RECONCILIATION_RUN], ignoreRunAt: true });
		return ReconciliationReport.findById(result.data._id).lean();
	}

	// ---- build the timeline ----
	for (let i = 0; i < count; i++) {
		// Slightly more traffic on recent days: the store is growing.
		const daysAgo = pickWeighted(Array.from({ length: HISTORY_DAYS }, (_, d) => [d, 1 + (HISTORY_DAYS - d) * 0.06]));
		let at = businessMoment(daysAgo);
		if (at >= endMs) at = endMs - randInt(1, 6 * HOUR);
		timeline.at(at, 'payment', () => createPayment());
	}

	const outageStart = istMidnight(4) + 13 * HOUR + 10 * MINUTE;
	const outageEnd = outageStart + 45 * MINUTE;
	timeline.at(outageStart, 'outage start', () => setOutage(true));
	// Probes every 10 minutes around the outage: two failures mark the gateway DOWN, two healthy
	// probes after the outage bring it back UP and close the downtime.
	for (let at = outageStart - 10 * MINUTE; at <= outageEnd + 30 * MINUTE; at += 10 * MINUTE) {
		timeline.at(at, 'health check', healthChecks);
	}
	for (let i = 0; i < 24; i++) {
		timeline.at(outageStart + 2 * MINUTE + i * 100 * 1000, 'outage payment', () => createPayment({ outage: true }));
	}
	timeline.at(outageEnd, 'outage end', () => setOutage(false));

	for (let daysAgo = HISTORY_DAYS - 2; daysAgo >= 2; daysAgo--) {
		const midnight = istMidnight(daysAgo);
		timeline.at(midnight + 90 * MINUTE, 'settlement', () => settleAll(midnight));
	}
	let cleanReport = null;
	timeline.at(istMidnight(2) + 3 * HOUR, 'reconciliation', async () => {
		cleanReport = await reconcile();
	});

	// ---- walk it on the virtual clock ----
	clock.install();
	try {
		clock.setTo(istMidnight(HISTORY_DAYS));
		let done = 0;
		for (let action = timeline.next(); action; action = timeline.next()) {
			clock.advanceTo(action.time);
			try {
				await action.run();
			} catch (error) {
				record(action.label, error);
			}
			await runQueuedWork();
			if (++done % 100 === 0) log(`  ... ${done} actions, virtual time ${new Date(clock.now()).toISOString()}`);
		}
		clock.advanceTo(clock.realNow());
	} finally {
		clock.uninstall();
	}

	// ---- now: a health check, two discrepancies and the reconciliation that finds them ----
	await healthChecks();
	await runQueuedWork();
	const recent = await Payment.find({
		merchantId: merchant._id,
		status: PaymentStatus.CAPTURED,
		capturedAt: { $gte: new Date(Date.now() - 20 * HOUR) },
	})
		.sort({ capturedAt: -1 })
		.limit(10)
		.lean();
	const injections = [];
	for (const [type, delta] of [
		['AMOUNT_MISMATCH', 500],
		['FEE_MISMATCH', 75],
	]) {
		for (const payment of recent) {
			if (injections.some((injected) => injected.paymentId === payment._id)) continue;
			const result = await reconciliationService.injectDiscrepancy(
				validateInjectDiscrepancy({ type, paymentId: payment._id, delta }).data,
				adminCtx()
			);
			if (result.success) {
				injections.push({ type, paymentId: payment._id });
				break;
			}
		}
	}
	const finalReport = await reconcile();

	// Jobs that only mattered while the history was written (poll jobs of payments that the
	// customer's action already finished) must not run against the API's own client later.
	await Job.deleteMany({
		name: { $in: [JobNames.PAYMENT_POLL_STATUS, JobNames.REFUND_POLL_STATUS] },
		status: JobStatus.QUEUED,
	});

	// ---- summary ----
	const countBy = async (Model, field, filter = {}) => {
		const rows = await Model.aggregate([
			{ $match: filter },
			{ $group: { _id: `$${field}`, n: { $sum: 1 } } },
			{ $sort: { n: -1 } },
		]);
		return rows.map((row) => `${row._id} ${row.n}`).join(', ');
	};
	const scoped = { merchantId: merchant._id };
	const lines = [
		['payments', `${await Payment.countDocuments(scoped)} (${await countBy(Payment, 'status', scoped)})`],
		[
			'razorpay (demo mock)',
			`${mock.state.orders.size} orders, ${mock.state.payments.size} payments, ${mock.state.refunds.size} refunds`,
		],
		['razorpay webhooks', `${stats.webhooks} delivered`],
		['captures / cancels', `${stats.captures} manual captures, ${stats.cancels} cancellations`],
		['refunds', await countBy(Refund, 'status', scoped)],
		['gateway transactions', `${await GatewayTransaction.countDocuments({ demo: true })} (all marked demo)`],
		['ledger transactions', await countBy(LedgerTransaction, 'type')],
		['webhook deliveries', await countBy(WebhookDelivery, 'status', scoped)],
		['settlements', `${await Settlement.countDocuments()} posted`],
		['gateway downtimes', await GatewayDowntime.countDocuments()],
		['metric buckets', `${await GatewayMetric.countDocuments()} (last 7 days are kept)`],
		[
			'reconciliation',
			[cleanReport, finalReport]
				.filter(Boolean)
				.map((report) => `${report.status} with ${report.summary?.totals?.discrepancies ?? '?'} discrepancies`)
				.join('; '),
		],
		['injected', injections.map((injection) => `${injection.type} on ${injection.paymentId}`).join(', ') || 'none'],
	];
	if (problems.length > 0) {
		lines.push(['problems', problems.length]);
		for (const problem of problems.slice(0, 10)) lines.push(['  -', problem]);
	}
	return { lines, problems };
}

module.exports = { generateHistory };
