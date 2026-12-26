# Plan: apply the merchant acquirer sessionTimeout

Status: approved by the user on 2026-12-19: option B (both expire), no countdown on the checkout page.

## Today

- `PUT /core/merchants/:id/acquirers` stores `sessionTimeout` on each acquirer entry: whole
  minutes, 0 to 1440, where 0 means "PayFlow default". Nothing reads it.
- Two global 15-minute limits apply to every merchant:
  - **Checkout link:** the hosted checkout link expires `CHECKOUT_TOKEN_TTL_SEC` (900 s) after it
    is issued (`checkout/token.js`).
  - **PENDING payment:** a payment still PENDING `PAYMENT_PENDING_MAX_AGE_MS` (15 min) after
    `createdAt` is expired by the poll job or the sweep (`asyncResolution.js`). The limit is
    doubled while the gateway reports the customer is still paying (OTP or UPI step). Before
    failing, the payment is voided at the gateway, and an authorization the gateway holds is
    applied instead (the customer paid).

## What the reference (PayFlow) does

- The acquirer credential's `session_timeout` (minutes) drives a countdown on the hosted checkout
  page. When the countdown ends, the page ends the session.
- A separate merchant-level `session_timeout` (default 15) is checked on the server at capture,
  from `order.createdAt`. A late capture is refused with `SESSION_TIMEOUT`.
- PayFlow has only the per-acquirer value, so this plan uses only that.

## Proposal (recommended: option B)

For each payment, store the timeout of the merchant's acquirer entry that the payment was routed
to. Store it once, when the payment is created, so a later edit does not change payments already
in flight. 0 means today's defaults.

- **A. Link only:** the checkout link expires after the entry's timeout, and PENDING expiry stays
  global. If the timeout is longer than 15 minutes, the payment can be failed while the customer
  is still on a valid page, so this option needs a rule that PENDING expiry is at least the link
  expiry.
- **B. Both (recommended):** the entry's timeout sets both the checkout link expiry and the
  PENDING max age. The "still paying = x2" rule and void-before-fail stay as they are.
- **C. PENDING only:** the link stays global.

Build for B:

- `payment.sessionTimeoutSec` (snapshot) and `payment.pendingExpiresAt`.
- `checkoutRedirect` takes the payment's `pendingExpiresAt` when it has a `sessionTimeoutSec`; the
  RESULT link keeps `CHECKOUT_TOKEN_TTL_SEC`.
- `resolvePendingPayment` uses the payment's max age. The sweep selects on `pendingExpiresAt`
  instead of the global `updatedAt` cutoff, with an index on `{ status, pendingExpiresAt }`.
  Older PENDING payments without `pendingExpiresAt` are not backfilled: they keep the former
  `updatedAt` sweep rule until they resolve.
- The poll job's `maxAttempts` is computed from the payment's max age.
- The failure message and the `PENDING_EXPIRED` event state the timeout used.
- Panel: the Acquirers tab hint reads "minutes, 0 = PayFlow default (15)".
- Tests: link expiry per entry, 0 = default, snapshot not changed by an edit, expiry at a short
  and a long timeout, sweep selection, and the still-paying x2 rule.
- Docs: CONTRACT.md (payment fields, link expiry), FRONTEND.md (Acquirers tab), OpenAPI
  (`merchantAcquirers.yaml`, payment schema).

## Decisions (user, 2026-12-19)

1. What expires: **B, both**. The checkout link and the PENDING payment expire together.
2. Countdown on the hosted checkout page: **no**.
