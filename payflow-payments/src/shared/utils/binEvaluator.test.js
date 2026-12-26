/**
 * Acceptance tests for evaluateBin() — the `use_new_bin_config` path that reads
 * the unified `merchantBinConfig` collection.
 *
 * Verifies the new implementation against the same conditions the legacy paths
 * are held to: 6-digit and 8-digit matching, real multi-BIN ranges, allow
 * exceptions carved out of a blocked range, and the default when a merchant has
 * no BIN rules at all.
 */

'use strict';

jest.mock('../../database/models/merchantBinConfig', () => ({ find: jest.fn() }));

const MerchantBinConfig = require('../../database/models/merchantBinConfig');
const { evaluateBin } = require('./binEvaluator.js');

const MERCHANT_ID = '507f1f77bcf86cd799439011';

/**
 * Queue the merchant-scoped and global-scoped result sets that evaluateBin
 * fetches in that order.
 */
function mockRules({ merchantRules = [], globalRules = [] }) {
	MerchantBinConfig.find.mockImplementation((query) => ({
		lean: jest.fn().mockResolvedValue(query.is_global === true ? globalRules : merchantRules),
	}));
}

/** 'ALLOW' | 'BLOCK' for a card under the given merchant rules. */
async function decide(card, merchantRules, globalRules = []) {
	mockRules({ merchantRules, globalRules });
	const result = await evaluateBin(card, MERCHANT_ID);
	return result.status ? 'ALLOW' : 'BLOCK';
}

const single = (value, status, bin_length = String(value).length) => ({
	bin_type: 'single',
	bin_length,
	bin_value: value,
	status,
});

const range = (from, to, status, bin_length = String(from).length) => ({
	bin_type: 'range',
	bin_length,
	bin_from: from,
	bin_to: to,
	status,
});

beforeEach(() => {
	jest.clearAllMocks();
});

describe('default when the merchant has no BIN rules', () => {
	it('allows the card when neither merchant nor global rules exist', async () => {
		await expect(decide('4111111111111111', [])).resolves.toBe('ALLOW');
	});

	it('blocks an unlisted card when the merchant has only allow rules (strict allow-list mode)', async () => {
		await expect(decide('4111111111111111', [single(999888, 'active')])).resolves.toBe('BLOCK');
	});

	it('allows an unlisted card when the merchant has any block rule (blocklist mode)', async () => {
		await expect(decide('4111111111111111', [single(999888, 'blocked')])).resolves.toBe('ALLOW');
	});

	it('falls back to global rules when the merchant has none', async () => {
		await expect(decide('9998883412345678', [], [range(99988830, 99988840, 'blocked')])).resolves.toBe('BLOCK');
		await expect(decide('4111111111111111', [], [range(99988830, 99988840, 'blocked')])).resolves.toBe('ALLOW');
	});

	it('ignores rules whose status is inactive', async () => {
		// evaluateBin filters status != 'inactive' in the query; assert the query shape.
		mockRules({ merchantRules: [] });
		await evaluateBin('4111111111111111', MERCHANT_ID);
		expect(MerchantBinConfig.find).toHaveBeenCalledWith(
			expect.objectContaining({ status: { $ne: 'inactive' } })
		);
	});
});

describe('6-digit and 8-digit matching', () => {
	it('blocks on a 6-digit rule when no 8-digit rule exists', async () => {
		await expect(decide('9998881234567890', [single(999888, 'blocked')])).resolves.toBe('BLOCK');
	});

	it('blocks on an 8-digit rule when no 6-digit rule exists', async () => {
		await expect(decide('9998883312345678', [single(99988833, 'blocked')])).resolves.toBe('BLOCK');
	});

	it('lets the 8-digit rule win over a conflicting 6-digit rule', async () => {
		const rules = [single(999888, 'blocked'), single(99988833, 'active')];
		await expect(decide('9998883312345678', rules)).resolves.toBe('ALLOW');
		// A sibling BIN with no 8-digit rule still falls back to the 6-digit block.
		await expect(decide('9998889912345678', rules)).resolves.toBe('BLOCK');
	});

	it('falls back to 6-digit rules when the card is shorter than 8 digits', async () => {
		await expect(decide('999888', [single(999888, 'blocked')])).resolves.toBe('BLOCK');
	});
});

describe('multi-BIN ranges', () => {
	it('blocks every BIN inside a blocked range, not just the bounds', async () => {
		const rules = [range(99988830, 99988840, 'blocked')];
		for (const bin of ['99988830', '99988833', '99988837', '99988840']) {
			await expect(decide(`${bin}12345678`, rules)).resolves.toBe('BLOCK');
		}
	});

	it('allows BINs just outside a blocked range', async () => {
		const rules = [range(99988830, 99988840, 'blocked')];
		await expect(decide('9998882912345678', rules)).resolves.toBe('ALLOW');
		await expect(decide('9998884112345678', rules)).resolves.toBe('ALLOW');
	});

	it('blocks via a 6-digit range', async () => {
		const rules = [range(411000, 411999, 'blocked')];
		await expect(decide('4115001234567890', rules)).resolves.toBe('BLOCK');
		await expect(decide('4120001234567890', rules)).resolves.toBe('ALLOW');
	});
});

