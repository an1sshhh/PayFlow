# How to onboard an acquirer

PayFlow ships exactly one real acquirer: **Razorpay, in test mode** (`razorpay`). This guide is for
adding another one. Everything an acquirer needs lives behind one seam - a client class that
implements `IGatewayClient` - plus a gateway row, the credential fields each merchant fills in for
its own account, status polling and tests. The Razorpay client (`payflow-server/src/modules/payment/gateways/razorpay/`) is the worked
example throughout.

The payment flow does not know which acquirer it talks to: routing ranks gateway rows, the payment
and refund services call the merchant's own client (`resolveMerchantClient(code, merchantId)`,
section 3.1) through `callGateway`, the checkout pages and the webhook module ask that client for
what is specific to it, settlements read `gateway_transactions`. Outside its own directory a new
acquirer touches only: the code constant (`src/types/gatewayOutcome.js`), one line in
`RegisterGateways.js`, its default row (`src/database/dbo/gatewayDBO.js`), a block in `src/config.js`
and `.env.example` if it has settings, and its partial in `views/checkout/acquirers/` if its form runs
in PayFlow's page.

**Every merchant pays through its own account.** A merchant's acquirer entry (panel: merchant ->
Acquirers; API `PUT /core/merchants/:merchantId/acquirers`) holds the merchant's keys,
encrypted at rest. Payments, captures, refunds, status polls, the hosted checkout and transaction
sync all use those keys; nothing falls back to another merchant's keys or to keys in `.env`.

