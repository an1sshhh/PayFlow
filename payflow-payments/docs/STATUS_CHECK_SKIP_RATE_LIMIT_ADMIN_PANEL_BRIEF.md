**Vernost Tech Ventures Pvt. Ltd. — Internal / Confidential**

# Admin panel brief: skip the status-check rate limit (per merchant)

Ref: VTL-ENG-STATUSRL-2026-001 (department code and sequence assumed) · Date: 2026-12-04 · Audience: whoever builds the switch in the admin panel

## What it does

The status API (`POST /api/intent/check/status`) lets each transaction be checked `STATUS_CHECK_LIMIT` times. After that it rejects the call with "Status check limit has been reached for this transaction". This flag lets us switch that limit off for one merchant, temporarily, so we can check their transactions ourselves when they have used up the allowance.

## What the admin panel needs to do

Add one switch to the **merchant details** tab.

| Item | Value |
|---|---|
| Collection | `merchants` (shared MongoDB) |
| Field | `skip_status_check_rate_limit` |
| Type | Boolean |
| Default | `false`. A merchant document without the field is treated as `false` |
| Suggested label | Skip status check rate limit |
| Write | exactly `true` or `false` as a Boolean |

Write a real Boolean. The status API skips the limit only for a stored `true`. A string such as `"true"`, a number or `null` leaves the limit on.

## How it behaves

- **Takes effect on the merchant's next status call.** The status route reads the merchant from the database on every call: no restart and no cache to clear.
- **Applies to all of that merchant's transactions** while it is `true`. It is not per transaction.
- **The counter keeps counting.** `orders.status_check_count` still goes up on every call while the flag is on. When the flag is switched off, transactions already over the limit are limited again straight away.
- **Nothing changes for the merchant.** The response, masking and every other behaviour are the same.

## Visibility

- A call that got past the limit only because of the flag adds `statusCheckRateLimitSkipped: true` and `statusCheckCount` to `extraData` on the Kibana request line for that call.
- Calls within the limit are not marked.

## Operating notes

- The flag is **temporary**. To see who has it on right now, run `db.merchants.find({ skip_status_check_rate_limit: true }, { mid: 1, name: 1 })`. Consider showing the same list in the panel so a switch left on is easy to spot.
- **Internal only.** Do not add the field to merchant-facing screens, `/docs`, API responses or exports.
- No change is needed in this service when the panel ships: it already reads the field.
