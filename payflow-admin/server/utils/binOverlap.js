const MerchantBinConfig = require('../models/merchant_bin_config');
const Merchant = require('../models/merchant');

/**
 * BIN overlap validation for the merchantBinConfig (dual-write) flow.
 *
 * Rule: no BIN number may be configured twice for the same merchant, whether it
 * was entered as a single BIN or as part of a range. A new rule is rejected when
 * any BIN it covers is already covered by an existing rule.
 *
 * Example: with 100000-200000 already configured, adding the single BIN 150000
 * is rejected (and vice-versa — adding the range 100000-200000 when 150000
 * already exists as a single entry is rejected too).
 *
 * This rule applies ONLY to merchants with use_new_bin_config enabled. Merchants
 * still on the legacy flow keep their previous behaviour, where only an exact
 * duplicate BIN 'from' value was rejected.
 */

// Message shown when the new BIN collides with an existing *range* rule.
const BIN_OVERLAP_RANGE_MESSAGE =
    'BIN already exists. Please enter a BIN that is not already configured in an existing BIN Range.';

// Message shown when the new BIN collides with an existing *single* BIN rule.
const BIN_OVERLAP_SINGLE_MESSAGE =
    'BIN already exists. Please enter a BIN that is not already configured in the System.';

/**
 * Message for a conflicting merchantBinConfig document, chosen by the type of
 * the rule that is already in the system.
 */
function overlapMessageFor(conflict) {
    return conflict?.bin_type === 'range'
        ? BIN_OVERLAP_RANGE_MESSAGE
        : BIN_OVERLAP_SINGLE_MESSAGE;
}

/** Normalise a merchantBinConfig document to its numeric [from, to] span. */
function spanOf(doc) {
    if (doc.bin_type === 'single') {
        return [Number(doc.bin_value), Number(doc.bin_value)];
    }
    return [Number(doc.bin_from), Number(doc.bin_to)];
}

// BINs are 6 to 12 digits. They never start with 0, so a stored number has as
// many digits as the BIN it holds.
const MIN_BIN_LENGTH = 6;
const MAX_BIN_LENGTH = 12;

/** Number of digits in a BIN stored as a number. */
function binLength(value) {
    return String(Math.trunc(Number(value))).length;
}

/**
 * The 12-digit card prefixes a BIN span covers.
 *
 * BINs of different lengths cannot be compared as plain numbers: the 6-digit
 * range 411111-411119 covers the 12-digit BIN 411111000000, yet the numbers do
 * not overlap. Padding 'from' with zeros and 'to' with nines up to 12 digits puts
 * every span in the same space, so a plain numeric comparison works again.
 */
function toPrefixSpan(from, to) {
    const fromScale = 10 ** Math.max(0, MAX_BIN_LENGTH - binLength(from));
    const toScale = 10 ** Math.max(0, MAX_BIN_LENGTH - binLength(to));
    return [from * fromScale, to * toScale + (toScale - 1)];
}

/**
 * Inclusive overlap between two BIN spans, whatever their lengths: true when
 * any card number would match both.
 */
function spansOverlap(aFrom, aTo, bFrom, bTo) {
    const [aStart, aEnd] = toPrefixSpan(aFrom, aTo);
    const [bStart, bEnd] = toPrefixSpan(bFrom, bTo);
    return aStart <= bEnd && aEnd >= bStart;
}

/**
 * Query clauses matching the stored rules that may overlap [from, to], one pair
 * per BIN length, so the lookup stays on the indexes instead of loading every
 * rule. A stored BIN of a given length is compared with the new span cut to
 * that many digits.
 */