**Using Razorpay itself.** As Super Admin, open Acquirer configuration > Credential fields and add
the required public `keyId` and secret `keySecret` fields. Existing forms may use `mid` for the key ID and `password` for the encrypted key secret. Enter the merchant's test keys in its
acquirer entry and run a test payment through the hosted checkout as
described step by step in the README ("Razorpay (test mode): put in your keys and run a real test
payment"). `RAZORPAY_*` in `payflow-server/.env` are optional: the seed uses them for the demo
merchant's entry, and when set they serve the platform-level health probe. Until then no real
Razorpay call has been made: everything was verified against `tests/fixtures/razorpayMock`, and the
behaviours in section 9 that are not marked "confirmed" are still to be checked with real keys.

---

## 1. The pieces at a glance

| Piece | Where | Razorpay |
|---|---|---|
| Client class (extends `IGatewayClient`) | `src/modules/payment/gateways/<code>/index.js` | `razorpay/index.js` - `RazorpayClient` |
| HTTP transport (auth, timeouts, retries, logging) | `<code>/transport.js` | `razorpay/transport.js` |
| Mapping native -> normalized (pure, unit-tested) | `<code>/mapper.js` | `razorpay/mapper.js` |
| Checkout signatures | `<code>/signature.js` | `razorpay/signature.js` |
| Credential fields a merchant fills in | Manually configured `extraCredentialFields` on the gateway | `keyId` (public), `keySecret` (secret) |
| Per-merchant client (decrypted keys, cached) | `withCredentials()` on the client, built by `gateways/merchantClients.js` | a new `RazorpayClient` on the merchant's keys |
| Mode, timeouts, optional platform keys (never logged) | `<code>/settings.js` + `src/config.js` + `.env` | `razorpay/settings.js`, `config.razorpay` |
| Code constant | `src/types/gatewayOutcome.js` (`GatewayCode`) | `GatewayCode.RAZORPAY = 'razorpay'` |
| Registration | `src/modules/payment/gateways/RegisterGateways.js` | `GatewayFactory.register('razorpay', new RazorpayClient())` |
| Gateway row (fees, limits, methods, currencies) | `DEFAULT_GATEWAYS` in `src/database/dbo/gatewayDBO.js` | inserted at boot |
| Inbound callback | Optional for clients that implement verification | Razorpay polls for status |
| Source of settlements | `gateway_transactions` via `src/database/dbo/gatewayTransactionDBO.js` | written from API responses and `syncTransactions` |
| Customer-facing step (if any) | hosted page hooks (`<code>/checkout.js`) + `views/checkout/acquirers/<code>.ejs`, or a redirect to the acquirer's page (section 7) | `razorpay/checkout.js`, `acquirers/razorpay.ejs` |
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
| `nextAction` | `PENDING` only: `{ type: 'hosted_checkout' }` sends the customer to PayFlow's hosted page; the payment service turns it into `{ type: 'redirect', url, expiresAt }` with a signed link. `{ type: 'redirect', url }` sends the customer to the acquirer's own page. Nothing else is accepted (section 7) |
| `latencyMs`, `raw` | timing; a small native summary (never secrets, never full card data) |

**Never throw** for acquirer-level problems - return `FAILED` or `TIMEOUT`. An unexpected
exception (or an answer without a known `outcome`) is caught by `callGateway`: for `authorize` it
becomes `TIMEOUT`, because the acquirer may have taken the payment (the resolve job asks
`fetchStatus` and voids a charge it finds), for every other operation a retryable `GATEWAY_ERROR`.
Your client should not rely on that.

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
| `authorize(reqId, { paymentId, attemptId, merchantId, amount, currency, method, capture, returnUrl, customer, description, orderId, ... })` | Start (and with `capture` capture) a payment. **Idempotent on `attemptId`.** `returnUrl` is for acquirers with their own page (section 7.2); `customer`, `description` and `orderId` are the merchant's (may be null). Never log `customer` | `POST /orders` (amount in paise, `receipt` = attempt id, PayFlow ids in `notes`) -> `PENDING` + `nextAction: hosted_checkout`; a repeated attempt answers from the existing order. Card / UPI entry happens later in the browser |
| `capture(reqId, { gatewayRef, amount, currency })` | Capture an authorization | finds the authorized payment of the order (`GET /orders/:id/payments`), `POST /payments/:id/capture`. Already captured -> answered from its state (no second capture). Razorpay captures the full amount only (`supportsPartialCapture` false: PayFlow never asks for less). No authorized payment -> `FAILED` `INVALID_STATE` with the order's `gatewayStatus` (`VOIDED` when Razorpay released the authorization) |
| `voidPayment(reqId, { gatewayRef })` | Make sure nothing is (or stays) charged. `SUCCESS` = PayFlow may mark the payment cancelled. A void that creates a refund at the acquirer must record it with `reversal: true` (section 6) | Razorpay has **no void**: an authorized payment is left alone (PayFlow never captures it; Razorpay releases it automatically); a payment Razorpay captured on its own is reversed with a full refund (`X-Refund-Idempotency: void_<id>`). Documented as a PayFlow-side cancellation |
| `refund(reqId, { refundId, gatewayRef, amount, ... })` | Refund (part of) a capture. **Idempotent on `refundId`.** | `POST /payments/:id/refund` with `X-Refund-Idempotency: <refundId>`, `receipt` and `notes.payflow_refund_id`; pending / processed / failed mapped |
| `fetchStatus(reqId, { gatewayRef \| attemptId \| paymentId })` | The acquirer's truth about a payment (pending poll, timeout resolution, sync) | `GET /orders/:id/payments` (order found by `gatewayRef`, by the attempt's row, or by `GET /orders?receipt=<attemptId>`); the deciding payment: captured > authorized > released > in progress > failed |
| `fetchRefundStatus(reqId, { gatewayRefundRef \| refundId, gatewayRef })` | The acquirer's truth about a refund | `GET /refunds/:id`, or the payment's refunds matched on `notes.payflow_refund_id` |
| `healthCheck(reqId)` | Cheap liveness probe `{ healthy, latencyMs, error, credentialsRejected? }`. Set `credentialsRejected: true` when the gateway refused the keys (401/403): a probe made with a merchant's keys then tries another merchant instead of counting a failure | authenticated `GET /orders?count=1` |
| `verifyCredentials(reqId, credentials)` | One authenticated read with a merchant's keys before they are saved: `{ ok }` or `{ ok: false, reason: REJECTED \| UNREACHABLE }` | `GET /payments?count=1` |
| `verifyCallback` / `parseCallback` | Verify and normalize callbacks for integrations that support them | Razorpay uses polling |

Optional methods (working defaults in `IGatewayClient`):

