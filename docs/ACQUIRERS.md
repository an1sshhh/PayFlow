# How to onboard an acquirer

PayFlow ships exactly one real acquirer: **Razorpay, in test mode** (`razorpay`). This guide is for
adding another one. Everything an acquirer needs lives behind one seam - a client class that
implements `IGatewayClient` - plus a gateway row, its credentials in `.env`, an inbound webhook and
tests. The Razorpay client (`payflow_api/src/modules/payment/gateways/razorpay/`) is the worked
example throughout.

Nothing else in PayFlow knows which acquirer it talks to: routing ranks gateway rows, the payment
and refund services call `GatewayFactory.getClient(code)`, the webhook module asks the client to
verify and parse callbacks, settlements and reconciliation read `gateway_transactions`.

**Using Razorpay itself.** Put your Razorpay TEST keys in `payflow_api/.env` (`RAZORPAY_KEY_ID`,
`RAZORPAY_KEY_SECRET`, optionally `RAZORPAY_WEBHOOK_SECRET`; `RAZORPAY_MODE=test`), restart the API,
and run a real test-mode payment through the hosted checkout as described step by step in the
README ("Razorpay (test mode): put in your keys and run a real test payment"). Until then no real
Razorpay call has been made: everything was verified against `tests/fixtures/razorpayMock`, and the
behaviours in section 9 that are not marked "confirmed" are still to be checked with real keys.

---

## 1. The pieces at a glance

| Piece | Where | Razorpay |
|---|---|---|
| Client class (extends `IGatewayClient`) | `src/modules/payment/gateways/<code>/index.js` | `razorpay/index.js` - `RazorpayClient` |
| HTTP transport (auth, timeouts, retries, logging) | `<code>/transport.js` | `razorpay/transport.js` |
| Mapping native -> normalized (pure, unit-tested) | `<code>/mapper.js` | `razorpay/mapper.js` |
| Signatures (webhooks, browser answers) | `<code>/signature.js` | `razorpay/signature.js` |
| Credentials + mode (never logged) | `<code>/settings.js` + `src/config.js` + `.env` | `razorpay/settings.js`, `config.razorpay` |
| Code constant | `src/types/gatewayOutcome.js` (`GatewayCode`) | `GatewayCode.RAZORPAY = 'razorpay'` |
| Registration | `src/modules/payment/gateways/RegisterGateways.js` | `GatewayFactory.register('razorpay', new RazorpayClient())` |
| Gateway row (fees, limits, methods, currencies) | `DEFAULT_GATEWAYS` in `src/database/dbo/gatewayDBO.js` | inserted at boot |
| Inbound webhook | `POST /webhooks/gateways/<code>` (generic) or a named route in `src/modules/webhook/inboundRoute.js` | `POST /webhooks/razorpay` |
| External side for reconciliation | `gateway_transactions` via `src/database/dbo/gatewayTransactionDBO.js` | written from responses, webhooks and `syncTransactions` |
| Customer-facing step (if any) | hosted checkout page `src/modules/checkout` | Razorpay Checkout |
| HTTP mock for tests | `tests/fixtures/<code>Mock/` | `tests/fixtures/razorpayMock/` |
| Tests | colocated `<code>.test.js` + flow tests | `razorpay.test.js`, `checkout.test.js`, `razorpayWebhook.test.js`, `tests/razorpay.test.js`, `tests/razorpayNotConfigured.test.js` |

---

## 2. The `IGatewayClient` contract

File: `src/modules/payment/gateways/IGatewayClient.js` (the JSDoc there is authoritative).

### 2.1 The normalized result

Every operation returns a `GatewayResult`, always built with `buildGatewayResult(fields)`
(`gateways/gatewayResult.js`), which fills defaults and enforces the invariants:

| Field | Meaning |
|---|---|
| `outcome` | `SUCCESS`, `FAILED`, `PENDING` or `TIMEOUT` |
| `operation` | `AUTHORIZE`, `CAPTURE`, `VOID`, `REFUND`, `FETCH_STATUS`, `FETCH_REFUND_STATUS` |
| `retryable` | **true only when another gateway may succeed** (drives fallback and the circuit breaker). Always false for `SUCCESS` / `PENDING`, always true for `TIMEOUT`; for `FAILED` derived from the error code unless you set it |
| `gatewayRef` | the reference PayFlow keeps on the payment (Razorpay: the **order** id `order_...`) |
| `gatewayRefundRef` | the acquirer's refund id (`rfnd_...`) |
| `gatewayStatus` | `GatewayTxnStatus` after the call: `PENDING`, `AUTHORIZED`, `CAPTURED`, `FAILED`, `VOIDED`, `PROCESSED` |
| `amount`, `fee` | integer minor units (paise). `fee` whenever `gatewayStatus` is `CAPTURED` (what the acquirer charged, tax included) |
| `error` | `{ code, message }` for `FAILED` / `TIMEOUT`; `code` is a `GatewayErrorCode` |
| `nextAction` | `PENDING` only: `{ type: 'hosted_checkout' }` sends the customer to PayFlow's hosted page; the payment service turns it into `{ type: 'redirect', url, expiresAt }` with a signed link |
| `latencyMs`, `raw` | timing; a small native summary (never secrets, never full card data) |

**Never throw** for acquirer-level problems - return `FAILED` or `TIMEOUT`. An unexpected
exception is caught by `callGateway` and becomes a retryable `GATEWAY_ERROR`, but your client
should not rely on that.

### 2.2 Retryable vs hard decline

`GatewayErrorCode` (`src/types/gatewayOutcome.js`):

- **Retryable** (`RetryableGatewayErrorCodes`): `GATEWAY_UNAVAILABLE`, `GATEWAY_ERROR`,
  `GATEWAY_TIMEOUT`, `RATE_LIMITED` - the acquirer did not process the request. PayFlow falls back
  to the next candidate and counts a circuit-breaker failure.
- **Not retryable**: `CARD_DECLINED`, `INSUFFICIENT_FUNDS`, `EXPIRED_CARD`, `INVALID_CARD`,
  `AUTHENTICATION_FAILED`, `FRAUD_SUSPECTED`, `LIMIT_EXCEEDED`, `INVALID_REQUEST`, `INVALID_STATE`,
  `TRANSACTION_NOT_FOUND`, `AMOUNT_EXCEEDS_AUTHORIZED`, `REFUND_EXCEEDS_CAPTURED` - a decision about
  this payment. **A decline is never retried on another gateway.**

How Razorpay is classified (`mapper.errorFromResponse`, `mapper.codeFromReason`):

| Razorpay answer | Code | Retryable |
|---|---|---|
| network error / no response | `GATEWAY_UNAVAILABLE` | yes |
| HTTP 401 (our credentials) | `GATEWAY_UNAVAILABLE` | yes |
| HTTP 429 | `RATE_LIMITED` | yes |
| HTTP 503 | `GATEWAY_UNAVAILABLE` | yes |
| other 5xx, `SERVER_ERROR`, `GATEWAY_ERROR` | `GATEWAY_ERROR` | yes |
| 400 with `reason` `insufficient_funds`, `card_expired`, `incorrect_otp`, `payment_risk_check_failed`, `transaction_limit_exceeded`, `payment_declined` ... | the matching decline | no |
| 400 "does not exist" / 404 | `TRANSACTION_NOT_FOUND` | no |
| 400 "already been captured" / "not in authorized state" | `INVALID_STATE` | no |
| 400 "refund amount ... greater" | `REFUND_EXCEEDS_CAPTURED` | no |
| any other 400 | `INVALID_REQUEST` | no |
| request timed out after it was sent | outcome `TIMEOUT` (unknown!) | yes |

### 2.3 The methods

