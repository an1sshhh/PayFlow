/**
 * An in-memory stand-in for the Razorpay REST API (https://api.razorpay.com/v1), plugged into the
 * REAL RazorpayClient as its `fetchImpl`. Everything above the HTTP layer - Basic auth, timeouts,
 * retries, the mapping of entities and errors, gateway_transactions records - runs for real; only
 * the network is replaced. Used by the test suite and by `npm run seed` (demo history without
 * network or keys). Never used by the application itself.
 *
 *   const mock = createRazorpayMock();
 *   const client = new RazorpayClient({ ...mock.credentials, fetchImpl: mock.fetch });
 *   const { checkout } = mock.customerPays(orderId);              // what Razorpay Checkout returns
 *   mock.failNext({ method: 'POST', path: /\/capture$/ }, 'timeout', { applyFirst: true });
 *   const hook = mock.webhook('payment.captured', { payment });  // { rawBody, signature, eventId }
 *
 * Accounts: by default the mock knows one Razorpay account, `credentials` (MOCK_CREDENTIALS). Pass
 * `accounts: [{ keyId, keySecret, webhookSecret?, account? }, ...]` to accept several (one per
 * merchant) instead - key pairs with the same `account` are rotated keys of one account; any other key pair gets 401 "Authentication failed", as Razorpay answers. Every recorded
 * call carries the `keyId` its Basic auth header named (never the secret). Like real Razorpay
 * accounts, each account only sees its own orders, payments and refunds (another account's id
 * answers "does not exist"); Checkout answers are signed with the key secret of the order's
 * account, and `webhook(..., { account: keyId })` signs with that account's webhook secret.
 *
 * Behaviour follows Razorpay's documented API: amounts in paise, `order -> payments`, capture of
 * the full authorized amount only, refunds with X-Refund-Idempotency, collections with
 * from / to / count / skip, and errors as { error: { code, description, source, step, reason } }.
 */
const crypto = require('crypto');

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** Throwaway credentials of the mock (they authenticate against the mock only). */
const MOCK_CREDENTIALS = Object.freeze({
	keyId: 'rzp_test_PayFlowMock0001',
	keySecret: 'mock_key_secret_not_a_real_razorpay_secret',
	webhookSecret: 'mock_webhook_secret_not_a_real_razorpay_secret',
});

function randomId(prefix, demo) {
	const bytes = crypto.randomBytes(14);
	let id = '';
	for (const byte of bytes) id += BASE62[byte % 62];
	return `${prefix}_${demo ? `DEMO${id.slice(4)}` : id}`;
}

const hmac = (secret, value) => crypto.createHmac('sha256', secret).update(value).digest('hex');

