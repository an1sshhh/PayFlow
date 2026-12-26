# PayFlow Host Page — Architecture & Flow

> A guide to the structure, conventions, and runtime flow of the PayFlow host-page
> service. Start here if you are new to the codebase.

---

## 1. What this service is

`payflow_hostpage_js` is the **PayFlow** payment host-page and checkout backend. It does three jobs:

1. **Serves the public marketing website and developer docs** (EJS-rendered pages under `/`, `/docs/*`).
2. **Hosts the checkout / payment pages** that customers land on (EJS host pages such as the card-token, seamless, and 3DS pages).
3. **Exposes the payment APIs** — create intent, process payment, capture, refund, status check, payouts, reports, points redemption — and orchestrates **40+ payment acquirers** behind a common interface.

It is a **Node.js + Express** monolith backed by **MongoDB (Mongoose)**, organised into feature modules.

---

## 2. Tech stack

| Concern | Choice |
|---|---|
| Runtime / framework | Node.js, Express |
| Database | MongoDB via Mongoose |
| View engine | EJS (`ejs.renderFile`) |
| Validation | Zod and Joi (per module) |
| Auth (merchant) | `mid` + `password` headers, validated against the merchant collection |
| Crypto | RSA + AES helpers (`shared/utils/crypt.js`, `crypto.js`, `node-jose`) for request/response encryption; checkout request bodies use public-key JWE (`shared/utils/checkoutCrypto.js`) |
| Logging | Winston (daily rotate) via a pluggable logger abstraction |
| Caching | In-process `node-cache` with preload at boot |
| HTTP client | axios (with request/response logging wrappers) |
| Security | helmet-style headers, `hpp`, CORS allow-list, CSP, optional rate limiting |
| Build | `build.js` (custom) + `cpx` asset copy into `dist/` |
| Tests | Jest |

---

## 3. Top-level layout

```
.
├── src/                      # all application code
│   ├── index.js              # process entry: start server, connect DB, preload cache
│   ├── app.js                # Express app: middleware pipeline + route mounting
│   ├── config.js             # env-driven config (DB per environment, keys, CSP, …)
│   ├── core/                 # ApiResponse / ApiError (standard response envelope)
│   ├── middleware/           # cross-cutting request middleware (auth, validation, logging)
│   ├── modules/              # feature modules (route → controller → service)
│   ├── database/             # Mongoose connection + models
│   ├── schema/               # request validation schemas (Zod/Joi) + tests
│   ├── shared/               # utils, loggers, crypto, axios wrappers, email
│   ├── cache/                # node-cache wrapper + preload
│   └── types/                # enums (HTTP status codes, etc.)
├── views/                    # EJS templates (marketing site, host pages, docs)
│   ├── v4/                   # developer documentation pages (docs/*)
│   └── partials/, v2/, v6/   # shared partials and site variants
├── public/                   # static assets (css, js, images)
├── dist/                     # build output (git-ignored; produced by `npm run build`)
├── build.js / build.sh       # build scripts
└── docs/                     # this document
```

### Module anatomy (the core convention)

Almost every feature under `src/modules/<name>/` follows the same shape:

| File | Responsibility |
|---|---|
| `route.js` | Declares Express routes and wires middleware → controller handlers. |
| `controller.js` | HTTP-layer glue: read `req`, call validators, invoke the service, shape the response via `ApiResponse`. No business logic / DB work. |
| `service.js` | Business logic + database access. Returns plain `{ success, statusCode, message, data }` objects. |
| (schema) | Request validation lives either alongside the module or in `src/schema/`. |

Example to read first: **`src/modules/report/`** (`route.js` → `controller.js` → `service.js`, with validation in `src/schema/customReport.js`). It is small and demonstrates the pattern cleanly.

Larger modules add helper files alongside the three core ones. The **payment** module, for instance, has `util.js` (rule engine / acquirer-attempt / success handling helpers), `order_calculations.js` (amount/fee/surcharge math), `payout.js`, and `types.js` (enums) in addition to `route.js`, `controller.js`, and `service.js`.

---

## 4. Boot sequence

`src/index.js`:

