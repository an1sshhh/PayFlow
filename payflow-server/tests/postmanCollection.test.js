/**
 * The Postman collection merchants receive (docs) against the real API:
 * every request is sent in order, its scripts run on a small `pm` stand-in, and the saved example
 * responses must have the keys of the real answers.
 */
const { isDeepStrictEqual } = require('util');
const vm = require('vm');

const { registerRazorpayMock } = require('./fixtures/razorpayMock');
const { useTestDb, api, createMerchantWithTeam, createRazorpayGateway, restoreGateways } = require('./helpers');
const collection = require('../../docs/PayFlow-Merchant-API.postman_collection.json');
const { intentResponse, refundResponse } = require('../src/modules/payment/merchantResponse.js');
const { ErrorCodes } = require('../src/types/errorCodes.js');

const items = collection.item;

const toMap = (list) => new Map(list.map(({ key, value }) => [key, value]));
const plain = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

/** Variables as Postman resolves them: the environment first, then the collection. */
function createScopes(withEnvironment) {
	const scopes = {
		environment: toMap(withEnvironment ? collection.variable : []),
		collection: toMap(collection.variable),
	};
	const get = (key) => (scopes.environment.has(key) ? scopes.environment : scopes.collection).get(key);
	const resolve = (text) =>
		text.replace(/{{([^}]+)}}/g, (_match, key) => {
			if (key === '$guid') return crypto.randomUUID();
			if (get(key) === undefined) throw new Error(`undefined variable ${key}`);
			return get(key);
		});
	return { ...scopes, get, resolve };
}

function expectation(actual) {
	const check = (passed, what) => {
		if (!passed) throw new Error(`${JSON.stringify(actual)} ${what}`);
	};
	return {
		to: {
			eql: (expected) => check(isDeepStrictEqual(plain(actual), plain(expected)), `!= ${JSON.stringify(expected)}`),
			match: (pattern) => check(pattern.test(actual), `does not match ${pattern}`),
			include: (item) => check(actual.includes(item), `does not include ${item}`),
			have: { property: (name) => check(name in actual, `has no ${name}`) },
			be: { oneOf: (list) => check(list.includes(actual), `is none of ${list}`) },
		},
	};
}

/** Runs the scripts of one event (collection level first); throws only when a script itself does. */
function runScripts(listen, item, scopes, response) {
	const result = { failures: [], tests: 0, skipped: false, next: undefined };
	const scope = (map) => ({
		has: (key) => map.has(key),
		get: (key) => map.get(key),
		set: (key, value) => map.set(key, value),
	});
	const pm = {
		environment: scope(scopes.environment),
		collectionVariables: scope(scopes.collection),
		variables: { get: scopes.get },
		execution: { skipRequest: () => (result.skipped = true), setNextRequest: (name) => (result.next = name) },
		expect: expectation,
		test: (name, run) => {
			result.tests += 1;
			try {
				run();
			} catch (error) {
				result.failures.push(`${name}: ${error.message}`);
			}
		},
		response: response && {
			code: response.status,
			json: () => JSON.parse(response.text),
			headers: { get: (name) => response.headers[name.toLowerCase()] },
			to: { have: { status: (code) => expectation(response.status).to.eql(code) } },
		},
	};
	for (const event of [...collection.event, ...(item.event ?? [])].filter((entry) => entry.listen === listen)) {
		vm.runInNewContext(`(() => {${event.script.exec.join('\n')}\n})()`, { pm, console: { log() {}, warn() {} } });
	}
	return result;
}

function send(request, scopes) {
	const target = scopes.resolve(request.url.raw).replace(scopes.get('baseUrl'), '');
	const pending = api()[request.method.toLowerCase()](target);
	for (const { key, value } of request.header) pending.set(key, scopes.resolve(value));
	return request.body ? pending.send(scopes.resolve(request.body.raw)) : pending;
}

/** The sorted key paths of a JSON value (of the first row of a list). */
function keysOf(value, prefix = '') {
	if (Array.isArray(value)) return value.length > 0 ? keysOf(value[0], `${prefix}[]`) : [];
	if (value === null || typeof value !== 'object') return [prefix];
	return Object.entries(value)
		.flatMap(([key, child]) => keysOf(child, `${prefix}.${key}`))
		.sort();
}

