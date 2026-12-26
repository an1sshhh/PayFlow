/**
 * Unit tests for validateBinRangeRestriction() in payment/util.js.
 *
 * Bug: the function always truncated the card number to 6 digits before
 * comparing against a merchant's restrictbinrange entries. This made any
 * 8-digit-specific range (e.g. Visa's post-2022 8-digit BIN mandate)
 * unreachable — a 6-digit range covering the same prefix always matched
 * first and returned before the 8-digit range was ever consulted.
 *
 * Fix: split ranges by digit length (inferred from `from`'s string length),
 * evaluate 8-digit ranges first (longest-prefix match — same policy as
 * evaluateBin()/newValidateBinService()/lookupBinRange()), then fall back
 * to 6-digit ranges only if no 8-digit range matched.
 *
 * This file mocks nothing but Node builtins used transitively by util.js's
 * module-level requires, since validateBinRangeRestriction() itself is a
 * pure function (no DB calls, no side effects).
 */

'use strict';

// util.js pulls in a lot of DB models and services at module load time —
// none of them are touched by validateBinRangeRestriction(), but they must
// resolve for require() to succeed.
jest.mock('./acquirers/AcquirerFactory', () => ({ AcquirerFactory: { getClient: jest.fn() } }));
jest.mock('./rules_utils', () => ({
	daily_limit_amount: jest.fn(),
	failed_transaction: jest.fn(),
	number_of_orders: jest.fn(),
}));
jest.mock('./types.js', () => ({ viewTypes: {} }));
jest.mock('../../../geoip/lib/geoip.js', () => ({ lookup: jest.fn() }));
jest.mock('../../config.js', () => ({ encrypt_password: 'test' }));
jest.mock('../../database/models/acquirer.js', () => ({}));
jest.mock('../../database/models/acquirerDowntime.js', () => ({}));
jest.mock('../../database/models/merchant.js', () => ({}));
jest.mock('../../database/models/mrt_card_token_details.js', () => ({}));
jest.mock('../../database/models/mst_card_token_details.js', () => ({}));
jest.mock('../../database/models/order.js', () => ({}));
jest.mock('../../database/models/orderJourney.js', () => ({}));
jest.mock('../../database/models/paymentLedger.js', () => ({}));
jest.mock('../../database/models/restrictBinRange.js', () => ({}));
jest.mock('../../database/models/restrictEmail.js', () => ({}));
jest.mock('../../database/models/restrictiPaddress.js', () => ({}));
jest.mock('../../database/models/restrictMobileNumber.js', () => ({}));
jest.mock('../../database/models/restrictUserCountry.js', () => ({}));
jest.mock('../../database/models/ruleSetting.js', () => ({}));
jest.mock('../../database/models/selfLedger.js', () => ({}));
jest.mock('../../database/models/siteConfig.js', () => ({}));
jest.mock('../../database/models/statusCode.js', () => ({}));
jest.mock('../../database/models/xlsCardDetails.js', () => ({}));
jest.mock('../../shared/axios/axiosLogger.js', () => ({ axios: { post: jest.fn(), get: jest.fn() } }));
jest.mock('../../shared/EmailService.js', () => ({}));
jest.mock('../../shared/loggers/types.js', () => ({ logType: { info: 'info', error: 'error' } }));
jest.mock('../../shared/utils/common.js', () => ({ isValidMongoId: jest.fn() }));
jest.mock('../../shared/utils/encrypt.js', () => ({ decryptCard: jest.fn(), isCardRestricted: jest.fn() }));
jest.mock('../../shared/utils/ga4OrderContext.js', () => ({ buildGA4OrderContext: jest.fn() }));
jest.mock('../../shared/utils/logger.js', () => ({ extraLogger: jest.fn() }));
jest.mock('../../types/enums/extraLogger.js', () => ({}));

const { validateBinRangeRestriction } = require('./util.js');

