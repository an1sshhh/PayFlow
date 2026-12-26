**Internal**

**Owner: Vernost Tech Ventures Pvt. Ltd.**

# Payment lifecycle in PayFlow

This document follows a payment from merchant onboarding to refund, as the code does it. Field lists and
error codes are in [../CONTRACT.md](../CONTRACT.md); how to add an acquirer is in
[../ACQUIRERS.md](../ACQUIRERS.md); what changed and why is in [GAP-ANALYSIS.md](GAP-ANALYSIS.md).

File paths are relative to `payflow-server/src`. Times are the defaults of `config.js`. Razorpay in test
mode is the only acquirer with an integration, so the examples use it.

**Rules that hold everywhere**

- Money is an integer in minor units. The one exception is `amount` in the merchant's status answer,
  which is in major units, as in VePay.
- One operation at a time works on a payment: it holds the lock `payment:<id>`.
- `stateMachine.transition` is the only function that changes the status or amounts of an existing
  payment. It writes the status, timeline, ledger posting, jobs and merchant notifications in one
  transaction.
- An unknown outcome is never assumed. PayFlow asks the acquirer again.
- A payment that is `FAILED` or `CANCELLED` stays that way. A charge found later is reversed.

## 1. End to end

```mermaid
sequenceDiagram
    participant M as Merchant server
    participant P as PayFlow
    participant A as Acquirer (Razorpay)
    participant C as Customer browser
    M->>P: POST /api/v1/payments (Idempotency-Key)
    P->>P: checks, store CREATED, route
    P->>A: authorize (creates an order)
    A-->>P: order id, PENDING
    P-->>M: 200, payment id, ref_link
    M->>C: send the customer to ref_link
    C->>P: GET /checkout/:paymentId?token=
    C->>A: pay in the acquirer's form
    C->>P: POST /checkout/:paymentId/complete
    P->>P: verify the signature
    P->>A: read the payment back
    P->>P: AUTHORIZED
    P->>A: capture (captureMode auto)
    P->>P: CAPTURED, ledger, notification stored
    P-->>C: redirect to returnUrl (a hint)
    P-->>M: payment.captured (a job, retried)
    M->>P: GET /api/v1/payments/:paymentId
    P-->>M: status CAPTURED: deliver the goods
```

The status poll runs in parallel and reaches the same result when the browser never comes back.

### 1.1 Onboarding

| Step | Call | Code |
|---|---|---|
| Create the merchant, first user and secret | `POST /core/merchants` | `modules/merchant/service.js` `provisionMerchant` |
| Show the secret again (audited, limited) | `POST /core/merchants/:merchantId/credentials/reveal` | `modules/merchant/credentials.js` `revealSecret` |
| Enter the merchant's acquirer accounts | `PUT /core/merchants/:merchantId/acquirers` | `modules/merchant/acquirers.js` `replaceAcquirers` |
| Capture mode, limits, fees, permissions | `PATCH /core/merchants/:merchantId/settings` | `modules/merchant/service.js` `updateSettings` |
| Payment methods, monitoring rules, velocity limits (optional) | `PUT` on `payment-methods`, `monitoring-rules`, `velocity-limits` | `paymentMethods.js`, `riskSettings.js` in `modules/merchant` |
| Notification address | `POST /core/webhooks/endpoints` | `modules/webhook/service.js` `createEndpoint` |

New acquirer credentials are checked with the acquirer before they are stored. An entry must be active
and verified before the merchant can be routed to it. The merchant secret cannot be replaced.

### 1.2 Create the payment

`createPayment` in `modules/payment/service.js`, in this order:

1. Merchant is `ACTIVE`, else `403 MERCHANT_SUSPENDED`. Nothing is stored.
2. With an `Idempotency-Key`: an earlier payment of this key is returned (section 4.7).
3. Amount limits, else `422 AMOUNT_OUT_OF_RANGE`. Nothing is stored.
4. Monitoring rules and velocity limits (`riskControls.js`). A refused payment is stored as `FAILED`.
5. The payment is stored as `CREATED`, then `rankGateways` picks the candidates.
6. For each candidate a payment attempt is stored, then `authorize` is called through `callGateway`.

