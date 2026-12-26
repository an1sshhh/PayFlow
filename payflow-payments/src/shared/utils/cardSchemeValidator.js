const MerchantCardSchemeConfig = require('../../database/models/merchantCardSchemeConfig.js');
// Ensure the cardSchemaRegex model is registered with Mongoose before populate() is called
require('../../database/models/cardSchemaRegex.js');

/**
 * Validates whether a card number is allowed based on the merchant's
 * card scheme configuration (allowed_schemes / blocked_schemes).
 *
 * Precedence rules:
 *   1. If config is disabled or doesn't exist → allow all cards
 *   2. Blocked schemes are checked first — if card matches a blocked scheme → reject
 *   3. If allowed_schemes has entries, card MUST match at least one → else reject
 *   4. If only blocked_schemes configured and card doesn't match any → allow
 *
 * @param {string} cardNumber - Clean card number (digits only, no spaces)
 * @param {string} merchantId - Merchant ObjectId as string
 * @returns {Promise<{allowed: boolean, message: string, scheme?: string}>}
 */
async function validateCardScheme(cardNumber, merchantId) {
	try {
		// Fetch merchant's card scheme config with populated scheme details
		const config = await MerchantCardSchemeConfig.findOne({ merchant_id: merchantId })
			.populate({
				path: 'allowed_schemes',
				match: { status: 'active' },
				select: 'name regex',
			})
			.populate({
				path: 'blocked_schemes',
				match: { status: 'active' },
				select: 'name regex',
			})
			.lean();

		// No config or disabled → allow all cards (fail-open)
		if (!config || !config.enabled) {
			return { allowed: true, message: 'Card scheme validation skipped (not configured)' };
		}

		const allowedSchemes = (config.allowed_schemes || []).filter(Boolean);
		const blockedSchemes = (config.blocked_schemes || []).filter(Boolean);

		const hasAllowedList = allowedSchemes.length > 0;
		const hasBlockedList = blockedSchemes.length > 0;

		// No schemes configured at all → allow
		if (!hasAllowedList && !hasBlockedList) {
			return { allowed: true, message: 'Card scheme validation skipped (no schemes configured)' };
		}

		// Check blocked schemes first (blocked takes precedence)
		if (hasBlockedList) {
			for (const scheme of blockedSchemes) {
				try {
					const regex = new RegExp(scheme.regex);
					if (regex.test(cardNumber)) {
						return {
							allowed: false,
							message: `${scheme.name} cards are not accepted`,
							scheme: scheme.name,
						};
					}
				} catch (regexErr) {
					// Invalid regex in DB — skip this scheme (don't block payments due to bad config)
					console.error(`[CardScheme] Invalid regex for scheme "${scheme.name}":`, regexErr.message);
				}
			}
		}

		// Check allowed schemes — card must match at least one
		if (hasAllowedList) {
			for (const scheme of allowedSchemes) {
				try {
					const regex = new RegExp(scheme.regex);
					if (regex.test(cardNumber)) {
						return { allowed: true, message: 'Card scheme allowed', scheme: scheme.name };
					}
				} catch (regexErr) {
					console.error(`[CardScheme] Invalid regex for scheme "${scheme.name}":`, regexErr.message);
				}
			}
			// Card didn't match any allowed scheme → block
			return { allowed: false, message: 'Card scheme not accepted', scheme: null };
		}

		// No allowed list, card wasn't blocked → allow
		return { allowed: true, message: 'Card scheme allowed' };
	} catch (error) {
		// Fail-open: if the validation service itself errors, don't block payments
		console.error('[CardScheme] Validation error — failing open:', error.message);
		return { allowed: true, message: 'Card scheme validation skipped (service error)' };
	}
}

module.exports = { validateCardScheme };