describe('Postman collection of the merchant API', () => {
	useTestDb('postman_collection');
	afterEach(() => restoreGateways());

	async function setUp(withEnvironment) {
		const team = await createMerchantWithTeam({ acquirers: [{ gatewayCode: 'razorpay' }] });
		await createRazorpayGateway();
		const { mock } = registerRazorpayMock();
		const scopes = createScopes(withEnvironment);
		const target = withEnvironment ? scopes.environment : scopes.collection;
		target.set('merchantId', team.merchant._id);
		target.set('merchantSecret', team.apiKeySecret);
		return { mock, scopes };
	}

	/** The customer opens checkoutUrl and pays. */
	async function customerPays(mock, scopes) {
		const link = new URL(scopes.get('checkoutUrl'));
		const order = [...mock.state.orders.values()].find((row) => link.pathname.includes(row.notes.payflow_payment_id));
		const { checkout } = mock.customerPays(order.id);
		const done = await api()
			.post(`${link.pathname}/complete`)
			.type('form')
			.send({ token: link.searchParams.get('token'), ...checkout });
		expect(done.status).toBe(303);
	}

	it.each([
		['with the environment', true],
		['with the collection variables only', false],
	])('every request passes its own tests and matches its examples, %s', async (_name, withEnvironment) => {
		const { mock, scopes } = await setUp(withEnvironment);
		for (const item of items) {
			if (item.name === 'Status Check') await customerPays(mock, scopes);
			expect({ item: item.name, skipped: runScripts('prerequest', item, scopes).skipped }).toEqual({
				item: item.name,
				skipped: false,
			});
			const response = await send(item.request, scopes);
			const outcome = runScripts('test', item, scopes, response);
			expect({ item: item.name, failures: outcome.failures }).toEqual({ item: item.name, failures: [] });
			expect(outcome.tests).toBeGreaterThan(1);
			expect({ item: item.name, code: item.response[0].code, keys: keysOf(JSON.parse(item.response[0].body)) }).toEqual(
				{
					item: item.name,
					code: response.status,
					keys: keysOf(response.body),
				}
			);
		}
	});

	it('stops the collection run before a refund while the payment is pending', async () => {
		const { scopes } = await setUp(true);
		const [payment, status] = items;
		runScripts('prerequest', payment, scopes);
		runScripts('test', payment, scopes, await send(payment.request, scopes));
		const response = await send(status.request, scopes);
		expect(response.body.status).toBe('PENDING');
		const outcome = runScripts('test', status, scopes, response);
		expect(outcome.failures).toEqual([]);
		expect(outcome.next).toBeNull();
	});

	it('contains only the three merchant requests in order', () => {
		expect(items.map(({ name, request }) => [name, request.method, request.url.raw])).toEqual([
			['Create Payment', 'POST', '{{baseUrl}}/api/v1/payments'],
			['Status Check', 'GET', '{{baseUrl}}/api/v1/payments/{{paymentId}}'],
			['Refund', 'POST', '{{baseUrl}}/api/v1/payments/{{paymentId}}/refunds'],
		]);
	});

	it('the other examples have the shape the API answers with', () => {
		const payment = { _id: 'pay_1', amount: 5, amountCaptured: 5, currency: 'INR' };
		const refund = { _id: 'ref_1', amount: 5, currency: 'INR', status: 'PENDING', createdAt: new Date(0) };
		const failed = intentResponse({ ...payment, status: 'FAILED', failure: { code: 'X', message: 'x' } });
		const pending = refundResponse({ ...payment, createdAt: new Date(0) }, [{ ...refund, gatewayCode: 'x' }], 'ref_1');
		for (const example of items.flatMap((item) => item.response.slice(1))) {
			const body = JSON.parse(example.body);
			if (example.code === 200) {
				expect(keysOf(body)).toEqual(keysOf(plain(body.txn_detail ? pending : failed)));
			} else {
				expect(Object.keys(body)).toEqual(['status', 'message', 'data', 'error']);
				expect(Object.keys(body.error)).toEqual(['code', 'type', 'details']);
				expect(Object.values(ErrorCodes)).toContain(body.error.code);
			}
		}
	});

	it('the scripts survive an answer that is not JSON and store nothing from it', () => {
		const scopes = createScopes(true);
		const before = new Map(scopes.environment);
		const response = { status: 502, text: '<html>Bad Gateway</html>', headers: {} };
		for (const item of items) {
			expect(runScripts('test', item, scopes, response).failures.length).toBeGreaterThan(0);
		}
		expect(scopes.environment).toEqual(before);
	});

	it('ships no credentials and no claim about a webhook signature', () => {
		const variables = toMap(collection.variable);
		expect([variables.get('merchantId'), variables.get('merchantSecret')]).toEqual(['', '']);
		const text = JSON.stringify(collection);
		expect(text).not.toMatch(/X-PayFlow-Signature|HMAC|signing secret/i);
		expect(text).not.toMatch(/pf_sk_(?!\.\.\.|invalid)/);
	});
});
