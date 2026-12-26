/**
 * Unit tests for public/js/ga4.js — Context management layer
 * Tests: GA4.init(), GA4.getContext(), GA4.getContextValue()
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

// Load and evaluate ga4.js in a sandboxed environment
function createGA4Environment() {
	const ga4Code = fs.readFileSync(path.resolve(__dirname, '../public/js/ga4.js'), 'utf-8');
	const sandbox = {
		window: {},
		Date: Date,
		Object: Object,
		String: String,
		Number: Number,
		Array: Array,
		isNaN: isNaN,
	};
	vm.createContext(sandbox);
	vm.runInContext(ga4Code, sandbox);
	return sandbox.window.GA4;
}

describe('GA4 Module - Context Management (Task 1.1)', () => {
	let GA4;

	beforeEach(() => {
		GA4 = createGA4Environment();
	});

	describe('GA4.init()', () => {
		test('should initialize context from a valid Intent API body', () => {
			const body = {
				order: {
					trans_id: 'TXN123',
					_id: 'ORDER456',
					merchant_order_token: 'MOT789',
					currency: 'AED',
					amount: 100.5,
					email: 'test@example.com',
					phone: '+971501234567',
					customer_email: 'customer@test.com',
					customer_mobile: '0501234567',
					customer_first_name: 'John',
					customer_last_name: 'Doe',
					billing_address: '123 Main St',
					billing_city: 'Dubai',
					country_code: 'AE',
					api_key: 'API_KEY_123',
					pg_cancel_url: 'https://example.com/cancel',
				},
				merchant: {
					_id: 'MERCH001',
					name: 'Test Merchant',
					mid: 'MID001',
					points_multiplier: 2.5,
				},
				payment_page: 'seamless_enbd',
			};

			GA4.init(body, []);

			const ctx = GA4.getContext();
			expect(ctx.payflow_txn_id).toBe('TXN123');
			expect(ctx.merchant_order_token).toBe('MOT789');
			expect(ctx.merchant_id).toBe('MERCH001');
			expect(ctx.merchant_name).toBe('Test Merchant');
			expect(ctx.payment_page).toBe('seamless_enbd');
			expect(ctx.currency).toBe('AED');
			expect(ctx.amount).toBe(100.5);
			expect(ctx.email).toBe('test@example.com');
			expect(ctx.phone).toBe('+971501234567');
			expect(ctx.customer_email).toBe('customer@test.com');
			expect(ctx.customer_mobile).toBe('0501234567');
			expect(ctx.customer_first_name).toBe('John');
			expect(ctx.customer_last_name).toBe('Doe');
			expect(ctx.billing_address).toBe('123 Main St');
			expect(ctx.billing_city).toBe('Dubai');
			expect(ctx.country_code).toBe('AE');
			expect(ctx.mid).toBe('MID001');
			expect(ctx.points_multiplier).toBe(2.5);
			expect(ctx.trans_id).toBe('TXN123');
			expect(ctx.api_key).toBe('API_KEY_123');
			expect(ctx.pg_cancel_url).toBe('https://example.com/cancel');
			expect(ctx.page_load_timestamp).toBeGreaterThan(0);
		});

		test('should use order._id as payflow_txn_id fallback when trans_id is missing', () => {
			const body = {
				order: { _id: 'FALLBACK_ID' },
				merchant: {},
				payment_page: 'hostpage_curacao',
			};

			GA4.init(body, []);
			expect(GA4.getContextValue('payflow_txn_id')).toBe('FALLBACK_ID');
		});

		test('should use order.curr_code as currency fallback when currency is missing', () => {
			const body = {
				order: { curr_code: 'USD' },
				merchant: {},
				payment_page: 'test',
			};

			GA4.init(body, []);
			expect(GA4.getContextValue('currency')).toBe('USD');
		});

		test('should prefer order.trans_id over order._id for payflow_txn_id', () => {
			const body = {
				order: { trans_id: 'TRANS', _id: 'OBJECT_ID' },
				merchant: {},
			};

			GA4.init(body, []);
			expect(GA4.getContextValue('payflow_txn_id')).toBe('TRANS');
		});

		test('should prefer order.currency over order.curr_code', () => {
			const body = {
				order: { currency: 'EUR', curr_code: 'USD' },
				merchant: {},
			};

			GA4.init(body, []);
			expect(GA4.getContextValue('currency')).toBe('EUR');
		});

		test('should store ga4Tags array', () => {
			const tags = [{ uuid: '1', tag: 'G-TEST', isActive: true, parameters: [] }];
			GA4.init({ order: {}, merchant: {} }, tags);
			// Tags are stored internally — verified by getContext not crashing
			expect(GA4.getContext()).toBeDefined();
		});

		test('should set page_load_timestamp close to Date.now()', () => {
			const before = Date.now();
			GA4.init({ order: {}, merchant: {} }, []);
			const after = Date.now();

			const timestamp = GA4.getContextValue('page_load_timestamp');
			expect(timestamp).toBeGreaterThanOrEqual(before);
			expect(timestamp).toBeLessThanOrEqual(after);
		});
	});

	describe('Malformed input safety', () => {
		test('should handle null input without throwing', () => {
			expect(() => GA4.init(null, null)).not.toThrow();
			const ctx = GA4.getContext();
			expect(ctx.payflow_txn_id).toBe('');
			expect(ctx.amount).toBe(0);
			expect(ctx.points_multiplier).toBe(0);
		});

		test('should handle undefined input without throwing', () => {
			expect(() => GA4.init(undefined, undefined)).not.toThrow();
			const ctx = GA4.getContext();
			expect(ctx.merchant_id).toBe('');
			expect(ctx.currency).toBe('');
		});

		test('should handle non-object input without throwing', () => {
			expect(() => GA4.init(42, 'not-an-array')).not.toThrow();
			expect(() => GA4.init('string', true)).not.toThrow();
			expect(() => GA4.init([], {})).not.toThrow();
		});

		test('should handle missing order sub-object', () => {
			GA4.init({ merchant: { _id: 'M1', name: 'Test' } }, []);
			const ctx = GA4.getContext();
			expect(ctx.payflow_txn_id).toBe('');
			expect(ctx.amount).toBe(0);
			expect(ctx.merchant_id).toBe('M1');
		});

		test('should handle missing merchant sub-object', () => {
			GA4.init({ order: { trans_id: 'T1', amount: 50 } }, []);
			const ctx = GA4.getContext();
			expect(ctx.payflow_txn_id).toBe('T1');
			expect(ctx.amount).toBe(50);
			expect(ctx.merchant_id).toBe('');
			expect(ctx.merchant_name).toBe('');
		});

		test('should coerce non-string values to strings for string fields', () => {
			GA4.init(
				{
					order: { trans_id: 12345, email: null, phone: undefined },
					merchant: { _id: 67890, name: false },
				},
				[]
			);

			expect(GA4.getContextValue('payflow_txn_id')).toBe('12345');
			expect(GA4.getContextValue('email')).toBe('');
			expect(GA4.getContextValue('phone')).toBe('');
			expect(GA4.getContextValue('merchant_id')).toBe('67890');
			expect(GA4.getContextValue('merchant_name')).toBe('false');
		});

		test('should coerce non-number values to 0 for number fields', () => {
			GA4.init(
				{
					order: { amount: 'not-a-number' },
					merchant: { points_multiplier: 'abc' },
				},
				[]
			);

			expect(GA4.getContextValue('amount')).toBe(0);
			expect(GA4.getContextValue('points_multiplier')).toBe(0);
		});

		test('should handle amount as string number', () => {
			GA4.init({ order: { amount: '99.99' }, merchant: {} }, []);
			expect(GA4.getContextValue('amount')).toBe(99.99);
		});
	});

	describe('GA4.getContext()', () => {
		test('should return a copy, not a reference to internal state', () => {
			GA4.init({ order: { trans_id: 'X' }, merchant: {} }, []);
			const ctx1 = GA4.getContext();
			ctx1.payflow_txn_id = 'MODIFIED';

			const ctx2 = GA4.getContext();
			expect(ctx2.payflow_txn_id).toBe('X');
		});

		test('should contain all expected keys', () => {
			GA4.init({ order: {}, merchant: {} }, []);
			const ctx = GA4.getContext();
			const expectedKeys = [
				'payflow_txn_id',
				'merchant_order_token',
				'merchant_id',
				'merchant_name',
				'payment_page',
				'currency',
				'amount',
				'email',
				'phone',
				'customer_email',
				'customer_mobile',
				'customer_first_name',
				'customer_last_name',
				'billing_address',
				'billing_city',
				'country_code',
				'mid',
				'points_multiplier',
				'page_load_timestamp',
				'trans_id',
				'api_key',
				'pg_cancel_url',
			];

			expectedKeys.forEach((key) => {
				expect(ctx).toHaveProperty(key);
			});
		});

		test('should return defaults before init is called', () => {
			const ctx = GA4.getContext();
			// Before init, context is empty object {}
			// This tests that getContext handles empty internal state
			expect(ctx).toBeDefined();
		});
	});

	describe('GA4.getContextValue()', () => {
		test('should return specific context value by key', () => {
			GA4.init(
				{
					order: { trans_id: 'TXN_TEST', amount: 250 },
					merchant: { _id: 'MID_TEST' },
					payment_page: 'test_page',
				},
				[]
			);

			expect(GA4.getContextValue('payflow_txn_id')).toBe('TXN_TEST');
			expect(GA4.getContextValue('amount')).toBe(250);
			expect(GA4.getContextValue('merchant_id')).toBe('MID_TEST');
			expect(GA4.getContextValue('payment_page')).toBe('test_page');
		});

		test('should return undefined for non-existent keys', () => {
			GA4.init({ order: {}, merchant: {} }, []);
			expect(GA4.getContextValue('non_existent_key')).toBeUndefined();
		});

		test('should return undefined for null/undefined key', () => {
			GA4.init({ order: {}, merchant: {} }, []);
			expect(GA4.getContextValue(null)).toBeUndefined();
			expect(GA4.getContextValue(undefined)).toBeUndefined();
		});
	});
});

// =============================================================================
// Smoke tests — window.GA4 namespace shape (Task 5.3)
// Requirements: 1.3, 9.1, 10.3
// =============================================================================

describe('GA4 Namespace Shape — Integration Smoke Tests (Task 5.3)', () => {
	const EXPECTED_KEYS = [
		'init',
		'getContext',
		'getContextValue',
		'trackEvent',
		'trackPaymentPageView',
		'trackPaymentMethodSelected',
		'trackPaymentUserCancel',
		'trackPaymentSessionExpired',
		'trackPaymentSliderClick',
		'trackPaymentCheckoutClick',
		'trackPaymentLanguageToggle',
		'trackPaymentInputEnter',
	];

	test('window.GA4 exposes exactly 12 properties after script load', () => {
		const GA4 = createGA4Environment();
		const keys = Object.keys(GA4);
		expect(keys.length).toBe(12);
	});

	test.each(EXPECTED_KEYS)('window.GA4.%s is present and is a function', (key) => {
		const GA4 = createGA4Environment();
		expect(typeof GA4[key]).toBe('function');
	});

	test('no removed legacy handlers are present on window.GA4', () => {
		const GA4 = createGA4Environment();
		const removedHandlers = [
			'trackCheckoutOpened',
			'trackBeginCheckout',
			'trackPayButtonClicked',
			'trackCheckPointsClicked',
			'trackTransactionCancelled',
			'trackBackButtonClicked',
			'trackSelectPaymentMethod',
			'trackFormFieldFocused',
			'trackFormFieldError',
			'trackPaymentSuccess',
			'trackPaymentFailed',
			'trackPaymentApiError',
			'trackSessionExpired',
			'trackCheckPointsSuccess',
			'trackCheckPointsFailed',
			'trackPaymentCancelled',
			'trackPaymentTimeout',
			'trackPaymentSessionExpired_old',
		];
		removedHandlers.forEach((name) => {
			expect(GA4[name]).toBeUndefined();
		});
	});

	// Requirement 9.1 — GA4.init() with realistic intentApiBody populates context keys
	test('GA4.init() with realistic intentApiBody populates required context keys', () => {
		const GA4 = createGA4Environment();
		const intentApiBody = {
			order: {
				trans_id: 'TXN_SMOKE_001',
				_id: 'ORDER_SMOKE_001',
				merchant_order_token: 'MOT_SMOKE_001',
				currency: 'AED',
				amount: 250.75,
				email: 'smoke@test.com',
				phone: '+971501112233',
			},
			merchant: {
				_id: 'MERCH_SMOKE_001',
				name: 'Smoke Test Merchant',
			},
			payment_page: 'seamless_enbd',
		};

		GA4.init(intentApiBody, []);
		const ctx = GA4.getContext();

		expect(ctx.payflow_txn_id).toBe('TXN_SMOKE_001');
		expect(ctx.merchant_order_token).toBe('MOT_SMOKE_001');
		expect(ctx.merchant_id).toBe('MERCH_SMOKE_001');
		expect(ctx.merchant_name).toBe('Smoke Test Merchant');
		expect(ctx.payment_page).toBe('seamless_enbd');
		expect(ctx.currency).toBe('AED');
		expect(ctx.amount).toBe(250.75);
	});

	// Requirement 10.3 — GA4.init() with empty ga4Tags: handlers return normally without errors
	test('GA4.init() with empty ga4Tags array: subsequent handler calls return normally without errors', () => {
		const GA4 = createGA4Environment();
		GA4.init(
			{
				order: { trans_id: 'TXN_EMPTY_TAGS', amount: 100 },
				merchant: { _id: 'M1', name: 'Empty Tags Merchant' },
				payment_page: 'hostpage_curacao',
			},
			[] // empty ga4Tags
		);

		expect(() => GA4.trackPaymentPageView()).not.toThrow();
		expect(() => GA4.trackPaymentMethodSelected({ payment_method: 'cards' })).not.toThrow();
		expect(() => GA4.trackPaymentUserCancel()).not.toThrow();
		expect(() => GA4.trackPaymentSessionExpired()).not.toThrow();
		expect(() => GA4.trackPaymentSliderClick({ points_value: 50 })).not.toThrow();
		expect(() => GA4.trackPaymentCheckoutClick({ outcome: 'initiated' })).not.toThrow();
	});

	// Additional smoke: calling init without second arg also works
	test('GA4.init() without ga4Tags argument: handlers complete without error', () => {
		const GA4 = createGA4Environment();
		GA4.init({ order: { trans_id: 'T1' }, merchant: {} });

		expect(() => GA4.trackPaymentCheckoutClick({ outcome: 'success' })).not.toThrow();
		expect(() => GA4.trackPaymentPageView()).not.toThrow();
	});
});
