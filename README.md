# PayFlow - Payment Orchestration & Smart Routing Platform

Use the [payments guide](payflow-payments/scripts/README.md) and [admin guide](payflow-admin/scripts/README.md)
for the current checkout. Run `npm start` in `payflow-admin` for Angular development and `npm run build`
to build the panel served by the admin API. The sections below describe the earlier PayFlow stack.

A merchant integrates once with PayFlow. For every payment PayFlow decides which payment gateway
processes it (smart routing), falls back to the next gateway when one fails, records every
movement of money in a double-entry ledger, notifies the merchant through webhooks, and
settles with each gateway afterwards.

PayFlow ships **one real acquirer: Razorpay, in TEST mode** (`razorpay`). Card / UPI entry happens
in Razorpay Checkout in the customer's browser, on PayFlow's hosted checkout page. Every merchant
pays through its own Razorpay account: its keys are entered on the merchant's acquirer list in
the panel (stored encrypted); keys in `payflow-server/.env` are optional and never used for payments.
Further acquirers are onboarded by the owner - see
[`docs/ACQUIRERS.md`](docs/ACQUIRERS.md) (the Razorpay client is the worked example). Simulated
gateways exist only as a **test fixture** (`payflow-server/tests/fixtures/simulatedGateway`) for the
routing, fallback and circuit-breaker tests; the application cannot register them.

| Project | What it is | Dev URL |
|---|---|---|
| `payflow-server/` | Node.js (CommonJS) + Express 5 + Mongoose API. No TypeScript. | http://localhost:4000 |
| `payflow-admin/` | Angular 21 admin panel (standalone components). | http://localhost:4200 |
| `docs/CONTRACT.md` | The API and data contract: every endpoint, model, status and job. | |
| `docs/FRONTEND.md` | Panel guide: page standard, shared services, every `pf-` component. | |
| `docs/ACQUIRERS.md` | How to onboard an acquirer (gateway client contract, Razorpay as the example). | |
| `docs/architecture/PAYMENT-LIFECYCLE.md` | One payment from onboarding to refund: identifiers, states, URLs, failure cases. | |
| `docs/architecture/GAP-ANALYSIS.md` | Comparison with PayFlow: every gap, its outcome and the breaking changes. | |

---

## 1. How the layout maps to what you already know

Both projects are laid out the same way as the Express payment backend and the Angular admin
panel you already work in, so you can find things in the same places.

### API (`payflow-server/`)

```
src/
  index.js              boot: connect MongoDB, build indexes, seed the gateway rows,
                        run the boot migrations, schedule
                        recurring jobs, start the job worker, listen on PORT
  app.js                middleware pipeline -> route mounts -> notFound -> apiErrorHandler
  config.js             the only place that reads process.env (dotenv)
  core/                 ApiError.js (throw), ApiResponse.js (respond)
  database/
    index.js            connection
    models/*.js         one Mongoose model per file (Payment.js, PaymentAttempt.js, ...)
    dbo/*DBO.js         data-access helpers (paymentDBO.js, refundDBO.js, ...)
  middleware/           apiKeyAuth (MID + merchant secret), auth (JWT), roleAccessCheck, idempotency, rateLimiter,
                        logger (assigns req.requestId), errorHandler, securityHeader
  modules/<name>/       route.js + controller.js + service.js (+ *.test.js, + helpers)
    payment/gateways/   IGatewayClient.js, GatewayFactory.js, RegisterGateways.js,
                        merchantClients.js (the merchant's own client), accountFingerprint.js,
                        razorpay/  (index.js client, transport.js HTTP, mapper.js, signature.js,
                        settings.js, checkout.js) - the "acquirer" pattern: one client class per acquirer
    checkout/           hosted checkout page, return route for acquirers with their own page, signed links
  schema/*.js           Joi schemas: validateX(body) -> { success, message, data }
  shared/
    loggers/            Winston + daily rotate (no console.log for app logging)
    utils/              crypto/HMAC, money, ids, maskSensitiveData, pagination, ...
    lock/               Mongo lease locks (LockManager)
    queue/              Mongo-backed job queue (JobQueue, RegisterJobs)
  types/                string-constant enums (paymentStatus.js, webhookTypes.js, enums/...)
  docs/                 openapi.yaml + paths/ (served at /docs)
views/checkout/         EJS templates of the hosted checkout page (pay, result, error);
                        acquirers/<code>.ejs is the acquirer's part of the pay page
scripts/                seed.js (+ lib/), simulateTraffic.js
tests/                  cross-module flows (payment lifecycle, concurrency, Razorpay, OpenAPI coverage)
  fixtures/             razorpayMock/ (in-memory Razorpay API), simulatedGateway/ and redirectGateway/
                        (test-only gateways)
logs/                   rotated log files
```