| Method / getter | Default | Override when | Razorpay |
|---|---|---|---|
| `static checkCredentialFields(fields)` | `null` | validate storage policy for manually configured keys | `keyId` public, `keySecret` secret |
| `static accountIdentity(publicValues)` | every public value | the public values that say which account this is; changing them is refused while payments are open | the key id |
| `static get secretCredentialFields` | `[]` | field keys that are always secret | `password` |
| `static get approvedBaseUrls` | `[]` | base URLs a merchant may pick in an `apiBaseUrl` field | `RAZORPAY_API_BASE_URL` and the allowed ones |
| `usesMerchantCredentials` | `false` | each merchant brings its own account | `true` |
| `withCredentials(credentials, account)` | the registered instance itself | you use merchant credentials: return a NEW client on those values (section 3.1) | a new `RazorpayClient` with the registered one's transport options and `fetchImpl` |
| `isConfigured()` / `configurationStatus()` | `true` / `{ configured, status }` | credentials can be missing or refused | on a merchant client: false without keys, refuses `rzp_live_` keys and `RAZORPAY_MODE != test` unless `RAZORPAY_ALLOW_LIVE=true`. On the registered client: about the optional platform keys; `configurationStatus()` answers `{ configured: true, status: 'merchant credentials', mode, platformKeys }` |
| `supportsCallbacks` | `true` by default | Set to `false` for polling-only clients | `false` |
| `operationTimeoutMs` | `config.gateways.timeoutMs` + grace (`callGateway`'s hard deadline) | one operation makes several HTTP calls | `3 x RAZORPAY_TIMEOUT_MS + 2 s` |
| `autoCaptureAfterAuthorization` | `false` | the acquirer's customer flow ends in an authorization PayFlow must capture | `true` (job `payment.auto_capture` for `captureMode: auto`) |
| `supportsPartialCapture` | `true` | the acquirer captures the full authorized amount only: the payment service then refuses any other capture amount with `422 CAPTURE_AMOUNT_INVALID` before calling `capture` | `false` |
| `canChargeAfterClose` | `true` | the acquirer guarantees that nothing is charged once `voidPayment` answered: return `false`. With `true`, PayFlow asks `fetchStatus` about a payment it closed (`FAILED` / `CANCELLED` from `PENDING` or `AUTHORIZED`) every 5 minutes for 24 hours and reverses a charge it finds. Keep the default when unsure: a callback can get lost too | `true` (default): an order stays payable after PayFlow closed the payment |
| `callbackHeaders` | `{ signature: 'x-gateway-signature', eventId: null }` | your callbacks use other header names; `extra: ['x-acquirer-timestamp']` hands more headers to `verifyCallback` / `parseCallback` as `meta.headers` (lower-case names) | default (no callbacks) |
| `static checkoutView`, `hostedCheckoutPage(request)`, `verifyCheckoutCompletion(reqId, request)` | `null` / throw | the customer pays in PayFlow's hosted page: all three (section 7.1) | `'razorpay'`, `razorpay/checkout.js` |
| `recordCallback(event)` | no-op | Persist verified callback records when supported | Razorpay records API responses |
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
  (`verifyCheckoutCompletion`), and its amount and currency are compared with the payment again in
  `src/modules/checkout/service.js`. A customer returning from the acquirer's page proves nothing: it
  only makes PayFlow ask `fetchStatus`.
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
`listConfiguredCodes`, `listClients`, `unregister`, `clear`. `register` throws, so the server does
not start, when the client leaves out a required method: `authorize`, `capture`, `voidPayment`,
`refund`, `fetchStatus`, `fetchRefundStatus`, `healthCheck`; `verifyCallback` and `parseCallback`
unless `supportsCallbacks` is false; `withCredentials` and `verifyCredentials` when it
`usesMerchantCredentials` (the default `withCredentials` would give every merchant the same shared
client); both checkout hooks when it has a `checkoutView`. Request validation accepts a gateway
code only when a client is registered for it (`src/schema/common.js`).

Register the client whether or not any keys exist. `GatewayFactory.isConfigured(code)` is true for
a registered client that `usesMerchantCredentials` (each merchant brings its keys; whether one
merchant can use it is decided by its acquirer entry: routing rejects it with
`NO_MERCHANT_ACQUIRER` otherwise) and, for a client without merchant accounts, when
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
  and the client's `accountIdentity(publicValues)`, `gateways/accountFingerprint.js`). When a follow-up finds another
  fingerprint (the merchant changed its key id), the call is still made with the CURRENT keys, and
  a payment event `ACQUIRER_ACCOUNT_CHANGED` (once per payment and new fingerprint) plus a warning
  log line are recorded. If the new keys belong to another account the acquirer answers "not
  found": on a capture, void or status read that decides nothing (`FAILED` `GATEWAY_UNAVAILABLE`,
  `raw.accountChanged`). A client whose void answers `SUCCESS` for an unknown transaction must set
  `raw.orderUnknown: true`. Saving the acquirer list refuses another account while open payments
  or pending refunds use the stored one, or a charge on it still has to be given back
  (`409 ACQUIRER_ACCOUNT_IN_USE`).