1. `app.listen(port)` — start the HTTP server (`port` from config/env).
2. `Database.connect()` — connect Mongoose using the environment-specific DB config.
3. `preloadCache()` — warm the in-process cache.
4. Register `SIGINT` / `SIGTERM` handlers for graceful shutdown (close server → disconnect DB).

`src/app.js` builds the Express app and is imported by `index.js`. Notably it calls **`registerAcquirers()` at module load** so the acquirer registry is populated before any request is served.

> Note: `app.js` sets `console.log = function(){}` — `console.log` is silenced in this app; use the Winston logger for output.

---

## 5. Request lifecycle (middleware pipeline)

Order of global middleware in `app.js`:

1. `express.json()` / `express.urlencoded()` — body parsing, **20kb limit**.
2. `hpp()` — HTTP parameter pollution protection.
3. `securityHeaders` (`middleware/securityHeader.js`) — CSP and security headers (driven by `config.defaultSecuritySettings`, optionally loaded from DB).
4. `centralizedLogger` (`middleware/logger.js`) — per-request logging.
5. View engine setup (EJS) + static file serving from `public/`.
6. A dedicated handler for the Apple Pay domain-association file (`/.well-known/apple-developer-merchantid-domain-association.txt`), served from the `APPLE_PAY_DOMAIN_ASSOCIATION` env var.
7. **Route mounts** (see §6).
8. `apiErrorHandler` (`core/ApiResponse.js`) — terminal error handler that converts thrown `ApiError`s into the standard JSON envelope.

Rate limiting (`express-rate-limit`) is present but currently commented out.

### Response envelope

All API responses go through `core/ApiResponse.js`:

- `ApiResponse.success(res, data, message, statusCode)` → `{ success, statusCode, message, data, requestId }`
- `ApiResponse.error(res, error, requestId)` → `{ success, statusCode, message, details, requestId }`
- `ApiResponse.render(res, view, viewData)` → render an EJS view with the standard payload merged in
- `ApiResponse.redirect` / `urlRender` / `created`

Errors are raised as `ApiError` (`core/ApiError.js`) — e.g. `ApiError.badRequest(...)`, `ApiError.unauthorized(...)`, `ApiError.internal(...)` — and normalised by the global handler.

---

## 6. Route map

Mounted in `app.js`:

| Mount | Module | Purpose |
|---|---|---|
| `/` | `modules/website` | Marketing site pages + `/docs/*` developer documentation (EJS). |
| `/webpage` | `modules/webpage` | Host/checkout page rendering. |
| `/test` | `modules/test` | Test endpoints. |
| `/health` | `modules/health` | Health check. |
| `/api` | `modules/order` | Main merchant-facing API (intent, capture, refund, status, save-card, subscriptions, points). |
| `/api` | `modules/report` | Custom report + custom refund report. |
| `/api` | `modules/checkout` | `GET /api/checkout/public-key` — public JWK, `kid` and server time for checkout payload encryption. |
| `/core` | `modules/payment` | Payment processing internals: capture, payment response, acquirer webhooks, hosted-page processing, quick links. |
| `/assets` | `modules/siteconfig` | Site/asset config. |
| `/payoutapi` | `modules/payout` | Payout / fund transfer APIs. |

### Key `/api` endpoints (`modules/order/route.js`)

- `POST /api/payment/intents` — create a payment intent (chain: `validateMerchant` → `validateIntent` → `validateMerchantHash` → `createIntent`).
- `POST /api/intent/check/status` — status check.
- `POST /api/payment/capture` — capture / process an order.
- `POST /api/payment/refund`, `/refundv1.0`, `/v1.1/refund`, `/refundStatus` — refund variants per client (payflow / indigo / SBIC), gated by `validateRefund` + `validateMerchant` + `checkRefundAccess`.
- `POST /api/payment/seamless/:orderId`, `GET /api/payment/seamless-render/:id` — seamless payment.
- Save-card / tokenisation, BIN validation, offers/coupons, wallets/netbanking lists, subscriptions, and **ENBD XLS Rewards** points endpoints (`/api/ENBD/*`).

### Key `/core` endpoints (`modules/payment/route.js`)