| Answer to authorize | Result |
|---|---|
| Success | `CAPTURED` (`captureMode` auto) or `AUTHORIZED` (manual) |
| Pending | `PENDING`, with the link and the first poll job. No fallback. Razorpay always answers this |
| Declined | `FAILED`. No fallback |
| Retryable failure | Next candidate; `FAILED` when none is left |
| Timeout, exception or unusable answer | Next candidate, and `payment.resolve_timeout` finds out whether the first acquirer holds a charge and voids it |

`POST /api/v1/payments` answers `200` in VePay's shape, also for a failed payment (`status: false`).
The customer link is `ref_link`. The panel's `POST /core/payments` answers `201` with the payment, and
the same link is `nextAction.url`.

### 1.3 Pay

- **Form on PayFlow's page** (`hosted_checkout`, Razorpay). `getCheckoutPage` shows it, and
  `completeCheckout` handles what the form posts. The acquirer's client proves the completion
  (`verifyCheckoutCompletion`: signature, then read-back). PayFlow then compares acquirer, reference,
  amount and currency with the payment.
- **The acquirer's own page** (`redirect`). `ref_link` is the acquirer's page. The customer comes back to
  `/checkout/:paymentId/return`, and `returnFromAcquirer` asks the acquirer for the status. No shipped
  acquirer uses this yet; `tests/redirectAcquirer.test.js` proves it with a test gateway.

### 1.4 Capture

With `captureMode: auto` PayFlow captures right after the authorization, and the job
`payment.auto_capture` is the safety net. With `manual` the merchant calls
`POST /api/v1/payments/:paymentId/capture`. There is one capture per payment, and Razorpay captures the
full amount only. The capture posts the amount and the fees to the ledger.

### 1.5 Refund

`createRefund` in `modules/refund/service.js`:

1. The payment is `CAPTURED` or `PARTIALLY_REFUNDED`, and the merchant and its acquirer entry allow refunds.
2. One transaction reserves the amount, stores the refund as `PENDING` and queues its poll job.
   Refunded, pending and new amounts together can never exceed the captured amount.
3. The acquirer is called with the refund id as its idempotency key.
4. Processed: refund, payment amounts, ledger and notification in one transaction. Refused: the
   reservation is released. No clear answer: the refund stays `PENDING` and keeps its reservation.

`refund.poll_status` asks again for about 7 days, then `refund.sweep_pending` continues every hour.

## 2. Identifiers

| Identifier | Example or field | Created by | Unique | Use |
|---|---|---|---|---|
| Payment id | `pay_...`; `data`, `transaction_id`, `transactionId`, `payflow_payment_id` | PayFlow, before the acquirer is called | Yes | The id for every follow-up call. Store it |
| Order id | `orderId`; `order_id`, `payflow_order_id` | Merchant, optional, max 80 characters | No | Find payments of an order: `GET /api/v1/payments?orderId=` |
| Acquirer reference | `gatewayRef`; `payment_reference_id` | Acquirer (Razorpay: the order id) | Per acquirer | Support and reconciliation with the acquirer |
| Attempt id | `att_...` | PayFlow, one per authorize call | Yes | Tells attempts apart after a fallback. Razorpay receives it as the order's receipt |
| Refund id | `ref_...`; `id` in the refund answer | PayFlow, before the acquirer is called | Yes | `GET /api/v1/refunds/:refundId`; idempotency key towards the acquirer |
| Acquirer refund id | `gatewayRefundRef`; `refund_id`, `acq_refund_id` | Acquirer | Per acquirer | Support and reconciliation. Not PayFlow's refund id |
| Merchant refund reference | `merchantRefundId`; `mrt_refund_id` | Merchant, optional, max 80 characters | Per merchant, for good | A second use answers `409 DUPLICATE_MERCHANT_REFUND_ID`, also when the first refund failed |
| Idempotency key | `Idempotency-Key` header, 1 to 255 characters | Caller, optional on every POST | Per merchant | Safe retry of one request. Kept 24 hours |
| Event id | `X-PayFlow-Event-Id`, `evt_...` | PayFlow | Yes | Drop repeated notifications |

In the refund answer `txn_detail.order_id` is the payment id, as in VePay, not the merchant's order id.

