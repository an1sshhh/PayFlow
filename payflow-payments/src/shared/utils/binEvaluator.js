/**
 * BIN Evaluator — Unified BIN validation with 6-digit and 8-digit support.
 *
 * Reads from the single `merchantBinConfig` collection and returns
 * an allow/block decision for a given card number + merchant.
 *
 * Industry-standard "Longest Prefix Match" approach (same as Stripe, Juspay/Hyperswitch, Razorpay):
 *   - Extract both BIN6 (first 6 digits) and BIN8 (first 8 digits) from the card number
 *   - Evaluate 8-digit rules FIRST (more specific, higher precision)
 *   - If no 8-digit rule matches, fall back to 6-digit rules
 *   - This ensures newly issued cards (post April 2022 Visa mandate) get precise matching
 *     while legacy cards still work with 6-digit rules
 *
 * Decision flow per bin_length level:
 *   1. Check single BIN match first (exact match on bin_value)
 *   2. If no single match, check range matches (bin_from <= BIN <= bin_to)
 *      - Narrower range (smaller span) takes precedence
 *      - If same span, "blocked" wins over "active"
 *   3. If no match at this level → try next level (8→6) or check global rules
 *
 * Scope priority:
 *   1. Merchant-specific 8-digit rules (most specific)
 *   2. Merchant-specific 6-digit rules
 *   3. Global 8-digit rules
 *   4. Global 6-digit rules
 *   5. No match but merchant has active rules → BLOCK (strict allow-list mode)
 *   6. No match and no rules configured at all → ALLOW (open by default)
 *
 * Default policy (`closedByDefault: true`, used by the ENBD `use_new_bin_config` path):
 *   Closed by default — a BIN is payable only when an ALLOW rule explicitly matches:
 *     - config empty               → BLOCK everything
 *     - config has allowed entries → only those BINs pass, everything else BLOCKED
 *     - config has blocked entries → those BINs blocked, everything else still BLOCKED
 *   Without the flag the original open-by-default matrix above is used, so the
 *   HyperPay `/new-validate-bin` path keeps its existing behaviour.
 *
 * Rule prefix length is derived from the BIN values a rule stores, NOT from its
 * declared `bin_length` field — see getEffectiveBinLength() for why.
 *
 * Optional type validation:
 *   If `allowedTypes` is provided and the matched rule has a `card_type`,
 *   the card_type must be in the allowedTypes array; otherwise → BLOCK.
 */

const MerchantBinConfig = require('../../database/models/merchantBinConfig');

/**
 * Evaluate whether a card BIN is allowed or blocked for a merchant.
 *
 * @param {string} cardNumber - Raw card number (may contain spaces)
 * @param {string} merchantId - Merchant ObjectId as string
 * @param {object} [options] - Optional configuration
 * @param {string|string[]|null} [options.allowedTypes] - Card types to allow (e.g. ['POINT', 'CASH'])
 * @param {boolean} [options.closedByDefault] - Block unless an ALLOW rule explicitly matches
 * @returns {Promise<{ status: boolean, message: string, rule?: object, bin_length?: number }>}
 */
