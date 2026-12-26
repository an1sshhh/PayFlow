# PayFlow - Engineering Contract

Version 2 (Node.js / CommonJS structure). This file is the single source of truth for everybody building PayFlow in parallel. If something you need is not written here, do not guess: use the closest rule in this file and report the gap.

**Acquirers (December 2026).** PayFlow ships exactly one real acquirer: **Razorpay in TEST mode** (`razorpay`). The three simulated gateways (`razorpay_sim`, `stripe_sim`, `payu_sim`) were removed from the application; the simulator survives only as a **test fixture** (`payflow-server/tests/fixtures/simulatedGateway`, codes `sim_alpha`, `sim_bravo`, `sim_charlie`) that tests register explicitly. How to onboard another acquirer: [`docs/ACQUIRERS.md`](ACQUIRERS.md).

**What exists already (the foundation, built and tested):** project scaffold, config, Express app with every route mounted, response envelope and error handling, all Mongoose models and DBO helpers, all status constants, loggers, utilities, the Mongo lease lock, the Mongo job queue, authentication / role / idempotency / rate-limit middleware, the health module, OpenAPI base, test helpers, seed and traffic scripts. Every other module of section 13 is implemented on top of it.

**How to read it:** sections 1-6 are rules for everybody. Section 7 is the data model. Sections 8-12 are the business rules and the cross-module function signatures. Section 13 lists every REST endpoint. Sections 14-17 are resource shapes, OpenAPI, testing and panel notes. Section 18 lists the decisions that differ from the first draft of the project.

---

## 1. Architecture

PayFlow is a payment orchestration platform: a merchant sends one payment request, PayFlow picks the best payment gateway, falls back to another one when a gateway is down, keeps a double-entry ledger, notifies the merchant through webhooks and generates settlements from the gateways' own records. The one acquirer PayFlow ships is **Razorpay in test mode** (`razorpay`); each merchant supplies its own keys. Card / UPI entry happens in Razorpay Checkout on PayFlow's hosted checkout page (section 13.18).

```
Payflow/
  payflow-server/      Node.js 24, CommonJS, Express 5, Mongoose 9, MongoDB 8 (replica set rs0)   port 4000
  payflow-admin/    Angular admin panel (consumes only the REST contract of section 13)        port 4200
  docs/CONTRACT.md  this file
```

Fixed decisions:

| Topic | Decision |
|---|---|
| Language | Plain JavaScript, CommonJS (`require` / `module.exports`). No TypeScript in the API. |
| Database | MongoDB replica set; **multi-document transactions for everything that moves money** (`Database.withTransaction`). |
| No Redis | Locks = Mongo lease locks (`shared/lock`). Background work = Mongo job queue (`shared/queue`). Idempotency = Mongo collection. |
| Money | Integer **minor units** (paise) everywhere, default currency `INR`. Never a float, never a decimal string. |
| Gateways | Acquirer clients behind `IGatewayClient` + `GatewayFactory` (Razorpay; others onboarded by the owner, docs/ACQUIRERS.md). The acquirer's own record of every payment / refund is copied into `gateway_transactions` from its responses and an hourly sync job - the source of settlements. |
| Panel auth | JWT (HS256) access + refresh token, roles `super_admin`, `admin` (staff) and `merchant` (with a merchant access level, section 10). |
| Merchant API auth | MID in `X-Merchant-Id` + merchant secret in `X-Merchant-Secret` (one active secret per merchant, issued at onboarding); the secret is stored as a SHA-256 hash (authentication) and as an encrypted copy that staff can view in the panel (section 13.2). |
| Events | No in-process event bus. A state change calls `webhookService.dispatchEvent(...)` inside its own transaction (transactional outbox: deliveries + jobs commit with the state change). |

### 1.1 Three API surfaces

| Surface | Mount | Caller | Auth |
|---|---|---|---|
| Merchant server API | `/api/v1/...` | the merchant's backend | MID + merchant secret (`validateMerchant`) |
| Panel API | `/core/...` | the admin panel | JWT (`authenticate` + `requireRole`) |
| Inbound gateway callbacks | `/webhooks/gateways/...` | integrations that support callbacks | verified by the acquirer client |
| Hosted checkout pages | `/checkout/...` | the customer's browser | short-lived signed token in the link (HTML pages, section 13.18) |

Plus `/health` (no auth) and `/docs` (Swagger UI, no auth).

### 1.2 Request lifecycle

```
assignRequestId          assigns req.requestId, sets X-Request-Id
  -> securityHeaders (helmet) -> cors
  -> apiRateLimiter      per client IP; a refused request logs RATE_LIMIT_EXCEEDED (no request / response pair)
  -> express.json / urlencoded (keeps req.rawBody) -> cookieParser -> hpp
                         an unreadable body goes straight to apiErrorHandler, which logs REQUEST_REJECTED
  -> centralizedLogger   logs REQUEST_RECEIVED / RESPONSE_SENT
  -> router of the mount
       route.js:      auth middleware -> requireRole(...) -> [requireMerchantScope] -> [idempotency()] -> controller
       controller.js: validate (src/schema) -> service -> ApiResponse        (try/catch -> next(error))
       service.js:    business logic, returns a ServiceResult, calls DBOs / models / other services
  -> notFoundHandler  (404 ROUTE_NOT_FOUND)
  -> apiErrorHandler  (the only place an error response is written)
```

`src/app.js` builds the app and exports it (no I/O). `src/index.js` boots: connect -> `ensureIndexes()` -> `ensureDefaultGateways()` (the `razorpay` row only) -> the other default records and the idempotent boot migrations (`migrateAcquirerEntries`, `migratePaymentsEnabled`, `migrateManualRouting`) -> listen -> schedule recurring jobs + start the job worker (when `JOBS_ENABLED`; never when the port cannot be opened); `SIGINT` / `SIGTERM` shut down gracefully (stop accepting, drain the worker, disconnect). A failed start (also a port that is in use), an unhandled rejection or an uncaught exception is logged once as `UNHANDLED_ERROR` and written to stderr, then takes the same shutdown with a 5 s deadline and exits 1 (`src/shared/utils/fatalHandlers.js`): the process never keeps running in an unknown state.

---

## 2. Folder map and ownership

**Only create or edit files you own.** Everything marked FOUNDATION is frozen: do not edit it; if you need a change, report it (additive changes to `src/types/*.js`, `src/schema/common.js` and `tests/helpers` are the usual cases - ask, they are cheap).

```
payflow-server/
  package.json .eslintrc.js .prettierrc jest.config.js nodemon.json .env.example      FOUNDATION
  scripts/seed.js  scripts/simulateTraffic.js  scripts/lib/*                            integration
  tests/helpers/**  tests/foundation.contract.test.js                                 FOUNDATION
  src/
    app.js  index.js  config.js                                                       FOUNDATION
    core/ApiError.js  core/ApiResponse.js                                             FOUNDATION
    database/index.js  database/modelHelpers.js                                       FOUNDATION
    database/models/*.js   (one file per collection, + index.js barrel)               FOUNDATION
    database/dbo/merchantDBO.js gatewayDBO.js paymentDBO.js                           FOUNDATION
    database/dbo/<other>DBO.js     optional, created by the module owner              module owner
    middleware/*.js                                                                   FOUNDATION
    types/*.js  types/enums/httpStatusCode.js                                         FOUNDATION
    shared/loggers/**  shared/utils/**  shared/lock/**  shared/queue/**               FOUNDATION
    schema/common.js                                                                  FOUNDATION
    schema/<module>.js             Joi validators of one module                       module owner
    docs/openapi.yaml  docs/index.js  docs/paths/health.yaml                          FOUNDATION
    docs/paths/<module>.yaml       OpenAPI paths of one module                        module owner
    modules/health/**                                                                 FOUNDATION
    modules/<module>/route.js controller.js service.js [jobs.js] [*.test.js]          module owner
```

| Engineer | Owns (everything inside these paths, including tests) | Schema + OpenAPI files |
|---|---|---|
| **ENG-A** identity | `src/modules/auth`, `src/modules/merchant`, `src/modules/user`, `src/modules/activityLog` | `src/schema/{auth,merchant,user,activityLog}.js`, `src/docs/paths/{auth,merchant,user,activityLog}.yaml` |
| **ENG-B** gateways + routing | `src/modules/paymentMethod` (payment-method masters, BIN mapping), `src/modules/payment/gateways/**` (acquirer clients - today `razorpay/` - and the `RegisterGateways.js` registration lines - but NOT `IGatewayClient.js`, `GatewayFactory.js`, `gatewayResult.js`, which are FOUNDATION), `src/modules/checkout` (hosted checkout page), `src/modules/gateway`, `src/modules/routing`, `src/modules/statusCode` (status codes master) | `src/schema/{gateway,routing,statusCode,paymentMethod}.js`, `src/docs/paths/{gateway,routing,statusCode,paymentMethod}.yaml` |
| **ENG-C** payments + refunds | `src/modules/payment/{route,apiRoute,controller,service,jobs}.js` and helper files at that level (not `gateways/`), `src/modules/refund` | `src/schema/{payment,refund}.js`, `src/docs/paths/{payment,refund}.yaml` |
| **ENG-D** webhooks | `src/modules/webhook` (`route.js`, `inboundRoute.js`, `controller.js`, `service.js`, `jobs.js`, helpers) | `src/schema/webhook.js`, `src/docs/paths/webhook.yaml` |
| **ENG-E** money + insight | `src/modules/ledger`, `src/modules/settlement` (with the gateway transaction sync), `src/modules/dashboard` | `src/schema/{ledger,settlement,dashboard}.js`, `src/docs/paths/{ledger,settlement,dashboard}.yaml` |
| **Frontend (4)** | `payflow-admin/**` | consume section 13 + 14 only; never import from `payflow-server` |

File conventions inside a module (all mounted already - you never edit `src/app.js`):

| File | Purpose |
|---|---|
| `route.js` | Express router of the panel mount (`/core/<mount>`). Paths are relative to the mount. The refund module has none: its panel endpoints are on `/core/payments`. |
| `apiRoute.js` | payment, refund only: router of the merchant API mount (`/api/v1/payments`, `/api/v1/refunds`). |
| `inboundRoute.js` | webhook only: router of `/webhooks` (gateway callbacks + dev sink). |
| `controller.js` | HTTP glue. One exported async function per endpoint. |
| `service.js` | Business logic. Exports attached with `Object.assign(module.exports, {...})` (section 5.2). |
| `jobs.js` | gateway, payment, refund, settlement, webhook: `registerJobs(queue)` and optional `async scheduleRecurringJobs(queue)`; already wired in `src/shared/queue/RegisterJobs.js`. |
| `<name>.test.js` | Jest tests, colocated. |

Acquirer clients: `src/modules/payment/gateways/<code>/index.js` exports a class extending `IGatewayClient` - today only `razorpay/` (`index.js` client, `transport.js` HTTP, `mapper.js`, `methods.js` Checkout method options / bank and wallet codes / paid method, `signature.js`, `settings.js`). Register them in `RegisterGateways.js`:

```js
GatewayFactory.register(GatewayCode.RAZORPAY, new RazorpayClient());
```

The simulated gateways live in `payflow-server/tests/fixtures/simulatedGateway/` (test fixture; nothing under `src/` can register them). The hosted checkout page is `src/modules/checkout/` + `payflow-server/views/checkout/` (EJS; each acquirer's own part in `views/checkout/acquirers/`).

---

## 3. Running and configuration

```bash
cd payflow-server
cp .env.example .env        # already done on the dev machine
npm install
npm run seed                # idempotent: razorpay row, admin, demo merchant + team + API key + Razorpay acquirer
                            # entry (RAZORPAY_KEY_ID / _KEY_SECRET from .env when set, else the mock's keys), routing rules,
                            # webhook endpoints (dev sink) and 14 days of DEMO history generated through the real
                            # Razorpay client on the in-memory Razorpay mock - no network, no keys (scripts/seed.js)
npm run seed -- --reset     # DROPS the database named in MONGODB_URI first, then seeds (dev only). Refused unless it is
                            # "payflow" on this machine; any other: --reset --confirm-reset <database name>
                            # the API server must be stopped while seeding (the seed serves the sink on port 4000)
npm start                   # node src/index.js (port 4000)      npm run start:dev = nodemon
npm test                    # jest, real MongoDB, throwaway databases payflow_test_*
npm run lint                # eslint .          npm run lint-and-format = eslint --fix + prettier
npm run simulate -- --count 5   # creates Razorpay TEST orders through the merchant API and prints checkout links (needs keys)
```

Environment of the dev machine: Node 24, npm 11, MongoDB 8 single-node replica set at `mongodb://127.0.0.1:27017/payflow?replicaSet=rs0`. No Redis, no Docker. Never stop or restart `mongod`. This is not a git repository.

At boot `ensureIndexes()` builds every declared index. If a collection carries an index whose definition differs from the schema (a database created by an older version), non-production environments bring that collection's indexes in line with the schema (documents are not touched) and log `DB_INDEXES_SYNCED`; production refuses to start instead. The seed never modifies existing records (the payment history is generated only while the demo merchant has no payments): if it reports records from an older schema version, start clean with `npm run seed -- --reset`.

Seeded identities (development only):

| What | Value |
|---|---|
| Admin | `admin@payflow.local` / `Admin@12345` |
| Demo merchant | id `mer_demo000000000000000001`, name `Demo Store`, slug `demo-store` |
| Merchant users (role `merchant`) | `owner@demo.payflow.local` (merchant access ADMIN), `developer@demo.payflow.local` (USER: `transactions`, `webhooks`), `analyst@demo.payflow.local` (USER: `transactions`, `refunds`, `ledger`) / `Demo@12345` |
| Merchant secret | `pf_sk_DemoKeyPayFlowLocalDevelopment0000000001` |

**`src/config.js` is the only file that reads `process.env`.** Everything else does `const config = require('../../config.js')`. Keys (env variable -> config path, default):

| Env | Config path | Default |
|---|---|---|
| `NODE_ENV` | `environment`, `isProd`, `isTest`, `isDev`. Only `development` and `test` are relaxed (development default secrets, insecure webhook targets, dev sink, error details); unset or any other value is `isProd: true` | `production` |
| `PORT`, `APP_URL` | `port`, `appUrl` | `4000`, `http://localhost:4000` |
| `MONGODB_URI`, `DB_MAX_POOL_SIZE` | `db.uri`, `db.maxPoolSize` (`db.testDbPrefix` = `payflow_test_`) | see above, `50` |
| `CORS_ORIGINS` | `corsOrigins` (array) | `http://localhost:4200` |
| `TRUST_PROXY` | `trustProxy` (array) - the reverse proxies whose `X-Forwarded-For` sets `req.ip`: comma separated `loopback`, `linklocal`, `uniquelocal`, IP addresses or CIDR ranges. Config loading throws on anything else, including `true`, hop counts and `/0` ranges (any caller could then choose its address). Behind a load balancer on another host it must name that host or subnet, else every caller has the balancer's address: one shared rate limit, and IP whitelists refuse valid merchants | `loopback` |
| `LOG_DIR`, `LOG_FILE_NAME`, `LOG_LEVEL`, `LOG_CONSOLE`, `LOG_MAX_FILES` | `logging.*` | `./logs`, `payflow-server`, `info`, `true`, `14d` |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `JWT_ACCESS_TTL_SEC`, `JWT_REFRESH_TTL_SEC` | `jwt.accessSecret`, `jwt.refreshSecret`, `jwt.accessTtlSec`, `jwt.refreshTtlSec` (`jwt.issuer` = `payflow`). When `isProd`, both secrets are required (see below) | a development secret (development / test only), same, `3600`, `604800` |
| `BCRYPT_ROUNDS` | `bcryptRounds` | `10` |
| `IDEMPOTENCY_TTL_HOURS`, `IDEMPOTENCY_LOCK_MS` | `idempotency.ttlMs`, `idempotency.lockMs` | 24 h, `60000` |
| `JOBS_ENABLED`, `JOBS_POLL_MS`, `JOBS_CONCURRENCY`, `JOBS_LEASE_MS` | `jobs.enabled`, `jobs.pollMs`, `jobs.concurrency`, `jobs.leaseMs` (`jobs.completedRetentionMs` 24 h, `jobs.deadRetentionMs` 7 d) | `true`, `500`, `5`, `30000` |
| `LOCK_DEFAULT_TTL_MS` | `locks.defaultTtlMs` | `10000` |
| `WEBHOOK_MAX_ATTEMPTS`, `WEBHOOK_RETRY_BASE_MS`, `WEBHOOK_RETRY_MAX_MS`, `WEBHOOK_TIMEOUT_MS` | `webhooks.maxAttempts`, `.retryBaseMs`, `.retryMaxMs`, `.timeoutMs` (`.maxEndpointsPerMerchant` 10) | `14`, `5000`, `3600000`, `5000` |
| `GATEWAY_TIMEOUT_MS`, `HEALTH_CHECK_INTERVAL_MS`, `CB_FAILURE_THRESHOLD`, `CB_OPEN_MS` | `gateways.timeoutMs`, `.healthCheckIntervalMs`, `.circuit.failureThreshold`, `.circuit.openMs` | `3000`, `15000`, `5`, `30000` |
| `SIMULATOR_ALLOW_HINTS` | `simulator.allowHints` (the `simulate` hint, understood only by the test fixture gateways) | `true` under test, else `false` |
| `GATEWAY_CREDENTIALS_KEY` | `gatewayCredentials.key` (a 32-byte `Buffer`, not enumerable: serializing the config never carries it) - the AES-256-GCM master key of `merchant_gateway_credentials` and of the merchant secrets' stored copies (`ApiKey.sealedSecret`) (`src/shared/utils/secretBox.js`). After a change of the key the stored values cannot be opened: staff re-enter the acquirer credentials; merchant secrets keep authenticating (by hash), and each can be viewed again after the merchant's next successful API call, which replaces its copy. **Required in every environment**: config loading throws when it is missing or does not decode from base64 to exactly 32 bytes; the error names the setting and the generate command (`node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`), never the value | none (required) |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | Optional platform credentials for the health probe and demo seed | empty |
| `RAZORPAY_MODE`, `RAZORPAY_ALLOW_LIVE` | `razorpay.mode` (must be `test`), `razorpay.allowLive` (refuses `rzp_live_` keys / live mode unless true) | `test`, `false` |
| `RAZORPAY_TIMEOUT_MS`, `RAZORPAY_MAX_RETRIES`, `RAZORPAY_RETRY_BASE_MS`, `RAZORPAY_DISPLAY_NAME` | `razorpay.requestTimeoutMs` (one HTTP request), `.maxRetries` (idempotent requests only), `.retryBaseMs`, `.displayName` (`.checkoutScriptUrl`) | `8000`, `2`, `300`, `PayFlow` |
| `RAZORPAY_ALLOWED_BASE_URLS` | Additional trusted HTTPS API roots for the merchant endpoint selector, comma-separated | empty |
| `RAZORPAY_API_BASE_URL` | `razorpay.apiBaseUrl` (trailing slashes removed; tests point it at a closed local port so a stray call never leaves the machine) | `https://api.razorpay.com/v1` |
| `PUBLIC_BASE_URL` | `publicBaseUrl` - base of the hosted checkout links customers open and of supported acquirer entries' `webhookUrl` | `APP_URL` |
| `CHECKOUT_TOKEN_SECRET`, `CHECKOUT_TOKEN_TTL_SEC` | `checkout.tokenSecret`, `checkout.tokenTtlSec`. When `isProd`, the secret is required (see below) | a development secret (development / test only), `900` |
| `ROUTING_WINDOW_MINUTES`, `ROUTING_MIN_SAMPLES` | `routing.windowMinutes`, `.minSamples` (`.priorSuccessRate` 0.9, `.degradedBelowSuccessRate` 0.7) | `60`, `10` |
| `PAYMENT_MAX_ATTEMPTS`, `PAYMENT_PENDING_POLL_MS`, `PAYMENT_PENDING_MAX_AGE_MS`, `PAYMENT_STUCK_AFTER_MS` | `payments.maxAttempts`, `.pendingPollMs`, `.pendingMaxAgeMs`, `.stuckAfterMs` (`.lockTtlMs` 15000, `.lockWaitMs` 5000) | `3`, `5000`, `900000`, `120000` |
| `PAYMENT_AUTHORIZED_CHECK_AFTER_MS`, `PAYMENT_AUTHORIZED_RECHECK_MS` | `payments.authorizedCheckAfterMs`, `.authorizedRecheckMs` (job `payment.sweep_authorized`) | `3600000`, `3600000` |
| `PLATFORM_FEE_BPS_DEFAULT` | `platform.defaultFeeBps` | `25` |
| `RATE_LIMIT_WINDOW_MS`, `RATE_LIMIT_MAX`, `AUTH_RATE_LIMIT_MAX` | `rateLimit.windowMs`, `.max`, `.authMax` (`rateLimit.enabled` = not test) | `60000`, `600`, `20` |
| `RATE_LIMIT_MERCHANT_MAX` | `rateLimit.merchantMax`: merchant API requests per merchant per `RATE_LIMIT_WINDOW_MS` (section 4.9). Config loading throws unless it is a whole number of at least 1 | `1200` |
| `AUTH_ACCOUNT_RATE_LIMIT_MAX`, `AUTH_ACCOUNT_RATE_LIMIT_WINDOW_MS` | `rateLimit.authAccountMax`, `.authAccountWindowMs`: failed sign-ins per account (normalized email) from any IP, on `POST /core/auth/login` (section 4.9) | `10`, `900000` |
| - | `apiKeys.lastUsedThrottleMs` 60000, `health.diskUsageThreshold` 95, `bodyLimit` `100kb` |  |

**Production secrets.** When `isProd`, `src/config.js` refuses to load (the process does not start) unless `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` and `CHECKOUT_TOKEN_SECRET` are set, are at least 32 characters, are not a public placeholder (`change-me` ...) and the two JWT secrets differ. The error names the settings, never their values.

Under `NODE_ENV=test` (set by `tests/helpers/jest.env.js`): a fixed public `GATEWAY_CREDENTIALS_KEY`, `JOBS_ENABLED=false`, Razorpay keys forced empty and `RAZORPAY_API_BASE_URL` pointed at a closed local port (the owner's `.env` keys never reach the suite; Razorpay tests use the in-memory mock, with each merchant's keys from its acquirer entry), `BCRYPT_ROUNDS=4`, `WEBHOOK_RETRY_BASE_MS=50`, `WEBHOOK_TIMEOUT_MS=1000`, `PAYMENT_PENDING_POLL_MS=50`, rate limiting off, file/console logging off.

---

## 4. Conventions

### 4.1 Response envelope

Exceptions: the success bodies of the merchant API's create payment, get payment and create refund (PayFlow's shape, section 13.15).

Every JSON response, success or error, has exactly this shape:

```json
{ "status": true, "message": "Payment created", "data": { "id": "pay_..." }, "error": null }
```
```json
{ "status": true, "message": "OK", "data": [ { "id": "pay_..." } ], "error": null,
  "pagination": { "currentPage": 1, "limit": 20, "totalPages": 7, "totalItems": 131 } }
```
```json
{ "status": false, "message": "Payment not found", "data": null,
  "error": { "code": "NOT_FOUND", "type": "NOT_FOUND", "details": { "resource": "Payment", "id": "pay_x" } } }
```

- `status`: boolean. `message`: one human readable sentence (the panel shows it in toasts). `data`: object, array or `null`. `error`: `null` on success.
- `error.type` is the category derived from the HTTP status (`BAD_REQUEST`, `UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`, `PAYLOAD_TOO_LARGE`, `UNPROCESSABLE_ENTITY`, `TOO_MANY_REQUESTS`, `INTERNAL_SERVER_ERROR`, `NOT_IMPLEMENTED`, `BAD_GATEWAY`, `SERVICE_UNAVAILABLE`). `error.code` is the specific reason from `ErrorCodes` (section 4.8). `error.details` is `null` or an object.
- Validation errors: `400`, `code: "VALIDATION_ERROR"`, `details: { "issues": [ { "path": "amount", "message": "\"amount\" must be greater than or equal to 1" } ] }`.
- `pagination` is present only on list endpoints, which always return `data` as an array.
- Every response carries `X-Request-Id` (generated, or echoed when the client sent a value of 8-64 characters `[A-Za-z0-9_-]`).
- `ApiResponse` runs `data` through `toPublic()`: `_id` becomes `id`, `__v` is dropped, at every depth. **JSON always says `id`, the database always says `_id`.** Fields declared `select: false` (`passwordHash`, `keyHash`, `sealedSecret`, `secret`) are never returned.
- Success statuses: `200` read / update / action, `201` resource created, `202` work queued (no endpoint uses it at present). Deletes answer `200` with the deleted resource (or `{ id }`).

### 4.2 Identifiers, casing, money, dates

- **Ids** are strings: prefix + `_` + 22 base62 characters (`pay_8fK2...`). Prefixes: section 7.2. Create with `newId('payment')`; models generate their own `_id`.
- **Casing rule.** UPPER_SNAKE for everything that is a status, state, outcome, strategy, severity, type of ledger entry (`CAPTURED`, `PRIORITY`, `HALF_OPEN`). lowercase for roles (`admin`), payment methods (`card`, `upi`, `netbanking`, `wallet`), card networks (`visa`), gateway codes (`razorpay`), capture mode (`auto`, `manual`), payment source (`api`, `panel`), actor types (`user`, `api_key`, `system`, `gateway`). Dotted lowercase for webhook event names (`payment.captured`), job names (`webhook.deliver`), activity actions (`api_key.created`). JSON field names are camelCase.
- **Money** is an integer number of minor units: `500000` = INR 5,000.00. Fee percentages are integer basis points (`200` = 2.00 %). Use `shared/utils/money.js` (`calcFee`, `percentOf`, `allocate`, `sumMinor`); never multiply amounts by floats. Maximum amount `100000000000`. Currencies: `INR` (default), `USD`, `AED`.
- **Dates** are ISO-8601 UTC strings in JSON (`2026-01-31T09:30:00.000Z`), `Date` in the database. Query parameters `from` (inclusive) and `to` (exclusive) accept ISO-8601.
- **Never use Mongoose `enum`** for statuses: constants live in `src/types/*.js` and services enforce them. Import the constant, never type the string.

### 4.3 Route / controller / service templates

`route.js`:

```js
const { Router } = require('express');

const controller = require('./controller.js');
const { authenticate } = require('../../middleware/auth.js');
const { idempotency } = require('../../middleware/idempotency.js');
const { requireRole, requireMerchantScope } = require('../../middleware/roleAccessCheck.js');
const { RoleSets } = require('../../types/roles.js');

const router = Router();
router.use(authenticate);

router.get('/', requireRole(RoleSets.ALL), controller.listRefunds);
router.get('/:refundId', requireRole(RoleSets.ALL), controller.getRefund);
router.post('/', requireRole(RoleSets.ALL), requireMerchantScope, idempotency(), controller.createRefund);

module.exports = router;
```

`controller.js` (validate -> service -> `ApiResponse`; errors only through `next`):

```js
const service = require('./service.js');
const ApiError = require('../../core/ApiError.js');
const { ApiResponse } = require('../../core/ApiResponse.js');
const { validateCreateRefund } = require('../../schema/refund.js');
const { buildContext } = require('../../shared/utils/context.js');
const { enrichLog } = require('../../shared/utils/logger.js');
const { StepStatus } = require('../../types/stepStatus.js');

const createRefund = async (req, res, next) => {
	try {
		const validation = validateCreateRefund(req.body);
		if (!validation.success) throw ApiError.validation(validation.message, validation.details);

		const result = await service.createRefund(req.merchantId, validation.data, buildContext(req));
		if (!result.success) throw ApiError.fromResult(result);

		enrichLog(res, result.data, StepStatus.REFUND_CREATED);
		return ApiResponse.fromResult(res, result);
	} catch (error) {
		return next(error);
	}
};

module.exports = { createRefund };
```

`service.js`:

```js
const ledgerService = require('../ledger/service.js');           // other modules: the WHOLE object
const { withTransaction } = require('../../database/index.js');
const { created, fail, unwrap } = require('../../shared/utils/serviceResult.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');
const { ErrorCodes } = require('../../types/errorCodes.js');

async function createRefund(merchantId, input, ctx) {
	const payment = await findPaymentById(input.paymentId, { merchantId });
	if (!payment) return fail(HttpStatus.NOT_FOUND, 'Payment not found', ErrorCodes.NOT_FOUND, { resource: 'Payment', id: input.paymentId });
	const refund = await withTransaction(async (session) => {
		// ... writes with { session } ...
		unwrap(await ledgerService.postRefund({ ... }, { session }));   // a failure throws and aborts the transaction
		return doc;
	});
	return created(refund, 'Refund created');
}

Object.assign(module.exports, { createRefund });
```

Rules:

1. Controllers contain no business logic and never touch models. Services never see `req` / `res`: the controller passes `buildContext(req)` as the last argument (`ctx`).
2. Path / query / body are validated in the controller with a validator from `src/schema/<module>.js`. Use `validation.data` (normalized, defaults applied), not `req.body`.
3. A service function returns a **ServiceResult** (section 5.1). Expected business failures are returned with `fail(...)`; unexpected errors are thrown and reach the error handler as a 500.
4. Errors reach the client only as `ApiError` through `next(error)`. Never call `res.status(4xx).json(...)` in a controller.
5. Every list endpoint is paginated (section 4.5) and merchant-scoped (section 4.6).
6. Every mutation of a panel resource writes an activity log entry (section 4.11).

### 4.4 Validation (`src/schema/<module>.js`)

One exported function per request, built with `runValidation` from `src/schema/common.js`:

```js
const { Joi, runValidation, amount, id, metadata, paginationQuery, csvList } = require('./common.js');
const { RefundStatus } = require('../types/refundStatus.js');

const createRefundSchema = Joi.object({
	paymentId: id('payment').required(),
	amount: amount.optional(),
	reason: Joi.string().trim().max(200).allow('', null),
	metadata,
});
const listRefundsSchema = paginationQuery.keys({ status: csvList(Object.values(RefundStatus)), paymentId: id('payment') });

const validateCreateRefund = (payload) => runValidation(createRefundSchema, payload);
const validateListRefunds = (query) => runValidation(listRefundsSchema, query, { query: true });

module.exports = { validateCreateRefund, validateListRefunds };
```

- `runValidation(schema, payload, { query })` returns `{ success: true, message: 'OK', data }` or `{ success: false, message, data: null, details: { issues: [{ path, message }] } }`. Bodies reject unknown keys (`VALIDATION_ERROR`); with `{ query: true }` unknown keys are ignored and values are converted from strings.
- Building blocks in `common.js`: `id(kind)` (prefixed id of that kind), `amount` (integer 1..100000000000), `nonNegativeAmount`, `bps` (0..10000), `currency`, `paymentMethod`, `cardNetwork`, `gatewayCode`, `email` (lowercased), `isoDate`, `metadata` (flat object, max 20 keys, keys <= 40 chars, **string values** <= 500 chars), `csvList(allowed)` (accepts `a,b` or repeated params, returns an array), `paginationQuery` (`page`, `limit`, `sort`, `from`, `to`, `merchantId`), `simulateHint`.

### 4.5 Pagination, sorting, filtering

Query parameters of every list endpoint:

| Param | Rule |
|---|---|
| `page` | integer >= 1, default 1 |
| `limit` | integer 1..100, default 20 |
| `sort` | one whitelisted field, `-` prefix = descending; default `-createdAt`. A field that is not whitelisted -> `400 VALIDATION_ERROR`. |
| `from`, `to` | ISO-8601; filter on `createdAt` (`from` inclusive, `to` exclusive) unless the endpoint says otherwise |
| `merchantId` | admin only: restrict to one merchant (same effect as the `X-Merchant-Id` header) |
| multi-value filters | comma separated: `status=CAPTURED,PARTIALLY_REFUNDED` |
| `q` | where offered: case-insensitive match documented per endpoint (escape the user input before building a RegExp: `containsFilter(value)` / `escapeRegex(value)` in `pagination.js`) |

```js
const { parsePagination, parseSort, paginate, dateRangeFilter } = require('../../shared/utils/pagination.js');

const { page, limit } = parsePagination(query);
const { sort } = parseSort(query.sort, ['createdAt', 'amount', 'status']);       // null -> return fail(400, ...)
const filter = { ...(ctx.merchantId ? { merchantId: ctx.merchantId } : {}), ...dateRangeFilter(query.from, query.to) };
const { items, pagination } = await paginate(Payment, filter, { page, limit, sort });
return page(items, pagination);      // serviceResult.page
```

### 4.6 Authentication, roles, merchant scoping

**Merchant API (`/api/v1`)** - `validateMerchant` (`src/middleware/apiKeyAuth.js`). Two headers, both required: `X-Merchant-Id: mer_...` (the MID) and `X-Merchant-Secret: pf_sk_...` (the merchant secret). `X-API-Key` and `Authorization: Bearer pf_sk_...` are not accepted. Check order: (1) both headers present, (2) secret format, (3) key looked up by SHA-256, (4) key `ACTIVE` and not expired, (5) `key.merchantId === X-Merchant-Id`, (6) merchant exists, (7) merchant `ACTIVE`. After all checks a key without an encrypted copy (`sealedSecret: null`) gets one from the secret just sent (section 13.2, "Viewing the secret"). Sets `req.merchant` (lean merchant), `req.merchantId`, `req.apiKey = { id, merchantId, name, prefix }`, `req.actor = { type: 'api_key', id }`. Errors: `401 UNAUTHENTICATED` (a header missing), `401 INVALID_CREDENTIALS` (steps 2-6: bad or unknown secret, MID mismatch, unknown merchant, revoked or expired secret - one message, so a caller cannot tell which part was wrong), `403 MERCHANT_SUSPENDED`.

**Panel API (`/core`)** - `authenticate` (`src/middleware/auth.js`). `Authorization: Bearer <access JWT>`. The token only identifies the user: role, merchant and status are read from the database on every request and the token's `tv` claim must equal `User.tokenVersion` (logout, password change and disabling take effect immediately). Sets `req.user = { id, email, name, role, merchantId, status }`, `req.actor = { type: 'user', id, email, role }`. Errors: `401 UNAUTHENTICATED`, `401 INVALID_TOKEN`, `401 TOKEN_EXPIRED`, `403 USER_DISABLED`, `403 MERCHANT_SUSPENDED` (not for admins).

**Roles** (`src/middleware/roleAccessCheck.js`), always after `authenticate`:

| Helper | Effect |
|---|---|
| `requireRole(...roles)` | `403 FORBIDDEN` unless the user's role is listed. Then sets `req.merchantId`: **`merchant` -> always their own merchant** (naming another one in `X-Merchant-Id` or `?merchantId=` is `403 FORBIDDEN`); **`super_admin` / `admin` (staff) -> the merchant named in `X-Merchant-Id` / `?merchantId=`** (`404 MERCHANT_NOT_FOUND` if unknown) **or `null` = all merchants**. |
| `requireMerchantScope` | `400 MERCHANT_REQUIRED` when `req.merchantId` is null (staff must pick a merchant for actions that need one). |
| `scopeToMerchantParam('merchantId')` | for `/core/merchants/:merchantId/...`: the path parameter becomes the scope; merchant users may only name their own merchant (`403`). |
| `merchantFilter(req)` | `{ merchantId }` or `{}` (unscoped staff). |
| `assertMerchantAccess(ctx, resource.merchantId, 'Payment', id)` | throws `404 NOT_FOUND` when a resource loaded by id belongs to another merchant (existence is never revealed). |

Role sets (`RoleSets` in `src/types/roles.js`): `ALL` = super_admin, admin, merchant; `STAFF` = super_admin, admin; `SUPER` = super_admin. What a merchant user may do inside `ALL` routes is narrowed by its merchant access (`requireMerchantAccess(permission)`, section 10). The role required by each endpoint is stated in section 13.

**The scoping rule every service must obey:** `ctx.merchantId` is the caller's scope. When it is not null, every query filters by it and every resource loaded by id is checked against it. When it is null the caller is staff looking at all merchants. A user must never be able to read or change another merchant's data by guessing an id.

`buildContext(req)` -> `ctx = { requestId, actor, merchantId, merchantAccess, role, isStaff, isSuperAdmin, source: 'api' | 'panel', idempotencyKey, ip, userAgent }`. Job handlers and scripts use `systemContext(jobId, 'payment.poll_status')` (actor `{ type: 'system', id: name }`).

**Tokens** (`shared/utils/jwt.js`): HS256, issuer `payflow`. Access claims `{ sub, role, merchantId, tv, type: 'access' }` (1 h). Refresh claims `{ sub, tv, type: 'refresh' }` (7 d). `issueTokens(user)` returns `{ tokenType: 'Bearer', accessToken, refreshToken, expiresIn, refreshExpiresIn }`.

**Merchant secrets** (`shared/utils/crypto.js`): `generateApiKey()` -> `{ secret, keyHash, prefix, last4 }` (`describeApiKey(secret)` gives the same shape for a known secret); secret = `pf_sk_` + 40 base62 characters, stored as `keyHash` = SHA-256 hex, `sealedSecret` = encrypted copy (`shared/utils/merchantSecretBox.js`: `sealMerchantSecret`, `openMerchantSecret`), `prefix` = first 12 characters and `last4` (no credentials endpoint returns these two). Issued only by `issueMerchantSecret` (`src/modules/merchant/credentials.js`, section 13.2).

### 4.7 Idempotency

`idempotency()` (`src/middleware/idempotency.js`) goes after the auth middleware on every mutating endpoint marked **Idempotent** in section 13 (all `POST` of `/api/v1`, and the panel's create payment / capture / cancel / refund).

| Situation | Response |
|---|---|
| No `Idempotency-Key` header | processed normally (the header is optional; `idempotency({ required: true })` makes it mandatory -> `400 IDEMPOTENCY_KEY_REQUIRED`) |
| First request with a key | executed; status + JSON body are stored before the response is sent |
| Same key, same method + path + body | stored response replayed, header `Idempotent-Replayed: true`; the controller does not run |
| Same key, different method / path / body | `422 IDEMPOTENCY_KEY_REUSED` |
| Same key while the first request is still running | `409 IDEMPOTENCY_IN_PROGRESS`, header `Retry-After: 1` |
| Key not 1-255 printable ASCII without spaces | `400 IDEMPOTENCY_KEY_INVALID` |

Scope of a key = the merchant. "Same request" = SHA-256 of canonical JSON of `{ method, path, body }` (key order irrelevant). Responses with status >= 500, `429`, `403 MERCHANT_SUSPENDED` (it ends when the merchant is activated), and `409` with code `RESOURCE_LOCKED` / `CONCURRENT_MODIFICATION` / `IDEMPOTENCY_IN_PROGRESS` are **not** stored (the client may retry with the same key). A client that disconnects does not free the key: the request goes on, a retry gets `409` until it finishes and then its stored response. Business failures (4xx) are stored and replayed. Keys expire after 24 h. `ctx.idempotencyKey` carries the accepted key; payment and refund services store it on the document and look it up before creating another one, so a retry that has no stored response (after a crash, a 5xx or an expired lock) never creates a second payment (section 8.2) or refund (section 8.4).

### 4.8 Error codes

`src/types/errorCodes.js`. Use the listed HTTP status with each code. New codes: add (additive) and report.

| HTTP | Codes |
|---|---|
| 400 | `VALIDATION_ERROR`, `BAD_REQUEST`, `MERCHANT_REQUIRED`, `IDEMPOTENCY_KEY_REQUIRED`, `IDEMPOTENCY_KEY_INVALID` |
| 400 (checkout page) | `CHECKOUT_SIGNATURE_INVALID`, `CHECKOUT_MISMATCH` (rendered as HTML pages, section 13.18) |
| 401 | `UNAUTHENTICATED`, `INVALID_TOKEN`, `TOKEN_EXPIRED`, `INVALID_CREDENTIALS` (login, and every wrong merchant API credential), `WEBHOOK_SIGNATURE_INVALID`, `CHECKOUT_TOKEN_INVALID` (checkout page) |
| 403 | `FORBIDDEN`, `USER_DISABLED`, `MERCHANT_SUSPENDED`, `STATUS_CHECK_NOT_ALLOWED` (the merchant turned the status check API off: `/api/v1` payment and refund reads) |
| 404 | `NOT_FOUND` (any resource; `details: { resource, id }`), `ROUTE_NOT_FOUND`, `GATEWAY_NOT_FOUND`, `MERCHANT_NOT_FOUND`, `MERCHANT_SECRET_UNAVAILABLE` (there is no readable stored copy of the merchant secret) |
| 409 | `CONFLICT`, `CONCURRENT_MODIFICATION`, `RESOURCE_LOCKED`, `ACQUIRER_ACCOUNT_IN_USE` (changing or removing a merchant's acquirer account that open payments, pending refunds or charges to give back use, section 13.2; `details: { gatewayCode, openPayments, pendingRefunds, openCharges }`), `IDEMPOTENCY_IN_PROGRESS`, `EMAIL_ALREADY_EXISTS`, `LAST_SUPER_ADMIN`, `INVALID_PAYMENT_STATE`, `REFUND_NOT_ALLOWED`, `DUPLICATE_MERCHANT_REFUND_ID` (the merchant already has a refund with this `merchantRefundId`), `WEBHOOK_DELIVERY_NOT_REPLAYABLE`, `JOB_NOT_RETRYABLE`, `CHARGEBACK_EXISTS` (the payment already has a chargeback), `CHARGEBACK_RESOLVED` (the chargeback is already WON / LOST), `STATUS_CODE_ALREADY_EXISTS` (another status code has this code), `GATEWAY_ALREADY_EXISTS` (`POST /core/gateways`: a gateway row or a registered acquirer client already has this code; `details: { field: 'code', value }`), `STATUS_CODE_IN_USE` (renaming a status code that a gateway status mapping uses; `details: { code, gatewayCodes }`), `PAYMENT_METHOD_ALREADY_EXISTS` (another master of the kind has this code; cards: code + cardType), `PAYMENT_METHOD_IN_USE` (renaming a bank / wallet master that gateway services or merchant payment methods list; `details: { kind, code, gatewayCodes, merchantIds }`), `BIN_RANGE_OVERLAP` (an active BIN range of the same length overlaps; `details: { conflictingId, binFrom, binTo }`) |
| 413 | `PAYLOAD_TOO_LARGE` (JSON body over the limit; a multipart upload over its endpoint's limit: logo 200 KB, BIN CSV 1 MB) |
| 422 | `UNPROCESSABLE`, `IDEMPOTENCY_KEY_REUSED`, `AMOUNT_OUT_OF_RANGE`, `CAPTURE_AMOUNT_INVALID`, `REFUND_AMOUNT_EXCEEDS_AVAILABLE`, `CHARGEBACK_AMOUNT_EXCEEDS_AVAILABLE`, `INVALID_ROUTING_RULE`, `WEBHOOK_ENDPOINT_LIMIT_REACHED`, `NOTHING_TO_SETTLE`, `LEDGER_CURRENCY_MISMATCH`, `GATEWAY_CREDENTIALS_REJECTED` (the gateway refused a merchant's keys; nothing saved) |
| 429 | `RATE_LIMITED` (header `Retry-After`) |
| 500 | `INTERNAL_ERROR`, `LEDGER_UNBALANCED` |
| 501 | `NOT_IMPLEMENTED` |
| 502 | `GATEWAY_ERROR` |
| 503 | `SERVICE_UNAVAILABLE`, `NO_GATEWAY_AVAILABLE`, `GATEWAY_NOT_CONFIGURED` (no acquirer has credentials: create payment, checkout page), `GATEWAY_UNAVAILABLE` (the gateway could not be reached to verify a merchant's credentials; nothing saved) |

A **declined or failed payment is not an HTTP error**: `POST /core/payments` answers `201` with `data.status = "FAILED"` and `data.failure` (section 8.2), `POST /api/v1/payments` answers `200` with `status: false` (section 13.15). HTTP errors are for requests that could not be processed.

The error handler also maps: malformed JSON -> `400 BAD_REQUEST`; body over `100kb` -> `413 PAYLOAD_TOO_LARGE`; any other request the parser or the router refuses (more than 1000 form fields, a path that cannot be decoded) -> its own 4xx status with `BAD_REQUEST` (`PAYLOAD_TOO_LARGE` for 413); Mongoose `CastError` -> `400 VALIDATION_ERROR`; an untranslated duplicate key -> `409 CONFLICT`; anything unknown -> `500 INTERNAL_ERROR` with the message `Internal Server Error` (the real error is logged with the request id, never sent).

Logging of errors the handler answers: an expected `ApiError` - any 4xx, and the deliberate 5xx `503 GATEWAY_NOT_CONFIGURED` and `503 GATEWAY_UNAVAILABLE` - is logged as step `REQUEST_REJECTED` (4xx at `info`, the expected 5xx at `warn`; code, message and details, no stack). Every other 5xx `ApiError` and every unknown error is logged at `error` as `UNHANDLED_ERROR` with the stack.

### 4.9 Rate limiting, CORS, security headers

- `apiRateLimiter` (global, already applied in `app.js`): 600 requests / minute per client IP (`req.ip`, see `TRUST_PROXY` in section 3); only `/health` is exempt. `authRateLimiter`: 20 / minute per IP - ENG-A puts it on `POST /core/auth/login`, `/refresh`. Over the limit: `429 RATE_LIMITED` + `Retry-After` (the seconds until the caller's window ends). Standard `RateLimit-*` headers are sent. Disabled under test. `createRateLimiter({ windowMs, max, name })` builds another one.
- `merchantRateLimiter` on `/api/v1`, right after `validateMerchant`: `RATE_LIMIT_MERCHANT_MAX` (1200) requests per window per merchant, from any number of IP addresses, payments and refunds together. It comes on top of the per-IP limit; the `RateLimit-*` headers stay those of the per-IP limit.
- `loginAccountRateLimiter` on `POST /core/auth/login`, after `authRateLimiter`: `AUTH_ACCOUNT_RATE_LIMIT_MAX` failed sign-ins per account per `AUTH_ACCOUNT_RATE_LIMIT_WINDOW_MS`, from any IP (fixed window). Successful sign-ins and bodies that fail validation (`400`, no password is checked) do not count. Key: `login:` + SHA-256 of the normalized email (fixed size, whether or not the user exists), or of email + client network when the user signed in successfully from that network before (`User.knownLoginNetworks`: IPv4 address / IPv6 /56, the last 5). Trade-off: anybody who knows an email can throttle it - while it is throttled a sign-in from a NEW network is refused with `429` even with the right password (otherwise the limiter would tell the attacker which password is right). The user is not locked out of a network they signed in from before (failures from there are counted in their own bucket); a user who has never signed in from their current network waits for the window to pass.
- CORS: origins from `CORS_ORIGINS`; allowed headers `Content-Type, Authorization, X-Merchant-Id, X-Merchant-Secret, Idempotency-Key, X-Request-Id`; exposed headers `X-Request-Id, Idempotent-Replayed, Retry-After`.
- helmet defaults (relaxed CSP only under `/docs`; `/checkout` pages set their own nonce-based CSP; the pay page adds only the hosts the payment's acquirer declares), `x-powered-by` off, `hpp`, JSON body limit `100kb`.

### 4.10 Logging

Winston with daily-rotated files in `logs/` (`payflow-server_YYYY_MM_DD.log`, `payflow-server_error_YYYY_MM_DD.log`). One line per event:

```
[timestamp][LEVEL][step][reqId][merchantId][paymentId][amount][currency][status][app][apiEndPoint][statusCode][durationMs] : <json payload>
```

Three layers, all writing that format:

1. **Request / response** - `centralizedLogger` middleware, automatic (`REQUEST_RECEIVED`, `RESPONSE_SENT`). Skips `/health` and `/docs`. A rate-limited request and a body that cannot be parsed never reach it: they leave `RATE_LIMIT_EXCEEDED` / `REQUEST_REJECTED` lines with the same request id and endpoint. `RESPONSE_SENT` is written at `info` below 400, `warn` for 4xx and for the expected `503 GATEWAY_NOT_CONFIGURED` (same rule as the error handler, section 4.8), `error` for any other 5xx.
2. **Controller enrichment** - `enrichLog(res, paymentOrRefundOrContext, StepStatus.X)` adds merchant / payment / amount / status columns and the step to the `RESPONSE_SENT` line of this request.
3. **Service steps** - `extraLogger(ctx.requestId, context, payload, StepStatus.X, 'info' | 'warn' | 'error')` for gateway calls, fallbacks, ledger postings, webhook deliveries, job steps.

`AppLogger.info | warn | error | debug(columns, payload)` is the underlying facade. Payloads are masked (`maskSensitiveData`: passwords, tokens, merchant secrets (`X-Merchant-Secret`, any `pf_sk_...` in text), card numbers, the `token=` value of checkout links, partial emails (also inside text), phones and UPI IDs, block lists item by item) and truncated at 8000 characters. **`console.*` is a lint error** outside `scripts/`. Steps are `StepStatus` values (section 7.1); add new ones additively. The columns are masked for the same text patterns, and a path is logged without its query. A log file that cannot be written (disk full, permissions) is reported on stderr at most once a minute and never stops the process; that file may stay silent until the next daily rotation or a restart. The warnings of `callGateway` name the gateway, merchant, payment and refund.

### 4.11 Activity log

Every panel mutation records who did what:

```js
const { recordActivity } = require('../../shared/utils/activity.js');

await recordActivity({
	ctx, action: ActivityActions.ROUTING_RULE_UPDATED, resourceType: ActivityResourceTypes.ROUTING_RULE,
	resourceId: rule._id, merchantId: rule.merchantId, description: `Routing rule "${rule.name}" updated`,
	changes: { before, after }, session,
});
```

It never throws outside a transaction (a logging problem must not fail the action); inside a transaction (`session` given) it takes part in it. `changes` and `metadata` are masked with `maskForAudit`: like log lines, but the block lists, `contactEmail` and emails inside text stay readable, so that `before` / `after` always show what changed. Actions: `ActivityActions`; resource types: `ActivityResourceTypes` (section 7.1). Payment creation through the merchant API is not an activity (the payment timeline covers it); panel-initiated payment actions are.

### 4.12 Code style

Tabs, single quotes, semicolons, print width 120 (Prettier). Imports ordered: Node built-ins, blank line, external packages, blank line, internal files - alphabetical inside each group (`eslint-plugin-import` enforces it; run `npm run lintfix`). Always write the `.js` extension in `require`. File names camelCase (`apiKeyAuth.js`), classes PascalCase files (`ApiError.js`, `JobQueue.js`). JSDoc on every exported function. No `TODO` stubs, no commented-out code. `npm run lint` and `npm test` must pass before you report.

---

## 5. Service layer rules

### 5.1 ServiceResult

Every exported function of a `service.js` returns (helpers in `src/shared/utils/serviceResult.js`):

```js
ok(data, message = 'OK', statusCode = 200)   // { success: true, statusCode, message, data }
created(data, message = 'Created')           // statusCode 201
page(items, pagination, message = 'OK')      // { success: true, statusCode: 200, message, data: items, pagination }
fail(statusCode, message, code, details)     // { success: false, statusCode, message, data: null, code, details }
unwrap(result)                               // returns result.data, or throws ApiError.fromResult(result)
notImplemented('module.fn')                  // throws 501 (placeholder bodies)
```

Controller: `if (!result.success) throw ApiError.fromResult(result); return ApiResponse.fromResult(res, result);`
Service calling another module's service: `const data = unwrap(await otherService.fn(...));` - inside `withTransaction` the throw aborts the transaction.

Return `data` as lean objects or hydrated documents with `_id` (the envelope converts to `id`). When a resource leaves the system another way (webhook payload, activity log, job payload), convert it yourself with `serialize(doc)` from `shared/utils/serialize.js`.

### 5.2 Requiring another module (circular dependencies)

payment -> ledger, webhook -> payment, payment -> webhook ... the module graph has cycles. Two rules make that safe:

1. **Attach, never reassign:** `Object.assign(module.exports, { fnA, fnB });` at the bottom of every `service.js`. Never `module.exports = { ... }`.
2. **Require the whole object and call through it:** `const ledgerService = require('../ledger/service.js');` then `ledgerService.postCapture(...)` at call time. Never destructure another module's service at require time.

The same two rules are what make `jest.spyOn(ledgerService, 'postCapture')` work in tests. Only the functions listed in section 9 may be called across modules. Reading another module's **model** or DBO for a query is allowed; **writing** another module's collection is not (call its service).

### 5.3 Transactions and locks

- `const { withTransaction } = require('../../database/index.js');` - `await withTransaction(async (session) => { ... }, { session: outerSession })`. Snapshot read concern, majority write concern, automatic retry (5 attempts by default, `maxRetries`) of transient errors with a backoff of `step + random(0..step)` (step doubling, capped); the optional `maxRetryTimeMS` keeps retrying transient errors past `maxRetries` while that time budget since the first attempt lasts (the ledger's own postings use `maxRetries: 15`, `maxRetryTimeMS: 20000` because they all write the same few account documents; merchant provisioning uses `maxRetryTimeMS: 10000` so a create that collides with another on the owner's email or the slug waits for the other side's outcome instead of escaping as a 500). Passing `{ session }` joins an outer transaction instead of nesting. **Pass `{ session }` to every read and write inside** (`.session(session)`, `Model.create([doc], { session })`, DBO `{ session }`, `queue.enqueue(..., { session })`, `dispatchEvent(..., { session })`, ledger `{ session }`).
- The transaction body can run more than once: no gateway calls, no HTTP calls and no non-transactional side effects inside it. Pattern: lock -> read -> gateway call -> transaction (state change + ledger + webhook dispatch + jobs) -> unlock.
- `lockManager.withLock(lockKey.payment(paymentId), fn, { ttlMs, waitMs })` serializes everything that mutates one payment (capture, cancel, refund, sync, gateway callbacks, poll jobs). Busy lock after `waitMs` -> `409 RESOURCE_LOCKED`.
- Status changes go through guarded updates (`paymentDBO.transitionPayment`), never read-modify-write.
- A collection cannot be created inside a transaction: `ensureIndexes()` creates all of them at boot and in `createTestDb()`.

---

## 6. Foundation toolkit reference

Paths relative to `payflow-server/src`. Read the JSDoc in each file for details.

| Module | Exports |
|---|---|
| `config.js` | the config object (section 3) |
| `core/ApiError.js` | `new ApiError(statusCode, message, code, details, headers)`; statics `badRequest`, `unauthorized`, `forbidden`, `notFound`, `conflict`, `unprocessableEntity`, `internal`, `notImplemented`, `badGateway`, `serviceUnavailable` - all `(message, code, details)`; `validation(message, details)`; `tooManyRequests(message, code, details, headers)`; `fromResult(result)`; `isApiError(error)` |
| `core/ApiResponse.js` | `{ ApiResponse, buildPayload }`; `ApiResponse.success(res, data, message, statusCode = 200)`, `.created(res, data, message)`, `.accepted(res, data, message)`, `.paginated(res, items, pagination, message)`, `.fromResult(res, result)`, `.error(res, error)` (error handler only) |
| `database/index.js` | `connect(uri?)`, `disconnect()`, `healthCheck()`, `ensureIndexes()`, `withTransaction(fn, { maxRetries, maxRetryTimeMS, session })`, `isTransientTransactionError(e)`, `isDuplicateKeyError(e)`, `dbNameFromUri(uri)` |
| `database/models/index.js` | every model by name: `const { Payment, Refund } = require('../../database/models/index.js')` (or require one file: `require('../../database/models/payment.js')`) |
| `database/dbo/merchantDBO.js` | `findMerchantById(id, opts)`, `findActiveMerchantById(id, opts)`, `getMerchantSettings(merchantId, opts)` (creates the defaults on first access) |
| `database/dbo/gatewayDBO.js` | `DEFAULT_GATEWAYS`, `ensureDefaultGateways()`, `findGatewayByCode(code, { session })`, `listGateways({ enabledOnly })` (lean, ordered by priority) |
| `database/dbo/paymentDBO.js` | section 9.6 |
| `middleware/apiKeyAuth.js` | `validateMerchant`, `extractMerchantCredentials(req)` -> `{ merchantId, secret }` or `null` |
| `middleware/auth.js` | `authenticate`, `extractBearerToken(req)` |
| `middleware/roleAccessCheck.js` | `requireRole`, `requireMerchantScope`, `requireMerchantAccess(permission)`, `scopeToMerchantParam`, `isStaff(req)`, `merchantFilter(req)`, `assertMerchantAccess`, `requestedMerchantId(req)` |
| `middleware/idempotency.js` | `idempotency({ required })`, `computeRequestHash(req)`, `IDEMPOTENCY_HEADER`, `IDEMPOTENCY_REPLAYED_HEADER` |
| `middleware/rateLimiter.js` | `createRateLimiter(options)`, `apiRateLimiter`, `merchantRateLimiter`, `authRateLimiter`, `loginAccountRateLimiter` |
| `middleware/errorHandler.js` | `apiErrorHandler`, `notFoundHandler`, `normalizeError` |
| `shared/utils/serviceResult.js` | `ok`, `created`, `page`, `fail`, `unwrap`, `notImplemented` |
| `shared/utils/context.js` | `buildContext(req)`, `systemContext(requestId, name)` |
| `shared/utils/ids.js` | `ID_PREFIX`, `newId(kind)`, `hasPrefix(id, kind)`, `randomString(length)`, `randomDigits(length)` |
| `shared/utils/money.js` | `BPS_DENOMINATOR`, `MAX_AMOUNT`, `isMinorUnits`, `assertMinorUnits`, `percentOf(amount, bps)`, `calcFee(amount, { percentBps, fixed })` (half-up, never more than the amount), `effectiveBps(amount, fee)`, `sumMinor(amounts)`, `allocate(total, weights)` (parts always add up to total), `formatMinor(amount, currency)`, `isSupportedCurrency` |
| `shared/utils/crypto.js` | `GATEWAY_SIGNATURE_HEADER`, `sha256Hex`, `hmacSha256Hex`, `timingSafeEqualStr`, `canonicalJson`, `hashApiKey`, `generateApiKey`, `looksLikeApiKey`, `hashPassword`, `verifyPassword` |
| `shared/utils/merchantSecretBox.js` | `sealMerchantSecret(merchantId, secret)`, `openMerchantSecret(merchantId, box)` - the encrypted copy of a merchant secret |
| `shared/utils/jwt.js` | `TokenType`, `signAccessToken(user)`, `signRefreshToken(user)`, `issueTokens(user)`, `verifyAccessToken(token)`, `verifyRefreshToken(token)` (throw `401 TOKEN_EXPIRED` / `INVALID_TOKEN`) |
| `shared/utils/pagination.js` | `parsePagination(query, { defaultLimit, maxLimit })` -> `{ page, limit, skip }`, `parseSort(value, allowed, fallback)` -> `{ sort, field }`, `buildPagination(page, limit, totalItems)`, `paginate(Model, filter, { page, limit, sort, select, session })` -> `{ items, pagination }`, `dateRangeFilter(from, to, field)`, `DEFAULT_LIMIT`, `MAX_LIMIT` |
| `shared/utils/serialize.js` | `toPublic(value)`, `serialize(doc, hiddenFields)`, `serializeMany(docs, hiddenFields)` |
| `shared/utils/activity.js` | `recordActivity({ ctx, action, resourceType, resourceId, merchantId, description, changes, metadata, actor, session })` |
| `shared/utils/logger.js` | `enrichLog(res, context, step)`, `extraLogger(reqId, context, rawMessage, step, type)` |
| `shared/utils/maskSensitiveData.js` | `maskSensitiveData(value)` (log lines), `maskForAudit(value)` (activity log, section 4.11), `MASK` |
| `shared/utils/sleep.js` | `sleep(ms)` |
| `shared/loggers/AppLogger.js` | `AppLogger.info(columns, payload)`, `.warn`, `.error`, `.debug` (same arguments), `close()` |
| `shared/lock/index.js` | `{ lockManager, lockKey, MongoLockManager }` - section 9.6 |
| `shared/queue/index.js` | `{ queue, MongoJobQueue, UnrecoverableJobError, RetryJobLater, computeBackoffMs }` - section 11 |
| `schema/common.js` | section 4.4 |
| `types/*.js` | section 7.1 |
| `types/permissions.js` | `PermissionMatrix`, `getPermissionsForRole(role, merchantAccess)` - section 10 |
| `types/enums/httpStatusCode.js` | `HttpStatus` (`OK`, `CREATED`, `ACCEPTED`, `BAD_REQUEST`, ... ), `HttpStatusMessages`, `HttpStatusTypes` |
| `modules/payment/gateways/GatewayFactory.js` | `{ GatewayFactory }` - section 9.1 |

---

## 7. Data model

All models are FOUNDATION files in `src/database/models/` (one file per collection, `module.exports = <Model>`; also available from the barrel `src/database/models/index.js`). Common rules: `_id` is a generated prefixed string; `versionKey` is off; `createdAt` / `updatedAt` are maintained by Mongoose unless stated; JSON exposes `id`. Queries that list by merchant must use the leading fields of an existing index - if you need a new index, report it (do not edit a model).

### 7.1 Status constants and enums (`src/types/*.js`)

Generated from the code. `NAME` alone means the value equals the key (`PaymentStatus.CAPTURED === 'CAPTURED'`); `KEY`=`"value"` otherwise.

#### `src/types/paymentStatus.js`

- `PaymentStatus`: `CREATED` `PENDING` `AUTHORIZED` `CAPTURED` `FAILED` `CANCELLED` `PARTIALLY_REFUNDED` `REFUNDED`
- `PaymentTransitions`:
  - `CREATED`: `["PENDING","AUTHORIZED","CAPTURED","FAILED","CANCELLED"]`
  - `PENDING`: `["AUTHORIZED","CAPTURED","FAILED","CANCELLED"]`
  - `AUTHORIZED`: `["CAPTURED","CANCELLED"]`
  - `CAPTURED`: `["PARTIALLY_REFUNDED","REFUNDED"]`
  - `PARTIALLY_REFUNDED`: `["PARTIALLY_REFUNDED","REFUNDED"]`
  - `FAILED`: `[]`
  - `CANCELLED`: `[]`
  - `REFUNDED`: `[]`
- `TerminalPaymentStatuses` = `["FAILED","CANCELLED","REFUNDED"]`
- `CapturedPaymentStatuses` = `["CAPTURED","PARTIALLY_REFUNDED","REFUNDED"]`
- `RefundablePaymentStatuses` = `["CAPTURED","PARTIALLY_REFUNDED"]`
- `canTransition(...)` - function (see JSDoc in the file)

#### `src/types/refundStatus.js`

- `RefundStatus`: `PENDING` `PROCESSED` `FAILED`
- `TerminalRefundStatuses` = `["PROCESSED","FAILED"]`

#### `src/types/chargebackStatus.js`

- `ChargebackStatus`: `OPEN` `WON` `LOST` (section 8.11)
- `ChargebackOutcomes` = `["WON","LOST"]`

#### `src/types/statusMapping.js`

- `MappableStatuses` = `["CREATED","PENDING","AUTHORIZED","CAPTURED","FAILED","CANCELLED","PARTIALLY_REFUNDED","REFUNDED","PROCESSED"]` - what `StatusCode.abbreviation` may be (every payment and refund status)
- `DefaultStatusCode`: one key per mappable status, value = key (the codes of the default status codes seeded at boot)
- `StatusMappingResolution`: `MATCHED` `OVERRIDDEN` `NOT_APPLIED` `UNMAPPED` (`PaymentEvent.data.resolution` of the status mapping entries, section 8.6)

#### `src/types/gatewayOutcome.js`

- `GatewayOutcome`: `SUCCESS` `FAILED` `PENDING` `TIMEOUT`
- `GatewayOperation`: `AUTHORIZE` `CAPTURE` `VOID` `REFUND` `FETCH_STATUS` `FETCH_REFUND_STATUS`
- `GatewayCode`: `RAZORPAY`=`"razorpay"` (the acquirers PayFlow ships; codes onboarded later are added here)
- `GatewayCodes` = `["razorpay"]`
- `GATEWAY_CODE_PATTERN` = `/^[a-z][a-z0-9_]{1,39}$/` - request validation also requires a registered client (`src/schema/common.js`)
- `GatewayErrorCode`: `GATEWAY_UNAVAILABLE` `GATEWAY_ERROR` `GATEWAY_TIMEOUT` `RATE_LIMITED` `CARD_DECLINED` `INSUFFICIENT_FUNDS` `EXPIRED_CARD` `INVALID_CARD` `AUTHENTICATION_FAILED` `FRAUD_SUSPECTED` `LIMIT_EXCEEDED` `INVALID_REQUEST` `INVALID_STATE` `TRANSACTION_NOT_FOUND` `AMOUNT_EXCEEDS_AUTHORIZED` `REFUND_EXCEEDS_CAPTURED`
- `RetryableGatewayErrorCodes` = `["GATEWAY_UNAVAILABLE","GATEWAY_ERROR","GATEWAY_TIMEOUT","RATE_LIMITED"]`
- `isRetryableGatewayError(...)` - function (see JSDoc in the file)
- `PaymentFailureCode`: `GATEWAY_UNAVAILABLE` `GATEWAY_ERROR` `GATEWAY_TIMEOUT` `RATE_LIMITED` `CARD_DECLINED` `INSUFFICIENT_FUNDS` `EXPIRED_CARD` `INVALID_CARD` `AUTHENTICATION_FAILED` `FRAUD_SUSPECTED` `LIMIT_EXCEEDED` `INVALID_REQUEST` `INVALID_STATE` `TRANSACTION_NOT_FOUND` `AMOUNT_EXCEEDS_AUTHORIZED` `REFUND_EXCEEDS_CAPTURED` `NO_GATEWAY_AVAILABLE` `ALL_GATEWAYS_FAILED` `PENDING_EXPIRED` `MANUALLY_CLOSED` `RISK_RULE_BLOCKED` `VELOCITY_LIMIT_EXCEEDED` (the last two: refused by the merchant's risk controls before routing, section 8.9)
- `AttemptStatus`: `INITIATED` `SUCCESS` `FAILED` `PENDING` `TIMEOUT`
- `AttemptResolution`: `SUCCESS` `FAILED` `VOIDED`
- `GatewayTxnStatus`: `PENDING` `AUTHORIZED` `CAPTURED` `FAILED` `VOIDED` `PROCESSED`
- `GatewayTxnKind`: `PAYMENT` `REFUND`
- `HealthStatus`: `UP` `DEGRADED` `DOWN`
- `CircuitState`: `CLOSED` `OPEN` `HALF_OPEN`
- `DowntimeSource`: `HEALTH_CHECK` `CIRCUIT_BREAKER` `MANUAL`

#### `src/types/routingStrategy.js`

- `RoutingStrategy`: `PRIORITY` (routing is manual since 2026-12-20, section 12.2; decisions stored before keep `SUCCESS_RATE`, `LOWEST_COST` or `WEIGHTED`)
- `RoutingSource`: `RULE` `MERCHANT_PRIORITY` (older decisions may carry `REQUEST_OVERRIDE`, `MERCHANT_DEFAULT` or `PLATFORM_DEFAULT`)
- `RoutingRejectionReason`: `EXCLUDED_BY_REQUEST` `GATEWAY_DISABLED` `GATEWAY_NOT_CONFIGURED` `NO_MERCHANT_ACQUIRER` `BLOCKED_BY_RULE` `NOT_ALLOWED_BY_RULE` `METHOD_NOT_SUPPORTED` `CURRENCY_NOT_SUPPORTED` `AMOUNT_OUT_OF_RANGE` `GATEWAY_DOWN` `CIRCUIT_OPEN`
- `DefaultRoutingWeights`: `successRate`=`50`, `cost`=`30`, `latency`=`10`, `priority`=`10`

#### `src/types/paymentMethods.js`

- `PaymentMethod`: `CARD`=`"card"`, `UPI`=`"upi"`, `NETBANKING`=`"netbanking"`, `WALLET`=`"wallet"`
- `PaymentMethods` = `["card","upi","netbanking","wallet"]`
- `CardNetwork`: `VISA`=`"visa"`, `MASTERCARD`=`"mastercard"`, `RUPAY`=`"rupay"`, `AMEX`=`"amex"`
- `CardNetworks` = `["visa","mastercard","rupay","amex"]`
- `Currency`: `INR` `USD` `AED`
- `Currencies` = `["INR","USD","AED"]`
- `DEFAULT_CURRENCY` = `"INR"`
- `CaptureMode`: `AUTO`=`"auto"`, `MANUAL`=`"manual"`
- `PaymentSource`: `API`=`"api"`, `PANEL`=`"panel"`

#### `src/types/riskControls.js`

- `RiskRule`: `IP_NOT_WHITELISTED` `CURRENCY_NOT_ALLOWED` `EMAIL_BLOCKED` `DOMAIN_BLOCKED` `PHONE_BLOCKED` `VPA_BLOCKED` (`failure.details.rule` of `RISK_RULE_BLOCKED`)
- `MonitoringRuleLists` = `["whitelistIps","blockedEmails","blockedPhones","blockedVpas","blockedDomains","allowedCurrencies"]`
- `VelocityPeriods` = `["daily","weekly","monthly","quarterly","halfYearly","yearly"]` (checking order)
- `VelocityMethods` = `["card","upi","wallet","netbanking"]`
- `VelocityScope`: `PER_TRANSACTION` `PERIOD`
- `VelocityCountedStatuses` = `["CREATED","PENDING","AUTHORIZED","CAPTURED","PARTIALLY_REFUNDED","REFUNDED"]`
- `VELOCITY_TIMEZONE` = `"Asia/Kolkata"`; `MAX_RULE_LIST` = `500`

#### `src/types/paymentMethodMasters.js`

- `PaymentMethodKind`: `CARDS`=`"cards"`, `UPI`=`"upi"`, `BANKS`=`"banks"`, `WALLETS`=`"wallets"`; `PaymentMethodKinds` = the four values
- `MasterCardType`: `CREDIT` `DEBIT`; `MasterCardTypes`
- `KindMethod`: kind -> `PaymentMethod` (`cards`->`card`, `upi`->`upi`, `banks`->`netbanking`, `wallets`->`wallet`)
- `ReferencedKinds` = `["banks","wallets"]` (codes referenced by gateway services and merchant payment methods)
- `MASTER_CODE_PATTERN` = `/^[A-Z0-9_.-]{1,40}$/`; `LogoContentType`: `PNG`=`"image/png"`, `JPEG`=`"image/jpeg"`, `WEBP`=`"image/webp"`; `MAX_LOGO_BYTES` = 204800

#### `src/types/countries.js`

- `COUNTRY_CODES` (ISO-3166-1 alpha-2, assigned codes), `COUNTRY_NAME_ALIASES` (common English names, lower-case -> code), `toCountryCode(value)` (code or name -> code | null), `isCountryCode(value)`

#### `src/types/roles.js`

- `Roles`: `SUPER_ADMIN`=`"super_admin"`, `ADMIN`=`"admin"`, `MERCHANT`=`"merchant"`
- `StaffRoles` = `["super_admin","admin"]`, `isStaffRole(role)`
- `RoleSets`:
  - `ALL`: `["super_admin","admin","merchant"]`
  - `STAFF`: `["super_admin","admin"]`
  - `SUPER`: `["super_admin"]`
- `ActorType`: `USER`=`"user"`, `API_KEY`=`"api_key"`, `SYSTEM`=`"system"`, `GATEWAY`=`"gateway"`
- `UserStatus`: `ACTIVE` `DISABLED`
- `MerchantStatus`: `ACTIVE` `SUSPENDED`
- `ApiKeyStatus`: `ACTIVE` `REVOKED`

#### `src/types/gatewayCredentialStatus.js`

- `GatewayCredentialStatus`: `ACTIVE` `DISABLED`

#### `src/types/webhookTypes.js`

- `WebhookEventTypes`: `PAYMENT_PENDING`=`"payment.pending"`, `PAYMENT_AUTHORIZED`=`"payment.authorized"`, `PAYMENT_CAPTURED`=`"payment.captured"`, `PAYMENT_FAILED`=`"payment.failed"`, `PAYMENT_CANCELLED`=`"payment.cancelled"`, `REFUND_PENDING`=`"refund.pending"`, `REFUND_PROCESSED`=`"refund.processed"`, `REFUND_FAILED`=`"refund.failed"`, `WEBHOOK_TEST`=`"webhook.test"`
- `SubscribableWebhookEventTypes` = `["payment.pending","payment.authorized","payment.captured","payment.failed","payment.cancelled","refund.pending","refund.processed","refund.failed"]`
- `WEBHOOK_ALL_EVENTS` = `"*"`
- `GatewayCallbackTypes`: `PAYMENT_AUTHORIZED`=`"payment.authorized"`, `PAYMENT_CAPTURED`=`"payment.captured"`, `PAYMENT_FAILED`=`"payment.failed"`, `REFUND_PROCESSED`=`"refund.processed"`, `REFUND_FAILED`=`"refund.failed"`
- `WebhookEndpointStatus`: `ENABLED` `DISABLED`
- `WebhookDeliveryStatus`: `PENDING` `DELIVERING` `SUCCEEDED` `RETRYING` `FAILED`
- `InboundEventStatus`: `RECEIVED` `PROCESSED` `IGNORED` `FAILED`
- `InboundCallbackResult`: `PROCESSED` `DUPLICATE` `IGNORED`
- `WEBHOOK_API_VERSION` = `"2026-01"`

#### `src/types/ledgerAccounts.js`

- `LedgerAccountKind`: `MERCHANT_PAYABLE` `GATEWAY_RECEIVABLE` `PLATFORM_REVENUE` `PLATFORM_BANK` `PLATFORM_EXPENSE`
- `LedgerAccountType`: `ASSET` `LIABILITY` `REVENUE` `EXPENSE` `EQUITY`
- `LedgerDirection`: `DEBIT` `CREDIT`
- `LedgerOwnerType`: `PLATFORM` `MERCHANT` `GATEWAY`
- `LedgerTxnType`: `PAYMENT_CAPTURE` `PAYMENT_FEE` `REFUND` `GATEWAY_SETTLEMENT` `ADJUSTMENT`
- `LedgerAccountDefinitions`:
  - `MERCHANT_PAYABLE`: `{"type":"LIABILITY","normalSide":"CREDIT","ownerType":"MERCHANT"}`
  - `GATEWAY_RECEIVABLE`: `{"type":"ASSET","normalSide":"DEBIT","ownerType":"GATEWAY"}`
  - `PLATFORM_REVENUE`: `{"type":"REVENUE","normalSide":"CREDIT","ownerType":"PLATFORM"}`
  - `PLATFORM_BANK`: `{"type":"ASSET","normalSide":"DEBIT","ownerType":"PLATFORM"}`
  - `PLATFORM_EXPENSE`: `{"type":"EXPENSE","normalSide":"DEBIT","ownerType":"PLATFORM"}`
- `ledgerAccountCode`: `merchantPayable(merchantId, currency)`, `gatewayReceivable(gatewayCode, currency)`, `platformRevenue(currency)`, `platformBank(currency)`, `platformExpense(currency)` -> account code
- `ledgerIdempotencyKey`: `capture(paymentId)`, `fee(paymentId)`, `refund(refundId)`, `settlement(settlementId)` -> `LedgerTransaction.idempotencyKey`

#### `src/types/settlementStatus.js`

- `SettlementStatus`: `GENERATED` `POSTED`

#### `src/types/jobNames.js`

- `JobNames`: `WEBHOOK_DELIVER`=`"webhook.deliver"`, `PAYMENT_POLL_STATUS`=`"payment.poll_status"`, `PAYMENT_RESOLVE_TIMEOUT`=`"payment.resolve_timeout"`, `PAYMENT_SWEEP_STUCK`=`"payment.sweep_stuck"`, `PAYMENT_SWEEP_AUTHORIZED`=`"payment.sweep_authorized"`, `PAYMENT_AUTO_CAPTURE`=`"payment.auto_capture"`, `PAYMENT_REVERSE_LATE_CHARGE`=`"payment.reverse_late_charge"`, `REFUND_POLL_STATUS`=`"refund.poll_status"`, `REFUND_SWEEP_PENDING`=`"refund.sweep_pending"`, `GATEWAY_HEALTH_CHECK`=`"gateway.health_check"`, `GATEWAY_TRANSACTIONS_SYNC`=`"reconciliation.sync_transactions"` (stored name kept: a recurring job is one document keyed by its name) (the test fixture's `gateway.sim_callback` is not an application job)
- `JobStatus`: `QUEUED` `ACTIVE` `COMPLETED` `DEAD`
- `JobBackoffType`: `EXPONENTIAL`=`"exponential"`, `FIXED`=`"fixed"`

#### `src/types/activityActions.js`

- `ActivityActions` (`AUTH_REGISTERED`, `API_KEY_CREATED` / `API_KEY_ROTATED` / `API_KEY_REVOKED`, `MERCHANT_CREDENTIALS_REGENERATED`, the three `MERCHANT_GATEWAY_CREDENTIALS_*` actions (replaced by `MERCHANT_ACQUIRERS_UPDATED`), `GATEWAY_TRANSACTIONS_SYNCED`, `RECONCILIATION_STARTED`, `DISCREPANCY_UPDATED` and `DISCREPANCY_INJECTED` are no longer written; they stay so that the activity-log `action` filter still accepts older entries): `AUTH_REGISTERED`=`"auth.registered"`, `AUTH_LOGIN`=`"auth.login"`, `AUTH_LOGIN_FAILED`=`"auth.login_failed"`, `AUTH_LOGOUT`=`"auth.logout"`, `AUTH_PASSWORD_CHANGED`=`"auth.password_changed"`, `MERCHANT_CREATED`=`"merchant.created"`, `MERCHANT_UPDATED`=`"merchant.updated"`, `MERCHANT_STATUS_CHANGED`=`"merchant.status_changed"`, `MERCHANT_SETTINGS_UPDATED`=`"merchant.settings_updated"`, `MERCHANT_SECRET_VIEWED`=`"merchant.secret_viewed"` (section 13.2), `MERCHANT_CREDENTIALS_REGENERATED`=`"merchant.credentials_regenerated"`, `MERCHANT_ACQUIRERS_UPDATED`=`"merchant.acquirers_updated"`, `MERCHANT_PAYMENT_METHODS_UPDATED`=`"merchant.payment_methods_updated"`, `MERCHANT_MONITORING_RULES_UPDATED`=`"merchant.monitoring_rules_updated"`, `MERCHANT_VELOCITY_LIMITS_UPDATED`=`"merchant.velocity_limits_updated"` (section 13.2), `MERCHANT_GATEWAY_CREDENTIALS_UPDATED`=`"merchant.gateway_credentials_updated"`, `MERCHANT_GATEWAY_CREDENTIALS_STATUS_CHANGED`=`"merchant.gateway_credentials_status_changed"`, `MERCHANT_GATEWAY_CREDENTIALS_REMOVED`=`"merchant.gateway_credentials_removed"`, `USER_CREATED`=`"user.created"`, `USER_UPDATED`=`"user.updated"`, `USER_DISABLED`=`"user.disabled"`, `USER_DELETED`=`"user.deleted"`, `API_KEY_CREATED`=`"api_key.created"`, `API_KEY_ROTATED`=`"api_key.rotated"`, `API_KEY_REVOKED`=`"api_key.revoked"`, `GATEWAY_CREATED`=`"gateway.created"` (a credentials-only acquirer was created; `changes.after` holds the row's definition - field definitions, never a value), `GATEWAY_UPDATED`=`"gateway.updated"`, `GATEWAY_TRANSACTIONS_SYNCED`=`"gateway.transactions_synced"`, `GATEWAY_CIRCUIT_RESET`=`"gateway.circuit_reset"`, `GATEWAY_HEALTH_CHECKED`=`"gateway.health_checked"`, `GATEWAY_STATUS_MAPPING_UPDATED`=`"gateway.status_mapping_updated"`, `GATEWAY_SERVICES_UPDATED`=`"gateway.services_updated"`, `STATUS_CODE_CREATED`=`"status_code.created"`, `STATUS_CODE_UPDATED`=`"status_code.updated"`, `PAYMENT_METHOD_CREATED`=`"payment_method.created"`, `PAYMENT_METHOD_UPDATED`=`"payment_method.updated"`, `PAYMENT_METHOD_LOGO_UPDATED`=`"payment_method.logo_updated"`, `PAYMENT_METHOD_LOGO_REMOVED`=`"payment_method.logo_removed"`, `BIN_RANGE_CREATED`=`"bin_range.created"`, `BIN_RANGE_UPDATED`=`"bin_range.updated"`, `BIN_RANGE_DELETED`=`"bin_range.deleted"`, `BIN_RANGES_UPLOADED`=`"bin_range.uploaded"`, `ROUTING_RULE_CREATED`=`"routing_rule.created"`, `ROUTING_RULE_UPDATED`=`"routing_rule.updated"`, `ROUTING_RULE_DELETED`=`"routing_rule.deleted"`, `PAYMENT_CREATED`=`"payment.created"`, `PAYMENT_CAPTURED`=`"payment.captured"`, `PAYMENT_CANCELLED`=`"payment.cancelled"`, `PAYMENT_SYNCED`=`"payment.synced"`, `PAYMENT_STATUS_CHANGED`=`"payment.status_changed"` (section 8.10), `REFUND_CREATED`=`"refund.created"`, `CHARGEBACK_CREATED`=`"chargeback.created"`, `CHARGEBACK_RESOLVED`=`"chargeback.resolved"` (section 8.11), `PAYMENT_STATUS_MAPPING_FAILED`=`"payment.status_mapping_failed"`, `REFUND_STATUS_MAPPING_FAILED`=`"refund.status_mapping_failed"`, `PAYMENT_PAID_METHOD_MISMATCH`=`"payment.paid_method_mismatch"` (section 8.8), `PAYMENT_VELOCITY_THRESHOLD_REACHED`=`"payment.velocity_threshold_reached"` (section 8.9), `WEBHOOK_ENDPOINT_CREATED`=`"webhook_endpoint.created"`, `WEBHOOK_ENDPOINT_UPDATED`=`"webhook_endpoint.updated"`, `WEBHOOK_ENDPOINT_DELETED`=`"webhook_endpoint.deleted"`, `WEBHOOK_DELIVERY_REPLAYED`=`"webhook_delivery.replayed"`, `WEBHOOK_TEST_SENT`=`"webhook_endpoint.test_sent"`, `SETTLEMENT_GENERATED`=`"settlement.generated"`, `RECONCILIATION_STARTED`=`"reconciliation.started"`, `DISCREPANCY_UPDATED`=`"discrepancy.updated"`, `DISCREPANCY_INJECTED`=`"discrepancy.injected"`
- `ActivityResourceTypes` (`RECONCILIATION_REPORT` and `DISCREPANCY` are no longer written, kept for older entries): `USER`=`"User"`, `MERCHANT`=`"Merchant"`, `MERCHANT_SETTINGS`=`"MerchantSettings"`, `MERCHANT_RISK_SETTINGS`=`"MerchantRiskSettings"`, `MERCHANT_GATEWAY_CREDENTIAL`=`"MerchantGatewayCredential"`, `API_KEY`=`"ApiKey"`, `GATEWAY`=`"Gateway"`, `ROUTING_RULE`=`"RoutingRule"`, `STATUS_CODE`=`"StatusCode"`, `PAYMENT_METHOD`=`"PaymentMethod"`, `BIN_RANGE`=`"BinRange"`, `PAYMENT`=`"Payment"`, `REFUND`=`"Refund"`, `CHARGEBACK`=`"Chargeback"`, `WEBHOOK_ENDPOINT`=`"WebhookEndpoint"`, `WEBHOOK_DELIVERY`=`"WebhookDelivery"`, `SETTLEMENT`=`"Settlement"`, `RECONCILIATION_REPORT`=`"ReconciliationReport"`, `DISCREPANCY`=`"Discrepancy"`

#### `src/types/stepStatus.js`

- `StepStatus`: `REQUEST_RECEIVED` `RESPONSE_SENT` `INVALID_REQUEST` `RATE_LIMIT_EXCEEDED` `UNHANDLED_ERROR` `REQUEST_REJECTED` `API_KEY_AUTH_FAILED` `MERCHANT_SECRET_UNREADABLE` `MERCHANT_SECRET_NOT_STORED` `JWT_AUTH_FAILED` `ACCESS_DENIED` `LOGIN_SUCCEEDED` `LOGIN_FAILED` `IDEMPOTENT_REPLAY` `IDEMPOTENCY_CONFLICT` `PAYMENT_CREATED` `ROUTING_DECIDED` `ATTEMPT_STARTED` `ATTEMPT_SUCCEEDED` `ATTEMPT_FAILED` `ATTEMPT_TIMEOUT` `ATTEMPT_PENDING` `FALLBACK_TRIGGERED` `PAYMENT_PENDING` `PAYMENT_AUTHORIZED` `PAYMENT_CAPTURED` `PAYMENT_FAILED` `PAYMENT_CANCELLED` `CAPTURE_FAILED` `VOID_FAILED` `REFUND_CREATED` `REFUND_PROCESSED` `REFUND_FAILED` `STATUS_SYNCED` `GATEWAY_CALLBACK_RECEIVED` `TIMEOUT_RESOLVED` `PENDING_EXPIRED` `STATUS_MAPPED` `STATUS_MAPPING_NOT_APPLIED` `STATUS_MAPPING_FAILED` `ACQUIRER_ACCOUNT_CHANGED` `CHECKOUT_METHODS_UNRESTRICTED` `PAID_METHOD_MISMATCH` `RISK_RULE_BLOCKED` `VELOCITY_LIMIT_EXCEEDED` `VELOCITY_THRESHOLD_REACHED` `CHARGEBACK_OPENED` `CHARGEBACK_RESOLVED` `REFUND_UNRESOLVED` `REFUND_GATEWAY_CONFLICT` `EXTERNAL_REFUND_DETECTED` `GATEWAY_REQUEST` `GATEWAY_RESPONSE` `GATEWAY_HEALTH_CHANGED` `GATEWAY_CIRCUIT_CHANGED` `GATEWAY_DOWNTIME_STARTED` `GATEWAY_DOWNTIME_ENDED` `WEBHOOK_DISPATCHED` `WEBHOOK_DELIVERED` `WEBHOOK_DELIVERY_FAILED` `WEBHOOK_DELIVERY_EXHAUSTED` `INBOUND_CALLBACK_RECEIVED` `INBOUND_CALLBACK_DUPLICATE` `INBOUND_CALLBACK_REJECTED` `LEDGER_POSTED` `SETTLEMENT_GENERATED` `GATEWAY_SYNC_FAILED` `JOB_STARTED` `JOB_COMPLETED` `JOB_RETRY_SCHEDULED` `JOB_DEAD` `JOB_STALLED` `LOCK_LEASE_LOST` `SERVER_STARTED` `SERVER_STOPPED` `DB_CONNECTED` `DB_ERROR` `DB_INDEXES_SYNCED`
- `PaymentEventTypes` = `["PAYMENT_CREATED","ROUTING_DECIDED","ATTEMPT_STARTED","ATTEMPT_SUCCEEDED","ATTEMPT_FAILED","ATTEMPT_TIMEOUT","ATTEMPT_PENDING","FALLBACK_TRIGGERED","PAYMENT_PENDING","PAYMENT_AUTHORIZED","PAYMENT_CAPTURED","PAYMENT_FAILED","PAYMENT_CANCELLED","CAPTURE_FAILED","VOID_FAILED","REFUND_CREATED","REFUND_PROCESSED","REFUND_FAILED","EXTERNAL_REFUND_DETECTED","STATUS_SYNCED","GATEWAY_CALLBACK_RECEIVED","TIMEOUT_RESOLVED","PENDING_EXPIRED","STATUS_MAPPED","STATUS_MAPPING_NOT_APPLIED","STATUS_MAPPING_FAILED","ACQUIRER_ACCOUNT_CHANGED","CHECKOUT_METHODS_UNRESTRICTED","PAID_METHOD_MISMATCH","RISK_RULE_BLOCKED","VELOCITY_LIMIT_EXCEEDED","VELOCITY_THRESHOLD_REACHED","CHARGEBACK_OPENED","CHARGEBACK_RESOLVED"]`

#### `src/types/errorCodes.js`

- `ErrorCodes`: `VALIDATION_ERROR` `BAD_REQUEST` `MERCHANT_REQUIRED` `IDEMPOTENCY_KEY_REQUIRED` `IDEMPOTENCY_KEY_INVALID` `UNAUTHENTICATED` `INVALID_TOKEN` `TOKEN_EXPIRED` `INVALID_CREDENTIALS` `WEBHOOK_SIGNATURE_INVALID` `FORBIDDEN` `USER_DISABLED` `MERCHANT_SUSPENDED` `STATUS_CHECK_NOT_ALLOWED` `NOT_FOUND` `ROUTE_NOT_FOUND` `GATEWAY_NOT_FOUND` `MERCHANT_NOT_FOUND` `MERCHANT_SECRET_UNAVAILABLE` `CONFLICT` `CONCURRENT_MODIFICATION` `RESOURCE_LOCKED` `ACQUIRER_ACCOUNT_IN_USE` `IDEMPOTENCY_IN_PROGRESS` `EMAIL_ALREADY_EXISTS` `LAST_SUPER_ADMIN` `INVALID_PAYMENT_STATE` `REFUND_NOT_ALLOWED` `DUPLICATE_MERCHANT_REFUND_ID` `WEBHOOK_DELIVERY_NOT_REPLAYABLE` `JOB_NOT_RETRYABLE` `STATUS_CODE_ALREADY_EXISTS` `STATUS_CODE_IN_USE` `GATEWAY_ALREADY_EXISTS` `PAYMENT_METHOD_ALREADY_EXISTS` `PAYMENT_METHOD_IN_USE` `BIN_RANGE_OVERLAP` `CHARGEBACK_EXISTS` `CHARGEBACK_RESOLVED` `PAYLOAD_TOO_LARGE` `UNPROCESSABLE` `IDEMPOTENCY_KEY_REUSED` `AMOUNT_OUT_OF_RANGE` `CAPTURE_AMOUNT_INVALID` `REFUND_AMOUNT_EXCEEDS_AVAILABLE` `CHARGEBACK_AMOUNT_EXCEEDS_AVAILABLE` `INVALID_ROUTING_RULE` `WEBHOOK_ENDPOINT_LIMIT_REACHED` `NOTHING_TO_SETTLE` `LEDGER_CURRENCY_MISMATCH` `GATEWAY_CREDENTIALS_REJECTED` `RATE_LIMITED` `INTERNAL_ERROR` `LEDGER_UNBALANCED` `NOT_IMPLEMENTED` `GATEWAY_ERROR` `SERVICE_UNAVAILABLE` `NO_GATEWAY_AVAILABLE` `GATEWAY_NOT_CONFIGURED` `GATEWAY_UNAVAILABLE` `CHECKOUT_TOKEN_INVALID` `CHECKOUT_SIGNATURE_INVALID` `CHECKOUT_MISMATCH`

`ledgerAccountCode` and `ledgerIdempotencyKey` are builders (functions), section 12.3. `PaymentFailureCode` = every `GatewayErrorCode` plus `NO_GATEWAY_AVAILABLE`, `ALL_GATEWAYS_FAILED`, `PENDING_EXPIRED`, `MANUALLY_CLOSED` (section 8.10), `RISK_RULE_BLOCKED`, `VELOCITY_LIMIT_EXCEEDED`.

### 7.2 Id prefixes (`src/shared/utils/ids.js`)

| Kind (`newId(kind)`) | Prefix |
|---|---|
| `merchant` | `mer_` |
| `merchantSettings` | `mset_` |
| `merchantRiskSettings` | `mrs_` |
| `user` | `usr_` |
| `apiKey` | `key_` |
| `gateway` | `gw_` |
| `gatewayMetric` | `gwm_` |
| `gatewayDowntime` | `gwd_` |
| `merchantGatewayCredential` | `mgc_` |
| `routingRule` | `rule_` |
| `statusCode` | `sc_` |
| `gatewayStatusMapping` | `gsm_` |
| `gatewayServices` | `gsv_` |
| `paymentMethod` | `pm_` |
| `binRange` | `bin_` |
| `payment` | `pay_` |
| `paymentAttempt` | `att_` |
| `paymentEvent` | `pev_` |
| `refund` | `ref_` |
| `chargeback` | `cbk_` |
| `idempotencyKey` | `idem_` |
| `webhookEndpoint` | `whe_` |
| `webhookDelivery` | `whd_` |
| `inboundGatewayEvent` | `ige_` |
| `ledgerAccount` | `acc_` |
| `ledgerTransaction` | `ltx_` |
| `gatewayTransaction` | `gtx_` |
| `settlement` | `stl_` |
| `settlementItem` | `sti_` |
| `job` | `job_` |
| `activityLog` | `act_` |
| `event` | `evt_` |
| `request` | `req_` |
| `worker` | `wrk_` |
| `lockOwner` | `lko_` |

### 7.3 Collections

Generated from the Mongoose schemas. "Req" = required. `integer` = validated as a safe integer (money or count). Types `mixed` hold the shapes of section 7.4.

#### ActivityLog - collection `activity_logs`

Timestamps: `createdAt` only.

| Field | Type | Req | Default | Notes |
|---|---|---|---|---|
| `_id` | string |  | `generated id` |  |
| `merchantId` | string |  | `null` |  |
| `actor` | object | yes |  |  |
| `actor.type` | string | yes |  |  |
| `actor.id` | string | yes |  |  |
| `actor.email` | string |  | `null` |  |
| `actor.role` | string |  | `null` |  |
| `action` | string | yes |  |  |
| `resourceType` | string | yes |  |  |
| `resourceId` | string |  | `null` |  |
| `description` | string |  | `""` |  |
| `changes` | object |  | `null` |  |
| `changes.before` | mixed |  | `null` |  |
| `changes.after` | mixed |  | `null` |  |
| `metadata` | mixed |  | `{}` |  |
| `requestId` | string |  | `null` |  |
| `ip` | string |  | `null` |  |
| `userAgent` | string |  | `null` |  |
| `createdAt` | date |  |  | immutable |

Indexes:

- `{"merchantId":1,"createdAt":-1}`
- `{"createdAt":-1}`
- `{"resourceType":1,"resourceId":1,"createdAt":-1}`
- `{"actor.id":1,"createdAt":-1}`
- `{"action":1,"createdAt":-1}`

#### BinRange - collection `bin_ranges`

BIN mapping (section 13.21): which bank and card type a range of card BINs belongs to. Data only - nothing reads it at payment time (PayFlow never sees a card number). Active ranges of the same length never overlap (checked by the service under `lockKey.binRanges()`). Hard delete allowed. Timestamps: `createdAt`, `updatedAt`.

| Field | Type | Req | Default | Notes |
|---|---|---|---|---|
| `_id` | string |  | `generated id` | `bin_` |
| `country` | string | yes |  | ISO-3166 alpha-2, upper-case |
| `bankCode` | string | yes |  | maxlength 40; free text (not checked against the bank masters) |
| `cardType` | string | yes |  | maxlength 40; free text, e.g. `VISADC` |
| `binFrom` | string | yes |  | 6-8 digits |
| `binTo` | string | yes |  | as many digits as `binFrom`, `>= binFrom` |
| `binLength` | number | yes |  | `binFrom.length`; internal (not in the API resource): the overlap check compares ranges of one length (same-length digit strings compare like numbers) |
| `active` | boolean |  | `true` |  |
| `createdBy` | string |  | `null` | user id |
| `updatedBy` | string |  | `null` | user id |
| `createdAt` | date |  |  | immutable |
| `updatedAt` | date |  |  |  |

Indexes:

- `{"binLength":1,"active":1,"binFrom":1,"binTo":1}`
- `{"createdAt":-1,"_id":-1}`

#### ApiKey - collection `api_keys`

Timestamps: `createdAt`, `updatedAt`.

| Field | Type | Req | Default | Notes |
|---|---|---|---|---|
| `_id` | string |  | `generated id` |  |
| `merchantId` | string | yes |  |  |
| `name` | string | yes |  | maxlength 80; trimmed |
| `keyHash` | string | yes |  | **never returned** (`select: false`) |
| `sealedSecret` | object |  | `null` | AES-256-GCM box `{ v, iv, tag, data }` of the secret, **never returned** (`select: false`); `null` = issued before the copy existed, filled at the merchant's next successful API call |
| `prefix` | string | yes |  | first 12 characters of the secret |
| `last4` | string | yes |  |  |
| `status` | string |  | `"ACTIVE"` |  |
| `expiresAt` | date |  | `null` |  |
| `lastUsedAt` | date |  | `null` |  |
| `createdBy` | string |  | `null` |  |
| `revokedBy` | string |  | `null` |  |
| `revokedAt` | date |  | `null` |  |
| `rotatedFromId` | string |  | `null` | historical (keys rotated by the removed `/core/api-keys`) |
| `createdAt` | date |  |  | immutable |
| `updatedAt` | date |  |  |  |

The merchant secret (section 13.2): name `"Merchant secret"`, at most one `ACTIVE` key per merchant. `REVOKED` keys are historical.

Indexes:

- `{"keyHash":1}` `{"unique":true}`
- `{"merchantId":1,"status":1,"createdAt":-1}`
- `{"merchantId":1}` `{"unique":true,"partialFilterExpression":{"status":"ACTIVE"}}` (name `merchantId_active_unique`: one active secret per merchant)

#### Gateway - collection `gateways`

One row per acquirer (today: `razorpay`). Credentials are never stored here (`.env` / `config.js`). The panel / API resource adds `configuration` (`client.configurationStatus()`: `{ configured, status, mode, reason }`, never a secret). Rows of the test fixture gateways also carry a fixture-only `simulator` object (written with the raw driver; not part of the model).

Timestamps: `createdAt`, `updatedAt`.

| Field | Type | Req | Default | Notes |
|---|---|---|---|---|
| `_id` | string |  | `generated id` |  |
| `code` | string | yes |  |  |
| `name` | string | yes |  | maxlength 80; trimmed |
| `extraCredentialFields` | object[] |  |  | `[{ key, label, secret, required, help? }]`: the manually configured credential field definitions (section 13.6); absent until set; never a value |
| `credentialsOnly` | boolean |  | `false` | `true` = created with `POST /core/gateways` without an integration (section 13.6): never routed, probed or synced. Set at creation; not patchable. Always present in API responses: a row stored before the field existed is returned with `false` (normalised on read, `gatewayDBO.withGatewayDefaults`; nothing is written back) |
| `description` | string |  | `""` | maxlength 300 |
| `enabled` | boolean |  | `true` | `false` for a row created with `POST /core/gateways` |
| `priority` | number |  | `100` | min 1 |
| `supportedMethods` | string[] |  | `[]` |  |
| `supportedCurrencies` | string[] |  | `[]` |  |
| `fees` | object |  |  |  |
| `fees.card` | object |  | `null` |  |
| `fees.card.percentBps` | number |  | `0` | min 0; max 10000 |
| `fees.card.fixed` | number |  | `0` | min 0; integer |
| `fees.upi` | object |  | `null` |  |
| `fees.upi.percentBps` | number |  | `0` | min 0; max 10000 |
| `fees.upi.fixed` | number |  | `0` | min 0; integer |
| `fees.netbanking` | object |  | `null` |  |
| `fees.netbanking.percentBps` | number |  | `0` | min 0; max 10000 |
| `fees.netbanking.fixed` | number |  | `0` | min 0; integer |
| `fees.wallet` | object |  | `null` |  |
| `fees.wallet.percentBps` | number |  | `0` | min 0; max 10000 |
| `fees.wallet.fixed` | number |  | `0` | min 0; integer |
| `limits` | object |  |  |  |
| `limits.minAmount` | number |  | `100` | min 0; integer |
| `limits.maxAmount` | number |  | `100000000` | min 1; integer |
| `health` | object |  |  |  |
| `health.status` | string |  | `"UP"` |  |
| `health.lastCheckedAt` | date |  | `null` |  |
| `health.lastUpAt` | date |  | `null` |  |
| `health.lastDownAt` | date |  | `null` |  |
| `health.consecutiveFailures` | number |  | `0` |  |
| `health.consecutiveSuccesses` | number |  | `0` |  |
| `health.lastLatencyMs` | number |  | `null` |  |
| `health.lastError` | string |  | `null` |  |
| `circuit` | object |  |  |  |
| `circuit.state` | string |  | `"CLOSED"` |  |
| `circuit.consecutiveFailures` | number |  | `0` |  |
| `circuit.openedAt` | date |  | `null` |  |
| `circuit.nextProbeAt` | date |  | `null` |  |
| `circuit.lastTransitionAt` | date |  | `null` |  |
| `circuit.reason` | string |  | `null` |  |
| `createdAt` | date |  |  | immutable |
| `updatedAt` | date |  |  |  |

Indexes:

- `{"code":1}` `{"unique":true}`
- `{"enabled":1,"priority":1}`

#### GatewayDowntime - collection `gateway_downtimes`

Timestamps: `createdAt`, `updatedAt`.

| Field | Type | Req | Default | Notes |
|---|---|---|---|---|
| `_id` | string |  | `generated id` |  |
| `gatewayCode` | string | yes |  |  |
| `isOpen` | boolean |  | `true` |  |
| `startedAt` | date | yes |  |  |
| `endedAt` | date |  | `null` |  |
| `durationMs` | number |  | `null` |  |
| `detectedBy` | string | yes |  |  |
| `reason` | string |  | `""` |  |
| `lastError` | string |  | `null` |  |
| `failureCount` | number |  | `0` |  |
| `createdAt` | date |  |  | immutable |
| `updatedAt` | date |  |  |  |

Indexes:

- `{"gatewayCode":1}` `{"unique":true,"partialFilterExpression":{"isOpen":true}}`
- `{"gatewayCode":1,"startedAt":-1}`
- `{"startedAt":-1}`

#### GatewayServices - collection `gateway_services`

The bank and wallet overrides of one gateway (section 13.6, services). One document per gateway, created on its first `PUT .../services`. The on / off flags of the services are NOT stored here: they are the gateway's `supportedMethods`. A master without a row here reads as selected with no acquirer code. Timestamps: `createdAt`, `updatedAt` (`updatedAt` = the services' `updatedAt`).

| Field | Type | Req | Default | Notes |
|---|---|---|---|---|
| `_id` | string |  | `generated id` | `gsv_` |
| `gatewayCode` | string | yes |  | unique |
| `banks` | object[] |  | `[]` | overrides of bank masters |
| `banks[].code` | string | yes |  | master code (upper-case, maxlength 40) |
| `banks[].selected` | boolean |  | `true` |  |
| `banks[].acquirerCode` | string |  | `""` | maxlength 40; `""` = the master code |
| `banks[].description` | string |  | `""` | maxlength 200 |
| `wallets` | object[] |  | `[]` | overrides of wallet masters; same row fields as `banks` |
| `updatedBy` | string |  | `null` | user id |
| `createdAt` | date |  |  | immutable |
| `updatedAt` | date |  |  |  |

Indexes:

- `{"gatewayCode":1}` unique
- `{"banks.code":1}`, `{"wallets.code":1}` (is a master code in use - renames)

#### GatewayMetric - collection `gateway_metrics`

Timestamps: `createdAt`, `updatedAt`.

| Field | Type | Req | Default | Notes |
|---|---|---|---|---|
| `_id` | string |  | `generated id` |  |
| `gatewayCode` | string | yes |  |  |
| `method` | string | yes |  |  |
| `bucketStart` | date | yes |  |  |
| `attempts` | number |  | `0` |  |
| `success` | number |  | `0` |  |
| `declined` | number |  | `0` |  |
| `gatewayErrors` | number |  | `0` |  |
| `timeouts` | number |  | `0` |  |
| `pending` | number |  | `0` |  |
| `latencySumMs` | number |  | `0` |  |
| `latencyCount` | number |  | `0` |  |
| `latencyMaxMs` | number |  | `0` |  |
| `amountSuccess` | number |  | `0` | integer |
| `expiresAt` | date | yes |  |  |
| `createdAt` | date |  |  | immutable |
| `updatedAt` | date |  |  |  |

Indexes:

- `{"gatewayCode":1,"method":1,"bucketStart":1}` `{"unique":true}`
- `{"bucketStart":1}`
- `{"expiresAt":1}` `{"expireAfterSeconds":0}`

#### GatewayStatusMapping - collection `gateway_status_mappings`

One document per gateway: how the acquirer's raw status / error codes translate into the platform's status codes (StatusCode). Written by `PUT /core/gateways/:gatewayCode/status-mapping` (whole list replaced) and, once, by the boot seed (`ensureDefaultStatusMappings`, section 8.6: inserted only for a gateway that has no document yet; `updatedBy: null`). Read after every acquirer answer (section 8.6). Timestamps: `createdAt`, `updatedAt`.

| Field | Type | Req | Default | Notes |
|---|---|---|---|---|
| `_id` | string |  | `generated id` | `gsm_` |
| `gatewayCode` | string | yes |  | unique |
| `mappings` | object[] |  | `[]` | at most 500 rows (API) |
| `mappings.acquirerCode` | string | yes |  | maxlength 64; trimmed; unique within the list, case-insensitively (API) |
| `mappings.transactionCode` | string |  | `""` | maxlength 64; trimmed |
| `mappings.statusCode` | string | yes |  | maxlength 20; upper-case; an existing, active `StatusCode.code` when saved |
| `mappings.description` | string |  | `""` | maxlength 200; trimmed |
| `updatedBy` | string |  | `null` | user id |
| `createdAt` | date |  |  | immutable |
| `updatedAt` | date |  |  |  |

Indexes:

- `{"gatewayCode":1}` unique
- `{"mappings.statusCode":1}` (is a status code in use)

#### GatewayTransaction - collection `gateway_transactions`

Timestamps: `createdAt`, `updatedAt`.

| Field | Type | Req | Default | Notes |
|---|---|---|---|---|
| `_id` | string |  | `generated id` |  |
| `gatewayCode` | string | yes |  |  |
| `kind` | string |  | `"PAYMENT"` |  |
| `gatewayRef` | string | yes |  |  |
| `gatewayRefundRef` | string |  | `null` |  |
| `gatewayPaymentRef` | string |  | `null` | the acquirer's charge id when it differs from `gatewayRef` (Razorpay: `pay_...` of the `order_...`) |
| `paymentId` | string | yes |  | PayFlow payment id (`external:<charge id>` for a charge PayFlow never created) |
| `attemptId` | string |  | `null` |  |
| `refundId` | string |  | `null` |  |
| `reversal` | boolean |  | `false` | refunds only: PayFlow reversed a charge it did not keep (no Refund exists) |
| `externalReportedAt` | date |  | `null` | when the sync reported this refund as made outside PayFlow (section 12.6) |
| `merchantId` | string |  | `null` |  |
| `method` | string |  | `null` |  |
| `currency` | string | yes |  |  |
| `amount` | number | yes |  | integer |
| `amountCaptured` | number |  | `0` | integer |
| `amountRefunded` | number |  | `0` | integer |
| `fee` | number |  | `0` | integer; tax included |
| `tax` | number |  | `0` | integer; the tax part of `fee` |
| `status` | string |  | `"PENDING"` |  |
| `gatewayStatus` | string |  | `null` | the acquirer's own status word (`created`, `authorized`, `captured`, `refunded`, `failed`, `pending`, `processed`) |
| `source` | string |  | `null` | `API`, `WEBHOOK`, `SYNC`, `CHECKOUT` - what wrote it last |
| `lastSyncedAt` | date |  | `null` |  |
| `demo` | boolean |  | `false` | written by the seed's Razorpay mock |
| `errorCode` | string |  | `null` |  |
| `pendingOutcome` | string |  | `null` | test fixture only |
| `pendingResolveAt` | date |  | `null` |  |
| `captureOnResolve` | boolean |  | `false` |  |
| `authorizedAt` | date |  | `null` |  |
| `capturedAt` | date |  | `null` |  |
| `voidedAt` | date |  | `null` |  |
| `processedAt` | date |  | `null` |  |
| `failedAt` | date |  | `null` |  |
| `settlementId` | string |  | `null` |  |
| `settledAt` | date |  | `null` |  |
| `createdAt` | date |  |  | immutable |
| `updatedAt` | date |  |  |  |

Indexes:

- `{"gatewayCode":1,"attemptId":1}` `{"unique":true,"partialFilterExpression":{"attemptId":{"$type":"string"}}}`
- `{"gatewayCode":1,"refundId":1}` `{"unique":true,"partialFilterExpression":{"refundId":{"$type":"string"}}}`
- `{"gatewayCode":1,"gatewayRef":1}`
- `{"gatewayCode":1,"gatewayPaymentRef":1}` `{"partialFilterExpression":{"gatewayPaymentRef":{"$type":"string"}}}`
- `{"gatewayCode":1,"gatewayRefundRef":1}` `{"partialFilterExpression":{"gatewayRefundRef":{"$type":"string"}}}`
- `{"paymentId":1}`
- `{"gatewayCode":1,"currency":1,"settlementId":1,"kind":1,"status":1}`
- `{"gatewayCode":1,"kind":1,"lastSyncedAt":-1}`
- `{"gatewayCode":1,"createdAt":-1}`
- `{"status":1,"pendingResolveAt":1}`

#### IdempotencyKey - collection `idempotency_keys`

Timestamps: `createdAt`, `updatedAt`.

| Field | Type | Req | Default | Notes |
|---|---|---|---|---|
| `_id` | string |  | `generated id` |  |
| `scope` | string | yes |  |  |
| `key` | string | yes |  |  |
| `endpoint` | string | yes |  |  |
| `requestHash` | string | yes |  |  |
| `state` | string |  | `"IN_PROGRESS"` |  |
| `lockToken` | string |  | `null` |  |
| `lockExpiresAt` | date |  | `null` |  |
| `responseStatus` | number |  | `null` |  |
| `responseBody` | mixed |  | `null` |  |
| `completedAt` | date |  | `null` |  |
| `expiresAt` | date | yes |  |  |
| `createdAt` | date |  |  | immutable |
| `updatedAt` | date |  |  |  |

Indexes:

- `{"scope":1,"key":1}` `{"unique":true}`
- `{"expiresAt":1}` `{"expireAfterSeconds":0}`

#### InboundGatewayEvent - collection `inbound_gateway_events`

Timestamps: `createdAt`, `updatedAt`.

| Field | Type | Req | Default | Notes |
|---|---|---|---|---|
| `_id` | string |  | `generated id` |  |
| `gatewayCode` | string | yes |  |  |
| `eventId` | string | yes |  |  | the acquirer's event id; prefixed `<merchantId>:` when it arrived on a merchant's own webhook URL (two accounts may reuse an id) |
| `type` | string | yes |  |  |
| `gatewayRef` | string |  | `null` |  |
| `gatewayRefundRef` | string |  | `null` |  |
| `paymentId` | string |  | `null` |  |
| `refundId` | string |  | `null` |  |
| `merchantId` | string |  | `null` |  |
| `status` | string |  | `"RECEIVED"` |  |
| `error` | string |  | `null` |  |
| `payload` | mixed |  | `{}` |  |
| `receivedCount` | number |  | `1` |  |
| `receivedAt` | date |  | `now` |  |
| `processedAt` | date |  | `null` |  |
| `createdAt` | date |  |  | immutable |
| `updatedAt` | date |  |  |  |

Indexes:

- `{"gatewayCode":1,"eventId":1}` `{"unique":true}`
- `{"createdAt":-1}`
- `{"gatewayCode":1,"createdAt":-1}`
- `{"paymentId":1,"createdAt":-1}`

#### Job - collection `jobs`

Timestamps: `createdAt`, `updatedAt`.

| Field | Type | Req | Default | Notes |
|---|---|---|---|---|
| `_id` | string |  | `generated id` |  |
| `name` | string | yes |  |  |
| `payload` | mixed |  | `{}` |  |
| `status` | string |  | `"QUEUED"` |  |
| `priority` | number |  | `0` |  |
| `runAt` | date |  | `now` |  |
| `attempts` | number |  | `0` |  |
| `maxAttempts` | number |  | `5` |  |
| `backoff` | object |  |  |  |
| `backoff.type` | string |  | `"exponential"` |  |
| `backoff.delayMs` | number |  | `1000` |  |
| `backoff.maxDelayMs` | number |  | `300000` |  |
| `backoff.jitter` | number |  | `0.2` |  |
| `dedupeKey` | string |  | `null` |  |
| `repeatEveryMs` | number |  | `null` |  |
| `lockedBy` | string |  | `null` |  |
| `lockedUntil` | date |  | `null` |  |
| `lastError` | object |  | `null` |  |
| `lastError.message` | string |  | `""` |  |
| `lastError.stack` | string |  | `null` |  |
| `lastError.attempt` | number |  | `0` |  |
| `lastError.at` | date |  | `null` |  |
| `result` | mixed |  | `null` |  |
| `startedAt` | date |  | `null` |  |
| `completedAt` | date |  | `null` |  |
| `failedAt` | date |  | `null` |  |
| `expiresAt` | date |  | `null` |  |
| `createdAt` | date |  |  | immutable |
| `updatedAt` | date |  |  |  |

Indexes:

- `{"status":1,"priority":1,"runAt":1}`
- `{"status":1,"lockedUntil":1}`
- `{"name":1,"status":1,"createdAt":-1}`
- `{"dedupeKey":1}` `{"unique":true,"partialFilterExpression":{"dedupeKey":{"$type":"string"}}}`
- `{"expiresAt":1}` `{"expireAfterSeconds":0}`

#### LedgerAccount - collection `ledger_accounts`

Timestamps: `createdAt`, `updatedAt`.

| Field | Type | Req | Default | Notes |
|---|---|---|---|---|
| `_id` | string |  | `generated id` |  |
| `code` | string | yes |  |  |
| `kind` | string | yes |  |  |
| `name` | string | yes |  |  |
| `type` | string | yes |  |  |
| `normalSide` | string | yes |  |  |
| `ownerType` | string | yes |  |  |
| `ownerId` | string |  | `null` |  |
| `currency` | string | yes |  |  |
| `debitTotal` | number |  | `0` | integer |
| `creditTotal` | number |  | `0` | integer |
| `balance` | number |  | `0` | integer |
| `entryCount` | number |  | `0` |  |
| `lastPostedAt` | date |  | `null` |  |
| `createdAt` | date |  |  | immutable |
| `updatedAt` | date |  |  |  |

Indexes:

- `{"code":1}` `{"unique":true}`
- `{"ownerType":1,"ownerId":1,"currency":1}`
- `{"kind":1,"currency":1}`

#### LedgerTransaction - collection `ledger_transactions`

Timestamps: `createdAt` only.

| Field | Type | Req | Default | Notes |
|---|---|---|---|---|
| `_id` | string |  | `generated id` |  |
| `type` | string | yes |  |  |
| `idempotencyKey` | string | yes |  |  |
| `currency` | string | yes |  |  |
| `lines[]` | object[] | yes | `[]` |  |
| `lines[].accountId` | string | yes |  |  |
| `lines[].accountCode` | string | yes |  |  |
| `lines[].direction` | string | yes |  |  |
| `lines[].amount` | number | yes |  | min 1; integer |
| `totalAmount` | number | yes |  | min 1; integer |
| `description` | string |  | `""` |  |
| `merchantId` | string |  | `null` |  |
| `gatewayCode` | string |  | `null` |  |
| `paymentId` | string |  | `null` |  |
| `refundId` | string |  | `null` |  |
| `settlementId` | string |  | `null` |  |
| `metadata` | mixed |  | `{}` |  |
| `postedAt` | date |  | `now` |  |
| `createdAt` | date |  |  | immutable |

Indexes:

- `{"idempotencyKey":1}` `{"unique":true}`
- `{"merchantId":1,"postedAt":-1}`
- `{"paymentId":1}`
- `{"type":1,"postedAt":-1}`
- `{"postedAt":-1}`

#### Lock - collection `locks`

Timestamps: no timestamps.

| Field | Type | Req | Default | Notes |
|---|---|---|---|---|
| `_id` | string | yes |  |  |
| `owner` | string |  | `null` |  |
| `fencingToken` | number |  | `0` |  |
| `acquiredAt` | date |  | `null` |  |
| `expiresAt` | date | yes |  |  |

Indexes:

- `{"expiresAt":1}` `{"expireAfterSeconds":3600}`

#### Merchant - collection `merchants`

Timestamps: `createdAt`, `updatedAt`.

| Field | Type | Req | Default | Notes |
|---|---|---|---|---|
| `_id` | string |  | `generated id` |  |
| `name` | string | yes |  | maxlength 120; trimmed |
| `slug` | string | yes |  | maxlength 80; lowercased; trimmed |
| `legalName` | string |  | `null` | maxlength 200; trimmed |
| `website` | string |  | `null` | maxlength 300; trimmed |
| `businessType` | string |  | `null` | maxlength 80; trimmed |
| `contactEmail` | string | yes |  | maxlength 254; lowercased; trimmed |
| `status` | string |  | `"ACTIVE"` |  |
| `createdAt` | date |  |  | immutable |
| `updatedAt` | date |  |  |  |

Indexes:

- `{"slug":1}` `{"unique":true}`
- `{"status":1,"createdAt":-1}`

#### MerchantGatewayCredential - collection `merchant_gateway_credentials`

One entry of a merchant's acquirer list (section 13.2, "Merchant acquirers"): the merchant's own account with one gateway (no platform default) and how routing uses it. Data access: `src/database/dbo/merchantGatewayCredentialDBO.js` (`findOne`, `listByMerchant` (by priority), `upsert`, `updateFields`, `remove`, `listActiveByGateway`, `countActiveByGateway`); records come back without `secret` unless `{ withSecret: true }`. Records written before the acquirer list are migrated at boot (`migrateAcquirerEntries()`, idempotent): a missing `title` becomes the gateway's name, a missing `priority` the merchant's next free priorities in gateway-code order, missing `allowRefund` / `sessionTimeout` become `true` / `0`.

Timestamps: `createdAt`, `updatedAt`.

| Field | Type | Req | Default | Notes |
|---|---|---|---|---|
| `_id` | string |  | `generated id` |  |
| `merchantId` | string | yes |  |  |
| `gatewayCode` | string | yes |  | lowercased; trimmed |
| `title` | string |  | `null` | max 100; the entry's identifier (shown in routing reasons) |
| `priority` | number |  | `null` | 1-999, unique within the merchant (checked by the PUT); 1 = tried first |
| `status` | string |  | `"ACTIVE"` | `GatewayCredentialStatus`: `ACTIVE` (routable once verified) or `DISABLED` (kept, unused) |
| `allowRefund` | boolean |  | `true` | `false` = refunds of payments on this gateway are refused (`409 REFUND_NOT_ALLOWED`) |
| `sessionTimeout` | number |  | `0` | minutes, 0-1440; 0 = PayFlow's default (15 min). How long the hosted checkout link and a `PENDING` payment stay open: copied onto a payment (`sessionTimeoutSec`, `pendingExpiresAt`) when it becomes `PENDING` on this gateway (section 8.5, "Session timeout"); a later change does not affect payments already in flight |
| `publicValues` | mixed |  | `{}` | the non-secret fields of the gateway's configured `credentialFields` (Razorpay: `{ keyId }`) |
| `secret` | object | yes |  | **never returned** (`select: false`, dropped by `toJSON`): `secretBox.seal()` of the JSON of the secret fields, AAD `credentialAad(merchantId, gatewayCode)` = `` `${merchantId}\|${gatewayCode}` `` (code trimmed, lower case; every seal and open uses this helper) |
| `secret.v` | number | yes |  | box / master key version (`1`) |
| `secret.iv` | string | yes |  | base64, 12 bytes |
| `secret.tag` | string | yes |  | base64, 16 bytes (GCM tag) |
| `secret.data` | string | yes |  | base64 ciphertext |
| `hints` | mixed |  | `{}` | one key per stored secret field: its last 4 characters when the secret is at least 12 characters long (`HINT_MIN_SECRET_LENGTH`), otherwise `null` (no hint); the key's presence is what `{ set: true }` reports |
| `verifiedAt` | date |  | `null` | last time the gateway accepted the credentials (set at save time for a gateway that takes no credentials); `null` = not routable |
| `updatedBy` | string |  | `null` | user id |
| `createdAt` | date |  |  | immutable |
| `updatedAt` | date |  |  |  |

Indexes:

- `{"merchantId":1,"gatewayCode":1}` `{"unique":true}`
- `{"gatewayCode":1,"status":1,"verifiedAt":-1}`

#### MerchantRiskSettings - collection `merchant_risk_settings`

A merchant's risk controls (Velocity & Monitoring, section 8.9), written only by `PUT /core/merchants/:merchantId/monitoring-rules` and `PUT .../velocity-limits` (section 13.2). At most one document per merchant, created by the first of those PUTs; no document = no rules and limits off. Values are stored normalised. Timestamps: `createdAt`, `updatedAt`.

| Field | Type | Req | Default | Notes |
|---|---|---|---|---|
| `_id` | string |  | `generated id` | `mrs_` |
| `merchantId` | string | yes |  |  |
| `monitoringRules` | object |  |  |  |
| `monitoringRules.whitelistIps` | array |  | `[]` | `[{ value, rangeEnd, active }]`: IPv4 `value`, `rangeEnd` IPv4 >= value or `null` (single address), `active` (default `true`) |
| `monitoringRules.blockedEmails` | string[] |  | `[]` | lower case |
| `monitoringRules.blockedPhones` | string[] |  | `[]` | digits only, 7-15 |
| `monitoringRules.blockedVpas` | string[] |  | `[]` | lower case `name@handle` |
| `monitoringRules.blockedDomains` | string[] |  | `[]` | lower case host names |
| `monitoringRules.allowedCurrencies` | string[] |  | `[]` | `Currency`; `[]` = every currency |
| `monitoringRules.updatedAt` | date |  | `null` | last PUT |
| `monitoringRules.updatedBy` | string |  | `null` | user id |
| `velocityLimits` | object |  |  |  |
| `velocityLimits.active` | boolean |  | `false` | the on/off switch |
| `velocityLimits.currency` | string |  | `null` | the merchant's `defaultCurrency` at the last PUT; only payments in it are checked and counted |
| `velocityLimits.periods.<daily\|weekly\|monthly\|quarterly\|halfYearly\|yearly>` | object |  |  | `{ threshold, limit }`: integers (minor units), default `0` = none |
| `velocityLimits.perTransaction.<card\|upi\|wallet\|netbanking>` | object |  |  | `{ threshold, limit }`: integers (minor units), default `0` = none |
| `velocityLimits.updatedAt` | date |  | `null` | last PUT |
| `velocityLimits.updatedBy` | string |  | `null` | user id |
| `createdAt` | date |  |  | immutable |
| `updatedAt` | date |  |  |  |

Indexes:

- `{"merchantId":1}` `{"unique":true}`

#### MerchantSettings - collection `merchant_settings`

Timestamps: `createdAt`, `updatedAt`.

| Field | Type | Req | Default | Notes |
|---|---|---|---|---|
| `_id` | string |  | `generated id` |  |
| `merchantId` | string | yes |  |  |
| `defaultCurrency` | string |  | `"INR"` |  |
| `captureMode` | string |  | `"auto"` |  |
| `paymentsEnabled` | boolean |  | `true` | payments on or off, written only by `PUT /core/merchants/:merchantId/acquirers`; `false` = routing rejects every gateway (`NO_MERCHANT_ACQUIRER`). The retired `routing.enabledGateways` was folded into the acquirer entries' status and removed at boot. Stored as `allowPayin` by earlier versions: renamed at boot, value kept (`migratePaymentsEnabled`, section 12.2) |
| `routing` | object |  |  |  |
| `routing.fallbackEnabled` | boolean |  | `true` | on failure, try the next acquirer in the decision's order. The retired `routing.defaultStrategy` and `routing.weights` are removed at boot (`migrateManualRouting`) |
| `routing.maxAttempts` | number |  | `3` | min 1; max 3 |
| `pricing` | object |  |  |  |
| `pricing.platformFeeBps` | number |  | `25` | min 0; max 10000 |
| `pricing.platformFeeFixed` | number |  | `0` | min 0; integer |
| `limits` | object |  |  |  |
| `limits.minAmount` | number |  | `100` | min 1; integer |
| `limits.maxAmount` | number |  | `50000000` | min 1; integer |
| `paymentMethods` | object |  |  | the merchant's payment methods (Bank Services, section 13.2). STORED ONLY: payment creation and routing do not read them; the hosted checkout narrows the acquirer's page with them. A document saved before the field existed reads as the defaults |
| `permissions` | object |  |  | merchant-wide permissions. A document saved before the field existed reads as the defaults (`getMerchantSettings` and the PATCH answer fill them in) |
| `permissions.allowRefund` | boolean |  | `true` | `false` = every refund, on `/api/v1` and `/core`, answers `409 REFUND_NOT_ALLOWED` with `details.reason: "MERCHANT_REFUND_DISABLED"`, checked before the acquirer entry's `ACQUIRER_REFUND_DISABLED` |
| `permissions.allowStatusCheck` | boolean |  | `true` | `false` = the merchant API's reads (`GET /api/v1/payments`, `/:paymentId`, `/:paymentId/refunds`, `GET /api/v1/refunds`, `/:refundId`) answer `403 STATUS_CHECK_NOT_ALLOWED`. POSTs and `/core` are not affected |
| `contacts` | array |  | `[]` | at most 20 extra contacts `{ name (1-120), phone (null or 6-15 digits, optional leading +), email (lowercased) }`. STORED ONLY: nothing sends to them |
| `paymentMethods.card.enabled` | boolean |  | `true` |  |
| `paymentMethods.upi.enabled` | boolean |  | `true` |  |
| `paymentMethods.netbanking.enabled` | boolean |  | `true` |  |
| `paymentMethods.netbanking.banks` | mixed |  | `"all"` | `"all"` or an array of bank master codes |
| `paymentMethods.wallet.enabled` | boolean |  | `true` |  |
| `paymentMethods.wallet.wallets` | mixed |  | `"all"` | `"all"` or an array of wallet master codes |
| `paymentMethods.updatedAt` | date |  | `null` | last `PUT .../payment-methods` |
| `paymentMethods.updatedBy` | string |  | `null` | user id |
| `updatedBy` | string |  | `null` |  |
| `createdAt` | date |  |  | immutable |
| `updatedAt` | date |  |  |  |

Indexes:

- `{"merchantId":1}` `{"unique":true}`
- `{"paymentMethods.netbanking.banks":1}`, `{"paymentMethods.wallet.wallets":1}` (is a master code in use - renames)

#### Payment - collection `payments`

Timestamps: `createdAt`, `updatedAt`.

| Field | Type | Req | Default | Notes |
|---|---|---|---|---|
| `_id` | string |  | `generated id` |  |
| `merchantId` | string | yes |  |  |
| `orderId` | string |  | `null` | maxlength 80 |
| `amount` | number | yes |  | min 1; integer |
| `currency` | string |  | `"INR"` |  |
| `amountAuthorized` | number |  | `0` | integer |
| `amountCaptured` | number |  | `0` | integer |
| `amountRefunded` | number |  | `0` | integer |
| `amountRefundPending` | number |  | `0` | integer |
| `status` | string |  | `"CREATED"` |  |
| `method` | string | yes |  |  |
| `methodDetails` | object |  |  |  |
| `methodDetails.cardNetwork` | string |  | `null` |  |
| `methodDetails.cardLast4` | string |  | `null` |  |
| `methodDetails.upiVpa` | string |  | `null` |  |
| `methodDetails.bankCode` | string |  | `null` |  |
| `methodDetails.walletProvider` | string |  | `null` |  |
| `paidMethod` | object |  | `null` | the method the customer actually paid with, from the acquirer's answers (section 8.8); `null` until one names it |
| `paidMethod.method` | string |  | `null` | `PaymentMethod`; `null` for an acquirer method PayFlow has no name for |
| `paidMethod.acquirerMethod` | string |  | `null` | the acquirer's own method name (Razorpay: `card`, `upi`, `netbanking`, `wallet`, `emi`, `cardless_emi`, `paylater` ...) |
| `paidMethod.bankCode` | string |  | `null` | bank master code when the acquirer's code maps back to one (gateway services + client defaults), else the acquirer's code upper-cased |
| `paidMethod.walletCode` | string |  | `null` | wallet master code (same rule) |
| `paidMethod.cardNetwork` | string |  | `null` | `VISA` `MASTERCARD` `RUPAY` `AMEX` `DINERS` `MAESTRO` `JCB` `BAJAJ` `UNIONPAY`, else the network upper-cased |
| `paidMethod.cardType` | string |  | `null` | `CREDIT` `DEBIT` `PREPAID` |
| `captureMode` | string |  | `"auto"` |  |
| `customer` | object |  |  |  |
| `customer.name` | string |  | `null` |  |
| `customer.email` | string |  | `null` |  |
| `customer.phone` | string |  | `null` |  |
| `description` | string |  | `null` | maxlength 500 |
| `metadata` | mixed |  | `{}` |  |
| `gatewayCode` | string |  | `null` |  |
| `gatewayRef` | string |  | `null` |  |
| `routing` | mixed |  | `null` |  |
| `attemptCount` | number |  | `0` |  |
| `fees` | object |  |  |  |
| `fees.gatewayFee` | number |  | `0` | integer |
| `fees.platformFee` | number |  | `0` | integer |
| `fees.totalFee` | number |  | `0` | integer |
| `failure` | object |  | `null` |  |
| `failure.code` | string | yes |  |  |
| `failure.message` | string |  | `""` |  |
| `failure.gatewayCode` | string |  | `null` |  |
| `failure.retryable` | boolean |  | `false` |  |
| `failure.details` | mixed |  | `null` | more about the failure, `null` for most codes: `RISK_RULE_BLOCKED` `{ rule }`, `VELOCITY_LIMIT_EXCEEDED` `{ scope, ... }` (section 8.9) |
| `idempotencyKey` | string |  | `null` |  |
| `source` | string |  | `"api"` |  |
| `createdBy` | object | yes |  |  |
| `createdBy.type` | string | yes |  |  |
| `createdBy.id` | string | yes |  |  |
| `simulate` | mixed |  | `null` | test fixture hint |
| `nextAction` | mixed |  | `null` | while `PENDING`: `{ type: 'redirect', url, expiresAt }` (hosted checkout link, or the acquirer's own page); cleared when the payment leaves `PENDING` |
| `returnUrl` | string |  | `null` | maxlength 2048; where the customer is sent after paying or giving up (section 13.18) |
| `sessionTimeoutSec` | number |  | `null` | the `sessionTimeout` of the merchant's acquirer entry for the gateway the payment became `PENDING` on, in seconds, copied at that moment (section 8.5, "Session timeout"); `null` = PayFlow's default, or the payment never was `PENDING` |
| `pendingExpiresAt` | date |  | `null` | set when the payment becomes `PENDING`: `createdAt + (sessionTimeoutSec * 1000 \|\| config.payments.pendingMaxAgeMs)`. When the `PENDING` payment expires (twice as long while the customer is still paying) and, with a `sessionTimeoutSec`, when its hosted checkout link expires. `null` on payments that never were `PENDING` and on older payments |
| `pendingCheckedAt` | date |  | `null` | last time `payment.sweep_stuck` asked the gateway about this expired `PENDING` payment (bookkeeping: no `version` change) |
| `acquirerCode` | string |  | `null` | the acquirer's raw status / error code of the last answer the status mapping recorded (section 8.6), for the latest attempt only: a fallback attempt clears the four status-mapping fields when it starts |
| `statusCode` | string |  | `null` | the `StatusCode.code` that answer maps to; `null` when it has no mapping |
| `statusMessage` | string |  | `null` | that status code's `message` (shown to merchants) |
| `supplierMessage` | string |  | `null` | the acquirer's own text about that answer (e.g. the decline description) |
| `authorizedAt` | date |  | `null` |  |
| `authorizationCheckedAt` | date |  | `null` | last time `payment.sweep_authorized` asked the gateway about this `AUTHORIZED` payment (bookkeeping: no `version` change) |
| `acquirerAccount` | object |  | `null` | `{ credentialId, fingerprint }`: the merchant's acquirer account the payment was made with (non-secret, section 8.7); set with each attempt; `null` before per-merchant accounts |
| `capturedAt` | date |  | `null` |  |
| `failedAt` | date |  | `null` |  |
| `cancelledAt` | date |  | `null` |  |
| `refundedAt` | date |  | `null` |  |
| `version` | number |  | `0` |  |
| `createdAt` | date |  |  | immutable |
| `updatedAt` | date |  |  |  |

Indexes:

- `{"merchantId":1,"createdAt":-1}`
- `{"merchantId":1,"status":1,"createdAt":-1}`
- `{"merchantId":1,"orderId":1}` `{"partialFilterExpression":{"orderId":{"$type":"string"}}}`
- `{"merchantId":1,"idempotencyKey":1}` `{"partialFilterExpression":{"idempotencyKey":{"$type":"string"}}}` (not unique: a key can be used again after 24 h; section 8.2)
- `{"merchantId":1,"currency":1,"createdAt":1}` (velocity period totals, section 8.9)
- `{"createdAt":-1}`
- `{"gatewayCode":1,"createdAt":-1}`
- `{"gatewayRef":1}` `{"partialFilterExpression":{"gatewayRef":{"$type":"string"}}}`
- `{"status":1,"updatedAt":1}`
- `{"status":1,"pendingCheckedAt":1,"pendingExpiresAt":1}`

#### PaymentAttempt - collection `payment_attempts`

Timestamps: `createdAt`, `updatedAt`.

| Field | Type | Req | Default | Notes |
|---|---|---|---|---|
| `_id` | string |  | `generated id` |  |
| `paymentId` | string | yes |  |  |
| `merchantId` | string | yes |  |  |
| `gatewayCode` | string | yes |  |  |
| `sequence` | number | yes |  | min 1 |
| `isFallback` | boolean |  | `false` |  |
| `routingRank` | number |  | `null` |  |
| `routingScore` | number |  | `null` |  |
| `status` | string |  | `"INITIATED"` |  |
| `amount` | number | yes |  | integer |
| `currency` | string | yes |  |  |
| `method` | string | yes |  |  |
| `capture` | boolean |  | `true` |  |
| `gatewayRef` | string |  | `null` |  |
| `error` | object |  | `null` |  |
| `error.code` | string | yes |  |  |
| `error.message` | string |  | `""` |  |
| `error.retryable` | boolean |  | `false` |  |
| `latencyMs` | number |  | `null` |  |
| `resolution` | string |  | `null` |  |
| `resolvedAt` | date |  | `null` |  |
| `rawResponse` | mixed |  | `null` |  |
| `acquirerAccount` | object |  | `null` | `{ credentialId, fingerprint }` of the account this attempt used (section 8.7) |
| `startedAt` | date |  | `now` |  |
| `completedAt` | date |  | `null` |  |
| `createdAt` | date |  |  | immutable |
| `updatedAt` | date |  |  |  |

Indexes:

- `{"paymentId":1,"sequence":1}` `{"unique":true}`
- `{"gatewayCode":1,"createdAt":-1}`
- `{"status":1,"resolution":1,"createdAt":1}`

#### PaymentEvent - collection `payment_events`

Timestamps: `createdAt` only.

| Field | Type | Req | Default | Notes |
|---|---|---|---|---|
| `_id` | string |  | `generated id` |  |
| `paymentId` | string | yes |  |  |
| `merchantId` | string | yes |  |  |
| `type` | string | yes |  |  |
| `fromStatus` | string |  | `null` |  |
| `toStatus` | string |  | `null` |  |
| `gatewayCode` | string |  | `null` |  |
| `attemptId` | string |  | `null` |  |
| `refundId` | string |  | `null` |  |
| `message` | string |  | `""` |  |
| `data` | mixed |  | `{}` |  |
| `actor` | object | yes |  |  |
| `actor.type` | string | yes |  |  |
| `actor.id` | string | yes |  |  |
| `createdAt` | date |  |  | immutable |

Indexes:

- `{"paymentId":1,"createdAt":1,"_id":1}`

#### PaymentMethod - collection `payment_methods`

The payment-method masters (section 13.20): card networks per card type, UPI apps, net-banking banks, wallets. Never deleted: deactivated with `active: false`. Defaults seeded at boot, insert-only. Timestamps: `createdAt`, `updatedAt`.

| Field | Type | Req | Default | Notes |
|---|---|---|---|---|
| `_id` | string |  | `generated id` | `pm_` |
| `kind` | string | yes |  | `PaymentMethodKind`: `cards` `upi` `banks` `wallets` |
| `code` | string | yes |  | upper-case; trimmed; 1-40 characters of A-Z 0-9 _ . - (API); unique per kind (cards: per code + cardType) |
| `name` | string | yes |  | maxlength 100; trimmed |
| `active` | boolean |  | `true` |  |
| `cardType` | string |  | `null` | `CREDIT` / `DEBIT` for cards; null for the other kinds |
| `popular` | boolean |  | `false` | banks only |
| `hasLogo` | boolean |  | `false` |  |
| `logo` | object |  | `null` | `select: false`, never in a resource: `{ data: Buffer, contentType, size, updatedAt }` (png / jpeg / webp, <= 200 KB) |
| `defaultKey` | string |  | `null` | `select: false`, internal: `kind:code:cardType` of a seeded default, so a default an admin renamed is not inserted again |
| `createdBy` | string |  | `null` | user id; null for seeded entries |
| `updatedBy` | string |  | `null` | user id |
| `createdAt` | date |  |  | immutable |
| `updatedAt` | date |  |  |  |

Indexes:

- `{"kind":1,"code":1,"cardType":1}` unique
- `{"kind":1,"active":1,"name":1}`
- `{"defaultKey":1}` unique, partial (string values only)
- `{"kind":1,"createdAt":-1,"_id":-1}`

Removed with reconciliation: the collections `reconciliation_discrepancies` and `reconciliation_reports`. An existing database keeps them; nothing reads or writes them.

#### Chargeback - collection `chargebacks`

Timestamps: `createdAt`, `updatedAt`. Section 8.11; one per payment.

| Field | Type | Req | Default | Notes |
|---|---|---|---|---|
| `_id` | string |  | `generated id` | `cbk_` |
| `paymentId` | string | yes |  | unique |
| `merchantId` | string | yes |  |  |
| `amount` | number | yes |  | min 1; integer; disputed amount |
| `currency` | string | yes |  | the payment's |
| `status` | string |  | `"OPEN"` | `ChargebackStatus` |
| `reason` | string | yes |  | maxlength 1000 |
| `resolutionNote` | string |  | `null` | maxlength 1000 |
| `createdBy` | object | yes |  | `{ type, id }` |
| `resolvedBy` | object |  | `null` | `{ type, id }` |
| `resolvedAt` | date |  | `null` |  |
| `version` | number |  | `0` |  |
| `createdAt` | date |  |  | immutable |
| `updatedAt` | date |  |  |  |

Indexes:

- `{"paymentId":1}` `{"unique":true}`
- `{"merchantId":1,"createdAt":-1}`
- `{"status":1,"createdAt":-1}`

#### Refund - collection `refunds`

Timestamps: `createdAt`, `updatedAt`.

| Field | Type | Req | Default | Notes |
|---|---|---|---|---|
| `_id` | string |  | `generated id` |  |
| `paymentId` | string | yes |  |  |
| `merchantId` | string | yes |  |  |
| `gatewayCode` | string | yes |  |  |
| `gatewayRef` | string | yes |  |  |
| `gatewayRefundRef` | string |  | `null` |  |
| `amount` | number | yes |  | min 1; integer |
| `currency` | string | yes |  |  |
| `status` | string |  | `"PENDING"` |  |
| `reason` | string |  | `null` | maxlength 500 |
| `metadata` | mixed |  | `{}` |  |
| `failure` | object |  | `null` |  |
| `failure.code` | string | yes |  |  |
| `failure.message` | string |  | `""` |  |
| `failure.retryable` | boolean |  | `false` |  |
| `merchantRefundId` | string |  | `null` | the merchant's own reference, unique per merchant |
| `idempotencyKey` | string |  | `null` |  |
| `requestHash` | string |  | `null` | SHA-256 of the requested amount, reason and `merchantRefundId`; never returned (`select: false`); `null` on older refunds |
| `createdBy` | object | yes |  |  |
| `createdBy.type` | string | yes |  |  |
| `createdBy.id` | string | yes |  |  |
| `simulate` | mixed |  | `null` |  |
| `acquirerCode` | string |  | `null` | as on Payment (section 8.6) |
| `statusCode` | string |  | `null` | as on Payment |
| `statusMessage` | string |  | `null` | as on Payment |
| `supplierMessage` | string |  | `null` | as on Payment |
| `acquirerAccount` | object |  | `null` | `{ credentialId, fingerprint }` of the merchant account the refund was sent with (section 8.7) |
| `processedAt` | date |  | `null` |  |
| `failedAt` | date |  | `null` |  |
| `version` | number |  | `0` |  |
| `createdAt` | date |  |  | immutable |
| `updatedAt` | date |  |  |  |

Indexes:

- `{"paymentId":1,"createdAt":-1}`
- `{"merchantId":1,"createdAt":-1}`
- `{"merchantId":1,"status":1,"createdAt":-1}`
- `{"createdAt":-1}`
- `{"merchantId":1,"merchantRefundId":1}` `{"unique":true,"partialFilterExpression":{"merchantRefundId":{"$type":"string"}}}`
- `{"paymentId":1,"idempotencyKey":1}` `{"unique":true,"partialFilterExpression":{"idempotencyKey":{"$type":"string"},"requestHash":{"$type":"string"}}}` (refunds without a hash are left out, so duplicates of earlier versions never stop the index build at boot)
- `{"gatewayRefundRef":1}` `{"partialFilterExpression":{"gatewayRefundRef":{"$type":"string"}}}`
- `{"status":1,"updatedAt":1}`

#### RoutingRule - collection `routing_rules`

Timestamps: `createdAt`, `updatedAt`.

| Field | Type | Req | Default | Notes |
|---|---|---|---|---|
| `_id` | string |  | `generated id` |  |
| `merchantId` | string | yes |  |  |
| `name` | string | yes |  | maxlength 120; trimmed |
| `description` | string |  | `""` | maxlength 500 |
| `enabled` | boolean |  | `true` |  |
| `priority` | number |  | `100` | min 1; max 10000 |
| `conditions` | object |  |  |  |
| `conditions.amountMin` | number |  | `null` | integer |
| `conditions.amountMax` | number |  | `null` | integer |
| `conditions.methods` | string[] |  | `[]` |  |
| `conditions.currencies` | string[] |  | `[]` |  |
| `conditions.cardNetworks` | string[] |  | `[]` |  |
| `strategy` | string |  | `"PRIORITY"` | always `PRIORITY`; older rules are converted at boot (`migrateManualRouting`), which also removes their `weights` |
| `preferredGateways` | string[] |  | `[]` | tried first, in this order; then the merchant's acquirer priority |
| `forcedGateways` | string[] |  | `[]` |  |
| `blockedGateways` | string[] |  | `[]` |  |
| `matchCount` | number |  | `0` |  |
| `lastMatchedAt` | date |  | `null` |  |
| `createdBy` | string |  | `null` |  |
| `createdAt` | date |  |  | immutable |
| `updatedAt` | date |  |  |  |

Indexes:

- `{"merchantId":1,"enabled":1,"priority":1,"createdAt":1}`

#### Settlement - collection `settlements`

Timestamps: `createdAt`, `updatedAt`.

| Field | Type | Req | Default | Notes |
|---|---|---|---|---|
| `_id` | string |  | `generated id` |  |
| `gatewayCode` | string | yes |  |  |
| `currency` | string | yes |  |  |
| `reference` | string | yes |  |  |
| `periodStart` | date | yes |  |  |
| `periodEnd` | date | yes |  |  |
| `status` | string |  | `"GENERATED"` |  |
| `grossAmount` | number |  | `0` | integer |
| `feeAmount` | number |  | `0` | integer |
| `refundAmount` | number |  | `0` | integer |
| `netAmount` | number |  | `0` | integer |
| `absorbedFeeAmount` | number |  | `0` | integer; part of `feeAmount` kept by the gateway on late charges PayFlow reversed (payment `FAILED` / `CANCELLED`), posted to `platform_expense` |
| `paymentCount` | number |  | `0` |  |
| `refundCount` | number |  | `0` |  |
| `ledgerTransactionId` | string |  | `null` |  |
| `createdBy` | string |  | `null` |  |
| `postedAt` | date |  | `null` |  |
| `createdAt` | date |  |  | immutable |
| `updatedAt` | date |  |  |  |

Indexes:

- `{"reference":1}` `{"unique":true}`
- `{"createdAt":-1}`
- `{"gatewayCode":1,"createdAt":-1}`

#### SettlementItem - collection `settlement_items`

Timestamps: `createdAt` only.

| Field | Type | Req | Default | Notes |
|---|---|---|---|---|
| `_id` | string |  | `generated id` |  |
| `settlementId` | string | yes |  |  |
| `gatewayCode` | string | yes |  |  |
| `kind` | string | yes |  |  |
| `gatewayTransactionId` | string | yes |  |  |
| `gatewayRef` | string | yes |  |  |
| `gatewayRefundRef` | string |  | `null` |  |
| `paymentId` | string | yes |  |  |
| `refundId` | string |  | `null` |  |
| `merchantId` | string |  | `null` |  |
| `currency` | string | yes |  |  |
| `amount` | number | yes |  | integer |
| `fee` | number |  | `0` | integer |
| `net` | number | yes |  | integer |
| `occurredAt` | date | yes |  |  |
| `createdAt` | date |  |  | immutable |

Indexes:

- `{"gatewayTransactionId":1}` `{"unique":true}`
- `{"settlementId":1,"occurredAt":1}`
- `{"paymentId":1}`

#### StatusCode - collection `status_codes`

The platform's own response codes (the Status Codes master), shown to merchants. Never deleted: suspended with `active: false`. One code per `MappableStatuses` value is seeded at boot (code = abbreviation = the status, `createdBy: null`; section 8.6). Timestamps: `createdAt`, `updatedAt`.

| Field | Type | Req | Default | Notes |
|---|---|---|---|---|
| `_id` | string |  | `generated id` | `sc_` |
| `code` | string | yes |  | unique; upper-case; trimmed; 1-20 characters of A-Z 0-9 _ . - (API) |
| `description` | string | yes |  | maxlength 200; trimmed |
| `abbreviation` | string | yes |  | maxlength 50; trimmed; the API accepts only a `MappableStatuses` value (upper-cased): the payment / refund status a mapped acquirer answer moves to (section 8.6) |
| `message` | string | yes |  | maxlength 300; trimmed; the text shown to merchants |
| `active` | boolean |  | `true` | false = suspended |
| `createdBy` | string |  | `null` | user id |
| `updatedBy` | string |  | `null` | user id |
| `createdAt` | date |  |  | immutable |
| `updatedAt` | date |  |  |  |

Indexes:

- `{"code":1}` unique
- `{"createdAt":-1,"_id":-1}`

#### User - collection `users`

Timestamps: `createdAt`, `updatedAt`.

| Field | Type | Req | Default | Notes |
|---|---|---|---|---|
| `_id` | string |  | `generated id` |  |
| `email` | string | yes |  | maxlength 254; lowercased; trimmed |
| `passwordHash` | string | yes |  | **never returned** (`select: false`) |
| `name` | string | yes |  | maxlength 120; trimmed |
| `role` | string | yes |  |  |
| `merchantId` | string |  | `null` |  |
| `status` | string |  | `"ACTIVE"` |  |
| `merchantAccess` | object | | absent | Merchant panel role and permissions (13.3) |
| `tokenVersion` | number |  | `0` |  |
| `lastLoginAt` | date |  | `null` |  |
| `knownLoginNetworks` | string[] |  | absent | **never returned** (`select: false`); client networks of the last 5 successful sign-ins (section 4.9) |
| `createdBy` | string |  | `null` |  |
| `createdAt` | date |  |  | immutable |
| `updatedAt` | date |  |  |  |

Indexes:

- `{"email":1}` `{"unique":true}`
- `{"role":1}` `{"unique":true,"partialFilterExpression":{"role":"super_admin"}}`
- `{"merchantId":1,"role":1,"status":1}`

#### WebhookDelivery - collection `webhook_deliveries`

Timestamps: `createdAt`, `updatedAt`.

| Field | Type | Req | Default | Notes |
|---|---|---|---|---|
| `_id` | string |  | `generated id` |  |
| `merchantId` | string | yes |  |  |
| `endpointId` | string | yes |  |  |
| `url` | string | yes |  |  |
| `eventId` | string | yes |  |  |
| `eventType` | string | yes |  |  |
| `payload` | mixed | yes |  |  |
| `paymentId` | string |  | `null` |  |
| `refundId` | string |  | `null` |  |
| `status` | string |  | `"PENDING"` |  |
| `attemptCount` | number |  | `0` |  |
| `maxAttempts` | number | yes |  |  |
| `nextAttemptAt` | date |  | `null` |  |
| `lastAttemptAt` | date |  | `null` |  |
| `deliveredAt` | date |  | `null` |  |
| `lastStatusCode` | number |  | `null` |  |
| `lastError` | string |  | `null` |  |
| `attempts[]` | object[] |  | `[]` |  |
| `attempts[].attempt` | number | yes |  |  |
| `attempts[].startedAt` | date | yes |  |  |
| `attempts[].durationMs` | number |  | `0` |  |
| `attempts[].statusCode` | number |  | `null` |  |
| `attempts[].success` | boolean |  | `false` |  |
| `attempts[].error` | string |  | `null` |  |
| `attempts[].responseBody` | string |  | `null` |  |
| `isReplay` | boolean |  | `false` |  |
| `replayOf` | string |  | `null` |  |
| `jobId` | string |  | `null` |  |
| `createdAt` | date |  |  | immutable |
| `updatedAt` | date |  |  |  |

Indexes:

- `{"endpointId":1,"eventId":1}` `{"unique":true,"partialFilterExpression":{"isReplay":false}}`
- `{"merchantId":1,"createdAt":-1}`
- `{"merchantId":1,"status":1,"createdAt":-1}`
- `{"endpointId":1,"createdAt":-1}`
- `{"paymentId":1,"createdAt":-1}`
- `{"createdAt":-1}`

#### WebhookEndpoint - collection `webhook_endpoints`

Timestamps: `createdAt`, `updatedAt`.

| Field | Type | Req | Default | Notes |
|---|---|---|---|---|
| `_id` | string |  | `generated id` |  |
| `merchantId` | string | yes |  |  |
| `url` | string | yes |  | maxlength 2048 |
| `description` | string |  | `""` | maxlength 300 |
| `events` | string[] |  | `["*"]` |  |
| `status` | string |  | `"ENABLED"` |  |
| `lastDeliveryAt` | date |  | `null` |  |
| `lastSuccessAt` | date |  | `null` |  |
| `lastFailureAt` | date |  | `null` |  |
| `consecutiveFailures` | number |  | `0` |  |
| `createdBy` | string |  | `null` |  |
| `createdAt` | date |  |  | immutable |
| `updatedAt` | date |  |  |  |

Indexes:

- `{"merchantId":1,"status":1,"createdAt":-1}`

### 7.4 Shapes of `mixed` fields

`Payment.routing` - the routing decision the payment was made with (trimmed `RoutingDecision`, section 9.2):

```json
{ "strategy": "PRIORITY", "source": "RULE", "ruleId": "rule_...", "ruleName": "UPI only on Razorpay",
  "selected": "razorpay",
  "candidates": [ { "gatewayCode": "razorpay", "rank": 1, "score": 0.9, "successRate": 0.9, "estimatedFee": 11800, "healthStatus": "UP" } ],
  "rejected": [],
  "decidedAt": "2026-01-31T09:30:00.000Z" }
```

`Payment.simulate`, `Refund.simulate` - the `SimulateHint` of the request (section 9.1), or `null`. Only the test suite's fixture gateways understand it; stored only when `config.simulator.allowHints` (default: under test), else `null`. Razorpay ignores it.

`Payment.nextAction` - `{ "type": "redirect", "url": "<PUBLIC_BASE_URL>/checkout/pay_...?token=<expiresAtSec>.<hex hmac>", "expiresAt": "..." }` while the payment is `PENDING` at an acquirer that needs the customer in a browser; `null` otherwise. For an acquirer with its own payment page `url` is that page and `expiresAt` may be `null`; the customer comes back through PayFlow's return route (section 13.18).

`PaymentAttempt.rawResponse` - `GatewayResult.raw`. `PaymentEvent.data` - free-form details of the event (`{ gatewayCode, errorCode, latencyMs }`, `{ amount }`, ...), never secrets.

`WebhookDelivery.payload` - the event envelope exactly as it is sent (section 12.4). `InboundGatewayEvent.payload` - the parsed native callback body. `Job.payload` - section 11. `ActivityLog.changes` - `{ before, after }` (masked), `ActivityLog.metadata` - free-form (masked).

---

## 8. Payments and refunds: state machine and algorithms (ENG-C)

### 8.1 Payment state machine

```
CREATED --> PENDING --> AUTHORIZED --> CAPTURED --> PARTIALLY_REFUNDED --> REFUNDED
   |           |             |             \___________________________________^
   |           |             +--> CANCELLED                      (full refund)
   |           +--> AUTHORIZED | CAPTURED | FAILED | CANCELLED
   +--> AUTHORIZED | CAPTURED | FAILED | CANCELLED
```

| From | Allowed targets (`PaymentTransitions`) | Caused by |
|---|---|---|
| `CREATED` | `PENDING`, `AUTHORIZED`, `CAPTURED`, `FAILED`, `CANCELLED` | create payment (the status while gateways are being tried; never returned to the caller) |
| `PENDING` | `AUTHORIZED`, `CAPTURED`, `FAILED`, `CANCELLED` | gateway callback, poll job, sync, cancel |
| `AUTHORIZED` | `CAPTURED`, `CANCELLED` | capture; cancel (void); gateway callback, sweep, sync (captured or released at the gateway) |
| `CAPTURED` | `PARTIALLY_REFUNDED`, `REFUNDED` | processed refund |
| `PARTIALLY_REFUNDED` | `PARTIALLY_REFUNDED`, `REFUNDED` | processed refund |
| `FAILED`, `CANCELLED`, `REFUNDED` | none (terminal) | |

There is no `VOIDED` payment status: voiding an authorization results in `CANCELLED`. Every status change is one guarded atomic update (`paymentDBO.transitionPayment`) plus a `PaymentEvent`, inside a transaction together with its ledger posting and webhook dispatch. Refund statuses: `PENDING -> PROCESSED | FAILED`.

Amount invariants (all integers): `amountCaptured <= amountAuthorized <= amount`; `amountRefunded + amountRefundPending <= amountCaptured`; `fees.totalFee = fees.gatewayFee + fees.platformFee <= amountCaptured`.

**Fees at capture.** `gatewayFee = GatewayResult.fee`. `platformFee = min(calcFee(amountCaptured, { percentBps: settings.pricing.platformFeeBps, fixed: settings.pricing.platformFeeFixed }), amountCaptured - gatewayFee)`. Fees are not returned on refund.

### 8.2 Create payment

`paymentService.createPayment(merchantId, input, ctx)` - used by `POST /api/v1/payments` and `POST /core/payments` (identical behaviour; `source` = `ctx.source`).

0. No registered gateway client is configured (`GatewayFactory.listConfiguredCodes()` empty; a client that uses merchant credentials, like Razorpay, always counts as configured - section 12.1) -> `503 GATEWAY_NOT_CONFIGURED` (`details: { gateways: { <code>: 'not configured' } }`). Nothing is stored. A merchant without a usable acquirer entry is handled by routing instead (`NO_MERCHANT_ACQUIRER`: the payment is created `FAILED`, `NO_GATEWAY_AVAILABLE`).
0a. The merchant is not `ACTIVE` -> `403 MERCHANT_SUSPENDED`, also when staff create the payment in the panel. Nothing is stored, and the answer is not kept for the `Idempotency-Key`.
0b. With an `Idempotency-Key`: the payment this merchant created with the same key in the last 24 h (`IDEMPOTENCY_TTL_HOURS`) is the answer, in its current state, before the limits and risk controls are checked. While it is still `CREATED` -> `409 IDEMPOTENCY_IN_PROGRESS` (`Retry-After: 1`; `payment.sweep_stuck` closes a payment whose process died). A different `amount`, `currency`, `method` or `orderId` -> `422 IDEMPOTENCY_KEY_REUSED` (`details: { paymentId }`). The lookup and steps 1-2 run under `lockKey.paymentIdempotency(merchantId, key)`, so two requests with one key insert one payment; a lock still busy after `lockWaitMs` -> `409 RESOURCE_LOCKED`.
1. Load `settings = getMerchantSettings(merchantId)`. `currency = input.currency ?? settings.defaultCurrency`; `captureMode = input.captureMode ?? settings.captureMode`. `amount` outside `settings.limits.minAmount..maxAmount` -> `422 AMOUNT_OUT_OF_RANGE` (`details: { minAmount, maxAmount }`). Nothing is stored for a rejected request.
1a. **Risk controls** (section 8.9): the merchant's monitoring rules, then (when they apply) its velocity limits. A refusal still stores the payment (step 2) and moves it straight to `FAILED` (`RISK_RULE_BLOCKED` / `VELOCITY_LIMIT_EXCEEDED`, events `PAYMENT_CREATED`, `<code>`, `PAYMENT_FAILED`, `payment.failed` dispatched); steps 3-5 are skipped (no routing, no attempt, no gateway call) and the answer is `201` with the failed payment, as for a routing rejection.
2. Insert the payment (`CREATED`, `idempotencyKey: ctx.idempotencyKey`, `source`, `createdBy: { type: ctx.actor.type, id: ctx.actor.id }`, `returnUrl`, `simulate` only when `config.simulator.allowHints`) and the event `PAYMENT_CREATED`. Take `lockKey.payment(id)` for the rest of the call (`ttlMs: config.payments.lockTtlMs`, auto-extend).
3. `decision = unwrap(await routingService.rankGateways({ merchantId, amount, currency, method, cardNetwork: input.methodDetails?.cardNetwork, preferredGateway: input.routing?.preferredGateway, excludeGateways: input.routing?.excludeGateways, paymentId }, ctx))`. Store the snapshot in `payment.routing`; event `ROUTING_DECIDED`. No candidates -> the payment becomes `FAILED` with `failure = { code: 'NO_GATEWAY_AVAILABLE', message, gatewayCode: null, retryable: true }`, `payment.failed` is dispatched, the response is `201` with the failed payment.
4. Attempt loop over `decision.candidates` in rank order. Maximum attempts = `min(settings.routing.maxAttempts, config.payments.maxAttempts, candidates.length)`; `1` when `settings.routing.fallbackEnabled` is false. For attempt `n` (1-based):
   1. Insert `PaymentAttempt` (`sequence: n`, `status: INITIATED`, `isFallback: n > 1`, `routingRank`, `routingScore`, `capture: captureMode === 'auto'`), `$inc attemptCount`, event `ATTEMPT_STARTED`.
   2. The merchant's own client (`resolveMerchantClient(code, merchantId)`, section 8.7) is resolved first; the attempt and the payment record its `acquirerAccount`. `result = await callGateway(code, AUTHORIZE, reqId, (client) => client.authorize(ctx.requestId, { paymentId, attemptId, merchantId, amount, currency, method, methodDetails, capture, simulate, returnUrl, customer, description, orderId }), { merchantId, resolved })`. `returnUrl` is PayFlow's own signed return route (section 13.18), never the merchant's URL. A thrown error or an answer without a known outcome is treated as `TIMEOUT` (`GATEWAY_TIMEOUT`): the acquirer may have taken the payment; credentials that cannot be used (e.g. disabled between routing and the call) give `FAILED` `GATEWAY_UNAVAILABLE` (retryable, nothing sent) and the next candidate is tried.
   3. `await routingService.reportOutcome({ gatewayCode, method, outcome, retryable, errorCode, latencyMs, amount, paymentId, attemptId })` - after every attempt that reached the gateway, whatever the outcome (not for an attempt refused for want of the merchant's credentials).
   4. By outcome:

| `result.outcome` | Attempt | Payment | Then |
|---|---|---|---|
| `SUCCESS` | `SUCCESS` | transaction: `CREATED -> CAPTURED` (auto: `amountAuthorized = amountCaptured = amount`, `fees`, `capturedAt`, `authorizedAt`) or `CREATED -> AUTHORIZED` (manual: `amountAuthorized = amount`, `authorizedAt`); set `gatewayCode`, `gatewayRef`; auto: `ledgerService.postCapture`; event `PAYMENT_CAPTURED` / `PAYMENT_AUTHORIZED`; `dispatchEvent('payment.captured' / 'payment.authorized')` | stop |
| `PENDING` | `PENDING` | read the merchant's acquirer entry for the attempt's gateway (the fallback gateway when one was used) -> `sessionTimeoutSec` (`sessionTimeout * 60`, `null` for 0), `pendingExpiresAt`, `maxAgeMs` (section 8.5, "Session timeout"); transaction: `CREATED -> PENDING`, set `gatewayCode`, `gatewayRef`, `sessionTimeoutSec`, `pendingExpiresAt`, `nextAction` (a `hosted_checkout` next action becomes `{ type: 'redirect', url: '<PUBLIC_BASE_URL>/checkout/<paymentId>?token=...', expiresAt }`, `expiresAt` = `pendingExpiresAt` when `sessionTimeoutSec` is set, else now + `CHECKOUT_TOKEN_TTL_SEC`); event `PAYMENT_PENDING` (`data: { gatewayRef, sessionTimeoutSec, pendingExpiresAt }`); `dispatchEvent('payment.pending')`; `queue.enqueue('payment.poll_status', { paymentId }, { delayMs: config.payments.pendingPollMs, dedupeKey: 'payment.poll_status:' + paymentId, maxAttempts: ceil(2 * maxAgeMs / pendingPollMs) + 5, session })`. A `nextAction` PayFlow cannot use (unknown `type`, `redirect` without a valid `url`) is never stored: logged as an error, the attempt is voided (or left to `payment.resolve_timeout`), `CREATED -> FAILED` with `GATEWAY_ERROR`, `retryable: false` | stop - no fallback while a gateway holds the payment |
| `TIMEOUT` | `TIMEOUT` | unchanged; event `ATTEMPT_TIMEOUT`; `queue.enqueue('payment.resolve_timeout', { paymentId, attemptId }, { delayMs: 10000, dedupeKey: 'payment.resolve_timeout:' + attemptId })` | next candidate (event `FALLBACK_TRIGGERED`) |
| `FAILED`, `retryable: true` | `FAILED` | unchanged; event `ATTEMPT_FAILED` | next candidate (event `FALLBACK_TRIGGERED`) |
| `FAILED`, `retryable: false` (a decline) | `FAILED` | transaction: `CREATED -> FAILED`, `failure = { code: error.code, message: error.message, gatewayCode, retryable: false }`, `failedAt`; event `PAYMENT_FAILED`; `dispatchEvent('payment.failed')` | stop - **a decline is never retried on another gateway** |

5. Candidates exhausted: `CREATED -> FAILED` with `failure = { code: (one attempt ? last error code : 'ALL_GATEWAYS_FAILED'), message, gatewayCode: last gateway, retryable: true }`; event `PAYMENT_FAILED`; `dispatchEvent('payment.failed')`.
6. Response: **`201` with the payment resource in every case** (`CAPTURED`, `AUTHORIZED`, `PENDING` or `FAILED`). `message` says what happened (`Payment captured`, `Payment authorized`, `Payment pending`, `Payment failed`). `enrichLog(res, payment, StepStatus.PAYMENT_CAPTURED | ...)`.

**Razorpay.** After a pending or authorized order is closed as failed or cancelled, a separate status job checks for late captures every five minutes for up to 24 hours. A confirmed late capture queues a reversal. `authorize` creates a Razorpay order and answers `PENDING` with `nextAction: hosted_checkout`, so a Razorpay payment is created `PENDING` (`gatewayRef` = the order id). The customer pays on the hosted checkout page (section 13.18); the completion (signature verified, payment read back from Razorpay) or the status poll applies `payment.authorized` (section 8.5), and for `captureMode: auto` PayFlow then captures it (`payment.auto_capture`). A payment that is never paid expires through `payment.poll_status` after its session timeout (the merchant's acquirer entry `sessionTimeout`, else `pendingMaxAgeMs`; section 8.5, "Session timeout").

Attempt fields set from the result: `status`, `gatewayRef`, `error`, `latencyMs`, `rawResponse`, `completedAt`. With an `Idempotency-Key`, a retried request never creates a second payment (section 4.7 and step 0b); the gateway call is idempotent on `attemptId` as a second line of defence.

### 8.3 Capture, cancel, sync

All three run under `lockManager.withLock(lockKey.payment(id), fn, { ttlMs: config.payments.lockTtlMs, waitMs: config.payments.lockWaitMs })`, re-read the payment inside the lock, and are merchant-scoped (`404 NOT_FOUND` for another merchant's payment).

**`capturePayment(paymentId, { amount? }, ctx)`**
- status must be `AUTHORIZED`, else `409 INVALID_PAYMENT_STATE` (`details: { status }`).
- `amount` defaults to `amountAuthorized`; it must satisfy `1 <= amount <= amountAuthorized`, else `422 CAPTURE_AMOUNT_INVALID`. One capture per payment; a partial capture releases the rest of the authorization.
- When the payment's client has `supportsPartialCapture === false` (Razorpay), `amount` must equal `amountAuthorized`: any other amount -> `422 CAPTURE_AMOUNT_INVALID` (`details: { amount, amountAuthorized, partialCaptureSupported: false }`) before the gateway is called; the payment stays `AUTHORIZED`.
- `client.capture(reqId, { paymentId, merchantId, gatewayRef, amount, currency, simulate })`.
- `SUCCESS` -> transaction: `AUTHORIZED -> CAPTURED`, `amountCaptured` (the amount the gateway reports captured, `min(result.amount, amountAuthorized)`, not the requested amount; a difference is logged), `fees`, `capturedAt`; `postCapture`; event `PAYMENT_CAPTURED`; `dispatchEvent('payment.captured')`. Response `200` with the payment.
- `FAILED` / `TIMEOUT` -> the payment stays `AUTHORIZED`; event `CAPTURE_FAILED`; response `502 GATEWAY_ERROR` (`details: { gatewayCode, errorCode, retryable }`). The caller may retry. (A `TIMEOUT` or `INVALID_STATE` answer is checked with `fetchStatus` first: when the gateway shows the payment captured, that is the result.)
- Authorization released: when that `fetchStatus` shows the transaction `VOIDED` (outcome `FAILED`; Razorpay: the payment is `refunded` with `captured: false` - Razorpay released the uncaptured authorization), it can never be captured -> transaction: `AUTHORIZED -> CANCELLED`, `cancelledAt`, events `CAPTURE_FAILED` + `PAYMENT_CANCELLED` (`data: { reason: 'AUTHORIZATION_RELEASED', previousStatus, gatewayStatus: 'VOIDED', gatewayRef }`), `dispatchEvent('payment.cancelled')`; no ledger posting (nothing was captured). Response `409 INVALID_PAYMENT_STATE` (`details: { status: 'CANCELLED', reason: 'AUTHORIZATION_RELEASED' }`); `payment.auto_capture` stops (not retried).
- Razorpay captures the full authorized amount only (`supportsPartialCapture` false): a different amount is refused by PayFlow with `422 CAPTURE_AMOUNT_INVALID` and never reaches Razorpay.

**`cancelPayment(paymentId, { reason? }, ctx)`**
- allowed from `AUTHORIZED` and `PENDING`; anything else -> `409 INVALID_PAYMENT_STATE`.
- `client.voidPayment(reqId, { paymentId, merchantId, gatewayRef, currency, simulate })`.
- `SUCCESS` -> transaction: `-> CANCELLED`, `cancelledAt`; event `PAYMENT_CANCELLED`; `dispatchEvent('payment.cancelled')`. Response `200`. No ledger posting (nothing was captured).
- **Razorpay has no void API.** Its `voidPayment` is a PayFlow-side cancellation: an authorized Razorpay payment is never captured by PayFlow and Razorpay refunds the uncaptured authorization automatically; a payment Razorpay captured on its own (auto-capture accounts) is reversed with a full refund. The gateway record stays `AUTHORIZED` until Razorpay releases it (then `VOIDED`).
- `FAILED` / `TIMEOUT` -> unchanged; event `VOID_FAILED`; `502 GATEWAY_ERROR`.

**`syncPayment(paymentId, ctx)`** (panel only) - asks the gateway for the truth: `client.fetchStatus(reqId, { gatewayRef })`. For a `PENDING` payment the result is applied exactly like a callback (section 8.5). For an `AUTHORIZED` payment whose transaction the gateway reports `VOIDED` (authorization released without a capture) -> `CANCELLED` exactly as in `capturePayment` above (`payment.cancelled` dispatched, no ledger posting); one whose transaction the gateway reports `CAPTURED` (captured outside PayFlow, e.g. in the acquirer's dashboard) -> `CAPTURED` exactly like a `payment.captured` event (section 8.5: ledger posting, fees, webhook). For a `FAILED` / `CANCELLED` payment the gateway reports `CAPTURED`, the payment keeps its status and the late charge is reversed (section 8.5); the response message and the event say whether the reversal is queued or was already made. For any other status nothing is changed. Always writes the event `STATUS_SYNCED` (`data: { gatewayStatus, changed }`, plus `lateCharge: true`) and answers `200` with the payment. Then, after the payment lock is released, each `PENDING` refund of the payment is asked about as in `refund.poll_status` (skipped for a merchant user without the `refunds` access; a busy one is left to its job) and the message ends with `Pending refunds: <n> of <m> finished`. A payment without `gatewayCode` -> `409 INVALID_PAYMENT_STATE`.

### 8.4 Refunds (over-refund protection)

`refundService.createRefund(merchantId, { paymentId, amount?, reason?, merchantRefundId?, metadata?, simulate? }, ctx)` - used by `POST /api/v1/payments/:paymentId/refunds` and `POST /core/payments/:paymentId/refunds`.

1. Under `lockKey.payment(paymentId)`: load the payment (merchant-scoped, `404 NOT_FOUND`). A refund of this payment with the same `Idempotency-Key` is returned as it is now (also after the stored response expired), unless its `requestHash` differs: `422 IDEMPOTENCY_KEY_REUSED` (`details: { refundId }`). A `merchantRefundId` the merchant already used, on any payment and whatever became of that refund: `409 DUPLICATE_MERCHANT_REFUND_ID` (`details: { merchantRefundId, refundId, paymentId }`). Status must be `CAPTURED` or `PARTIALLY_REFUNDED`, else `409 REFUND_NOT_ALLOWED` (`details: { status }`). The merchant's settings must not have `permissions.allowRefund: false`, else `409 REFUND_NOT_ALLOWED` (`details: { reason: 'MERCHANT_REFUND_DISABLED' }`). The merchant's acquirer entry for `payment.gatewayCode` must not have `allowRefund: false`, else `409 REFUND_NOT_ALLOWED` (`details: { gatewayCode, reason: 'ACQUIRER_REFUND_DISABLED' }`; section 13.2). The merchant's own client for that gateway must resolve (section 8.7: entry present, `ACTIVE`, verified, readable), else `503 GATEWAY_UNAVAILABLE` (`details: { gatewayCode, reason }`) - nothing is reserved and no other account's keys are tried. The refund records the resolved `acquirerAccount`. `amount` defaults to `refundableAmount(payment)` = `amountCaptured - amountRefunded - amountRefundPending`; when that is 0 -> `422 REFUND_AMOUNT_EXCEEDS_AVAILABLE`.
2. Transaction: `reserveRefundAmount(paymentId, amount, { session })` - the atomic guard `amountRefunded + amountRefundPending + amount <= amountCaptured`. `null` -> `422 REFUND_AMOUNT_EXCEEDS_AVAILABLE` (`details: { available }`). Insert the refund (`PENDING`, `gatewayCode`, `gatewayRef` of the payment, `merchantRefundId`, `idempotencyKey`, `requestHash`, `createdBy`); payment event `REFUND_CREATED`. Two payments refunded at the same time with one `merchantRefundId`: the unique index aborts the second transaction (nothing reserved) and it answers `409` as above.
3. `client.refund(reqId, { paymentId, refundId, merchantId, gatewayRef, amount, currency, reason, simulate })` (outside the transaction; idempotent on `refundId`).
4. By outcome:

| Outcome | Refund | Payment | Also |
|---|---|---|---|
| `SUCCESS` | `PENDING -> PROCESSED`, `gatewayRefundRef`, `processedAt` | `applyRefundAmount` -> `PARTIALLY_REFUNDED` or `REFUNDED` | one transaction with `ledgerService.postRefund`, event `REFUND_PROCESSED`, `dispatchEvent('refund.processed', { refund, payment })` |
| `PENDING` or `TIMEOUT` | stays `PENDING` (`gatewayRefundRef` when known) | reservation stays | `dispatchEvent('refund.pending')`; `queue.enqueue('refund.poll_status', { refundId }, { delayMs: config.payments.pendingPollMs, dedupeKey: 'refund.poll_status:' + refundId, maxAttempts: refundPollMaxAttempts() })` |
| `FAILED` with a decision: `gatewayStatus: 'FAILED'` (the gateway failed the refund) or `retryable: false` (refused: invalid state, more than captured, invalid request) | `PENDING -> FAILED`, `failure`, `failedAt`, `gatewayRefundRef` when known | `releaseRefundAmount` | event `REFUND_FAILED`, `dispatchEvent('refund.failed')` |
| `FAILED` and `retryable: true` (outage, 5xx, rate limit, client error) | stays `PENDING`, exactly like `TIMEOUT` (warning log) | reservation stays | as `TIMEOUT`: such an answer does not prove the gateway did not pay the refund out, and releasing the reservation could refund the same money twice |

5. Response `201` with the refund resource in every case (a failed refund is `status: "FAILED"`, not an HTTP error). The same rules apply to a refund call the poll job repeats, except for refusals of an account that cannot know the refund (section 8.5).

Because the reservation is one conditional update, N simultaneous refund requests can never reserve more than was captured - with or without the lock. The lock only keeps the order of events readable.

### 8.5 Asynchronous resolution

`paymentService.applyGatewayEvent(event, ctx)` and `refundService.applyGatewayEvent(event, ctx)` (signatures in section 9.3) are the single place where a late answer from a gateway changes state. Callers: `webhookService.receiveGatewayCallback` (inbound callbacks), the poll jobs and `syncPayment`.

Payment lookup: `event.paymentId`, else `findPaymentByGatewayRef(event.gatewayCode, event.gatewayRef)`. Not found -> `{ applied: false, reason: 'PAYMENT_NOT_FOUND' }`. `event.gatewayCode !== payment.gatewayCode` or a different `gatewayRef` -> `{ applied: false, reason: 'GATEWAY_MISMATCH' }`. Then, under the payment lock and in one transaction:

| Event `type` | Applies when payment is | Effect | Otherwise |
|---|---|---|---|
| `payment.authorized` | `PENDING` | `-> AUTHORIZED` (`amountAuthorized`, `authorizedAt`), event `PAYMENT_AUTHORIZED` (+ `GATEWAY_CALLBACK_RECEIVED`), dispatch `payment.authorized`; when the client has `autoCaptureAfterAuthorization` (Razorpay) and `captureMode` is `auto`: enqueue `payment.auto_capture` in the same transaction | `ALREADY_FINAL` |
| `payment.captured` | `PENDING` or `AUTHORIZED` | `-> CAPTURED` (`amountAuthorized`, `amountCaptured = min(event.amount, amountAuthorized)`, fees from `event.fee`, `capturedAt`), `postCapture`, dispatch `payment.captured`. When the reported amount is not the authorized one (less: booked as reported; more, or none: the authorized amount is booked) a warning is logged and the event `data` carries `reportedAmount` and `amountAuthorized` | `ALREADY_FINAL` |
| `payment.failed` | `PENDING` | `-> FAILED` with `failure` from `event.error` (`retryable: false`), dispatch `payment.failed` | `ALREADY_FINAL` |
| `refund.processed` | refund `PENDING` | refund `-> PROCESSED`, `applyRefundAmount`, `postRefund`, dispatch `refund.processed` | `ALREADY_FINAL`; refund `FAILED` -> `GATEWAY_CONFLICT` (not applied, logged as an error `REFUND_GATEWAY_CONFLICT` for manual review, stored on the inbound event) (refund lookup: `event.refundId`, else by `gatewayRefundRef`; none -> `REFUND_NOT_FOUND`) |
| `refund.failed` | refund `PENDING` | refund `-> FAILED`, `releaseRefundAmount`, dispatch `refund.failed` | `ALREADY_FINAL`; refund `PROCESSED` -> `GATEWAY_CONFLICT` (as above) |
| anything else |  |  | `UNSUPPORTED_EVENT` |

Applying the same event twice is a no-op the second time (`ALREADY_FINAL`); the ledger functions are idempotent on their own as well. A `payment.captured` or `payment.authorized` for a payment that is already `FAILED` or `CANCELLED` (a late charge) is not applied: `payment.reverse_late_charge` is enqueued (one job per payment and event type; a `DEAD` one is started again) and voids the charge at the gateway (Razorpay: full refund of a capture; an authorization is never captured and is released by Razorpay) - the payment is never resurrected. Leaving `PENDING` clears `payment.nextAction`.

**Session timeout** (`src/modules/payment/sessionTimeout.js`). How long a payment may stay `PENDING`, and how long its hosted checkout link is valid, is the `sessionTimeout` (minutes, 0 = default) of the merchant's acquirer entry for the gateway the payment is `PENDING` on (section 13.2, "Merchant acquirers"). It is copied onto the payment once, when the payment becomes `PENDING` (section 8.2, the attempt's gateway: after a fallback, the fallback gateway's entry): `sessionTimeoutSec` (`null` for 0) and `pendingExpiresAt = createdAt + maxAgeMs`, `maxAgeMs = sessionTimeoutSec * 1000`, else `config.payments.pendingMaxAgeMs` (15 min). A later edit of the entry does not change payments in flight. With a `sessionTimeoutSec` the checkout link (`nextAction.expiresAt`) expires at `pendingExpiresAt`, together with the payment. Both are measured from `createdAt`, not from when the link is issued: time spent on gateway attempts and fallbacks before the payment became `PENDING` (up to the attempt timeouts of section 8.2) is part of the timeout, so with a short timeout (the minimum is 1 minute) the link can reach the merchant with little time left. This is deliberate: the link never outlives the payment it pays; with the default the link keeps `CHECKOUT_TOKEN_TTL_SEC` from issue. The RESULT link (section 13.18) always uses `CHECKOUT_TOKEN_TTL_SEC`. A completion posted after the link expired is still confirmed by the acquirer's signature (section 13.18). An entry that cannot be read when the payment becomes `PENDING` gives the default (logged). The checkout page shows no countdown, but stops offering the payment when the link or the payment expires. The return link given to an acquirer with its own page is separate: valid 3 days, for the return route only.

Jobs of the payment and refund modules (payload and policy in section 11):

Every gateway call of these jobs uses the merchant's CURRENT client (section 8.7). When it cannot be resolved the call is not made and its answer is `FAILED` `GATEWAY_UNAVAILABLE` without a gateway status: it decides nothing - a pending payment stays `PENDING` (also past its max age, `sessionTimeoutSec * 1000` else `pendingMaxAgeMs`: the void that would expire it is not made either), a refund stays `PENDING` with its reservation, an authorized payment stays `AUTHORIZED` - and the job asks again later.

- **`payment.poll_status { paymentId }`** - payment not `PENDING` -> done. `fetchStatus`: gateway status `CAPTURED` / `AUTHORIZED` / `FAILED` -> build the equivalent event and call `applyGatewayEvent`. Still pending: older (from `createdAt`) than its max age - `sessionTimeoutSec * 1000`, else `config.payments.pendingMaxAgeMs` - (twice that while the gateway reports the customer still paying, `raw.inProgress` - Razorpay: a payment in `created`) -> `voidPayment` at the gateway, `PENDING -> FAILED` with `failure.code = 'PENDING_EXPIRED'`, event `PENDING_EXPIRED`, dispatch `payment.failed`. The failure message states the timeout used ("... after the 10-minute session timeout of the merchant's acquirer entry" / "... after PayFlow's default 15-minute session timeout", plus "(doubled while the customer was still paying)"); the event's `data` = `{ errorCode: 'PENDING_EXPIRED', timeoutSource: 'ACQUIRER' | 'DEFAULT', sessionTimeoutSec, maxAgeMs (the limit applied, doubled when still paying), customerStillPaying }`. Never when the void found an authorization (`raw.released` not empty): the status is read again and the authorization applied instead (no answer yet -> stays `PENDING`). Otherwise `RetryJobLater(pendingPollDelayMs(payment))`: `pendingPollMs` until the payment is 2 minutes old, then 3 x `pendingPollMs`, and never later than its `pendingExpiresAt`. With `{ paymentId, checkLateCharge: true }` it is the **late-charge watch** of a payment that went from `PENDING` / `AUTHORIZED` to `FAILED` / `CANCELLED` (or was refused for a `nextAction` PayFlow cannot use: it keeps `gatewayCode` and `gatewayRef`) on a gateway whose client has `canChargeAfterClose` (default `true`, section 9.1): `fetchStatus` every 5 minutes for 24 hours; `CAPTURED` -> the late charge is reversed (above) and the watch ends.
- **`payment.resolve_timeout { paymentId, attemptId }`** - what really happened to an attempt that timed out: `fetchStatus(reqId, { attemptId })` on the attempt's gateway. `TRANSACTION_NOT_FOUND` or failed -> `attempt.resolution = 'FAILED'`. The gateway shows `AUTHORIZED` / `CAPTURED` (a "late success" for an attempt PayFlow gave up on) -> `voidPayment` it, `attempt.resolution = 'VOIDED'`. Never resurrect the payment: the merchant has already been told another result. Event `TIMEOUT_RESOLVED` (`data: { attemptId, gatewayCode, resolution }`), `attempt.resolvedAt`.
- **`payment.sweep_stuck {}`** (recurring, every 60 s) - payments in `CREATED` older than `config.payments.stuckAfterMs` (the process died mid-create): resolve their `INITIATED` / `TIMEOUT` attempts as above, then `CREATED -> FAILED` (`failure.code = 'ALL_GATEWAYS_FAILED'`), dispatch `payment.failed`. `PENDING` payments more than 60 s past their own `pendingExpiresAt` (index `{ status, pendingCheckedAt, pendingExpiresAt }`), and older payments without `pendingExpiresAt` not updated for `pendingMaxAgeMs + 60 s` (the former rule): resolve inline exactly like `payment.poll_status` (up to 100 of each per run, least recently checked first). Every payment looked at gets `pendingCheckedAt`, also when the look failed, so payments that cannot be resolved never keep the others out.
- **`payment.sweep_authorized {}`** (recurring, every 10 min) - `AUTHORIZED` payments with `authorizedAt` older than `config.payments.authorizedCheckAfterMs` and `authorizationCheckedAt` null or older than `config.payments.authorizedRecheckMs`, least recently checked first, 100 per run, each under the payment lock (a busy payment is left for the next run): `fetchStatus(reqId, { gatewayRef })`. Transaction `VOIDED` (outcome `FAILED`: the gateway released the authorization without a capture) -> `AUTHORIZED -> CANCELLED` as in section 8.3 (`payment.cancelled`, no ledger posting). Transaction `CAPTURED` (captured outside PayFlow) -> `AUTHORIZED -> CAPTURED` like a `payment.captured` event (`postCapture`, fees, `payment.captured`). Anything else -> unchanged, `authorizationCheckedAt` set. Returns `{ examined, captured, cancelled, errors }`.
- **`payment.auto_capture { paymentId }`** - payment `AUTHORIZED` and `captureMode: auto` -> `capturePayment` (system context); anything else -> done. A retryable capture failure is retried (maxAttempts 12); the payment stays `AUTHORIZED` meanwhile.
- **`payment.reverse_late_charge { paymentId, gatewayCode, gatewayRef }`** - payment still `FAILED` / `CANCELLED` -> `voidPayment` at the gateway, event `TIMEOUT_RESOLVED` (`data.lateCharge: true`) or `VOID_FAILED` and retry (maxAttempts 10).
- **`refund.poll_status { refundId }`** - refund not `PENDING` -> done. `fetchRefundStatus(reqId, { refundId, gatewayRefundRef?, gatewayRef, paymentId })`: processed / failed -> `refundService.applyGatewayEvent`. `TRANSACTION_NOT_FOUND` and no gateway refund id known (the original call timed out before reaching the gateway) -> call `client.refund` again with the same `refundId` and apply its result. `TRANSACTION_NOT_FOUND` for a refund whose `gatewayRefundRef` is known -> the gateway did receive it: never sent again, stays `PENDING`. A repeated call that is refused does not fail the refund either when the refusal is `TRANSACTION_NOT_FOUND`, or when the merchant's current account is not the refund's `acquirerAccount` and the gateway did not report the refund itself as failed: it stays `PENDING` with its reservation (each of these cases: warning `REFUND_UNRESOLVED`). A `gatewayRefundRef` first learned from a poll is stored. Still pending (or the gateway cannot answer) -> `RetryJobLater(refundPollDelayMs(attempt))`: `pendingPollMs` for 20 attempts, then doubling up to 1 h, for about 7 days (`refundPollMaxAttempts()`). The refund is never failed for want of an answer: after the last attempt it stays `PENDING` with its reservation (error log `REFUND_UNRESOLVED`, also when the payment lock was busy on that attempt; job `DEAD`); from then on `refund.sweep_pending` asks the gateway every hour, and the gateway's `refund.processed` / `refund.failed` still finishes it.
- **`refund.sweep_pending {}`** (recurring, every hour) - `PENDING` refunds whose `updatedAt` is older than 1 h, least recently looked at first, 100 per run: one with a live (`QUEUED` / `ACTIVE`) `refund.poll_status` job is left to it; any other is asked exactly like `refund.poll_status` does (`pollRefundStatus`: processed / failed -> applied; never sent -> sent again; still unknown -> stays `PENDING`, warning `REFUND_UNRESOLVED`). Every refund looked at gets `updatedAt` stamped, so it is asked again an hour later, without end. A busy payment is left for the next run; one refund that cannot be handled never stops the sweep. Returns `{ examined, resolved, stillPending, skipped, errors }`.

### 8.6 Status mapping at runtime (`src/modules/payment/statusResolution.js`)

As in the reference platform, every acquirer answer that decides something about a payment or a refund goes through the gateway's status mapping (`GatewayStatusMapping`, section 9.7) before the flow acts on it. The client reports the acquirer's raw code in `GatewayResult.acquirerCode` / `NormalizedGatewayEvent.acquirerCode` and its text in `acquirerMessage` (section 9.1). The mapped `StatusCode.abbreviation` is a payment or refund status.

Where it runs (the caller holds the payment lock):

| Site (`data.operation`) | Answer | Statuses a mapping can select (from the current status) |
|---|---|---|
| `AUTHORIZE` | `client.authorize` (payment `CREATED`) | `PENDING`, `FAILED`, and `CAPTURED` (capture mode auto) or `AUTHORIZED` (manual) |
| `CAPTURE` | `client.capture` (or the status read that replaced its answer) | `CAPTURED`; `AUTHORIZED` = the capture failed, the payment stays |
| `VOID` | `client.voidPayment` in `cancelPayment` | `CANCELLED`; the current status = the void failed |
| `STATUS` | `fetchStatus` of the poll job, the sweeps, `applyAuthorizationFoundByVoid` and `syncPayment` (also the hosted checkout's failure path) | `PENDING` -> `PENDING`, `AUTHORIZED`, `CAPTURED`, `FAILED`; `AUTHORIZED` -> `AUTHORIZED`, `CAPTURED`, `CANCELLED` |
| `CALLBACK` | a `payment.*` event in `applyPaymentEvent` (inbound callback, hosted checkout completion) | `PENDING` -> `PENDING`, `AUTHORIZED`, `CAPTURED`, `FAILED`; `AUTHORIZED` -> `AUTHORIZED`, `CAPTURED` |
| `REFUND` | `client.refund` and `fetchRefundStatus` (`applyRefundResult`) | refund `PENDING` -> `PENDING`, `PROCESSED`, `FAILED` |
| `REFUND_CALLBACK` | a `refund.*` event | refund `PENDING` -> `PENDING`, `PROCESSED`, `FAILED` |

Not mapped: an answer without `acquirerCode` (timeout, unreachable, PayFlow-side results such as Razorpay's void, gateways that report none) and an answer that decides nothing (a status read that failed, a retryable refund failure). The voids PayFlow makes to reverse a charge (late charges, orphaned charges, expiring pending payments, timed-out attempts) are not mapped either: they never decide the payment's status.

The client's own outcome means a status too (`adapterStatus`: e.g. `SUCCESS` + capture -> `CAPTURED`, a decline -> `FAILED`, a released authorization -> `CANCELLED`). With `mapped` = the abbreviation of the status code the acquirer code maps to:

| Case | Result | Timeline (`PaymentEvent`, `data.resolution`) | Stored on the payment / refund |
|---|---|---|---|
| `mapped == adapterStatus`, reachable | the client's outcome | `STATUS_MAPPED` (`MATCHED`) | `acquirerCode`, `statusCode`, `statusMessage`, `supplierMessage` |
| `mapped != adapterStatus`, a status the site can select from the current one and an allowed transition (`canTransition`, or staying) | the answer is rewritten into the answer the client would give for `mapped`, so THAT outcome path runs: the same transition, ledger posting, jobs and merchant webhook (a rewritten failure gets `failure.code` `GATEWAY_ERROR` when the answer had no error; never retryable) | `STATUS_MAPPED` (`OVERRIDDEN`) | as above |
| `mapped != adapterStatus`, not selectable / not allowed (e.g. a captured answer mapped to `FAILED` or `CANCELLED` on an `AUTHORIZED` payment) | the client's outcome | `STATUS_MAPPING_NOT_APPLIED` (`NOT_APPLIED`) + warning log | nothing |
| no mapping row, or its status code is unknown or suspended | the client's outcome - **the payment is never failed for it** (deviation from the reference, which fails the order) | `STATUS_MAPPING_FAILED` (`UNMAPPED`) + activity `payment.status_mapping_failed` / `refund.status_mapping_failed` (resource Payment / Refund, metadata `{ gatewayCode, acquirerCode, keptStatus, operation, paymentId }`) + warning log | `acquirerCode`, `supplierMessage`; `statusCode` and `statusMessage` `null` |

- `PaymentEvent.data` of the three entries: `{ acquirerCode, supplierMessage, adapterStatus, currentStatus, operation, statusCode, mappedStatus, resolution }`; `gatewayCode` and (for refunds) `refundId` are set; actor = the caller's (gateway for callbacks). Message e.g. `razorpay status captured mapped to CAPTURED (CAPTURED)`.
- The entries and the stored fields are written right before the transition they explain (in their own transaction, without a `version` or `updatedAt` change, so the transition's guard still holds and its webhook carries the fields). An answer identical to the one already stored writes nothing; `STATUS_MAPPING_NOT_APPLIED` / `STATUS_MAPPING_FAILED` are written once per acquirer code and current status (polls repeat). A late answer for a record that has moved on (e.g. `payment.authorized` for a captured payment), or one that maps to the record's current status, writes nothing.
- The stored fields describe the payment's latest attempt: `startAttempt` clears `acquirerCode`, `statusCode`, `statusMessage` and `supplierMessage` (with `acquirerAccount`) in the attempt's own transaction. A payment whose fallback succeeds (or fails) without an acquirer code therefore shows `null`, never the earlier attempt's code; that code stays on the earlier attempt's timeline entry. The transitions PayFlow decides itself - pending expiry, `cancelPayment`, `changePaymentStatus` - clear the four fields too: the last answer describes the state the payment left, not the new one.
- A payment / refund event the mapping turns into "stay as you are" is answered `{ applied: false, reason: 'KEPT_BY_STATUS_MAPPING' }`. The `GATEWAY_CALLBACK_RECEIVED` entry keeps the type the gateway reported.
- A failure of the mapping itself (database error) is logged (`UNHANDLED_ERROR`) and the client's outcome stands.
- Routing metrics (`reportOutcome`) always get the client's own outcome.
- **Defaults** (`src/modules/gateway/statusMappingDefaults.js`, run at boot after `ensureDefaultGateways`, by the seed script and by the test factory `createRazorpayGateway`): one StatusCode per `MappableStatuses` value (code = abbreviation = the status), and for every registered client with a static `defaultStatusMapping` (section 9.1) its mapping. Insert-if-missing only: an existing code (by `code`) and a gateway that already has a mapping document are never touched. Razorpay's default maps all 45 acquirer codes: `created` -> `PENDING`, `authorized` -> `AUTHORIZED`, `captured` -> `CAPTURED`, `refunded` -> `CANCELLED`, `failed` -> `FAILED`, `pending` -> `PENDING`, `processed` -> `PROCESSED`, the API error codes and every failure reason -> `FAILED`. These reproduce the client's own outcomes, so nothing changes until an admin edits the mapping (a payment refunded after its capture has the code `captured`: `refunded` always means an authorization released without a capture).

### 8.7 Merchant acquirer accounts (`gateways/merchantClients.js`, `payment/merchantAccount.js`)

Every merchant pays through its OWN account with each acquirer: the merchant's acquirer entry (section 13.2, collection `merchant_gateway_credentials`) holds its keys. Platform keys in `.env` are never used for a payment, refund, status read, checkout or sync.

- **Resolution** - `resolveMerchantClient(gatewayCode, merchantId)` -> `{ ok: true, client, account: { credentialId, fingerprint } }` or `{ ok: false, reason, message }` (`NO_CLIENT`, `NO_MERCHANT`, `NO_ENTRY`, `DISABLED`, `NOT_VERIFIED`, `UNREADABLE`, `REFUSED`; the message never contains a secret). The entry must be `ACTIVE` and verified (`verifiedAt` set); its secrets are decrypted in this module only and handed to `registeredClient.withCredentials(values, { merchantId, credentialId, fingerprint })` (section 9.1). A client without credential fields answers with its registered instance, but the merchant still needs an entry for the gateway (as routing requires).
- **Cache** - one resolved client per (merchant, gateway), `MERCHANT_CLIENT_TTL_MS` = 60 s. Dropped at once by `onCredentialsChanged` (fired after the commit of `PUT /core/merchants/:merchantId/acquirers` for every saved and every removed entry), when another client is registered for the code, and after the TTL (changes made by another API process). A resolution started before an invalidation never repopulates the cache; failed resolutions are not cached.
- **Calls** - `callGateway(code, operation, reqId, invoke, { merchantId, resolved?, timeoutMs? })` (section 9.1) resolves the merchant's client (or takes the pre-resolved one) and calls `invoke(client)`. No usable credentials -> no call; the answer is `FAILED`, `GATEWAY_UNAVAILABLE`, `retryable: true`, `gatewayStatus: null`, `raw: { merchantCredentials: 'UNAVAILABLE', reason }` (`isCredentialsUnavailable(result)`). Such an answer never decides a payment or refund and is not reported to routing metrics or the circuit breaker. `callForPayment(payment, operation, ctx, invoke, { gatewayCode?, expected?, refundId? })` is the follow-up form used by capture, cancel, sync, the poll / timeout / sweep jobs, late-charge reversal, refunds and refund polls.
- **Account reference** - payments, attempts and refunds store `acquirerAccount: { credentialId, fingerprint }` (non-secret; `fingerprint` = `fp_` + the first 16 hex characters of sha256 over `<gatewayCode>|<canonical JSON of the client's static accountIdentity(publicValues)>`, `gateways/accountFingerprint.js`; default: every public value; Razorpay: the key id, stored as `keyId` or `mid`). `null` on records made before per-merchant accounts.
- **Account changed** - a follow-up whose current fingerprint differs from the recorded one (the merchant replaced its key id) still uses the CURRENT credentials; a warning log line `ACQUIRER_ACCOUNT_CHANGED` is written for every such call and a payment event `ACQUIRER_ACCOUNT_CHANGED` once per payment, gateway and new fingerprint (`data: { gatewayCode, recordedFingerprint, currentFingerprint, recordedCredentialId, currentCredentialId }`). Keys of another account get the acquirer's "not found", which proves nothing about the payment (the old account may hold a charge) nor about a refund (never failed by it: section 8.5, `refund.poll_status`): for `CAPTURE`, `VOID` and `FETCH_STATUS`, `callForPayment` turns such an answer - and a void `SUCCESS` with `raw.orderUnknown: true`, which rests on it - into `FAILED`, `GATEWAY_UNAVAILABLE`, `retryable: true`, `gatewayStatus: null`, `raw: { accountChanged: true }`. The payment keeps its status (cancel and capture answer `502 GATEWAY_ERROR`, a poll or sweep decides nothing) until the recorded account is back or staff close it. Saving the acquirer list refuses such a change while the account is in use (section 13.2).
- **Hosted checkout** - the page shows the merchant's own public key id; the completion verifies the signature with the merchant's key secret and reads the payment back with the merchant's keys. No usable credentials -> `503 GATEWAY_NOT_CONFIGURED` page / completion; the payment stays `PENDING`.

### 8.8 Hosted checkout methods and the paid method (`payment/checkoutMethods.js`)

Decision of 2026-12-18: the merchant's payment methods (section 13.2) and the gateway's services (section 13.6) are STORED ONLY for payment creation and routing; they narrow the hosted checkout, and the method actually paid is recorded.

- **Allowed methods** - `allowedCheckoutMethods(payment, client)` -> `AllowedCheckoutMethods { methods, banks, wallets }` (section 9.1) = `getMerchantPaymentMethods(merchantId)` x `resolveGatewayServices(payment.gatewayCode)` x the payment's declared `method`. A method is in `methods` when it is enabled for the merchant AND on the gateway (services `enabled`: in `supportedMethods` with a fee, section 13.6) AND equal to the declared method; netbanking / wallet also need at least one bank / wallet that the gateway has `selected` and `active` and the merchant allows (`'all'` or listed). Order: card, upi, netbanking, wallet. Read fresh on every page load (no cache). The declared `bankCode` / `walletProvider` (free text) do not narrow it.
- **Acquirer codes** - each allowed bank / wallet row is `{ code, name, acquirerCode }` where `acquirerCode` = the services row's `acquirerCode`, else `client.defaultAcquirerCode(kind, code)` (section 9.1), else the master code. DEVIATION from section 13.6's "acquirerCode || master code": the client default sits in between, so the seeded generic codes (`ICICI`, `AXIS` ...) reach Razorpay as Razorpay's codes (`ICIC`, `UTIB` ...) without an admin typing them in; an explicit `acquirerCode` always wins. `GET .../services` still shows the stored `acquirerCode` (`''` when none).
- **The page** - `GET /checkout/:paymentId` merges `client.checkoutMethodConfig(allowed)` into the options it gives the acquirer's script; the payment's own options (key, order, amount, prefill, retry ...) are written after it and cannot be replaced. Razorpay: `{ config: { display: { blocks: { payflow: { name: 'Pay with', instruments } }, sequence: ['block.payflow'], preferences: { show_default_blocks: false } } } }` with `{ method: 'card' }`, `{ method: 'upi' }`, `{ method: 'netbanking', banks: [<upper-case codes>] }`, `{ method: 'wallet', wallets: [<lower-case codes>] }`.
- **Nothing allowed** - an empty `methods` (or a client whose hook answers `null`) opens the page WITHOUT a restriction. An empty `methods` writes a warning log line and one payment event `CHECKOUT_METHODS_UNRESTRICTED` per payment (`data: { declaredMethod }`). An error while resolving also opens the page unrestricted (warning log only). The payment is never blocked by this.
- **Paid method** - acquirer answers carry `paidMethod` (`ReportedPaidMethod`, section 9.1: PayFlow keys, the acquirer's bank / wallet codes): Razorpay reads it from the payment entity (`method`, `bank`, `wallet`, `card.network`, `card.type`) of the checkout read-back (`GET /payments/:id?expand[]=card`) and status reads (`GET /orders/:id/payments`: no card details). `gatewayEvents.applyPaymentEvent` (every `payment.*` answer: checkout completion, poll, sync, sweeps) prepares it with `preparePaidMethod` (the code table is the client CLASS's static `defaultAcquirerCode`, read through `GatewayFactory.clientClass(code)` - no client instance for a merchant's payment): bank / wallet codes are mapped back to master codes through the gateway's services rows (same acquirer-code rule, case-insensitive; no match -> the acquirer's code upper-cased); an answer for the same method is MERGED into the stored value (a later answer that knows less never blanks a field); an unchanged value writes nothing. It is recorded ONLY for a paid payment: with a transition to `AUTHORIZED` / `CAPTURED` (so that transition's merchant webhook carries it), or, when the answer changes no status (already final, kept by the status mapping), on its own (`paymentDBO.setPaidMethod`, no `version` bump) only if the payment is `AUTHORIZED` / `CAPTURED` AND the answer reports a successful attempt (`payment.authorized` / `payment.captured`). So a payment that fails or is cancelled before it is authorized keeps `paidMethod: null` (nothing was paid; no mismatch is recorded for its attempts; one voided after authorization keeps the method it was authorized with), a late `payment.failed` of an earlier attempt of the same order never replaces the method that paid, and a late charge on a `FAILED` / `CANCELLED` payment (being reversed) is not recorded as paid. Known limit: two successful attempts on one order (a double payment) are told apart by method only - the later successful answer wins, because the acquirer's attempt id is not stored. Storing it never changes or blocks the outcome; a failure to prepare / store it is logged and skipped.
- **Mismatch** - reasons `METHOD_DIFFERS` (the paid `method` is not the declared one) and `OUTSIDE_ALLOWED` (the method, the bank or the wallet is not in the allowed set computed at that moment; not checked when the allowed set is empty, i.e. the page was unrestricted). Either -> payment event `PAID_METHOD_MISMATCH` (`data: { declaredMethod, paidMethod, reasons, allowedMethods }`, once per payment, reasons and paid method) and activity `payment.paid_method_mismatch` (resource `Payment`, metadata `{ gatewayCode, declaredMethod, paidMethod, reasons, allowedMethods }`), in the same transaction as the paid method. The outcome is kept.
- **Exposed** - `paidMethod` is a field of the Payment resource: `/api/v1/payments`, `/core/payments` and every merchant webhook payload (`data.payment`).

### 8.9 Risk controls at payment creation (`payment/riskControls.js`, `merchant/riskSettings.js`)

Decision of 2026-12-19 (reference panel's Velocity & Monitoring tab): the merchant's monitoring rules and velocity limits (`MerchantRiskSettings`, saved by the endpoints of section 13.2) are ENFORCED in `createPayment`, for both creation paths (`POST /api/v1/payments`, `POST /core/payments`), after the amount range check (`422 AMOUNT_OUT_OF_RANGE`) and before routing. Read fresh for every payment (no cache).

- **Order** - monitoring rules first, in this order, the first broken rule wins: `IP_NOT_WHITELISTED`, `CURRENCY_NOT_ALLOWED`, `EMAIL_BLOCKED`, `DOMAIN_BLOCKED`, `PHONE_BLOCKED`, `VPA_BLOCKED`; then, when no rule refused and the limits apply, the per-transaction limit, then the period limits smallest first (daily, weekly, monthly, quarterly, halfYearly, yearly).
- **IP whitelist** - only when at least one entry is `active`, and only for merchant API calls (`ctx.actor.type === 'api_key'`); panel payments (`POST /core/payments`) skip it but not the other rules. The caller's address is `req.ip` (`X-Forwarded-For` is honoured only from the proxies of `TRUST_PROXY`, default a local one; section 3); an IPv4-mapped IPv6 address (`::ffff:a.b.c.d`) is its IPv4 address; any other IPv6 address matches no entry (refused). An entry matches its single address, or `value..rangeEnd` inclusive.
- **Matching** (`src/shared/utils/riskMatch.js`, the same normalisation as the PUT): `customer.email` trimmed, lower case, equal to a blocked email; its domain (after the last `@`) equal to or a subdomain of a blocked domain (`a.b.spam.com` matches `spam.com`; `notspam.com` does not); `customer.phone` reduced to its digits (ignored when it is not a 7-15 digit phone) equal to a blocked phone, or both have 10+ digits and the same last 10 digits; `methodDetails.upiVpa` trimmed, lower case, equal to a blocked UPI ID (a UPI ID the customer types on the acquirer's checkout page is never seen and cannot be checked); `allowedCurrencies` not empty and the payment's currency not in it.
- **Velocity limits apply** when `velocityLimits.active` and the payment's currency equals `velocityLimits.currency` (the merchant's `defaultCurrency` at the last save). Payments in other currencies are neither checked nor counted. Off = nothing is checked or recorded.
- **Per transaction** - by `payment.method` (`card` covers debit and credit: the card type is known only after payment): `limit > 0` and `amount > limit` -> refused. Exactly the limit passes.
- **Periods** - `used` = sum of `amount` of the merchant's payments in that currency with status in `VelocityCountedStatuses` (`CREATED`, `PENDING`, `AUTHORIZED`, `CAPTURED`, `PARTIALLY_REFUNDED`, `REFUNDED`: refunds do not reduce it; `FAILED` and `CANCELLED` do not count) whose `createdAt` lies in the window containing now. Windows in Asia/Kolkata (fixed UTC+05:30): calendar day, ISO week (Monday 00:00), calendar month, quarter (Jan / Apr / Jul / Oct), half-year (Jan-Jun / Jul-Dec), calendar year; start inclusive, end exclusive (`src/shared/utils/periodWindows.js`). One aggregation over the widest window (index `{ merchantId, currency, createdAt }`). `limit > 0` and `used + amount > limit` -> refused.
- **Concurrency** - while the limits apply, the check and the insert of the payment (and, for a refused payment, its move to `FAILED`) run under `lockKey.merchantVelocity(merchantId)` (`ttlMs: config.payments.lockTtlMs`, `waitMs: config.payments.lockWaitMs`); the routing and gateway calls run after it is released. Two parallel payments can therefore never both pass a limit: the second one counts the first (already `CREATED`). A lock still busy after `waitMs` -> `409 RESOURCE_LOCKED`, nothing stored. Without applicable limits no lock is taken.
- **Refusal** - the payment is stored, then moved `CREATED -> FAILED` by the state machine (`failedAt`, webhook `payment.failed`), `attemptCount: 0`, `gatewayCode: null`, `routing: null`, no `PaymentAttempt`, no routing outcome reported. Events: `PAYMENT_CREATED`, then `RISK_RULE_BLOCKED` / `VELOCITY_LIMIT_EXCEEDED` (`data` = `failure.details`), then `PAYMENT_FAILED` (`data: { errorCode, retryable: false }`). `failure`:
  - `{ code: 'RISK_RULE_BLOCKED', message, gatewayCode: null, retryable: false, details: { rule } }` (`rule`: `RiskRule`)
  - `{ code: 'VELOCITY_LIMIT_EXCEEDED', message, gatewayCode: null, retryable: false, details }` with `details` = `{ scope: 'PER_TRANSACTION', method, limit, amount }` or `{ scope: 'PERIOD', period, limit, used, amount, windowStart, windowEnd }` (minor units; `used` = the window total before this payment).
  The response is `201` with the `FAILED` payment (message `Payment failed`), exactly as a routing rejection. The messages never repeat the customer's email, phone, UPI ID or IP.
- **Threshold reached** (a warning, never a refusal; only for a payment that is not refused): per transaction `threshold > 0` and `amount >= threshold`; per period `threshold > 0`, `used < threshold` and `used + amount >= threshold` (the payment that takes the total to the threshold or above; later payments in the same window do not repeat it). All thresholds a payment reaches go into ONE payment event `VELOCITY_THRESHOLD_REACHED` (`data: { thresholds: [{ scope: 'PER_TRANSACTION', method, threshold, amount } | { scope: 'PERIOD', period, threshold, used, amount }] }`) and ONE activity entry `payment.velocity_threshold_reached` (resource `Payment`, actor = the caller, metadata `{ amount, currency, method, thresholds }`), written in the insert transaction; the payment then goes on to routing.
- **Not enforced** (removed from the panel, decision of 2026-12-19): Card scheme blocking, terminal refund blocking, BIN range / card number / issuer country / user country lists (PayFlow never sees the card number before payment and has no country data).

### 8.10 Closing a stuck payment by hand (`payment/service.js` `changePaymentStatus`)

`POST /core/payments/:paymentId/status` (staff only) `{ status: 'FAILED' | 'CANCELLED', note, notifyMerchant = true }`. The panel's "Update Status". It is NOT a free status change: the state machine and the ledger stay authoritative.

- **From** `PENDING`, or `CREATED` older than `config.payments.stuckAfterMs` (a younger `CREATED` payment may still be routing: `409 INVALID_PAYMENT_STATE`, "still being created"). Any other status -> `409 INVALID_PAYMENT_STATE`. Captures and voids keep their own endpoints.
- **Under** `lockKey.payment(id)`, one `stateMachine.transition`: `FAILED` sets `failure: { code: 'MANUALLY_CLOSED', message: note, gatewayCode, retryable: false }` and `failedAt`; `CANCELLED` sets `cancelledAt`. The timeline entry is `PAYMENT_FAILED` / `PAYMENT_CANCELLED` with `message` "Payment closed by hand as <status>: <note>", `data: { manual: true, note, notifyMerchant, previousStatus }` and the user as actor. An unresolved `PENDING` attempt is resolved `FAILED` in the same transaction.
- **No gateway call, no money.** A charge the acquirer reports later (callback, sync, poll) on the closed payment is reversed by `payment.reverse_late_charge` (section 8.5), as for every `FAILED` / `CANCELLED` payment; the panel asks the user to sync with the acquirer first.
- **Webhook** `payment.failed` / `payment.cancelled` only when `notifyMerchant` (default `true`).
- Activity `payment.status_changed` (resource `Payment`, metadata `{ fromStatus, toStatus, note, notifyMerchant }`).

### 8.11 Chargebacks (`modules/chargeback`)

Case tracking of a dispute against a captured payment (decision of 2026-12-20): nothing is posted to the ledger, the payment's status and version do not change and no merchant webhook is sent. Acquirer dispute callbacks are still ignored (they are not turned into chargebacks).

- **One per payment** (`chargebacks.paymentId` unique): a second -> `409 CHARGEBACK_EXISTS`.
- **Raise** (staff): the payment must be `CAPTURED` or `PARTIALLY_REFUNDED` (else `409 INVALID_PAYMENT_STATE`); `amount` defaults to `amountCaptured - amountRefunded` and must lie in `1..that` (`422 CHARGEBACK_AMOUNT_EXCEEDS_AVAILABLE`). Status `OPEN`. Timeline `CHARGEBACK_OPENED` (`data: { chargebackId, amount, reason }`), activity `chargeback.created`.
- **Resolve** (staff): `OPEN -> WON | LOST` with a `resolutionNote`, guarded by `status: OPEN` + `version` (`409 CHARGEBACK_RESOLVED` once resolved, `409 CONCURRENT_MODIFICATION` on a race). Timeline `CHARGEBACK_RESOLVED` (`data: { chargebackId, outcome, resolutionNote }`), activity `chargeback.resolved`.
- **Read**: every role; merchant users only for their own payments.

---

## 9. Cross-module interfaces

These are the only functions one module may call in another. They are implemented; a change **must keep names, parameters and return shapes exactly**. The JSDoc below is copied from the code and is the contract. All service functions return a ServiceResult; callers use `unwrap(...)`.

| Function | File | Implemented by | Called by |
|---|---|---|---|
| `IGatewayClient` methods via `GatewayFactory.getClient(code)` | `src/modules/payment/gateways/` | ENG-B | ENG-C (payment, refund), ENG-D (`verifyCallback`, `parseCallback`), ENG-B (health check job) |
| `routingService.rankGateways(input, ctx)` | `src/modules/routing/service.js` | ENG-B | ENG-C |
| `routingService.reportOutcome(report)` | `src/modules/routing/service.js` | ENG-B | ENG-C |
| `paymentService.applyGatewayEvent(event, ctx)` | `src/modules/payment/service.js` | ENG-C | ENG-D |
| `refundService.applyGatewayEvent(event, ctx)` | `src/modules/refund/service.js` | ENG-C | ENG-D |
| `webhookService.dispatchEvent(input, { session })` | `src/modules/webhook/service.js` | ENG-D | ENG-C |
| `webhookService.receiveGatewayCallback(gatewayCode, rawBody, signatureHeader, ctx, meta)` | `src/modules/webhook/service.js` | ENG-D | ENG-D (HTTP routes), the test fixture's callback job |
| `ledgerService.postCapture / postRefund / postSettlement / getMerchantBalance` | `src/modules/ledger/service.js` | ENG-E | ENG-C (capture, refund), ENG-E (settlement, dashboard) |

Until a dependency is implemented, develop against it with `jest.spyOn(otherService, 'fn').mockResolvedValue(ok({...}))` and, for gateways, `installFakeGateways()` (section 16).

### 9.1 Gateway client (`IGatewayClient`, `GatewayResult`, `GatewayFactory`)

```js
const { GatewayFactory } = require('../payment/gateways/GatewayFactory.js');

const client = GatewayFactory.getClient(gatewayCode);     // throws 404 GATEWAY_NOT_FOUND for an unregistered code
const result = await client.authorize(ctx.requestId, { ... });
```

`GatewayFactory` statics: `register(code, client)` (throws when the client leaves a required method unimplemented: docs/ACQUIRERS.md section 3), `getClient(code)` (the registered, platform-level instance), `has(code)`, `isConfigured(code)` (registered and either `usesMerchantCredentials` or `client.isConfigured()`; always false for a `credentialsOnly` client, section 13.6), `listCodes()`, `listConfiguredCodes()`, `listClients()`, `unregister(code)`, `clear()` (codes are case-insensitive). Merchant-scoped calls never use `getClient` directly: `callGateway(code, operation, reqId, invoke, { merchantId, resolved?, timeoutMs? })` (`modules/payment/gatewayCall.js`) runs `invoke` on the merchant's own client (`resolveMerchantClient`, section 8.7; no usable credentials -> `FAILED GATEWAY_UNAVAILABLE` with `raw.merchantCredentials: 'UNAVAILABLE'`, nothing sent; a credential-store error -> the same with reason `STORE_ERROR`), cuts a call off after `client.operationTimeoutMs` (default `config.gateways.timeoutMs` + 2 s) and answers `TIMEOUT`. A client that throws or gives no usable answer: `TIMEOUT` for `AUTHORIZE`, a retryable `FAILED GATEWAY_ERROR` for any other operation. Clients build every result with `buildGatewayResult(fields)` from `gateways/gatewayResult.js`, which fills defaults and enforces the invariants (`retryable` false for `SUCCESS` / `PENDING`, true for `TIMEOUT`; `error` set for `FAILED` / `TIMEOUT`).

`src/modules/payment/gateways/IGatewayClient.js` (current file; how to implement it: docs/ACQUIRERS.md):

```js
/**
 * @typedef {object} SimulateHint
 * Per-request instruction understood ONLY by the test suite's simulated gateways
 * (tests/fixtures/simulatedGateway; stored only when config.simulator.allowHints is true).
 * Real acquirers ignore it.
 * @property {'SUCCESS'|'FAILED'|'PENDING'|'TIMEOUT'} [outcome] forced outcome on every gateway
 * @property {Record<string, 'SUCCESS'|'FAILED'|'PENDING'|'TIMEOUT'>} [gateways] forced outcome per
 *           gateway code; wins over `outcome` (e.g. { sim_bravo: 'TIMEOUT', sim_alpha: 'SUCCESS' })
 * @property {string} [errorCode] GatewayErrorCode of a forced FAILED (default CARD_DECLINED)
 * @property {'SUCCESS'|'FAILED'} [pendingResolution] how a forced PENDING resolves later (default SUCCESS)
 * @property {number} [pendingResolveMs] delay before a PENDING resolves (default: gateway setting)
 * @property {boolean} [timeoutCompletes] a forced TIMEOUT was actually processed by the gateway
 *           ("late success" that must be found and voided; default false)
 */

/**
 * @typedef {object} GatewayError
 * @property {string} code     GatewayErrorCode
 * @property {string} message  human readable
 */

/**
 * @typedef {object} GatewayResult
 * The normalized result of EVERY gateway call. Clients never throw for gateway-level failures:
 * they return outcome FAILED or TIMEOUT.
 * @property {'SUCCESS'|'FAILED'|'PENDING'|'TIMEOUT'} outcome GatewayOutcome
 * @property {'AUTHORIZE'|'CAPTURE'|'VOID'|'REFUND'|'FETCH_STATUS'|'FETCH_REFUND_STATUS'} operation
 * @property {string} gatewayCode
 * @property {boolean} retryable        true when another gateway may succeed (drives fallback);
 *                                      always false for SUCCESS and PENDING, always true for TIMEOUT
 * @property {string|null} gatewayRef   the gateway's payment id; null when the gateway never
 *                                      registered the payment (retryable failures, timeouts)
 * @property {string|null} gatewayRefundRef the gateway's refund id (refund operations)
 * @property {string|null} gatewayStatus    GatewayTxnStatus on the gateway's side after the call
 * @property {string|null} acquirerCode     the acquirer's own raw status / error code behind this
 *                                      answer (one of the client's `acquirerStatusCodes`, or a code
 *                                      the client does not know yet); null when the acquirer gave
 *                                      no answer (timeout, unreachable, PayFlow-side result). The
 *                                      payment flow looks it up in the gateway's status mapping.
 * @property {string|null} acquirerMessage  the acquirer's own text about the answer (e.g. a
 *                                      decline description); kept as the supplier message
 * @property {number|null} amount       minor units the call was about
 * @property {number|null} fee          gateway fee in minor units; set whenever gatewayStatus is CAPTURED
 * @property {GatewayError|null} error  set for FAILED and TIMEOUT
 * @property {number} latencyMs         time the gateway took
 * @property {NextAction|null} nextAction what the customer must do to finish a PENDING payment
 *                                      (e.g. pay on the hosted checkout page); null otherwise
 * @property {ReportedPaidMethod|null} paidMethod the method the customer paid with, when the
 *                                      acquirer's answer names it (null otherwise)
 * @property {object} raw               gateway-native response body (opaque outside the client)
 */

/**
 * @typedef {object} ReportedPaidMethod
 * The method a customer actually paid with, as the acquirer reported it, in PayFlow's keys but the
 * ACQUIRER'S codes (the payment flow maps bank / wallet codes back to master codes through the
 * gateway's services; docs/CONTRACT.md 8.8). Unknown parts are null.
 * @property {string|null} method          PaymentMethod (card | upi | netbanking | wallet); null when
 *                                         PayFlow has no name for the acquirer's method
 * @property {string|null} acquirerMethod  the acquirer's own method name (e.g. 'emi', 'paylater')
 * @property {string|null} bankCode        the acquirer's bank code (netbanking)
 * @property {string|null} walletCode      the acquirer's wallet code
 * @property {string|null} cardNetwork     upper-case network: VISA | MASTERCARD | RUPAY | AMEX | DINERS
 *                                         | MAESTRO | JCB | other upper-cased names
 * @property {string|null} cardType        CREDIT | DEBIT | PREPAID
 */

/**
 * @typedef {object} AllowedCheckoutRow
 * @property {string} code         payment-method master code (e.g. 'ICICI')
 * @property {string} name         master name
 * @property {string} acquirerCode the gateway's code for it: the services row's acquirerCode, else
 *                                 the client's defaultAcquirerCode(), else the master code
 */

/**
 * @typedef {object} AllowedCheckoutMethods
 * What the hosted checkout may offer for one payment (docs/CONTRACT.md 8.8): the merchant's payment
 * methods x the gateway's services (enabled, selected and active rows) x the payment's declared
 * method. Never empty when passed to checkoutMethodConfig (an empty result is not restricted).
 * @property {string[]} methods    PaymentMethod values, in the order card, upi, netbanking, wallet
 * @property {AllowedCheckoutRow[]} banks    netbanking banks (empty unless methods has netbanking)
 * @property {AllowedCheckoutRow[]} wallets  wallets (empty unless methods has wallet)
 */

/**
 * @typedef {object} NextAction
 * @property {'hosted_checkout'|'redirect'} type hosted_checkout = the customer pays on PayFlow's
 *           hosted checkout page (GET /checkout/:paymentId); the payment service turns it into
 *           `{ type: 'redirect', url, expiresAt }` with a short-lived signed link. redirect = the
 *           customer pays on the acquirer's own page and comes back to AuthorizeRequest.returnUrl.
 *           Any other type (or a redirect without a url) is refused: the attempt is reversed and
 *           the payment fails
 * @property {string} [url]   redirect only: where to send the customer
 */

/**
 * @typedef {object} CheckoutPageRequest
 * @property {object} payment      lean payment (PENDING)
 * @property {string|null} merchantName shown to the customer
 * @property {object} restriction  answer of checkoutMethodConfig() ({} = not restricted)
 */

/**
 * @typedef {object} CheckoutPage
 * What the hosted checkout page needs to show the acquirer's own payment form. Public values only.
 * @property {boolean} testMode    shows the "no real money moves" badge
 * @property {object} data         passed to the acquirer's partial as `acquirer`
 * @property {{ script?: string[], style?: string[], img?: string[], font?: string[], frame?: string[],
 *             connect?: string[], form?: string[] }} csp origins the page may use, per directive;
 *             everything else stays blocked
 */

/**
 * @typedef {object} CheckoutCompletion
 * The answer of verifyCheckoutCompletion():
 *   { ok: true, event }                    proven: a payment.authorized / payment.captured event with
 *                                          `amount` AND `currency` as the acquirer reports them
 *   { ok: false, rejected: { code, message, details } }  not proven (400 page, nothing changes); code
 *                                          CHECKOUT_SIGNATURE_INVALID or CHECKOUT_MISMATCH, message
 *                                          is shown to the customer, details are only logged
 *   { ok: false, unreadable: { code, message } }  genuine, but the acquirer cannot be read right now:
 *                                          the page says so and the status poll finishes the payment
 * @property {boolean} ok
 * @property {NormalizedGatewayEvent} [event]
 * @property {{ code: string, message: string, details?: object }} [rejected]
 * @property {{ code: string, message: string }} [unreadable]
 */

/**
 * @typedef {object} GatewayConfigurationStatus
 * @property {boolean} configured  false = the client cannot make calls (no / refused credentials)
 * @property {string} status       'configured' | 'not configured' | 'refused: ...'
 * @property {string|null} [mode]  e.g. 'test'
 * @property {string|null} [reason] why it is not configured (never contains a secret)
 */

/**
 * @typedef {object} CredentialField
 * One credential a merchant's account needs for this acquirer. The staff panel builds its form from
 * these; public values are stored and shown in plain text, secret ones are encrypted and only
 * their last 4 characters are ever shown.
 * @property {string} key        field name, e.g. 'keyId'
 * @property {string} label      shown in the panel, e.g. 'Key ID'
 * @property {boolean} secret    true = encrypted at rest, never returned by any API
 * @property {boolean} required
 * @property {string} [pattern]  regular expression source the value must match
 * @property {string} [help]     one line of guidance shown under the input
 */

/**
 * @typedef {object} CredentialIssue
 * A value of a merchant's credentials the acquirer refuses before any call (answered
 * 400 VALIDATION_ERROR by the merchant acquirers API). The message never contains a secret.
 * @property {string} path     the field key, e.g. 'keyId'
 * @property {string} message
 */

/**
 * @typedef {{ ok: true } | { ok: false, reason: 'REJECTED'|'UNREACHABLE', message: string }} CredentialVerification
 * The answer of verifyCredentials(). REJECTED = the acquirer refused the keys (Razorpay: 401 / 403);
 * UNREACHABLE = no usable answer (network error, timeout, 5xx, 429). `message` never contains a secret.
 */

/**
 * @typedef {object} CallbackMeta
 * Values of the inbound callback's HTTP headers the client declared in `callbackHeaders`.
 * @property {string|null} [eventId] the acquirer's event id header (Razorpay: X-Razorpay-Event-Id)
 * @property {Record<string, string|null>} [headers] the headers declared in `callbackHeaders.extra`,
 *           by lowercase name (null = not sent)
 */

/**
 * @typedef {object} TransactionSyncSummary
 * @property {number} payments  payment records refreshed in gateway_transactions
 * @property {number} refunds   refund records refreshed
 * @property {number} requests  API calls made
 */

/**
 * @typedef {object} AuthorizeRequest
 * @property {string} paymentId
 * @property {string} attemptId   idempotency handle: the same attemptId never charges twice
 * @property {string} merchantId
 * @property {number} amount      minor units
 * @property {string} currency
 * @property {string} method      PaymentMethod
 * @property {object} [methodDetails] { cardNetwork, cardLast4, upiVpa, bankCode, walletProvider }
 * @property {boolean} capture    true = authorize and capture in one call (captureMode auto)
 * @property {string} [returnUrl] where the acquirer's own page sends the customer back: PayFlow's
 *           signed return route (GET or POST /checkout/:paymentId/return), never the merchant's URL
 * @property {{ name?: string, email?: string, phone?: string }} [customer] personal data: never log it
 * @property {string|null} [description]
 * @property {string|null} [orderId] the merchant's own order reference
 * @property {SimulateHint|null} [simulate]
 */

/**
 * @typedef {object} CaptureRequest
 * @property {string} paymentId
 * @property {string} merchantId
 * @property {string} gatewayRef
 * @property {number} amount      minor units, <= authorized amount
 * @property {string} currency
 * @property {SimulateHint|null} [simulate]
 */

/**
 * @typedef {object} VoidRequest
 * @property {string} paymentId
 * @property {string} merchantId
 * @property {string} gatewayRef
 * @property {string} currency
 * @property {SimulateHint|null} [simulate]
 */

/**
 * @typedef {object} RefundRequest
 * @property {string} paymentId
 * @property {string} refundId    idempotency handle: the same refundId never refunds twice
 * @property {string} merchantId
 * @property {string} gatewayRef  the payment being refunded
 * @property {number} amount      minor units
 * @property {string} currency
 * @property {string|null} [reason]
 * @property {SimulateHint|null} [simulate]
 */

/**
 * @typedef {object} AcquirerStatusCode
 * One raw code an acquirer reports (a payment / refund status or an error code).
 * @property {string} code         exactly as the acquirer sends it
 * @property {string} description  what it means
 */

/**
 * @typedef {object} FetchStatusRequest  the first identifier that is present is used
 * @property {string} [gatewayRef]
 * @property {string} [attemptId]
 * @property {string} [paymentId]
 */

/**
 * @typedef {object} FetchRefundStatusRequest  the first identifier that is present is used
 * @property {string} [gatewayRefundRef]
 * @property {string} [refundId]
 * @property {string} [gatewayRef]  the refunded payment (lets a client look the refund up by refundId)
 * @property {string} [paymentId]
 */

/**
 * @typedef {object} GatewayHealth
 * @property {boolean} healthy
 * @property {number} latencyMs
 * @property {string|null} error
 */

/**
 * @typedef {object} NormalizedGatewayEvent
 * A gateway callback after the client parsed its native body.
 * @property {string} gatewayCode
 * @property {string} eventId        the gateway's event id; stable across redeliveries (dedupe key)
 * @property {string} type           GatewayCallbackTypes value
 * @property {string} gatewayRef
 * @property {string|null} gatewayRefundRef
 * @property {string|null} paymentId PayFlow payment id echoed by the gateway
 * @property {string|null} refundId  PayFlow refund id echoed by the gateway
 * @property {number} amount         minor units
 * @property {string} [currency]     required on the event of a checkout completion
 * @property {number|null} fee       gateway fee, for payment.captured
 * @property {GatewayError|null} error for *.failed
 * @property {string|null} [acquirerCode]    the acquirer's raw status / error code (see GatewayResult)
 * @property {string|null} [acquirerMessage] the acquirer's own text about it
 * @property {ReportedPaidMethod|null} [paidMethod] the method the customer paid with (payment.* events)
 * @property {string} occurredAt     ISO-8601
 * @property {object} raw            parsed native body
 */

/**
 * Contract every acquirer client implements (how to onboard one: docs/ACQUIRERS.md). One class
 * per acquirer in `gateways/<code>/index.js`, registered in RegisterGateways.js and resolved at
 * runtime with `GatewayFactory.getClient(gatewayCode)`. The worked example is the Razorpay client
 * (`gateways/razorpay/`).
 *
 * Rules for implementations:
 *  - never throw for gateway-level failures: return a GatewayResult with outcome FAILED / TIMEOUT
 *    built with buildGatewayResult(); `retryable` true only when ANOTHER gateway may succeed
 *    (outage, rate limit, technical error) - a decline is never retryable
 *  - an unknown outcome (timeout after the request was sent) is TIMEOUT, never FAILED: the
 *    payment jobs then ask `fetchStatus` and never charge twice
 *  - authorize is idempotent on attemptId, refund on refundId
 *  - write what the acquirer reports into `gateway_transactions` (gatewayTransactionDBO) - the
 *    external side settlements are generated from
 *  - log every call with extraLogger(reqId, ...) (GATEWAY_REQUEST / GATEWAY_RESPONSE); never log
 *    credentials
 *
 * The methods below the abstract ones have working defaults; override what the acquirer needs.
 */
class IGatewayClient {
	constructor() {
		if (this.constructor === IGatewayClient) {
			throw new Error("Abstract classes can't be instantiated.");
		}
	}

	/** @returns {string} gateway code this client serves, e.g. 'razorpay' */
	get code() {
		throw new Error('Getter "code" must be implemented.');
	}

	/**
	 * Authorizes (and, with `request.capture`, captures) a payment.
	 * @param {string} reqId request id for logging
	 * @param {AuthorizeRequest} request
	 * @returns {Promise<GatewayResult>}
	 */
	async authorize(reqId, request) {
		throw new Error('Method "authorize()" must be implemented.');
	}

	/**
	 * Captures a previously authorized payment.
	 * @param {string} reqId
	 * @param {CaptureRequest} request
	 * @returns {Promise<GatewayResult>}
	 */
	async capture(reqId, request) {
		throw new Error('Method "capture()" must be implemented.');
	}

	/**
	 * Voids an authorization (or abandons a pending payment). Nothing is captured afterwards.
	 * @param {string} reqId
	 * @param {VoidRequest} request
	 * @returns {Promise<GatewayResult>}
	 */
	async voidPayment(reqId, request) {
		throw new Error('Method "voidPayment()" must be implemented.');
	}

	/**
	 * Refunds (part of) a captured payment.
	 * @param {string} reqId
	 * @param {RefundRequest} request
	 * @returns {Promise<GatewayResult>}
	 */
	async refund(reqId, request) {
		throw new Error('Method "refund()" must be implemented.');
	}

	/**
	 * Asks the gateway for the current state of a payment (pending resolution, timeout resolution).
	 * @param {string} reqId
	 * @param {FetchStatusRequest} request
	 * @returns {Promise<GatewayResult>}
	 */
	async fetchStatus(reqId, request) {
		throw new Error('Method "fetchStatus()" must be implemented.');
	}

	/**
	 * Asks the gateway for the current state of a refund.
	 * @param {string} reqId
	 * @param {FetchRefundStatusRequest} request
	 * @returns {Promise<GatewayResult>}
	 */
	async fetchRefundStatus(reqId, request) {
		throw new Error('Method "fetchRefundStatus()" must be implemented.');
	}

	/**
	 * Cheap liveness probe used by the health-check job.
	 * @param {string} reqId
	 * @returns {Promise<GatewayHealth>}
	 */
	async healthCheck(reqId) {
		throw new Error('Method "healthCheck()" must be implemented.');
	}

	/**
	 * Proves that a merchant's credentials authenticate, with one cheap authenticated READ call
	 * made with THOSE credentials (not the client's own). Called by the merchant acquirers API
	 * before anything is saved. Never throws for acquirer-level problems.
	 * @param {string} reqId request id for logging
	 * @param {Record<string, string>} credentials the configured values (public and secret)
	 * @returns {Promise<CredentialVerification>}
	 */
	async verifyCredentials(reqId, credentials) {
		throw new Error('Method "verifyCredentials()" must be implemented.');
	}

	/**
	 * Verifies the signature of an inbound callback.
	 * @param {string} rawBody exact bytes received
	 * @param {string|undefined|null} signatureHeader value of the `callbackHeaders.signature` header
	 * @param {CallbackMeta} [meta] the other header values declared in `callbackHeaders`
	 * @returns {boolean}
	 */
	verifyCallback(rawBody, signatureHeader, meta) {
		throw new Error('Method "verifyCallback()" must be implemented.');
	}

	/**
	 * Parses the gateway-native callback body into the normalized event. An event the client does
	 * not support keeps a `type` outside GatewayCallbackTypes (e.g. 'payment.dispute.created'):
	 * it is stored and answered IGNORED, so the acquirer does not redeliver it.
	 * @param {string} rawBody
	 * @param {CallbackMeta} [meta] header values declared in `callbackHeaders`
	 * @returns {NormalizedGatewayEvent}
	 * @throws {Error} when the body cannot be parsed
	 */
	parseCallback(rawBody, meta) {
		throw new Error('Method "parseCallback()" must be implemented.');
	}

	/* ------------------------------------------------- optional, with defaults */

	/** Validate the storage policy of manually configured fields before they are saved. */
	static checkCredentialFields(fields) {
		return null;
	}

	/** Base URLs a merchant may pick in a configured `apiBaseUrl` field. Default: none. */
	static get approvedBaseUrls() {
		return [];
	}

	/** Keys of credential fields that are always secret, whatever their stored definition says. */
	static get secretCredentialFields() {
		return [];
	}

	/** The public values that say WHICH account this is (section 8.7). Default: every one. */
	static accountIdentity(publicValues) {
		return publicValues;
	}

	/**
	 * The raw status / error codes this acquirer reports, for the panel's gateway status mapping
	 * (GET /core/gateways/integrations): each acquirer code can be mapped onto a platform status
	 * code. Default: none.
	 * @returns {AcquirerStatusCode[]}
	 */
	static get acquirerStatusCodes() {
		return [];
	}

	/**
	 * The status mapping seeded for this acquirer at boot when its gateway has none yet
	 * (`ensureDefaultStatusMappings`): one `{ acquirerCode, statusCode }` per acquirer code, where
	 * statusCode is one of the default status codes (named after the payment / refund status they
	 * stand for). It must reproduce what the client's own outcomes already mean, so that nothing
	 * changes until an admin edits the mapping. Default: none.
	 * @returns {{ acquirerCode: string, statusCode: string }[]}
	 */
	static get defaultStatusMapping() {
		return [];
	}

	/**
	 * Acquirer rules on a merchant's credential values beyond each field's `required` / `pattern`
	 * (e.g. Razorpay refuses a live key id unless RAZORPAY_ALLOW_LIVE). Default: none.
	 * @param {Record<string, string>} values the values about to be saved
	 * @returns {CredentialIssue[]} empty when the values are acceptable
	 */
	static checkCredentials(values) {
		return [];
	}

	/**
	 * true when every merchant brings its own account:
	 * merchant-scoped calls then go through a client built for that merchant (`withCredentials`),
	 * and the registered instance itself is only the platform-level one (optional platform keys:
	 * health probe, legacy webhook route). Routing treats such a gateway as configured; whether a
	 * merchant can use it is decided by its acquirer entry (NO_MERCHANT_ACQUIRER).
	 * @returns {boolean}
	 */
	get usesMerchantCredentials() {
		return false;
	}

	/**
	 * true for the generic client of an acquirer created at runtime (POST /core/gateways,
	 * gateways/credentialsOnly; section 13.6): no integration, never configured, never routed,
	 * probed or synced. A client with a real integration keeps the default.
	 * @returns {boolean}
	 */
	get credentialsOnly() {
		return false;
	}

	/**
	 * A client that talks to the acquirer with ONE merchant's account. Called by the merchant client
	 * resolver (`gateways/merchantClients.js`, which caches the result per merchant and gateway and
	 * drops it when the merchant's acquirer entry changes) with the decrypted values of the
	 * merchant's acquirer entry. The returned instance must keep the secrets out of every
	 * enumerable property, log line and result. Default: the registered (shared) instance - right
	 * for a client without merchant credentials (nothing merchant specific to hold).
	 * Razorpay: a new RazorpayClient on the merchant's key id / key secret, with the
	 * registered instance's transport options.
	 * @param {Record<string, string>} credentials the configured values (public and secret)
	 * @param {{ merchantId: string, credentialId: string, fingerprint: string }} account which
	 *        account this is (non-secret; e.g. to tag gateway_transactions with the merchant)
	 * @returns {IGatewayClient}
	 */
	withCredentials(credentials, account) {
		return this;
	}

	/**
	 * Whether the client has what it needs to make calls (credentials). A client that is not
	 * configured is rejected by routing (GATEWAY_NOT_CONFIGURED) and reported by /health - unless
	 * it `usesMerchantCredentials`: then this is about the platform keys of the registered instance
	 * (or the merchant's keys of an instance built by `withCredentials`).
	 * @returns {boolean}
	 */
	isConfigured() {
		return true;
	}

	/** @returns {GatewayConfigurationStatus} shown by GET /health (never contains a secret) */
	configurationStatus() {
		return { configured: this.isConfigured(), status: this.isConfigured() ? 'configured' : 'not configured' };
	}

	/**
	 * HTTP headers of an inbound callback (lowercase names): `signature` is passed to
	 * verifyCallback, `eventId` (optional) as `meta.eventId`, and `extra` (optional; e.g. a signed
	 * timestamp or nonce) as `meta.headers`. verifyCallback and parseCallback both get `meta`.
	 * @returns {{ signature: string, eventId: string|null, extra?: string[] }}
	 */
	get callbackHeaders() {
		return { signature: 'x-gateway-signature', eventId: null };
	}

	/**
	 * true for acquirers whose redirect / hosted flows end in an AUTHORIZED payment that PayFlow
	 * must capture itself (Razorpay): when such a payment of a merchant in captureMode `auto`
	 * becomes AUTHORIZED through a callback or the checkout page, PayFlow captures it
	 * (job `payment.auto_capture`). false = the acquirer reports `payment.captured` on its own.
	 * @returns {boolean}
	 */
	get autoCaptureAfterAuthorization() {
		return false;
	}

	/**
	 * true when the acquirer can capture less than the authorized amount. false = it captures the
	 * full authorized amount only (Razorpay): the payment service refuses any other capture amount
	 * with 422 CAPTURE_AMOUNT_INVALID before the acquirer is called.
	 * @returns {boolean}
	 */
	get supportsPartialCapture() {
		return true;
	}

	/**
	 * true when the acquirer can still charge a payment PayFlow closed (FAILED / CANCELLED), e.g. an
	 * order that stays payable or a callback that got lost: PayFlow then asks fetchStatus every
	 * 5 minutes for 24 hours and reverses a charge it finds. false only when the acquirer guarantees
	 * that nothing is charged after voidPayment.
	 * @returns {boolean}
	 */
	get canChargeAfterClose() {
		return true;
	}

	/**
	 * Upper bound (ms) of one client operation, used by callGateway as its hard deadline. null =
	 * config.gateways.timeoutMs + grace. A client that makes several HTTP calls per operation
	 * declares its own.
	 * @returns {number|null}
	 */
	get operationTimeoutMs() {
		return null;
	}

	/**
	 * The acquirer's own code of a bank / wallet master whose services row has no acquirerCode
	 * (docs/CONTRACT.md 8.8): lets an acquirer ship its code table for the seeded masters instead of
	 * every admin typing it in. An explicit acquirerCode on the gateway's services always wins.
	 * Default: none (the master code is used as is). STATIC (class-level data): read for a payment
	 * through `GatewayFactory.clientClass(code)`, never through a client instance. A subclass
	 * overrides the static; the instance method only forwards to it.
	 * @param {'banks'|'wallets'} kind PaymentMethodKind
	 * @param {string} code master code, e.g. 'ICICI'
	 * @returns {string|null}
	 */
	static defaultAcquirerCode(kind, code) {
		return null;
	}

	/** Forwards to the class's static defaultAcquirerCode. */
	defaultAcquirerCode(kind, code) {
		return this.constructor.defaultAcquirerCode(kind, code);
	}

	/**
	 * Translates the methods the hosted checkout may offer for a payment into the acquirer's own
	 * checkout options (merged into what the checkout page passes to the acquirer's script). Called
	 * only with a non-empty AllowedCheckoutMethods. Default: null = the acquirer's page is opened
	 * without a restriction.
	 * Razorpay: Checkout `config.display` with one block of the allowed instruments and
	 * `preferences.show_default_blocks: false`.
	 * @param {AllowedCheckoutMethods} allowed
	 * @returns {object|null}
	 */
	checkoutMethodConfig(allowed) {
		return null;
	}
	/**
	 * Name of the acquirer's partial in views/checkout/acquirers/ when its customers pay on
	 * PayFlow's hosted page (`nextAction: hosted_checkout`). Such a client also implements
	 * hostedCheckoutPage() and verifyCheckoutCompletion(). Default: null = no hosted page. STATIC:
	 * read through `GatewayFactory.clientClass(code)`.
	 * @returns {string|null}
	 */
	static get checkoutView() {
		return null;
	}

	/**
	 * What the hosted page needs to show the acquirer's payment form for a PENDING payment.
	 * @param {CheckoutPageRequest} request
	 * @returns {CheckoutPage}
	 */
	hostedCheckoutPage(request) {
		throw new Error('Method "hostedCheckoutPage()" must be implemented.');
	}

	/**
	 * Decides whether what the browser posted after paying is true. The browser proves nothing by
	 * itself: check the acquirer's signature (or equivalent) FIRST, then read the payment back from
	 * the acquirer. Also called for an expired link, so never answer `ok` or `unreadable` without
	 * that proof. The checkout service compares amount and currency with the payment again.
	 * @param {string} reqId
	 * @param {{ payment: object, fields: Record<string, unknown> }} request lean payment and the
	 *        posted form fields
	 * @returns {Promise<CheckoutCompletion>}
	 */
	async verifyCheckoutCompletion(reqId, request) {
		throw new Error('Method "verifyCheckoutCompletion()" must be implemented.');
	}


	/**
	 * Called by the webhook module after a callback was verified and parsed, before it is applied:
	 * the place to write the acquirer's record into gateway_transactions. Must not throw for data
	 * it does not understand.
	 * @param {NormalizedGatewayEvent} event
	 * @returns {Promise<void>}
	 */
	async recordCallback(event) {
		return undefined;
	}

	/**
	 * Pulls the acquirer's payments and refunds of a period into gateway_transactions (the
	 * source of settlements). Default: not supported (null) - the records are then only what the
	 * client wrote from responses and callbacks.
	 * @param {string} reqId
	 * @param {{ from: Date, to: Date }} period
	 * @returns {Promise<TransactionSyncSummary|null>}
	 */
	async syncTransactions(reqId, period) {
		return null;
	}
}

module.exports = IGatewayClient;
```

### 9.2 Routing (`src/modules/routing/service.js`, ENG-B)

```js
/**
 * @typedef {object} RoutingInput
 * @property {string} merchantId
 * @property {number} amount                 minor units
 * @property {string} currency               Currency
 * @property {string} method                 PaymentMethod
 * @property {string|null} [cardNetwork]     CardNetwork (card payments)
 * @property {string|null} [preferredGateway] gateway code from the request; moved to rank 1 when eligible
 * @property {string[]} [excludeGateways]    gateway codes that must not be candidates
 * @property {string|null} [paymentId]       for logging
 * @property {boolean} [dryRun]              true = do not touch rule match counters (simulate endpoint)
 */

/**
 * @typedef {object} RoutingCandidate
 * @property {string} gatewayCode
 * @property {number} rank            1-based; the fallback order
 * @property {number} score           the priority position normalized: 1 = first, 0 = last (4 decimals)
 * @property {number} successRate     0-1 (smoothed, see contract 12.2)
 * @property {number} sampleSize      attempts with a known result in the window
 * @property {number} avgLatencyMs
 * @property {number} estimatedFee    gateway fee in minor units for this amount + method
 * @property {number} costBps         estimatedFee in basis points of the amount
 * @property {number} priority        effective priority (1 = most preferred)
 * @property {string} healthStatus    HealthStatus
 * @property {string} circuitState    CircuitState
 * @property {string[]} reasons       human readable explanation of the score
 */

/**
 * @typedef {object} RoutingDecision
 * @property {string} strategy        RoutingStrategy: always PRIORITY
 * @property {string} source          RoutingSource: RULE (a rule matched) or MERCHANT_PRIORITY
 * @property {string|null} ruleId     matched RoutingRule
 * @property {string|null} ruleName
 * @property {string|null} selected   gateway code of candidates[0], null when there is none
 * @property {RoutingCandidate[]} candidates ranked; candidates[0] is tried first
 * @property {{ gatewayCode: string, reason: string, detail: string }[]} rejected
 *           gateways that are not candidates and why (RoutingRejectionReason)
 * @property {string} decidedAt       ISO-8601
 * @property {number} evaluationMs
 */

/**
 * Smart routing: ranks the gateways that can process a payment.
 * Called by payment/service.js for every new payment, and by the simulate endpoint (dryRun).
 * "No gateway available" is NOT a failure: the result is a success whose `candidates` is empty.
 *
 * @param {RoutingInput} input
 * @param {import('../../shared/utils/context').RequestContext} [ctx]
 * @returns {Promise<{ success: true, statusCode: 200, message: string, data: RoutingDecision }
 *          | { success: false, statusCode: number, message: string, data: null, code: string, details: object|null }>}
 *          fails only for MERCHANT_NOT_FOUND (404)
 */
async function rankGateways(input, ctx) {
	return notImplemented('routing.rankGateways');
}

/**
 * @typedef {object} OutcomeReport
 * @property {string} gatewayCode
 * @property {string} method           PaymentMethod
 * @property {'SUCCESS'|'FAILED'|'PENDING'|'TIMEOUT'} outcome GatewayOutcome of the AUTHORIZE call
 * @property {boolean} [retryable]     GatewayResult.retryable (FAILED only)
 * @property {string|null} [errorCode] GatewayErrorCode
 * @property {number} latencyMs
 * @property {number} [amount]         minor units
 * @property {string|null} [paymentId]
 * @property {string|null} [attemptId]
 */

/**
 * Feeds the result of one authorize attempt back into the gateway metrics and the circuit
 * breaker. Called by payment/service.js after EVERY authorize call. Never throws and never
 * fails: a metrics problem must not fail a payment.
 *
 * @param {OutcomeReport} report
 * @returns {Promise<{ success: true, statusCode: 200, message: string,
 *           data: { gatewayCode: string, circuitState: string, healthStatus: string } }>}
 */
async function reportOutcome(report) {
	return notImplemented('routing.reportOutcome');
}

Object.assign(module.exports, { rankGateways, reportOutcome });
```

### 9.3 Applying gateway events (`src/modules/payment/service.js`, `src/modules/refund/service.js`, ENG-C)

`refundService.applyGatewayEvent(event, ctx)` has the same signature and result type for events of type `refund.processed` / `refund.failed`.

```js
/**
 * @typedef {object} GatewayEventResult
 * @property {boolean} applied          true when the event changed a payment / refund
 * @property {string|null} paymentId
 * @property {string|null} refundId
 * @property {string|null} reason       when not applied: PAYMENT_NOT_FOUND | REFUND_NOT_FOUND |
 *                                      ALREADY_FINAL | GATEWAY_CONFLICT | GATEWAY_MISMATCH | UNSUPPORTED_EVENT |
 *                                      KEPT_BY_STATUS_MAPPING (section 8.6)
 * @property {string|null} [reversal]   late charge on a FAILED / CANCELLED payment: JobStatus of its reversal
 */

/**
 * Applies a normalized gateway event of type `payment.*` to its payment (docs/CONTRACT.md 8.5):
 * takes the payment lock, re-reads the payment and performs the transition + ledger posting +
 * webhook dispatch in one transaction.
 *
 * Called by webhook/service.js (inbound gateway callbacks) and by this module's own poll jobs.
 * Must be idempotent: the same event applied twice changes nothing the second time.
 * A precondition that is not met is NOT a failure: the result is a success with
 * `data.applied = false` and `data.reason`.
 *
 * @param {import('./gateways/IGatewayClient').NormalizedGatewayEvent} event type payment.authorized |
 *        payment.captured | payment.failed
 * @param {import('../../shared/utils/context').RequestContext} [ctx]
 * @returns {Promise<{ success: true, statusCode: 200, message: string, data: GatewayEventResult }>}
 */
async function applyGatewayEvent(event, ctx) {
	return notImplemented('payment.applyGatewayEvent');
}

Object.assign(module.exports, { applyGatewayEvent });
```

### 9.4 Ledger (`src/modules/ledger/service.js`, ENG-E)

Posting rules and the worked example: section 12.3.

```js
/**
 * Posts the capture of a payment and, when there are fees, the fee entry:
 *   PAYMENT_CAPTURE  DR gateway_receivable amount            CR merchant_payable amount
 *   PAYMENT_FEE      DR merchant_payable gatewayFee+platformFee
 *                                                            CR gateway_receivable gatewayFee
 *                                                            CR platform_revenue  platformFee
 *
 * @param {object} input
 * @param {string} input.paymentId
 * @param {string} input.merchantId
 * @param {string} input.gatewayCode
 * @param {string} input.currency
 * @param {number} input.amount       captured amount, minor units, > 0
 * @param {number} input.gatewayFee   minor units, >= 0
 * @param {number} input.platformFee  minor units, >= 0
 * @param {{ session?: import('mongoose').ClientSession }} [opts]
 * @returns {Promise<{ success: true, statusCode: 200, message: string,
 *           data: { capture: object, fee: object|null } }>} the LedgerTransaction documents
 *          (`fee` is null when both fees are 0)
 */
async function postCapture(input, opts = {}) {
	return notImplemented('ledger.postCapture');
}

/**
 * Posts a processed refund:  REFUND  DR merchant_payable amount  CR gateway_receivable amount
 *
 * @param {object} input
 * @param {string} input.refundId
 * @param {string} input.paymentId
 * @param {string} input.merchantId
 * @param {string} input.gatewayCode
 * @param {string} input.currency
 * @param {number} input.amount minor units, > 0
 * @param {{ session?: import('mongoose').ClientSession }} [opts]
 * @returns {Promise<{ success: true, statusCode: 200, message: string, data: { transaction: object } }>}
 */
async function postRefund(input, opts = {}) {
	return notImplemented('ledger.postRefund');
}

/**
 * Posts a gateway settlement for the net amount collected:
 *   net > 0   GATEWAY_SETTLEMENT  DR platform_bank net        CR gateway_receivable net
 *   net < 0   GATEWAY_SETTLEMENT  DR gateway_receivable -net  CR platform_bank -net
 *   net = 0   nothing is posted (`transaction` is null)
 *
 * `absorbedFeeAmount` is the part of the gateway fees in the settlement that no capture posting
 * ever booked: fees the gateway kept on late charges PayFlow reversed (the payment is FAILED /
 * CANCELLED, so nothing is receivable for it). It is a cost of the platform, not a receivable:
 *   DR platform_expense absorbed, and gateway_receivable moves by net + absorbed instead of net.
 *
 * @param {object} input
 * @param {string} input.settlementId
 * @param {string} input.gatewayCode
 * @param {string} input.currency
 * @param {number} input.netAmount minor units, may be negative
 * @param {number} [input.absorbedFeeAmount] minor units, >= 0 (default 0)
 * @param {{ session?: import('mongoose').ClientSession }} [opts]
 * @returns {Promise<{ success: true, statusCode: 200, message: string, data: { transaction: object|null } }>}
 */
async function postSettlement(input, opts = {}) {
	return notImplemented('ledger.postSettlement');
}

/**
 * @typedef {object} MerchantBalance
 * @property {string} merchantId
 * @property {string} currency
 * @property {string|null} accountId   null when the merchant has no ledger account yet
 * @property {number} balance          what PayFlow owes the merchant, minor units
 * @property {number} totalCredits
 * @property {number} totalDebits
 * @property {Date|null} lastPostedAt
 */

/**
 * Balance of the merchant's MERCHANT_PAYABLE account in one currency (zeros when there is none).
 *
 * @param {string} merchantId
 * @param {string} [currency] default INR
 * @param {{ session?: import('mongoose').ClientSession }} [opts]
 * @returns {Promise<{ success: true, statusCode: 200, message: string, data: MerchantBalance }>}
 */
async function getMerchantBalance(merchantId, currency, opts = {}) {
	return notImplemented('ledger.getMerchantBalance');
}

Object.assign(module.exports, {
	postCapture,
	postRefund,
	postSettlement,
	getMerchantBalance,
});
```

### 9.5 Webhooks (`src/modules/webhook/service.js`, ENG-D)

```js
/**
 * @typedef {object} DispatchInput
 * @property {string} merchantId
 * @property {string} type            WebhookEventTypes value, e.g. 'payment.captured'
 * @property {object} data            envelope `data`: { payment } or { refund, payment } - public
 *                                    resource shapes (pass documents through serialize())
 * @property {string|null} [paymentId]
 * @property {string|null} [refundId]
 * @property {string} [eventId]       evt_...; generated when omitted. Dispatching the same eventId
 *                                    again is a no-op for endpoints that already have it.
 * @property {Date|string} [occurredAt] defaults to now
 */

/**
 * Fans a merchant event out to the merchant's subscribed, enabled webhook endpoints: stores one
 * WebhookDelivery per endpoint and enqueues one `webhook.deliver` job per delivery. Sends nothing
 * itself - delivery is asynchronous, retried with exponential backoff and logged.
 *
 * Called by payment/service.js and refund/service.js INSIDE the transaction of the state change
 * (pass `opts.session`): deliveries and jobs then exist if and only if the state change commits.
 * No subscribed endpoint is NOT a failure: `deliveryIds` is empty.
 *
 * @param {DispatchInput} input
 * @param {{ session?: import('mongoose').ClientSession }} [opts]
 * @returns {Promise<{ success: true, statusCode: 200, message: string,
 *           data: { eventId: string, deliveryIds: string[] } }>}
 */
async function dispatchEvent(input, opts = {}) {
	return notImplemented('webhook.dispatchEvent');
}

/**
 * Entry point for an inbound gateway callback: verifies the signature with the gateway client,
 * parses the native body, de-duplicates on (gatewayCode, eventId) and applies the event through
 * payment/service.applyGatewayEvent or refund/service.applyGatewayEvent (docs/CONTRACT.md 12.4).
 *
 * Called by this module's HTTP routes (POST /webhooks/gateways/:gatewayCode)
 * and, in the test suite, by the simulated fixture gateways' callback job. Before applying, the
 * client may record the event (client.recordCallback - Razorpay writes gateway_transactions).
 *
 * @param {string} gatewayCode
 * @param {string} rawBody exact bytes of the callback body
 * @param {string|undefined|null} signatureHeader value of the header the client declares
 *        (client.callbackHeaders.signature: default X-Gateway-Signature)
 * @param {import('../../shared/utils/context').RequestContext} [ctx]
 * @param {import('../payment/gateways/IGatewayClient').CallbackMeta} [meta] the other headers the client
 *        declares in client.callbackHeaders
 * @returns {Promise<{ success: true, statusCode: 200, message: string,
 *           data: { status: 'PROCESSED'|'DUPLICATE'|'IGNORED', inboundEventId: string } }
 *          | { success: false, statusCode: number, message: string, data: null, code: string, details: object|null }>}
 *          fails with 404 GATEWAY_NOT_FOUND, 401 WEBHOOK_SIGNATURE_INVALID, 400 VALIDATION_ERROR
 *          (unparseable body)
 */
async function receiveGatewayCallback(gatewayCode, rawBody, signatureHeader, ctx, meta = {}) {
	return notImplemented('webhook.receiveGatewayCallback');
}

Object.assign(module.exports, { dispatchEvent, receiveGatewayCallback });
```

### 9.6 Foundation building blocks used across modules

**`src/database/dbo/paymentDBO.js`** - all accept `{ session }`:

| Function | Returns |
|---|---|
| `findPaymentById(paymentId, { merchantId, session })` | lean payment or `null` (`merchantId` given: another merchant's payment is `null`) |
| `findPaymentByGatewayRef(gatewayCode, gatewayRef, { session })` | lean payment or `null` |
| `transitionPayment(paymentId, { from, to, set, inc }, { session })` | the updated lean payment, or `null` when the payment was not in `from` (status or list of statuses) any more. Throws for a transition the state machine does not allow. Always `$inc version`. |
| `updatePaymentFields(paymentId, { set, inc }, { session, expectedStatus })` | updated payment / `null`; for changes that keep the status (`gatewayCode`, `attemptCount`, `routing`) |
| `appendPaymentEvent({ paymentId, merchantId, type, fromStatus, toStatus, gatewayCode, attemptId, refundId, message, data, actor }, { session })` | the stored event |
| `reserveRefundAmount(paymentId, amount, { session })` | updated payment, or `null` when not refundable / exceeding |
| `applyRefundAmount(paymentId, amount, { session })` | updated payment (`PARTIALLY_REFUNDED` or `REFUNDED`, `refundedAt` on full refund), or `null` |
| `releaseRefundAmount(paymentId, amount, { session })` | updated payment, or `null` |
| `refundableAmount(payment)` | number |

**Locks** - `const { lockManager, lockKey } = require('../../shared/lock/index.js');`

```js
lockKey.payment(paymentId)          // 'payment:<id>'           everything that mutates one payment or its refunds
lockKey.refund(refundId)            // 'refund:<id>'
lockKey.settlement(gatewayCode)     // 'settlement:<code>'      one settlement generation per gateway at a time
lockKey.gatewayProbe(gatewayCode)   // 'gateway-probe:<code>'   one health probe per gateway at a time
lockKey.webhookDelivery(deliveryId) // 'webhook-delivery:<id>'  one sender per delivery
lockKey.merchantSettings(merchantId)
lockKey.merchantRiskSettings(merchantId) // 'merchant-risk-settings:<id>'  saves of monitoring rules / velocity limits
lockKey.paymentIdempotency(merchantId, key) // 'payment-idempotency:<id>:<key>'  key lookup + insert of a new payment (section 8.2)
lockKey.merchantVelocity(merchantId)     // 'merchant-velocity:<id>'  velocity check + insert of a new payment (section 8.9)
lockKey.statusCodes()               // 'status-codes'           status code renames and gateway status mapping writes

await lockManager.withLock(key, async (handle) => { ... }, { ttlMs, waitMs, retryDelayMs, autoExtend });
//   ttlMs default config.locks.defaultTtlMs (10 s); waitMs default 0 (fail fast); autoExtend default true
//   busy -> throws ApiError 409 RESOURCE_LOCKED; the lock is always released, also when fn throws
const handle = await lockManager.acquire(key, { ttlMs, waitMs });   // LockHandle { key, owner, fencingToken, expiresAt } | null
await lockManager.extend(handle, ttlMs);   // false when the lease was lost
await lockManager.release(handle);         // false when the lease was lost (never releases somebody else's lock)
await lockManager.isLocked(key);
```

Leases use the database clock, expire on their own (a crashed holder never blocks for longer than `ttlMs`), and carry a monotonically increasing `fencingToken` per key.

**Job queue** - section 11.

### 9.7 Status code resolution (`src/modules/gateway/statusMapping.js`, ENG-B)

Used by the payment flow after every acquirer answer (section 8.6).

```js
const { resolveStatusCode } = require('../gateway/statusMapping.js');

const resolved = await resolveStatusCode('razorpay', 'card_declined');
// -> { statusCode: 'FAILED', abbreviation: 'FAILED', description: 'Transaction failed', message: 'The transaction was declined or could not be completed.' } | null
```

- `acquirerCode` is matched case-insensitively (trimmed) against the gateway's `GatewayStatusMapping.mappings`.
- `abbreviation`, `description` and `message` are the StatusCode's own (not the mapping row's description).
- `null` when the gateway has no mapping, no row for the code, or the status code the row names is unknown or suspended. Never throws for those cases.

---

## 10. Authentication details and permission matrix (ENG-A)

- **There is no self-service sign-up.** `POST /core/auth/register` does not exist (`404`); staff (`super_admin`, `admin`) create merchants manually through `POST /core/merchants` with the first user. No approval step is required. Staff and merchant users sign in the same way.
- **Login**: wrong email or password -> `401 INVALID_CREDENTIALS` (same message for both; run `verifyPassword` even when the user does not exist). Disabled user -> `403 USER_DISABLED`. Suspended merchant -> `403 MERCHANT_SUSPENDED` (checked for merchant users only; staff have no merchant). Success: `$set lastLoginAt`, the client network added to `knownLoginNetworks` (section 4.9), activity `auth.login`; failures: activity `auth.login_failed` (with `metadata.email`).
- **Refresh**: `verifyRefreshToken`, load the user, `claims.tv === user.tokenVersion` else `401 INVALID_TOKEN`; returns new tokens (the refresh token is re-issued; old ones stay valid until they expire or `tokenVersion` changes).
- **Logout** and **change password**: `$inc tokenVersion` - every access and refresh token of that user stops working at once. Change password returns fresh tokens.
- Passwords: 8-72 characters with at least one lowercase letter, one uppercase letter, one digit and one symbol; stored with `hashPassword` (bcrypt, `config.bcryptRounds`). `passwordHash` is `select: false`: use `.select('+passwordHash')` to verify.
- Exactly one active `super_admin` is provisioned at startup and seed from `SUPER_EMAIL` and `SUPER_PASS`. A partial unique index on `users.role` enforces this limit. Credential changes preserve the user ID and increment `tokenVersion`. The API rejects assignment of this role and changes or resets to its password with `403 FORBIDDEN`. Only the Super Admin can manage admins.
- Emails are unique platform-wide (`409 EMAIL_ALREADY_EXISTS`), stored lowercased.

`permissions` (returned by login, refresh and `GET /core/auth/me`) = `getPermissionsForRole(user.role, user.merchantAccess)` from `src/types/permissions.js`: the entries of this matrix the role may view, each `{ parentLabel, childLabel, canView: true, canWrite }`. The panel builds its menu and route guards from it; the API enforces role and merchant permissions through `requireRole` and `requireMerchantAccess`. The table shows maximum permissions. Section 13.3 describes per-user restrictions.

| parentLabel | childLabel | View | Write |
|---|---|---|---|
| Dashboard | Overview | super_admin, admin, merchant | - |
| Payments | Transactions | super_admin, admin, merchant | super_admin, admin, merchant |
| Payments | Refunds | super_admin, admin, merchant | super_admin, admin, merchant |
| Payments | Test Payment | super_admin, admin, merchant | super_admin, admin, merchant |
| Gateways | Gateways | super_admin, admin | super_admin |
| Gateways | Performance | super_admin, admin | - |
| Webhooks | Endpoints | super_admin, admin, merchant | super_admin, admin, merchant |
| Webhooks | Deliveries | super_admin, admin, merchant | super_admin, admin, merchant |
| Ledger | Transactions | super_admin, admin, merchant | - |
| Reports | Settlements | super_admin, admin | super_admin |
| Reports | Profit and Loss | super_admin, admin | super_admin |
| Settings | Merchant Profile | super_admin, admin, merchant | super_admin, admin |
| Settings | Payment Configuration | super_admin, admin, merchant | super_admin, admin |
| Settings | Users | super_admin, admin | super_admin, admin |
| Admin | Merchants | super_admin, admin | super_admin, admin |
| Admin | Activity Log | super_admin, admin | - |
| (menu labels) | Staff pages ported from the reference admin panel (Configurations, Status Codes, Masters, ...; see `permissions.js`) | super_admin, admin | super_admin, admin (super_admin only for SMTP Configuration). Their endpoints are not served yet, except Status Codes (section 13.19) and the gateway status mapping / integration info (section 13.6). |

---

## 11. Background jobs (`src/shared/queue`)

The queue is a MongoDB collection (`jobs`). Guarantees: a job is claimed by exactly one worker (atomic `findOneAndUpdate`); a worker holds a lease (`config.jobs.leaseMs`) that a heartbeat renews; jobs of a dead worker are recovered when the lease expires; failures are retried with exponential backoff and jitter until `maxAttempts`, then the job is `DEAD` (kept 7 days; completed jobs 24 h). **Delivery is at-least-once: every handler must be idempotent.**

```js
const { queue, RetryJobLater, UnrecoverableJobError } = require('../../shared/queue/index.js');
const { JobNames } = require('../../types/jobNames.js');

// modules/<module>/jobs.js
function registerJobs(queue) {
	queue.registerHandler(JobNames.WEBHOOK_DELIVER, async (payload, job) => {
		// job = { jobId, name, attempt (1-based), maxAttempts, isLastAttempt, signal (AbortSignal) }
		// return value is stored as Job.result; throw to retry
	});
}
async function scheduleRecurringJobs(queue) {                 // optional
	await queue.schedule(JobNames.GATEWAY_HEALTH_CHECK, config.gateways.healthCheckIntervalMs);
}
module.exports = { registerJobs, scheduleRecurringJobs };
```

| API | Meaning |
|---|---|
| `queue.enqueue(name, payload, { delayMs, runAt, maxAttempts, backoff, dedupeKey, priority, session })` -> `{ jobId, deduplicated }` | `session`: the job exists only if the transaction commits. `dedupeKey`: a second enqueue with the same key returns the existing job (also after it completed, until the job document expires). Defaults: `maxAttempts` 5, `backoff` `{ type: 'exponential', delayMs: 1000, maxDelayMs: 300000, jitter: 0.2 }`. |
| `queue.schedule(name, everyMs, payload)` | declares a recurring job (one document per name; re-queued after every run, also after a failure). Idempotent. |
| handler throws `new RetryJobLater(delayMs, message?)` | run again after `delayMs` (counts as an attempt; no error is recorded as a failure of the system) |
| handler throws `new UnrecoverableJobError(message)` | `DEAD` immediately, no retry |
| handler throws anything else | retry after `min(maxDelayMs, delayMs * 2^(attempt-1)) * random(1 - jitter, 1 + jitter)`; after `maxAttempts` -> `DEAD` |
| `queue.runUntilIdle({ ignoreRunAt, maxJobs, names })` -> number of executions | **tests only**: runs due jobs in-process until none is left. `ignoreRunAt: true` also runs delayed jobs (a recurring job runs once per call). |
| `queue.getJob(jobId)`, `queue.retry(jobId)` (`DEAD` -> `QUEUED`; else `409 JOB_NOT_RETRYABLE`), `queue.stats()` -> `{ byStatus: { QUEUED, ACTIVE, COMPLETED, DEAD }, ready, delayed, workerRunning }` | operations / dashboard |
| `queue.start()`, `queue.stop({ timeoutMs })` | `index.js` only |

`registerJobs` is called when `app.js` is loaded (server and tests); `scheduleRecurringJobs` only from `index.js`. In tests the worker is off: enqueue, then `await queue.runUntilIdle()`.

Job catalogue (name = `JobNames.X`; handlers must tolerate a missing or already-final resource and simply return):

| Name | Payload | Owner | Enqueued by | dedupeKey | Policy |
|---|---|---|---|---|---|
| `webhook.deliver` | `{ deliveryId }` | ENG-D | `dispatchEvent`, replay, send-test | `webhook.deliver:<deliveryId>:<n>` (n = delivery attempt number being scheduled) | one job per attempt, `maxAttempts: 1`; the handler schedules the next attempt itself (section 12.4) |
| `payment.poll_status` | `{ paymentId, checkLateCharge? }` | ENG-C | create payment (`PENDING`); with `checkLateCharge: true`, a payment closed on a gateway that `canChargeAfterClose` | `payment.poll_status:<paymentId>`; `payment.poll_status:late:<paymentId>` | `priority` 10 (every other job has 0 and is claimed first; every 4th claim takes a job of a higher number that is overdue by 30 s, so a backlog delays polls but never stops them). Late-charge watch: every 5 min, `maxAttempts` 288. Pending poll: `RetryJobLater(pendingPollDelayMs(payment))` (section 8.5) until resolved or expired; `maxAttempts: ceil(2 * maxAgeMs / pendingPollMs) + 5`, `maxAgeMs` = the payment's own max age (`sessionTimeoutSec * 1000`, else `pendingMaxAgeMs`; a customer still paying may keep it pending for twice that) |
| `payment.resolve_timeout` | `{ paymentId, attemptId }` | ENG-C | create payment (`TIMEOUT` attempt) | `payment.resolve_timeout:<attemptId>` | delay 10 s, `maxAttempts` 5 |
| `payment.sweep_stuck` | `{}` | ENG-C | recurring, 60000 ms | - |  |
| `payment.sweep_authorized` | `{}` | ENG-C | recurring, 600000 ms | - | books `AUTHORIZED` payments the gateway captured, cancels those whose authorization it released (section 8.5) |
| `payment.auto_capture` | `{ paymentId }` | ENG-C | `payment.authorized` applied for a `captureMode: auto` payment of an acquirer with `autoCaptureAfterAuthorization` | `payment.auto_capture:<paymentId>` | `maxAttempts` 12 |
| `payment.reverse_late_charge` | `{ paymentId, gatewayCode, gatewayRef }` | ENG-C | a `payment.captured` / `payment.authorized` event for a `FAILED` / `CANCELLED` payment | `payment.reverse_late_charge:<paymentId>` (capture), `payment.reverse_late_charge:<paymentId>:payment.authorized` | `maxAttempts` 10 |
| `refund.poll_status` | `{ refundId }` | ENG-C | create refund (`PENDING` / `TIMEOUT`) | `refund.poll_status:<refundId>` | `refundPollMaxAttempts()` (about 7 days, backing off to hourly); never fails the refund |
| `refund.sweep_pending` | `{}` | ENG-C | recurring, 3600000 ms | - | re-asks the gateway about `PENDING` refunds no poll job looks after (section 8.5) |
| `gateway.health_check` | `{}` | ENG-B | recurring, `config.gateways.healthCheckIntervalMs` | - |  |
| `reconciliation.sync_transactions` | `{ gatewayCodes?, periodStart?, periodEnd? }` | ENG-E | recurring, hourly (last 48 h) | - | refreshes `gateway_transactions` from the acquirers (section 12.6; `src/modules/settlement/jobs.js`). A `reconciliation.run` job left in the queue by an earlier version has no handler, so it is never claimed |

---

## 12. Domain rules

### 12.1 Acquirers: Razorpay (test mode) and the simulated test fixture

PayFlow ships **one** real acquirer, `razorpay` (`src/modules/payment/gateways/razorpay/`), in TEST mode only. The full client contract, the Razorpay API facts it relies on and how to onboard another acquirer: **docs/ACQUIRERS.md**. Summary of the Razorpay client:

| Operation | Razorpay | Result |
|---|---|---|
| `authorize` | `POST /orders` `{ amount (paise), currency, receipt: attemptId, notes: { payflow_payment_id, payflow_attempt_id, payflow_merchant_id } }`; replay of an attempt answers from its order | `PENDING`, `gatewayRef` = order id, `nextAction: { type: 'hosted_checkout' }`; row `PENDING` in `gateway_transactions` |
| `capture` | the order's authorized payment: `POST /payments/:id/capture { amount, currency }` (full amount only) | `SUCCESS` `CAPTURED` with Razorpay's `fee`; already captured -> answered from its state |
| `voidPayment` | none (Razorpay has no void): authorized -> left to Razorpay's automatic release; captured -> full refund (`X-Refund-Idempotency: void_<pay id>`) | `SUCCESS` `VOIDED`, `raw.payflowSideCancellation: true` |
| `refund` | `POST /payments/:id/refund { amount, speed: 'normal', receipt, notes.payflow_refund_id }` + `X-Refund-Idempotency: <refundId>` | `pending` -> `PENDING`, `processed` -> `SUCCESS`, `failed` -> `FAILED`; no refund entity after a try that timed out, broke off or answered 5xx (`transport.uncertain`, kept across retries) -> `TIMEOUT`, never `FAILED` |
| `fetchStatus` | `GET /orders/:id/payments` (order by `gatewayRef`, by the attempt's row, or `GET /orders?receipt=<attemptId>`) | deciding payment: captured > authorized > released > in progress > failed; none -> `PENDING`; unknown order -> `TRANSACTION_NOT_FOUND` |
| `fetchRefundStatus` | `GET /refunds/:id`, or the payment's refunds matched on `notes.payflow_refund_id` | as `refund` |
| `healthCheck` | `GET /orders?count=1` | `{ healthy, latencyMs, error }`; not configured -> unhealthy (the health job skips it) |
| `verifyCredentials` | `GET /payments?count=1` with the merchant's keys (before an acquirer entry is saved) | `{ ok }` / `REJECTED` (401 / 403) / `UNREACHABLE` |
| `supportsCallbacks` | `false` | The API polls Razorpay for payment and refund status. |
| `syncTransactions` | `GET /payments` and `GET /refunds` of the period (100 per page) | rows refreshed |

Status mapping: `created` -> `PENDING`, `authorized` -> `AUTHORIZED`, `captured` -> `CAPTURED`, `refunded` -> `CAPTURED` when it was captured (refunds are their own rows) else `VOIDED` (released authorization), `failed` -> `FAILED`. Error classification (retryable = network, 401, 429, 5xx, `SERVER_ERROR` / `GATEWAY_ERROR`; declines by `reason`): docs/ACQUIRERS.md 2.2.

Acquirer codes (`acquirerCode`, for the status mapping of section 8.6): the Razorpay payment status of the deciding payment (`created` for an order nobody paid yet, also on `authorize`); for a failed payment its `error_reason` when the mapper knows the reason, else `failed`; for an API error the known `reason`, else `error.code` (`BAD_REQUEST_ERROR` ...); for a refund its status. `acquirerMessage` = `error_description` / `error.description`. No code for timeouts, network errors and PayFlow-side results (the void). The checkout completion reports the read-back payment's status.

Transport (`razorpay/transport.js`): Node `fetch`, HTTP Basic `key_id:key_secret` of the merchant's own account, `RAZORPAY_TIMEOUT_MS` per request, logging through `extraLogger` (bodies summarised, the Authorization header never logged), retries (backoff, `Retry-After` <= 5 s) only for GETs and refund POSTs carrying `X-Refund-Idempotency`. Creating an order and capturing are never retried blindly: an unknown outcome is `TIMEOUT`, settled by `fetchStatus` - never a double charge.

**Keys: each merchant's own.** Razorpay sets `usesMerchantCredentials` independently of the configured fields (section 8.7): every payment call is made by `registeredClient.withCredentials(<the merchant's keys>)`, a `RazorpayClient` on that merchant's account (same transport settings; writes `gateway_transactions.merchantId`). The registered client holds only the OPTIONAL platform keys (`RAZORPAY_*` in `.env`), used for nothing but the health probe; it is "configured" for routing whether or not they are set. `/health` / `GET /core/gateways` `configuration`: `{ configured: true, status: 'merchant credentials', mode, reason: null, platformKeys: 'configured' | 'not configured' | 'refused: ...' }` - never a key id or secret.

A merchant client whose keys are refused (`rzp_live_` key id or `RAZORPAY_MODE != test` without `RAZORPAY_ALLOW_LIVE`) is not built (`REFUSED`); a client without keys refuses every call without network I/O (`FAILED GATEWAY_UNAVAILABLE`, retryable). A merchant without a usable Razorpay entry is rejected by routing (`NO_MERCHANT_ACQUIRER`).

**Simulated gateways (test fixture only).** The former simulator lives in `payflow-server/tests/fixtures/simulatedGateway/` with neutral codes `sim_alpha` (flat dialect, cheapest), `sim_bravo` (entity dialect, priority 1), `sim_charlie` (intent dialect, multi-currency). Tests that need several gateways (routing strategies, fallback, circuit breaker, concurrency, settlement fixtures) call `registerSimulatedGateways()` and insert their rows with `createGateways()`; their behaviour (success rate, `forcedDown`, pending / timeout rates) sits on the fixture rows under `simulator` (`setSimulatorSettings()`), and they honour the `simulate` hint. Nothing under `src/` can register them, and the panel endpoints that controlled them (`PATCH /core/gateways/:code/simulator`, `POST .../simulator/reset`) were removed.

### 12.2 Routing engine, metrics, health and circuit breaker (ENG-B)

**Routing is manual** (since 2026-12-20). The first matching rule constrains and orders the gateways; with no matching rule (or no rule at all) the merchant's acquirer priority (Acquirers tab, `PUT /core/merchants/:id/acquirers`) is the whole order. Success rate, fee and latency are reported in `reasons` and never change the order. `strategy` is always `PRIORITY`; `source` is `RULE` (a rule matched) or `MERCHANT_PRIORITY` (none matched). There is no per-payment strategy (`routing.strategy` is refused) and no merchant default strategy or weights. Boot migration `migrateManualRouting` (`src/modules/routing/migration.js`, idempotent) sets `strategy: PRIORITY` on stored rules, removes their `weights`, and removes `routing.defaultStrategy` / `routing.weights` from merchant settings.

**Rule matching.** Candidates: enabled rules of the merchant plus enabled global rules (`merchantId: null`, managed by admins), ordered by `priority` ascending, merchant rules before global ones at equal priority, then `createdAt`. A rule matches when every condition that is set holds: `amountMin <= amount`, `amount <= amountMax` (both inclusive, `null` = no bound), `methods` contains the method, `currencies` contains the currency, `cardNetworks` contains the card network (a rule with `cardNetworks` never matches a payment without one). Empty arrays mean "any". The first match wins; unless `dryRun`, `$inc matchCount` and set `lastMatchedAt`. A rule contributes: `preferredGateways` (ordered; tried first), `forcedGateways` (only these may be used), `blockedGateways` (never used).

**Eligibility.** Every gateway is checked in this order; the first failing check puts it in `rejected` with that reason:

| # | Reason | Condition |
|---|---|---|
| 1 | `EXCLUDED_BY_REQUEST` | listed in `input.excludeGateways` |
| 2 | `GATEWAY_DISABLED` | `gateway.enabled === false` |
| 2a | `GATEWAY_NOT_CONFIGURED` | `GatewayFactory.isConfigured(code)` is false: no client is registered for the code, the client is a credentials-only one (section 13.6), or a client without credential fields answers `isConfigured()` false (a client that uses merchant credentials, like Razorpay, is decided by check 3) |
| 3 | `NO_MERCHANT_ACQUIRER` | the merchant's acquirer list does not allow it: `settings.paymentsEnabled === false` ("Payments are turned off for this merchant"), no entry for the gateway ("No acquirer entry for this merchant"), the entry is `DISABLED` ("The merchant's acquirer entry is disabled") or its `verifiedAt` is null ("The merchant's credentials for this acquirer are not verified") |
| 4 | `BLOCKED_BY_RULE` | in the matched rule's `blockedGateways` |
| 5 | `NOT_ALLOWED_BY_RULE` | the matched rule has `forcedGateways` and it is not among them |
| 6 | `METHOD_NOT_SUPPORTED` | method not in `supportedMethods`, or `fees[method]` is null |
| 7 | `CURRENCY_NOT_SUPPORTED` | currency not in `supportedCurrencies` |
| 8 | `AMOUNT_OUT_OF_RANGE` | amount outside `limits.minAmount..maxAmount` |
| 9 | `GATEWAY_DOWN` | `health.status === 'DOWN'` |
| 10 | `CIRCUIT_OPEN` | `circuit.state === 'OPEN'` and `circuit.nextProbeAt` is in the future |

A gateway whose circuit is `OPEN` with `nextProbeAt` in the past (or `HALF_OPEN`) is eligible as a probe and is ranked after every candidate with a `CLOSED` circuit.

**Metrics** per gateway + method over the last `config.routing.windowMinutes` (sum of `gateway_metrics` buckets): `n = success + declined + gatewayErrors + timeouts` (pending attempts are not counted until they resolve). Smoothed success rate `= (success + prior * K) / (n + K)` with `prior = config.routing.priorSuccessRate` (0.9) and `K = config.routing.minSamples` (10) - a gateway without traffic starts at 0.9 and real data takes over as it arrives. `avgLatencyMs = latencySumMs / latencyCount` (no samples: `health.lastLatencyMs ?? 300`). `estimatedFee = calcFee(amount, gateway.fees[method])`, `costBps = effectiveBps(amount, estimatedFee)`. Effective `priority`: 1-based position in the rule's `preferredGateways` when listed, otherwise `preferredGateways.length + ` the merchant's acquirer `priority` for the gateway (the gateway row's platform `priority` no longer takes part in routing). The candidate's `reasons` name the acquirer entry: `Priority 1 (merchant acquirer "<title>", priority 1)`.

**Order.** Eligible gateways are sorted by effective `priority` (then `gatewayCode`); `position` is the 1-based place in that order and `score = 1 - (position - 1) / (count - 1)` (1 for a single candidate), rounded to 4 decimals. Final order: `CLOSED`-circuit candidates before probes, then `position`. A `DEGRADED` gateway keeps its position (reason "Health DEGRADED: kept at its priority position"); `DOWN` and open circuits are rejected above. If `input.preferredGateway` is eligible it is moved to rank 1. `rank` is the final 1-based position; `reasons` starts with `PRIORITY: position N of M` and lists success rate, estimated fee, latency and the priority source (shown in the panel's routing simulator). `selected = candidates[0]?.gatewayCode ?? null`.

**`reportOutcome(report)`** - (a) upsert the metric bucket `(gatewayCode, method, metricBucketStart(now))` (helper exported by `models/gatewayMetric.js`; bucket = `config.gateways.metricBucketMs`): `$inc attempts` and exactly one of `success` (`SUCCESS`), `pending` (`PENDING`), `timeouts` (`TIMEOUT`), `gatewayErrors` (`FAILED` retryable), `declined` (`FAILED` not retryable); `latencySumMs`, `latencyCount`, `$max latencyMaxMs`; `amountSuccess` on success. (b) circuit breaker, with atomic updates on the gateway document:

- A **failure** is `TIMEOUT` or a retryable `FAILED`. A decline is a healthy answer (the gateway worked; the customer's payment was refused) and counts as a success for the breaker, like `SUCCESS` and `PENDING`.
- `CLOSED`: failure -> `circuit.consecutiveFailures + 1`; reaching `config.gateways.circuit.failureThreshold` (5) -> `OPEN`, `openedAt`, `nextProbeAt = now + config.gateways.circuit.openMs` (30 s), `reason`, `lastTransitionAt`; open a `GatewayDowntime` (`detectedBy: 'CIRCUIT_BREAKER'`) if none is open. Success -> `consecutiveFailures = 0`.
- Probe (`OPEN` past `nextProbeAt`, or `HALF_OPEN`): success -> `CLOSED`, counters reset, close the downtime (`endedAt`, `durationMs`, `isOpen: false`); failure -> `OPEN` again with a new `nextProbeAt`.
- Log `GATEWAY_CIRCUIT_CHANGED` on every transition. Never throw: catch everything and still return a success result.

**Health check job** (`gateway.health_check`, every `config.gateways.healthCheckIntervalMs`), for every enabled gateway whose client is configured (others are listed in `notConfigured`, not probed) under `lockKey.gatewayProbe(code)`: `client.healthCheck()`. The probing client (`healthMonitor.probeClientFor`): the registered one for a gateway without merchant credentials or with platform keys configured; else the client of one merchant with `ACTIVE`, verified credentials (when the gateway refuses that merchant's keys - `credentialsRejected` - the probe moves on to another merchant, up to 3; a merchant's refused keys never count as a failed probe); else none - the probe is skipped (`{ skipped: true, probe: { healthy: false, error: 'no merchant credentials' } }`, listed in `notConfigured`), the gateway's health is left unchanged (never `DOWN` for want of keys) and `POST /core/gateways/:code/health-check` answers `200` saying so.

- healthy: `health.consecutiveSuccesses + 1`, `consecutiveFailures = 0`, `lastCheckedAt`, `lastUpAt`, `lastLatencyMs`. Status `DOWN` returns to `UP` after 2 consecutive successes (close the downtime). Otherwise `DEGRADED` when the window has `n >= minSamples` and the raw success rate `success / n` is below `config.routing.degradedBelowSuccessRate` (0.7), else `UP`. An `OPEN` circuit past `nextProbeAt` is closed by a healthy probe.
- unhealthy: `consecutiveFailures + 1`, `consecutiveSuccesses = 0`, `lastError`; 2 consecutive failures -> `DOWN`, `lastDownAt`, open a `GatewayDowntime` (`detectedBy: 'HEALTH_CHECK'`).
- Log `GATEWAY_HEALTH_CHANGED` when the status changes. At most one open downtime per gateway (unique partial index on `isOpen`); `failureCount` counts failures observed while it is open.

Manual controls: disabling a gateway (`enabled: false`) is not a downtime. Resetting the circuit sets `CLOSED`, zeroes the counters and closes an open downtime.

**Payments switch - migration at boot** (`migratePaymentsEnabled`, `src/modules/merchant/migration.js`, called by `src/index.js` before the server listens). `MerchantSettings.paymentsEnabled` was stored as `allowPayin` by earlier versions; the field is renamed with its value, so a merchant whose payments were off stays off. Idempotent. The API accepts and returns `paymentsEnabled` only. Activity entries recorded before the rename keep `allowPayin` in their `changes`.

### 12.3 Ledger (ENG-E)

Double-entry, append-only. Every `LedgerTransaction` has lines whose debits equal its credits (the model rejects anything else: `LEDGER_UNBALANCED`); `totalAmount` = sum of debits. Transactions are never updated or deleted; corrections are new transactions of type `ADJUSTMENT`. One currency per transaction (`LEDGER_CURRENCY_MISMATCH`).

Chart of accounts (`LedgerAccountDefinitions`; accounts are created on first use by upserting on `code`):

| Kind | Code (`ledgerAccountCode.*`) | Type | Normal side | Meaning |
|---|---|---|---|---|
| `GATEWAY_RECEIVABLE` | `gateway_receivable:<gatewayCode>:<currency>` | ASSET | DEBIT | money the gateway holds for PayFlow and has not settled yet |
| `MERCHANT_PAYABLE` | `merchant_payable:<merchantId>:<currency>` | LIABILITY | CREDIT | what PayFlow owes the merchant |
| `PLATFORM_REVENUE` | `platform_revenue:<currency>` | REVENUE | CREDIT | PayFlow's fees |
| `PLATFORM_BANK` | `platform_bank:<currency>` | ASSET | DEBIT | settled money in PayFlow's bank account |
| `PLATFORM_EXPENSE` | `platform_expense:<currency>` | EXPENSE | DEBIT | gateway fees the platform absorbed (kept by the gateway on late charges PayFlow reversed) |

Postings (exact; lines with amount 0 are omitted):

| Function | Transaction `type` | `idempotencyKey` | Lines |
|---|---|---|---|
| `postCapture` -> `capture` | `PAYMENT_CAPTURE` | `payment_capture:<paymentId>` | DR `gateway_receivable` `amount` / CR `merchant_payable` `amount` |
| `postCapture` -> `fee` (only when `gatewayFee + platformFee > 0`, else `fee: null`) | `PAYMENT_FEE` | `payment_fee:<paymentId>` | DR `merchant_payable` `gatewayFee + platformFee` / CR `gateway_receivable` `gatewayFee` / CR `platform_revenue` `platformFee` |
| `postRefund` | `REFUND` | `refund:<refundId>` | DR `merchant_payable` `amount` / CR `gateway_receivable` `amount` |
| `postSettlement` (`netAmount > 0`) | `GATEWAY_SETTLEMENT` | `gateway_settlement:<settlementId>` | DR `platform_bank` `netAmount` / CR `gateway_receivable` `netAmount` |
| `postSettlement` (`netAmount < 0`) | `GATEWAY_SETTLEMENT` | same | DR `gateway_receivable` `-netAmount` / CR `platform_bank` `-netAmount` |
| `postSettlement` (`netAmount = 0`) | - | - | nothing posted, `{ transaction: null }` (unless `absorbedFeeAmount > 0`) |
| `postSettlement` with `absorbedFeeAmount > 0` | `GATEWAY_SETTLEMENT` | same | as above for `platform_bank` (`netAmount`); `gateway_receivable` moves by `netAmount + absorbedFeeAmount` instead of `netAmount`; DR `platform_expense` `absorbedFeeAmount` |

Rules: each posting runs in the caller's transaction (`opts.session`; without one it opens its own). **Idempotent on `idempotencyKey`**: when a transaction with the key exists it is returned unchanged and nothing is posted (check first, and also treat a duplicate-key error as "already posted"). In the same transaction each touched account gets `$inc debitTotal / creditTotal / entryCount`, `balance` (`+amount` when the line is on the account's normal side, `-amount` otherwise) and `lastPostedAt`. Set the reference fields of the transaction (`merchantId`, `gatewayCode`, `paymentId`, `refundId`, `settlementId`). Log `LEDGER_POSTED`.

Worked example (INR; card payment of 5,000.00 with a gateway fee of 2.00 % = 10000, platform fee 25 bps = 1250):

| Step | Posting | gateway_receivable | merchant_payable | platform_revenue | platform_bank |
|---|---|---|---|---|---|
| capture 500000 | DR gateway_receivable 500000 / CR merchant_payable 500000 | 500000 | 500000 | 0 | 0 |
| fees | DR merchant_payable 11250 / CR gateway_receivable 10000 / CR platform_revenue 1250 | 490000 | 488750 | 1250 | 0 |
| refund 100000 | DR merchant_payable 100000 / CR gateway_receivable 100000 | 390000 | 388750 | 1250 | 0 |
| settlement (net 390000) | DR platform_bank 390000 / CR gateway_receivable 390000 | 0 | 388750 | 1250 | 390000 |

Check: assets `0 + 390000` = liabilities `388750` + revenue `1250`. The trial balance (sum of all `debitTotal` = sum of all `creditTotal`, per currency) must hold at any time.

### 12.4 Webhooks (ENG-D)

**Outbound (merchant) events.** Event types (`WebhookEventTypes`): `payment.pending`, `payment.authorized`, `payment.captured`, `payment.failed`, `payment.cancelled`, `refund.pending`, `refund.processed`, `refund.failed`, and `webhook.test` (send-test only, not subscribable). An endpoint subscribes to a list of types or to `*` (all).

Envelope = the HTTP body, sent as `application/json`:

```json
{ "id": "evt_9hT...", "type": "payment.captured", "apiVersion": "2026-01", "createdAt": "2026-01-31T09:30:00.000Z",
  "merchantId": "mer_...", "data": { "payment": { "id": "pay_...", "status": "CAPTURED", "amount": 500000 } } }
```

`data` is `{ payment }` for payment events and `{ refund, payment }` for refund events - the public resource shapes of section 14, including `acquirerCode`, `statusCode`, `statusMessage` and `supplierMessage` (the acquirer answer as the status mapping read it, section 8.6). Headers of every delivery:

| Header | Value |
|---|---|
| `X-PayFlow-Event-Id` | envelope `id` (the merchant's dedupe key; identical on every retry and replay) |
| `X-PayFlow-Event-Type` | envelope `type` |
| `X-PayFlow-Delivery-Id` | `whd_...` |
| `X-PayFlow-Attempt` | attempt number, starting at 1 |
| `User-Agent` | `PayFlow-Webhooks/1.0` |

Merchant notifications are unsigned. Use the event ID for deduplication and check the payment or refund through the authenticated API before acting on an event. A merchant whose settings have `permissions.allowStatusCheck: false` cannot do that check (13.15): keep the permission on for merchants that act on notifications.

`dispatchEvent(input, { session })`: find the merchant's `ENABLED` endpoints subscribed to `input.type` (or `*`); for each insert a `WebhookDelivery` (`PENDING`, `payload` = the envelope, `maxAttempts = config.webhooks.maxAttempts`, `nextAttemptAt = now`) and enqueue `webhook.deliver { deliveryId }` - all with the given session. The unique index `(endpointId, eventId)` for non-replays makes a repeated dispatch of the same `eventId` a no-op.

`webhook.deliver` handler (under `lockKey.webhookDelivery(id)`): delivery not `PENDING` / `RETRYING` -> return. Endpoint deleted or `DISABLED` -> `FAILED` (`lastError: 'endpoint disabled'`). Otherwise `DELIVERING`, `POST` the exact stored payload with `fetch` (timeout `config.webhooks.timeoutMs`, no redirects followed), then push an entry to `attempts[]` (`attempt`, `startedAt`, `durationMs`, `statusCode`, `success`, `error`, `responseBody` truncated to 2000 characters):

- 2xx -> `SUCCEEDED`, `deliveredAt`; endpoint `lastSuccessAt`, `lastDeliveryAt`, `consecutiveFailures = 0`.
- anything else (non-2xx, timeout, network error) -> endpoint `lastFailureAt`, `$inc consecutiveFailures`. `attemptCount < maxAttempts` -> `RETRYING`, `nextAttemptAt = now + delay(attemptCount)`, enqueue the next `webhook.deliver` with that delay. Otherwise `FAILED` (log `WEBHOOK_DELIVERY_EXHAUSTED`).
- `delay(n) = min(config.webhooks.retryMaxMs, config.webhooks.retryBaseMs * 2^(n-1))` with +-20 % jitter - with the defaults: 5 s, 10 s, 20 s ... doubling to 2560 s after attempts 1..10, then 1 h after attempts 11..13 (14 attempts in total, over about 4.5 hours, so an outage of a few hours on the merchant's side loses nothing). Deliveries keep the `maxAttempts` they were created with.

URL rules for endpoints: `http` or `https`, at most 2048 characters; `http` and private / loopback hosts are accepted only when `config.webhooks.allowInsecureTargets` (default: `NODE_ENV` development / test; the dev sink lives on localhost). Otherwise (strict) the host is resolved at delivery time and refused when it resolves to a private / loopback address or cannot be resolved (fail closed), and the connection itself is pinned to the vetted addresses (`urlGuard.pinnedLookup`: no DNS rebinding). **Replay** creates a new delivery (`isReplay: true`, `replayOf`, same `eventId` and payload, `attemptCount 0`) and enqueues it; allowed for `SUCCEEDED` and `FAILED` deliveries only (else `409 WEBHOOK_DELIVERY_NOT_REPLAYABLE`). **Send test** dispatches a `webhook.test` event (`data: { message: 'Test event from PayFlow', endpointId }`) to that one endpoint regardless of its subscriptions.

**Inbound (gateway) callbacks.** Clients that support callbacks expose a merchant URL at `POST /webhooks/gateways/:gatewayCode/:merchantId`. Razorpay uses authenticated polling and returns `404 ROUTE_NOT_FOUND` for callbacks. The webhook service verifies supported callbacks before applying them.

1. `GatewayFactory.has(gatewayCode)` else `404 GATEWAY_NOT_FOUND`.
2. The verifying client: on a merchant URL the merchant's own client (section 8.7) - an unknown merchant or one without usable credentials answers exactly like a bad signature (`401 WEBHOOK_SIGNATURE_INVALID`: nothing tells which merchants exist). On a platform URL (`POST /webhooks/gateways/:gatewayCode`) the registered client; for a client that `usesMerchantCredentials` this URL exists only while its platform keys are configured (else `404 ROUTE_NOT_FOUND`, as if the route were removed). `client.verifyCallback(rawBody, signatureHeader, meta)` false -> `401 WEBHOOK_SIGNATURE_INVALID` (log `INBOUND_CALLBACK_REJECTED`; nothing stored).
3. `event = client.parseCallback(rawBody, meta)` (`meta` = `{ eventId, headers }`, only the headers the client declares in `callbackHeaders`); a throw -> `400 VALIDATION_ERROR`. **Scope**: the payment (or the refund's payment) the event is about, found like `applyGatewayEvent` finds it, must belong to the URL's merchant (`MERCHANT_MISMATCH` otherwise); on a platform URL of a merchant-credential client it must have been made with the platform account or before per-merchant accounts (`acquirerAccount` null; `ACCOUNT_MISMATCH` otherwise). An event out of scope is stored `IGNORED` with that reason, answered `200 { status: 'IGNORED' }`, and nothing else happens (no `recordCallback`, no state change). Then `client.recordCallback(event)` (Razorpay: the reported payment / refund is written to `gateway_transactions`, tagged with the merchant; a storage problem is logged, never fatal).
4. Dedupe: insert `InboundGatewayEvent` (`RECEIVED`, unique `(gatewayCode, eventId)`; on a merchant URL `eventId` is `<merchantId>:<the acquirer's event id>` and `merchantId` is set). Duplicate key -> `$inc receivedCount` on the existing one; if it is `PROCESSED` or `IGNORED` return `{ status: 'DUPLICATE', inboundEventId }`; if it is `RECEIVED` / `FAILED` (an earlier try did not finish) continue with it.
5. Apply: `payment.*` -> `paymentService.applyGatewayEvent(event, ctx)`, `refund.*` -> `refundService.applyGatewayEvent(event, ctx)`; any other type (e.g. `razorpay.payment.dispute.created`) -> `IGNORED` with `UNSUPPORTED_EVENT`. The hosted checkout's completion applies the same events, so whichever of the two arrives second is `ALREADY_FINAL` (`IGNORED`).
6. `applied: true` -> `PROCESSED` (`paymentId`, `refundId`, `merchantId`, `processedAt`) -> `{ status: 'PROCESSED' }`. `applied: false` -> `IGNORED` with `error = reason` -> `{ status: 'IGNORED' }`. A throw -> `FAILED` with the message, and the error propagates (`500`; the gateway will redeliver).

HTTP answer: `200` for `PROCESSED`, `DUPLICATE` and `IGNORED` (a gateway must not retry something that was understood).

**Dev sink** (only when `config.isProd` is false; lets a developer see deliveries without a server of their own): `POST /webhooks/sink/:behavior` with `behavior` = `ok` (200), `fail` (500), `slow` (200 after 2 x `config.webhooks.timeoutMs`), `flaky` (500 for attempts 1-2 by `X-PayFlow-Attempt`, then 200). It verifies nothing and stores nothing; it answers `{ received: true, eventId, attempt }` in the envelope.

### 12.5 Settlements (ENG-E)

A settlement is the gateway paying PayFlow what it holds: captured payments minus gateway fees minus refunds, for one gateway and one currency. Admin only.

`settlementService.generateSettlement({ gatewayCode, currency = 'INR', periodEnd = now }, ctx)` under `lockKey.settlement(gatewayCode)`:

1. Select `gateway_transactions` of that gateway and currency with `settlementId: null` and `kind: 'PAYMENT'`, `status: 'CAPTURED'`, `capturedAt < periodEnd` - plus `kind: 'REFUND'`, `status: 'PROCESSED'`, `processedAt < periodEnd`. None -> `422 NOTHING_TO_SETTLE`.
2. One transaction: insert the `Settlement` (`GENERATED`, `reference` = `STL-<GATEWAY CODE UPPERCASE>-<YYYYMMDD>-<4 digits>`, `periodStart` = earliest item time, `periodEnd`), one `SettlementItem` per gateway transaction (`kind`, `amount`, `fee`, `net`: payment `net = amount - fee`, refund `net = -amount`), set `settlementId` / `settledAt` on those gateway transactions, totals `grossAmount` (sum of payment amounts), `feeAmount`, `refundAmount`, `netAmount = grossAmount - feeAmount - refundAmount`, `paymentCount`, `refundCount`; `absorbedFeeAmount` (fees of payment rows whose payment is `FAILED` / `CANCELLED`: late charges PayFlow never booked and reversed); `ledgerService.postSettlement({ settlementId, gatewayCode, currency, netAmount, absorbedFeeAmount }, { session })`; then `status: 'POSTED'`, `ledgerTransactionId`, `postedAt`.
3. Log `SETTLEMENT_GENERATED`; activity `settlement.generated`.

The unique index on `SettlementItem.gatewayTransactionId` guarantees that a gateway transaction is settled once. (Settlement writes only the two settlement fields of `gateway_transactions`; everything else in it comes from the acquirer through `gatewayTransactionDBO`, section 12.6.) With Razorpay the amounts and fees settled are the ones Razorpay reported (`fee` includes GST; `tax` holds the GST part).

### 12.6 Gateway transaction sync (ENG-E)

Keeps `gateway_transactions`, the records settlements are generated from, up to date with what the acquirers report - including fees, taxes and refunds they report after the capture. Service: `syncGatewayTransactions` (`src/modules/settlement/transactionSync.js`). It has no HTTP endpoint: the recurring job `reconciliation.sync_transactions` (section 11) runs it every hour for the last 48 hours. It takes no lock: the writes merge, so an overlapping run cannot undo a newer state. (Reconciliation runs, reports and discrepancies were removed in December 2026.)

`gateway_transactions` rows are written only from the acquirer's answers (`src/database/dbo/gatewayTransactionDBO.js`: `recordOrder`, `recordPayment`, `recordRefund` - statuses never move backwards, growing amounts keep their maximum, a second live charge of one order gets its own row). The sync calls `client.syncTransactions` for every gateway (Razorpay: `GET /payments` + `GET /refunds`). For a gateway whose merchants bring their own accounts (Razorpay) it runs once per merchant with `ACTIVE`, verified credentials, with that merchant's client, and the rows are tagged with the merchant (`merchantId`). Platform keys are never used for it.

**Refunds made outside PayFlow** (in the acquirer's own dashboard) are settled like any other, but PayFlow has no Refund for them: the payment's refundable amount and the ledger do not include them. The first sync that reads one as processed for a known payment writes one payment event `EXTERNAL_REFUND_DETECTED` (`data: { gatewayRefundRef, amount, currency }`) and a warning log line of the same name, and stamps `externalReportedAt` on the row in the same transaction. PayFlow's own reversals of late charges (`reversal: true`) are not reported. Nothing is booked from it.

Result (stored as the job's result): `{ periodStart, periodEnd, results: [{ gatewayCode, status, payments?, refunds?, requests?, reason?, merchants? }] }`. `status` is `SYNCED`, `SKIPPED` (no client, not configured, sync not supported, or no merchant credentials - `reason`) or `FAILED` (`reason`; with merchant accounts: at least one account could not be read, the others are still synced). A failure is logged as `GATEWAY_SYNC_FAILED` and never stops the other gateways or merchants.

---

## 13. REST API

Conventions for this whole section:

- Paths are complete (mount included). Routers declare them relative to their mount (section 1.1).
- **Auth** column: `key` = MID + merchant secret (`validateMerchant`, section 4.6); `ALL` (super_admin, admin, merchant) / `STAFF` (super_admin, admin) / `SUPER` (super_admin) = JWT + `requireRole(RoleSets.X)`; `public` = none. `+scope` = also `requireMerchantScope` (staff must select a merchant with `X-Merchant-Id`, else `400 MERCHANT_REQUIRED`).
- **Idem** = the route uses `idempotency()`.
- Every endpoint can answer `400 VALIDATION_ERROR`, `401` (authentication), `403 FORBIDDEN` (role / other merchant), `429 RATE_LIMITED`, `500 INTERNAL_ERROR`; only the additional, endpoint-specific errors are listed.
- A resource of another merchant is always `404 NOT_FOUND` (`details: { resource, id }`).
- Responses use the envelope of section 4.1; "-> Payment" means `data` is the resource shape of section 14; "-> Payment[]" means a paginated list (`pagination` block, query parameters of section 4.5 plus the listed filters).
- Request bodies reject unknown fields. Optional fields are marked `?`.

### 13.1 Auth - `/core/auth` (ENG-A)

| Method + path | Auth | Request | Success | Errors |
|---|---|---|---|---|
| `POST /core/auth/login` | public, `authRateLimiter` | `{ email, password }` | `200` -> AuthSession | `401 INVALID_CREDENTIALS`, `403 USER_DISABLED`, `403 MERCHANT_SUSPENDED` |
| `POST /core/auth/refresh` | public, `authRateLimiter` | `{ refreshToken }` | `200` -> AuthSession | `401 INVALID_TOKEN`, `401 TOKEN_EXPIRED`, `403 USER_DISABLED` |
| `POST /core/auth/logout` | ALL | - | `200`, `data: null` | |
| `GET /core/auth/me` | ALL | - | `200` -> `{ user, merchant, permissions }` | |
| `POST /core/auth/change-password` | ALL | `{ currentPassword, newPassword }` | `200` -> `{ tokens }` | `401 INVALID_CREDENTIALS` (wrong current password), `403 FORBIDDEN` (Super Admin) |

AuthSession:

```json
{ "user": { "id": "usr_...", "email": "owner@demo.payflow.local", "name": "Demo Owner", "role": "merchant",
            "merchantId": "mer_demo000000000000000001", "status": "ACTIVE", "lastLoginAt": "2026-01-31T09:30:00.000Z",
            "createdAt": "...", "updatedAt": "..." },
  "merchant": { "id": "mer_demo000000000000000001", "name": "Demo Store", "slug": "demo-store", "status": "ACTIVE" },
  "tokens": { "tokenType": "Bearer", "accessToken": "eyJ...", "refreshToken": "eyJ...", "expiresIn": 3600, "refreshExpiresIn": 604800 },
  "permissions": [ { "parentLabel": "Payments", "childLabel": "Transactions", "canView": true, "canWrite": true } ] }
```

`merchant` is `null` for an admin. Register: `merchantName` 2-120 characters (slug derived from it, made unique with a numeric suffix), `name` 1-120, password rules of section 10; creates Merchant + MerchantSettings (defaults) + owner user. Tokens are returned in the body only (no cookies).

### 13.2 Merchants - `/core/merchants` (ENG-A)

| Method + path | Auth | Request | Success | Errors |
|---|---|---|---|---|
| `GET /core/merchants` | STAFF | filters `status`, `q` (name, slug, contactEmail); sort `createdAt`, `name` | -> Merchant[] | |
| `POST /core/merchants` | STAFF | `{ name, contactEmail, legalName?, website?, businessType?, firstUser: { email, name, password } }` | `201` -> `{ merchant, settings, user, credentials: { mid, secret } }`, header `Cache-Control: no-store` | `409 EMAIL_ALREADY_EXISTS` (first user's email), `409 CONFLICT` (slug) |
| `GET /core/merchants/:merchantId` | ALL, `scopeToMerchantParam` | - | -> Merchant (with `settings`) | `404` |
| `PATCH /core/merchants/:merchantId` | STAFF, `scopeToMerchantParam` | any of `{ name, legalName, website, businessType, contactEmail }` | -> Merchant | `404` |
| `PATCH /core/merchants/:merchantId/status` | STAFF | `{ status, reason? }` - `status` is `ACTIVE` or `SUSPENDED` | -> Merchant | `404` |
| `GET /core/merchants/:merchantId/settings` | ALL, `scopeToMerchantParam` | - | -> MerchantSettings | `404` |
| `PATCH /core/merchants/:merchantId/settings` | STAFF, `scopeToMerchantParam` | partial MerchantSettings (below) | -> MerchantSettings | `404`, `422 UNPROCESSABLE` (inconsistent values) |
| `GET /core/merchants/:merchantId/credentials` | STAFF, `scopeToMerchantParam` | - | -> `{ mid, secretAvailable, createdAt, lastUsedAt }` (nothing of the secret; dates `null` when there is no active secret) | `404 MERCHANT_NOT_FOUND` |
| `POST /core/merchants/:merchantId/credentials/reveal` | STAFF, `scopeToMerchantParam` | - | `200` -> `{ secret }`, header `Cache-Control: no-store` | `404 MERCHANT_NOT_FOUND`, `404 MERCHANT_SECRET_UNAVAILABLE`, `429 RATE_LIMITED` (20 per user in 15 minutes) |
| `GET /core/merchants/:merchantId/acquirers` | STAFF, `scopeToMerchantParam` | - | -> `{ paymentsEnabled, acquirers: MerchantAcquirer[] }` (below) | `404 MERCHANT_NOT_FOUND` |
| `PUT /core/merchants/:merchantId/acquirers` | STAFF, `scopeToMerchantParam` | `{ paymentsEnabled?, acquirers: [{ title, gatewayCode, priority, active?, allowRefund?, sessionTimeout?, credentials? }] }` - replaces the list | -> as GET | `400 VALIDATION_ERROR`, `404 MERCHANT_NOT_FOUND`, `409 CONCURRENT_MODIFICATION`, `409 ACQUIRER_ACCOUNT_IN_USE`, `422 GATEWAY_CREDENTIALS_REJECTED`, `503 GATEWAY_UNAVAILABLE` |
| `GET /core/merchants/:merchantId/payment-methods` | STAFF, `scopeToMerchantParam` | - | -> MerchantPaymentMethods (below) | `404 MERCHANT_NOT_FOUND` |
| `PUT /core/merchants/:merchantId/payment-methods` | STAFF, `scopeToMerchantParam` | `{ card: { enabled }, upi: { enabled }, netbanking: { enabled, banks? }, wallet: { enabled, wallets? } }` - full replace | -> MerchantPaymentMethods | `400 VALIDATION_ERROR`, `404 MERCHANT_NOT_FOUND`, `409 RESOURCE_LOCKED` |
| `GET /core/merchants/:merchantId/monitoring-rules` | STAFF, `scopeToMerchantParam` | - | -> `{ monitoringRules, updatedAt }` (below) | `404 MERCHANT_NOT_FOUND` |
| `PUT /core/merchants/:merchantId/monitoring-rules` | STAFF, `scopeToMerchantParam` | `{ monitoringRules: { whitelistIps?, blockedEmails?, blockedPhones?, blockedVpas?, blockedDomains?, allowedCurrencies? } }` - full replace | -> as GET | `400 VALIDATION_ERROR`, `404 MERCHANT_NOT_FOUND`, `409 RESOURCE_LOCKED` |
| `GET /core/merchants/:merchantId/velocity-limits` | STAFF, `scopeToMerchantParam` | - | -> `{ velocityLimits, usage, timezone, updatedAt }` (below) | `404 MERCHANT_NOT_FOUND` |
| `PUT /core/merchants/:merchantId/velocity-limits` | STAFF, `scopeToMerchantParam` | `{ velocityLimits: { active, periods?, perTransaction? } }` - full replace | -> as GET | `400 VALIDATION_ERROR`, `404 MERCHANT_NOT_FOUND`, `409 RESOURCE_LOCKED` |

Settings body (every field optional; nested objects are merged field by field): `{ defaultCurrency, captureMode, routing: { fallbackEnabled, maxAttempts (1-3) }, limits: { minAmount, maxAmount }, pricing: { platformFeeBps, platformFeeFixed }, permissions: { allowRefund, allowStatusCheck }, contacts: [{ name, phone?, email }] }` (`contacts` replaces the whole list, at most 20). `pricing` may be changed by an admin only (`403` otherwise). `routing.enabledGateways`, `routing.defaultStrategy`, `routing.weights` and `paymentsEnabled` are refused (`400`): the acquirer list decides which gateways the merchant is routed to, and in which order (section 12.2). `limits.minAmount <= limits.maxAmount`. Suspending a merchant makes its merchant API calls and users fail authentication at once (`403 MERCHANT_SUSPENDED`).

**Onboarding and credentials.** `POST /core/merchants` (`provisionMerchant(input, ctx, { fixedSecret? })`) creates, in one transaction: the merchant, its default MerchantSettings, the first user (`firstUser`, required, role `merchant`) and the merchant secret (an ApiKey named `"Merchant secret"`), with activity entries `merchant.created` and `user.created`. The merchant's **MID** is its id (`mer_...`). The response carries the plain secret; staff can view it again later (below). `fixedSecret` (a known `pf_sk_...` value, used by the seed) is refused under production (`config.isProd`).

**One secret per merchant.** It is issued once, with the merchant, and cannot be regenerated, replaced or revoked through the API; suspending the merchant blocks its use. The unique partial index on `api_keys` (`merchantId` where `status: ACTIVE`) makes the database refuse a second active key.

**Viewing the secret.** `ApiKey` holds the SHA-256 of the secret (authentication only) and an encrypted copy, `sealedSecret` (AES-256-GCM with `GATEWAY_CREDENTIALS_KEY`, bound to the merchant by the AAD `merchant-secret|<merchantId>`).

- `GET .../credentials` answers `secretAvailable: true` only when the stored copy opens. No part of the secret is returned.
- `POST .../credentials/reveal` returns the plain secret. Every view is first written to the activity log (`merchant.secret_viewed`, resource `Merchant`, `metadata: { apiKeyId }`, never the secret); when that entry cannot be written, the secret is not returned.
- **Capture**: a secret issued before copies were stored has none. It is stored when the merchant next authenticates successfully on the merchant API (`validateMerchant`; not awaited, replaces only the missing or unreadable copy it read; a failure is logged as `MERCHANT_SECRET_NOT_STORED` and does not affect the request). Until then `secretAvailable` is `false` and reveal answers `404 MERCHANT_SECRET_UNAVAILABLE`.
- A copy that cannot be opened (another `GATEWAY_CREDENTIALS_KEY`, damaged data) also counts as unavailable and is logged as `MERCHANT_SECRET_UNREADABLE`. Authentication still works, and the next successful one replaces the copy.

`/core/api-keys` was removed (`404 ROUTE_NOT_FOUND`); merchant users see their MID, never the secret.

**Merchant acquirers** (spec §8; service `src/modules/merchant/acquirers.js`, store `merchant_gateway_credentials`). Each merchant has an acquirer list, as the reference panel's merchant `acquirers`: one entry per gateway with a title, a priority, a status, the merchant's own credentials, a session timeout and the Allow Refund permission. There is no platform default and no fallback to another merchant's keys. Staff only (merchant users get `403`). The list is read and saved whole. It replaced the per-gateway `/core/merchants/:merchantId/gateway-credentials` endpoints (removed: `404 ROUTE_NOT_FOUND`) and the merchant setting `routing.enabledGateways` (the panel's "use for routing" switch).

- **MerchantAcquirer**: `{ title, gatewayCode, gatewayName, priority, active, allowRefund, sessionTimeout, credentials, hints, secretsStored, verifiedAt, updatedAt, webhookUrl }`, sorted by `priority`. `webhookUrl` is the callback URL for supported integrations and `null` for Razorpay. `active` = `status === 'ACTIVE'`. `credentials` = the public fields of the gateway's configured `credentialFields` in plain text (`null` when unset). `hints` = every secret field: `"•••• " + last 4 characters`, or `null` when it is not stored or shorter than 12 characters (`HINT_MIN_SECRET_LENGTH`: the last 4 characters of a short secret would disclose most of it; no minimum length is imposed on secrets). `secretsStored` = the secret fields that have a value. The credential fields of each gateway come from `GET /core/gateways/integrations` (`credentialFields`). A secret value is never in a response, an error, a log line or an activity entry.
- **PUT body**: `paymentsEnabled` (boolean, optional; stored in MerchantSettings) and `acquirers` (at most 50). Each entry: `title` (1-100 characters, no `{ } [ ]`), `gatewayCode` (a registered gateway, one entry per code), `priority` (integer 1-999, unique), `active` (default `true`), `allowRefund` (default `true`), `sessionTimeout` (whole minutes 0-1440, default `0`), `credentials` (string values of at most 4096 characters each - long enough for a PEM key; line breaks inside a value are kept (the panel's credential inputs are single-line, so a multi-line value such as a PEM key must be sent through the API), leading and trailing blanks trimmed; at most 20 keys). Unknown keys are refused. Issues have paths such as `acquirers.1.priority`, `acquirers.0.gatewayCode`, `acquirers.0.credentials.keyId`.
- **Credentials**: checked per entry against each field's `required` / `pattern`, unknown fields refused, then the client's `checkCredentials()` (Razorpay: a `rzp_live_` key id is refused unless `RAZORPAY_ALLOW_LIVE`) - `400 VALIDATION_ERROR`, messages never repeat a value. Public fields are taken as sent (blank or omitted = unset). A blank or omitted **secret keeps the stored one** (an error when none is stored and the field is required).
- **Verification**: an entry whose credentials are new or changed, or whose stored credentials were never verified (`verifiedAt: null`), is verified with the acquirer before anything is written (`verifyCredentials()`; Razorpay `GET /v1/payments?count=1`); unchanged, verified entries are not called again. Rejected -> `422 GATEWAY_CREDENTIALS_REJECTED` `details: { gatewayCode, reason, index, issues: [{ path: 'acquirers.<i>.credentials', message }] }`; unreachable -> `503 GATEWAY_UNAVAILABLE` `details: { gatewayCode, reason, index }`. Nothing is saved on any error. A gateway without merchant accounts has nothing to verify (`verifiedAt` = save time). An entry of a **credentials-only acquirer** (section 13.6) is the exception: there is no integration to verify against, so its values are stored (secrets sealed) without any call, `verifiedAt` stays `null` on every save, and the entry is therefore never routable (`NO_MERCHANT_ACQUIRER`) and never used by the health probe or the transaction sync; saving it again unchanged writes nothing.
- **Concurrent saves**: the list is read again inside the write transaction; when another save changed it since this request read it (a blank secret would bring back the old one), the answer is `409 CONCURRENT_MODIFICATION` and nothing is saved.
- **Account in use**: removing an entry, or changing its account (another fingerprint, section 8.7; Razorpay: another key id, also a regenerated key of the same Razorpay account), answers `409 ACQUIRER_ACCOUNT_IN_USE` `details: { gatewayCode, openPayments, pendingRefunds, openCharges }` while `CREATED`, `PENDING` or `AUTHORIZED` payments or `PENDING` refunds of the merchant were made with the stored account, or (`openCharges`) a charge made with it still has to be given back: a `payment.reverse_late_charge` job that is not finished (`DEAD` too: a sync of the payment starts it again) or an unresolved attempt with a live `payment.resolve_timeout` job. Closed payments that are only watched for a late charge (24 hours) do not block: their number is logged as a warning and kept in the activity entry (`metadata.closedPaymentsStillWatched`), and a charge that appears on the old account afterwards must be refunded there by hand. Nothing is saved; the first such entry is reported. A new secret for the same account, other settings and switching the entry off stay allowed.
- **Writes**: one transaction - every new or changed entry is upserted (secrets sealed with AAD `merchantId|gatewayCode`, hints recomputed), entries left out of the list are deleted, `paymentsEnabled` is stored - with one activity entry `merchant.acquirers_updated` (resource `Merchant`, `changes: { before, after }` = `{ paymentsEnabled, acquirers }` with public values and `secretsStored` only, `metadata: { saved, removed, changedFields: { <gatewayCode>: [field names] } }`). A PUT that changes nothing writes nothing. Then (after the commit) `onCredentialsChanged` fires for every saved entry and every removed entry, which drops the merchant's cached clients (section 8.7): the next payment uses the new list at once. The response is the list as GET, message `Acquirers saved`.
- **Routing** (section 12.2): a merchant's payments go only to its `ACTIVE` entries with `verifiedAt` set, ordered by the entry's `priority` where strategies use priority; smart routing rules (forced / blocked / preferred gateways, strategies) apply on top. Otherwise the gateway is rejected with `NO_MERCHANT_ACQUIRER`; with `paymentsEnabled: false` every gateway is. A merchant without a usable entry gets payments that fail with `NO_GATEWAY_AVAILABLE`.
- **Allow Refund**: creating a refund (`/api/v1` and `/core`) on a payment whose merchant entry for `payment.gatewayCode` has `allowRefund: false` -> `409 REFUND_NOT_ALLOWED` `details: { gatewayCode, reason: 'ACQUIRER_REFUND_DISABLED' }`. A payment whose entry was removed since is not blocked.
- **Session timeout**: `sessionTimeout` minutes (0 = PayFlow's default, 15) is how long the hosted checkout link and a `PENDING` payment stay open for payments on this gateway. It is copied onto a payment when the payment becomes `PENDING` on the gateway (`sessionTimeoutSec`, `pendingExpiresAt`; section 8.5): the checkout link then expires at `pendingExpiresAt`, the same moment the payment expires (voided at the gateway, then `FAILED` `PENDING_EXPIRED`; twice as long while the customer is still paying). With 0 both keep the defaults: the link `CHECKOUT_TOKEN_TTL_SEC` after it is issued, the payment `PAYMENT_PENDING_MAX_AGE_MS` after `createdAt`. A change applies to payments that become `PENDING` afterwards, never to payments already in flight. The hosted checkout page shows no countdown.
- **Internal service API** (not reachable over HTTP): `replaceAcquirers(merchantId, input, ctx, { verify = true })` - `verify: false` (seed, with the Razorpay mock's account) trusts the values (`verifiedAt` = save time) without calling the acquirer, and throws under production (`config.isProd`); `findAcquirer(merchantId, gatewayCode)`; `onCredentialsChanged(listener)` -> unsubscribe, called with `{ merchantId, gatewayCode }` (drops cached clients); `migrateAcquirerEntries()` (boot). Secrets are decrypted for calls only by `gateways/merchantClients.js` (section 8.7); this module exposes no decrypting reader.
- **Migration at boot** (`src/index.js`): entries without a title or priority get them (see the model); for every merchant whose `routing.enabledGateways` was not empty, its ACTIVE entries for gateways not in that list become `DISABLED` (what the switch did), then the field is removed from every settings document.

**Merchant payment methods** (Bank Services of the reference panel; service `src/modules/merchant/paymentMethods.js`, stored on `MerchantSettings.paymentMethods`). Staff only (merchant users get `403`).

- **MerchantPaymentMethods**: `{ card: { enabled }, upi: { enabled }, netbanking: { enabled, banks: 'all' | [codes] }, wallet: { enabled, wallets: 'all' | [codes] }, updatedAt }`. Default for every merchant, existing and new (also a settings document saved before the field existed): every method enabled, `banks` / `wallets` = `"all"`, `updatedAt: null`. `"all"` = every active master of the kind.
- **PUT** replaces the whole configuration. The four keys and each `enabled` are required; `banks` / `wallets` are `"all"` or an array of master codes (trimmed, upper-cased, `[A-Z0-9_.-]{1,40}`, unique, at most 500; an omitted list is `"all"`, `[]` = none). Each code must be a master of its kind (`banks` / `wallets`), active or not. Issues: `netbanking.banks.<i>` / `wallet.wallets.<i>` (malformed, repeated or unknown code), `netbanking.banks` (neither `"all"` nor an array, or over 500). The write holds `lockKey.paymentMethods()` (also taken by master renames; busy > 5 s -> `409 RESOURCE_LOCKED`). Activity `merchant.payment_methods_updated` (resource `MerchantSettings`, `changes: { before, after }` without `updatedAt`).
- `PATCH .../settings` refuses `paymentMethods` (`400`): only this PUT writes it. `GET .../settings` shows it as stored.
- **STORED ONLY** (decision of 2026-12-18): payment creation and routing never read them - no `422` at creation, no routing rejection by bank or wallet, `methodDetails.bankCode` / `walletProvider` stay free text. The hosted checkout uses them to narrow the acquirer's page (section 13.18, built on `getMerchantPaymentMethods`).
- **Internal service API**: `getMerchantPaymentMethods(merchantId, { session? })` -> the MerchantPaymentMethods shape (defaults when nothing is stored, also for an unknown merchant id; read fresh, no cache); `normalizePaymentMethods(stored)`. A bank / wallet is allowed by the merchant when its method is `enabled` and its list is `"all"` or contains the master code.

**Merchant risk controls** (Velocity & Monitoring of the reference panel; service `src/modules/merchant/riskSettings.js`, collection `merchant_risk_settings`; enforcement section 8.9). Staff only (merchant users get `403`, also for their own merchant). Nothing saved = no rules, limits off. Each PUT replaces its whole object, holds `lockKey.merchantRiskSettings(merchantId)` (busy > 5 s -> `409 RESOURCE_LOCKED`) and writes one activity entry (resource `MerchantRiskSettings`, `changes: { before, after }` = the whole object without `updatedAt` / `updatedBy`; no secrets are involved). The other object is never touched.

- **Monitoring rules** - GET / PUT data: `{ monitoringRules: { whitelistIps: [{ value, rangeEnd, active }], blockedEmails: [string], blockedPhones: [string], blockedVpas: [string], blockedDomains: [string], allowedCurrencies: [Currency] }, updatedAt }` (`updatedAt` = last PUT, `null` before). PUT body `{ monitoringRules: {...} }`: every list optional (omitted = `[]`), at most 500 entries each (`MAX_RULE_LIST`). Normalised before storing: IPv4 to its canonical dotted form (IPv6 and CIDR are refused; `rangeEnd` optional, `null` or equal to `value` = the single address, below `value` -> issue `monitoringRules.whitelistIps.<i>.rangeEnd`; `active` default `true`); email trimmed, lower case, a valid address; phone: digits, spaces and `+ - ( ) .` only, reduced to its 7-15 digits; UPI ID trimmed, lower case, `name@handle`; domain: scheme, leading `@`, `www.`, path, port and trailing dot removed, lower case, a host name with at least two labels; currency upper case, one of `Currency`. An entry that repeats an earlier one of the same list AFTER normalisation (whitelist: same `value` and range; `active` ignored) -> `400 VALIDATION_ERROR`, issue path `monitoringRules.<list>.<i>` of the later one (DEVIATION from the plan's "409 on duplicates": duplicates are a validation issue so the panel can point at the row). Malformed values: issue paths `monitoringRules.<list>.<i>` (`.value` / `.rangeEnd` / `.active` for the whitelist). Unknown keys at any level are refused. Activity `merchant.monitoring_rules_updated`, message `Monitoring rules saved`.
- **Velocity limits** - GET / PUT data: `{ velocityLimits: { active, currency, periods: { daily, weekly, monthly, quarterly, halfYearly, yearly }, perTransaction: { card, upi, wallet, netbanking } }, usage: { <period>: { used, limit, threshold, windowStart, windowEnd } }, timezone: 'Asia/Kolkata', updatedAt }`. Every entry is `{ threshold, limit }` in minor units of `currency`, `0` = none. `currency` is read only: set to the merchant's `defaultCurrency` at every PUT (before the first save, GET shows the current `defaultCurrency`); sending it -> `400` (`velocityLimits.currency`). `usage` = the current window totals in `currency` exactly as enforcement counts them (section 8.9), computed for every period whether limits are on or not. PUT body `{ velocityLimits: { active (required boolean), periods?, perTransaction? } }`: omitted periods, methods, `threshold` or `limit` = `0`; amounts are non-negative integers up to `MAX_AMOUNT`; `threshold > limit` while both are above 0 -> issue `velocityLimits.<periods|perTransaction>.<key>.threshold`. Activity `merchant.velocity_limits_updated`, message `Velocity limits saved`.
- **Internal service API**: `loadRiskSettings(merchantId)` -> `{ monitoringRules, velocityLimits }` (normalised, defaults when nothing is stored); `periodUsage(merchantId, currency, now?)` -> `{ <period>: { used, windowStart, windowEnd } }`; `normalizeMonitoringRules(stored)`, `normalizeVelocityLimits(stored)`.

### 13.3 Users - `/core/users` (ENG-A)

For merchant users only, POST and PATCH accept `merchantAccess: { role: "ADMIN" | "USER", permissions: string[] }`. The outer role stays `merchant`. ADMIN gets every merchant permission within one merchant. USER gets the dashboard and selected permissions. The first user created with a merchant is ADMIN. New additional users default to USER with an empty list. Legacy accounts without this field retain all merchant permissions. PATCH replaces the entire object when supplied. Access changes invalidate existing sessions.

The unique permission keys are `transactions` (includes test payments, capture, cancellation and sync), `refunds` (view the refunds of a payment; issuing one also requires `transactions`), `webhooks` (endpoints and deliveries), `ledger` (ledger entries), and `settings` (read merchant profile and payment configuration). Unavailable operations return 403. Dashboard summaries and personal account controls remain available.

| Method + path | Auth | Request | Success | Errors |
|---|---|---|---|---|
| `GET /core/users` | STAFF | filters `role`, `status`, `q` (name, email); sort `createdAt`, `name`, `email` | -> User[] | |
| `POST /core/users` | STAFF | `{ email, name, role, password, merchantId?, merchantAccess? }` | `201` -> User | `409 EMAIL_ALREADY_EXISTS`, `400 VALIDATION_ERROR` (merchant user without `merchantId`, staff user with one), `403` (staff role by an admin), `404 MERCHANT_NOT_FOUND`, `409 MERCHANT_SUSPENDED` |
| `GET /core/users/:userId` | STAFF | - | -> User | `404` |
| `PATCH /core/users/:userId` | STAFF | any of `{ name, role, status, merchantAccess }` | -> User | `404`, `409 LAST_SUPER_ADMIN`, `403` (staff user, or staff target role, by an admin), `422` (staff <-> merchant role) |
| `POST /core/users/:userId/reset-password` | STAFF | `{ newPassword }` | -> User | `404`, `403` (staff user by an admin) |
| `DELETE /core/users/:userId` | STAFF | - | `200` -> `{ id }` | `404`, `409 LAST_SUPER_ADMIN`, `403` (staff user by an admin) |

Staff only (merchant users get `403` at the route). Only `admin` and `merchant` may be assigned. Assigning `super_admin` or resetting its password returns `403 FORBIDDEN`. `merchantId` is required for role `merchant` (an existing, ACTIVE merchant) and forbidden for `super_admin` / `admin`; it cannot be changed afterwards. Creating, updating, resetting the password of or deleting a user whose current or target role is staff needs a super admin (`403 FORBIDDEN` for an admin). The Super Admin cannot be demoted, disabled or deleted (`409 LAST_SUPER_ADMIN`). A selected merchant (`X-Merchant-Id`) narrows list and reads to that merchant's users. Changing `status` to `DISABLED`, a role change and a password reset `$inc tokenVersion`.

### 13.4 API keys - removed

`/core/api-keys` no longer exists. A merchant has exactly one secret, issued at onboarding; staff can view it: `GET /core/merchants/:merchantId/credentials` and `POST /core/merchants/:merchantId/credentials/reveal` (section 13.2).

### 13.5 Activity log - `/core/activity-logs` (ENG-A)

| Method + path | Auth | Request | Success |
|---|---|---|---|
| `GET /core/activity-logs` | STAFF | filters `action` (csv), `resourceType`, `resourceId`, `actorId`, `q` (description); sort `createdAt` | -> ActivityLog[] |
| `GET /core/activity-logs/:activityId` | STAFF | - | -> ActivityLog (`404`) |

Owners see the entries of their merchant; an unscoped admin sees everything, including entries without a merchant (gateway changes, settlements).

### 13.6 Gateways - `/core/gateways` (ENG-B)

Gateways are platform-wide (not merchant-scoped). Everybody may read; only admins change. Each Gateway resource carries `configuration` (`{ configured, status, mode, reason }` - whether its client has credentials; never a secret). The simulator-control endpoints were removed (the simulated gateways are a test fixture, section 12.1).

| Method + path | Auth | Request | Success | Errors |
|---|---|---|---|---|
| `GET /core/gateways/options` | ALL | - (not paginated, ordered by `priority`; registered before `/:gatewayCode`) | `200` -> `[ { code, name, enabled } ]` - exactly these three keys, for gateway pickers of every role | |
| `GET /core/gateways/integrations` | STAFF | - (not paginated, ordered by `code`; registered before `/:gatewayCode`) | `200` -> `[ { code, name, usesMerchantCredentials, credentialFields, statusCodes } ]`, one per registered gateway client | |
| `GET /core/gateways` | STAFF | - (not paginated: `data` is the full array, ordered by `priority`) | -> Gateway[] | |
| `POST /core/gateways` | SUPER | `{ code, name, description? (''), extraCredentialFields? ([]) }` - `code` trimmed, lower-cased, `^[a-z][a-z0-9_]{1,39}$`, not a reserved word (`options`, `integrations`, `registered`, `configured`, `constructor`); `name` 1-80; `description` max 300; `extraCredentialFields` as in PATCH (max 20). Unknown keys refused | `201` "Gateway created" -> Gateway (with `configuration`, as GET one): `credentialsOnly: true`, `enabled: false`, `priority: 100`, no methods, currencies or fees | `400 VALIDATION_ERROR` (field definitions: `issues[].path` = `extraCredentialFields`), `409 GATEWAY_ALREADY_EXISTS` |
| `GET /core/gateways/:gatewayCode` | STAFF | - | -> Gateway | `404 GATEWAY_NOT_FOUND` |
| `PATCH /core/gateways/:gatewayCode` | SUPER | any of `{ name, description, enabled, priority, supportedMethods, supportedCurrencies, fees: { card, upi, netbanking, wallet }, limits: { minAmount, maxAmount } }` | -> Gateway | `404 GATEWAY_NOT_FOUND` |
| `POST /core/gateways/:gatewayCode/health-check` | SUPER | - | -> `{ gateway: Gateway, probe: { healthy, latencyMs, error } }` | `404` |
| `POST /core/gateways/:gatewayCode/circuit/reset` | SUPER | - | -> Gateway | `404` |
| `GET /core/gateways/:gatewayCode/metrics` | STAFF | `windowMinutes?` (5-1440, default 60), `method?` | -> GatewayMetrics | `404` |
| `GET /core/gateways/:gatewayCode/downtimes` | STAFF | filter `isOpen`; `from` / `to` on `startedAt`; sort `startedAt` | -> GatewayDowntime[] | `404` |
| `GET /core/gateways/:gatewayCode/transactions` | STAFF | filters `kind`, `status`, `paymentId`, `settled` (bool) | -> GatewayTransaction[] | `404` |
| `GET /core/gateways/:gatewayCode/status-mapping` | STAFF | - | `200` -> GatewayStatusMappingResource | `404 GATEWAY_NOT_FOUND` |
| `PUT /core/gateways/:gatewayCode/status-mapping` | SUPER | `{ mappings: [ { acquirerCode, transactionCode?, statusCode, description? } ] }` (0-500 rows) | `200` -> GatewayStatusMappingResource | `400 VALIDATION_ERROR`, `404 GATEWAY_NOT_FOUND`, `409 RESOURCE_LOCKED` |
| `GET /core/gateways/:gatewayCode/services` | STAFF | - | `200` -> GatewayServicesResource | `404 GATEWAY_NOT_FOUND` |
| `PUT /core/gateways/:gatewayCode/services` | SUPER | `{ services: { card?: { enabled }, upi?: { enabled }, netbanking?: { enabled?, banks? }, wallet?: { enabled?, wallets? } } }` - partial per service | `200` -> GatewayServicesResource | `400 VALIDATION_ERROR`, `404 GATEWAY_NOT_FOUND`, `409 RESOURCE_LOCKED`, `422 UNPROCESSABLE` (enabling a method whose fee is `null`) |

Validation: rates are numbers 0..1 and `pendingRate + timeoutRate <= 1`; `latencyMinMs <= latencyMaxMs` (0..60000); a fee is `{ percentBps: 0..10000, fixed: >= 0 }` or `null` (method not offered); `priority` integer >= 1; `limits.minAmount <= limits.maxAmount`. `fees` and `limits` merge per key. The manual health check runs the same probe as the job (section 12.2) and updates `health`. Every change writes an activity entry.

Status mapping: every registered client that declares a `defaultStatusMapping` gets it seeded at boot when it has no mapping yet (section 8.6), so `GET .../status-mapping` shows the defaults on a fresh install. The mapping is read after every acquirer answer: a `PUT` changes how the next answers are applied (rows whose status code is missing or suspended count as no mapping).

GatewayMetrics:

```json
{ "gatewayCode": "razorpay", "windowMinutes": 60, "method": null,
  "totals": { "attempts": 412, "success": 391, "declined": 12, "gatewayErrors": 6, "timeouts": 3, "pending": 0,
              "successRate": 0.949, "smoothedSuccessRate": 0.9479, "avgLatencyMs": 231, "maxLatencyMs": 349, "amountSuccess": 195500000 },
  "byMethod": [ { "method": "card", "attempts": 200, "success": 188, "successRate": 0.94, "avgLatencyMs": 240 } ],
  "series": [ { "bucketStart": "2026-01-31T09:00:00.000Z", "attempts": 7, "success": 7, "declined": 0, "gatewayErrors": 0, "timeouts": 0, "avgLatencyMs": 220 } ] }
```

`successRate = success / (attempts - pending)` (0 when there is no resolved attempt); `series` has one entry per metric bucket that has data, ascending.

**Merchant credential definitions**. A Super Admin can PATCH `/core/gateways/:gatewayCode` with `extraCredentialFields: [{ key, label, secret, required, help? }]` to replace the complete list of manually configured fields. The list starts empty and supports up to 20 fields. Each key starts with a letter and contains up to 40 letters, digits or underscores, unique ignoring case. Razorpay accepts public `keyId` or `mid` and encrypted `keySecret` or `password`. Configure only one field for each value. The MID field holds the Razorpay API key ID. Other URLs are custom metadata and do not override the approved API base URL. Existing stored values remain available to the client while definitions are being set up. Stored values prevent removing a field or changing its key or secrecy. Required fields apply on the next mapping save. Custom labels such as Base URL (key `baseUrl`) store ordinary merchant values. Only Razorpay's optional public `apiBaseUrl` returns `options: [{label, value}]` from the server default and approved HTTPS roots. Credential verification and merchant requests use the selected root, defaulting to `RAZORPAY_API_BASE_URL` when omitted.

**Credentials-only acquirers** (`POST /core/gateways`). A super admin can create an acquirer for which no integration exists in the code. It is a gateway row with `credentialsOnly: true`, served by the generic `CredentialsOnlyClient` (`src/modules/payment/gateways/credentialsOnly/`): it holds credential field definitions (`extraCredentialFields`, same rules as PATCH; `apiBaseUrl` is refused in any casing) and, per merchant, the values of an acquirer entry (section 13.2, secrets sealed). The request carries definitions only, never a value; `409 GATEWAY_ALREADY_EXISTS` when a row or a registered client (e.g. `razorpay`) already has the code. Creation writes a `gateway.created` activity entry. The row appears in `GET /core/gateways`, `/options` and `/integrations` (`usesMerchantCredentials: true`, its `credentialFields`, `statusCodes: []`) with `configuration: { configured: false, status: 'credentials only' }`, and `PATCH` keeps working on it (`credentialsOnly` itself cannot be patched). It can never take a payment, also after it is enabled and given methods, currencies and fees. Three guards, each sufficient alone:

1. `GatewayFactory.isConfigured(code)` is `false` for a credentials-only client: routing rejects it with `GATEWAY_NOT_CONFIGURED`, the health job lists it under `notConfigured` and does not probe it (nor does the manual health check: "not probed", `health` unchanged, never `DOWN`, no downtime opened - also in a process that has not registered the generic client yet, where the row's `credentialsOnly` decides: `healthMonitor.isCredentialsOnly`), and it is absent from `listConfiguredCodes()` and from `/health` `configured`.
2. A merchant's entry for it is stored unverified (`verifiedAt: null`), so it is not routable (`NO_MERCHANT_ACQUIRER`), no merchant client is built from it, and the health probe and the transaction sync find no usable merchant.
3. The client itself makes no network call and never throws: `authorize`, `capture`, `voidPayment`, `refund`, `fetchStatus` and `fetchRefundStatus` answer `FAILED` / `GATEWAY_UNAVAILABLE` (retryable), `verifyCredentials` and `healthCheck` answer locally, `verifyCallback` is `false`, `supportsCallbacks` is `false` (no `webhookUrl`).

The client registry is per process: the process that answered the `POST` registers the client after the commit; every other API process learns the acquirer at its next boot (`registerCredentialsOnlyGateways()` in `src/index.js`, after `ensureDefaultGateways()`: one generic client per `credentialsOnly` row whose code has no registered client). Until then such a process lists the row with `configuration.status: 'no client registered'`, refuses merchant entries for its code and still never probes it. The reserved codes keep a created acquirer out of the gateway router's fixed paths (`options`, `integrations`) and off the summary keys of the `/health` gateway check, which is keyed by client code (`registered`, `configured`). A client registered by the code (`RegisterGateways.js`) always wins over the generic one for the same code - that is how a credentials-only acquirer becomes a real integration (docs/ACQUIRERS.md).

**Integration info** (`GET /core/gateways/integrations`, replaces the reference panel's `base/acqinfo`): one entry per gateway client registered in `GatewayFactory` (production: `razorpay`), `{ code, name, usesMerchantCredentials, credentialFields, statusCodes }`. `name` = the gateway row's name (the code when there is no row). `credentialFields` = the gateway's `extraCredentialFields` (`[{ key, label, secret, required, help? }]`: the fields of a merchant acquirer entry's `credentials`; never a value). `statusCodes` = the client's static `acquirerStatusCodes` (`[{ code, description }]`, section 9.1): the raw codes that can be mapped. `usesMerchantCredentials` indicates whether the client supports per-merchant credentials, including when the field list is empty.

**Status mapping** (Status Coding Mapping of the reference panel): per gateway, acquirer raw code -> platform status code (section 13.19; model GatewayStatusMapping, section 7.3).

- GatewayStatusMappingResource: `{ gatewayCode, mappings: [ { acquirerCode, transactionCode, statusCode, description } ], updatedAt }`; `mappings: []` and `updatedAt: null` while nothing was saved.
- PUT replaces the whole list in one write (upsert; `mappings: []` clears it). Row fields: `acquirerCode` required, trimmed, 1-64; `transactionCode` optional, <= 64, default `""`; `statusCode` required, matched case-insensitively and stored upper-case; `description` optional, <= 200, default `""`, refuses `{ } [ ]`. Unknown fields refused.
- `400 VALIDATION_ERROR` (`details.issues`): an `acquirerCode` repeated in the list, compared case-insensitively (path `mappings.<i>.acquirerCode`, each later repeat); a `statusCode` that does not exist or is suspended (path `mappings.<i>.statusCode`). Nothing is saved.
- The write holds `lockKey.statusCodes()` (also taken by a status code rename), so a mapping can never be saved with a code that is being renamed; busy for more than 5 s -> `409 RESOURCE_LOCKED`.
- Activity `gateway.status_mapping_updated` (resource `Gateway`, `merchantId: null`), `changes: { before: { mappingCount }, after: { mappingCount } }`, `metadata: { gatewayCode }`.
- `resolveStatusCode(gatewayCode, acquirerCode)` reads it (section 9.7).

**Services** (Acquirer Configuration > Basic Information, Services Mapping and MOP Settings of the reference panel; service `src/modules/gateway/services.js`, model GatewayServices): which methods the gateway offers and, per bank and wallet master (section 13.20), whether it is selected, the acquirer's own code and a description.

- GatewayServicesResource: `{ gatewayCode, services: { card: { enabled }, upi: { enabled }, netbanking: { enabled, banks: [Row] }, wallet: { enabled, wallets: [Row] } }, updatedAt }`, Row = `{ code, name, selected, acquirerCode, description, active }`. `updatedAt` = the last services save (`null` before the first).
- **Storage**: the `enabled` flags ARE the gateway's `supportedMethods` - not stored twice, so they are in sync both ways by construction: `PATCH /core/gateways/:gatewayCode` with `supportedMethods` is what the services show, and a services `PUT` writes `supportedMethods` in the same transaction as the overrides. The bank / wallet overrides are in `gateway_services` (one document per gateway). Routing is unchanged.
- **Enabled = routable**: a service reads `enabled: true` only when its method is in `supportedMethods` AND `fees.<method>` is not `null` - the rule routing applies (`METHOD_NOT_SUPPORTED` otherwise) and the panel's Basic Information tab shows (`services.offersMethod(gateway, method)`). So a `PATCH` that sets `fees.<method>: null` turns the service off in `GET .../services` even while `supportedMethods` still lists it. A `PUT` with `enabled: true` for a method whose fee is `null` -> `422 UNPROCESSABLE`, `details.issues` path `services.<method>.enabled` (nothing is saved): set the fee with `PATCH /core/gateways/:gatewayCode` first. `enabled: false` and the bank / wallet lists need no fee.
- **Merge** (GET and `resolveGatewayServices`): `banks` / `wallets` = every ACTIVE master of the kind merged with the stored overrides (a master without an override - e.g. one created after the last save - is `selected: true, acquirerCode: '', description: ''`), plus stored overrides whose master is now inactive (or missing), shown with `active: false` (kept, never deleted). An inactive master without an override is not listed. Sorted by name, then code.
- **PUT** is PARTIAL per service: an omitted service, flag or list is left unchanged; a provided `banks` / `wallets` list replaces that list's stored overrides (a master left out of it reads as selected again). `services` needs at least one key; `card` / `upi` need `enabled`; `netbanking` / `wallet` need at least one of their keys. Row: `code` (master code, upper-cased), `selected` (required), `acquirerCode` (0-40 of `A-Za-z0-9_.-`, default `''`), `description` (0-200, no `{ } [ ]`, default `''`); unknown keys refused; at most 500 rows per list. Issues: a code listed twice -> `services.netbanking.banks.<i>.code` (each later repeat); a code that is not a master of the kind (any state) -> `services.netbanking.banks.<i>.code` / `services.wallet.wallets.<i>.code`. Nothing is saved on an error. The write holds `lockKey.paymentMethods()` (busy > 5 s -> `409 RESOURCE_LOCKED`).
- Activity `gateway.services_updated` (resource `Gateway`, `merchantId: null`), `changes: { before, after }` = `{ supportedMethods, banks: { stored, selected }, wallets: { stored, selected } }` (counts of stored overrides and of those selected), `metadata: { gatewayCode, services: [the keys sent] }`.
- **Effective acquirer code** of a bank / wallet = its `acquirerCode`, or the master `code` when blank: `effectiveAcquirerCode(row)`.
- **Internal service API** (for the hosted checkout): `resolveGatewayServices(gatewayCode, { session? })` -> the GatewayServicesResource, or `null` for an unknown gateway. Read fresh on every call (three small queries; no cache), so a save is seen by the next checkout. A bank / wallet is offered by the gateway when its service is `enabled` and the row is `selected` and `active`.

### 13.7 Routing - `/core/routing` (ENG-B)

| Method + path | Auth | Request | Success | Errors |
|---|---|---|---|---|
| `GET /core/routing/rules` | STAFF | filters `enabled`, `strategy`, `scope` (`merchant` / `global` / `all`, default `all`); sort `priority` (default, ascending), `createdAt`, `name` | -> RoutingRule[] | |
| `POST /core/routing/rules` | STAFF | RoutingRuleInput | `201` -> RoutingRule | `422 INVALID_ROUTING_RULE` |
| `GET /core/routing/rules/:ruleId` | STAFF | - | -> RoutingRule | `404` |
| `PATCH /core/routing/rules/:ruleId` | STAFF | partial RoutingRuleInput | -> RoutingRule | `404`, `422 INVALID_ROUTING_RULE` |
| `DELETE /core/routing/rules/:ruleId` | STAFF | - | `200` -> `{ id }` | `404` |
| `POST /core/routing/simulate` | STAFF +scope | `{ amount, currency?, method, cardNetwork?, preferredGateway?, excludeGateways? }` | `200` -> RoutingDecision (section 9.2) | |

RoutingRuleInput: `{ name (1-80), description?, enabled? (true), priority (integer 1-1000, lower = evaluated first), conditions?: { amountMin?, amountMax?, methods?: string[], currencies?: string[], cardNetworks?: string[] }, strategy? ('PRIORITY' only), preferredGateways?: string[], forcedGateways?: string[], blockedGateways?: string[] }`. Any other `strategy`, `weights` and the list filter `strategy` are gone (`400` in a body; a query parameter is ignored). `GET /core/routing/strategies` was removed.

- A rule created by a merchant user belongs to that merchant. An admin creates a rule for the selected merchant, or a **global** rule (`merchantId: null`) when no merchant is selected. Merchant users see their own and the global rules (`scope`), but can change only their own (`403` on a global rule).
- `422 INVALID_ROUTING_RULE` (`details.issues`): `amountMin > amountMax`; unknown gateway code; a gateway in both `forcedGateways` and `blockedGateways`; `preferredGateways` containing a blocked gateway; `cardNetworks` set while `methods` excludes `card`.
- Simulate is a dry run of `rankGateways` (`dryRun: true`): nothing is stored, no counters move. It returns candidates in priority order with reasons and rejected gateways with reasons.

### 13.8 Payments (panel) - `/core/payments` (ENG-C)

| Method + path | Auth | Idem | Request | Success | Errors |
|---|---|---|---|---|---|
| `GET /core/payments` | ALL | | filters below | -> Payment[] | |
| `POST /core/payments` | ALL +scope | yes | CreatePaymentInput (section 13.15) | `201` -> Payment | as `POST /api/v1/payments` |
| `GET /core/payments/:paymentId` | ALL | | - | -> PaymentDetail | `404` |
| `GET /core/payments/:paymentId/attempts` | ALL | | - (not paginated, by `sequence`) | -> PaymentAttempt[] | `404` |
| `GET /core/payments/:paymentId/events` | ALL | | - (not paginated, oldest first) | -> PaymentEvent[] | `404` |
| `GET /core/payments/:paymentId/refunds` | ALL | | - (not paginated, newest first) | -> Refund[] | `404` |
| `POST /core/payments/:paymentId/capture` | ALL | yes | `{ amount? }` | -> Payment | `404`, `409 INVALID_PAYMENT_STATE` (also `details.reason: AUTHORIZATION_RELEASED`: the payment is now `CANCELLED`), `409 RESOURCE_LOCKED`, `422 CAPTURE_AMOUNT_INVALID`, `502 GATEWAY_ERROR` |
| `POST /core/payments/:paymentId/cancel` | ALL | yes | `{ reason? }` | -> Payment | `404`, `409 INVALID_PAYMENT_STATE`, `409 RESOURCE_LOCKED`, `502 GATEWAY_ERROR` |
| `POST /core/payments/:paymentId/refunds` | ALL | yes | `{ amount?, reason?, merchantRefundId?, metadata?, simulate? }` | `201` -> Refund | `404`, `409 REFUND_NOT_ALLOWED`, `409 DUPLICATE_MERCHANT_REFUND_ID`, `409 RESOURCE_LOCKED`, `422 REFUND_AMOUNT_EXCEEDS_AVAILABLE`, `503 GATEWAY_UNAVAILABLE` (the merchant has no usable credentials for the payment's gateway, section 8.4) |
| `POST /core/payments/:paymentId/sync` | ALL | | - | -> Payment | `404`, `409 INVALID_PAYMENT_STATE`, `409 RESOURCE_LOCKED` |
| `POST /core/payments/:paymentId/status` | STAFF | | `{ status: FAILED\|CANCELLED, note (1-500), notifyMerchant? = true }` | -> Payment | `404`, `409 INVALID_PAYMENT_STATE`, `409 CONCURRENT_MODIFICATION`, `409 RESOURCE_LOCKED` (section 8.10) |
| `GET /core/payments/:paymentId/chargeback` | ALL | | - | -> Chargeback \| `null` | `404` (payment) |
| `POST /core/payments/:paymentId/chargeback` | STAFF | | `{ reason (1-1000), amount? }` | `201` -> Chargeback | `404`, `409 INVALID_PAYMENT_STATE`, `409 CHARGEBACK_EXISTS`, `422 CHARGEBACK_AMOUNT_EXCEEDS_AVAILABLE` (section 8.11) |
| `PATCH /core/payments/:paymentId/chargeback` | STAFF | | `{ status: WON\|LOST, resolutionNote (1-1000) }` | -> Chargeback | `404`, `409 CHARGEBACK_RESOLVED`, `409 CONCURRENT_MODIFICATION` |

List filters: `status` (csv of `PaymentStatus`), `method` (csv), `gatewayCode` (csv), `currency`, `source` (`api` / `panel`), `amountMin`, `amountMax`, `orderId`, `q` (exact payment id, exact `orderId`, exact `gatewayRef`, or a case-insensitive match on `customer.email`), `from` / `to`; sort `createdAt` (default `-createdAt`), `amount`, `status`. An unscoped admin lists all merchants' payments.

PaymentDetail = Payment + `{ "attempts": PaymentAttempt[], "events": PaymentEvent[], "refunds": Refund[] }` (the panel's detail page needs one call). `POST /core/payments` is the panel's "Test Payment" page; it behaves exactly like the merchant API with `source: "panel"` and `createdBy.type: "user"`. Capture, cancel, refund, sync, a manual status change and chargebacks from the panel write activity entries.

### 13.9 Refunds (panel) - removed

`/core/refunds` no longer exists. The panel creates and lists refunds through their payment (`/core/payments/:paymentId/refunds`, section 13.8); the merchant API keeps `/api/v1/refunds` (section 13.15).

### 13.10 Webhooks (panel) - `/core/webhooks` (ENG-D)

| Method + path | Auth | Request | Success | Errors |
|---|---|---|---|---|
| `GET /core/webhooks/event-types` | ALL | - | `200` -> `[ { type, description } ]` (the subscribable types) | |
| `GET /core/webhooks/endpoints` | ALL | filter `status`; sort `createdAt` | -> WebhookEndpoint[] | |
| `POST /core/webhooks/endpoints` | ALL +scope | `{ url, events: string[], description? }` | `201` -> WebhookEndpoint | `422 WEBHOOK_ENDPOINT_LIMIT_REACHED` |
| `GET /core/webhooks/endpoints/:endpointId` | ALL | - | -> WebhookEndpoint | `404` |
| `PATCH /core/webhooks/endpoints/:endpointId` | ALL | any of `{ url, events, description, status }` | -> WebhookEndpoint | `404` |
| `DELETE /core/webhooks/endpoints/:endpointId` | ALL | - | `200` -> `{ id }` | `404` |
| `POST /core/webhooks/endpoints/:endpointId/test` | ALL | - | `201` -> WebhookDelivery | `404`, `409 CONFLICT` (endpoint disabled) |
| `GET /core/webhooks/deliveries` | ALL | filters `status` (csv), `endpointId`, `eventType` (csv), `eventId`, `paymentId`, `refundId`, `isReplay`; sort `createdAt` | -> WebhookDelivery[] (without `attempts` and `payload`) | |
| `GET /core/webhooks/deliveries/:deliveryId` | ALL | - | -> WebhookDelivery (with `attempts` and `payload`) | `404` |
| `POST /core/webhooks/deliveries/:deliveryId/replay` | ALL | - | `201` -> the new WebhookDelivery | `404`, `409 WEBHOOK_DELIVERY_NOT_REPLAYABLE` |
| `GET /core/webhooks/inbound-events` | STAFF | filters `gatewayCode`, `status`, `type`, `paymentId`; sort `receivedAt` (default `-receivedAt`) | -> InboundGatewayEvent[] | |

`events`: at least one entry, each a `SubscribableWebhookEventTypes` value or `"*"`. At most `config.webhooks.maxEndpointsPerMerchant` (10) endpoints per merchant. `status` is `ENABLED` or `DISABLED`. Deleting an endpoint keeps its deliveries (history); their pending jobs end as `FAILED`.

### 13.11 Ledger - `/core/ledger` (ENG-E)

Read-only: the journal entries, shown in the "Ledger entries" tab of a payment. Merchant users see the transactions that reference their merchant; an unscoped admin sees everything. The accounts, balance and trial-balance endpoints were removed; the merchant's total balance is in the dashboard overview (section 13.14).

| Method + path | Auth | Request | Success |
|---|---|---|---|
| `GET /core/ledger/transactions` | ALL | filters `type` (csv), `paymentId`, `refundId`, `settlementId`, `gatewayCode`, `currency`, `from` / `to` on `postedAt`; sort `postedAt` (default `-postedAt`), `totalAmount` | -> LedgerTransaction[] |

### 13.12 Settlements - `/core/settlements` (ENG-E)

| Method + path | Auth | Request | Success | Errors |
|---|---|---|---|---|
| `GET /core/settlements` | STAFF | filters `gatewayCode`, `status`, `currency`, `from` / `to`; sort `createdAt`, `netAmount` | -> Settlement[] | |
| `POST /core/settlements/generate` | SUPER | `{ gatewayCode, currency?, periodEnd? }` | `201` -> Settlement | `404 GATEWAY_NOT_FOUND`, `409 RESOURCE_LOCKED`, `422 NOTHING_TO_SETTLE` |
| `GET /core/settlements/pending` | STAFF | `currency?` | `200` -> `[ { gatewayCode, currency, paymentCount, refundCount, grossAmount, feeAmount, refundAmount, netAmount } ]` (what a generation would settle now, per gateway) | |
| `GET /core/settlements/:settlementId` | STAFF | - | -> Settlement | `404` |
| `GET /core/settlements/:settlementId/items` | STAFF | filter `kind`; sort `occurredAt` | -> SettlementItem[] | `404` |

Rules: section 12.5.

### 13.13 Reconciliation - removed

`/core/reconciliation` no longer exists. The hourly gateway transaction sync stays (section 12.6).

### 13.14 Dashboard - `/core/dashboard` (ENG-E)

All endpoints are merchant-scoped (an unscoped admin gets platform-wide numbers) and accept `from` / `to` (default: the last 24 hours) and `currency` (default INR). Amounts are minor units.

| Method + path | Auth | Request | Success |
|---|---|---|---|
| `GET /core/dashboard/overview` | ALL | - | DashboardOverview |
| `GET /core/dashboard/timeseries` | ALL | `interval` = `hour` (default) or `day` | `[ { bucketStart, payments, captured, failed, capturedAmount, refundedAmount, successRate } ]`, ascending, empty buckets included |
| `GET /core/dashboard/gateways` | ALL | - | `[ { gatewayCode, name, healthStatus, circuitState, payments, captured, failed, successRate, capturedAmount, avgLatencyMs, fallbackWins } ]` |
| `GET /core/dashboard/methods` | ALL | - | `[ { method, payments, captured, successRate, capturedAmount } ]` |
| `GET /core/dashboard/failures` | ALL | - | `[ { code, count, share } ]` - failed payments by `failure.code`, most frequent first |
| `GET /core/dashboard/system` | STAFF | - | `{ jobs: queue.stats(), webhooks: { pending, retrying, failedLast24h }, gatewaysDown: string[] }` |

DashboardOverview:

```json
{ "period": { "from": "2026-01-30T09:30:00.000Z", "to": "2026-01-31T09:30:00.000Z" }, "currency": "INR",
  "payments": { "total": 1240, "captured": 1102, "authorized": 12, "pending": 6, "failed": 114, "cancelled": 6, "successRate": 0.9063 },
  "volume": { "capturedAmount": 612340000, "refundedAmount": 8120000, "netAmount": 604220000, "averageTicket": 555662 },
  "fees": { "gatewayFee": 11020000, "platformFee": 1530000 },
  "refunds": { "total": 31, "processed": 28, "pending": 1, "failed": 2 },
  "routing": { "fallbackPayments": 23, "fallbackRecovered": 19, "averageAttempts": 1.04 },
  "balance": { "merchantPayable": 588430000 } }
```

`successRate = captured-or-authorized / (total - pending)` (0 when the denominator is 0), 4 decimals. `fallbackPayments` = payments with `attemptCount > 1`; `fallbackRecovered` = those that ended captured or authorized. `balance.merchantPayable` = `getMerchantBalance` for the scope (sum over merchants for an unscoped admin). `fallbackWins` (per gateway) = payments this gateway completed as attempt 2 or later.

### 13.15 Merchant API - `/api/v1` (ENG-C)

Authentication: `X-Merchant-Id: <MID>` and `X-Merchant-Secret: <merchant secret>` on every request (section 4.6). A missing header -> `401 UNAUTHENTICATED`; a wrong secret, a secret of another merchant (MID mismatch), an unknown merchant, a revoked or expired secret -> `401 INVALID_CREDENTIALS` (same message for all); a suspended merchant -> `403 MERCHANT_SUSPENDED`. `X-API-Key` and `Authorization: Bearer pf_sk_...` are no longer accepted. Everything is scoped to the merchant of the secret. All `POST` endpoints accept `Idempotency-Key`.

```bash
curl http://localhost:4000/api/v1/payments \
  -H 'X-Merchant-Id: mer_demo000000000000000001' \
  -H 'X-Merchant-Secret: pf_sk_DemoKeyPayFlowLocalDevelopment0000000001'
```

| Method + path | Idem | Request | Success | Errors |
|---|---|---|---|---|
| `POST /api/v1/payments` | yes | CreatePaymentInput | `200` -> PayFlow intent response (below) | `403 MERCHANT_SUSPENDED`, `422 AMOUNT_OUT_OF_RANGE`, `409 IDEMPOTENCY_IN_PROGRESS`, `422 IDEMPOTENCY_KEY_REUSED`, `503 GATEWAY_NOT_CONFIGURED` |
| `GET /api/v1/payments` |  | filters `status` (csv), `method`, `orderId`, `from` / `to`; sort `createdAt`, `amount` | -> Payment[] | `403 STATUS_CHECK_NOT_ALLOWED` |
| `GET /api/v1/payments/:paymentId` |  | - | -> PayFlow status check response (below) | `404`, `403 STATUS_CHECK_NOT_ALLOWED` |
| `POST /api/v1/payments/:paymentId/capture` | yes | `{ amount? }` | `200` -> Payment | `404`, `409 INVALID_PAYMENT_STATE` (also `details.reason: AUTHORIZATION_RELEASED`: the payment is now `CANCELLED`), `409 RESOURCE_LOCKED`, `422 CAPTURE_AMOUNT_INVALID`, `502 GATEWAY_ERROR` |
| `POST /api/v1/payments/:paymentId/cancel` | yes | `{ reason? }` | `200` -> Payment | `404`, `409 INVALID_PAYMENT_STATE`, `409 RESOURCE_LOCKED`, `502 GATEWAY_ERROR` |
| `POST /api/v1/payments/:paymentId/refunds` | yes | `{ amount?, reason?, merchantRefundId?, metadata?, simulate? }` | `200` -> PayFlow refund response (below) | `404`, `409 REFUND_NOT_ALLOWED` (status, `MERCHANT_REFUND_DISABLED`, `ACQUIRER_REFUND_DISABLED`), `409 DUPLICATE_MERCHANT_REFUND_ID`, `409 RESOURCE_LOCKED`, `422 REFUND_AMOUNT_EXCEEDS_AVAILABLE`, `422 IDEMPOTENCY_KEY_REUSED` |
| `GET /api/v1/payments/:paymentId/refunds` | | - (not paginated) | -> Refund[] | `404`, `403 STATUS_CHECK_NOT_ALLOWED` |
| `GET /api/v1/refunds` | | filters `status` (csv), `paymentId`, `merchantRefundId` (exact), `from` / `to` | -> Refund[] | `403 STATUS_CHECK_NOT_ALLOWED` |
| `GET /api/v1/refunds/:refundId` | | - | -> Refund | `404`, `403 STATUS_CHECK_NOT_ALLOWED` |

The five GETs above answer `403 STATUS_CHECK_NOT_ALLOWED` when the merchant's settings have `permissions.allowStatusCheck: false` (middleware `requireStatusCheckAllowed`, `src/middleware/statusCheck.js`). Creating, capturing, cancelling and refunding are not affected, and neither is the panel's `/core`.

CreatePaymentInput:

```json
{ "amount": 500000, "currency": "INR", "method": "card",
  "methodDetails": { "cardNetwork": "visa", "cardLast4": "4242" },
  "captureMode": "auto", "orderId": "order-1001",
  "customer": { "name": "Asha Rao", "email": "asha@example.com", "phone": "+919800000000" },
  "description": "Order #1001", "metadata": { "cartId": "c_77" },
  "routing": { "preferredGateway": "razorpay" },
  "returnUrl": "https://merchant.example/orders/1001/done" }
```

| Field | Rule |
|---|---|
| `amount` | required, integer minor units, 1..100000000000, and within the merchant's `limits` |
| `currency` | `INR` / `USD` / `AED`; default = merchant's `defaultCurrency` |
| `method` | required: `card`, `upi`, `netbanking`, `wallet` |
| `methodDetails` | optional object: `cardNetwork` (`visa`, `mastercard`, `rupay`, `amex`), `cardLast4` (4 digits), `upiVpa` (max 100), `bankCode` (max 20), `walletProvider` (max 40). No full card numbers, ever. |
| `captureMode` | `auto` (authorize + capture) or `manual` (authorize, capture later); default = merchant setting |
| `orderId` | the merchant's reference, max 80 characters, not unique |
| `customer` | `{ name? (max 120), email?, phone? (max 20) }` |
| `description` | max 500 |
| `metadata` | section 4.4 |
| `routing` | optional overrides: `preferredGateway`, `excludeGateways` (codes of registered gateways, max 20). `strategy` is refused (`400`): routing is manual (section 12.2) |
| `returnUrl` | optional `http(s)` URL, max 2048: where the customer is sent afterwards (`?payflow_payment_id=...&payflow_order_id=...&status=...`; `payflow_order_id` when the payment has an `orderId`). These values are a **hint**: the customer can edit them. Confirm the payment with `GET /api/v1/payments/:paymentId` before you deliver anything |
| `simulate` | optional `SimulateHint` (section 9.1), understood only by the test suite's fixture gateways; stored only when `config.simulator.allowHints` (default: under test). Real acquirers ignore it. |

**Response bodies in PayFlow's shape** (`src/modules/payment/merchantResponse.js`). Create payment, get payment and create refund on `/api/v1` answer HTTP `200` with PayFlow's flat bodies, not the envelope of section 4.1. Their errors, and every other `/api/v1` endpoint (lists, capture, cancel, get refund), keep the envelope; so does all of `/core`.

`POST /api/v1/payments` (`data` and `transaction_id` are both the payment id; `ref_link` is the hosted checkout link to send the customer to):

```json
{
  "status": true,
  "data": "pay_8fK2mQ0vXc1LrT5yB9nHaZ",
  "transaction_id": "pay_8fK2mQ0vXc1LrT5yB9nHaZ",
  "message": "Order created",
  "status_code": 200,
  "ref_link": "http://localhost:4000/checkout/pay_8fK2mQ0vXc1LrT5yB9nHaZ?token=1765878300.4f1c...",
  "payment_status": "PENDING",
  "order_id": "order-1001",
  "amount_minor": 500000,
  "currency": "INR",
  "expires_at": "2026-12-16T09:45:00.000Z"
}
```

The fields after `ref_link` are PayFlow's additions. `payment_status` uses the status names of the status check (below). `amount_minor` is in minor units, as sent. `expires_at` is present only with `ref_link`: when the link stops working (`null`: the acquirer's own link carries no expiry); a replayed answer can carry a link that has expired since. `error_code` is present only when the payment failed (section 7.1, `PaymentFailureCode`).

A payment that failed at once is also HTTP `200`: `status: false`, `message` = the reason, `payment_status: "FAIL"`, `error_code`, no `ref_link`.

Send an `Idempotency-Key` derived from your order (e.g. `order-1001-try-1`) with every create: `orderId` alone does not stop a second payment.

`GET /api/v1/payments/:paymentId` (**`amount` is in major units, as in PayFlow**; `amount_captured`, `amount_refunded` and the `refund_items` amounts are minor units; customer data is masked):

```json
{
  "amount": 5000,
  "currency": "INR",
  "transactionId": "pay_8fK2mQ0vXc1LrT5yB9nHaZ",
  "orderId": "order-1001",
  "refund_items": [
    {
      "_id": "ref_3kP9sLq2WxV7mN0bT4yHcA",
      "trans_id": "pay_8fK2mQ0vXc1LrT5yB9nHaZ",
      "mid": "mer_demo000000000000000001",
      "reason": "Customer returned the item",
      "amount": 100000,
      "total_amount": 500000,
      "remaining_amnt": 400000,
      "status": "PARTIAL_REFUNDED",
      "currency": "INR",
      "acq_refund_id": "rfnd_Nq4b2RzU8kM1yC",
      "mrt_refund_id": "",
      "cancel_points": 0,
      "remaining_cancel_points": null,
      "createdAt": "2026-12-16T10:00:00.000Z",
      "updatedAt": "2026-12-16T10:00:01.000Z"
    }
  ],
  "customer_details": {
    "email": "a***a@example.com",
    "mobile": "***********00"
  },
  "payment_details": {
    "type": "CARD",
    "card_details": {
      "card_type": "VISA",
      "card_number": "************4242"
    },
    "payment_reference_id": "order_Mk3a9QzT2pL0xB"
  },
  "status": "PARTIAL_REFUNDED",
  "message": "The payment was successful.",
  "payment_method_type": "CARD",
  "tabSelection": "",
  "amount_captured": 500000,
  "amount_refunded": 100000,
  "failure_code": "",
  "created_at": "2026-12-16T09:30:00.000Z"
}
```

The fields after `tabSelection` are PayFlow's additions. `amount_refunded` counts processed refunds only. `failure_code` is `""` without a failure. While the payment is `PENDING` and its link still works, the answer also has `ref_link` and `expires_at` (as in the create answer). `message`: for a failed payment the failure's own message, else the acquirer's text or the mapped status code's message; a cancelled payment without one says `Payment cancelled`.

`status`: `CREATED`, `PENDING`, `AUTHORIZED`, `CAPTURED`, `REFUNDED` as stored; `FAILED` -> `FAIL`, `CANCELLED` -> `CANCEL`, `PARTIALLY_REFUNDED` -> `PARTIAL_REFUNDED`. `payment_details` by method: `CARD` (`card_details`), `UPI` (`upi.vpa`, masked), `NETBANKING` (`bank_code`), `WL` (`provider`). Webhooks and the `returnUrl` query keep PayFlow's own status names.

`POST /api/v1/payments/:paymentId/refunds` (amounts in minor units; `remaining_amnt` is `""` when nothing is left):

```json
{
  "id": "ref_3kP9sLq2WxV7mN0bT4yHcA",
  "status": true,
  "status_code": "PARTIAL_REFUNDED",
  "acquirer_status_code": "processed",
  "txn_detail": {
    "txn_id": "pay_8fK2mQ0vXc1LrT5yB9nHaZ",
    "refund_id": "rfnd_Nq4b2RzU8kM1yC",
    "mrt_refund_id": "",
    "cancel_points": 0,
    "remaining_cancel_points": null,
    "txn_amount": 500000,
    "tax_amount": null,
    "amount": 100000,
    "surcharge_amount": null,
    "status": "PARTIAL_REFUNDED",
    "order_id": "pay_8fK2mQ0vXc1LrT5yB9nHaZ",
    "net_amount": 500000,
    "remaining_amnt": 400000,
    "gateway": "razorpay",
    "error_message": "",
    "error_code": "",
    "currency": "INR",
    "created": "2026-12-16T09:30:00.000Z"
  },
  "refund_createdAt": "16/12/2026 10:00:00",
  "message": "Transaction has been partially refunded"
}
```

`status_code`: `REFUNDED`, `PARTIAL_REFUNDED`, `REFUND_PENDING`, `REFUND_FAILED` (`status: false`, HTTP `200`, so the answer is replayed for the same `Idempotency-Key`; PayFlow uses `502`). Fields PayFlow has no data for are constant: `cancel_points` `0`, `remaining_cancel_points`, `tax_amount`, `surcharge_amount` `null`, `tabSelection` `""`. PayFlow's `raw_response` is not returned.

`merchantRefundId` is the merchant's own reference of the refund: at most 80 characters of `A-Z a-z 0-9 _ . : / -`, trimmed, unique per merchant. It is returned as `mrt_refund_id` (`""` when none was sent) and as `merchantRefundId` on the Refund resource and in refund webhooks. A second refund with it answers `409 DUPLICATE_MERCHANT_REFUND_ID` with the existing refund in `details.refundId`, also when that refund `FAILED`: a new attempt needs a new reference. Only a repeat of the same request with the same `Idempotency-Key` returns the refund itself.

`remaining_amnt` and `status` of a refund, here and in `refund_items`, when several refunds overlap:

- `remaining_amnt` = captured amount - refunds processed up to and including this one (in the order they finished; for a pending refund: all processed ones) - refunds pending now, whose amounts are reserved. In the answer to a refund request it is what can still be refunded at that moment.
- `status` ignores pending refunds: `REFUNDED` on the refund that brought the processed total up to the captured amount, `PARTIAL_REFUNDED` on the ones processed before it. A processed refund can therefore be `PARTIAL_REFUNDED` with nothing remaining while another refund holds the rest.

`POST /core/payments` answers `201` with the Payment for every outcome, including a failed payment (section 8.2). With Razorpay: `status: "PENDING"`, `gatewayCode: "razorpay"`, `gatewayRef: "order_..."`, `nextAction: { "type": "redirect", "url": "<PUBLIC_BASE_URL>/checkout/pay_...?token=...", "expiresAt": "..." }` - send the customer to `url`. With several acquirers a payment that fell back shows `attemptCount: 2` and the gateway that won.

### 13.16 Inbound callbacks and dev sink - `/webhooks` (ENG-D)

| Method + path | Auth | Request | Success | Errors |
|---|---|---|---|---|
| `POST /webhooks/gateways/:gatewayCode/:merchantId` | the signature header the client declares, verified with the merchant's own client | the gateway's native JSON body (`req.rawBody` is verified) | `200` -> `{ status, inboundEventId }` - `status` is `PROCESSED`, `DUPLICATE` or `IGNORED` | `404 GATEWAY_NOT_FOUND`, `404 ROUTE_NOT_FOUND` for polling-only integrations, `401 WEBHOOK_SIGNATURE_INVALID` (as above), `400 VALIDATION_ERROR` |
| `POST /webhooks/gateways/:gatewayCode` | the signature header the client declares (registered client) | the gateway's native JSON body | `200` -> `{ status, inboundEventId }` | `404 GATEWAY_NOT_FOUND`; `404 ROUTE_NOT_FOUND` for polling-only integrations or a merchant-credential gateway without platform keys; `401 WEBHOOK_SIGNATURE_INVALID`, `400 VALIDATION_ERROR` |
| `POST /webhooks/sink/:behavior` | none (absent in production) | any JSON | per behaviour (section 12.4) -> `{ received: true, eventId, attempt }` | `404 ROUTE_NOT_FOUND` for an unknown behaviour |

### 13.17 Health and documentation (FOUNDATION, implemented)

| Method + path | Response |
|---|---|
| `GET /health`, `GET /health/status` | `200` `{ timestamp, status: "healthy", service: "payflow-server", version, environment, uptimeSec, checks: { database: { connected, latencyMs }, jobs: { enabled, workerRunning }, gateways: { registered: string[], configured: string[], <code>: { configured, status, mode, reason, platformKeys? } }, disk: { totalGB, usedGB, availableGB, usagePercent, threshold } } }`; `503 SERVICE_UNAVAILABLE` with the same object in `error.details` when the database is unreachable or the disk is full. Razorpay: `status: 'merchant credentials'`, `platformKeys` = the state of the optional `.env` keys (`configured`, `not configured`, `refused: ...`); never a key id or secret |
| `GET /health/live` | `200` `{ status: "alive", timestamp, uptimeSec }` (touches nothing) |
| `GET /health/ready` | `200` `{ status: "ready", checks: { database } }` or `503` |
| `GET /docs` | Swagger UI |
| `GET /docs/openapi.json` | the merged OpenAPI 3.0 document |

### 13.18 Hosted checkout - `/checkout` (customer browser)

HTML pages (EJS, `payflow-server/views/checkout`), not the JSON envelope; errors are HTML pages with the status below. Every request carries the payment's token (`?token=` or the form field `token`): `<expiresAtSec>.<hex HMAC-SHA256(CHECKOUT_TOKEN_SECRET, "<paymentId>.<expiresAtSec>")>`, valid `CHECKOUT_TOKEN_TTL_SEC` (900 s) from issue, or until the payment's `pendingExpiresAt` when the merchant's acquirer entry sets a session timeout (section 8.5, "Session timeout": the link and the `PENDING` payment expire together). The redirect to the result page carries a RESULT token instead (signed over `"<paymentId>.<expiresAtSec>.result"`, always `CHECKOUT_TOKEN_TTL_SEC`): it opens `GET /checkout/:paymentId/result` only, never the pay page, a completion or a cancellation, so no answer of these routes renews a payment link. A RETURN token (signed over `"<paymentId>.<expiresAtSec>.return"`, valid 3 days) goes to an acquirer with its own page and opens `/checkout/:paymentId/return` only. Content-Security-Policy per response: `default-src 'none'`, scripts by nonce, `form-action 'self'` + the payment's `returnUrl` origin, `frame-ancestors 'none'`; the pay page adds the hosts the acquirer's client declares (Razorpay: `https://checkout.razorpay.com`, `https://api.razorpay.com` and its CDN / telemetry hosts), the other pages allow no foreign host.

What is specific to an acquirer comes from its client (`checkoutView`, `hostedCheckoutPage`, `verifyCheckoutCompletion`: docs/ACQUIRERS.md section 7); the table describes Razorpay, the only one today. The redirect to the merchant's `returnUrl` (`payflow_payment_id`, `payflow_order_id`, `status`) is a hint for the customer's screen, not a confirmation (section 13.15). Every error under `/checkout` is a page, also `429`, an unreadable body, an unknown path and `500` (no internal detail). The page of an expired but authentic link has a link back to the merchant; an invalid token shows nothing about the payment.

| Method + path | Does | Answers |
|---|---|---|
| `GET /checkout/:paymentId?token=` | `PENDING` Razorpay payment: loads Razorpay Checkout (the MERCHANT's public key id, order id, amount, merchant name, `retry: { enabled: false }`), restricted to the methods allowed for the payment (`config.display`; nothing allowed -> unrestricted + `CHECKOUT_METHODS_UNRESTRICTED`, section 8.8); any other status: the result page | `200`; `404` unknown / malformed id; `401 CHECKOUT_TOKEN_INVALID` (missing, wrong, other payment's, expired); `403 FORBIDDEN` for a `PENDING` payment of a merchant that is not `ACTIVE` (the page asks a customer who has already paid not to pay again; completing, returning and cancelling still work); `503 GATEWAY_NOT_CONFIGURED` (the merchant has no usable Razorpay credentials; no other keys are used) |
| `POST /checkout/:paymentId/complete` | success fields `razorpay_payment_id`, `razorpay_order_id`, `razorpay_signature`: checks the signature (constant time, the merchant's key secret), the order, then reads the payment back from Razorpay with the merchant's keys (`GET /payments/:id?expand[]=card`: order, amount, currency, status `authorized` / `captured` must match), applies `payment.authorized` (or `captured`) with the paid method (section 8.8) through `paymentService.applyGatewayEvent`, then captures for `captureMode: auto`. `status=failed`: asks Razorpay (`syncPayment`), which fails the payment. Idempotent (a replay or an earlier status poll changes nothing) | `303` to `returnUrl?payflow_payment_id=...&payflow_order_id=...&status=...` or to `/checkout/:id/result?token=`; `400 CHECKOUT_SIGNATURE_INVALID` / `CHECKOUT_MISMATCH` (nothing changes); `401`; `404`; `202` when Razorpay cannot be read back or the payment is busy (lock held by a poll / capture: the poll job finishes it); `409` for a payment that is not paid on this page (not a pending Razorpay payment); `503 GATEWAY_NOT_CONFIGURED` when the merchant's credentials are unusable (the payment stays `PENDING`). An authentic token that has EXPIRED is accepted on the success path only, once the Razorpay signature checks out (the signature and the read-back prove the payment); `status=failed` with an expired token -> `401` |
| `POST /checkout/:paymentId/cancel` | asks Razorpay first (a payment that went through is completed); otherwise `cancelPayment` -> `CANCELLED` | `303` as above; `202` when Razorpay cannot be asked or the payment is busy; `401`; `404` |
| `GET`, `POST /checkout/:paymentId/return?token=` | where an acquirer with its own page sends the customer back (`AuthorizeRequest.returnUrl`). Reads the RETURN token of the URL and nothing else of the request; asks the acquirer (`syncPayment`), captures for `captureMode: auto`. Repeating it changes nothing | `303` as above once the payment is final or authorized; `202` "being confirmed" page while the acquirer has no final answer, cannot be asked or the payment is busy (the poll finishes it); `401`; `404` |
| `GET /checkout/:paymentId/result?token=` | the status page (a result token or the payment link) | `200`; `401`; `404` |

---

### 13.19 Status codes - `/core/status-codes` (ENG-B)

The Status Codes master: the platform's own response codes, shown to merchants (model StatusCode, section 7.3). Platform-wide, staff only (panel permission `Status Codes / Status Codes List`: view and write super_admin, admin). No DELETE (as in the reference): a code is suspended with `active: false`.

| Method + path | Auth | Request | Success | Errors |
|---|---|---|---|---|
| `GET /core/status-codes` | STAFF | `page`, `limit`, `code` (contains, case-insensitive), `description` (contains, case-insensitive), `active` (`true` / `false`), `sort` (`code`, `-code`, `createdAt`, `-createdAt`; default `-createdAt`) | `200` -> StatusCode[] + `pagination` | `400 VALIDATION_ERROR` |
| `GET /core/status-codes/options` | STAFF | - (registered before `/:statusCodeId`) | `200` -> `[ { code, description } ]`: active codes only, ordered by `code`, not paginated | |
| `GET /core/status-codes/:statusCodeId` | STAFF | - | `200` -> StatusCode | `400` (malformed id), `404 NOT_FOUND` (`details: { resource: 'StatusCode', id }`) |
| `POST /core/status-codes` | STAFF | `{ code, description, abbreviation, message, active? (true) }` | `201` -> StatusCode | `400 VALIDATION_ERROR`, `409 STATUS_CODE_ALREADY_EXISTS` |
| `PATCH /core/status-codes/:statusCodeId` | STAFF | any of `{ code, description, abbreviation, message, active }` (at least one) | `200` -> StatusCode | `400`, `404 NOT_FOUND`, `409 STATUS_CODE_ALREADY_EXISTS`, `409 STATUS_CODE_IN_USE`, `409 RESOURCE_LOCKED` |

- StatusCode resource: `{ id, code, description, abbreviation, message, active, createdBy, updatedBy, createdAt, updatedAt }` (`createdBy` / `updatedBy` are user ids).
- `code`: trimmed, upper-cased, then 1-20 characters of `A-Z 0-9 _ . -`; unique (a duplicate in any case -> `409 STATUS_CODE_ALREADY_EXISTS`). `description` 1-200 and `message` 1-300 (the text shown to merchants), trimmed; these free-text fields refuse the characters `{ } [ ]` (the panel form's rule). `abbreviation`: trimmed, upper-cased, and one of `MappableStatuses` (`CREATED` `PENDING` `AUTHORIZED` `CAPTURED` `FAILED` `CANCELLED` `PARTIALLY_REFUNDED` `REFUNDED` `PROCESSED`) - the payment / refund status an acquirer answer mapped to this code moves to (section 8.6); anything else is a `VALIDATION_ERROR` issue on `abbreviation`. One default code per status is seeded at boot (section 8.6); they are ordinary codes (editable, suspendable). Unknown fields refused. Each failing field is one `details.issues` entry.
- The `code` / `description` filters are matched literally (the input is escaped, never a regular expression).
- PATCH: suspending (`active: false`) is always allowed, also for a code that mappings use (a suspended code no longer resolves, section 9.7, and cannot be chosen in a new mapping). Changing the `code` of a status code that any gateway status mapping uses -> `409 STATUS_CODE_IN_USE` (`details: { code, gatewayCodes }`); nothing is changed. A rename holds `lockKey.statusCodes()` (busy for more than 5 s -> `409 RESOURCE_LOCKED`).
- Activity: `status_code.created` (`changes.after` = the new code) and `status_code.updated` (`changes` = before / after of the fields whose value changed), resource `StatusCode`, `merchantId: null`.

### 13.20 Payment-method masters - `/core/payment-methods/:kind`

The payment-method masters (Masters > Payment Methods of the reference panel; module `src/modules/paymentMethod`, model PaymentMethod, section 7.3): `kind` is `cards` (card networks, one entry per card type), `upi` (UPI apps), `banks` (net-banking banks) or `wallets`. Platform-wide, staff only (panel permission `Masters / Payment Methods`: view and write super_admin, admin). No DELETE: an entry is deactivated (`active: false`). The four top-level methods (`card`, `upi`, `netbanking`, `wallet`) stay what fees, routing rules and metrics use; the masters describe what a customer can pay with inside them.

| Method + path | Auth | Request | Success | Errors |
|---|---|---|---|---|
| `GET /core/payment-methods/:kind` | STAFF | `page`, `limit`, `search` (code or name contains, case-insensitive, literal), `active`, `cardType` (`CREDIT` / `DEBIT`), `sort` (`code`, `-code`, `name` (default), `-name`, `-createdAt`) | `200` -> PaymentMethodMaster[] + `pagination` | `400` (unknown kind: issue `kind`) |
| `GET /core/payment-methods/:kind/options` | STAFF | - | `200` -> `[ { code, name, cardType?, popular? } ]`: ACTIVE entries, ordered by name, not paginated; `cardType` on cards only, `popular` on banks only | |
| `GET /core/payment-methods/:kind/:paymentMethodId` | STAFF | - | `200` -> PaymentMethodMaster | `400` (malformed id), `404 NOT_FOUND` (`details: { resource: 'PaymentMethod', id }`; also an id of another kind) |
| `POST /core/payment-methods/:kind` | STAFF | `{ code, name, active? (true), cardType (cards: required), popular? (banks: false) }` | `201` -> PaymentMethodMaster | `409 PAYMENT_METHOD_ALREADY_EXISTS` (`details: { kind, code, cardType }`) |
| `PATCH /core/payment-methods/:kind/:paymentMethodId` | STAFF | any of `{ code, name, active, cardType (cards), popular (banks) }` (at least one) | `200` -> PaymentMethodMaster | `404`, `409 PAYMENT_METHOD_ALREADY_EXISTS`, `409 PAYMENT_METHOD_IN_USE`, `409 RESOURCE_LOCKED` |
| `GET /core/payment-methods/:kind/:paymentMethodId/logo` | STAFF | - | `200` image bytes (`Content-Type` image/png, image/jpeg or image/webp; `X-Content-Type-Options: nosniff`; `Cache-Control: private, no-cache`) - not the JSON envelope | `404 NOT_FOUND` (`details.resource`: `PaymentMethod`, or `PaymentMethodLogo` when it has no logo) |
| `PUT /core/payment-methods/:kind/:paymentMethodId/logo` | STAFF | `multipart/form-data`, one file in the field `logo` | `200` -> PaymentMethodMaster (`hasLogo: true`) | `400 VALIDATION_ERROR` (issue `logo`), `404`, `413 PAYLOAD_TOO_LARGE` |
| `DELETE /core/payment-methods/:kind/:paymentMethodId/logo` | STAFF | - | `200` -> PaymentMethodMaster (`hasLogo: false`; also when it had none) | `404` |

- **PaymentMethodMaster**: `{ id, kind, code, name, active, cardType, popular, hasLogo, createdBy, updatedBy, createdAt, updatedAt }`. Every field is always present: `cardType` is `null` for the kinds other than cards, `popular` is `false` for the kinds other than banks. The logo bytes are never in a resource.
- `code`: trimmed, upper-cased, then 1-40 characters of `A-Z 0-9 _ . -`; unique per kind, for cards per code + cardType (a duplicate in any case -> `409 PAYMENT_METHOD_ALREADY_EXISTS`). `name`: 1-100, trimmed, no `{ } [ ]`. `cardType` (trimmed, upper-cased, `CREDIT` / `DEBIT`) is required on cards and refused (`400`, issue `cardType`) on the other kinds; `popular` is refused except on banks. Unknown fields refused.
- **PATCH**: deactivating is always allowed. Changing the `code` of a bank or wallet that any gateway services (`gateway_services`) or any merchant payment methods list -> `409 PAYMENT_METHOD_IN_USE` (`details: { kind, code, gatewayCodes, merchantIds }`; `merchantIds` at most 50) and nothing changes. Card and UPI codes are not referenced anywhere: renames are free. A rename holds `lockKey.paymentMethods()` (also taken by gateway services and merchant payment method writes; busy > 5 s -> `409 RESOURCE_LOCKED`).
- **Logo**: the type is read from the bytes (magic numbers): PNG (`89 50 4E 47 0D 0A 1A 0A`), JPEG (`FF D8 FF`), WebP (`RIFF....WEBP`). SVG and anything else -> `400 VALIDATION_ERROR` (issue `logo`); the client's content type and file name are ignored. At most 200 KB (`413 PAYLOAD_TOO_LARGE`, `details: { issues: [{ path: 'logo' }], maxBytes }`). A missing file, a file in another field or a second file -> `400` on `logo`. The panel fetches the image through its ApiService as a blob (bearer auth) and shows an object URL.
- **Multipart**: `multer` (busboy) in memory, `src/middleware/upload.js` `singleFileUpload(field, { maxBytes })`: one file, at most 5 small text fields, nothing written to disk. The only multipart parser of the API (logo and BIN upload).
- Activity (resource `PaymentMethod`, `merchantId: null`, `metadata.kind`): `payment_method.created` (`changes.after` = the entry), `payment_method.updated` (before / after of the changed fields), `payment_method.logo_updated` (`metadata: { kind, contentType, size }`), `payment_method.logo_removed`.
- **Defaults** (`src/modules/paymentMethod/defaults.js` `ensureDefaultPaymentMethods()`, called at boot by `src/index.js`, by the seed and by the test factory `createPaymentMethodMasters()`): cards `VISA`, `MASTERCARD`, `RUPAY` (credit and debit) and `AMEX` (credit); UPI `GOOGLEPAY`, `PHONEPE`, `PAYTM`, `BHIM`, `AMAZONPAY`, `CRED`; 21 net-banking banks (`SBI`, `HDFC`, `ICICI`, `AXIS`, `KOTAK`, `PNB` popular; `BOB`, `CANARA`, `UNION`, `BOI`, `INDIAN`, `CBI`, `IOB`, `UCO`, `IDBI`, `YES`, `INDUSIND`, `IDFCFIRST`, `FEDERAL`, `RBL`, `KVB`); wallets `PAYTM`, `PHONEPE`, `AMAZONPAY`, `MOBIKWIK`, `FREECHARGE`, `AIRTELMONEY`, `JIOMONEY`. Insert-only: a seeded entry carries a hidden `defaultKey`; an entry with that key, or an entry an admin created with the same kind + code (+ cardType), is never touched - so edits, deactivations, logos and renames survive every boot and a renamed default is not inserted again.
- **Internal service API**: `findMastersByCode(kind, codes)` -> Map code -> `{ code, name, active }`; `listMastersOfKind(kind)` -> every entry `{ code, name, active }` ordered by name; `findCodeReferences(kind, code)` -> `{ gatewayCodes, merchantIds }`.

### 13.21 BIN mapping - `/core/payment-methods/bins`

BIN ranges (Masters > BIN Configuration of the reference panel; `src/modules/paymentMethod/bins.js`, model BinRange). Staff only (panel permission `Masters / Payment Methods`). **Data only**: nothing reads it at payment time - PayFlow never sees a card number (card entry happens inside the acquirer's checkout), so there is no BIN-based routing. Routes registered before `/:kind`.

| Method + path | Auth | Request | Success | Errors |
|---|---|---|---|---|
| `GET /core/payment-methods/bins` | STAFF | `page`, `limit`, `search` (bankCode, cardType or binFrom contains; literal), `country`, `active`, `sort` (`binFrom`, `-binFrom`, `createdAt`, `-createdAt` (default)) | `200` -> BinRange[] + `pagination` | |
| `GET /core/payment-methods/bins/:binRangeId` | STAFF | - | `200` -> BinRange | `404 NOT_FOUND` (`resource: 'BinRange'`) |
| `POST /core/payment-methods/bins` | STAFF | `{ country, bankCode, cardType, binFrom, binTo, active? (true) }` | `201` -> BinRange | `409 BIN_RANGE_OVERLAP`, `409 RESOURCE_LOCKED` |
| `PATCH /core/payment-methods/bins/:binRangeId` | STAFF | any of the fields (at least one) | `200` -> BinRange | `400` (merged range invalid: issue `binTo`), `404`, `409 BIN_RANGE_OVERLAP`, `409 RESOURCE_LOCKED` |
| `DELETE /core/payment-methods/bins/:binRangeId` | STAFF | - (hard delete) | `200` -> the deleted BinRange | `404` |
| `POST /core/payment-methods/bins/upload` | STAFF | `multipart/form-data`, one CSV file in the field `file` | `201` -> `{ created, total }` | `400 VALIDATION_ERROR`, `409 RESOURCE_LOCKED`, `413 PAYLOAD_TOO_LARGE` |

- **BinRange**: `{ id, country, bankCode, cardType, binFrom, binTo, active, createdBy, updatedBy, createdAt, updatedAt }`. `country`: ISO-3166 alpha-2, trimmed, upper-cased, an assigned code (`src/types/countries.js`). `bankCode`, `cardType`: free text 1-40 (no `{ } [ ]`; `bankCode` is not checked against the bank masters). `binFrom` / `binTo`: strings of 6-8 digits, the same length, `binFrom <= binTo` (else an issue on `binTo`).
- **Overlap**: an ACTIVE range may not overlap another ACTIVE range of the same length (`binFrom <= other.binTo` and `binTo >= other.binFrom`) -> `409 BIN_RANGE_OVERLAP`, `details: { conflictingId, binFrom, binTo }` (the conflicting range). Inactive ranges and ranges of another length never conflict; a range never conflicts with itself. Every write checks and writes under `lockKey.binRanges()`.
- **CSV upload**: header `country,bank,type,bin_from,bin_to` - exactly these five columns, case-insensitive, any order. RFC 4180: comma separated, fields may be quoted (`""` inside quotes = `"`; quoted fields may hold commas and line breaks), LF or CRLF, a UTF-8 BOM is ignored, blank lines are skipped; the file must be UTF-8 text. At most 5000 data rows and 1 MB (above: `413 PAYLOAD_TOO_LARGE`). `country` may be an ISO-3166 alpha-2 code or a common English country name (`United Arab Emirates`, `UAE`, `India`, `USA`, ...; unknown -> issue). Values are validated like the JSON body. **All or nothing**: any invalid row, a row with the wrong number of fields, or a row that overlaps another row of the file or an ACTIVE stored range of the same length -> `400 VALIDATION_ERROR` with one issue per problem and nothing is stored. Issue paths: `rows.<n>.<column>` (`n` = 1-based data row, the header not counted; `<column>` = `country`, `bank`, `type`, `bin_from`, `bin_to`), `rows.<n>` (wrong field count), `rows.<n>.bin_from` (overlap; the message names the other row or the stored range id), `file` (not UTF-8 / binary, malformed CSV, bad header, no rows, over 5000 rows, no file). Uploaded rows are active. Success: `201`, `{ created, total }` (`total` = data rows in the file; equal to `created`, since nothing is stored otherwise). Activity `bin_range.uploaded` (one entry, `metadata: { created, total }`).
- **Formula injection**: the API only READS CSV; nothing is re-exported, so cells are stored as given. Whoever adds a CSV export of BIN ranges must prefix cells starting with `=`, `+`, `-`, `@`, TAB or CR.
- Activity (resource `BinRange`, `merchantId: null`): `bin_range.created`, `bin_range.updated` (before / after of the changed fields), `bin_range.deleted` (`changes.before` = the range), `bin_range.uploaded`.

## 14. Resource shapes

What `data` contains. Every resource is the stored document (section 7.3) with `_id` exposed as `id`, minus `select: false` fields - so the field lists of section 7.3 are authoritative; the examples show typical values. `createdAt` / `updatedAt` are present wherever the model has them.

**Payment**

```json
{ "id": "pay_8fK2mQ0vXc1LrT5yB9nHaZ", "merchantId": "mer_demo000000000000000001", "orderId": "order-1001",
  "amount": 500000, "currency": "INR",
  "amountAuthorized": 500000, "amountCaptured": 500000, "amountRefunded": 100000, "amountRefundPending": 0,
  "status": "PARTIALLY_REFUNDED", "method": "card",
  "methodDetails": { "cardNetwork": "visa", "cardLast4": "4242", "upiVpa": null, "bankCode": null, "walletProvider": null },
  "paidMethod": { "method": "card", "acquirerMethod": "card", "bankCode": null, "walletCode": null, "cardNetwork": "VISA", "cardType": "CREDIT" },
  "captureMode": "auto",
  "customer": { "name": "Asha Rao", "email": "asha@example.com", "phone": "+919800000000" },
  "description": "Order #1001", "metadata": { "cartId": "c_77" },
  "gatewayCode": "razorpay", "gatewayRef": "order_Mk3a9QzT2pL0xB", "nextAction": null, "returnUrl": null,
  "sessionTimeoutSec": 600, "pendingExpiresAt": "2026-01-31T09:40:00.000Z",
  "acquirerCode": "captured", "statusCode": "CAPTURED", "statusMessage": "The payment was successful.", "supplierMessage": null,
  "routing": { "strategy": "PRIORITY", "source": "MERCHANT_PRIORITY", "ruleId": null, "ruleName": null, "selected": "razorpay",
               "candidates": [ { "gatewayCode": "razorpay", "rank": 1, "score": 1, "successRate": 0.9, "estimatedFee": 11800, "healthStatus": "UP" } ],
               "rejected": [], "decidedAt": "2026-01-31T09:30:00.000Z" },
  "attemptCount": 1,
  "fees": { "gatewayFee": 10000, "platformFee": 1250, "totalFee": 11250 },
  "failure": null,
  "idempotencyKey": "order-1001-try-1", "source": "api", "createdBy": { "type": "api_key", "id": "key_..." },
  "simulate": null,
  "authorizedAt": "2026-01-31T09:30:00.412Z", "capturedAt": "2026-01-31T09:30:00.412Z", "failedAt": null, "cancelledAt": null, "refundedAt": null,
  "version": 3, "createdAt": "2026-01-31T09:30:00.101Z", "updatedAt": "2026-01-31T10:02:11.000Z" }
```

A failed payment: `"status": "FAILED"`, `"failure": { "code": "CARD_DECLINED", "message": "The card was declined", "gatewayCode": "razorpay", "retryable": false }`, `failedAt` set. `failure.code` is a `PaymentFailureCode`. With the default Razorpay mapping: `"acquirerCode": "payment_declined", "statusCode": "FAILED", "statusMessage": "The transaction was declined or could not be completed.", "supplierMessage": "<Razorpay's error_description>"`.

**PaymentAttempt**: `{ "id": "att_...", "paymentId", "merchantId", "gatewayCode": "razorpay", "sequence": 1, "isFallback": false, "routingRank": 1, "routingScore": 0.9412, "status": "SUCCESS", "amount": 500000, "currency": "INR", "method": "card", "capture": true, "gatewayRef": "order_...", "error": null, "latencyMs": 231, "resolution": null, "resolvedAt": null, "rawResponse": { }, "startedAt", "completedAt", "createdAt", "updatedAt" }`. `status` is an `AttemptStatus`; `error` = `{ code, message, retryable }`; `resolution` (`AttemptResolution`) is set for attempts that timed out and were resolved later.

**PaymentEvent** (the timeline): `{ "id": "pev_...", "paymentId", "merchantId", "type": "PAYMENT_CAPTURED", "fromStatus": "CREATED", "toStatus": "CAPTURED", "gatewayCode": "razorpay", "attemptId": "att_...", "refundId": null, "message": "Payment captured on razorpay", "data": { }, "actor": { "type": "api_key", "id": "key_..." }, "createdAt" }`. `type` is one of `PaymentEventTypes`.

**Refund**: `{ "id": "ref_...", "paymentId", "merchantId", "gatewayCode", "gatewayRef", "gatewayRefundRef": "rfnd_...", "amount": 100000, "currency": "INR", "status": "PROCESSED", "reason": "Customer returned the item", "metadata": { }, "failure": null, "idempotencyKey": null, "createdBy": { "type": "user", "id": "usr_..." }, "simulate": null, "acquirerCode": "processed", "statusCode": "PROCESSED", "statusMessage": "The refund was processed by the acquirer.", "supplierMessage": null, "processedAt", "failedAt": null, "version": 1, "createdAt", "updatedAt" }`. `failure` = `{ code, message, retryable }`.

**Merchant**: `{ "id": "mer_...", "name": "Demo Store", "slug": "demo-store", "legalName": null, "website": null, "businessType": null, "contactEmail": "owner@demo.payflow.local", "status": "ACTIVE", "createdAt", "updatedAt" }` - detail and create responses add `"settings": MerchantSettings`.

**MerchantSettings**: `{ "id": "mset_...", "merchantId", "defaultCurrency": "INR", "captureMode": "auto", "paymentsEnabled": true, "routing": { "fallbackEnabled": true, "maxAttempts": 3 }, "pricing": { "platformFeeBps": 25, "platformFeeFixed": 0 }, "limits": { "minAmount": 100, "maxAmount": 50000000 }, "permissions": { "allowRefund": true, "allowStatusCheck": true }, "contacts": [], "updatedBy": "usr_...", "createdAt", "updatedAt" }`.

**User**: `{ "id": "usr_...", "email", "name", "role": "merchant", "merchantAccess": { "role": "USER", "permissions": ["ledger"] }, "merchantId": "mer_...", "status": "ACTIVE", "tokenVersion": 0, "lastLoginAt": null, "createdBy": "usr_...", "createdAt", "updatedAt" }` (never `passwordHash`).

**MerchantCredentials** (`GET .../credentials`): `{ "mid": "mer_demo000000000000000001", "secretAvailable": true, "createdAt", "lastUsedAt" }`. `POST .../credentials/reveal` returns `{ "secret": "pf_sk_..." }`; the create-merchant response carries `credentials: { mid, secret }`. The ApiKey document itself is not returned by any endpoint (never `keyHash` or `sealedSecret`).

**ActivityLog**: `{ "id": "act_...", "merchantId", "actor": { "type": "user", "id": "usr_...", "email": "ad***@payflow.local", "role": "admin" }, "action": "merchant.secret_viewed", "resourceType": "Merchant", "resourceId": "mer_...", "description": "Merchant secret of \"Demo Store\" viewed", "changes": null, "metadata": { "apiKeyId": "key_..." }, "requestId": "...", "ip": "127.0.0.1", "userAgent": "...", "createdAt" }`.

**Gateway**: `{ "id": "gw_...", "code": "razorpay", "name": "Razorpay", "description": "...", "enabled": true, "priority": 1, "supportedMethods": ["card","upi","netbanking","wallet"], "supportedCurrencies": ["INR"], "fees": { "card": { "percentBps": 236, "fixed": 0 }, "upi": { "percentBps": 236, "fixed": 0 }, "netbanking": { "percentBps": 236, "fixed": 0 }, "wallet": { "percentBps": 236, "fixed": 0 } }, "limits": { "minAmount": 100, "maxAmount": 50000000 }, "configuration": { "configured": true, "status": "merchant credentials", "mode": "test", "reason": null, "platformKeys": "not configured" }, "health": { "status": "UP", "lastCheckedAt": null, "lastUpAt": null, "lastDownAt": null, "consecutiveFailures": 0, "consecutiveSuccesses": 0, "lastLatencyMs": null, "lastError": null }, "circuit": { "state": "CLOSED", "consecutiveFailures": 0, "openedAt": null, "nextProbeAt": null, "lastTransitionAt": null, "reason": null }, "createdAt", "updatedAt" }`. A method the gateway does not offer has `fees.<method>: null`.

**GatewayDowntime**: `{ "id": "gwd_...", "gatewayCode", "isOpen": false, "startedAt", "endedAt", "durationMs": 45210, "detectedBy": "CIRCUIT_BREAKER", "reason": "5 consecutive failures", "lastError": "GATEWAY_UNAVAILABLE", "failureCount": 9, "createdAt", "updatedAt" }`.

**GatewayTransaction** (the gateway's side; admin only): `{ "id": "gtx_...", "gatewayCode": "razorpay", "kind": "PAYMENT", "gatewayRef": "order_...", "gatewayRefundRef": null, "gatewayPaymentRef": "pay_...", "paymentId", "attemptId", "refundId": null, "merchantId", "method", "currency", "amount", "amountCaptured", "amountRefunded", "fee", "tax", "status": "CAPTURED", "gatewayStatus": "captured", "source": "WEBHOOK", "lastSyncedAt", "demo": false, "errorCode": null, "pendingOutcome": null, "pendingResolveAt": null, "captureOnResolve": false, "authorizedAt", "capturedAt", "voidedAt": null, "processedAt": null, "failedAt": null, "settlementId": null, "settledAt": null, "createdAt", "updatedAt" }`.

**RoutingRule**: `{ "id": "rule_...", "merchantId": "mer_..." , "name": "UPI only on Razorpay", "description": null, "enabled": true, "priority": 10, "conditions": { "amountMin": null, "amountMax": null, "methods": ["upi"], "currencies": [], "cardNetworks": [] }, "strategy": "PRIORITY", "preferredGateways": [], "forcedGateways": ["razorpay"], "blockedGateways": [], "matchCount": 42, "lastMatchedAt": "...", "createdBy": "usr_...", "createdAt", "updatedAt" }`. `merchantId: null` = global rule.

**WebhookEndpoint**: `{ "id": "whe_...", "merchantId", "url": "https://merchant.example/webhooks/payflow", "description": null, "events": ["payment.captured","refund.processed"], "status": "ENABLED", "lastDeliveryAt": null, "lastSuccessAt": null, "lastFailureAt": null, "consecutiveFailures": 0, "createdBy": "usr_...", "createdAt", "updatedAt" }`.

**WebhookDelivery**: `{ "id": "whd_...", "merchantId", "endpointId", "url", "eventId": "evt_...", "eventType": "payment.captured", "payload": { "id": "evt_...", "type": "payment.captured", "apiVersion": "2026-01", "createdAt": "...", "merchantId": "mer_...", "data": { "payment": { } } }, "paymentId": "pay_...", "refundId": null, "status": "RETRYING", "attemptCount": 2, "maxAttempts": 14, "nextAttemptAt": "...", "lastAttemptAt": "...", "deliveredAt": null, "lastStatusCode": 500, "lastError": "HTTP 500", "attempts": [ { "attempt": 1, "startedAt": "...", "durationMs": 87, "statusCode": 500, "success": false, "error": "HTTP 500", "responseBody": "..." } ], "isReplay": false, "replayOf": null, "jobId": "job_...", "createdAt", "updatedAt" }`.

**InboundGatewayEvent**: `{ "id": "ige_...", "gatewayCode", "eventId", "type": "payment.captured", "gatewayRef", "gatewayRefundRef": null, "paymentId", "refundId": null, "merchantId", "status": "PROCESSED", "error": null, "payload": { }, "receivedCount": 1, "receivedAt", "processedAt", "createdAt", "updatedAt" }`.

**LedgerTransaction**: `{ "id": "ltx_...", "type": "PAYMENT_FEE", "idempotencyKey": "payment_fee:pay_...", "currency": "INR", "lines": [ { "accountId": "acc_...", "accountCode": "merchant_payable:mer_...:INR", "direction": "DEBIT", "amount": 11250 }, { "accountId": "acc_...", "accountCode": "gateway_receivable:razorpay:INR", "direction": "CREDIT", "amount": 10000 }, { "accountId": "acc_...", "accountCode": "platform_revenue:INR", "direction": "CREDIT", "amount": 1250 } ], "totalAmount": 11250, "description": "Fees for payment pay_...", "merchantId", "gatewayCode", "paymentId", "refundId": null, "settlementId": null, "metadata": { }, "postedAt", "createdAt" }`.

**Settlement**: `{ "id": "stl_...", "gatewayCode": "razorpay", "currency": "INR", "reference": "STL-RAZORPAY-20260131-4821", "periodStart", "periodEnd", "status": "POSTED", "grossAmount": 500000, "feeAmount": 10000, "refundAmount": 100000, "netAmount": 390000, "absorbedFeeAmount": 0, "paymentCount": 1, "refundCount": 1, "ledgerTransactionId": "ltx_...", "createdBy": "usr_...", "postedAt", "createdAt", "updatedAt" }`.

**SettlementItem**: `{ "id": "sti_...", "settlementId", "gatewayCode", "kind": "PAYMENT", "gatewayTransactionId": "gtx_...", "gatewayRef", "gatewayRefundRef": null, "paymentId", "refundId": null, "merchantId", "currency", "amount": 500000, "fee": 10000, "net": 490000, "occurredAt", "createdAt" }`.

---

## 15. OpenAPI

`GET /docs` serves Swagger UI for the document built by `src/docs/index.js`: the base `src/docs/openapi.yaml` (info, servers, security schemes `MerchantIdAuth` + `MerchantSecretAuth` (both required on `/api/v1`) and `BearerAuth`, shared parameters, the envelope schemas, shared error responses) merged with every `src/docs/paths/<module>.yaml`. Each engineer documents their own endpoints in their own file; nobody edits the base.

```yaml
# src/docs/paths/refund.yaml
tags:
  - name: Refunds
    description: Refunds of captured payments
paths:
  /api/v1/refunds/{refundId}:            # FULL path, including the mount
    get:
      tags: [Refunds]
      summary: Get a refund
      security: [{ ApiKeyAuth: [] }]
      parameters:
        - { name: refundId, in: path, required: true, schema: { type: string } }
      responses:
        '200':
          description: The refund
          content:
            application/json:
              schema:
                allOf:
                  - $ref: '#/components/schemas/SuccessEnvelope'
                  - type: object
                    properties: { data: { $ref: '#/components/schemas/Refund' } }
        '401': { $ref: '#/components/responses/Unauthorized' }
        '404': { $ref: '#/components/responses/NotFound' }
components:
  schemas:
    Refund:
      type: object
      properties:
        id: { type: string, example: ref_8fK2mQ0vXc1LrT5yB9nHaZ }
        amount: { type: integer, description: Minor units }
```

Rules: a file may have `tags`, `paths` and `components`; a path or a component name defined twice (in two files, or in a file and the base) fails the build of the document with an error naming both - prefix nothing, just keep names unique (your resource names are yours). Shared pieces available from the base: parameters `Page`, `Limit`, `Sort`, `From`, `To`, `IdempotencyKey`, `MerchantIdHeader`; schemas `SuccessEnvelope`, `ErrorEnvelope`, `ErrorBody`, `Pagination`; responses `BadRequest`, `Unauthorized`, `Forbidden`, `NotFound`, `Conflict`, `Unprocessable`. Document every endpoint of section 13 that you implement, with request and response examples. `tests`: `GET /docs/openapi.json` must keep answering 200 (the health test checks it), so a broken YAML file fails the suite.

---

## 16. Testing

- Jest 30, `npm test`. Test files are colocated: `src/modules/<module>/<name>.test.js` (unit and HTTP tests of a module), `tests/*.test.js` only for cross-module scenarios.
- **Real MongoDB, never mocked.** Each test file gets its own database `payflow_test_<file>_<random>`, created with all indexes and dropped afterwards. The dev database cannot be reached under `NODE_ENV=test` (`Database.connect` refuses it). Files run in parallel workers - never depend on another file's data.
- No network, no real timers for business waiting: the job worker is off (`queue.runUntilIdle()` runs jobs on demand), webhook targets are local `http.createServer` instances on port 0 created by the test. **Razorpay is never called**: the Razorpay keys are forced empty and `RAZORPAY_API_BASE_URL` points at a closed local port under test, and Razorpay tests use the real client on the in-memory Razorpay mock (`tests/fixtures/razorpayMock`, `registerRazorpayMock()`), which replaces only `fetch`; merchant clients built from it (`withCredentials`) keep the mock's `fetch`.
- Gateways in tests: the app registers only the (unconfigured) Razorpay client. Tests that need several gateways register the **simulated fixture gateways** explicitly - `registerSimulatedGateways()` from `tests/fixtures/simulatedGateway` (codes `sim_alpha`, `sim_bravo`, `sim_charlie`) - and insert their rows with `createGateways()`; their behaviour is set with `setSimulatorSettings(code, { forcedDown, successRate, ... })` or the `simulate` hint. `restoreGateways()` puts back Razorpay plus the fixture gateways the file registered.

```js
const {
	useTestDb,
	clearTestDb, // db lifecycle
	createMerchant,
	createUser,
	createAdmin,
	createApiKey,
	createGateways,
	createMerchantWithTeam,
	createPayment,
	createPaymentMethodMasters, // the default payment-method masters, as at boot
	createPaymentMethodMaster, // one master: createPaymentMethodMaster('banks', { code, name, active })
	DEFAULT_PASSWORD,
	api,
	asUser,
	asMerchant,
	bearer, // supertest clients
	installFakeGateways,
	restoreGateways,
	buildFakeCallback,
	FakeGatewayClient,
} = require('../../../tests/helpers');
const ledgerService = require('../ledger/service.js');
const { queue } = require('../../shared/queue/index.js');
const { ok } = require('../../shared/utils/serviceResult.js');

describe('refunds', () => {
	useTestDb();                                 // beforeAll: fresh database + indexes; afterAll: drop + disconnect
	let team, gateways;

	beforeEach(async () => {
		await clearTestDb();
		team = await createMerchantWithTeam(); // { merchant, owner, developer, analyst, apiKey, apiKeySecret }
		await createGateways(); // the three fixture gateway rows (sim_alpha, sim_bravo, sim_charlie)
		gateways = installFakeGateways(); // { sim_alpha, sim_bravo, sim_charlie } scriptable fakes
		jest.spyOn(ledgerService, 'postRefund').mockResolvedValue(ok({ transaction: { _id: 'ltx_test' } }));
	});
	afterEach(() => restoreGateways());

	it('refunds a captured payment', async () => {
		const payment = await createPayment(team.merchant._id); // CAPTURED, 500000, sim_bravo
		gateways.sim_bravo.script('refund', { outcome: 'SUCCESS' });

		const res = await asMerchant(team.merchant._id, team.apiKeySecret)
			.post(`/api/v1/payments/${payment._id}/refunds`)
			.set('Idempotency-Key', 'refund-1')
			.send({ amount: 100000 });

		expect(res.status).toBe(201);
		expect(res.body.data).toMatchObject({
			status: 'PROCESSED',
			amount: 100000,
		});
		expect(gateways.sim_bravo.calls.refund).toHaveLength(1);
		await queue.runUntilIdle(); // run the webhook.deliver jobs that were enqueued
	});
});
```

| Helper | Notes |
|---|---|
| `useTestDb(label?)`, `createTestDb`, `dropTestDb`, `clearTestDb` | one database per file; `clearTestDb()` in `beforeEach` for isolation between tests |
| `createMerchant(overrides)` | `{ ...merchant, settings }`; `overrides.settings` = partial settings; `overrides.acquirers` = acquirer entries to create (default `DEFAULT_TEST_ACQUIRERS`: ACTIVE, verified `sim_bravo` 1, `sim_charlie` 2, `sim_alpha` 3, `razorpay` 4 with the mock's account; `[]` = none) |
| `createUser({ merchantId, role, password, ... })`, `createAdmin()` | returned object has `_id`, `role`, `merchantId`, `tokenVersion` and the plain `password` |
| `createApiKey(merchantId, overrides)` | `{ apiKey, secret }` - inserts a merchant secret directly (one `ACTIVE` key per merchant) |
| `createGateways(overridesByCode)` | inserts the three fixture gateway rows (raw `$set` overrides: `{ sim_alpha: { enabled: false }, sim_charlie: { 'simulator.forcedDown': true } }`); not the Razorpay row |
| `createRazorpayGateway(set?)` | inserts the production `razorpay` row (as at boot) |
| `createAcquirer(merchantId, gatewayCode, overrides?)` -> entry | writes one acquirer entry straight to the store (no gateway call): ACTIVE, verified now, priority 1, title = code unless overridden (`verifiedAt: null` for an unverified one); Razorpay defaults to the mock's account |
| `registerSimulatedGateways(codes?)`, `setSimulatorSettings`, `resetSimulatorSettings`, `SIM_CALLBACK_JOB` | `tests/fixtures/simulatedGateway` - the fixture gateways and their callback job |
| `registerRazorpayMock(clientOptions?, mockOptions?)` -> `{ mock, client }` | Real client with mocked HTTP. The mock supports multiple accounts, test checkout, status polling, refunds and sync. |
| `createMerchantWithTeam(overrides)` | `{ merchant, owner, developer, analyst, apiKey, apiKeySecret }` |
| `createPayment(merchantId, overrides)` | inserts a payment document directly (default `CAPTURED`, 500000 INR, card, `sim_bravo`) - no gateway row, no ledger posting |
| `api()` | unauthenticated supertest agent of the app |
| `asUser(user, { merchantId })` | client with the user's access token; `merchantId` sets `X-Merchant-Id` (admin selecting a merchant) |
| `asMerchant(merchantId, secret, { headers }?)` | merchant API client: `X-Merchant-Id` + `X-Merchant-Secret` |
| `asMerchantStored(merchantId, secret)` | the same client for tests of the stored result: `res.body.data` = the stored Payment / Refund, `res.wire` = the real PayFlow-shaped body |
| `installFakeGateways(codes?)` / `restoreGateways()` | replaces the registered clients by `FakeGatewayClient`s (default: the three fixture codes); `fake.script(method, ...results)` queues partial `GatewayResult`s per call (unscripted calls succeed), `fake.calls.<method>` records requests, `fake.reset()` |
| `buildFakeCallback(event)` | `{ rawBody, signature }` for `POST /webhooks/gateways/:code` when fake gateways are installed (`event` = `NormalizedGatewayEvent` fields such as `{ type, gatewayRef, paymentId, amount, fee }`; `eventId` and `occurredAt` are generated when omitted; send `rawBody` as the body with `Content-Type: application/json` and `signature` in `X-Gateway-Signature`) |

Rules for tests:

1. Test behaviour through the public surface (HTTP with supertest, or the service function), assert on the envelope and on what is in the database.
2. Other modules' services: `jest.spyOn(otherService, 'fn')` (works because of section 5.2; `restoreMocks` is on, spies are reset after each test). Your own module: never mock it. Gateways: fakes or the simulated fixture gateways; Razorpay through `registerRazorpayMock()` - never the network.
3. Concurrency claims need a concurrency test (`Promise.all` of N requests): idempotent create, double capture, refunds exceeding the captured amount, one webhook delivery per event, one settlement per gateway transaction.
4. Money logic gets property tests with `fast-check` where it is arithmetic (fee calculation, allocation, ledger balance: debits always equal credits after any sequence of postings).
5. Every endpoint: one success test, its endpoint-specific errors, a role that is refused, and another merchant's resource (-> `404`).
6. `tests/foundation.contract.test.js` must stay green: it checks that the cross-module functions and mounts of this contract still exist.

Foundation test suites that exist and pass (use them as examples): `src/core/ApiResponse.test.js`, `src/database/index.test.js`, `src/database/dbo/paymentDBO.test.js`, `src/middleware/auth.test.js`, `src/middleware/idempotency.test.js`, `src/modules/health/health.test.js`, `src/shared/lock/LockManager.test.js`, `src/shared/queue/JobQueue.test.js`, `src/shared/utils/money.test.js`, `src/shared/utils/crypto.test.js`.

---

## 17. Panel notes (frontend engineers)

- The panel talks to `http://localhost:4000` and uses only `/core/*` (section 13.1-13.14). It never calls `/api/v1` or `/webhooks`.
- Send `Authorization: Bearer <accessToken>` on every call. On `401` with `error.code` `TOKEN_EXPIRED` or `INVALID_TOKEN`: call `POST /core/auth/refresh` once with the refresh token, retry the request, and sign the user out if the refresh fails. `403 USER_DISABLED`: sign out and show the message. `403 MERCHANT_SUSPENDED`: the same for a merchant user; for staff it is about the selected merchant (creating a payment), so only show the message.
- An admin picks a merchant in a selector (from `GET /core/merchants`); the panel then sends `X-Merchant-Id: <id>` on every request. No selection = all merchants (lists show a merchant column; actions that need a merchant answer `400 MERCHANT_REQUIRED` - ask the admin to pick one). Other roles never send the header.
- Build the menu and route guards from `permissions` (`parentLabel`, `childLabel`, `canView`, `canWrite`; section 10). Hide write actions when `canWrite` is false; the API refuses them anyway.
- Read `status` first, then `data`; show `message` in toasts; show `error.details.issues[]` next to form fields (`path` is the field name, dotted for nested fields); quote `X-Request-Id` in error dialogs.
- Lists: `page`, `limit`, `sort`, filters as query parameters; the `pagination` block drives the paginator. Multi-select filters are comma separated.
- Money arrives in minor units: display `amount / 100` with the currency, send integers back. Never do arithmetic on formatted values.
- Send an `Idempotency-Key` (a UUID generated when the form opens, reused on retry) with create payment, capture, cancel and refund.
- The merchant secret is fully masked (no prefix, no last characters). Fetch it with `POST .../credentials/reveal` only when the user asks to see it, and drop it from memory when it is hidden. `secretAvailable: false`: say that it is not available yet. There is no regeneration.
- Status colours: never red anywhere in the panel. Use the blue / navy / green palette of the design system with icons and labels to tell states apart (a failed state is dark navy with an icon and a clear label, a positive state green).
- Live pages (payment detail while `PENDING`, gateway health, dashboard): poll every 5-10 seconds; there is no websocket.
- The dev-only tools (the webhook sink URLs `http://localhost:4000/webhooks/sink/<ok, fail, slow or flaky>`, the seeded demo history) make the demo scenarios reproducible: a Razorpay outage with an open circuit, a webhook that is retried. The gateway simulator controls and the `simulate` hint no longer exist for the panel (the simulated gateways are a test fixture); a Razorpay test payment needs the merchant's own Razorpay test keys in its acquirer entry and a browser (`nextAction.url`). Show each gateway's `configuration.status` (Razorpay: "merchant credentials") and the callback URL when available.

---

## 18. Decisions that differ from the first draft

For anybody who read the earlier TypeScript-era contract: that document and the `backend/` folder are gone. The product rules (state machine, routing, simulator, ledger, webhooks) are the same; structure, names and casing changed.

| Topic | Now |
|---|---|
| Language / structure | CommonJS JavaScript in `payflow-server/src/{core,database,middleware,modules,schema,shared,types,docs}`; module = `route.js` + `controller.js` + `service.js` |
| Mounts | one router per prefix, mounted in `app.js`: `/api/v1/payments`, `/api/v1/refunds`, `/core/<module>`, `/webhooks`; extra router files `apiRoute.js` (payment, refund) and `inboundRoute.js` (webhook) |
| Envelope | `{ status, message, data, error: { code, type, details }, pagination }` - `status` is a boolean, pagination is `{ currentPage, limit, totalPages, totalItems }` |
| Service results | `{ success, statusCode, message, data }` objects; `unwrap()` between modules |
| Errors | `ApiError.x(message, code, details)`; codes in `src/types/errorCodes.js` |
| Casing | statuses, strategies, outcomes UPPER_SNAKE (`CAPTURED`, `PRIORITY`); roles, methods, gateway codes, capture mode lowercase |
| Payment statuses | no `VOIDED`: a voided authorization is `CANCELLED` |
| Field names | `gatewayRef` / `gatewayRefundRef` (the gateway's ids); `preferredGateways` / `forcedGateways` / `blockedGateways` on rules; `MerchantSettings` is its own collection; `SettlementItem` has its own collection |
| Events | no event bus: `webhookService.dispatchEvent(input, { session })` inside the state-change transaction |
| Gateway client | `voidPayment` (not `void`), `fetchRefundStatus` added, results built with `buildGatewayResult` |
| Jobs | each module has `jobs.js` (`registerJobs`, `scheduleRecurringJobs`); names in `src/types/jobNames.js` |
| Circular requires | `Object.assign(module.exports, {...})` + require the whole service object |
| Permissions | login / me return a `permissions` array (`parentLabel`, `childLabel`, `canView`, `canWrite`) |
| Tooling | ESLint 8 (legacy config) + Prettier, Jest 30, `uuid` pinned to v11 (v12+ is ESM-only), Express 5, Mongoose 9, Joi 18, EJS 3 (hosted checkout views) |
| Acquirers (Dec 2026) | One real acquirer, Razorpay in test mode (`razorpay`); hosted checkout page; authenticated status polling; `gateway_transactions` written from Razorpay + a sync job; simulators moved to `tests/fixtures/simulatedGateway`, their codes and panel controls removed; gateway codes validated against registered clients; `503 GATEWAY_NOT_CONFIGURED` without keys. Onboarding: docs/ACQUIRERS.md |
| Merchant acquirer accounts (Dec 2026) | Payments, refunds, polls, checkout and sync use EACH MERCHANT'S OWN acquirer keys (its acquirer entry), never `.env` keys or another merchant's: per-merchant clients (`withCredentials`, `gateways/merchantClients.js`, cached 60 s, dropped on acquirer changes), `acquirerAccount` on payments / attempts / refunds, authenticated status polling; health probe and sync per merchant; `RAZORPAY_*` optional (seed, health probe). Section 8.7 |
| Payment-method masters and services (Dec 2026) | Masters of cards / UPI apps / banks / wallets (`/core/payment-methods/:kind`, logo upload, seeded insert-only), BIN mapping with CSV upload (data only), gateway services (`/core/gateways/:code/services`; the `enabled` flags are `supportedMethods`, bank / wallet overrides in `gateway_services`), merchant payment methods (`/core/merchants/:id/payment-methods`, STORED ONLY - no `422` at creation, no routing rejection; used by the hosted checkout). Multipart uploads through `multer` (memory, strict limits), the API's only multipart parser. Sections 13.2, 13.6, 13.20, 13.21 |
| Checkout methods and paid method (Dec 2026) | The hosted checkout shows only merchant methods x gateway services x declared method (`IGatewayClient.checkoutMethodConfig`, Razorpay `config.display`); nothing allowed -> unrestricted + `CHECKOUT_METHODS_UNRESTRICTED`. `paidMethod` on payments from the acquirer's answers; a mismatch keeps the outcome and records `PAID_METHOD_MISMATCH` + activity `payment.paid_method_mismatch`. Effective acquirer code = services `acquirerCode` || `client.defaultAcquirerCode()` || master code (Razorpay ships its codes for the seeded banks / wallets). Section 8.8 |