Implement `withCredentials` when you use merchant credentials: return a NEW instance on the given
values (never mutate the registered one), keep the registered instance's transport options
(timeouts, retries, `fetchImpl` so tests stay on the mock), keep secrets non-enumerable, and tag the
records you write (`gateway_transactions.merchantId`) with `account.merchantId`.

### 3.2 Credentials-only acquirers (created from the panel) versus code-backed integrations

There are two kinds of acquirer:

- **Code-backed**: a client class in `gateways/<code>/` registered in `RegisterGateways.js`, as
  this guide describes. Only these take payments.
- **Credentials-only**: created at runtime by a Super Admin: in the panel with Acquirer
  configuration > Create acquirer (code, name, description; the credential fields are then added
  in the acquirer's Credential fields dialog), or with `POST /core/gateways`
  `{ code, name, description?, extraCredentialFields? }` (`docs/CONTRACT.md` 13.6). No code is
  written. The gateway row carries `credentialsOnly: true` and is served by the generic
  `CredentialsOnlyClient` (`gateways/credentialsOnly/index.js`). It exists so that the acquirer's
  credential fields can be defined and each merchant's values collected and stored (secrets
  sealed) before, or without, an integration.

A credentials-only acquirer can never take a payment, be routed, be health-probed over the network
or be synced, whatever is set on its row: `GatewayFactory.isConfigured(code)` is false for it
(routing: `GATEWAY_NOT_CONFIGURED`; the health job skips it), a merchant's entry for it is stored
without verification (`verifiedAt: null`, so never routable), and the generic client answers every
operation locally with `FAILED` / `GATEWAY_UNAVAILABLE`. The registry is per process: the process
that created the acquirer registers its client at once, other API processes at their next boot
(`registerCredentialsOnlyGateways()` in `src/index.js`); until then they still never probe it
(the row's `credentialsOnly` decides). The codes `options`, `integrations`, `registered`,
`configured` and `constructor` are reserved. Values are single-line when typed in the panel: a
multi-line value (a PEM key, up to 4096 characters) has to be sent with
`PUT /core/merchants/:merchantId/acquirers`.

**Turning one into a real integration** means writing the client and registering it, exactly as
for any other acquirer:

1. Write `gateways/<code>/index.js` (sections 2 to 7) with the SAME code as the existing row, and
   read the merchant's values under the field keys already defined on the row
   (`withCredentials(credentials)`), so that what merchants entered keeps working.
2. Register it in `RegisterGateways.js`. A code-backed client always wins over the generic one for
   the same code: `registerCredentialsOnlyGateways()` only fills codes that have no client, and
   `POST /core/gateways` refuses a code that already has one (`409 GATEWAY_ALREADY_EXISTS`).
3. The existing row is kept (`ensureDefaultGateways()` never overwrites a row). Set its methods,
   currencies, fees and `enabled` with `PATCH /core/gateways/:code`, and set `credentialsOnly` to
   `false` on the row with a one-off migration (the field cannot be patched through the API; it is
   informational once a real client is registered, but the panel shows it).
4. Merchants' stored entries are unverified: each is verified by your `verifyCredentials()` the
   next time it is saved (`PUT /core/merchants/:merchantId/acquirers`), and is routable from then.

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
  the acquirer reports on the capture (`GatewayResult.fee`) - that is what the ledger
  and settlements use. Razorpay's standard domestic rate is 2 % + 18 % GST on the fee = 236 bps.
- Routing eligibility, in order (`src/modules/routing/engine.js`): excluded by request, disabled,
  **not configured**, not enabled for the merchant, blocked / not allowed by a rule, method,
  currency, amount limits, health `DOWN`, circuit `OPEN`.
- Admins edit name, priority, methods, currencies, fees and limits in the panel
  (`PATCH /core/gateways/:code`).
- Panel: the new row (with its `configuration` state) appears on Gateway Configuration and in the
  routing pickers and list filters on its own (`GET /core/gateways`). No panel change is needed.

Credentials: configure the fields in the panel as Super Admin. each merchant's values are entered in its acquirer
entry and verified with `verifyCredentials` before they are saved. Settings that are not per
merchant (mode, timeouts, base URL, optional platform keys) go into `src/config.js` (one block per
acquirer, like `config.razorpay`) and `.env.example` with **empty** values.

---

## 5. Inbound webhooks

Razorpay sets `supportsCallbacks = false`. The API polls its orders and refunds using the merchant credentials. For another integration that supports verified callbacks, use `POST /webhooks/gateways/:gatewayCode/:merchantId`. Its client must verify the raw body and reject invalid requests before parsing. The platform route is `POST /webhooks/gateways/:gatewayCode` for clients that support platform callbacks.

What `webhookService.receiveGatewayCallback` does for you:

1. `verifyCallback(rawBody, signature, meta)` on the merchant's client (or the registered one for a
   platform URL) - false: `401 WEBHOOK_SIGNATURE_INVALID`, nothing stored. `req.rawBody` holds the
   exact bytes (express.json `verify`). `meta` = `{ eventId, headers }`: only the headers the client
   declares in `callbackHeaders`.
