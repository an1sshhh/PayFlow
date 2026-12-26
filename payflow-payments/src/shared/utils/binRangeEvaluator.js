/**
 * BIN Range Evaluator — shared allow/block decision for the LEGACY BIN range shape.
 *
 * This is the single implementation used by every legacy `restrictbinrange`
 * consumer (merchant `monitoring.restrictbinrange` and the global
 * `restrictbinrange` collection). It exists because the same range-matching
 * logic had been copy-pasted into five places, each with slightly different
 * (and mostly broken) behaviour:
 *
 *   - `status` was compared with `=== false` / `=== true` only, so an entry
 *     with a missing or string-valued status matched NEITHER branch and the
 *     rule silently did nothing — the reported "range is not working" bug.
 *   - Entries were bucketed into "8-digit" and "everything else", and the
 *     "everything else" bucket was always compared against a 6-digit prefix.
 *     A 7-digit range could therefore never match at all.
 *   - Comparison was lexicographic on strings, which is only equivalent to a
 *     numeric compare when the prefix and the bounds have identical lengths.
 *   - First-match-wins with no specificity ranking, so whether a specific
 *     allow-exception beat an overlapping wide block range depended purely on
 *     array order in the config document.
 *   - The global collection was only ever matched on a 6-digit prefix, so
 *     8-digit global ranges never blocked anything.
 *
 * Decision policy (identical to `binEvaluator.js`, which serves the new
 * `merchantBinConfig` collection — the two paths must not disagree):
 *
 *   Most specific matching rule wins.
 *     1. Longer BIN prefix beats shorter   (an 8-digit rule outranks a 6-digit rule)
 *     2. Same length: exact single BIN (from === to) beats a spanning range
 *     3. Same length + both spans: narrower span wins
 *     4. Fully equal specificity: "blocked" beats "allowed"
 *
 * This ordering is what makes exception carve-outs expressible. Given
 * `99988833` allowed, `99988835` allowed and `99988830-99988840` blocked, the
 * two singles win over the wide blocked range, so those two BINs pass and the
 * rest of the range is blocked. "Block always wins" cannot express that, which
 * is why block-wins is only the tie-breaker and never the primary rule.
 *
 * Status semantics
 * ----------------
 * `restrictbinrange` is a restriction list, and every sibling list under
 * `merchant.monitoring` (`restrictcard`, `restrictusercountry`, `restrictemail`,
 * ...) treats mere presence in the list as "blocked". The global
 * `restrictbinrange` collection has no `status` field in its schema at all, so
 * its entries can only be blocks. Therefore:
 *
 *   - explicitly falsey status ("false", 0, "blocked", ...)  → BLOCKED
 *   - explicitly truthy status ("true", 1, "active", ...)    → ALLOWED (exception)
 *   - "inactive" / "disabled" / "paused"                     → IGNORED (rule is off)
 *   - missing / null / unrecognised                          → BLOCKED
 *
 * The admin UI exposes three states per rule — ALLOW, BLOCK and INACTIVE — so
 * "inactive" must drop out of evaluation entirely rather than count as a block.
 * Treating it as a block turned every disabled rule into a live one: a disabled
 * 6-digit range such as 999888-999898 silently blocked its whole prefix
 * whenever the typed card was too short for a more specific 8-digit rule to be
 * evaluated. This mirrors `merchantBinConfig`, whose queries already exclude
 * `status: 'inactive'` (see binEvaluator.js).
 *
 * The explicit-boolean readings are unchanged from the original behaviour. Only
 * the missing/unrecognised case changes, from "silently ignore the rule" to
 * "treat it as the block it was written to be".
 */

// Recognised spellings for an explicit "this range is allowed" exception.
const ALLOWED_STATUS_TOKENS = new Set(['true', '1', 'active', 'allow', 'allowed', 'y', 'yes']);

// Recognised spellings for an explicit block. Listed for documentation and for
// distinguishing a deliberate block from an unparseable value; both block.
const BLOCKED_STATUS_TOKENS = new Set(['false', '0', 'blocked', 'block', 'deny', 'denied', 'n', 'no']);