The module triplet is the same as in your backend:

- `route.js` - an Express Router: middleware -> controller method. `module.exports = router`.
- `controller.js` - HTTP glue only: validate with the schema, call the service, answer with
  `ApiResponse.success / created`, `try/catch -> next(error)`. No database access.
- `service.js` - business logic and Mongoose; returns `{ success, statusCode, message, data }`
  and never sees `req` / `res`.

Mounts: `/api/v1` merchant server API (API key), `/core` panel API (JWT + role check),
`/webhooks` supported gateway callbacks and the development sink, `/checkout` hosted checkout pages
(signed short-lived link), `/health` and `/docs`.

Modules: `auth`, `user`, `merchant` (with its secret and acquirers), `activityLog`, `gateway` (health monitor, circuit
breaker, metrics, downtimes), `routing` (rules + engine + simulator), `payment` (state machine,
gateway calls, fallback, async resolution), `refund`, `webhook` (endpoints, outbound
deliveries, inbound callbacks), `ledger`, `settlement` (with the hourly gateway transaction sync),
`chargeback`, `checkout`, `statusCode`, `paymentMethod`, `dashboard`, `health`.

### Panel (`payflow-admin/`)

```
src/app/
  app.routes.ts             every feature lazy-loaded under the protected layout route,
                            canActivate: [AuthGuard, adminPermissionGuard], data.permission
  app.permissions.ts        PAGE_PERMISSIONS: { parentLabel, childLabel } per page
  layouts/                  main-layout, sidebar, topbar
  modules/auth/             login, register
  modules/dashboard/        dashboard
  <feature>/                one folder per feature directly under src/app:
                            merchant, transactions, reports/settlements,
                            reports/profit-and-loss, acquirer-config, webhooks, settings,
                            user-management, merchant-user-management, activity-list, ...
    <feature>.component.ts|html|scss
    <feature>.service.ts    API calls + mapping (business logic lives here)
    <feature>.routes.ts     only when the feature has sub-routes (UPPER_SNAKE constant)
    <sub-component>/        dialogs, tabs, sub-views
  shared/
    components/             pf- design system: forms-components, data-components,
                            ui-components, layout-components, notification-components,
                            navigation-components (index.ts barrels)
    guards/                 auth.guard.ts, admin-permission.guard.ts, guest.guard.ts
    interceptors/           auth.interceptor.ts (bearer token, X-Merchant-Id, refresh, toasts)
    models/*.model.ts       API types (mirror docs/CONTRACT.md)
    services/               api.service.ts (ALL HTTP), auth, storage, toaster, dialog, user
src/environments/           apiUrl (http://localhost:4000/core)
src/styles.scss             theme CSS variables (colours, fonts, 4px spacing scale)
src/styles/                 _variables.scss, _mixins.scss (mobile / tablet / desktop)
```

---

## 2. How a payment flows