- `GET /core/capture/:orderId` — capture page.
- `ALL /core/payment/response/:id` — acquirer redirect/return handler.
- `ALL /core/acquirer_webhook/:type` — inbound acquirer webhooks (with HyperPay header injection middleware).
- `GET /core/process/payment/:id`, `/process/payment_qr/:id`, `/process/payment_s2s/:id` — seamless processing variants.
- 3DS response handling, quick-link view/submit/confirm, payout capture, UPI response, retries.

---

## 7. Merchant authentication

Merchant-facing APIs are authenticated by **`mid` + `password` request headers**, validated in `middleware/intent.js`:

- `validateMerchant` — full validation (also validates services/amount, enriches `req.body.merchant`).
- `simpleValidateMerchant` — lighter check.
- `validateMerchantWithCache` — cached variant (`MERCHANT_DETAILS_CACHE_TTL_SECONDS = 1 day`).

On success the merchant context (`{ id, mid, name, … }`) is attached to the request (e.g. `req.body.merchant`) and consumed downstream by services such as the report module.

Other middleware:
- `middleware/intent.js` — `validateIntent`, `validateMerchantHash`, `offerCheck`, `validateProcessOrder`, `validateReconTxn`.
- `middleware/refund.js` / `middleware/refundAccess.js` — refund request + access validation.
- `middleware/checkStatus.js`, `authCapture.js` — status-check and auth/capture validation.
- `shared/middleware/rsaExpress.js` + `rsaCrypto.js` — RSA encryption/decryption for sensitive payloads.

---

## 8. Payment acquirer architecture

This is the heart of the system. PayFlow integrates **40+ acquirers** (Razorpay, N-Genius, PayGlocal, Juspay, HyperPay, PayU, Checkout, Paytm, Tap, Telr, CCAvenue, Worldline, Cashfree, MyFatoorah, ICICI, …) behind a uniform interface.

### The contract — `IAcquirerClient`

`src/modules/payment/acquirers/IAcquirerClient.js` is an abstract base class defining the methods every acquirer client must implement:

- `createOrder(order, merchantInfo, credential)` — create the order/charge with the acquirer.
- `statusCheck(order, credential)` — query transaction status.
- `webhook(webhookData, credential)` — process inbound webhook notifications.

### The registry — `AcquirerFactory`

`src/modules/payment/acquirers/AcquirerFactory.js` keeps a `Map` of clients keyed by `"<ACQUIRER>_<MODE>"`:

```js
AcquirerFactory.register('RAZORPAY_SEAMLESS', new RazorpaySeamlessClient());
const client = AcquirerFactory.getClient('RAZORPAY', 'SEAMLESS'); // key = RAZORPAY_SEAMLESS
```

`registerAcquirers()` (`RegisterAcquirers.js`) is called once at startup from `app.js` and registers every acquirer/mode combination.

### Seamless vs Non-seamless

Each acquirer typically lives in its own folder with one or both **modes**:

```
acquirers/
  razorpay/
    seamless/index.js        → RazorpaySeamlessClient
    nonseamless/index.js     → RazorpayNonSeamlessClient
    qr/index.js              → RazorpayQRClient
  ngenius/
    seamless/index.js
    nonseamless/index.js
  ...
```

- **Seamless** — the card/payment data is collected on the PayFlow host page and sent server-to-server (S2S) to the acquirer; PayFlow drives the 3DS / redirect flow.
- **Non-seamless** — the customer is redirected to (or a form is POSTed to) the acquirer's hosted page; PayFlow receives the result via return URL / webhook.

The mode chosen for a transaction is driven by the merchant's acquirer configuration (`acquirer_type` on the order / acquirer model).

---

## 9. End-to-end payment flow (high level)

```
Merchant backend
   │  POST /api/payment/intents  (headers: mid, password)
   ▼
[validateMerchant] → [validateIntent] → [validateMerchantHash]
   │   authenticate merchant, validate body (Zod), verify request hash
   ▼
order/controller.createIntent → order/service
   │   create Order document (status: CREATED), pick acquirer + mode
   ▼
Host/checkout page served (views/*.ejs)   ← customer interacts
   │
   ▼
Payment processing (/core/process/payment/:id or /api/payment/capture)
   │   AcquirerFactory.getClient(acquirer, mode).createOrder(...)
   ▼
Acquirer (S2S or redirect)  ──► 3DS / hosted page if required
   │
   ▼
Result returns via:
   • /core/payment/response/:id   (redirect return)
   • /core/acquirer_webhook/:type (async webhook)
   │   update Order status (SUCCESS / FAILED / …), write order journey/logs
   ▼
Customer redirected to merchant success_url / fail_url
```