Derive the idempotency key from the order, for example `order-1001-attempt-1`. `orderId` alone does not
stop a second payment.

## 3. States

### 3.1 Payment

```mermaid
stateDiagram-v2
    [*] --> CREATED
    CREATED --> PENDING: customer has to act
    CREATED --> AUTHORIZED: authorized at once
    CREATED --> CAPTURED: captured at once
    CREATED --> FAILED: refused, declined, no acquirer left
    CREATED --> CANCELLED: closed by staff
    PENDING --> AUTHORIZED: customer paid
    PENDING --> CAPTURED: acquirer captured
    PENDING --> FAILED: declined or expired
    PENDING --> CANCELLED: cancelled
    AUTHORIZED --> CAPTURED: captured
    AUTHORIZED --> CANCELLED: cancelled or released
    CAPTURED --> PARTIALLY_REFUNDED: part refunded
    CAPTURED --> REFUNDED: all refunded
    PARTIALLY_REFUNDED --> PARTIALLY_REFUNDED: another part
    PARTIALLY_REFUNDED --> REFUNDED: rest refunded
    FAILED --> [*]
    CANCELLED --> [*]
    REFUNDED --> [*]
```

The allowed transitions are in `types/paymentStatus.js` (`PaymentTransitions`). The merchant API spells
three of them as VePay does: `FAIL`, `CANCEL`, `PARTIAL_REFUNDED`. Notifications and the `returnUrl` use
the names in the diagram.

### 3.2 Refund

```mermaid
stateDiagram-v2
    [*] --> PENDING: amount reserved
    PENDING --> PROCESSED: acquirer paid it
    PENDING --> FAILED: acquirer refused it, reservation released
    PENDING --> PENDING: no clear answer, asked again
    PROCESSED --> [*]
    FAILED --> [*]
```

If the acquirer later reports the opposite of a final refund, nothing changes. PayFlow logs
`REFUND_GATEWAY_CONFLICT` for a manual check.

## 4. What happens when

### 4.1 Success

The completion, the return, the poll or a callback reports the payment. The first one to hold the lock
applies it, and the others find it already final. The ledger is posted once, `payment.authorized` and
`payment.captured` are stored for delivery, and the customer goes to `returnUrl`, or to PayFlow's result
page without one.

### 4.2 Failure

- A decline moves the payment to `FAILED`. The reason is in `failure`, `error_code` and `failure_code`.
- A Razorpay payment is not tried twice. The merchant creates a new payment for a new try.
- A temporary failure during creation goes to the next candidate, or fails with `retryable: true`.
- A failed capture leaves the payment `AUTHORIZED` and answers `502 GATEWAY_ERROR`. An automatic capture is
  retried by its job.

### 4.3 Cancel

- **By the customer** on the pay page (`cancelCheckout`): PayFlow asks the acquirer first. A payment that
  went through is completed instead of cancelled.
- **By the merchant or staff** (`cancelPayment`), from `PENDING` or `AUTHORIZED`. Razorpay has no void:
  PayFlow never captures the authorization and Razorpay releases it. If Razorpay had already captured the
  payment, the cancel refunds it in full.
- **If the acquirer cannot confirm the cancel**, nothing changes and the answer is `502 GATEWAY_ERROR`.
- **By the acquirer**: an authorization released without a capture moves the payment to `CANCELLED`, found by
  a capture, a sync or the sweep.
- **By hand**: staff can close a stuck `PENDING` payment, or a `CREATED` one older than 2 minutes, as `FAILED`
  or `CANCELLED` (`changePaymentStatus`). No acquirer is called.

### 4.4 Pending

- `payment.poll_status` asks the acquirer every 5 seconds, and every 15 seconds once the payment is older than
  2 minutes. Polls have lower priority than captures, reversals and notifications.
- A payment expires after the session timeout of the merchant's acquirer entry, or after 15 minutes without
  one. The limit is doubled while the customer is still paying at the acquirer.
- On expiry PayFlow voids first. Only when that is confirmed does the payment become `FAILED` with
  `PENDING_EXPIRED`. If the void finds an authorization, the payment continues as paid.

### 4.5 Interruption