```
 Merchant server                                   Admin panel (Angular, :4200)
   | POST /api/v1/payments                            | /core/* (JWT + role)
   | MID + merchant secret + Idempotency-Key          |
   v                                                  v
 +-------------------------------------------------------------------------+
 | Express pipeline: request id -> rate limit per IP -> body -> logger     |
 |   -> API-key / JWT auth -> rate limit per merchant (merchant API)       |
 |   -> idempotency (stored response replay)                               |
 +-------------------------------------------------------------------------+
   |
   v
 payment service ---- lease lock "payment:<id>" ----+
   |                                                |
   v                                                |
 ROUTING ENGINE                                     |
   rule match (amount / method / currency / network)|
   -> manual order: rule's preferred gateways,      |
      then the merchant's acquirer priority         |
   -> eligibility: enabled, method, currency,       |
      limits, health, circuit breaker               |
   -> ranked candidates = fallback order            |
   |                                                |
   v                                                |
 GatewayFactory.getClient(code)                     |
   razorpay (test mode) | acquirers you onboard     |
   (IGatewayClient: authorize / capture / void /    |
    refund / status)                                |
   |  retryable failure or timeout -> next candidate|
   |  Razorpay: POST /orders -> PENDING +           |
   |  nextAction.url (hosted checkout page)         |
   v                                                |
 one MongoDB transaction:                           |
   payment state + attempt + events + LEDGER        |
   (double entry: merchant / gateway / platform)    |
   + outbox: webhook deliveries, jobs  -------------+
   |
   v
 Mongo job queue (worker in the API process)
   webhook.deliver  -> merchant endpoint, exponential retries
   payment.poll_status / payment.resolve_timeout / payment.auto_capture
   payment.reverse_late_charge / refund.poll_status
   gateway.health_check, payment.sweep_stuck, payment.sweep_authorized,
   refund.sweep_pending, reconciliation.sync_transactions (recurring)

 Customer browser -> GET /checkout/:id -> Razorpay Checkout -> POST /checkout/:id/complete
   (signature checked, payment read back from Razorpay) -> same transaction path
 Razorpay status polls -> authenticated API reads -> same transaction path
```

---

## 3. MongoDB only (no Redis): locks and jobs

PayFlow needs a lock service and a job queue but no Redis, so both are built on MongoDB:

- **Transactions.** Anything that touches money (payment state + ledger, captures, refunds,
  settlements) runs in a multi-document transaction. That is why MongoDB must run as a
  **replica set**, even with a single node.
- **Lease locks** (`src/shared/lock/LockManager.js`, collection `locks`). Acquire is one atomic
  `findOneAndUpdate` that succeeds only when the lock is free or its lease has expired; it
  writes an owner token, a fencing token and `expiresAt`. Release and extend only work with the
  owner token, and a crashed holder's lock frees itself when the lease expires. Used for
  "one operation per payment at a time" (capture vs refund vs callback).
- **Job queue** (`src/shared/queue/JobQueue.js`, collection `jobs`). `enqueue` stores a job with
  `runAt` (delayed jobs), `maxAttempts` and a backoff policy. Workers claim with an atomic
  `findOneAndUpdate({ status: QUEUED, runAt <= now })` that sets `ACTIVE` plus a lease, so two
  workers never take the same job. A job whose worker dies is re-queued when the lease expires
  (at-least-once). Failures retry with exponential backoff and jitter, then go `DEAD`.
  Recurring jobs (health checks, the stuck-payment sweep) are re-scheduled by the worker.
- **Idempotency** (`src/middleware/idempotency.js`): the first request with an
  `Idempotency-Key` stores its response; a repeat with the same body replays it
  (`Idempotent-Replayed: true`), a repeat with a different body gets
  `422 IDEMPOTENCY_KEY_REUSED`, and a repeat while the first is still running gets
  `409 IDEMPOTENCY_IN_PROGRESS`.
- **Money** is always an integer in minor units (paise / cents). There are no floats anywhere in
  the money path. The default currency is INR.

---

## 4. Start MongoDB locally (replica set, data in `.localdb`)

From the repository root:

```bash
mkdir -p .localdb/mongo .localdb/logs
mongod --dbpath .localdb/mongo --replSet rs0 --bind_ip 127.0.0.1 --port 27017
```

(Add `--fork --logpath .localdb/logs/mongod.log` to run it in the background.)

Once only, after the very first start, turn it into a one-node replica set:

```bash
mongosh --eval 'rs.initiate({ _id: "rs0", members: [{ _id: 0, host: "127.0.0.1:27017" }] })'
mongosh --eval 'rs.status().ok'    # 1 = ready
```

Connection string used by the API: `mongodb://127.0.0.1:27017/payflow?replicaSet=rs0`.

---

## 5. Install, seed, run, test

### API

```bash
cd payflow-server
npm install
cp .env.example .env          # on first setup, then set SUPER_EMAIL and SUPER_PASS
npm run seed -- --reset       # DROPS the "payflow" database, then seeds it (about 1 minute)
npm run start:dev             # nodemon, http://localhost:4000   (or: npm start)

npm run lint                  # ESLint + Prettier rules
npm test                      # Jest + Supertest against the local MongoDB
npm run simulate -- --count 5 # creates Razorpay TEST orders through the merchant API (server running,
                              # the merchant's Razorpay keys set) and prints checkout links; never pays
                              # (add --merchant <MID> to use another merchant than the demo one)
```