| Method | Contract | Razorpay implementation |
|---|---|---|
| `get code()` | the gateway code | `'razorpay'` |
| `authorize(reqId, { paymentId, attemptId, merchantId, amount, currency, method, capture, ... })` | Start (and with `capture` capture) a payment. **Idempotent on `attemptId`.** | `POST /orders` (amount in paise, `receipt` = attempt id, PayFlow ids in `notes`) -> `PENDING` + `nextAction: hosted_checkout`; a repeated attempt answers from the existing order. Card / UPI entry happens later in the browser |
| `capture(reqId, { gatewayRef, amount, currency })` | Capture an authorization | finds the authorized payment of the order (`GET /orders/:id/payments`), `POST /payments/:id/capture`. Already captured -> answered from its state (no second capture). Razorpay captures the full amount only (`supportsPartialCapture` false: PayFlow never asks for less). No authorized payment -> `FAILED` `INVALID_STATE` with the order's `gatewayStatus` (`VOIDED` when Razorpay released the authorization) |
| `voidPayment(reqId, { gatewayRef })` | Make sure nothing is (or stays) charged. `SUCCESS` = PayFlow may mark the payment cancelled | Razorpay has **no void**: an authorized payment is left alone (PayFlow never captures it; Razorpay releases it automatically); a payment Razorpay captured on its own is reversed with a full refund (`X-Refund-Idempotency: void_<id>`). Documented as a PayFlow-side cancellation |
| `refund(reqId, { refundId, gatewayRef, amount, ... })` | Refund (part of) a capture. **Idempotent on `refundId`.** | `POST /payments/:id/refund` with `X-Refund-Idempotency: <refundId>`, `receipt` and `notes.payflow_refund_id`; pending / processed / failed mapped |
| `fetchStatus(reqId, { gatewayRef \| attemptId \| paymentId })` | The acquirer's truth about a payment (pending poll, timeout resolution, sync) | `GET /orders/:id/payments` (order found by `gatewayRef`, by the attempt's row, or by `GET /orders?receipt=<attemptId>`); the deciding payment: captured > authorized > released > in progress > failed |
| `fetchRefundStatus(reqId, { gatewayRefundRef \| refundId, gatewayRef })` | The acquirer's truth about a refund | `GET /refunds/:id`, or the payment's refunds matched on `notes.payflow_refund_id` |
| `healthCheck(reqId)` | Cheap liveness probe `{ healthy, latencyMs, error }` | authenticated `GET /orders?count=1` |
| `verifyCallback(rawBody, signatureHeader)` | Verify an inbound webhook over the **raw** body, constant time | hex HMAC-SHA256(raw body, `RAZORPAY_WEBHOOK_SECRET`) vs `X-Razorpay-Signature` |
| `parseCallback(rawBody, meta)` | Native body -> `NormalizedGatewayEvent` (`type` from `GatewayCallbackTypes`; anything else keeps a foreign type and is stored as IGNORED) | `payment.authorized/captured/failed`, `order.paid`, `refund.processed/failed`; event id from `X-Razorpay-Event-Id` (fallback: sha256 of the body) |

Optional methods (working defaults in `IGatewayClient`):

| Method / getter | Default | Override when | Razorpay |
|---|---|---|---|
| `isConfigured()` / `configurationStatus()` | `true` / `{ configured, status }` | credentials can be missing or refused | false without keys, refuses `rzp_live_` keys and `RAZORPAY_MODE != test` unless `RAZORPAY_ALLOW_LIVE=true` |
| `callbackHeaders` | `{ signature: 'x-gateway-signature', eventId: null }` | the acquirer signs with its own header | `x-razorpay-signature`, `x-razorpay-event-id` |
| `operationTimeoutMs` | `config.gateways.timeoutMs` + grace (`callGateway`'s hard deadline) | one operation makes several HTTP calls | `3 x RAZORPAY_TIMEOUT_MS + 2 s` |
| `autoCaptureAfterAuthorization` | `false` | the acquirer's customer flow ends in an authorization PayFlow must capture | `true` (job `payment.auto_capture` for `captureMode: auto`) |
| `supportsPartialCapture` | `true` | the acquirer captures the full authorized amount only: the payment service then refuses any other capture amount with `422 CAPTURE_AMOUNT_INVALID` before calling `capture` | `false` |
| `recordCallback(event)` | no-op | write the webhook's entities to `gateway_transactions` | `recordPayment` / `recordRefund` |
| `syncTransactions(reqId, { from, to })` | `null` (not supported) | the acquirer can list its transactions | `GET /payments` and `GET /refunds`, 100 per page |

### 2.4 Safety rules every client follows

- **Never charge twice.** Never blindly retry a request that moves money unless the acquirer
  de-duplicates it (Razorpay: refunds with `X-Refund-Idempotency`). An unknown outcome is
  `TIMEOUT`; the payment jobs (`payment.resolve_timeout`, `payment.poll_status`, the sweep) then ask
  `fetchStatus` and void stray charges.
- **Never refund twice.** A refund call that may have reached the acquirer without a clear answer
  (timeout, broken connection, 5xx - on any try, retries included) is `TIMEOUT`, never `FAILED`.
  Return `FAILED` only for the acquirer's decision (the refund failed, or was refused with
  `retryable: false`). PayFlow keeps any retryable `FAILED` refund `PENDING` with its reservation
  and lets `refund.poll_status` / `refund.sweep_pending` read the truth back.
