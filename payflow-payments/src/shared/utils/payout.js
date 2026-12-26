/**
 * Payout utils
 * Provides mapping for x-priority header used in payout requests.
 * x-priority values:
 *  - UPI:  '1000'
 *  - IMPS: '0100'
 *  - NEFT: '0010'
 */

'use strict';

const PRIORITY = {
	UPI: '1000',
	IMPS: '0100',
	NEFT: '0010',
	RTGS: '0001',
	DEFAULT: '0000',
};

function normalizeMode(mode) {
	if (!mode && typeof mode !== 'string') return '';
	return String(mode).trim().toUpperCase();
}

/**
 * Get priority value (string) for a transfer mode.
 * Accepts common synonyms (vpa -> UPI, upi -> UPI, imps -> IMPS, neft -> NEFT, rtgs -> RTGS).
 */
function getPriorityValue(mode) {
	const m = normalizeMode(mode);
	if (!m) return PRIORITY.DEFAULT;

	if (m === 'UPI') return PRIORITY.UPI;
	if (m === 'IMPS') return PRIORITY.IMPS;
	if (m === 'NEFT') return PRIORITY.NEFT;
	if (m === 'RTGS') return PRIORITY.RTGS;

	// fallback: try to detect substring
	if (m.includes('UPI')) return PRIORITY.UPI;
	if (m.includes('IMPS')) return PRIORITY.IMPS;
	if (m.includes('NEFT')) return PRIORITY.NEFT;
	if (m.includes('RTGS')) return PRIORITY.RTGS;

	return PRIORITY.DEFAULT;
}

/**
 * Returns an headers object suitable for passing to HTTP clients.
 * Example: getXPriorityHeader('UPI') -> { 'x-priority': '1000' }
 */
function getXPriorityHeader(mode) {
	return { 'x-priority': getPriorityValue(mode) };
}

module.exports = {
	PRIORITY,
	getPriorityValue,
	getXPriorityHeader,
};
