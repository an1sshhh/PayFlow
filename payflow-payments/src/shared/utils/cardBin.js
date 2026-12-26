const { extraLogger } = require('./logger.js');
const Order = require('../../database/models/order.js');
const extraLoggerTypes = require('../../types/enums/extraLogger.js');
const { logType } = require('../loggers/types.js');

const BIN_LENGTH = 8;
const PAN_MIN_LENGTH = 12;
const PAN_MAX_LENGTH = 19;

/**
 * Returns the 8-digit BIN of a plain card number, or null when the value is not
 * a plain PAN (missing, too short/long, or already encrypted/masked).
 * @param {string|number} cardNumber - plain card number, spaces/dashes allowed
 * @returns {string|null} first 8 digits of the PAN
 */
function extractCardBin(cardNumber) {
	if (cardNumber === null || cardNumber === undefined) return null;
	const raw = String(cardNumber).replace(/[\s-]/g, '');
	if (raw.length < PAN_MIN_LENGTH || raw.length > PAN_MAX_LENGTH || !/^\d+$/.test(raw)) {
		return null;
	}
	return raw.slice(0, BIN_LENGTH);
}

/**
 * Detects the card brand from the leading digits of a plain card number.
 * @param {string|number} cardNumber - plain card number, spaces/dashes allowed
 * @returns {string|null} VISA, MASTERCARD, AMEX, DISCOVER, RUPAY, UNIONPAY, JCB, DINERS — or null when unknown
 */
function detectCardBrand(cardNumber) {
	const n = String(cardNumber ?? '').replace(/[\s-]/g, '');
	if (/^4/.test(n)) return 'VISA';
	if (/^(5[1-5]|222[1-9]|22[3-9]\d|2[3-6]\d{2}|27[01]\d|2720)/.test(n)) return 'MASTERCARD';
	if (/^3[47]/.test(n)) return 'AMEX';
	if (/^(508[5-9]|60698[5-9]|60699|607|608[0-4]|6521[5-9]|652[2-9]|653[01])/.test(n)) return 'RUPAY';
	if (/^(6011|64[4-9]|65)/.test(n)) return 'DISCOVER';
	if (/^62/.test(n)) return 'UNIONPAY';
	if (/^35(2[89]|[3-8]\d)/.test(n)) return 'JCB';
	if (/^(30[0-5]|309|36|3[89])/.test(n)) return 'DINERS';
	return null;
}

// Brands only the checkout page can tell (co-badged on Visa/Mastercard ranges, e.g. HyperPay pages send MADA).
const PAGE_ONLY_BRANDS = new Set(['MADA', 'JAYWAN']);

/**
 * Persists `card_details: { card_bin, card_type }` for the card on `order` to the
 * Order document; card_type is the card brand (see detectCardBrand).
 * Best-effort: never throws, so a failed write can never block the acquirer call.
 * @param {string} reqId - request id for logging
 * @param {object} order - order carrying payment_method_details.card_details.{card_number, card_type}
 * @returns {Promise<object|null>} the card_details written, or null when nothing was written
 */
async function recordCardBin(reqId, order) {
	const card = order?.payment_method_details?.card_details;
	const cardBin = extractCardBin(card?.card_number);
	if (!cardBin || !order?._id) return null;

	const pageType = String(card.card_type || '').toUpperCase();
	const cardType = PAGE_ONLY_BRANDS.has(pageType) ? pageType : detectCardBrand(card.card_number);
	const cardDetails = { card_bin: cardBin, card_type: cardType };
	try {
		await Order.updateOne({ _id: order._id }, { $set: { card_details: cardDetails } });
		return cardDetails;
	} catch (err) {
		await extraLogger(
			reqId,
			{ _id: order._id, trans_id: order.trans_id },
			{ error: String(err?.message || err), orderId: String(order._id) },
			extraLoggerTypes.CARD_BIN_PERSIST_ERROR,
			logType.error
		).catch(() => {});
		return null;
	}
}

module.exports = { extractCardBin, detectCardBrand, recordCardBin };
