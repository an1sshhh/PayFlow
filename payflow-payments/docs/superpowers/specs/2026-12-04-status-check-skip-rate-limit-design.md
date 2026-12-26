# Status-check rate limit: per-merchant skip flag (design)

Date: 2026-12-04 · Branch: `feature/status-check-skip-rate-limit` · Size: small change

## Intent and why
`POST /api/intent/check/status` allows `STATUS_CHECK_LIMIT` calls per transaction
(`orders.status_check_count`). A merchant used up the allowance on their
transactions, asked us to explain, and now we cannot run the check either. We need
a way to switch the limit off for one merchant, temporarily, until we switch it back.

## Goals
- A boolean on the merchant, `skip_status_check_rate_limit`. When `true`, the
  per-transaction limit is not enforced for that merchant's status checks.
- Takes effect on the next call (the status route reads the merchant from the DB on
  every call, so no cache to clear).
- Existing merchants are unaffected: field absent means the limit applies.

## Non-goals
- No header or body flag (rejected: anyone can send one).
- No admin-panel UI in this repo. The admin panel is built later and writes the
  field to the shared `merchants` collection. For now the value comes from the
  merchant table directly.
- No change to `STATUS_CHECK_LIMIT`, its default, or other routes.
- No expiry date on the flag (it stays on until someone switches it off).

## Anti-goals
- The limit must never turn off for a merchant that has not been switched on
  (no `|| false` / "missing means off" mistakes; only a strict `true` skips).
- The skip must not change status-check results, masking, or any other behaviour.

## Constraints
- Live payment system: no change to auth, validation, or rate limiting of other
  routes. A logging fault must never throw into the request.
- CommonJS, tabs, single quotes, Winston/`enrichLogWithOrder` for logging (no `console.log`).

## Approaches considered
1. **Skip flag on the merchant, default off (chosen).** Same shape as
   `mask_status_response`. Absent = limit applies, no migration, exceptions are one
   query (`{ skip_status_check_rate_limit: true }`).
2. Switch "rate limit enabled", default on. Same effect, but every existing
   document lacks the field and `.lean()` skips schema defaults, so code must treat
   "missing" as ON; the repo's usual `value || false` pattern would silently turn the
   limit off for everyone. Rejected.
3. Header or body flag. Spoofable by any merchant. Rejected.

## Design (calls the user approved; items marked "my call" are mine)
- `src/database/models/merchant.js`: add `skip_status_check_rate_limit: { type: Boolean, default: false }`.
- `src/middleware/intent.js` `simpleValidateMerchant`: add the field to the
  projection and set `req.body.merchant.skip_status_check_rate_limit` to
  `checkmerchant.skip_status_check_rate_limit === true`. (`validateMerchantWithCache`
  is not on this route; left alone.)
- `src/modules/order/controller.js` `statusCheck`: pass
  `skipRateLimit: req.body.merchant?.skip_status_check_rate_limit === true` to `checkPaymentStatus`.
- `src/modules/order/service.js` `checkPaymentStatus`: the counter still increments
  on every call (my call: keeps usage data, and when the flag is switched off,
  transactions already over the limit are limited again). The "limit reached" return
  is skipped when `skipRateLimit` is true and the count is over the limit.
- Logging (my call): when the skip actually lets a call through that would have been
  blocked, record it through the existing journey/Kibana logging so ops can see the
  bypass was used. Never log credentials.
- Tests: Jest, covering flag on over the limit (passes), flag on under the limit
  (unchanged), flag off over the limit (still blocked), flag absent or non-boolean
  (still blocked), counter still increments.
- Hand-over: short admin-panel brief for the later switch (field name, collection,
  default, effect), in the style of the earlier briefs.

## Left to the builder
- Exact log wording and where in the journey it is recorded.
- Whether the new field also needs adding to any merchant projection or fixture that
  tests build by hand.