describe('allow exceptions inside a blocked range (reported scenario)', () => {
	// 99988833 allow, 99988835 allow, 99988830-99988840 blocked — all 8-digit.
	const rules = [
		single(99988833, 'active'),
		single(99988835, 'active'),
		range(99988830, 99988840, 'blocked'),
	];

	it.each([
		['99988830', 'BLOCK'],
		['99988832', 'BLOCK'],
		['99988833', 'ALLOW'],
		['99988834', 'BLOCK'],
		['99988835', 'ALLOW'],
		['99988836', 'BLOCK'],
		['99988840', 'BLOCK'],
	])('BIN %s resolves to %s', async (bin, expected) => {
		await expect(decide(`${bin}12345678`, rules)).resolves.toBe(expected);
	});

	it('is independent of rule ordering', async () => {
		const reversed = [...rules].reverse();
		await expect(decide('9998883312345678', reversed)).resolves.toBe('ALLOW');
		await expect(decide('9998883412345678', reversed)).resolves.toBe('BLOCK');
	});

	it('honours a narrow allow range nested inside a wide blocked range', async () => {
		const nested = [range(99988833, 99988835, 'active'), range(99988830, 99988840, 'blocked')];
		await expect(decide('9998883412345678', nested)).resolves.toBe('ALLOW');
		await expect(decide('9998883712345678', nested)).resolves.toBe('BLOCK');
	});

	it('does NOT apply a 6-digit allow exception to an 8-digit blocked range', async () => {
		// Longest-prefix match means the 8-digit rule is consulted first and wins.
		// An exception must be configured at the same or longer length as the block.
		const mixed = [single(999888, 'active'), range(99988830, 99988840, 'blocked')];
		await expect(decide('9998883312345678', mixed)).resolves.toBe('BLOCK');
	});
});

describe('fail-open behaviour', () => {
	it('allows the card when the config query throws', async () => {
		MerchantBinConfig.find.mockImplementation(() => {
			throw new Error('mongo down');
		});
		const result = await evaluateBin('4111111111111111', MERCHANT_ID);
		expect(result.status).toBe(true);
	});

	it('allows when no merchant id is supplied', async () => {
		mockRules({ merchantRules: [single(411111, 'blocked')] });
		const result = await evaluateBin('4111111111111111', null);
		expect(result.status).toBe(true);
	});

	it('allows when the card number is shorter than 6 digits', async () => {
		mockRules({ merchantRules: [single(411111, 'blocked')] });
		const result = await evaluateBin('4111', MERCHANT_ID);
		expect(result.status).toBe(true);
	});
});

describe('closedByDefault rejection message', () => {
	const NOT_ACCEPTED_MESSAGE = "This card isn't accepted for this payment. Please use another card.";

	async function closedByDefaultMessage(card, merchantRules, globalRules = []) {
		mockRules({ merchantRules, globalRules });
		const result = await evaluateBin(card, MERCHANT_ID, { closedByDefault: true });
		expect(result.status).toBe(false);
		return result.message;
	}

	it('uses the card-not-accepted message for a blocked single BIN', async () => {
		await expect(closedByDefaultMessage('4111111111111111', [single(411111, 'blocked')])).resolves.toBe(NOT_ACCEPTED_MESSAGE);
	});

	it('uses the card-not-accepted message for a blocked BIN range', async () => {
		await expect(closedByDefaultMessage('4111111111111111', [range(411100, 411199, 'blocked')])).resolves.toBe(NOT_ACCEPTED_MESSAGE);
	});

	it('uses the card-not-accepted message when the BIN is outside the allowed entries', async () => {
		await expect(closedByDefaultMessage('5111111111111111', [single(411111, 'active')])).resolves.toBe(NOT_ACCEPTED_MESSAGE);
	});

	it('uses the card-not-accepted message when only global rules exist and none match', async () => {
		await expect(closedByDefaultMessage('5111111111111111', [], [single(411111, 'active')])).resolves.toBe(NOT_ACCEPTED_MESSAGE);
	});

	it('uses the card-not-accepted message when no rules exist at all', async () => {
		await expect(closedByDefaultMessage('5111111111111111', [])).resolves.toBe(NOT_ACCEPTED_MESSAGE);
	});

	it('keeps the generic message for other callers on a blocked BIN', async () => {
		mockRules({ merchantRules: [single(411111, 'blocked')] });
		const result = await evaluateBin('4111111111111111', MERCHANT_ID);
		expect(result).toMatchObject({ status: false, message: 'Invalid Card BIN' });
	});
});
