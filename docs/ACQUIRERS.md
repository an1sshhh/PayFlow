# How to onboard an acquirer

PayFlow ships exactly one real acquirer: **Razorpay, in test mode** (`razorpay`). This guide is for
adding another one. Everything an acquirer needs lives behind one seam - a client class that
implements `IGatewayClient` - plus a gateway row, the credential fields each merchant fills in for
its own account, an inbound webhook and tests. The Razorpay client (`payflow-server/src/modules/payment/gateways/razorpay/`) is the worked
example throughout.

Nothing else in PayFlow knows which acquirer it talks to: routing ranks gateway rows, the payment
and refund services call the merchant's own client (`resolveMerchantClient(code, merchantId)`,
section 3.1) through `callGateway`, the webhook module asks that client to verify and parse
callbacks, settlements and reconciliation read `gateway_transactions`.

**Every merchant pays through its own account.** A merchant's acquirer entry (panel: merchant ->
PAY-IN acquirers; API `PUT /core/merchants/:merchantId/acquirers`) holds the merchant's keys,
encrypted at rest. Payments, captures, refunds, status polls, the hosted checkout and transaction
sync all use those keys; nothing falls back to another merchant's keys or to keys in `.env`.

**Using Razorpay itself.** Enter the merchant's Razorpay TEST keys (key id, key secret, webhook
secret) in that merchant's Razorpay acquirer entry, configure the entry's `webhookUrl` in that
Razorpay account's dashboard, and run a real test-mode payment through the hosted checkout as
described step by step in the README ("Razorpay (test mode): put in your keys and run a real test
payment"). `RAZORPAY_*` in `payflow-server/.env` are optional: the seed uses them for the demo
merchant's entry, and when set they serve the platform-level health probe and the legacy platform
webhook URL (section 5). Until then no real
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
| Credential fields a merchant fills in | Built-ins on the client plus `extraCredentialFields` on the gateway | `keyId` (public), `keySecret`, `webhookSecret` (secret) |
| Per-merchant client (decrypted keys, cached) | `withCredentials()` on the client, built by `gateways/merchantClients.js` | a new `RazorpayClient` on the merchant's keys |
| Mode, timeouts, optional platform keys (never logged) | `<code>/settings.js` + `src/config.js` + `.env` | `razorpay/settings.js`, `config.razorpay` |
| Code constant | `src/types/gatewayOutcome.js` (`GatewayCode`) | `GatewayCode.RAZORPAY = 'razorpay'` |
| Registration | `src/modules/payment/gateways/RegisterGateways.js` | `GatewayFactory.register('razorpay', new RazorpayClient())` |
| Gateway row (fees, limits, methods, currencies) | `DEFAULT_GATEWAYS` in `src/database/dbo/gatewayDBO.js` | inserted at boot |
| Inbound webhook (one URL per merchant) | `POST /webhooks/gateways/<code>/<merchantId>` (generic) or a named route in `src/modules/webhook/inboundRoute.js` | `POST /webhooks/razorpay/<merchantId>` |
| External side for reconciliation | `gateway_transactions` via `src/database/dbo/gatewayTransactionDBO.js` | written from responses, webhooks and `syncTransactions` |
| Customer-facing step (if any) | hosted checkout page `src/modules/checkout` | Razorpay Checkout |
| HTTP mock for tests | `tests/fixtures/<code>Mock/` | `tests/fixtures/razorpayMock/` |
| Tests | colocated `<code>.test.js` + flow tests | `razorpay.test.js`, `checkout.test.js`, `razorpayWebhook.test.js`, `tests/razorpay.test.js`, `tests/merchantAccounts.test.js`, `tests/razorpayNotConfigured.test.js` |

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
| `acquirerCode` | the acquirer's own raw status / error code behind the answer (one of your `acquirerStatusCodes`); `null` when the acquirer gave no answer (timeout, network error, a result PayFlow decides itself). The payment flow looks it up in the gateway's status mapping (CONTRACT 8.6). Set it on inbound events (`NormalizedGatewayEvent.acquirerCode`) too |
| `acquirerMessage` | the acquirer's own text about the answer (a decline description); stored as the payment's / refund's `supplierMessage` |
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
| `healthCheck(reqId)` | Cheap liveness probe `{ healthy, latencyMs, error, credentialsRejected? }`. Set `credentialsRejected: true` when the gateway refused the keys (401/403): a probe made with a merchant's keys then tries another merchant instead of counting a failure | authenticated `GET /orders?count=1` |
| `verifyCredentials(reqId, credentials)` | One authenticated read with a merchant's keys before they are saved: `{ ok }` or `{ ok: false, reason: REJECTED \| UNREACHABLE }` | `GET /payments?count=1` |
| `verifyCallback(rawBody, signatureHeader)` | Verify an inbound webhook over the **raw** body, constant time | hex HMAC-SHA256(raw body, the merchant's webhook secret) vs `X-Razorpay-Signature` |
| `parseCallback(rawBody, meta)` | Native body -> `NormalizedGatewayEvent` (`type` from `GatewayCallbackTypes`; anything else keeps a foreign type and is stored as IGNORED) | `payment.authorized/captured/failed`, `order.paid`, `refund.processed/failed`; event id from `X-Razorpay-Event-Id` (fallback: sha256 of the body) |

Optional methods (working defaults in `IGatewayClient`):

| Method / getter | Default | Override when | Razorpay |
|---|---|---|---|
| `static credentialFields` | `[]` (no merchant credentials) | each merchant brings its own account: `[{ key, label, secret, required, pattern?, help? }]` | `keyId`, `keySecret`, `webhookSecret` |
| `usesMerchantCredentials` | `credentialFields.length > 0` | never | `true` |
| `withCredentials(credentials, account)` | the registered instance itself | you declare `credentialFields`: return a NEW client on those values (section 3.1) | a new `RazorpayClient` with the registered one's transport options and `fetchImpl` |
| `isConfigured()` / `configurationStatus()` | `true` / `{ configured, status }` | credentials can be missing or refused | on a merchant client: false without keys, refuses `rzp_live_` keys and `RAZORPAY_MODE != test` unless `RAZORPAY_ALLOW_LIVE=true`. On the registered client: about the optional platform keys; `configurationStatus()` answers `{ configured: true, status: 'merchant credentials', mode, platformKeys, webhookSecretSet }` |
| `callbackHeaders` | `{ signature: 'x-gateway-signature', eventId: null }` | the acquirer signs with its own header | `x-razorpay-signature`, `x-razorpay-event-id` |
| `operationTimeoutMs` | `config.gateways.timeoutMs` + grace (`callGateway`'s hard deadline) | one operation makes several HTTP calls | `3 x RAZORPAY_TIMEOUT_MS + 2 s` |
| `autoCaptureAfterAuthorization` | `false` | the acquirer's customer flow ends in an authorization PayFlow must capture | `true` (job `payment.auto_capture` for `captureMode: auto`) |
| `supportsPartialCapture` | `true` | the acquirer captures the full authorized amount only: the payment service then refuses any other capture amount with `422 CAPTURE_AMOUNT_INVALID` before calling `capture` | `false` |
| `recordCallback(event)` | no-op | write the webhook's entities to `gateway_transactions` | `recordPayment` / `recordRefund` |
| `syncTransactions(reqId, { from, to })` | `null` (not supported) | the acquirer can list its transactions | `GET /payments` and `GET /refunds`, 100 per page |
| `checkoutMethodConfig(allowed)` | `null` (the acquirer's page is not restricted) | your hosted page can show only some methods: translate `AllowedCheckoutMethods { methods, banks: [{ code, name, acquirerCode }], wallets }` into the acquirer's page options (section 7). Called only with a non-empty `methods` | Checkout `config.display` (`razorpay/methods.js`) |
| `static defaultAcquirerCode(kind, code)` (STATIC: read through `GatewayFactory.clientClass(code)` when applying a merchant's payment answer; the instance method forwards to it) | `null` (the master code is used) | the acquirer names banks / wallets with its own codes: return yours for the seeded masters (`kind` `banks` / `wallets`); an `acquirerCode` set on the gateway's services always wins | `RAZORPAY_BANK_CODES` (`SBI` -> `SBIN`, `ICICI` -> `ICIC`, `AXIS` -> `UTIB`, `PNB` -> `PUNB_R` ...), `RAZORPAY_WALLET_CODES` (lower case) |
| `static acquirerStatusCodes` | `[]` | the acquirer reports raw status / error codes that staff should map onto platform status codes (`GET /core/gateways/integrations`, `PUT /core/gateways/:gatewayCode/status-mapping`) | payment and refund statuses, the API error codes and the failure reasons the mapper tells apart (`mapper.ACQUIRER_STATUS_CODES`) |
| `static defaultStatusMapping` | `[]` | you list `acquirerStatusCodes`: declare `[{ acquirerCode, statusCode }]` for **every** code, `statusCode` = a default status code (`DefaultStatusCode` in `src/types/statusMapping.js`, named after the payment / refund status). It is seeded at boot when the gateway has no mapping yet and must reproduce your client's own outcomes (a code whose result is a decline -> `FAILED`, ...), so a fresh install behaves exactly like the client. A code without a mapping keeps the client's outcome but records `STATUS_MAPPING_FAILED` and an activity warning on every payment | `mapper.DEFAULT_STATUS_MAPPING`: `created` / `pending` -> `PENDING`, `authorized` -> `AUTHORIZED`, `captured` -> `CAPTURED`, `refunded` -> `CANCELLED`, `failed` and every error code / failure reason -> `FAILED`, `processed` -> `PROCESSED` |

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
- **Secrets stay sealed.** A merchant's secrets are stored encrypted (`secretBox`, bound to the
  merchant and gateway) and are decrypted in ONE place, `gateways/merchantClients.js`, right before
  `withCredentials`. A client keeps them in non-enumerable properties, never in a result, log line,
  error message or `configurationStatus()` (`describe()` in `razorpay/settings.js` shows what may
  be displayed). Optional platform keys come only through `src/config.js`. Log requests and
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

Register the client whether or not any keys exist. `GatewayFactory.isConfigured(code)` is true for
a registered client that `usesMerchantCredentials` (each merchant brings its keys; whether one
merchant can use it is decided by its acquirer entry: routing rejects it with
`NO_MERCHANT_ACQUIRER` otherwise) and, for a client without credential fields, when
`isConfigured()`. An unconfigured client is reported by `/health` (`checks.gateways.<code>`), shown
in `GET /core/gateways` (`configuration`), skipped by the health-check job and rejected by routing
with `GATEWAY_NOT_CONFIGURED`. When **no** configured client exists at all,
`POST /api/v1/payments` answers `503 GATEWAY_NOT_CONFIGURED`.

### 3.1 Merchant clients: `withCredentials` and `merchantClients.js`

Every merchant-scoped call goes through the merchant's own client:

```js
const { resolveMerchantClient } = require('./gateways/merchantClients.js');
const resolution = await resolveMerchantClient('razorpay', payment.merchantId);
// { ok: true, client, account: { credentialId, fingerprint } }
// { ok: false, reason: NO_CLIENT | NO_MERCHANT | NO_ENTRY | DISABLED | NOT_VERIFIED | UNREADABLE | REFUSED, message }
```

- **Built** by `gateways/merchantClients.js`: the registered client for the code, the merchant's
  acquirer entry (must be `ACTIVE` and verified), its secrets opened there and handed to
  `registeredClient.withCredentials({ ...publicValues, ...secrets }, { merchantId, credentialId,
  fingerprint })`. A client that answers `isConfigured() === false` for those keys (e.g. a live key
  in test mode) gives `REFUSED`.
- **Cached** per (merchant, gateway) for `MERCHANT_CLIENT_TTL_MS` (60 s). Dropped at once when the
  merchant's acquirer list changes in this process (`acquirers.onCredentialsChanged`, fired after
  the commit for every saved or removed entry), when another client is registered for the code,
  and in any case after the TTL (other API processes). Failed resolutions are not cached.
- **Used** by `callGateway(code, operation, reqId, invoke, { merchantId, resolved })` - every
  authorize, capture, void, refund, `fetchStatus`, `fetchRefundStatus`, poll, sweep and sync - and
  by the hosted checkout (key id on the page, signature check, read-back). No usable credentials:
  the call is not made and the answer is `FAILED` `GATEWAY_UNAVAILABLE` (retryable) with
  `raw.merchantCredentials: 'UNAVAILABLE'`. It is never counted against the gateway's routing
  metrics or circuit, never decides a payment (a poll leaves it `PENDING`), and a refund is refused
  with `503 GATEWAY_UNAVAILABLE` before anything is reserved.
- **Account reference.** The payment, its attempt and its refunds keep `acquirerAccount =
  { credentialId, fingerprint }` (non-secret; fingerprint = `fp_` + 16 hex of sha256 over the code
  and the public values, `gateways/accountFingerprint.js`). When a follow-up finds another
  fingerprint (the merchant changed its key id), the call is still made with the CURRENT keys, and
  a payment event `ACQUIRER_ACCOUNT_CHANGED` (once per payment and new fingerprint) plus a warning
  log line are recorded. If the new keys belong to another account the acquirer answers "not
  found" and the normal rules apply.

Implement `withCredentials` when you declare `credentialFields`: return a NEW instance on the given
values (never mutate the registered one), keep the registered instance's transport options
(timeouts, retries, `fetchImpl` so tests stay on the mock), keep secrets non-enumerable, and tag the
records you write (`gateway_transactions.merchantId`) with `account.merchantId`.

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

- `fees` are **estimates** shown in routing's reasons (`percentBps` = basis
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
  `payflow-admin/src/app/shared/models/common.model.ts` so the list filters offer it too.

Credentials: declare them as `credentialFields`; each merchant's values are entered in its acquirer
entry and verified with `verifyCredentials` before they are saved. Settings that are not per
merchant (mode, timeouts, base URL, optional platform keys) go into `src/config.js` (one block per
acquirer, like `config.razorpay`) and `.env.example` with **empty** values.

---

## 5. Inbound webhooks

Each merchant's account sends its webhooks to its own URL, verified with that merchant's own
credentials. The URL is the `webhookUrl` of the merchant's acquirer entry
(`GET /core/merchants/:merchantId/acquirers`, shown with a copy button in the panel; built by
`src/modules/webhook/inboundUrls.js`):

- generic, for every client: `POST /webhooks/gateways/:gatewayCode/:merchantId`
- Razorpay's named route: `POST /webhooks/razorpay/:merchantId`
  (`src/modules/webhook/inboundRoute.js`, `controller.receiveMerchantRazorpayWebhook`)

Both read the signature (and optional event id) from the headers the client declares in
`callbackHeaders`. An unknown merchant, a merchant without usable credentials and a bad signature
all answer the same `401 WEBHOOK_SIGNATURE_INVALID`. An event may only touch that merchant's
payments and refunds: one about another merchant's is stored `IGNORED` (`MERCHANT_MISMATCH`) and
changes nothing (not even `gateway_transactions`).

The platform URLs without a merchant (`POST /webhooks/gateways/:gatewayCode`,
`POST /webhooks/razorpay`) stay for clients without credential fields. For a client that
`usesMerchantCredentials` they answer `404 ROUTE_NOT_FOUND` unless platform keys are configured
(Razorpay: `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` / `RAZORPAY_WEBHOOK_SECRET` in `.env`); then
they are verified with those and only touch payments made with the platform account or before
merchants had their own (`acquirerAccount` null) - anything else is `IGNORED` (`ACCOUNT_MISMATCH`).

What `webhookService.receiveGatewayCallback` does for you:

1. `verifyCallback(rawBody, signature)` on the merchant's client (or the registered one for a
   platform URL) - false: `401 WEBHOOK_SIGNATURE_INVALID`, nothing stored. `req.rawBody` holds the
   exact bytes (express.json `verify`).
2. `parseCallback(rawBody, { eventId })` - a throw: `400 VALIDATION_ERROR`.
3. The scope check above, then `recordCallback(event)` - your chance to write `gateway_transactions`.
4. De-duplication on `(gatewayCode, eventId)` (`inbound_gateway_events`; on a merchant URL the key
   is `<merchantId>:<eventId>`, so two accounts may reuse an id): a redelivery answers `DUPLICATE`.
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

For a client that `usesMerchantCredentials` the sync runs once per merchant with `ACTIVE`, verified
credentials, on that merchant's client (records tagged with the merchant); the gateway's result adds
them up (`SYNCED`, `FAILED` when one merchant's account could not be read - the others are still
synced - and `SKIPPED` with `no merchant credentials` when no merchant has any), with the
per-merchant results in `merchants[]`. Platform keys are never used for the sync.

The health-check job probes with the platform keys when they are configured, otherwise with one
merchant's `ACTIVE`, verified credentials; without either it reports `no merchant credentials` and
leaves the gateway's health unchanged (never `DOWN` for want of keys).

Settlements (`POST /core/settlements/generate`) keep working unchanged from those rows: captured
payments (`amount`, `fee`) minus processed refunds.

---

## 7. A customer-facing step (hosted checkout)

If card / UPI entry has to happen in the acquirer's own UI in the browser, return `PENDING` with
`nextAction: { type: 'hosted_checkout' }` from `authorize`. The payment service stores
`nextAction: { type: 'redirect', url: '<PUBLIC_BASE_URL>/checkout/<paymentId>?token=...', expiresAt }`
(token: HMAC-signed, bound to the payment, valid `CHECKOUT_TOKEN_TTL_SEC`, or until the payment's
`pendingExpiresAt` when the merchant's acquirer entry sets a `sessionTimeout`: CONTRACT.md 8.5). The page and its
completion live in `src/modules/checkout` + `payflow-server/views/checkout`; today they speak
Razorpay Checkout. For another acquirer, add its widget to the view and its completion check
(signature + read-back) to `checkout/service.js`, following the Razorpay branch. The page's
Content-Security-Policy is built per response in `contentSecurityPolicy()` - allow the acquirer's
checkout domains only.

**Methods on the page** (`../docs/CONTRACT.md` 8.8): the page computes the methods allowed for the
payment (merchant payment methods x the gateway's services x the declared method; bank / wallet
rows carry the acquirer's code) and merges `client.checkoutMethodConfig(allowed)` into the options
it gives the acquirer's script (the payment's own options win). Nothing allowed -> the page opens
unrestricted and records `CHECKOUT_METHODS_UNRESTRICTED`; never block a payment on this.

**Paid method**: put `paidMethod` (`ReportedPaidMethod`: `method` as a `PaymentMethod` or null,
`acquirerMethod`, your `bankCode` / `walletCode`, `cardNetwork`, `cardType`) on every
`GatewayResult` and `payment.*` `NormalizedGatewayEvent` whose answer names the method (null
otherwise). The payment flow maps the codes back to masters, stores `payment.paidMethod` and
records `PAID_METHOD_MISMATCH` when it differs from the declared / allowed methods; the outcome is
always kept.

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
4. **Not configured**: `/health`, routing rejection (`NO_MERCHANT_ACQUIRER` for a merchant without
   an entry), the platform webhook URL gone, health probe and sync skipped, nothing on the network.
5. **Per-merchant accounts** (`tests/merchantAccounts.test.js`): two merchants with different keys
   on the mock (`registerRazorpayMock({}, { accounts: [...] })`) - every call carries the merchant's
   own key id (`mock.calls[].keyId`), the cache is dropped after `PUT .../acquirers`, disabled
   credentials leave a payment `PENDING` with no other keys tried, webhooks verified per merchant
   (another merchant's secret rejected, another merchant's payment `IGNORED`), the account change
   event, the health probe and per-merchant sync.
6. Keep `tests/openapiCoverage.test.js` green: document every new route in `src/docs/paths/`.
7. **Status mapping**: every code in `acquirerStatusCodes` has a row in `defaultStatusMapping`, and
   a full payment and refund on the mock with the seeded defaults records only `STATUS_MAPPED`
   (`MATCHED`) entries (see `tests/statusMappingRazorpay.test.js` and
   `src/modules/gateway/statusMappingDefaults.test.js`).
8. **Checkout methods and paid method** (see `src/modules/checkout/checkoutMethods.test.js`): the
   options passed to the page match the allowed methods (merchant x services x declared method, in
   your codes), an empty set opens the page unrestricted with one `CHECKOUT_METHODS_UNRESTRICTED`
   event, `paidMethod` is stored from the completion / webhook / status read, and a different
   method or bank records `PAID_METHOD_MISMATCH` while the outcome stays.

Tests that need several gateways (routing strategies, fallback, circuit breaker) use the simulated
**fixture** gateways (`tests/fixtures/simulatedGateway`, `registerSimulatedGateways()`); they are
never available to the application.

---

## 9. Razorpay reference (what the client relies on)

Confirmed against razorpay.com/docs (December 2026) where noted; the rest is from Razorpay's
published API behaviour and is listed so it can be checked with real test keys:

- Super Admins can select Add payment endpoint in Acquirer configuration > Credential fields. Enter only trusted HTTPS API roots in the server's comma-separated `RAZORPAY_ALLOWED_BASE_URLS` and restart the API to offer additional choices. Selected endpoints receive merchant credentials. Keep previously selected endpoints approved until merchants have switched. Other custom fields are stored and passed to the integration. Using them in outbound requests requires explicit integration support.
- Base `https://api.razorpay.com/v1` (`RAZORPAY_API_BASE_URL`), HTTP Basic auth `key_id:key_secret`
  of the merchant's own account.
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
- Checkout method restriction (`razorpay/methods.js`; checked against razorpay.com/docs "Configure
  Payment Methods" - understand-configuration, sample-code, supported-methods - on 2026-12-18):
  `config: { display: { blocks: { payflow: { name: 'Pay with', instruments } }, sequence:
  ['block.payflow'], preferences: { show_default_blocks: false } } }`; instruments
  `{ method: 'card' }`, `{ method: 'upi' }`, `{ method: 'netbanking', banks: ['ICIC', ...] }`,
  `{ method: 'wallet', wallets: ['phonepe', ...] }`. Every block must be in `sequence`;
  `show_default_blocks: false` hides everything else. Bank codes of the seeded masters are
  Razorpay's "Supported Banks" codes (`SBIN`, `HDFC`, `ICIC`, `UTIB`, `KKBK`, `PUNB_R`, `BARB_R`,
  `CNRB`, `UBIN`, `BKID`, `IDIB`, `CBIN`, `IOBA`, `UCBA`, `IBKL`, `YESB`, `INDB`, `IDFB`, `FDRL`,
  `RATN`, `KVBL`; confirmed). Wallet codes are lower case (`phonepe`, `mobikwik`, `airtelmoney`,
  `amazonpay`, `jiomoney` confirmed); `paytm` and `freecharge` are NOT in Razorpay's current
  wallet list (they appear as UPI apps) - unverified whether an account can still have them.
  NOT verified with real test keys: how Checkout behaves when a listed bank / wallet is not enabled
  on the account (expected: the instrument is simply not shown).
- Paid method: the payment entity's `method` (`card`, `upi`, `netbanking`, `wallet`, `emi`,
  `cardless_emi`, `paylater` ...), `bank` (netbanking code), `wallet` (wallet code) and
  `card.network` (`Visa`, `MasterCard`, `RuPay`, `American Express`, `Diners Club`, `Maestro`,
  `Bajaj Finserv`) / `card.type` (`credit`, `debit`, `prepaid`). The card object comes with
  `GET /payments/:id?expand[]=card` (used by the checkout read-back) and, as far as we know,
  in webhook payloads (unverified); `GET /orders/:id/payments` (status reads) is not expanded, so
  a status read never blanks card details learnt earlier.
- Webhooks: `X-Razorpay-Signature = hex HMAC_SHA256(raw body, webhook_secret)`, de-duplicate on
  `X-Razorpay-Event-Id`, events may arrive out of order (confirmed). Body
  `{ entity: 'event', event, contains, payload: { payment: { entity }, refund: { entity }, order: { entity } }, created_at }`.
- Rate limiting answers 429 (retried for idempotent requests, honouring `Retry-After` up to 5 s);
  5xx are treated as retryable gateway errors.