- Set `SUPER_EMAIL` and `SUPER_PASS` in `payflow-server/.env` before starting or seeding. Use a separate email and an 8-72 character password (at most 72 bytes) with uppercase, lowercase, a digit and a symbol. Quote passwords containing `#`. Restart the server to apply changes and revoke previous Super Admin sessions. No database reset is needed. Startup stops if the email belongs to another account or multiple Super Admins already exist.
- `npm run seed` synchronizes the Super Admin and adds missing demo data. With `--reset`, or when the payment
  history still has to be generated, the API must be **stopped** (the seed uses port 4000 for its
  webhook sink).
- The seed builds 14 days of history through the real services and the **real Razorpay client**,
  whose HTTP layer is swapped for the in-memory Razorpay mock the tests use (no network, no keys
  needed): about 340 payments over every method, hosted-checkout completions, declines,
  cancellations, status polling, a 45-minute Razorpay outage with a circuit-breaker trip,
  manual captures, refunds, webhook deliveries with retries and daily settlements.
  Everything on the Razorpay side is marked as demo data (receipts `demo_...`, `notes.demo = "true"`, ids containing `DEMO`,
  `gateway_transactions.demo = true`, payments' `metadata.demo = "true"`).
- `--reset` refuses a database that is not local or not named `payflow`, unless you repeat its name:
  `npm run seed -- --reset --confirm-reset <database>`.
- Tests never touch the `payflow` database: each test file creates its own uniquely named
  database and drops it afterwards.

Settings to check for a deployment (all are explained in `payflow-server/.env.example`):

| Setting | Default | Purpose |
|---|---|---|
| `TRUST_PROXY` | `loopback` | The reverse proxies whose `X-Forwarded-For` is believed. A wrong value gives all clients one IP rate limit |
| `RATE_LIMIT_MERCHANT_MAX` | `1200` | Requests per merchant and window on the merchant API, on top of the limit per IP |
| `WEBHOOK_MAX_ATTEMPTS` | `14` | Delivery attempts of a merchant webhook, about 4.5 hours |

### Panel

```bash
cd payflow-admin
npm install
npm start                     # ng serve on http://localhost:4200 (expects the API on :4000)
npx ng build                  # production build (must finish with 0 errors and 0 warnings)
npx ng test --watch=false     # Vitest unit tests
```

### Seeded logins

| Role | Email | Password | Scope |
|---|---|---|---|
| Super Admin | `SUPER_EMAIL` | `SUPER_PASS` | single account configured on the server |
| admin (platform) | `admin@payflow.local` | `Admin@12345` | every merchant; pick one in the top bar |
| merchant (owner) | `owner@demo.payflow.local` | `Demo@12345` | Demo Store, every merchant permission |
| merchant (developer) | `developer@demo.payflow.local` | `Demo@12345` | Demo Store, transactions and webhooks |
| merchant (analyst) | `analyst@demo.payflow.local` | `Demo@12345` | Demo Store, transactions, refunds and ledger entries |

Demo merchant: `mer_demo000000000000000001` ("Demo Store").
Development merchant secret: `pf_sk_DemoKeyPayFlowLocalDevelopment0000000001`.
These are development credentials only; the seed refuses to run with `NODE_ENV=production`.

### Merchant ID and secret

A merchant gets its ID (MID) and one secret when it is created. Staff see both on the merchant's Basic
tab: the secret is fully masked and the eye icon shows it (every view is written to the activity
log). It cannot be regenerated. PayFlow stores a hash for authentication and an encrypted copy
(`GATEWAY_CREDENTIALS_KEY`) for viewing. The secret of a merchant created before the copy existed becomes
viewable after that merchant's next successful call to the merchant API; until then the panel says it
is not available. If `GATEWAY_CREDENTIALS_KEY` changes, secrets keep working, and each can be shown
again after that merchant's next successful call.

### Razorpay (test mode): put in your keys and run a real test payment

**Put the test keys on the merchant's Razorpay acquirer.** Every merchant pays through its own
Razorpay account; nothing uses keys from `.env` for a payment. Never commit, paste or log keys.

1. In the Razorpay Dashboard switch to **Test Mode** and generate API keys.
2. As Super Admin, open Acquirer configuration > Credential fields. Add the required public
   `keyId` and secret `keySecret` fields and save. Open the merchant (Merchant management > edit > Acquirers),
   add or edit its Razorpay entry and enter the Key ID (`rzp_test_...`) and Key Secret, then
   Save. PayFlow checks the keys with one authenticated read at Razorpay before it stores them
   (encrypted); live keys (`rzp_live_...`) are refused unless `RAZORPAY_ALLOW_LIVE=true` and
   `RAZORPAY_MODE=test` stays as it is.
3. `PUBLIC_BASE_URL` = the address the customer's browser reaches the API on
   (default `APP_URL`, `http://localhost:4000`); checkout links are built from it.
4. `GET http://localhost:4000/health` shows `checks.gateways.razorpay.status: "merchant credentials"`
   and `mode: "test"`.

Optional `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` in `.env` supply the demo seed and health probe.

**Run a real test-mode payment through the hosted checkout:**

1. Create a payment - either in the panel (Transactions > New test payment) or through the merchant API
   (the `curl` in section 6). The panel API answers `201` with `status: "PENDING"`,
   `gatewayRef: "order_..."` (a real Razorpay test order) and the link in `nextAction.url`. The merchant
   API answers `200` with the same link in `ref_link`.
2. Open the link in a browser before `nextAction.expiresAt` (`expires_at` in the merchant API): 15 minutes by default
   (`CHECKOUT_TOKEN_TTL_SEC`), or the Session Timeout of the merchant's acquirer entry, counted from
   the payment's creation. The panel's
   "Open checkout page" button does the same. Razorpay Checkout opens on PayFlow's page.
3. Pay with one of the test cards or test UPI ids from Razorpay's test-mode documentation (choose
   success or failure there). No real money moves in test mode.