2. `parseCallback(rawBody, meta)` - a throw: `400 VALIDATION_ERROR`.
3. The merchant and account scope check, then `recordCallback(event)` - your chance to write `gateway_transactions`.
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

## 6. The acquirer's records (`gateway_transactions`)

`gateway_transactions` is the acquirer's own record - what settlements are generated from. It must come from the acquirer, never from PayFlow's
guesses. Write it through `src/database/dbo/gatewayTransactionDBO.js`:

| Function | When | Razorpay |
|---|---|---|
| `recordOrder(record)` | the acquirer accepted a payment that nobody paid yet | after `POST /orders` (row `PENDING`, `gatewayRef` = order id) |
| `recordPayment(record)` | any time the acquirer reports a charge | after every `GET /orders/:id/payments`, capture, checkout read-back and sync (`gatewayPaymentRef` = `pay_...`, `fee`, `tax`, `amountRefunded`, `gatewayStatus`, `source`) |
| `recordRefund(record)` | any time the acquirer reports a refund. **`reversal: true` on every refund that `voidPayment` created**, in its answer and in `syncTransactions` (recognise it by the receipt or note you gave it): it has no PayFlow refund, and without the flag the sync reports it as made in the acquirer's dashboard (`EXTERNAL_REFUND_DETECTED`) | refund responses, status polls, sync; reversals carry the receipt `void_<id>` |

The DBO merges safely: statuses never move backwards (responses can arrive out of order), amounts that
only grow keep their largest value, and a second live charge on the same order gets its own row.

Implement `syncTransactions(reqId, { from, to })` when the acquirer can list its transactions.
The recurring job `reconciliation.sync_transactions` (`src/modules/settlement/jobs.js`) calls it every hour
for the last 48 hours; per gateway the result is `SYNCED`, `SKIPPED` or `FAILED`.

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

## 7. A customer-facing step

`authorize` answers `PENDING` with a `nextAction` when the customer has to act in a browser. There
are two kinds; the merchant sees `{ type: 'redirect', url, expiresAt }` in both. Any other `type`, or
a `redirect` without a valid `url`, is a fault of the client: it is logged as an error, the attempt
is reversed (`voidPayment`, or the resolve job) and the payment fails with `GATEWAY_ERROR`. The late-charge watch
(`canChargeAfterClose`) then covers a customer who approves it anyway.

### 7.1 The acquirer's form in PayFlow's page (`hosted_checkout`)

Return `nextAction: { type: 'hosted_checkout' }`. The payment service turns it into a signed link to
`<PUBLIC_BASE_URL>/checkout/<paymentId>?token=...` (valid `CHECKOUT_TOKEN_TTL_SEC`, or until the
payment's `pendingExpiresAt` when the merchant's acquirer entry sets a `sessionTimeout`: CONTRACT.md
8.5). `src/modules/checkout` serves the page and knows no acquirer; you bring (Razorpay:
`razorpay/checkout.js` and `views/checkout/acquirers/razorpay.ejs`):

1. `static checkoutView = '<code>'`: the name of your partial `views/checkout/acquirers/<code>.ejs`.
   It gets your `data` as `acquirer`, loads your script (`nonce="<%= nonce %>"` on every script) and
   uses `window.payflowCheckout` of the page: `start(open)` opens your form now and on every click of
   the pay button, never after the link expired; `dismissed()` when the customer closed it;
   `unavailable()` when your script did not load. It posts the answer to
   `/checkout/<paymentId>/complete` with the `token`, or `status=failed` for a failure.
2. `hostedCheckoutPage({ payment, merchantName, restriction })` -> `{ testMode, data, csp }`. Public
   values only. `csp` lists the origins your form needs, per directive; everything else is blocked.
3. `verifyCheckoutCompletion(reqId, { payment, fields })` -> `{ ok: true, event }`, or
   `{ ok: false, rejected: { code, message, details } }` (not proven: 400 page), or
   `{ ok: false, unreadable: { code, message } }` (genuine, but the acquirer cannot be read right now:
   the poll finishes it). Check the signature first, then read the payment back. The checkout service
   compares gateway, reference, amount and currency of `event` with the payment once more.

