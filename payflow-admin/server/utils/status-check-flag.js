/**
 * merchants.skip_status_check_rate_limit - internal, temporary switch read by the status API
 * (POST /api/intent/check/status). While it is a stored boolean true, that merchant's
 * transactions are not rejected once they pass STATUS_CHECK_LIMIT.
 *
 * Only the dedicated endpoint (PUT /merchant/skip-status-check-rate-limit/byid/:id) may change
 * it. It is gated by the Edit permission on Merchant List and leaves an audit entry. Every other
 * write path (the BASIC tab's whole-merchant save, /base/create, /base/update) carries a copy of
 * the merchant loaded earlier, so letting them write it would let a stale page switch the limit
 * back off or, worse, back on. They keep what is stored (see the hooks in models/merchant.js).
 */

const FIELD = 'skip_status_check_rate_limit';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * Removes the flag from a mongoose update object, in place, wherever it can sit. Aggregation
 * pipeline updates (arrays) are left alone: nothing in the panel writes merchants that way.
 */
function stripFlagFromUpdate(update) {
    if (!isObject(update)) return update;
    delete update[FIELD];
    for (const operator of ['$set', '$setOnInsert', '$unset']) {
        if (isObject(update[operator])) delete update[operator][FIELD];
    }
    return update;
}

module.exports = { FIELD, stripFlagFromUpdate };