4. PayFlow checks Checkout's signature, reads the payment back from Razorpay, moves it to
   `AUTHORIZED` and, with `captureMode: "auto"` (the default unless the request or the merchant
   settings say `manual`), captures it at Razorpay -> `CAPTURED`.
   The browser lands on `returnUrl` (if you sent one) or on PayFlow's result page.
   What `returnUrl` receives is a hint, not proof of payment.
5. Check it: `GET /api/v1/payments/<id>` (or "Refresh status" on the test-payment page / the
   payment's page in the panel, which keeps polling while it is pending), the Razorpay Dashboard (Test Mode > Transactions) shows the same payment, and a refund
   (`POST /api/v1/payments/<id>/refunds`) creates a real test-mode refund at Razorpay.

A merchant without a usable Razorpay entry (none, disabled, not verified): routing rejects
Razorpay for that merchant (`NO_MERCHANT_ACQUIRER`, the payment is created `FAILED`), its checkout
pages answer `503 GATEWAY_NOT_CONFIGURED`, refunds `503 GATEWAY_UNAVAILABLE`, and polls leave its
pending payments `PENDING` - another merchant's keys are never used.

---

## 6. Create a payment through the merchant API

```bash
MID=mer_demo000000000000000001
SECRET=pf_sk_DemoKeyPayFlowLocalDevelopment0000000001

curl -s -X POST http://localhost:4000/api/v1/payments \
  -H "X-Merchant-Id: $MID" \
  -H "X-Merchant-Secret: $SECRET" \
  -H "Idempotency-Key: order-1001-attempt-1" \
  -H "Content-Type: application/json" \
  -d '{
        "amount": 125000,
        "currency": "INR",
        "method": "card",
        "methodDetails": { "cardNetwork": "visa", "cardLast4": "4242" },
        "orderId": "order-1001",
        "customer": { "email": "customer@example.com" }
      }'
```

- `amount` is in minor units: `125000` = INR 1,250.00.
- The response (`200`) has PayFlow's shape: `{ "status": true, "data": "pay_...", "transaction_id": "pay_...",
  "message": "Order created", "status_code": 200, "ref_link": "<PUBLIC_BASE_URL>/checkout/pay_...?token=...",
  "payment_status": "PENDING", "order_id": "order-1001", "amount_minor": 125000, "currency": "INR", "expires_at": "..." }`.
  Send the customer to `ref_link` (valid 15 minutes by default, `CHECKOUT_TOKEN_TTL_SEC`, or the acquirer entry's Session Timeout from payment creation): Razorpay Checkout
  opens, and in test mode a Razorpay test card or test UPI id completes it. PayFlow verifies
  Checkout's signature, reads the payment back from Razorpay, moves it to `AUTHORIZED` and, for
  `captureMode: "auto"`, captures it (`POST /payments/:id/capture` at Razorpay) - then redirects
  to `returnUrl` (optional field of the request,
  `?payflow_payment_id=...&payflow_order_id=...&status=...`) or to PayFlow's result page. The status job also checks pending orders when the browser closes early.
- **The `returnUrl` query is a hint.** The customer can edit it. Confirm the payment with
  `GET /api/v1/payments/:id` before you deliver anything.
- Send the same request again with the same `Idempotency-Key`: you get the same payment back
  with the header `Idempotent-Replayed: true`, and nothing is charged twice.
- Both headers are required; `X-API-Key` and `Authorization: Bearer` are not accepted.
- Razorpay specifics: a capture is always the full authorized amount (any other `amount` is
  refused with `422 CAPTURE_AMOUNT_INVALID` before Razorpay is called); an authorization Razorpay
  released without a capture moves the payment to `CANCELLED` (`payment.cancelled`); `cancel`
  of an authorized payment is a PayFlow-side cancellation (Razorpay has no
  void - it releases an uncaptured authorization by itself, PayFlow never captures it).
- Other merchant endpoints: `GET /api/v1/payments`, `GET /api/v1/payments/:id`,
  `POST /api/v1/payments/:id/capture` (for `"captureMode": "manual"`),
  `POST /api/v1/payments/:id/cancel`, `POST /api/v1/payments/:id/refunds`,
  `GET /api/v1/refunds`, `GET /api/v1/refunds/:id`.

Create payment, get payment and create refund answer with PayFlow's flat bodies (docs/CONTRACT.md
13.15). Every other response, and every error, uses the same envelope:

```json
{ "status": true, "message": "Payment captured", "data": { "id": "pay_..." }, "error": null }
```

Errors: `{ "status": false, "message": "...", "data": null, "error": { "code": "VALIDATION_ERROR", "type": "BAD_REQUEST", "details": { "issues": [...] } } }`.
Lists add `"pagination": { "currentPage", "limit", "totalPages", "totalItems" }`.

---

## 7. Fallback, outages and the routing simulator

Routing, automatic fallback, the circuit breaker, health checks and downtime records work for every
acquirer. With Razorpay as the only acquirer there is no second gateway to fall back to: a
retryable Razorpay failure (5xx, 429, network) fails the payment as retryable
(`failure.retryable: true`), five in a row open Razorpay's circuit (payments then fail with
`NO_GATEWAY_AVAILABLE` until the probe succeeds), and two failed health probes mark it `DOWN` with
a downtime record. **Reset circuit** on the gateway page closes the breaker at once. The seed's
demo history contains such an outage (the Razorpay mock answers 503 for 45 minutes).

Fallback between several acquirers is covered by the test suite with simulated **fixture** gateways
(`tests/fixtures/simulatedGateway`, registered explicitly by those tests). Their `simulate` hint
and the former `/core/gateways/:code/simulator` controls are test-only now - the API no longer has
simulator endpoints. **Routing Simulator** (`POST /core/routing/simulate`) still shows the routing
decision for any amount / method without creating a payment.

---

## 8. Merchant webhooks

Add an endpoint in **Webhooks** or use `POST /core/webhooks/endpoints`. PayFlow sends unsigned JSON events. Check the payment or refund through the authenticated API before acting on a notification. Use `X-PayFlow-Event-Id` to deduplicate retries and replays. Respond with a 2xx status to acknowledge delivery. PayFlow retries failures with exponential backoff up to `WEBHOOK_MAX_ATTEMPTS` (14 by default, about 4.5 hours).
You can replay deliveries from the panel.

---

## 9. API documentation

- Swagger UI: http://localhost:4000/docs (raw document: http://localhost:4000/docs/openapi.json).
  Source: `payflow-server/src/docs/openapi.yaml` + `src/docs/paths/`. A test checks that every
  mounted route is documented and every documented route exists.
- Full contract (models, statuses, jobs, ledger accounts): `docs/CONTRACT.md`.
- Health: http://localhost:4000/health.

---

## 10. Known limitations

- **One acquirer, test mode only.** Razorpay runs in test mode; live keys are refused unless
  explicitly allowed. Card / UPI entry happens in Razorpay Checkout, so PayFlow never sees card
  data; card details on payments are limited to network and last 4 digits. A real payment needs
  the owner's Razorpay test keys and a browser - the automated tests use the Razorpay mock.
- **Razorpay capture and void:** captures are full-amount only; "void" is a PayFlow-side
  cancellation (Razorpay releases uncaptured authorizations itself). A charge Razorpay captured on
  its own for a payment PayFlow already failed / cancelled is reversed with a full refund.
- **The merchant secret cannot be replaced.** There is no regeneration or revocation; if a secret leaks,
  suspending the merchant is the only way to block it in the product.
- **Single process.** The job worker runs inside the API process. Locks and the queue are safe
  across several processes, but the rate limiter is in memory (per process), and there is no
  separate worker deployment yet.
- **Sign-in throttling can be triggered by others.** Failed sign-ins are also counted per account
  (`AUTH_ACCOUNT_RATE_LIMIT_MAX` per `AUTH_ACCOUNT_RATE_LIMIT_WINDOW_MS`, from any IP). Anybody
  who knows a panel user's email can throttle it; while it is throttled, a sign-in from a network
  the user never signed in from is refused (`429`) even with the right password. The user is not
  locked out of networks they signed in from before (the last 5 are remembered); otherwise they
  wait for the window to pass. Details: `docs/CONTRACT.md` section 4.9.
- **Settlement is on demand.** Settlements are generated by a Super Admin (Reports > Settlements or
  `POST /core/settlements/generate`); there is no nightly schedule in the running server (the
  seed creates the daily history itself). The acquirer's records they are built from are refreshed
  every hour.
- **Routing is manual.** A matching rule forces, prefers or blocks acquirers; otherwise the
  merchant's acquirer priority decides. Success rate, fee and latency are shown in the routing
  simulator but never reorder the acquirers (`docs/CONTRACT.md` section 12.2).
- **Currencies:** INR, USD and AED are accepted by the API; the Razorpay gateway row supports INR
  only (USD / AED payments find no gateway). There is no FX conversion, and dashboards and reports
  are per currency.
- **Webhook targets:** in development `http://` and loopback URLs are allowed
  (`WEBHOOK_ALLOW_INSECURE_TARGETS`); production requires public `https` URLs.