| What stops | What finishes the work |
|---|---|
| The customer closes the browser | `payment.poll_status` |
| The merchant's connection drops during create | The request runs to its end and its answer is stored for the retry |
| The process dies while creating a payment | `payment.sweep_stuck` (every minute) resolves the open attempts and fails a payment that stayed `CREATED` for 2 minutes |
| The poll job ends or is lost | `payment.sweep_stuck` picks up `PENDING` payments a minute after their expiry |
| The process dies after the refund was reserved | `refund.poll_status`, queued in the same transaction |
| The merchant's endpoint is down | `webhook.deliver`: 14 attempts, about 4.5 hours, then replay from the panel |
| The acquirer cannot be reached at completion or return | The customer sees "being confirmed" (`202`); the poll finishes it |

### 4.6 Authorizations left open

`payment.sweep_authorized` runs every 10 minutes. It asks the acquirer about payments that have been
`AUTHORIZED` for over an hour, at most once an hour each. A capture made outside PayFlow, for example in the
acquirer's dashboard, is booked as `CAPTURED` with ledger and notification. A released authorization becomes
`CANCELLED`. When the reported amount differs from the authorized one, the log and the timeline say so.

### 4.7 Duplicate request

| Situation | Answer |
|---|---|
| Same key, same request, first one finished | The stored answer, with `Idempotent-Replayed: true` |
| Same key while the first one runs | `409 IDEMPOTENCY_IN_PROGRESS`, `Retry-After: 1` |
| Same key, different request | `422 IDEMPOTENCY_KEY_REUSED` |
| Same key, stored answer lost (crash, 5xx) | Create: the same payment in its current state. Refund: the same refund |
| No key | A new payment. A repeated partial refund is a second refund, up to the captured amount |
| Second capture without a key | `409 INVALID_PAYMENT_STATE` |
| Same `merchantRefundId`, new key | `409 DUPLICATE_MERCHANT_REFUND_ID` with the existing refund id |

A replayed create answer can carry a `ref_link` that has expired. Check `expires_at`.

### 4.8 Delayed or repeated callback

Razorpay is polled, so this applies to acquirers whose client supports callbacks. `receiveGatewayCallback`
verifies the callback with the merchant's own credentials, checks that the payment belongs to that merchant
and stores the event under its id. A repeated event answers `DUPLICATE`. A late event for a payment that is
already in that state changes nothing. If applying it fails, the event stays open and the acquirer's next
delivery continues with it.

### 4.9 Late charge

The acquirer can still charge an order that PayFlow has closed.

```mermaid
flowchart TD
    A[PENDING or AUTHORIZED payment becomes FAILED or CANCELLED] --> B[Ask the acquirer every 5 minutes for 24 hours]
    B -->|nothing captured| B
    B -->|captured| C[Queue payment.reverse_late_charge]
    C --> D[Void at the acquirer. Razorpay: full refund]
    D -->|refused or unreachable| C
    D -->|done| E[Timeline entry. Payment status unchanged]
```

A panel sync also finds a late capture and starts a reversal that had given up again. The watch runs for
every acquirer unless its client returns `canChargeAfterClose: false`. A customer who paid just after the link
expired is still accepted as long as the payment is `PENDING`.

### 4.10 The merchant's acquirer account changes

- Payments, attempts and refunds store a fingerprint of the account they were made with. For Razorpay it
  depends on the key id only.
- `replaceAcquirers` refuses to change or remove an account that `CREATED`, `PENDING` or `AUTHORIZED` payments or
  `PENDING` refunds still use, or that a queued charge reversal or an unresolved attempt still needs:
  `409 ACQUIRER_ACCOUNT_IN_USE`. A new secret for the same key id is accepted. Closed payments that are only
  watched for a late charge do not block the change; their number is logged, and a charge that appears on the
  old account afterwards must be refunded there by hand.
- Follow-up calls always use the current account. When it differs from the recorded one, "not found" proves
  nothing: the payment or refund stays as it is, and `ACQUIRER_ACCOUNT_CHANGED` is on the timeline.
- A payment whose old account never returns stays open until staff close it.
- A disabled entry is allowed at any time, but it also stops captures, refunds and status reads for that
  acquirer until it is enabled again.

### 4.11 The merchant is suspended

