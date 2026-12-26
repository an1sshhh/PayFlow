**Internal**

**Owner: Vernost Tech Ventures Pvt. Ltd.**

# Admin changes needed for the new payment server

> **Not needed if `payflow-admin-panel` is used.** That copy of the VePay panel already works with `payflow-payments`. This
> list applies only if the earlier `payflow-admin` and `payflow-server` are to manage the new payment server instead.

`payflow-payments` now takes payments with its own database. The panel (`payflow-admin`) and its API
(`payflow-server`) still use PayFlow's own payment data, so **payments made on the new server do not appear in the
panel yet**. This is the list of changes to make later. It comes from reading the code of all three projects; sizes are
estimates (S, M, L).

## Rules for every change

1. **Two databases.** `payflow-server` keeps its own and opens a second connection to the payments database. Register
   the payment models on that connection only, or PayFlow will create and drop indexes there.
2. **Money actions go through the payment server's API** (refund, status check, cancel), never by writing to its database.
3. **Use `strict: false` or the native driver for merchants.** The merchant schema does not declare fields the server
   reads (`allow_refund`, Razorpay's `MID`, `PASSWORD`, `STATUS_URL`, `CAPTURE_URL`, `PAYMENT_URL`), so a normal save drops them.
4. **Mask secrets.** `merchants.password` and acquirer credentials are stored as plain text, and credentials are copied to
   `orders.acquirer_info`. Also mask the merchant's private keys, `aes_salt`, `hash_secret`, `merchant_hash`,
   `WEBHOOK_SECRET`, `WEBHOOK_DEC_KEY`, `VacPrivateKey` and webhook headers.
5. **Amounts.** Orders and refunds are in minor units. Transaction limits, `min_bank_transfer_amt` and amounts in routing
   rules are in **major** units. Sending the panel's minor-unit limit unchanged makes it 100 times too high.
6. **Dates.** `createdAt` is shifted by the difference between the merchant's and the server's time zone. Fix the server's
   time zone before writing any date filter.
7. **IP whitelist.** The admin server's address must be allowed for each merchant that has a whitelist, and so must the
   payment server's own address, or that merchant's webhooks are never sent.

## Statuses

| Payment server | PayFlow today |
|---|---|
| `CREATED`, `PENDING`, `AUTHORIZED`, `CAPTURED`, `REFUNDED` | same |
| `INPROGRESS` | none |
| `FAIL` and `FAILED` (both are written) | `FAILED` |
| `FAIL` with `failure_reason.code` = `USER_CANCELLED` | `CANCELLED` |
| `PARTIAL_REFUNDED` | `PARTIALLY_REFUNDED` |
| `REFUND_PENDING`, `PARTIAL_REFUND_PENDING`, `REFUND_FAILED`, `SESSION_EXPIRED` | none |

The list is open: a status is whatever `status_codes.abbreviation` holds. Show the value as it is, with a default badge.

## Changes by area

| Area | Payment server data | Change | Size |
|---|---|---|---|
| Merchants | `merchants`: `mid`, `password`, `status: 'A'` | Create and edit this document; generate `mid` and `password`; suspend = any status other than `A` | L |
| Merchant acquirers | `merchants.acquirers[]`: `name` (acquirer `_id` as text), `proprity` (spelled so), `round`, `value`, `identifier`, `credential`, `status` | Editor writes this array. Old orders keep the old keys, so warn before keys are revoked | L |
| Acquirers | `acquirers`: `code`, `name`, `type` (`razorpay.nonseamless`), `status_mapping[]` of `aqcode` and `code` | New editor; `aqcode` is matched exactly. A missing mapping sends a paid customer to the fail page. `acquirers.status` does not disable anything: only the merchant's entry does | L |
| Status codes | `status_codes`: `code`, `desc`, `abbreviation`, `message`, `status` | Rename fields; edits can take 1 hour to apply | S |
| Payment methods | `banks`, `wallets`, `upi`, `cards`; `merchants.services` | Split one list into four; split card into credit and debit | M |
| Routing rules | `merchants.rules[]` | New rule builder. No global rules and no rule order: the matching acquirer with the lowest `proprity` wins. Do not offer `failedTransactions`, `total_amount` or `noOfOrders` rules, which break the payment | L |
| Risk and limits | `merchants.monitoring`, `merchant_transaction_limits`, `rule_settings` | Save to the right collection; convert to major units | M |
| BIN config | `merchantBinConfig`, `monitoring.restrictbinrange` | Build the endpoints the panel already calls | M |
| Transactions | `orders`, `order_journey` (kept 15 days) | New list, detail and model. No attempts, routing decision or stored fees. Customer fields are encrypted when `is_pii` is `Y`; use `mask_email` and `mask_mobile` | L |
| Refunds | `refunds`; `POST /api/payment/refund` | Read from here, create through the API. A refund the acquirer refuses leaves no row | M |
| Transaction actions | check status, cancel | Hide Capture for Razorpay. Allow Cancel only for unpaid orders: the API also cancels paid ones | M |
| Webhooks | `merchants.webhook[]`, `webhook_calls` (kept 24 hours) | Editor writes the array; log is read-only. No retry, replay or event types | M |
| Settlements, profit and loss | none | Keep in admin, fed from `orders` and `refunds`; calculate fees there | L |
| Ledger | none for payments | Admin job posts entries, or hide the page | L |
| Dashboard | `orders`, `refunds` | Rewrite the totals | L |
| Status follow-up job | none: the payment server has no scheduler | **Required.** Without it an order stays open when the customer does not return and no webhook arrives. Status checks are limited to 50 per order | L |
| Settings | merchant fields such as `session_timeout`, `timezone` | Map the form again. `allow_payin: false` does not stop payments | M |

## Suggested order

1. Second connection, masking, and status, amount and date helpers.
2. Status codes, acquirers, merchants, merchant acquirers: the minimum to onboard a merchant from the panel.
3. Transactions and refunds, read-only. Then the actions and the status follow-up job.
4. Limits, BIN, routing, webhooks, settings.
5. Dashboard, settlements, ledger.
6. Remove the old payment code from `payflow-server`: `/api/v1`, `/checkout`, `/webhooks`, and the payment, refund,
   checkout, webhook, routing and gateway modules. Do this last: `src/schema/common.js` and
   `modules/merchant/acquirers.js` load the gateway code, so removing it today stops the whole admin API.