- **Never trust the browser.** A completion posted by a customer's browser is verified with the
  acquirer's signature and re-read from the acquirer before anything changes
  (`src/modules/checkout/service.js`).
- **Money is integer minor units.** No floats, no decimal strings in your mapping.
- **Secrets stay in `.env`.** Read them only through `src/config.js`, keep them out of logs and
  results (`describe()` in `razorpay/settings.js` shows what may be displayed). Log requests and
  responses through `extraLogger`, summarised, never the Authorization header.

---

## 3. Registration: `GatewayFactory` and `RegisterGateways`

```js
// src/modules/payment/gateways/RegisterGateways.js
function registerGateways() {
	GatewayFactory.register(GatewayCode.RAZORPAY, new RazorpayClient());
	GatewayFactory.register(GatewayCode.MYACQUIRER, new MyAcquirerClient());   // yours
}
```

`GatewayFactory` (`gateways/GatewayFactory.js`): `register`, `getClient(code)` (404
`GATEWAY_NOT_FOUND` for an unknown code), `has`, `isConfigured(code)`, `listCodes`,
`listConfiguredCodes`, `listClients`, `unregister`, `clear`. Request validation accepts a gateway
code only when a client is registered for it (`src/schema/common.js`).

Register the client whether or not its keys are present: an unconfigured client is reported by
`/health` (`checks.gateways.<code>`), shown in `GET /core/gateways` (`configuration`), skipped by
the health-check job and rejected by routing with `GATEWAY_NOT_CONFIGURED`. When **no** configured
client exists at all, `POST /api/v1/payments` answers `503 GATEWAY_NOT_CONFIGURED`.

---

## 4. The gateway row: fees, limits, routing eligibility

Add the row to `DEFAULT_GATEWAYS` in `src/database/dbo/gatewayDBO.js`; `ensureDefaultGateways()`
inserts it at boot when missing and never overwrites panel edits.

```js
{
	code: GatewayCode.RAZORPAY,
	name: 'Razorpay',
	description: 'Razorpay (test mode): cards, UPI, netbanking and wallets through Razorpay Checkout',
	enabled: true,
	priority: 1,
	supportedMethods: ['card', 'upi', 'netbanking', 'wallet'],
	supportedCurrencies: ['INR'],
	fees: { card: { percentBps: 236, fixed: 0 }, upi: { ... }, netbanking: { ... }, wallet: { ... } },
	limits: { minAmount: 100, maxAmount: 50000000 },
}
```

- `fees` are **estimates** for routing's `LOWEST_COST` / `WEIGHTED` scores (`percentBps` = basis
  points, `fixed` = minor units, `null` = method not offered). The fee actually charged is the one
  the acquirer reports on the capture (`GatewayResult.fee`) - that is what the ledger, settlements
  and reconciliation use. Razorpay's standard domestic rate is 2 % + 18 % GST on the fee = 236 bps.
- Routing eligibility, in order (`src/modules/routing/engine.js`): excluded by request, disabled,
  **not configured**, not enabled for the merchant, blocked / not allowed by a rule, method,
  currency, amount limits, health `DOWN`, circuit `OPEN`.
- Admins edit name, priority, methods, currencies, fees and limits in the panel
  (`PATCH /core/gateways/:code`).
- Panel: the new row (with its `configuration` state) appears on Gateway Configuration and in the
  routing pickers on its own (`GET /core/gateways`). Add the code to `GATEWAY_CODES` in
  `payflow_admin_panel/src/app/shared/models/common.model.ts` so the list filters offer it too.

Credentials: add them to `src/config.js` (one block per acquirer, like `config.razorpay`) and to
`.env.example` with **empty** values. The owner puts the real values in `.env`.

---

## 5. Inbound webhooks

The generic route `POST /webhooks/gateways/:gatewayCode` works for every registered client: it
reads the signature (and optional event id) from the headers the client declares in
`callbackHeaders`. Razorpay also has a named route, `POST /webhooks/razorpay`
(`src/modules/webhook/inboundRoute.js`, `controller.receiveRazorpayWebhook`) - add one for yours if
the acquirer needs a fixed URL.