async function evaluateBin(cardNumber, merchantId, options = {}) {
	try {
		// Step 1: Validate and extract BINs (both 6-digit and 8-digit)
		if (!cardNumber || typeof cardNumber !== 'string') {
			return { status: true, message: 'No card number provided, allowed by default' };
		}

		const stripped = cardNumber.replace(/\s+/g, '');
		if (stripped.length < 6) {
			return { status: true, message: 'Card number too short for BIN check, allowed by default' };
		}

		const bin6 = parseInt(stripped.substring(0, 6), 10);
		if (isNaN(bin6)) {
			return { status: true, message: 'Invalid Card BIN digits, allowed by default' };
		}

		// Extract 8-digit BIN only if card number is long enough
		const bin8 = stripped.length >= 8 ? parseInt(stripped.substring(0, 8), 10) : null;

		if (!merchantId) {
			return { status: true, message: 'No merchant ID provided, allowed by default' };
		}

		// Step 2: Fetch merchant-specific active rules (active + blocked, not inactive)
		const merchantRules = await MerchantBinConfig.find({
			merchant_id: merchantId,
			is_global: false,
			status: { $ne: 'inactive' },
		}).lean();

		// Step 3: Evaluate merchant-specific rules using longest prefix match
		const merchantResult = evaluateWithLongestPrefix(bin6, bin8, merchantRules, options, stripped);
		if (merchantResult.matched) {
			return merchantResult.result;
		}

		// Step 4: No merchant rule matched — decide what "no match" means.
		//
		// `closedByDefault` (ENBD / use_new_bin_config) applies the strict policy:
		//   - config empty                → BLOCK everything
		//   - config has allowed entries  → only those BINs pass, everything else BLOCKED
		//   - config has blocked entries  → those BINs blocked, everything else still BLOCKED
		// i.e. a BIN is payable only when an ALLOW rule explicitly matches it.
		//
		// Without the flag (HyperPay / new-validate-bin) the original matrix applies:
		//   - only "active" rules → strict allow-list; any "blocked" rule → lenient blocklist.
		if (options.closedByDefault) {
			if (merchantRules.length > 0) {
				return {
					status: false,
					message: 'Please use an Emirates NBD card.',
					bin_length: null,
				};
			}
		} else {
			const hasActiveRules = merchantRules.some((r) => r.status === 'active');
			const hasBlockedRules = merchantRules.some((r) => r.status === 'blocked');

			if (hasActiveRules && !hasBlockedRules) {
				// Strict allow-list mode: merchant only has "active" entries → BIN must be in them
				return {
					status: false,
					message: 'Invalid Card BIN',
					bin_length: null,
				};
			}
			// If merchant has blocked rules (with or without active rules) and BIN didn't match
			// any blocked rule above → it's allowed (lenient blocklist mode)
			if (hasBlockedRules) {
				return { status: true, message: 'BIN not in blocked list, allowed by default' };
			}
		}

		// Step 5: Fetch and evaluate global rules (fallback)
		const globalRules = await MerchantBinConfig.find({
			is_global: true,
			status: { $ne: 'inactive' },
		}).lean();

		const globalResult = evaluateWithLongestPrefix(bin6, bin8, globalRules, options, stripped);
		if (globalResult.matched) {
			return globalResult.result;
		}

		// Step 6: Check global rules the same way
		if (options.closedByDefault) {
			if (globalRules.length > 0) {
				return {
					status: false,
					message: 'Please use an Emirates NBD card.',
					bin_length: null,
				};
			}
		} else {
			const hasGlobalActiveRules = globalRules.some((r) => r.status === 'active');
			const hasGlobalBlockedRules = globalRules.some((r) => r.status === 'blocked');

			if (hasGlobalActiveRules && !hasGlobalBlockedRules) {
				return {
					status: false,
					message: 'BIN not in global allowed list',
					bin_length: null,
				};
			}
			if (hasGlobalBlockedRules) {
				return { status: true, message: 'BIN not in global blocked list, allowed by default' };
			}
		}

		// Step 7: No rules exist at all.
		if (options.closedByDefault) {
			return { status: false, message: 'Please use an Emirates NBD card.', bin_length: null };
		}
		return { status: true, message: 'No BIN rules configured, allowed by default' };
	} catch (error) {
		console.error('[binEvaluator] Error evaluating BIN:', error);
		// Fail-open: allow transaction if evaluation errors out
		return { status: true, message: 'BIN evaluation error, allowed by default (fail-open)' };
	}
}

/**
 * Digit length a rule actually applies to, derived from the BIN values it stores
 * rather than from its declared `bin_length` field.
 *
 * The declared field cannot be trusted: `merchantBinConfig.bin_length` defaults
 * to 6 in the schema, so any 8-digit rule saved without explicitly setting
 * `bin_length: 8` is stored as a "6-digit" rule holding an 8-digit value. Bucketing
 * on the declared field then compares that 8-digit value against the card's
 * 6-digit prefix, which can never match — the rule silently never fires, and only
 * genuinely-6-digit rules appear to work. Deriving the length from the data makes
 * the rule behave as configured regardless of the declared field, and matches how
 * the legacy `binRangeEvaluator` already derives length from the bound digits.
 *
 * @param {object} rule - merchantBinConfig document.
 * @returns {number|null} Prefix length in digits, or null when unusable.
 */
function getEffectiveBinLength(rule) {
	const digitsOf = (value) => {
		if (value === null || value === undefined) {
			return null;
		}
		const text = String(value).trim();
		return /^\d+$/.test(text) ? text.length : null;
	};

	if (rule.bin_type === 'single') {
		return digitsOf(rule.bin_value) ?? rule.bin_length ?? null;
	}

	if (rule.bin_type === 'range') {
		const from = digitsOf(rule.bin_from);
		const to = digitsOf(rule.bin_to);
		if (from !== null || to !== null) {
			return Math.max(from ?? 0, to ?? 0);
		}
	}

	return rule.bin_length ?? null;
}

/**
 * BIN prefix of a given digit length, as an integer.
 *
 * @param {number} length - Prefix length in digits.
 * @param {string|null} digits - Full digits-only card number, when available.
 * @param {number} bin6 - Pre-computed 6-digit prefix.
 * @param {number|null} bin8 - Pre-computed 8-digit prefix (null if card too short).
 * @returns {number|null} The prefix, or null when the card is too short to expose it.
 */
