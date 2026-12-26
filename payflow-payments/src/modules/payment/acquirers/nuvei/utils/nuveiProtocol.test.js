const crypto = require('crypto');

const {
	apiUrl,
	buildApiChecksum,
	buildCashierChecksum,
	classifyNuveiFailure,
	formatAmount,
	isFailureStatus,
	isSuccessStatus,
	mapNuveiRefundStatus,
	nuveiTimestamp,
	parseExpiry,
	resolveBaseUrl,
	verifyDmnChecksum,
} = require('./nuveiProtocol.js');
const { FAILURE_SOURCES, FAILURE_STEPS } = require('../../../failureClassifier.js');

const sha256 = (value) => crypto.createHash('sha256').update(value, 'utf8').digest('hex');

describe('nuveiProtocol', () => {
	describe('checksums', () => {
		it('appends the secret for REST calls and prepends it for the Cashier', () => {
			expect(buildApiChecksum(['a', 'b', 'c'], 'SECRET')).toBe(sha256('abcSECRET'));
			expect(buildCashierChecksum('SECRET', ['a', 'b', 'c'])).toBe(sha256('SECRETabc'));
			// The two rules must never produce the same digest for the same input.
			expect(buildApiChecksum(['a', 'b', 'c'], 'SECRET')).not.toBe(buildCashierChecksum('SECRET', ['a', 'b', 'c']));
		});

		it('hashes null and undefined members as the empty string', () => {
			expect(buildApiChecksum(['a', null, undefined, 'b'], 'S')).toBe(sha256('abS'));
		});

		it('is order sensitive', () => {
			expect(buildApiChecksum(['a', 'b'], 'S')).not.toBe(buildApiChecksum(['b', 'a'], 'S'));
		});
	});

	describe('nuveiTimestamp', () => {
		it('formats as YYYY-MM-DD.HH:mm:ss in UTC', () => {
			expect(nuveiTimestamp(new Date(Date.UTC(2026, 7, 20, 5, 4, 3)))).toBe('2026-08-20.05:04:03');
		});
	});

	describe('formatAmount', () => {
		it('emits a two-decimal major-unit string', () => {
			expect(formatAmount(49.9)).toBe('49.90');
			expect(formatAmount('2')).toBe('2.00');
			expect(formatAmount(undefined)).toBe('0.00');
		});
	});

	describe('parseExpiry', () => {
		it('zero-pads the month and expands a two-digit year', () => {
			expect(parseExpiry('3/29')).toEqual({ expirationMonth: '03', expirationYear: '2029' });
			expect(parseExpiry('12/2030')).toEqual({ expirationMonth: '12', expirationYear: '2030' });
		});
	});

	describe('status helpers', () => {
		it('classifies the transaction vocabulary', () => {
			expect(isSuccessStatus('APPROVED')).toBe(true);
			expect(isSuccessStatus('PENDING')).toBe(false);
			expect(isFailureStatus('DECLINED')).toBe(true);
			expect(isFailureStatus('ERROR')).toBe(true);
			expect(isFailureStatus('APPROVED')).toBe(false);
		});

		it('maps refund statuses, defaulting an unknown status to pending', () => {
			expect(mapNuveiRefundStatus('APPROVED')).toBe('REFUNDED');
			expect(mapNuveiRefundStatus('DECLINED')).toBe('REFUND_FAILED');
			expect(mapNuveiRefundStatus('PENDING')).toBe('REFUND_PENDING');
			expect(mapNuveiRefundStatus('SOMETHING_NEW')).toBe('REFUND_PENDING');
		});
	});

	describe('resolveBaseUrl / apiUrl', () => {
		it('defaults to production, strips a trailing slash, and honours overrides', () => {
			expect(resolveBaseUrl({})).toBe('https://secure.safecharge.com');
			expect(resolveBaseUrl({ BASE_URL: 'https://ppp-test.nuvei.com/' })).toBe('https://ppp-test.nuvei.com');
			expect(apiUrl({ BASE_URL: 'https://ppp-test.nuvei.com' }, 'payment.do')).toBe(
				'https://ppp-test.nuvei.com/ppp/api/v1/payment.do'
			);
			expect(apiUrl({ PAYMENT_URL: 'https://custom/pay' }, 'payment.do', 'PAYMENT_URL')).toBe('https://custom/pay');
		});
	});

	describe('classifyNuveiFailure', () => {
		it('blames our end for a request-level rejection', () => {
			const result = classifyNuveiFailure({ status: 'ERROR', errCode: 1001, reason: 'Invalid checksum' });
			expect(result.source).toBe(FAILURE_SOURCES.OUR_END);
			expect(result.code).toBe('1001');
			expect(result.message).toBe('Invalid checksum');
		});

		it('blames the acquirer for a decline on an accepted request', () => {
			const result = classifyNuveiFailure({
				transactionStatus: 'DECLINED',
				gwErrorCode: -1,
				gwErrorReason: 'Insufficient funds',
			});
			expect(result.source).toBe(FAILURE_SOURCES.ACQUIRER);
			expect(result.step).toBe(FAILURE_STEPS.AUTHORIZATION);
		});

		it('records step 3DS when authentication failed', () => {
			const byResult = classifyNuveiFailure({
				transactionStatus: 'DECLINED',
				paymentOption: { card: { threeD: { result: 'N' } } },
			});
			expect(byResult.step).toBe(FAILURE_STEPS.THREE_DS);

			const byMessage = classifyNuveiFailure({ transactionStatus: 'DECLINED', gwErrorReason: '3D Secure failed' });
			expect(byMessage.step).toBe(FAILURE_STEPS.THREE_DS);
		});

		it('flags risk declines separately', () => {
			const result = classifyNuveiFailure({ transactionStatus: 'DECLINED', gwErrorReason: 'Blocked by fraud rules' });
			expect(result.source).toBe(FAILURE_SOURCES.RISK);
		});
	});

	describe('verifyDmnChecksum', () => {
		const secret = 'SECRET';
		const dmn = {
			totalAmount: '10.00',
			currency: 'USD',
			responseTimeStamp: '2026-08-20.05:04:03',
			PPP_TransactionID: 'PPP-1',
			Status: 'APPROVED',
			productId: 'PROD-1',
		};

		it('accepts a correctly signed notification', () => {
			const advanceResponseChecksum = sha256(`${secret}10.00USD2026-08-20.05:04:03PPP-1APPROVEDPROD-1`);
			expect(verifyDmnChecksum({ ...dmn, advanceResponseChecksum }, secret)).toBe(true);
		});

		it('rejects a tampered notification and never throws on a length mismatch', () => {
			expect(verifyDmnChecksum({ ...dmn, advanceResponseChecksum: 'deadbeef' }, secret)).toBe(false);
			expect(verifyDmnChecksum({ ...dmn, advanceResponseChecksum: sha256('wrong') }, secret)).toBe(false);
		});

		it('reports unsigned or unconfigured notifications as unverified', () => {
			expect(verifyDmnChecksum(dmn, secret)).toBe(false);
			expect(verifyDmnChecksum({ ...dmn, advanceResponseChecksum: 'x' }, undefined)).toBe(false);
		});
	});
});