What `webhookService.receiveGatewayCallback` does for you:

1. `verifyCallback(rawBody, signature)` - false: `401 WEBHOOK_SIGNATURE_INVALID`, nothing stored.
   `req.rawBody` holds the exact bytes (express.json `verify`).
2. `parseCallback(rawBody, { eventId })` - a throw: `400 VALIDATION_ERROR`.
3. `recordCallback(event)` - your chance to write `gateway_transactions`.
4. De-duplication on `(gatewayCode, eventId)` (`inbound_gateway_events`): a redelivery answers
   `DUPLICATE`.
5. `payment.*` -> `paymentService.applyGatewayEvent`, `refund.*` -> `refundService.applyGatewayEvent`;
   anything else -> `IGNORED`. Applying the same state twice is `ALREADY_FINAL` (`IGNORED`), so a
   webhook and the hosted checkout's completion can arrive in any order.
6. A capture reported for a payment PayFlow already failed or cancelled queues
   `payment.reverse_late_charge` (the charge is voided at the acquirer; the payment is never
   resurrected).

Answer `200` for `PROCESSED`, `DUPLICATE` and `IGNORED`; only real errors are 4xx / 5xx (the
acquirer will redeliver those).

---

## 6. The reconciliation source (`gateway_transactions`)

`gateway_transactions` is the acquirer's own record - what settlements are generated from and what
reconciliation compares PayFlow's books with. It must come from the acquirer, never from PayFlow's
guesses. Write it through `src/database/dbo/gatewayTransactionDBO.js`:

| Function | When | Razorpay |
|---|---|---|
| `recordOrder(record)` | the acquirer accepted a payment that nobody paid yet | after `POST /orders` (row `PENDING`, `gatewayRef` = order id) |
| `recordPayment(record)` | any time the acquirer reports a charge | after every `GET /orders/:id/payments`, capture, checkout read-back, webhook and sync (`gatewayPaymentRef` = `pay_...`, `fee`, `tax`, `amountRefunded`, `gatewayStatus`, `source`) |
| `recordRefund(record)` | any time the acquirer reports a refund | refund responses, refund webhooks, sync |

The DBO merges safely: statuses never move backwards (webhooks arrive out of order), amounts that
only grow keep their largest value, a second live charge on the same order gets its own row (found
as `DUPLICATE_GATEWAY`), and rows carrying a dev-injected `anomaly` are left alone.

Implement `syncTransactions(reqId, { from, to })` when the acquirer can list its transactions.
PayFlow calls it:

- from `POST /core/reconciliation/sync` (admin, per gateway: `SYNCED` / `SKIPPED` / `FAILED`),
- at the start of every reconciliation run (unless `syncFirst: false`; result in `summary.sync`),
- from the recurring job `reconciliation.sync_transactions` (hourly, last 48 hours).

Settlements (`POST /core/settlements/generate`) keep working unchanged from those rows: captured
payments (`amount`, `fee`) minus processed refunds.

---

## 7. A customer-facing step (hosted checkout)

If card / UPI entry has to happen in the acquirer's own UI in the browser, return `PENDING` with
`nextAction: { type: 'hosted_checkout' }` from `authorize`. The payment service stores
`nextAction: { type: 'redirect', url: '<PUBLIC_BASE_URL>/checkout/<paymentId>?token=...', expiresAt }`
(token: HMAC-signed, bound to the payment, `CHECKOUT_TOKEN_TTL_SEC`). The page and its
completion live in `src/modules/checkout` + `payflow_api/views/checkout`; today they speak
Razorpay Checkout. For another acquirer, add its widget to the view and its completion check
(signature + read-back) to `checkout/service.js`, following the Razorpay branch. The page's
Content-Security-Policy is built per response in `contentSecurityPolicy()` - allow the acquirer's
checkout domains only.

Set `autoCaptureAfterAuthorization` when the flow ends in an authorization that PayFlow must
capture for `captureMode: auto`, and `supportsPartialCapture = false` when the acquirer captures
the full authorized amount only.

An authorization the acquirer releases by itself (never captured) must show up in `fetchStatus`
as outcome `FAILED` with `gatewayStatus: VOIDED`: a capture that finds it, a panel sync and the
recurring `payment.sweep_authorized` job then move the payment `AUTHORIZED -> CANCELLED`
(`payment.cancelled`, no ledger posting) instead of leaving it `AUTHORIZED`.