- **Seed and port 4000:** `npm run seed -- --reset` needs the API stopped.
- **Not yet proven against real Razorpay.** No real test-mode payment has been run yet: no keys
  were configured during development, so the client and checkout page were verified only
  against the in-memory Razorpay mock (`tests/fixtures/razorpayMock`). Run the walkthrough in
  section 5 once your test keys are on the merchant's Razorpay entry; the Razorpay behaviours not marked "confirmed" in
  `docs/ACQUIRERS.md` section 9 should be checked then.
- **Pending refunds wait for Razorpay.** PayFlow never fails a refund Razorpay still holds as
  pending: it stays `PENDING` (amount reserved) while the poll job checks it - every few seconds at
  first, then backing off to hourly for about 7 days. The recurring sweep continues to check unresolved refunds. A refund that never resolves needs a
  manual look.
- **Late charges:** the status job checks closed payments at the acquirer every five minutes for up to 24 hours (every
  acquirer, unless its client opts out). A late capture is reversed, at Razorpay with a full refund; the fee Razorpay keeps on it is booked as a platform expense
  (`platform_expense:<currency>`, settlement `absorbedFeeAmount`).
- **Panel:** there is no end-to-end browser test suite in the repository (Vitest unit tests and the
  production build only), and the panel's Razorpay screens (credential state, hosted-checkout link)
  have not been clicked through against a running API with real keys.
- **Tests:** an intermittent ledger failure under CPU load (MongoDB write conflicts exhausting the
  transaction retries) was root-caused and fixed in December 2026; the suite then passed three
  full runs in a row. If a single failure ever reappears, treat it as a bug, not noise.
