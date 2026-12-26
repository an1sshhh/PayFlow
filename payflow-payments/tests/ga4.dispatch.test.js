/**
 * Unit tests for public/js/ga4.js — Parameter filtering and event dispatch engine
 * Tests: _filterParamsForTag (via trackEvent), _dispatchEvent (via trackEvent), GA4.trackEvent()
 *
 * NOTE: After the GA4 event standardization refactor, _dispatchEvent enforces a
 * STANDARDIZED_EVENTS allowlist. Non-standard event names are silently ignored.
 * All tests below use canonical standardized event names for dispatch verification.
 * GA4.trackEvent() is a passthrough that also goes through _dispatchEvent, so it
 * must be called with a Standardized_Event name to produce a gtag() dispatch.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

// Load and evaluate ga4.js in a sandboxed environment with gtag mock
function createGA4Environment(gtagMock) {
	const ga4Code = fs.readFileSync(path.resolve(__dirname, '../public/js/ga4.js'), 'utf-8');
	const sandbox = {
		window: {},
		Date: Date,
		Object: Object,
		String: String,
		Number: Number,
		Array: Array,
		isNaN: isNaN,
		gtag: gtagMock || undefined,
	};
	vm.createContext(sandbox);
	vm.runInContext(ga4Code, sandbox);
	return sandbox.window.GA4;
}

describe('GA4 Module - Parameter Filtering & Event Dispatch (Task 1.2)', () => {
	describe('GA4.trackEvent() — public API', () => {
		test('should exist on window.GA4', () => {
			const GA4 = createGA4Environment();
			expect(typeof GA4.trackEvent).toBe('function');
		});

		test('should not throw when gtag is unavailable', () => {
			const GA4 = createGA4Environment(undefined);
			GA4.init({ order: { trans_id: 'T1' }, merchant: {} }, [
				{
					uuid: '1',
					tag: 'G-TEST',
					isActive: true,
					parameters: [{ uuid: 'p1', parameter: 'payflow_txn_id', event: 'test_event', isActive: true }],
				},
			]);
			expect(() => GA4.trackEvent('test_event', {})).not.toThrow();
		});

		test('should not throw for invalid event name', () => {
			const GA4 = createGA4Environment();
			expect(() => GA4.trackEvent(null)).not.toThrow();
			expect(() => GA4.trackEvent(undefined)).not.toThrow();
			expect(() => GA4.trackEvent('')).not.toThrow();
			expect(() => GA4.trackEvent(123)).not.toThrow();
		});

		test('should call gtag with filtered params for active tags', () => {
			const gtagCalls = [];
			const gtagMock = function () {
				gtagCalls.push(Array.from(arguments));
			};
			const GA4 = createGA4Environment(gtagMock);

			const tags = [
				{
					uuid: 'tag1',
					tag: 'G-AAAA',
					isActive: true,
					parameters: [
						{ uuid: 'p1', parameter: 'payflow_txn_id', event: 'payment_checkout_click', isActive: true },
						{ uuid: 'p2', parameter: 'amount', event: 'payment_checkout_click', isActive: true },
					],
				},
			];

			GA4.init({ order: { trans_id: 'TXN1', amount: 50 }, merchant: {} }, tags);
			gtagCalls.length = 0; // Clear page_view dispatch from init
			GA4.trackEvent('payment_checkout_click', {});

			expect(gtagCalls.length).toBe(1);
			expect(gtagCalls[0][0]).toBe('event');
			expect(gtagCalls[0][1]).toBe('payment_checkout_click');
			expect(gtagCalls[0][2]).toEqual({ payflow_txn_id: 'TXN1', amount: 50 });
		});
	});

	describe('Parameter filtering logic', () => {
		test('should exclude params where isActive is false', () => {
			const gtagCalls = [];
			const gtagMock = function () {
				gtagCalls.push(Array.from(arguments));
			};
			const GA4 = createGA4Environment(gtagMock);

			const tags = [
				{
					uuid: 'tag1',
					tag: 'G-AAAA',
					isActive: true,
					parameters: [
						{ uuid: 'p1', parameter: 'payflow_txn_id', event: 'payment_page_view', isActive: true },
						{ uuid: 'p2', parameter: 'amount', event: 'payment_page_view', isActive: false },
					],
				},
			];

			GA4.init({ order: { trans_id: 'T1', amount: 100 }, merchant: {} }, tags);
			gtagCalls.length = 0; // Clear page_view dispatch from init
			GA4.trackEvent('payment_page_view', {});

			expect(gtagCalls.length).toBe(1);
			expect(gtagCalls[0][2]).toEqual({ payflow_txn_id: 'T1' });
			expect(gtagCalls[0][2]).not.toHaveProperty('amount');
		});

		test('should exclude params whose event does not match', () => {
			const gtagCalls = [];
			const gtagMock = function () {
				gtagCalls.push(Array.from(arguments));
			};
			const GA4 = createGA4Environment(gtagMock);

			const tags = [
				{
					uuid: 'tag1',
					tag: 'G-AAAA',
					isActive: true,
					parameters: [
						{ uuid: 'p1', parameter: 'payflow_txn_id', event: 'payment_checkout_click', isActive: true },
						{ uuid: 'p2', parameter: 'amount', event: 'payment_method_selected', isActive: true },
					],
				},
			];

			GA4.init({ order: { trans_id: 'T1', amount: 200 }, merchant: {} }, tags);
			gtagCalls.length = 0; // Clear page_view dispatch from init
			GA4.trackEvent('payment_checkout_click', {});

			expect(gtagCalls.length).toBe(1);
			expect(gtagCalls[0][2]).toEqual({ payflow_txn_id: 'T1' });
			expect(gtagCalls[0][2]).not.toHaveProperty('amount');
		});

		test('should exclude params whose parameter key is not in merged context', () => {
			const gtagCalls = [];
			const gtagMock = function () {
				gtagCalls.push(Array.from(arguments));
			};
			const GA4 = createGA4Environment(gtagMock);

			const tags = [
				{
					uuid: 'tag1',
					tag: 'G-AAAA',
					isActive: true,
					parameters: [
						{ uuid: 'p1', parameter: 'payflow_txn_id', event: 'payment_page_view', isActive: true },
						{ uuid: 'p2', parameter: 'nonexistent_key', event: 'payment_page_view', isActive: true },
					],
				},
			];

			GA4.init({ order: { trans_id: 'T1' }, merchant: {} }, tags);
			gtagCalls.length = 0; // Clear page_view dispatch from init
			GA4.trackEvent('payment_page_view', {});

			expect(gtagCalls.length).toBe(1);
			expect(gtagCalls[0][2]).toEqual({ payflow_txn_id: 'T1' });
			expect(gtagCalls[0][2]).not.toHaveProperty('nonexistent_key');
		});

		test('should use exact string matching for event names', () => {
			const gtagCalls = [];
			const gtagMock = function () {
				gtagCalls.push(Array.from(arguments));
			};
			const GA4 = createGA4Environment(gtagMock);

			const tags = [
				{
					uuid: 'tag1',
					tag: 'G-AAAA',
					isActive: true,
					parameters: [
						{ uuid: 'p1', parameter: 'payflow_txn_id', event: 'payment_checkout_click', isActive: true },
						{ uuid: 'p2', parameter: 'amount', event: 'Payment_Checkout_Click', isActive: true }, // wrong case — excluded
					],
				},
			];

			GA4.init({ order: { trans_id: 'T1', amount: 100 }, merchant: {} }, tags);
			gtagCalls.length = 0; // Clear page_view dispatch from init
			GA4.trackEvent('payment_checkout_click', {});

			// Only p1 should match (case-sensitive)
			expect(gtagCalls[0][2]).toEqual({ payflow_txn_id: 'T1' });
		});
	});

	describe('Event dispatch — active tag routing', () => {
		test('should only dispatch to active tags', () => {
			const gtagCalls = [];
			const gtagMock = function () {
				gtagCalls.push(Array.from(arguments));
			};
			const GA4 = createGA4Environment(gtagMock);

			const tags = [
				{
					uuid: 'tag1',
					tag: 'G-ACTIVE',
					isActive: true,
					parameters: [{ uuid: 'p1', parameter: 'payflow_txn_id', event: 'payment_page_view', isActive: true }],
				},
				{
					uuid: 'tag2',
					tag: 'G-INACTIVE',
					isActive: false,
					parameters: [{ uuid: 'p2', parameter: 'payflow_txn_id', event: 'payment_page_view', isActive: true }],
				},
			];

			GA4.init({ order: { trans_id: 'T1' }, merchant: {} }, tags);
			gtagCalls.length = 0; // Clear page_view dispatch from init
			GA4.trackEvent('payment_page_view', {});

			// Only 1 gtag call for the active tag
			expect(gtagCalls.length).toBe(1);
		});

		test('should dispatch to multiple active tags independently', () => {
			const gtagCalls = [];
			const gtagMock = function () {
				gtagCalls.push(Array.from(arguments));
			};
			const GA4 = createGA4Environment(gtagMock);

			const tags = [
				{
					uuid: 'tag1',
					tag: 'G-FIRST',
					isActive: true,
					parameters: [{ uuid: 'p1', parameter: 'payflow_txn_id', event: 'payment_method_selected', isActive: true }],
				},
				{
					uuid: 'tag2',
					tag: 'G-SECOND',
					isActive: true,
					parameters: [{ uuid: 'p2', parameter: 'amount', event: 'payment_method_selected', isActive: true }],
				},
			];

			GA4.init({ order: { trans_id: 'T1', amount: 75 }, merchant: {} }, tags);
			gtagCalls.length = 0; // Clear page_view dispatch from init
			GA4.trackEvent('payment_method_selected', {});

			expect(gtagCalls.length).toBe(2);
			// First tag gets payflow_txn_id
			expect(gtagCalls[0][2]).toEqual({ payflow_txn_id: 'T1' });
			// Second tag gets amount
			expect(gtagCalls[1][2]).toEqual({ amount: 75 });
		});

		test('should not dispatch if no tags are active', () => {
			const gtagCalls = [];
			const gtagMock = function () {
				gtagCalls.push(Array.from(arguments));
			};
			const GA4 = createGA4Environment(gtagMock);

			const tags = [
				{
					uuid: 'tag1',
					tag: 'G-ONE',
					isActive: false,
					parameters: [{ uuid: 'p1', parameter: 'payflow_txn_id', event: 'payment_page_view', isActive: true }],
				},
			];

			GA4.init({ order: { trans_id: 'T1' }, merchant: {} }, tags);
			GA4.trackEvent('payment_page_view', {});

			expect(gtagCalls.length).toBe(0);
		});
	});

	describe('Context merge — event params override context', () => {
		test('should merge event params with context', () => {
			const gtagCalls = [];
			const gtagMock = function () {
				gtagCalls.push(Array.from(arguments));
			};
			const GA4 = createGA4Environment(gtagMock);

			const tags = [
				{
					uuid: 'tag1',
					tag: 'G-TEST',
					isActive: true,
					parameters: [
						{ uuid: 'p1', parameter: 'payflow_txn_id', event: 'payment_method_selected', isActive: true },
						{ uuid: 'p2', parameter: 'custom_field', event: 'payment_method_selected', isActive: true },
					],
				},
			];

			GA4.init({ order: { trans_id: 'T1' }, merchant: {} }, tags);
			gtagCalls.length = 0; // Clear page_view dispatch from init
			GA4.trackEvent('payment_method_selected', { custom_field: 'custom_value' });

			expect(gtagCalls[0][2]).toEqual({ payflow_txn_id: 'T1', custom_field: 'custom_value' });
		});

		test('should let event params take precedence over context on conflict', () => {
			const gtagCalls = [];
			const gtagMock = function () {
				gtagCalls.push(Array.from(arguments));
			};
			const GA4 = createGA4Environment(gtagMock);

			const tags = [
				{
					uuid: 'tag1',
					tag: 'G-TEST',
					isActive: true,
					parameters: [{ uuid: 'p1', parameter: 'amount', event: 'payment_checkout_click', isActive: true }],
				},
			];

			// Context has amount: 100, but event params override it
			GA4.init({ order: { amount: 100 }, merchant: {} }, tags);
			gtagCalls.length = 0; // Clear page_view dispatch from init
			GA4.trackEvent('payment_checkout_click', { amount: 999 });

			expect(gtagCalls[0][2]).toEqual({ amount: 999 });
		});
	});

	describe('Silent failure / error resilience', () => {
		test('should not throw with malformed tag objects', () => {
			const gtagCalls = [];
			const gtagMock = function () {
				gtagCalls.push(Array.from(arguments));
			};
			const GA4 = createGA4Environment(gtagMock);

			const tags = [
				null,
				undefined,
				{ isActive: true }, // no parameters array
				{ isActive: true, parameters: null },
				{ isActive: true, parameters: 'not-an-array' },
				{
					isActive: true,
					parameters: [null, undefined, { parameter: 'payflow_txn_id', event: 'payment_user_cancel', isActive: true }],
				},
			];

			GA4.init({ order: { trans_id: 'T1' }, merchant: {} }, tags);
			gtagCalls.length = 0; // Clear page_view dispatch from init
			expect(() => GA4.trackEvent('payment_user_cancel', {})).not.toThrow();

			// Only tags with at least one matching parameter for the event dispatch.
			// null/undefined tags are skipped. Tags with no/malformed parameters arrays
			// have no matching params, so they are skipped too.
			// Only the last tag has a valid active param matching 'payment_user_cancel'.
			expect(gtagCalls.length).toBe(1);
			expect(gtagCalls[0][2]).toEqual({ payflow_txn_id: 'T1' });
		});

		test('should NOT dispatch event when all params are for a different event', () => {
			const gtagCalls = [];
			const gtagMock = function () {
				gtagCalls.push(Array.from(arguments));
			};
			const GA4 = createGA4Environment(gtagMock);

			const tags = [
				{
					uuid: 'tag1',
					tag: 'G-TEST',
					isActive: true,
					parameters: [{ uuid: 'p1', parameter: 'payflow_txn_id', event: 'payment_page_view', isActive: true }],
				},
			];

			GA4.init({ order: { trans_id: 'T1' }, merchant: {} }, tags);
			gtagCalls.length = 0; // Clear page_view dispatch from init
			GA4.trackEvent('payment_checkout_click', {});

			// Tag is active but no params match 'payment_checkout_click', so no event is dispatched
			expect(gtagCalls.length).toBe(0);
		});
	});
});