### 7.2 The acquirer's own page (`redirect`)

Return `nextAction: { type: 'redirect', url }` with the acquirer's page, and give the acquirer
`request.returnUrl` as the place to send the customer back. That is PayFlow's own return route,
`GET` or `POST /checkout/:paymentId/return?token=...`, never the merchant's URL. Send it unchanged.

When the customer comes back, PayFlow checks the token, ignores everything else in the request and asks
`fetchStatus`. A final answer moves the payment (with automatic capture when
`autoCaptureAfterAuthorization`) and the customer goes on to the merchant's `returnUrl`; without one
the customer sees "being confirmed" and the status poll finishes the payment. So `fetchStatus` must be
right; the client has no return code of its own to write. The token stays valid for 3 days so that a
late customer still gets back to the merchant, and it opens nothing but this route.

Worked example: `tests/fixtures/redirectGateway` and `tests/redirectAcquirer.test.js`.

### 7.3 Both kinds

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
2. **Callback tests for supporting clients**: valid, tampered, unsigned, duplicate event id, out of order with the
   checkout / API path, unsupported events answered `IGNORED`.
3. **Flow tests** (`tests/`): capture, partial / full refunds, pending refund resolved by the poll
   job, cancellation, timeouts resolved by `payment.resolve_timeout` / `payment.poll_status`,
   transaction sync, settlement from the acquirer's records. When a void creates a refund: reverse a
   late charge, sync, and check that no `EXTERNAL_REFUND_DETECTED` event appears.
4. **Not configured**: `/health`, routing rejection (`NO_MERCHANT_ACQUIRER` for a merchant without
   an entry), health probe and sync skipped, nothing on the network.
5. **Per-merchant accounts** (`tests/merchantAccounts.test.js`): two merchants with different keys
   on the mock (`registerRazorpayMock({}, { accounts: [...] })`) - every call carries the merchant's
   own key id (`mock.calls[].keyId`), the cache is dropped after `PUT .../acquirers`, disabled
   credentials leave a payment `PENDING` with no other keys tried, the account change
   event, the health probe and per-merchant sync.
6. Keep `tests/openapiCoverage.test.js` green: document every new route in `src/docs/paths/`.
7. **Status mapping**: every code in `acquirerStatusCodes` has a row in `defaultStatusMapping`, and
   a full payment and refund on the mock with the seeded defaults records only `STATUS_MAPPED`
   (`MATCHED`) entries (see `tests/statusMappingRazorpay.test.js` and
   `src/modules/gateway/statusMappingDefaults.test.js`).
8. **Checkout methods and paid method** (see `src/modules/checkout/checkoutMethods.test.js`): the
   options passed to the page match the allowed methods (merchant x services x declared method, in
   your codes), an empty set opens the page unrestricted with one `CHECKOUT_METHODS_UNRESTRICTED`
   event, `paidMethod` is stored from the completion / status read, and a different
   method or bank records `PAID_METHOD_MISMATCH` while the outcome stays.
9. **Return from the acquirer's page** (section 7.2; see `tests/redirectAcquirer.test.js`): success,
   failure, still pending, a forged status in the query, the same return twice.

Tests that need several gateways (routing strategies, fallback, circuit breaker) use the simulated
**fixture** gateways (`tests/fixtures/simulatedGateway`, `registerSimulatedGateways()`); they are
never available to the application.

---

## 9. Razorpay reference (what the client relies on)

Confirmed against razorpay.com/docs (December 2026) where noted; the rest is from Razorpay's
published API behaviour and is listed so it can be checked with real test keys:

- Super Admins can add a public field with the key `apiBaseUrl` in Acquirer configuration > Credential fields. Enter only trusted HTTPS API roots in the server's comma-separated `RAZORPAY_ALLOWED_BASE_URLS` and restart the API to offer additional choices. Selected endpoints receive merchant credentials. Keep previously selected endpoints approved until merchants have switched. Other custom fields are stored and passed to the integration. Using them in outbound requests requires explicit integration support.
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
  `GET /payments/:id?expand[]=card` (used by the checkout read-back) and `GET /orders/:id/payments` (status reads) is not expanded, so
  a status read never blanks card details learnt earlier.
- Rate limiting answers 429 (retried for idempotent requests, honouring `Retry-After` up to 5 s);
  5xx are treated as retryable gateway errors.