### Order lifecycle

The `orders` collection (`database/models/order.js`) is the spine. Key fields:

- Identity: `trans_id` (unique), `merchant_order_token` (merchant's ref / `ref_id`), `acquirer_id`, `acquirer_name`, `acquirer_type`.
- Money: `amount`, `prev_amount` (original amount when points/redemption alter `amount`), `curr_code`, `charge_amount`, `settlement_amount`, `net_amount`.
- Routing: `payment_type` (CASH / POINTS / MIXED-style), `payment_method_details`, `payment_service`.
- State: `status` (default `CREATED`; observed values include `CREATED`, `INPROGRESS`, `PENDING`, `SUCCESS`, `FAILED`/`FAIL`, `CAPTURED`, `REFUND_PENDING`, `REFUND_FAILED`, `UPDATED`), `message`, `supplier_message`. These are app-defined status strings, not a Mongoose enum.
- Merchant: embedded `merchant { id, name, mid }`.
- Plus customer, billing, coupon/discount, fees/surcharge, fraud (`velocity_score`), and whitelabel fields.

Supporting collections include `orderJourney`, `orderLogs`, `orderSupplierResponse`, `seamlessOrder`, `recurringOrder`, `paymentLinkOrder`.

### Refunds

- Refund requests hit `/api/payment/refund` (and client-specific variants) → `modules/refund` / order service → acquirer client → `refundModel` records.
- A refund record (`database/models/refundModel.js`) stores `trans_id`, `amount`, `total_amount`, `remaining_amnt` (running balance = order amount − cumulative refunds, in minor units), `status`, `currency`, `acq_refund_id`, `mrt_refund_id`, points cancellation fields, and timestamps.

### Points / redemption (XLS Rewards)

- Loyalty redemption (e.g. ENBD) is handled via `modules/NiWrapper` (`/api/ENBD/*`: balance-inquiry, points-redeem, cancel-redeem, oauth token) and the `xlsPoints` collection.
- When points are used, the order's display `amount` reflects `prev_amount` (the pre-redemption amount) — see the report module's `resolveOrderAmount`.

---

## 10. Reporting

`modules/report` exposes two merchant-authenticated endpoints (`POST /api/custom_report`, `POST /api/custom_refund_report`):

- **Custom report** — sources the `orders` collection scoped to the authenticated merchant; supports `fromdate`/`todate` (IST, T-1 default, 31-day cap) plus optional `acq_id` / `txn_id` / `ref_id` array filters. Returns per-transaction rows including `remaining_amnt` (latest refund balance).
- **Custom refund report** — sources `refunds`, joined to `orders` (by `trans_id`) and `xlsPoints`, grouped by transaction, each entry carrying `redemption_details` and a `refund_items[]` array.

Shared date validation lives in `src/schema/customReport.js`. The developer-facing docs for these are the EJS pages `views/v4/custom_report.ejs` and `views/v4/custom_refund_report.ejs`, served via `modules/website` at `/docs/custom_report` and `/docs/custom_refund_report`.

---

## 11. Views, host pages, and docs

- **Marketing site** — `modules/website/controller.js` renders pages (home, about, services, features, contact, policies) from `views/<SITE>/*`, where `<SITE>` comes from the `SITE` env var. Whitelabel branding is resolved per request from the `whitelabel` collection.
- **Developer docs** — `/docs` and `/docs/<name>` render `views/v4/*.ejs` (intent, payout, webhook, status_check, response_codes, payment_methods, refund, capture, custom_report, custom_refund_report). New docs are wired in `modules/website/routes.js` + `controller.js`.
- **Checkout / host pages** — `views/*.ejs` includes the live payment surfaces: card-token pages, seamless pages (e.g. `seamless_enbd.ejs`), 3DS forms (`POST_FORM_3DS*.ejs`, `ngenius_3ds.ejs`), per-acquirer non-seamless POST forms, QR pages, and success/failure pages.

---

## 12. Configuration & environments

`src/config.js` is the single config source (env-driven via `dotenv`):

- **Environment** — `NODE_ENV` selects `SIT` / `UAT` / `PROD`; each has its own DB block (`*_DB_HOST`, `*_DB_USER`, pool sizes, …). The Mongo URL is assembled from the selected block.
- **Security** — CORS allow-list and CSP directives parsed from env (or optionally loaded from DB when `LOAD_SECURITY_CONFIG_FROM_DB=true`), with safe fallbacks.
- **Crypto keys** — `ENCRYPTION_KEY`/`ALGORITHM`, `PAYFLOW_AES_KEY`, `MERCHANT_AES_KEY`, RSA key pairs (and separate payout RSA keys), Juspay VAC keys. Format, generation and rotation of every key: [`ENVIRONMENT_KEYS.md`](ENVIRONMENT_KEYS.md).
- **Misc** — currency config, N-Genius SDK URL (sandbox vs prod), status-check limit, site/whitelabel config, an `enabledEndpoints` allow-list for sensitive routes.

---

## 13. Cross-cutting infrastructure

- **Logging** — pluggable via `config.enabledLoggers` (default `winston`; `db` available). `WinstonLogger` writes daily-rotated files to `LOG_DIR`. axios calls are logged through `shared/axios/axiosLogger*.js`. Sensitive data is masked (`shared/utils/maskSensitiveData.js`).
- **Caching** — `src/cache/` wraps `node-cache`; `preloadCache()` warms it at boot (e.g. merchant/config lookups).
- **Crypto** — `shared/utils/crypt.js`, `crypto.js`, `hash.js`, `keystore.js`, `node-jose` for JWE/JWS; RSA Express middleware for encrypted request/response bodies.
- **Checkout payload encryption** — the checkout pages encrypt request bodies to the server's public key as a compact JWE (`RSA-OAEP-256` + `A256GCM`) via `public/js/payflow-checkout-crypto.js`; `shared/utils/checkoutCrypto.js` decrypts and verifies the `aud` / `tid` / `iat` binding. The private key is `CHECKOUT_RSA_PRIVATE_KEY` (RSA >= 3072 bits); the server refuses to start without it. Server-internal callers of the same endpoints use `encryptCheckoutPayload`. Every checkout page-script tag and the shared module tag carry a `?v=` cache-buster; bump it in `views/` whenever one of those files changes.
- **Email** — `shared/EmailService.js` (nodemailer) for payment confirmations.
- **Fraud / restrictions** — many `restrict*` models (BIN range, card, country, email, IP, mobile, UPI, domain) plus `fraud_detection.js` and a `velocity_score` on orders.

---

## 14. Build & run

```bash
# Development (auto-reload)
npm run start:dev          # nodemon ./src/index.js

# Build → run
npm run build              # clean + node build.js + copy views/public/.env into dist/
npm start                  # node dist/index.js

# Quality
npm run lint               # eslint
npm run lintfix            # eslint --fix
npm run format             # prettier
npm test                   # jest
```

At runtime `app.js` auto-detects whether it is running from `src/` (dev) or `dist/` (build) to resolve the `views/` and `public/` paths. `dist/` is git-ignored and regenerated by the build.

---

## 15. Where to start reading

| Goal | Start here |
|---|---|
| Understand the module pattern | `src/modules/report/{route,controller,service}.js` |
| Trace a payment | `src/modules/order/route.js` → `controller.js`, then `src/modules/payment/` |
| Add/understand an acquirer | `acquirers/IAcquirerClient.js`, `AcquirerFactory.js`, `RegisterAcquirers.js`, then any `acquirers/<name>/<mode>/index.js` |
| Response/error conventions | `src/core/ApiResponse.js`, `src/core/ApiError.js` |
| Auth | `src/middleware/intent.js` |
| Data shapes | `src/database/models/order.js`, `refundModel.js`, `xlsPoints.js` |
| Config / env | `src/config.js` |
```
