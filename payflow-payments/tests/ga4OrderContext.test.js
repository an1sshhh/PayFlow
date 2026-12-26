/**
 * Unit tests for src/shared/utils/ga4OrderContext.js
 *
 * Verifies that buildGA4OrderContext():
 *  - exposes ALL intent API fields (the admin panel GA4 parameter contract)
 *  - excludes sensitive/internal-only fields
 *  - handles missing / malformed input safely
 *  - flattens additional_info one level deep
 */

const { buildGA4OrderContext } = require('../src/shared/utils/ga4OrderContext');

// A realistic order document covering all intent API fields
const FULL_ORDER = {
	_id: '6648abc123def',
	trans_id: 'TXN001',
	curr_code: 'AED',
	amount: 10000,
	prev_amount: 0,
	desc: 'Test order',
	merchant_order_token: 'MOT001',
	customer_email: 'customer@example.com',
	customer_mobile: '+971501234567',
	customer_first_name: 'John',
	customer_last_name: 'Doe',
	ord_title: 'Deposit',
	ord_image: 'https://example.com/img.png',
	success_url: 'https://example.com/success',
	fail_url: 'https://example.com/fail',
	pg_cancel_url: 'https://example.com/cancel',
	api_key: 'API_KEY_123',
	payment_type: 'CARD',
	status: 'CREATED',
	acquirer_id: 'ACQ001',
	acquirer_name: 'NGENIUS',
	acquirer_type: 'ngenius.seamless',
	billing_address: '123 Main St',
	billing_city: 'Dubai',
	billing_state: 'Dubai',
	billing_zip: '00000',
	country_code: 'AE',
	country: 'United Arab Emirates',
	ipaddress: '1.2.3.4',
	lat: '25.2048',
	long: '55.2708',
	coupon_code: 'SAVE10',
	payment_method: 'automatic',
	method: 'card',
	parent_token: '',
	quick_payment_link: '',
	acquirer_transaction_id: 'ACQ_TXN_001',
	temp_order_id: '',
	is_settled: 'N',
	recurring: false,
	recurring_date: '',
	charge_amount: 10000,
	settlement_amount: 9500,
	net_amount: 9500,
	base_currency: 10000,
	platform_currency: 10000,
	prev_amount: 0,
	refunded_amount: 0,
	velocity_score: 100,
	status_check_count: 0,
	email: 'customer@example.com',
	phone: '+971501234567',
	// Intentionally included additional_info with scalars and a nested object
	additional_info: {
		cust_id: 'CUST_001',
		is_point_conversion: false,
		nested_object: { should: 'be_skipped' },
	},
	// Fields that must be excluded
	mask_email: 'c***r@example.com',
	mask_mobile: '*******567',
	is_pii: 'N',
	acquirer_info: { secret: 'SHOULD_NOT_APPEAR' },
	payment_method_details: { card_number: 'SHOULD_NOT_APPEAR' },
	billing_details: { raw: 'SHOULD_NOT_APPEAR' },
	failure_reason: { code: 'SHOULD_NOT_APPEAR' },
	save_method: { token: 'SHOULD_NOT_APPEAR' },
	surcharge_details: { amount: 'SHOULD_NOT_APPEAR' },
	acq_fees_details: { fee: 'SHOULD_NOT_APPEAR' },
	discount_details: { pct: 'SHOULD_NOT_APPEAR' },
	fees_details: { base: 'SHOULD_NOT_APPEAR' },
	whitelabel_name: { en: 'SHOULD_NOT_APPEAR' },
	file_paths: { reconFile: 'SHOULD_NOT_APPEAR' },
	file_name: { reconFile: 'SHOULD_NOT_APPEAR' },
	fileStatus: { sftp: false },
	__v: 0,
};