describe('validateBinRangeRestriction — 6/8-digit longest-prefix BIN match', () => {
	it('blocks a card whose 6-digit BIN falls in a blocked 6-digit range, when no 8-digit range is configured', async () => {
		const merchantInfo = {
			restrictbinrange: [{ from: 999888, to: 999888, status: false }],
		};
		const result = await validateBinRangeRestriction({ cardNumber: '9998881234567890' }, merchantInfo);
		expect(result.status).toBe(false);
	});

	it('allows a card whose 8-digit BIN falls in an allowed 8-digit range, even though its 6-digit prefix is blocked', async () => {
		// Reported bug scenario: 999888 blocked (6-digit), 99988833 allowed (8-digit)
		const merchantInfo = {
			restrictbinrange: [
				{ from: 999888, to: 999888, status: false },
				{ from: 99988833, to: 99988833, status: true },
			],
		};
		const result = await validateBinRangeRestriction({ cardNumber: '9998883312345678' }, merchantInfo);
		expect(result.status).toBe(true);
	});

	it('blocks a card whose 8-digit BIN falls in a blocked 8-digit range, even though its 6-digit prefix is allowed', async () => {
		const merchantInfo = {
			restrictbinrange: [
				{ from: 999888, to: 999888, status: true },
				{ from: 99988833, to: 99988833, status: false },
			],
		};
		const result = await validateBinRangeRestriction({ cardNumber: '9998883312345678' }, merchantInfo);
		expect(result.status).toBe(false);
	});

	it('falls back to the 6-digit range when the card is shorter than 8 digits and only a 6-digit range exists', async () => {
		const merchantInfo = {
			restrictbinrange: [{ from: 999888, to: 999888, status: false }],
		};
		const result = await validateBinRangeRestriction({ cardNumber: '999888' }, merchantInfo);
		expect(result.status).toBe(false);
	});

	it('falls back to the 6-digit range when the 8-digit BIN does not match any configured 8-digit range', async () => {
		const merchantInfo = {
			restrictbinrange: [
				{ from: 999888, to: 999888, status: false },
				{ from: 41000000, to: 41999999, status: false }, // unrelated 8-digit range
			],
		};
		const result = await validateBinRangeRestriction({ cardNumber: '9998889912345678' }, merchantInfo);
		expect(result.status).toBe(false);
	});

	it('allows a card that matches neither a 6-digit nor 8-digit range', async () => {
		const merchantInfo = {
			restrictbinrange: [{ from: 999888, to: 999888, status: false }],
		};
		const result = await validateBinRangeRestriction({ cardNumber: '4111111111111111' }, merchantInfo);
		expect(result.status).toBe(true);
	});

	it('supports snake_case card_number payload shape', async () => {
		const merchantInfo = {
			restrictbinrange: [{ from: 99988833, to: 99988833, status: false }],
		};
		const result = await validateBinRangeRestriction({ card_number: '9998883312345678' }, merchantInfo);
		expect(result.status).toBe(false);
	});

	it('does not throw when merchantInfo is undefined', async () => {
		const result = await validateBinRangeRestriction({ cardNumber: '9998883312345678' }, undefined);
		expect(result.status).toBe(true);
	});
});

describe('validateBinRangeRestriction — allow-exceptions inside a blocked range', () => {
	// 99988833 and 99988835 are allowed; the surrounding 99988830-99988840 is blocked.
	const buildConfig = (blockedRangeFirst) => {
		const exceptions = [
			{ from: 99988833, to: 99988833, status: true },
			{ from: 99988835, to: 99988835, status: true },
		];
		const blockedRange = { from: 99988830, to: 99988840, status: false };
		return { restrictbinrange: blockedRangeFirst ? [blockedRange, ...exceptions] : [...exceptions, blockedRange] };
	};

	it.each([
		['99988830', false],
		['99988833', true],
		['99988834', false],
		['99988835', true],
		['99988840', false],
		['99988841', true],
	])('BIN %s => status %p, independent of config ordering', async (bin, expected) => {
		const payload = { cardNumber: `${bin}12345678` };
		await expect(validateBinRangeRestriction(payload, buildConfig(false))).resolves.toMatchObject({
			status: expected,
		});
		await expect(validateBinRangeRestriction(payload, buildConfig(true))).resolves.toMatchObject({
			status: expected,
		});
	});
});

describe('validateBinRangeRestriction — ranges that previously never blocked', () => {
	it('blocks a multi-BIN range whose entry has no status field', async () => {
		const merchantInfo = { restrictbinrange: [{ from: 99988830, to: 99988840 }] };
		const result = await validateBinRangeRestriction({ cardNumber: '9998883412345678' }, merchantInfo);
		expect(result.status).toBe(false);
	});

	it('blocks a multi-BIN range whose status is the string "false"', async () => {
		const merchantInfo = { restrictbinrange: [{ from: 99988830, to: 99988840, status: 'false' }] };
		const result = await validateBinRangeRestriction({ cardNumber: '9998883412345678' }, merchantInfo);
		expect(result.status).toBe(false);
	});

	it('blocks via a 7-digit range', async () => {
		const merchantInfo = { restrictbinrange: [{ from: 4111110, to: 4111119, status: false }] };
		const result = await validateBinRangeRestriction({ cardNumber: '4111115999999999' }, merchantInfo);
		expect(result.status).toBe(false);
	});

	it('blocks every BIN inside a wide range, not just the boundaries', async () => {
		const merchantInfo = { restrictbinrange: [{ from: 411000, to: 411999, status: false }] };
		for (const bin of ['411000', '411123', '411500', '411999']) {
			const result = await validateBinRangeRestriction({ cardNumber: `${bin}1234567890` }, merchantInfo);
			expect(result.status).toBe(false);
		}
		const outside = await validateBinRangeRestriction({ cardNumber: '4120001234567890' }, merchantInfo);
		expect(outside.status).toBe(true);
	});
});
