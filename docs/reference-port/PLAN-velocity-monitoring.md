# Plan: Velocity & Monitoring (merchant edit tab)

Status: approved by the user on 2026-12-19 (all four recommended options).

## The panel tab today

`merchant/components/edit-merchant/components/velocity-monitoring/` calls planned endpoints for
four parts, on a Pay-In and a Pay-Out side (and an unreachable MCP scope):

1. **Monitoring rules:** ten lists saved as one `monitoring` object on the merchant
   (`merchant/velocity/byid`, then a merchant save): whitelist IP, block issuer country, BIN
   ranges (allow/block), block card number, block user country, block email, block mobile, block
   domain, block UPI/VPA, allowed currencies.
2. **Transaction limits** (`merchant-transaction-limit/by-merchant`, `update-by-merchant`):
   threshold and limit for daily, weekly, monthly, quarterly, half-yearly and yearly totals, and
   per-transaction limits for debit card, credit card, UPI, wallet and bank. There is also an
   on/off switch.
3. **Card Scheme Blocking** (`merchant-card-scheme-config`, using `card-schema-regex/active`).
4. **Block Terminal Refund** (`merchant/terminals/refund-block`).

## What the reference (VePay) does

- It stores all of these and **enforces** them on the host page before the payment:
  - **Period limits:** sum of CAPTURED and PENDING orders in each window, computed in the
    merchant's timezone (default Asia/Kolkata), in major units. `limit` is a hard cap and 0 means
    no limit. `threshold` is a soft warning that is not enforced.
  - **Per-transaction limits:** by method. Card uses the card type, debit or credit.
  - **Card rules:** BIN range, card number and card scheme are checked against the raw card
    number that the host page collects.

## What PayFlow can see

- **At payment creation:** amount, currency, `method`, `methodDetails` (`cardLast4`, `upiVpa`,
  `bankCode`, `walletProvider`), customer name, email and phone, and the caller's IP.
- **Never the card number or BIN:** Razorpay Checkout collects the card.
- **Not known at creation:** debit or credit is known only after payment (`paidMethod.cardType`).
- **No merchant timezone, no customer country, no payouts and no terminals.**
- `MerchantSettings.limits.minAmount/maxAmount` already caps a single payment.

## Proposal (recommended)

Build parts 1 and 2 for **Pay-In only**, and enforce what PayFlow can see. Remove the rest from
the panel.

- **Remove from the tab:**
  - the Pay-Out side
  - the MCP scope (decided in session 4)
  - Card Scheme Blocking
  - Block Terminal Refund
  - the card-only and country rule lists: BIN ranges, card number, issuer country, user country.
    These can't be enforced: there is no card number before payment and no country data.
- **Rules kept**, enforced in payment creation before routing. A refused payment is recorded as
  FAILED with no acquirer call, as routing's `NO_MERCHANT_ACQUIRER` does. New failure code
  `RISK_RULE_BLOCKED`, with `details.rule`.
  - **Whitelist IP:** when there are active entries, only those IPs (single IP or range) may call
    `POST /payments`.
  - **Block email, mobile, UPI/VPA:** compared with `customer.email`, `customer.phone` and
    `methodDetails.upiVpa`, normalised. A VPA typed in the checkout itself can't be checked.
  - **Block domain:** the domain of `customer.email`.
  - **Allowed currencies:** when the list is set, the payment's currency must be in it.
- **Transaction limits**, stored in minor units on a new `MerchantRiskSettings` (or in
  MerchantSettings) and enforced at creation:
  - **Per transaction:** UPI, wallet and bank by `method`. For card, see question 3.
  - **Periods:** the sum of the merchant's payments in each window, compared with
    `amount + sum > limit`. A refusal gives `VELOCITY_LIMIT_EXCEEDED` with `details.period`. The
    check and the insert run under a per-merchant lock (`LockManager`), so two parallel payments
    can't both pass.
  - **Threshold crossed:** a `VELOCITY_THRESHOLD_REACHED` event and an activity entry; the
    payment goes on.
  - **Off:** the on/off switch turns limits off entirely.
- **API (staff, `scopeToMerchantParam`):**
  - `GET/PUT /core/merchants/:id/monitoring-rules`
  - `GET/PUT /core/merchants/:id/velocity-limits`
  - validation per list (IPv4 and ranges, email, phone, domain, VPA, ISO currency), at most 500
    entries a list, and 409 on duplicates.
- **Panel:** the tab uses the new endpoints, loses the removed parts, and its velocity form uses
  minor units through the existing money helpers.
- **Tests:** each rule refuses and passes; period sums at window edges; the threshold event;
  parallel payments under the lock; off = no check.
- **Docs:** CONTRACT.md (endpoints, failure codes, events), FRONTEND.md and OpenAPI.

## Decisions (user, 2026-12-19)

1. **Enforce** at payment creation, before routing.
2. **Remove** the parts that can't work in PayFlow: Pay-Out, Card Scheme Blocking, Block Terminal
   Refund, and the BIN range, card number, issuer country and user country lists.
3. **One "Card" per-transaction limit** replaces debit and credit.
4. **Period totals** count PENDING, AUTHORIZED and CAPTURED payments (refunds don't reduce them),
   in Asia/Kolkata windows.
