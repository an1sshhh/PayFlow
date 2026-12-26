/**
 * Unit tests for the shared acquirer failure classifier.
 * Validates ISO 8583 lookups, canonical failure_reason normalisation, and the
 * flat snake_case mapping consumed by the generic persistence layer.
 */

'use strict';

const {
	ISO_8583_MESSAGES,
	FAILURE_SOURCES,
	FAILURE_STEPS,
	describeIso8583,
	normalizeFailure,
	toStatusFailureFields,
} = require('./failureClassifier.js');

describe('describeIso8583', () => {
	it('returns the mapped message and null action for known code 05', () => {
		expect(describeIso8583('05')).toEqual({
			message: 'Do not honour — security check failure, funds frozen or depleted',
			action: null,
		});
	});

	it('returns the mapped message for known code 51', () => {
		expect(describeIso8583('51')).toEqual({
			message: 'Insufficient funds — not enough funds, customer should use another card or top up',
			action: null,
		});
	});

	it('returns the mapped message for known alphanumeric code T0', () => {
		expect(describeIso8583('T0')).toEqual({
			message: '3DS authentication failed',
			action: null,
		});
	});

	it('returns nulls for an unknown code', () => {
		expect(describeIso8583('ZZ')).toEqual({ message: null, action: null });
	});

	it('returns nulls and does not throw for null/undefined code', () => {
		expect(describeIso8583(null)).toEqual({ message: null, action: null });
		expect(describeIso8583(undefined)).toEqual({ message: null, action: null });
	});

	it('prefers the codeMap override over the ISO map', () => {
		const codeMap = { '05': 'Acquirer-specific decline' };
		expect(describeIso8583('05', codeMap)).toEqual({
			message: 'Acquirer-specific decline',
			action: null,
		});
	});
});

describe('normalizeFailure', () => {
	it('fills message from the ISO map when message is missing', () => {
		const result = normalizeFailure({ code: '51', step: FAILURE_STEPS.STATUS_CHECK });
		expect(result).toEqual({
			source: FAILURE_SOURCES.ACQUIRER,
			code: '51',
			message: ISO_8583_MESSAGES[51],
			action: null,
			step: 'STATUS_CHECK',
			raw: null,
		});
	});

	it('keeps an explicit message over the ISO map', () => {
		const result = normalizeFailure({ code: '05', message: 'Issuer said no' });
		expect(result.message).toBe('Issuer said no');
		expect(result.code).toBe('05');
	});

	it('defaults an invalid source to ACQUIRER', () => {
		expect(normalizeFailure({ source: 'BANK' }).source).toBe(FAILURE_SOURCES.ACQUIRER);
		expect(normalizeFailure({}).source).toBe(FAILURE_SOURCES.ACQUIRER);
	});

	it('keeps a valid non-default source', () => {
		expect(normalizeFailure({ source: FAILURE_SOURCES.USER }).source).toBe('USER');
	});

	it('stringifies a numeric code', () => {
		const result = normalizeFailure({ code: 51 });
		expect(result.code).toBe('51');
		expect(result.message).toBe(ISO_8583_MESSAGES[51]);
	});

	it('defaults raw to null but preserves a provided raw payload', () => {
		expect(normalizeFailure({}).raw).toBeNull();
		const raw = { state: 'FAILED' };
		expect(normalizeFailure({ raw }).raw).toBe(raw);
	});

	it('keeps an explicit action', () => {
		expect(normalizeFailure({ action: 'Retry with another card' }).action).toBe('Retry with another card');
	});

	it('uses the codeMap override for the message', () => {
		const result = normalizeFailure({ code: 'X1' }, { codeMap: { X1: 'Proprietary decline' } });
		expect(result.message).toBe('Proprietary decline');
	});
});

describe('toStatusFailureFields', () => {
	it('returns exactly the 5 snake_case keys with correct values', () => {
		const result = toStatusFailureFields({
			source: FAILURE_SOURCES.ACQUIRER,
			code: '05',
			step: FAILURE_STEPS.PAYMENT_RESPONSE,
			raw: { ignored: true },
		});
		expect(result).toEqual({
			failure_source: 'ACQUIRER',
			failure_code: '05',
			failure_message: ISO_8583_MESSAGES['05'],
			failure_action: null,
			failure_step: 'PAYMENT_RESPONSE',
		});
		expect(Object.keys(result).sort()).toEqual([
			'failure_action',
			'failure_code',
			'failure_message',
			'failure_source',
			'failure_step',
		]);
	});

	it('does not include raw', () => {
		expect(toStatusFailureFields({ raw: { a: 1 } })).not.toHaveProperty('raw');
	});
});

describe('FAILURE_SOURCES / FAILURE_STEPS', () => {
	it('are frozen and contain the expected values', () => {
		expect(Object.isFrozen(FAILURE_SOURCES)).toBe(true);
		expect(Object.isFrozen(FAILURE_STEPS)).toBe(true);
		expect(Object.values(FAILURE_SOURCES).sort()).toEqual(['ACQUIRER', 'OUR_END', 'RISK', 'UNKNOWN', 'USER']);
		expect(FAILURE_STEPS.THREE_DS).toBe('3DS');
	});
});