function jsonResponse(status, body, headers = {}) {
	return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

function errorBody(description, extra = {}) {
	return {
		error: {
			code: extra.code ?? 'BAD_REQUEST_ERROR',
			description,
			source: extra.source ?? 'business',
			step: extra.step ?? 'payment_initiation',
			reason: extra.reason ?? 'input_validation_failed',
			metadata: extra.metadata ?? {},
			field: extra.field ?? null,
		},
	};
}

const notFound = () => jsonResponse(400, errorBody('The id provided does not exist', { reason: 'NA', source: 'NA' }));

/**
 * @param {object} [options]
 * @param {boolean} [options.demo] ids carry DEMO, notes.demo = 'true' on payments
 * @param {number} [options.feeBps] Razorpay fee in basis points before GST (default 200 = 2 %)
 * @param {() => number} [options.now] clock in ms (default Date.now - follows the seed's virtual clock)
 * @param {{ keyId: string, keySecret: string, webhookSecret?: string, account?: string }[]} [options.accounts]
 *        the key pairs accepted; the same `account` = keys of one account (they see each other's data)
 *        (default: `[credentials]`, the single mock account)
 */
function createRazorpayMock(options = {}) {
	const credentials = { ...MOCK_CREDENTIALS, ...(options.credentials ?? {}) };
	const accounts = (options.accounts ?? [credentials]).map(({ keyId, keySecret, webhookSecret, account }) => ({
		keyId,
		keySecret,
		webhookSecret: webhookSecret ?? null,
		account: account ?? keyId,
	}));
	const accountOf = (keyId) => accounts.find((account) => account.keyId === keyId) ?? null;
	// Several key pairs of ONE Razorpay account (key rotation) share `account`; by default each
	// key pair is an account of its own.
	const accountKeyOf = (keyId) => accountOf(keyId)?.account ?? keyId;
	const authorizations = new Set(
		accounts.map(({ keyId, keySecret }) => `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`)
	);
	const feeBps = options.feeBps ?? 200;
	const demo = options.demo === true;
	const now = options.now ?? (() => Date.now());
	const nowSec = () => Math.floor(now() / 1000);

	// cards: payment id -> card entity (Razorpay returns it with GET /payments/:id?expand[]=card only)
	const state = { orders: new Map(), payments: new Map(), refunds: new Map(), refundKeys: new Map(), cards: new Map() };
	// entity id -> key id of the account that owns it (entities put in by a test directly have none
	// and are visible to every account)
	const owners = new Map();
	let caller = null; // key id of the request being answered
	const visible = (id) => !owners.has(id) || accountKeyOf(owners.get(id)) === accountKeyOf(caller);
	const own = (map) => [...map.values()].filter((item) => visible(item.id));
	const calls = [];
	const faults = [];
	let nextRefundStatus = [];

	/** Razorpay's fee on a capture: feeBps of the amount, plus 18 % GST on the fee (integers only). */
	function feeOf(amount) {
		const base = Math.floor((amount * feeBps + 5000) / 10000);
		const tax = Math.floor((base * 18 + 50) / 100);
		return { fee: base + tax, tax };
	}

	function collection(items, query = {}) {
		const count = Math.min(Number(query.count ?? 10), 100);
		const skip = Number(query.skip ?? 0);
		const from = query.from !== undefined ? Number(query.from) : null;
		const to = query.to !== undefined ? Number(query.to) : null;
		const filtered = items
			.filter((item) => (from === null || item.created_at >= from) && (to === null || item.created_at <= to))
			.sort((a, b) => b.created_at - a.created_at || (a.id < b.id ? 1 : -1));
		const page = filtered.slice(skip, skip + count);
		return { entity: 'collection', count: page.length, items: page.map((item) => ({ ...item })) };
	}

	/* --------------------------------------------------------------- routes */

	function createOrder(body) {
		if (!Number.isSafeInteger(body?.amount) || body.amount < 100) {
			return jsonResponse(400, errorBody('The amount must be atleast INR 1.00', { field: 'amount' }));
		}
		if (typeof body.currency !== 'string' || body.currency.length !== 3) {
			return jsonResponse(400, errorBody('The currency field is invalid', { field: 'currency' }));
		}
		if (body.receipt) {
			const existing = own(state.orders).find((order) => order.receipt === body.receipt);
			if (existing) return jsonResponse(200, { ...existing });
		}
		const order = {
			id: randomId('order', demo),
			entity: 'order',
			amount: body.amount,
			amount_paid: 0,
			amount_due: body.amount,
			currency: body.currency,
			receipt: body.receipt ?? null,
			offer_id: null,
			status: 'created',
			attempts: 0,
			notes: body.notes ?? {},
			created_at: nowSec(),
		};
		state.orders.set(order.id, order);
		if (caller) owners.set(order.id, caller);
		return jsonResponse(200, { ...order });
	}

	function capturePayment(paymentId, body) {
		const payment = visible(paymentId) ? state.payments.get(paymentId) : null;
		if (!payment) return notFound();
		if (payment.status === 'captured' || payment.status === 'refunded') {
			return jsonResponse(400, errorBody('This payment has already been captured', { reason: 'NA' }));
		}
		if (payment.status !== 'authorized') {
			return jsonResponse(
				400,
				errorBody('Only payments which have been authorized and not yet captured can be captured')
			);
		}
		if (body?.amount !== payment.amount) {
			return jsonResponse(400, errorBody('Capture amount must be equal to the amount authorized', { field: 'amount' }));
		}
		if (body?.currency !== payment.currency) {
			return jsonResponse(400, errorBody('The currency should be same as the payment currency', { field: 'currency' }));
		}
		const { fee, tax } = feeOf(payment.amount);
		Object.assign(payment, { status: 'captured', captured: true, fee, tax });
		const order = state.orders.get(payment.order_id);
		if (order) Object.assign(order, { status: 'paid', amount_paid: payment.amount, amount_due: 0 });
		return jsonResponse(200, { ...payment });
	}

	function refundPayment(paymentId, body, headers) {
		const key = headers['x-refund-idempotency'] ?? null;
		const scopedKey = key ? `${caller ? accountKeyOf(caller) : ''}|${key}` : null;
		if (scopedKey && state.refundKeys.has(scopedKey)) {
			return jsonResponse(200, { ...state.refunds.get(state.refundKeys.get(scopedKey)) });
		}
		const payment = visible(paymentId) ? state.payments.get(paymentId) : null;
		if (!payment) return notFound();
		if (!payment.captured) {
			return jsonResponse(400, errorBody('The payment has not been captured yet', { reason: 'NA' }));
		}
		const amount = body?.amount ?? payment.amount - payment.amount_refunded;
		if (!Number.isSafeInteger(amount) || amount < 100) {
			return jsonResponse(400, errorBody('The amount must be atleast INR 1.00', { field: 'amount' }));
		}
		if (amount > payment.amount - payment.amount_refunded) {
			return jsonResponse(
				400,
				errorBody('The refund amount provided is greater than amount captured', { field: 'amount' })
			);
		}
		const status = nextRefundStatus.shift() ?? 'processed';
		const refund = {
			id: randomId('rfnd', demo),
			entity: 'refund',
			amount,
			currency: payment.currency,
			payment_id: payment.id,
			notes: body?.notes ?? {},
			receipt: body?.receipt ?? null,
			acquirer_data: { arn: null },
			created_at: nowSec(),
			batch_id: null,
			status,
			speed_processed: 'normal',
			speed_requested: body?.speed ?? 'normal',
		};
		state.refunds.set(refund.id, refund);
		if (owners.has(payment.id)) owners.set(refund.id, owners.get(payment.id));
		if (scopedKey) state.refundKeys.set(scopedKey, refund.id);
		if (status !== 'failed') {
			payment.amount_refunded += amount;
			payment.refund_status = payment.amount_refunded >= payment.amount ? 'full' : 'partial';
			if (payment.amount_refunded >= payment.amount) payment.status = 'refunded';
		}
		return jsonResponse(200, { ...refund });
	}

	function route(method, path, query, body, headers) {
		let match;
		if (method === 'POST' && path === '/orders') return createOrder(body);
		if (method === 'GET' && path === '/orders') {
			const orders = own(state.orders).filter((order) => !query.receipt || order.receipt === query.receipt);
			return jsonResponse(200, collection(orders, query));
		}
		if ((match = /^\/orders\/([^/]+)\/payments$/.exec(path)) && method === 'GET') {
			if (!state.orders.has(match[1]) || !visible(match[1])) return notFound();
			const items = [...state.payments.values()].filter((payment) => payment.order_id === match[1]);
			return jsonResponse(200, collection(items, { count: 100 }));
		}
		if ((match = /^\/orders\/([^/]+)$/.exec(path)) && method === 'GET') {
			const order = visible(match[1]) ? state.orders.get(match[1]) : null;
			return order ? jsonResponse(200, { ...order }) : notFound();
		}
		if (method === 'GET' && path === '/payments') return jsonResponse(200, collection(own(state.payments), query));
		if ((match = /^\/payments\/([^/]+)\/capture$/.exec(path)) && method === 'POST')
			return capturePayment(match[1], body);
		if ((match = /^\/payments\/([^/]+)\/refund$/.exec(path)) && method === 'POST') {
			return refundPayment(match[1], body, headers);
		}
		if ((match = /^\/payments\/([^/]+)\/refunds$/.exec(path)) && method === 'GET') {
			if (!state.payments.has(match[1]) || !visible(match[1])) return notFound();
			const items = [...state.refunds.values()].filter((refund) => refund.payment_id === match[1]);
			return jsonResponse(200, collection(items, { count: 100 }));
		}
		if ((match = /^\/payments\/([^/]+)$/.exec(path)) && method === 'GET') {
			const payment = visible(match[1]) ? state.payments.get(match[1]) : null;
			if (!payment) return notFound();
			const card = query['expand[]'] === 'card' ? state.cards.get(payment.id) : null;
			return jsonResponse(200, { ...payment, ...(card ? { card: { ...card } } : {}) });
		}
		if (method === 'GET' && path === '/refunds') return jsonResponse(200, collection(own(state.refunds), query));
		if ((match = /^\/refunds\/([^/]+)$/.exec(path)) && method === 'GET') {
			const refund = visible(match[1]) ? state.refunds.get(match[1]) : null;
			return refund ? jsonResponse(200, { ...refund }) : notFound();
		}
		return jsonResponse(404, errorBody('The requested URL was not found on the server.', { reason: 'NA' }));
	}

	/* ------------------------------------------------------------------ fetch */

	function hang(signal) {
		return new Promise((_resolve, reject) => {
			const abort = () => reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
			if (signal?.aborted) abort();
			else signal?.addEventListener('abort', abort, { once: true });
		});
	}

	function takeFault(method, path) {
		const index = faults.findIndex(
			(fault) =>
				(!fault.method || fault.method === method) &&
				(!fault.path || (fault.path instanceof RegExp ? fault.path.test(path) : fault.path === path))
		);
		if (index === -1) return null;
		const fault = faults[index];
		fault.times -= 1;
		if (fault.times <= 0) faults.splice(index, 1);
		return fault;
	}

	/** The key id named by a Basic auth header (null when there is none). */
	function keyIdOf(authorization) {
		const match = /^Basic\s+(.+)$/.exec(authorization ?? '');
		if (!match) return null;
		const decoded = Buffer.from(match[1], 'base64').toString('utf8');
		const colon = decoded.indexOf(':');
		return colon === -1 ? null : decoded.slice(0, colon);
	}

	/** fetch-compatible entry point (what RazorpayClient's transport calls). */
	async function fetchImpl(url, init = {}) {
		const parsed = new URL(url);
		const method = (init.method ?? 'GET').toUpperCase();
		const path = parsed.pathname.replace(/^\/v1/, '');
		const query = Object.fromEntries(parsed.searchParams.entries());
		const headers = Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
		const body = init.body ? JSON.parse(init.body) : undefined;
		calls.push({
			method,
			path,
			query,
			body,
			keyId: keyIdOf(headers.authorization),
			headers: { ...headers, authorization: headers.authorization ? '***' : undefined },
		});

		if (!authorizations.has(headers.authorization)) {
			return jsonResponse(401, errorBody('Authentication failed', { reason: 'NA', source: 'NA' }));
		}

		caller = keyIdOf(headers.authorization);
		const fault = takeFault(method, path);
		if (fault) {
			if (fault.applyFirst) route(method, path, query, body, headers);
			if (fault.response === 'timeout') return hang(init.signal);
			if (fault.response === 'network') throw new TypeError('fetch failed');
			return jsonResponse(fault.response.status, fault.response.body ?? {}, fault.response.headers ?? {});
		}
		return route(method, path, query, body, headers);
	}

	/* ---------------------------------------------------------------- helpers */

	/**
	 * What happens in Razorpay Checkout: the customer pays the order. Returns the payment entity
	 * and, for a successful one, the browser's `checkout` answer (ids + signature).
	 * @param {string} orderId
	 * @param {{ outcome?: 'authorized'|'captured'|'failed', method?: string, amount?: number,
	 *           errorReason?: string, notes?: object, bank?: string, wallet?: string,
	 *           card?: { network?: string, type?: string } }} [details] bank / wallet: Razorpay's
	 *        code (default HDFC / paytm); card: the card's network and type (default Visa credit) -
	 *        the returned payment carries it as a webhook payload does, GET /payments/:id only with
	 *        expand[]=card
	 */
	function customerPays(orderId, details = {}) {
		const order = state.orders.get(orderId);
		if (!order) throw new Error(`razorpay mock: unknown order ${orderId}`);
		const outcome = details.outcome ?? 'authorized';
		const amount = details.amount ?? order.amount;
		const payment = {
			id: randomId('pay', demo),
			entity: 'payment',
			amount,
			currency: order.currency,
			status: outcome === 'failed' ? 'failed' : 'authorized',
			order_id: order.id,
			invoice_id: null,
			international: false,
			method: details.method ?? 'card',
			amount_refunded: 0,
			refund_status: null,
			captured: false,
			description: null,
			card_id: null,
			bank: details.method === 'netbanking' ? (details.bank ?? 'HDFC') : null,
			wallet: details.method === 'wallet' ? (details.wallet ?? 'paytm') : null,
			vpa: details.method === 'upi' ? 'customer@okbank' : null,
			email: 'customer@example.com',
			contact: '+919800000000',
			notes: {
				...(order.notes?.payflow_payment_id ? { payflow_payment_id: order.notes.payflow_payment_id } : {}),
				...(demo ? { demo: 'true' } : {}),
				...(details.notes ?? {}),
			},
			fee: null,
			tax: null,
			error_code: outcome === 'failed' ? 'BAD_REQUEST_ERROR' : null,
			error_description:
				outcome === 'failed'
					? (details.errorDescription ?? 'Payment processing failed because of incorrect OTP')
					: null,
			error_source: outcome === 'failed' ? (details.errorSource ?? 'customer') : null,
			error_step: outcome === 'failed' ? 'payment_authentication' : null,
			error_reason: outcome === 'failed' ? (details.errorReason ?? 'payment_failed') : null,
			acquirer_data: {},
			created_at: nowSec(),
		};
		state.payments.set(payment.id, payment);
		if (payment.method === 'card') {
			const card = {
				id: randomId('card', demo),
				entity: 'card',
				name: 'Test Customer',
				last4: '1111',
				network: details.card?.network ?? 'Visa',
				type: details.card?.type ?? 'credit',
				issuer: null,
				international: false,
				emi: false,
			};
			payment.card_id = card.id;
			state.cards.set(payment.id, card);
		}
		if (owners.has(order.id)) owners.set(payment.id, owners.get(order.id));
		order.attempts += 1;
		order.status = 'attempted';
		if (outcome === 'captured') {
			const { fee, tax } = feeOf(payment.amount);
			Object.assign(payment, { status: 'captured', captured: true, fee, tax });
			Object.assign(order, { status: 'paid', amount_paid: amount, amount_due: 0 });
		}
		const checkout =
			outcome === 'failed'
				? null
				: {
						razorpay_payment_id: payment.id,
						razorpay_order_id: order.id,
						// Signed with the key secret of the account that owns the order.
						razorpay_signature: hmac(
							accountOf(owners.get(order.id))?.keySecret ?? credentials.keySecret,
							`${order.id}|${payment.id}`
						),
					};
		const card = state.cards.get(payment.id);
		return { payment: { ...payment, ...(card ? { card: { ...card } } : {}) }, checkout };
	}

	/** Razorpay releases an authorization nobody captured (refund without capture). */
	function releaseAuthorization(paymentId) {
		const payment = state.payments.get(paymentId);
		Object.assign(payment, { status: 'refunded', amount_refunded: payment.amount, refund_status: 'full' });
		return { ...payment };
	}

	/** Moves a pending refund to its final status. */
	function settleRefund(refundId, status = 'processed') {
		const refund = state.refunds.get(refundId);
		const before = refund.status;
		refund.status = status;
		// A pending refund already counts against the payment (amount_refunded); a failed one is given back.
		if (status === 'failed' && before !== 'failed') {
			const payment = state.payments.get(refund.payment_id);
			payment.amount_refunded -= refund.amount;
			payment.refund_status = payment.amount_refunded > 0 ? 'partial' : null;
			if (payment.status === 'refunded' && payment.amount_refunded < payment.amount) payment.status = 'captured';
		}
		return { ...refund };
	}

	/**
	 * A signed webhook as Razorpay sends it.
	 * @param {string} event e.g. 'payment.captured'
	 * @param {{ payment?: object, refund?: object, order?: object }} entities
	 * @param {{ eventId?: string, secret?: string, account?: string }} [overrides] secret: sign with
	 *        it; account: sign with the webhook secret of that key id's account (accounts option)
	 * @returns {{ rawBody: string, signature: string, eventId: string, headers: object }}
	 */
	function webhook(event, entities = {}, overrides = {}) {
		const payload = {};
		const contains = [];
		for (const name of ['payment', 'refund', 'order']) {
			if (entities[name]) {
				payload[name] = { entity: entities[name] };
				contains.push(name);
			}
		}
		const rawBody = JSON.stringify({
			entity: 'event',
			account_id: 'acc_PayFlowMock0001',
			event,
			contains,
			payload,
			created_at: nowSec(),
		});
		const eventId = overrides.eventId ?? randomId('evt', false).replace('evt_', '');
		const accountSecret = overrides.account ? accountOf(overrides.account)?.webhookSecret : null;
		const signature = hmac(overrides.secret ?? accountSecret ?? credentials.webhookSecret, rawBody);
		return {
			rawBody,
			signature,
			eventId,
			headers: {
				'X-Razorpay-Signature': signature,
				'X-Razorpay-Event-Id': eventId,
				'Content-Type': 'application/json',
			},
		};
	}

	return {
		credentials,
		accounts,
		fetch: fetchImpl,
		calls,
		state,
		feeOf,
		customerPays,
		releaseAuthorization,
		settleRefund,
		webhook,
		/** Next matching request answers with `response` ('timeout' | 'network' | { status, body }). */
		failNext(match, response, opts = {}) {
			faults.push({
				method: match.method,
				path: match.path,
				response,
				applyFirst: opts.applyFirst === true,
				times: opts.times ?? 1,
			});
		},
		/** Drops every fault that has not fired yet (e.g. the end of a simulated outage). */
		clearFaults() {
			faults.length = 0;
		},
		/** @returns {string|null} key id of the account that owns an order / payment / refund */
		ownerOf: (id) => owners.get(id) ?? null,
		/** Statuses the next refunds are created with ('pending' | 'processed' | 'failed'). */
		nextRefunds(...statuses) {
			nextRefundStatus.push(...statuses);
		},
		order: (id) => ({ ...state.orders.get(id) }),
		payment: (id) => ({ ...state.payments.get(id) }),
		paymentsOf: (orderId) => [...state.payments.values()].filter((payment) => payment.order_id === orderId),
		callsTo: (method, pattern) =>
			calls.filter(
				(call) =>
					call.method === method && (pattern instanceof RegExp ? pattern.test(call.path) : call.path === pattern)
			),
		reset() {
			state.orders.clear();
			state.payments.clear();
			state.refunds.clear();
			state.refundKeys.clear();
			owners.clear();
			calls.length = 0;
			faults.length = 0;
			nextRefundStatus = [];
		},
	};
}

/**
 * Registers a REAL RazorpayClient wired to a fresh mock under the code `razorpay` (replacing the
 * unconfigured one the app registered). Put the real one back with restoreGateways().
 *
 * Like production, the registered client holds NO platform keys by default: every payment uses its
 * merchant's own acquirer entry (the factories give merchants the mock's account), through a
 * client the registered one builds (withCredentials) on the same mock. Pass the keys explicitly
 * (`registerRazorpayMock({ ...MOCK_CREDENTIALS })`) to test the platform-level paths (legacy
 * webhook route, health probe with platform keys).
 * @param {object} [clientOptions] RazorpayClient option overrides (keyId / keySecret / webhookSecret,
 *        requestTimeoutMs, maxRetries ...)
 * @param {object} [mockOptions] createRazorpayMock options
 * @returns {{ mock: ReturnType<typeof createRazorpayMock>, client: object }}
 */
function registerRazorpayMock(clientOptions = {}, mockOptions = {}) {
	// Load the app first: loading it registers the app's own (unconfigured) Razorpay client, which
	// must not replace this one afterwards.
	require('../../../src/app.js');
	const RazorpayClient = require('../../../src/modules/payment/gateways/razorpay/index.js');
	const { GatewayFactory } = require('../../../src/modules/payment/gateways/GatewayFactory.js');
	const mock = createRazorpayMock(mockOptions);
	const client = new RazorpayClient({
		keyId: '',
		keySecret: '',
		webhookSecret: '',
		requestTimeoutMs: 200,
		maxRetries: 1,
		retryBaseMs: 0,
		fetchImpl: mock.fetch,
		...clientOptions,
	});
	GatewayFactory.register('razorpay', client);
	return { mock, client };
}

module.exports = { createRazorpayMock, registerRazorpayMock, MOCK_CREDENTIALS };