// Rule is switched off and takes no part in the decision.
const IGNORED_STATUS_TOKENS = new Set(['inactive', 'disabled', 'paused', 'off']);

/**
 * Normalise a legacy `status` field into an explicit decision.
 *
 * @param {*} status - Raw status from the config entry (boolean, string, number, or absent).
 * @returns {'allowed'|'blocked'|'ignored'}
 */
function normaliseRangeStatus(status) {
	if (status === null || status === undefined || status === '') {
		return 'blocked';
	}

	const token = String(status).trim().toLowerCase();

	if (IGNORED_STATUS_TOKENS.has(token)) {
		return 'ignored';
	}

	if (ALLOWED_STATUS_TOKENS.has(token)) {
		return 'allowed';
	}

	if (BLOCKED_STATUS_TOKENS.has(token)) {
		return 'blocked';
	}

	// Unrecognised value — fail closed, since this is a restriction list.
	return 'blocked';
}

/**
 * Parse a bound into { digits, text }, or null when it is not a digit string.
 *
 * The original digit text is kept rather than only a Number, because padding to
 * a common length must not lose leading zeros (e.g. "041111").
 *
 * @param {*} bound - Raw `from` or `to` value (Number or String).
 * @returns {{ digits: number, text: string }|null}
 */
function parseBound(bound) {
	if (bound === null || bound === undefined) {
		return null;
	}

	const text = String(bound).trim();
	if (!/^\d+$/.test(text)) {
		return null;
	}

	return { digits: text.length, text };
}

/**
 * Build a normalised rule from an explicit prefix length and numeric bounds.
 *
 * @param {number} length - BIN prefix digit length this rule applies to.
 * @param {number} lower - Lower bound (inclusive).
 * @param {number} upper - Upper bound (inclusive).
 * @param {object} entry - Original config entry.
 * @returns {object}
 */
function buildRule(length, lower, upper, entry) {
	const from = Math.min(lower, upper);
	const to = Math.max(lower, upper);

	return {
		length,
		from,
		to,
		isSingle: from === to,
		span: to - from,
		decision: normaliseRangeStatus(entry.status),
		entry,
	};
}

/**
 * Normalise one config entry into a comparable rule, or null if unusable.
 *
 * Bounds of differing digit length are reconciled with prefix semantics: a
 * shorter bound denotes the whole block of BINs beneath it, so `from` is
 * zero-extended to the lowest BIN in its block and `to` is nine-extended to the
 * highest. from=99988830 / to=9998884 therefore becomes 99988830-99988849
 * rather than being discarded, which matters because silently dropping a
 * malformed *block* rule fails open. Inverted bounds are swapped.
 *
 * @param {object} entry - Raw restrictbinrange entry.
 * @returns {{ length: number, from: number, to: number, isSingle: boolean, span: number,
 *            decision: 'allowed'|'blocked', entry: object }|null}
 */
function normaliseRangeEntry(entry) {
	if (!entry || typeof entry !== 'object') {
		return null;
	}

	const fromBound = parseBound(entry.from);
	if (!fromBound) {
		return null;
	}

	const toBound = parseBound(entry.to);

	// Missing or unparseable `to` degrades to an exact single-BIN rule on `from`.
	if (!toBound) {
		const value = Number.parseInt(fromBound.text, 10);
		return buildRule(fromBound.digits, value, value, entry);
	}

	const length = Math.max(fromBound.digits, toBound.digits);
	const from = Number.parseInt(fromBound.text.padEnd(length, '0'), 10);
	const to = Number.parseInt(toBound.text.padEnd(length, '9'), 10);

	return buildRule(length, from, to, entry);
}

/**
 * Order matching rules so that the most specific one ends up first.
 *
 * @param {object} a - Normalised rule.
 * @param {object} b - Normalised rule.
 * @returns {number}
 */
function compareBySpecificity(a, b) {
	// 1. Longer BIN prefix is more specific
	if (a.length !== b.length) {
		return b.length - a.length;
	}

	// 2. Exact single BIN beats a spanning range
	if (a.isSingle !== b.isSingle) {
		return a.isSingle ? -1 : 1;
	}

	// 3. Narrower span is more specific
	if (a.span !== b.span) {
		return a.span - b.span;
	}

	// 4. Equal specificity — a block outranks an allow
	if (a.decision !== b.decision) {
		return a.decision === 'blocked' ? -1 : 1;
	}

	return 0;
}

