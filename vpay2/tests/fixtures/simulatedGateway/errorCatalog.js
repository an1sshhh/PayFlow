const { GatewayErrorCode } = require('../../../src/types/gatewayOutcome.js');

/**
 * What the simulated gateways say when something goes wrong: one human readable sentence and
 * the HTTP status a real gateway would answer with, per normalized GatewayErrorCode. The
 * clients translate these into their own native error vocabulary (and back).
 */
const ERROR_CATALOG = Object.freeze({
	[GatewayErrorCode.GATEWAY_UNAVAILABLE]: { httpStatus: 503, message: 'The gateway is temporarily unavailable' },
	[GatewayErrorCode.GATEWAY_ERROR]: { httpStatus: 502, message: 'The gateway could not process the request' },
	[GatewayErrorCode.GATEWAY_TIMEOUT]: { httpStatus: 504, message: 'The gateway did not answer in time' },
	[GatewayErrorCode.RATE_LIMITED]: { httpStatus: 429, message: 'Too many requests were sent to the gateway' },
	[GatewayErrorCode.CARD_DECLINED]: { httpStatus: 402, message: 'The payment was declined by the issuer' },
	[GatewayErrorCode.INSUFFICIENT_FUNDS]: { httpStatus: 402, message: 'The account has insufficient funds' },
	[GatewayErrorCode.EXPIRED_CARD]: { httpStatus: 402, message: 'The card has expired' },
	[GatewayErrorCode.INVALID_CARD]: { httpStatus: 402, message: 'The card details are not valid' },
	[GatewayErrorCode.AUTHENTICATION_FAILED]: { httpStatus: 402, message: 'The customer could not be authenticated' },
	[GatewayErrorCode.FRAUD_SUSPECTED]: { httpStatus: 402, message: 'The payment was blocked by a risk check' },
	[GatewayErrorCode.LIMIT_EXCEEDED]: { httpStatus: 402, message: 'The transaction limit was exceeded' },
	[GatewayErrorCode.INVALID_REQUEST]: { httpStatus: 400, message: 'The gateway rejected the request as invalid' },
	[GatewayErrorCode.INVALID_STATE]: {
		httpStatus: 409,
		message: 'The transaction is not in a state that allows this operation',
	},
	[GatewayErrorCode.TRANSACTION_NOT_FOUND]: { httpStatus: 404, message: 'The gateway does not know this transaction' },
	[GatewayErrorCode.AMOUNT_EXCEEDS_AUTHORIZED]: {
		httpStatus: 400,
		message: 'The capture amount is greater than the authorized amount',
	},
	[GatewayErrorCode.REFUND_EXCEEDS_CAPTURED]: {
		httpStatus: 400,
		message: 'The refund amount is greater than the amount that can still be refunded',
	},
});

/** Declines a random failed authorization is attributed to (docs/CONTRACT.md 12.1). */
const DECLINE_CODES = Object.freeze([
	GatewayErrorCode.CARD_DECLINED,
	GatewayErrorCode.INSUFFICIENT_FUNDS,
	GatewayErrorCode.EXPIRED_CARD,
	GatewayErrorCode.AUTHENTICATION_FAILED,
	GatewayErrorCode.LIMIT_EXCEEDED,
	GatewayErrorCode.FRAUD_SUSPECTED,
]);

/** @returns {boolean} true for a value of GatewayErrorCode */
function isGatewayErrorCode(code) {
	return Object.prototype.hasOwnProperty.call(ERROR_CATALOG, code);
}

/** @returns {string} the sentence for a GatewayErrorCode */
function errorMessage(code) {
	return ERROR_CATALOG[code]?.message ?? ERROR_CATALOG[GatewayErrorCode.GATEWAY_ERROR].message;
}

/** @returns {number} HTTP status a gateway answers with for a GatewayErrorCode */
function errorHttpStatus(code) {
	return ERROR_CATALOG[code]?.httpStatus ?? 502;
}

module.exports = { ERROR_CATALOG, DECLINE_CODES, isGatewayErrorCode, errorMessage, errorHttpStatus };