describe('buildGA4OrderContext', () => {
	describe('intent API fields are all present (admin panel contract)', () => {
		let ctx;
		beforeEach(() => {
			ctx = buildGA4OrderContext(FULL_ORDER);
		});

		// Every field a merchant sends via the intent API must be in the context
		const intentApiFields = [
			'trans_id',
			'curr_code',
			'currency',
			'amount',
			'desc',
			'merchant_order_token',
			'customer_email',
			'customer_mobile',
			'customer_first_name',
			'customer_last_name',
			'ord_title',
			'ord_image',
			'success_url',
			'fail_url',
			'pg_cancel_url',
			'api_key',
		];

		test.each(intentApiFields)('"%s" is present in GA4 context', (field) => {
			expect(ctx).toHaveProperty(field);
		});

		test('success_url has correct value', () => {
			expect(ctx.success_url).toBe('https://example.com/success');
		});

		test('fail_url has correct value', () => {
			expect(ctx.fail_url).toBe('https://example.com/fail');
		});

		test('pg_cancel_url has correct value', () => {
			expect(ctx.pg_cancel_url).toBe('https://example.com/cancel');
		});

		test('customer_first_name has correct value', () => {
			expect(ctx.customer_first_name).toBe('John');
		});

		test('customer_last_name has correct value', () => {
			expect(ctx.customer_last_name).toBe('Doe');
		});

		test('currency alias equals curr_code value', () => {
			expect(ctx.currency).toBe('AED');
		});

		test('amount is a number', () => {
			expect(typeof ctx.amount).toBe('number');
			expect(ctx.amount).toBe(10000);
		});
	});

	describe('sensitive / internal fields are excluded', () => {
		let ctx;
		beforeEach(() => {
			ctx = buildGA4OrderContext(FULL_ORDER);
		});

		const excludedFields = [
			'mask_email',
			'mask_mobile',
			'is_pii',
			'acquirer_info',
			'payment_method_details',
			'billing_details',
			'failure_reason',
			'save_method',
			'surcharge_details',
			'acq_fees_details',
			'discount_details',
			'fees_details',
			'whitelabel_name',
			'file_paths',
			'file_name',
			'fileStatus',
			'__v',
		];

		test.each(excludedFields)('"%s" is NOT present in GA4 context', (field) => {
			expect(ctx).not.toHaveProperty(field);
		});
	});

	describe('additional_info flattening', () => {
		test('scalar values are flattened with additional_info_ prefix', () => {
			const ctx = buildGA4OrderContext(FULL_ORDER);
			expect(ctx.additional_info_cust_id).toBe('CUST_001');
			expect(ctx.additional_info_is_point_conversion).toBe(false);
		});

		test('nested objects within additional_info are NOT flattened', () => {
			const ctx = buildGA4OrderContext(FULL_ORDER);
			expect(ctx.additional_info_nested_object).toBeUndefined();
		});

		test('additional_info itself is not present as a key', () => {
			const ctx = buildGA4OrderContext(FULL_ORDER);
			expect(ctx.additional_info).toBeUndefined();
		});
	});

	describe('safe defaults for missing / null / malformed input', () => {
		test('null input returns empty object without throwing', () => {
			expect(() => buildGA4OrderContext(null)).not.toThrow();
			expect(buildGA4OrderContext(null)).toEqual({});
		});

		test('undefined input returns empty object without throwing', () => {
			expect(() => buildGA4OrderContext(undefined)).not.toThrow();
			expect(buildGA4OrderContext(undefined)).toEqual({});
		});

		test('non-object input returns empty object without throwing', () => {
			expect(() => buildGA4OrderContext(42)).not.toThrow();
			expect(buildGA4OrderContext(42)).toEqual({});
		});

		test('missing success_url defaults to empty string', () => {
			const ctx = buildGA4OrderContext({ trans_id: 'T1' });
			expect(ctx.success_url).toBe('');
		});

		test('missing customer_first_name defaults to empty string', () => {
			const ctx = buildGA4OrderContext({ trans_id: 'T1' });
			expect(ctx.customer_first_name).toBe('');
		});

		test('null success_url defaults to empty string', () => {
			const ctx = buildGA4OrderContext({ success_url: null });
			expect(ctx.success_url).toBe('');
		});

		test('amount coerced from string number', () => {
			const ctx = buildGA4OrderContext({ amount: '250' });
			expect(ctx.amount).toBe(250);
		});

		test('amount NaN coerced to 0', () => {
			const ctx = buildGA4OrderContext({ amount: 'not-a-number' });
			expect(ctx.amount).toBe(0);
		});

		test('no additional_info: does not throw', () => {
			expect(() => buildGA4OrderContext({ trans_id: 'T1', additional_info: null })).not.toThrow();
		});
	});

	describe('Mongoose document compatibility', () => {
		test('toObject() is called when available', () => {
			const mockToObject = jest.fn().mockReturnValue({ trans_id: 'FROM_TO_OBJECT', success_url: 'https://x.com' });
			const mockDoc = { toObject: mockToObject };
			const ctx = buildGA4OrderContext(mockDoc);
			expect(mockToObject).toHaveBeenCalled();
			expect(ctx.trans_id).toBe('FROM_TO_OBJECT');
			expect(ctx.success_url).toBe('https://x.com');
		});
	});
});