function prefixForLength(length, digits, bin6, bin8) {
	if (typeof digits === 'string' && digits.length >= length) {
		return Number.parseInt(digits.substring(0, length), 10);
	}
	if (length === 8) {
		return bin8;
	}
	if (length === 6) {
		return bin6;
	}
	return null;
}

/**
 * Length of a longer-prefix level that already enumerates ALLOW rules inside the
 * card's shorter prefix, or null when none does.
 *
 * This is what stops a broad 6-digit ALLOW from re-admitting a BIN that a more
 * specific 8-digit ALLOW list deliberately left out. Given `999888` allowed and
 * `99988810-99988820` allowed, the 8-digit entry enumerates exactly which BINs
 * under `999888` are payable, so `99988821` must NOT fall back to the 6-digit
 * ALLOW — it is outside the enumeration and is blocked.
 *
 * Only ALLOW ("active") rules enumerate. A merchant whose 8-digit rules are all
 * BLOCK entries is expressing "allow the whole 6-digit prefix except these", so
 * the 6-digit ALLOW must still govern the BINs that were not explicitly blocked.
 *
 * @param {Map<number, object[]>} byLength - Rules bucketed by effective prefix length.
 * @param {number[]} lengths - Bucket lengths, longest first.
 * @param {number} shorterLength - Level about to be consulted as a fallback.
 * @param {number} shortPrefix - The card's BIN prefix at `shorterLength`.
 * @returns {number|null} The enumerating length, or null.
 */
function findEnumeratedAllowLength(byLength, lengths, shorterLength, shortPrefix) {
	for (const length of lengths) {
		if (length <= shorterLength) {
			continue;
		}

		// Numeric span the card's shorter prefix covers at this longer length,
		// e.g. prefix 999888 at length 8 spans 99988800-99988899.
		const factor = 10 ** (length - shorterLength);
		const low = shortPrefix * factor;
		const high = low + factor - 1;

		for (const rule of byLength.get(length)) {
			if (rule.status !== 'active') {
				continue;
			}
			if (rule.bin_type === 'single' && rule.bin_value >= low && rule.bin_value <= high) {
				return length;
			}
			if (
				rule.bin_type === 'range' &&
				rule.bin_from !== null &&
				rule.bin_from !== undefined &&
				rule.bin_to !== null &&
				rule.bin_to !== undefined &&
				rule.bin_from <= high &&
				rule.bin_to >= low
			) {
				return length;
			}
		}
	}

	return null;
}

/**
 * Evaluate rules using longest prefix match: the longest configured prefix that
 * the card is long enough to expose wins (8-digit rules before 6-digit ones).
 *
 * @param {number} bin6 - 6-digit BIN as integer
 * @param {number|null} bin8 - 8-digit BIN as integer (null if card number < 8 digits)
 * @param {Array} rules - Array of merchantBinConfig documents
 * @param {object} options - Options with allowedTypes
 * @param {string|null} [digits] - Full digits-only card number, for lengths other than 6/8
 * @returns {{ matched: boolean, result?: { status: boolean, message: string, rule?: object, bin_length?: number } }}
 */
function evaluateWithLongestPrefix(bin6, bin8, rules, options = {}, digits = null) {
	if (!rules || rules.length === 0) {
		return { matched: false };
	}

	// Bucket rules by the length they actually apply to (derived from their BIN
	// values, not the unreliable declared bin_length — see getEffectiveBinLength).
	const byLength = new Map();
	for (const rule of rules) {
		const length = getEffectiveBinLength(rule);
		if (!length) {
			continue;
		}
		if (!byLength.has(length)) {
			byLength.set(length, []);
		}
		byLength.get(length).push(rule);
	}

	// Longest prefix first: an 8-digit rule outranks a 6-digit one.
	const lengths = [...byLength.keys()].sort((a, b) => b - a);

	for (const length of lengths) {
		const prefix = prefixForLength(length, digits, bin6, bin8);
		// Card is too short to be judged at this length — skip to the next one.
		if (prefix === null || Number.isNaN(prefix)) {
			continue;
		}

		// Falling back to a shorter, broader level is only legitimate while no longer
		// level has already enumerated which BINs under this prefix are allowed.
		if (options.closedByDefault) {
			const enumeratedAt = findEnumeratedAllowLength(byLength, lengths, length, prefix);
			if (enumeratedAt !== null) {
				return {
					matched: true,
					result: {
						status: false,
						message: 'Please use an Emirates NBD card.',
						bin_length: enumeratedAt,
					},
				};
			}
		}

		const result = evaluateRules(prefix, byLength.get(length), options);
		if (result.matched) {
			result.result.bin_length = length;
			return result;
		}
	}

	return { matched: false };
}