function overlapCandidateClauses(from, to) {
    const [prefixFrom, prefixTo] = toPrefixSpan(from, to);
    const clauses = [];

    for (let length = MIN_BIN_LENGTH; length <= MAX_BIN_LENGTH; length++) {
        const scale = 10 ** (MAX_BIN_LENGTH - length);
        const low = Math.floor(prefixFrom / scale);
        const high = Math.floor(prefixTo / scale);
        const smallest = 10 ** (length - 1);
        const largest = 10 ** length - 1;

        if (Math.max(low, smallest) > Math.min(high, largest)) {
            continue;
        }

        clauses.push(
            {
                bin_type: 'single',
                bin_value: { $gte: Math.max(low, smallest), $lte: Math.min(high, largest) },
            },
            {
                bin_type: 'range',
                bin_from: { $gte: smallest, $lte: Math.min(high, largest) },
                bin_to: { $gte: low },
            }
        );
    }

    return clauses;
}

/**
 * Find the first existing rule whose BIN span overlaps [binFrom, binTo].
 *
 * @param {Object}   options
 * @param {*}        options.merchantId   Merchant the rule belongs to (ignored when isGlobal).
 * @param {number}   options.binFrom      Start of the span being saved.
 * @param {number}   options.binTo        End of the span being saved (=== binFrom for a single BIN).
 * @param {boolean}  [options.isGlobal]   Check against global rules instead of a merchant's.
 * @param {*}        [options.excludeId]  merchantBinConfig _id to ignore (the row being edited).
 * @param {Array<{from:*, to:*}>} [options.excludeSpans]
 *        Spans to ignore because this same request is replacing them (edit flow).
 * @returns {Promise<Object|null>} The conflicting document, or null when the span is free.
 */
async function findBinOverlap({ merchantId, binFrom, binTo, isGlobal = false, excludeId = null, excludeSpans = [] }) {
    const from = Number(binFrom);
    const to = Number(binTo);

    if (!Number.isFinite(from) || !Number.isFinite(to)) {
        return null;
    }

    const scope = isGlobal ? { is_global: true } : { merchant_id: merchantId };

    // The query narrows the load to likely candidates of every BIN length; the
    // loop below makes the final, length-aware overlap decision.
    const clauses = overlapCandidateClauses(from, to);
    if (clauses.length === 0) {
        return null;
    }

    const candidates = await MerchantBinConfig.find({
        ...scope,
        $or: clauses,
    }).lean();

    const normalisedExclusions = excludeSpans
        .map((span) => [Number(span.from), Number(span.to)])
        .filter(([spanFrom, spanTo]) => Number.isFinite(spanFrom) && Number.isFinite(spanTo));

    for (const candidate of candidates) {
        if (excludeId && String(candidate._id) === String(excludeId)) {
            continue;
        }

        const [candidateFrom, candidateTo] = spanOf(candidate);
        if (!Number.isFinite(candidateFrom) || !Number.isFinite(candidateTo)) {
            continue;
        }

        // Skip rows this request is itself replacing, so editing a rule in place
        // does not collide with its own previous span.
        const isBeingReplaced = normalisedExclusions.some(
            ([spanFrom, spanTo]) => spanFrom === candidateFrom && spanTo === candidateTo
        );
        if (isBeingReplaced) {
            continue;
        }

        if (spansOverlap(from, to, candidateFrom, candidateTo)) {
            return candidate;
        }
    }

    return null;
}

/**
 * Whether the stricter BIN overlap rule applies to this merchant.
 * Only merchants on the new BIN config flow are subject to it.
 *
 * @param {*} merchantId
 * @returns {Promise<boolean>}
 */
async function isNewBinConfigEnabled(merchantId) {
    if (!merchantId) {
        return false;
    }
    const merchant = await Merchant.findById(merchantId, { use_new_bin_config: 1 }).lean();
    return merchant?.use_new_bin_config === true;
}

module.exports = {
    isNewBinConfigEnabled,
    BIN_OVERLAP_RANGE_MESSAGE,
    BIN_OVERLAP_SINGLE_MESSAGE,
    overlapMessageFor,
    findBinOverlap,
    spansOverlap,
};