---

## 8. Tests to write

No automated test may make a real network call: build an in-memory mock of the acquirer's HTTP API
and hand it to your client as `fetchImpl` (see `tests/fixtures/razorpayMock` and
`registerRazorpayMock()`), so the transport, auth, retries and mapping run for real.

1. **Client unit tests** (`gateways/<code>/<code>.test.js`): every status / error mapping,
   retryable vs decline classification, signatures (valid, tampered, missing, missing secret),
   settings (not configured, refused live keys), transport (auth header, GET retried, POST not,
   timeout vs network error, secrets absent from logs), every operation against the mock, idempotency
   (same attempt / refund id), and "timeout -> status check -> no double charge".
2. **Webhook tests**: valid, tampered, unsigned, duplicate event id, out of order with the
   checkout / API path, unsupported events answered `IGNORED`.
3. **Flow tests** (`tests/`): capture, partial / full refunds, pending refund resolved by the poll
   job, cancellation, timeouts resolved by `payment.resolve_timeout` / `payment.poll_status`,
   reconciliation sync and run, settlement from the acquirer's records.
4. **Not configured**: `/health`, `503 GATEWAY_NOT_CONFIGURED`, routing rejection, nothing on the network.
5. Keep `tests/openapiCoverage.test.js` green: document every new route in `src/docs/paths/`.

Tests that need several gateways (routing strategies, fallback, circuit breaker) use the simulated
**fixture** gateways (`tests/fixtures/simulatedGateway`, `registerSimulatedGateways()`); they are
never available to the application.

---

## 9. Razorpay reference (what the client relies on)

Confirmed against razorpay.com/docs (December 2026) where noted; the rest is from Razorpay's
published API behaviour and is listed so it can be checked with real test keys:

- Base `https://api.razorpay.com/v1`, HTTP Basic auth `key_id:key_secret`.
- Orders: `POST /orders` `{ amount (paise, min 100 for INR), currency, receipt (max 40, acts as an
  idempotency key), notes (max 15 keys) }`; `GET /orders?receipt=&from=&to=&count=&skip=` (confirmed);
  `GET /orders/:id/payments`. Order status `created` -> `attempted` -> `paid`.
- Payments: `GET /payments/:id`, `GET /payments?from&to&count&skip` (count max 100);
  `POST /payments/:id/capture { amount, currency }` - **the amount must equal the authorized
  amount** (confirmed); an already captured payment answers 400 ("already been captured").
  Status `created`, `authorized`, `captured`, `refunded`, `failed`; `captured` boolean; `fee` and
  `tax` in paise on captured payments; `error_code`, `error_description`, `error_source`,
  `error_step`, `error_reason` on failed ones. Uncaptured authorizations are refunded by Razorpay
  automatically (status `refunded`, `captured: false`): the client reports them `VOIDED`, and
  PayFlow cancels the payment (capture attempt, sync, or job `payment.sweep_authorized`).
- Refunds: `POST /payments/:id/refund { amount, speed: 'normal', notes, receipt }` with header
  `X-Refund-Idempotency` (>= 10 characters; same key + same body = same refund; confirmed);
  `GET /refunds/:id`, `GET /payments/:id/refunds`, `GET /refunds?from&to&count&skip`; status
  `pending`, `processed`, `failed`.
- Errors: `{ error: { code: BAD_REQUEST_ERROR | GATEWAY_ERROR | SERVER_ERROR, description, source,
  step, reason, metadata, field } }` (shape confirmed).
- Checkout: on success the browser receives `razorpay_payment_id`, `razorpay_order_id`,
  `razorpay_signature = hex HMAC_SHA256(order_id + "|" + razorpay_payment_id, key_secret)`.
  PayFlow opens Checkout with `retry: { enabled: false }`: one Razorpay payment per PayFlow payment.
- Webhooks: `X-Razorpay-Signature = hex HMAC_SHA256(raw body, webhook_secret)`, de-duplicate on
  `X-Razorpay-Event-Id`, events may arrive out of order (confirmed). Body
  `{ entity: 'event', event, contains, payload: { payment: { entity }, refund: { entity }, order: { entity } }, created_at }`.
- Rate limiting answers 429 (retried for idempotent requests, honouring `Retry-After` up to 5 s);
  5xx are treated as retryable gateway errors.