API calls and new payments are refused, and open pay pages show an error. Payments already in progress are
completed, polled, and can be captured, cancelled and refunded by staff.

## 5. The five kinds of URL

| URL | Who opens it | Protected by | What PayFlow or the merchant may believe |
|---|---|---|---|
| **1. Payment link**: `ref_link`, `nextAction.url`; `/checkout/:paymentId` with its `complete`, `cancel` and `result` pages | Customer | Signed token for one payment, 15 minutes or the session timeout | The token opens the page. What the browser posts counts only after the acquirer's proof and a read-back |
| **2. Acquirer return**: `/checkout/:paymentId/return` | Customer, sent by an acquirer with its own page | Signed return token, 3 days, valid for this route only | Not trusted. It is only a reason to ask the acquirer |
| **3. Merchant return**: `returnUrl` with `payflow_payment_id`, `payflow_order_id`, `status` | Customer, sent by PayFlow | Nothing: the customer can edit it | **A hint.** The merchant confirms with `GET /api/v1/payments/:paymentId` |
| **4. Acquirer callback**: `/webhooks/gateways/:gatewayCode/:merchantId` | Acquirer's server | The acquirer's signature, checked with the merchant's credentials | Trusted after the check, for that merchant's payments only. Not used by Razorpay |
| **5. Merchant notification**: the endpoint configured in Webhooks | PayFlow's server | Not signed. Production accepts public `https` targets only | A reason to look. The merchant confirms with the API and drops repeated event ids |

Only two sources decide an outcome: the acquirer, asked or verified by PayFlow, for PayFlow; and the
authenticated API, for the merchant. A merchant with `permissions.allowStatusCheck: false` gets `403` on the
API reads and has no way to confirm URLs 3 and 5, so leave the setting on.

`ref_link` of a redirect acquirer is the acquirer's own page, not a `/checkout` link.

## 6. Where to look

| Question | Place |
|---|---|
| Who may call which route | `modules/payment/apiRoute.js`, `modules/refund/apiRoute.js`, `modules/payment/route.js` |
| Create, capture, cancel, sync, manual close | `modules/payment/service.js` |
| Status changes and amounts | `modules/payment/stateMachine.js`, `database/dbo/paymentDBO.js` |
| Polls, expiry, sweeps, timed-out attempts | `modules/payment/asyncResolution.js`, `modules/payment/jobs.js` |
| Applying an answer or callback, late charges | `modules/payment/gatewayEvents.js` |
| Refunds | `modules/refund/service.js`, `modules/refund/jobs.js` |
| Acquirer codes to PayFlow statuses | `modules/payment/statusResolution.js`, `modules/gateway/statusMapping.js` |
| Answers in VePay's shape | `modules/payment/merchantResponse.js` |
| Customer pages, tokens | `modules/checkout/service.js`, `modules/checkout/token.js`, `../views/checkout` |
| Acquirer interface and registration | `modules/payment/gateways/IGatewayClient.js`, `GatewayFactory.js` |
| Which account a call uses | `modules/payment/gateways/merchantClients.js`, `modules/payment/merchantAccount.js` |
| Callbacks and notifications | `modules/webhook/service.js`, `modules/webhook/deliveryWorker.js` |
| Idempotency | `middleware/idempotency.js`, `findRepeatedPayment`, `findRepeatedRefund` |

To trace one payment, open its timeline in the panel (`GET /core/payments/:paymentId/events`) or search the
log for its id. The timeline shows every status change, attempt and acquirer answer that mattered.

| Timeline entry or log step | Meaning |
|---|---|
| `VOID_FAILED` | A cancel, expiry or reversal is not confirmed yet |
| `REFUND_UNRESOLVED` (log) | A refund has no clear answer; its amount stays reserved |
| `REFUND_GATEWAY_CONFLICT` (log) | The acquirer contradicts a final refund. Check by hand |
| `EXTERNAL_REFUND_DETECTED` | A refund was made in the acquirer's dashboard. PayFlow has not booked it |
| `ACQUIRER_ACCOUNT_CHANGED` | A follow-up call used another account than the payment |
| `STATUS_MAPPING_FAILED` | The acquirer sent a code without a mapping |

---

Internal. Vernost Tech Ventures Pvt. Ltd.
