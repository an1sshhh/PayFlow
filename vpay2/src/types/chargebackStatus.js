/**
 * Chargeback lifecycle (docs/CONTRACT.md 8.11): OPEN -> WON | LOST (both final). Case tracking
 * only: no ledger posting, the payment's status never changes.
 */
const ChargebackStatus = Object.freeze({
	OPEN: 'OPEN',
	WON: 'WON',
	LOST: 'LOST',
});

/** Outcomes a staff user may resolve an OPEN chargeback with. */
const ChargebackOutcomes = Object.freeze([ChargebackStatus.WON, ChargebackStatus.LOST]);

module.exports = { ChargebackStatus, ChargebackOutcomes };
