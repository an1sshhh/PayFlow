/**
 * BIN Lookup Service
 *
 * Extracts a BIN (Bank Identification Number) from a card number and matches it
 * against a restrictbinrange array from the merchant's monitoring configuration.
 *
 * Supports both 6-digit (legacy) and 8-digit (new ISO standard, Visa mandate post-2022) BINs.
 *
 * Matching logic:
 *  - Strip spaces from card number
 *  - Try 8-digit match first (longest prefix match — industry standard)
 *  - Fall back to 6-digit match if no 8-digit entry matches
 *  - Compare as strings against entry.from / entry.to
 *
 * This is a pure function with no side effects — no DB calls, no external imports.
 */

/**
 * Looks up a card's BIN against the merchant's restrictbinrange configuration.
 * Uses longest prefix match: 8-digit entries are evaluated first, then 6-digit.
 *
 * @param {string|null|undefined} cardNumber - Raw card number (may contain spaces; other non-digit chars stripped).
 * @param {Array<{from: string, to: string, status: boolean,
 *                cardType: string, scheme: string, type: string, description: string}>
 *        |null|undefined} restrictbinrange - Array of BIN range entries from merchant monitoring config.
 *        entry.from and entry.to can be 6-digit or 8-digit strings.
 * @returns {{ matched: false } | { matched: true, entry: {
 *   from: string|null, to: string|null, status: boolean|null,
 *   cardType: string|null, scheme: string|null, type: string|null,
 *   description: string|null, bin_length: number
 * }}}
 */
function lookupBinRange(cardNumber, restrictbinrange) {
	// Step 1: Validate input type — must be a string
	if (typeof cardNumber !== 'string') {
		return { matched: false };
	}

	// Step 2: Strip spaces (matching validateBinRangeRestriction behaviour)
	const stripped = String(cardNumber).replace(/\s+/g, '');

	// Step 3: Require at least 6 characters after stripping
	if (stripped.length < 6) {
		return { matched: false };
	}

	// Step 4: Extract BIN prefixes
	const bin6 = stripped.substring(0, 6);
	const bin8 = stripped.length >= 8 ? stripped.substring(0, 8) : null;

	// Step 5: Validate restrictbinrange — must be a non-empty array
	if (!restrictbinrange || !Array.isArray(restrictbinrange) || restrictbinrange.length === 0) {
		return { matched: false };
	}

	// Step 6: Separate entries by length (8-digit vs 6-digit)
	// Determine entry length by the `from` field string length
	const entries8 = [];
	const entries6 = [];

	for (const entry of restrictbinrange) {
		const fromStr = String(entry.from);
		if (fromStr.length === 8) {
			entries8.push(entry);
		} else {
			entries6.push(entry);
		}
	}

	// Step 7: Longest prefix match — try 8-digit entries first
	try {
		if (bin8 !== null && entries8.length > 0) {
			const result = matchBinAgainstEntries(bin8, entries8, 8);
			if (result.matched) return result;
		}

		// Step 8: Fall back to 6-digit entries
		if (entries6.length > 0) {
			const result = matchBinAgainstEntries(bin6, entries6, 6);
			if (result.matched) return result;
		}
	} catch (_err) {
		// Any exception during iteration returns no-match — payment flow must not be blocked
		return { matched: false };
	}

	// No entry matched
	return { matched: false };
}

/**
 * Match a BIN prefix against entries of the same digit length.
 *
 * @param {string} bin - BIN prefix string (6 or 8 characters)
 * @param {Array} entries - BIN range entries with from/to of matching length
 * @param {number} binLength - The digit length being matched (6 or 8)
 * @returns {{ matched: false } | { matched: true, entry: object }}
 */
function matchBinAgainstEntries(bin, entries, binLength) {
	for (const entry of entries) {
		const from = String(entry.from);
		const to = String(entry.to);

		if (bin >= from && bin <= to) {
			return {
				matched: true,
				entry: {
					from: entry.from ?? null,
					to: entry.to ?? null,
					status: entry.status ?? null,
					cardType: entry.cardType ?? null,
					scheme: entry.scheme ?? null,
					type: entry.type ?? null,
					description: entry.description ?? null,
					bin_length: binLength,
				},
			};
		}
	}

	return { matched: false };
}

module.exports = { lookupBinRange };