/**
 * Evaluate a set of rules against a BIN value (all rules at same digit-length).
 *
 * @param {number} bin - BIN as integer (6 or 8 digits depending on the rule set)
 * @param {Array} rules - Array of merchantBinConfig documents (all same bin_length)
 * @param {object} options - Options with allowedTypes
 * @returns {{ matched: boolean, result?: { status: boolean, message: string, rule?: object } }}
 */
function evaluateRules(bin, rules, options = {}) {
	if (!rules || rules.length === 0) {
		return { matched: false };
	}

	// Priority 1: Check single BIN exact matches
	const singleMatches = rules.filter((r) => r.bin_type === 'single' && r.bin_value === bin);

	if (singleMatches.length > 0) {
		// If any single match is "blocked", block wins
		const blockedRule = singleMatches.find((r) => r.status === 'blocked');
		if (blockedRule) {
			return {
				matched: true,
				result: {
					status: false,
					// ENBD (closedByDefault) tells the customer to use an ENBD card; other callers keep the generic message
					message: options.closedByDefault ? 'Please use an Emirates NBD card.' : 'Invalid Card BIN',
					rule: sanitizeRule(blockedRule),
				},
			};
		}

		// All single matches are "active" → check type compatibility
		const activeRule = singleMatches.find((r) => r.status === 'active');
		if (activeRule) {
			const typeCheck = validateCardType(activeRule, options);
			if (!typeCheck.status) {
				return { matched: true, result: typeCheck };
			}
			return {
				matched: true,
				result: { status: true, message: 'BIN allowed for merchant', rule: sanitizeRule(activeRule) },
			};
		}
	}

	// Priority 2: Check range matches
	const rangeMatches = rules.filter(
		(r) => r.bin_type === 'range' && r.bin_from !== null && r.bin_to !== null && bin >= r.bin_from && bin <= r.bin_to
	);

	if (rangeMatches.length > 0) {
		// Sort by span (narrower range = higher priority), then blocked wins ties
		rangeMatches.sort((a, b) => {
			const spanA = a.bin_to - a.bin_from;
			const spanB = b.bin_to - b.bin_from;
			if (spanA !== spanB) return spanA - spanB; // narrower first
			// Same span: blocked wins
			if (a.status === 'blocked' && b.status !== 'blocked') return -1;
			if (b.status === 'blocked' && a.status !== 'blocked') return 1;
			return 0;
		});

		const winningRule = rangeMatches[0];

		if (winningRule.status === 'blocked') {
			return {
				matched: true,
				result: {
					status: false,
					message: options.closedByDefault ? 'Please use an Emirates NBD card.' : 'Invalid Card BIN',
					rule: sanitizeRule(winningRule),
				},
			};
		}

		if (winningRule.status === 'active') {
			const typeCheck = validateCardType(winningRule, options);
			if (!typeCheck.status) {
				return { matched: true, result: typeCheck };
			}
			return {
				matched: true,
				result: { status: true, message: 'BIN allowed for merchant (range match)', rule: sanitizeRule(winningRule) },
			};
		}
	}

	return { matched: false };
}

/**
 * Validate card type compatibility if allowedTypes are specified.
 *
 * @param {object} rule - The matched rule document
 * @param {object} options - Options containing allowedTypes
 * @returns {{ status: boolean, message: string }}
 */
function validateCardType(rule, options) {
	if (!options.allowedTypes || !rule.card_type) {
		return { status: true, message: 'Type check passed (no constraint)' };
	}

	const allowedTypes = Array.isArray(options.allowedTypes) ? options.allowedTypes : [options.allowedTypes];

	if (!allowedTypes.includes(rule.card_type)) {
		return {
			status: false,
			// ENBD (closedByDefault) gets a tab-specific hint; other callers keep the generic message
			message: options.closedByDefault
				? 'Plus Points unavailable for this card. Please select another payment option.'
				: 'Invalid Card BIN',
		};
	}

	return { status: true, message: 'Type check passed' };
}

/**
 * Strip internal fields from rule before returning to caller.
 */
function sanitizeRule(rule) {
	return {
		bin_type: rule.bin_type,
		bin_length: rule.bin_length || 6,
		bin_value: rule.bin_value || null,
		bin_from: rule.bin_from || null,
		bin_to: rule.bin_to || null,
		status: rule.status,
		card_type: rule.card_type || null,
		brand: rule.brand || null,
		scheme: rule.scheme || null,
		bank: rule.bank || null,
		description: rule.description || null,
	};
}

module.exports = { evaluateBin, evaluateWithLongestPrefix, evaluateRules, validateCardType };