/**
 * Evaluate a card number against a legacy `restrictbinrange` array.
 *
 * @param {string|number|null|undefined} cardNumber - Raw card number (spaces/dashes tolerated).
 * @param {Array<object>|null|undefined} ranges - restrictbinrange entries.
 * @returns {{ matched: boolean, blocked: boolean, bin_length: number|null, rule: object|null }}
 *          `matched` is false when no rule applies, in which case `blocked` is false
 *          (open by default — mirrors the previous fail-open behaviour).
 */
function evaluateBinRanges(cardNumber, ranges) {
	if (cardNumber === null || cardNumber === undefined || !Array.isArray(ranges) || ranges.length === 0) {
		return { matched: false, blocked: false, explicitlyAllowed: false, bin_length: null, rule: null };
	}

	const digits = String(cardNumber).replace(/\D/g, '');
	if (digits.length < 6) {
		return { matched: false, blocked: false, explicitlyAllowed: false, bin_length: null, rule: null };
	}

	const matches = [];

	for (const entry of ranges) {
		const rule = normaliseRangeEntry(entry);
		if (!rule) {
			continue;
		}

		// Rule is switched off (INACTIVE in the admin UI) — it must not influence
		// the decision in either direction.
		if (rule.decision === 'ignored') {
			continue;
		}

		// A rule can only be evaluated when the card is long enough to expose
		// that many BIN digits. A 6-digit card cannot be judged by an 8-digit rule.
		if (rule.length > digits.length) {
			continue;
		}

		const prefix = Number.parseInt(digits.substring(0, rule.length), 10);
		if (prefix >= rule.from && prefix <= rule.to) {
			matches.push(rule);
		}
	}

	if (matches.length === 0) {
		return { matched: false, blocked: false, explicitlyAllowed: false, bin_length: null, rule: null };
	}

	matches.sort(compareBySpecificity);
	const winner = matches[0];

	return {
		matched: true,
		blocked: winner.decision === 'blocked',
		// True when a rule matched AND that rule explicitly allows the BIN. Callers
		// that are closed by default (/payment/validate-bin) use this to treat the BIN
		// as authorised, since an "ALLOW" range would otherwise be inert — it can
		// only ever fail to block, never grant.
		explicitlyAllowed: winner.decision === 'allowed',
		bin_length: winner.length,
		rule: {
			from: winner.from,
			to: winner.to,
			bin_length: winner.length,
			bin_type: winner.isSingle ? 'single' : 'range',
			status: winner.decision,
			// Metadata carried on the config entry, used for type compatibility when
			// the rule is what authorises the card.
			card_type: winner.entry.cardType ?? winner.entry.card_type ?? null,
			scheme: winner.entry.scheme ?? null,
			type: winner.entry.type ?? null,
			description: winner.entry.description ?? null,
		},
	};
}

/**
 * Convenience wrapper returning the `{ status, message }` envelope used by the
 * restriction validators in `modules/payment/util.js`.
 *
 * @param {string|number|null|undefined} cardNumber - Raw card number.
 * @param {Array<object>|null|undefined} ranges - restrictbinrange entries.
 * @param {string} blockedMessage - Message to return when the BIN is blocked.
 * @returns {{ status: boolean, message?: string, rule?: object }}
 */
function checkBinRangeRestriction(cardNumber, ranges, blockedMessage) {
	const result = evaluateBinRanges(cardNumber, ranges);

	if (result.matched && result.blocked) {
		return { status: false, message: blockedMessage, matched: true, explicitlyAllowed: false, rule: result.rule };
	}

	return {
		status: true,
		matched: result.matched,
		explicitlyAllowed: Boolean(result.explicitlyAllowed),
		rule: result.rule,
	};
}

module.exports = {
	evaluateBinRanges,
	checkBinRangeRestriction,
	normaliseRangeStatus,
	normaliseRangeEntry,
	compareBySpecificity,
};
