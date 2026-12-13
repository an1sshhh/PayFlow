# PayFlow - Engineering Contract

Version 2 (Node.js / CommonJS structure). This file is the single source of truth for everybody building PayFlow in parallel. If something you need is not written here, do not guess: use the closest rule in this file and report the gap.

**Acquirers (December 2026).** PayFlow ships exactly one real acquirer: **Razorpay in TEST mode** (`razorpay`). The three simulated gateways (`razorpay_sim`, `stripe_sim`, `payu_sim`) were removed from the application; the simulator survives only as a **test fixture** (`payflow_api/tests/fixtures/simulatedGateway`, codes `sim_alpha`, `sim_bravo`, `sim_charlie`) that tests register explicitly. How to onboard another acquirer: [`docs/ACQUIRERS.md`](ACQUIRERS.md).

**What exists already (the foundation, built and tested):** project scaffold, config, Express app with every route mounted, response envelope and error handling, all Mongoose models and DBO helpers, all status constants, loggers, utilities, the Mongo lease lock, the Mongo job queue, authentication / role / idempotency / rate-limit middleware, the health module, OpenAPI base, test helpers, seed and traffic scripts. Every other module is a mounted placeholder that answers `501 NOT_IMPLEMENTED` until its owner replaces it.

**How to read it:** sections 1-6 are rules for everybody. Section 7 is the data model. Sections 8-12 are the business rules and the cross-module function signatures. Section 13 lists every REST endpoint. Sections 14-17 are resource shapes, OpenAPI, testing and panel notes. Section 18 lists the decisions that differ from the first draft of the project.

---

## 1. Architecture

PayFlow is a payment orchestration platform: a merchant sends one payment request, PayFlow picks the best payment gateway, falls back to another one when a gateway is down, keeps a double-entry ledger, notifies the merchant through signed webhooks and reconciles its books against the gateways' own records. The one acquirer PayFlow ships is **Razorpay in test mode** (`razorpay`); its keys live only in `payflow_api/.env`. Card / UPI entry happens in Razorpay Checkout on PayFlow's hosted checkout page (section 13.18).

```
Payflow/
  payflow_api/      Node.js 24, CommonJS, Express 5, Mongoose 9, MongoDB 8 (replica set rs0)   port 4000
  payflow_panel/    Angular admin panel (consumes only the REST contract of section 13)        port 4200
  docs/CONTRACT.md  this file
```

Fixed decisions:

| Topic | Decision |
|---|---|
| Language | Plain JavaScript, CommonJS (`require` / `module.exports`). No TypeScript in the API. |
| Database | MongoDB replica set; **multi-document transactions for everything that moves money** (`Database.withTransaction`). |
| No Redis | Locks = Mongo lease locks (`shared/lock`). Background work = Mongo job queue (`shared/queue`). Idempotency = Mongo collection. |
| Money | Integer **minor units** (paise) everywhere, default currency `INR`. Never a float, never a decimal string. |
| Gateways | Acquirer clients behind `IGatewayClient` + `GatewayFactory` (Razorpay; others onboarded by the owner, docs/ACQUIRERS.md). The acquirer's own record of every payment / refund is copied into `gateway_transactions` from its responses, webhooks and a sync job - the external side for settlements and reconciliation. |
| Panel auth | JWT (HS256) access + refresh token, roles `admin`, `owner`, `developer`, `analyst`. |
| Merchant API auth | MID in `X-Merchant-Id` + merchant secret in `X-Merchant-Secret` (one active secret per merchant, issued at onboarding); the secret is stored as SHA-256 hash, only its prefix and last 4 characters are ever shown again. |
| Events | No in-process event bus. A state change calls `webhookService.dispatchEvent(...)` inside its own transaction (transactional outbox: deliveries + jobs commit with the state change). |

### 1.1 Three API surfaces

| Surface | Mount | Caller | Auth |
|---|---|---|---|
| Merchant server API | `/api/v1/...` | the merchant's backend | MID + merchant secret (`validateMerchant`) |
| Panel API | `/core/...` | the admin panel | JWT (`authenticate` + `requireRole`) |
| Inbound gateway callbacks | `/webhooks/...` | the acquirers (Razorpay: `/webhooks/razorpay`) | HMAC signature in the header the client declares (`X-Razorpay-Signature`; default `X-Gateway-Signature`) |
| Hosted checkout pages | `/checkout/...` | the customer's browser | short-lived signed token in the link (HTML pages, section 13.18) |

Plus `/health` (no auth) and `/docs` (Swagger UI, no auth).

### 1.2 Request lifecycle

```
express.json (keeps req.rawBody) -> cookieParser -> hpp -> securityHeaders (helmet) -> cors
  -> centralizedLogger   assigns req.requestId, sets X-Request-Id, logs REQUEST_RECEIVED / RESPONSE_SENT
  -> apiRateLimiter
  -> router of the mount
       route.js:      auth middleware -> requireRole(...) -> [requireMerchantScope] -> [idempotency()] -> controller
       controller.js: validate (src/schema) -> service -> ApiResponse        (try/catch -> next(error))
       service.js:    business logic, returns a ServiceResult, calls DBOs / models / other services
  -> notFoundHandler  (404 ROUTE_NOT_FOUND)
  -> apiErrorHandler  (the only place an error response is written)
```

`src/app.js` builds the app and exports it (no I/O). `src/index.js` boots: connect -> `ensureIndexes()` -> `ensureDefaultGateways()` (the `razorpay` row only) -> schedule recurring jobs + start the job worker (when `JOBS_ENABLED`) -> listen; `SIGINT` / `SIGTERM` shut down gracefully (stop accepting, drain the worker, disconnect).

---

## 2. Folder map and ownership

**Only create or edit files you own.** Everything marked FOUNDATION is frozen: do not edit it; if you need a change, report it (additive changes to `src/types/*.js`, `src/schema/common.js` and `tests/helpers` are the usual cases - ask, they are cheap).

```
payflow_api/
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
| **ENG-B** gateways + routing | `src/modules/payment/gateways/**` (acquirer clients - today `razorpay/` - and the `RegisterGateways.js` registration lines - but NOT `IGatewayClient.js`, `GatewayFactory.js`, `gatewayResult.js`, which are FOUNDATION), `src/modules/checkout` (hosted checkout page), `src/modules/gateway`, `src/modules/routing` | `src/schema/{gateway,routing}.js`, `src/docs/paths/{gateway,routing}.yaml` |
| **ENG-C** payments + refunds | `src/modules/payment/{route,apiRoute,controller,service,jobs}.js` and helper files at that level (not `gateways/`), `src/modules/refund` | `src/schema/{payment,refund}.js`, `src/docs/paths/{payment,refund}.yaml` |
| **ENG-D** webhooks | `src/modules/webhook` (`route.js`, `inboundRoute.js`, `controller.js`, `service.js`, `jobs.js`, helpers) | `src/schema/webhook.js`, `src/docs/paths/webhook.yaml` |
| **ENG-E** money + insight | `src/modules/ledger`, `src/modules/settlement`, `src/modules/reconciliation`, `src/modules/dashboard` | `src/schema/{ledger,settlement,reconciliation,dashboard}.js`, `src/docs/paths/{ledger,settlement,reconciliation,dashboard}.yaml` |
| **Frontend (4)** | `payflow_panel/**` | consume section 13 + 14 only; never import from `payflow_api` |

File conventions inside a module (all mounted already - you never edit `src/app.js`):

| File | Purpose |
|---|---|
| `route.js` | Express router of the panel mount (`/core/<mount>`). Paths are relative to the mount. |
| `apiRoute.js` | payment, refund only: router of the merchant API mount (`/api/v1/payments`, `/api/v1/refunds`). |
| `inboundRoute.js` | webhook only: router of `/webhooks` (gateway callbacks + dev sink). |
| `controller.js` | HTTP glue. One exported async function per endpoint. |
| `service.js` | Business logic. Exports attached with `Object.assign(module.exports, {...})` (section 5.2). |
| `jobs.js` | gateway, payment, refund, webhook, reconciliation: `registerJobs(queue)` and optional `async scheduleRecurringJobs(queue)`; already wired in `src/shared/queue/RegisterJobs.js`. |
| `<name>.test.js` | Jest tests, colocated. |

Acquirer clients: `src/modules/payment/gateways/<code>/index.js` exports a class extending `IGatewayClient` - today only `razorpay/` (`index.js` client, `transport.js` HTTP, `mapper.js`, `signature.js`, `settings.js`). Register them in `RegisterGateways.js`:

```js
GatewayFactory.register(GatewayCode.RAZORPAY, new RazorpayClient());
```

The simulated gateways live in `payflow_api/tests/fixtures/simulatedGateway/` (test fixture; nothing under `src/` can register them). The hosted checkout page is `src/modules/checkout/` + `payflow_api/views/checkout/` (EJS).

---

## 3. Running and configuration

```bash
cd payflow_api
cp .env.example .env        # already done on the dev machine
npm install
npm run seed                # idempotent: razorpay row, admin, demo merchant + team + API key, routing rules,
                            # webhook endpoints (dev sink) and 14 days of DEMO history generated through the real
                            # Razorpay client on the in-memory Razorpay mock - no network, no keys (scripts/seed.js)
npm run seed -- --reset     # DROPS the database named in MONGODB_URI first, then seeds (dev only)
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
| Owner / developer / analyst | `owner@demo.payflow.local`, `developer@demo.payflow.local`, `analyst@demo.payflow.local` / `Demo@12345` |
| API key | `pf_sk_DemoKeyPayFlowLocalDevelopment0000000001` |

**`src/config.js` is the only file that reads `process.env`.** Everything else does `const config = require('../../config.js')`. Keys (env variable -> config path, default):

| Env | Config path | Default |
|---|---|---|
| `NODE_ENV` | `environment`, `isProd`, `isTest`, `isDev`. Only `development` and `test` are relaxed (development default secrets, insecure webhook targets, dev sink, error details); unset or any other value is `isProd: true` | `production` |
| `PORT`, `APP_URL` | `port`, `appUrl` | `4000`, `http://localhost:4000` |
| `MONGODB_URI`, `DB_MAX_POOL_SIZE` | `db.uri`, `db.maxPoolSize` (`db.testDbPrefix` = `payflow_test_`) | see above, `50` |
| `CORS_ORIGINS` | `corsOrigins` (array) | `http://localhost:4200` |
| `LOG_DIR`, `LOG_FILE_NAME`, `LOG_LEVEL`, `LOG_CONSOLE`, `LOG_MAX_FILES` | `logging.*` | `./logs`, `payflow_api`, `info`, `true`, `14d` |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `JWT_ACCESS_TTL_SEC`, `JWT_REFRESH_TTL_SEC` | `jwt.accessSecret`, `jwt.refreshSecret`, `jwt.accessTtlSec`, `jwt.refreshTtlSec` (`jwt.issuer` = `payflow`). When `isProd`, both secrets are required (see below) | a development secret (development / test only), same, `3600`, `604800` |
| `BCRYPT_ROUNDS` | `bcryptRounds` | `10` |
| `IDEMPOTENCY_TTL_HOURS`, `IDEMPOTENCY_LOCK_MS` | `idempotency.ttlMs`, `idempotency.lockMs` | 24 h, `60000` |
| `JOBS_ENABLED`, `JOBS_POLL_MS`, `JOBS_CONCURRENCY`, `JOBS_LEASE_MS` | `jobs.enabled`, `jobs.pollMs`, `jobs.concurrency`, `jobs.leaseMs` (`jobs.completedRetentionMs` 24 h, `jobs.deadRetentionMs` 7 d) | `true`, `500`, `5`, `30000` |
| `LOCK_DEFAULT_TTL_MS` | `locks.defaultTtlMs` | `10000` |
| `WEBHOOK_MAX_ATTEMPTS`, `WEBHOOK_RETRY_BASE_MS`, `WEBHOOK_RETRY_MAX_MS`, `WEBHOOK_TIMEOUT_MS`, `WEBHOOK_SIGNATURE_TOLERANCE_SEC` | `webhooks.maxAttempts`, `.retryBaseMs`, `.retryMaxMs`, `.timeoutMs`, `.signatureToleranceSec` (`.maxEndpointsPerMerchant` 10, `.secretRotationGraceMs` 24 h) | `6`, `5000`, `3600000`, `5000`, `300` |
| `GATEWAY_CALLBACK_SECRET`, `GATEWAY_TIMEOUT_MS`, `HEALTH_CHECK_INTERVAL_MS`, `CB_FAILURE_THRESHOLD`, `CB_OPEN_MS` | `gateways.callbackSecret` (PayFlow's own `t=,v1=` callback format, for acquirers that use it), `.timeoutMs`, `.healthCheckIntervalMs`, `.circuit.failureThreshold`, `.circuit.openMs` (`.metricBucketMs` 60000, `.metricRetentionMs` 7 d) | -, `3000`, `15000`, `5`, `30000` |
| `SIMULATOR_ALLOW_HINTS` | `simulator.allowHints` (the `simulate` hint, understood only by the test fixture gateways) | `true` under test, else `false` |
| `GATEWAY_CREDENTIALS_KEY` | `gatewayCredentials.key` (a 32-byte `Buffer`, not enumerable: serializing the config never carries it) - the AES-256-GCM master key of `merchant_gateway_credentials` (`src/shared/utils/secretBox.js`). **Required in every environment**: config loading throws when it is missing or does not decode from base64 to exactly 32 bytes; the error names the setting and the generate command (`node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`), never the value | none (required) |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | `razorpay.keyId`, `.keySecret`, `.webhookSecret` - **only in `.env`, supplied by the owner, never logged** | empty (= "not configured") |
| `RAZORPAY_MODE`, `RAZORPAY_ALLOW_LIVE` | `razorpay.mode` (must be `test`), `razorpay.allowLive` (refuses `rzp_live_` keys / live mode unless true) | `test`, `false` |
| `RAZORPAY_TIMEOUT_MS`, `RAZORPAY_MAX_RETRIES`, `RAZORPAY_RETRY_BASE_MS`, `RAZORPAY_DISPLAY_NAME` | `razorpay.requestTimeoutMs` (one HTTP request), `.maxRetries` (idempotent requests only), `.retryBaseMs`, `.displayName` (`.apiBaseUrl` `https://api.razorpay.com/v1`, `.checkoutScriptUrl`) | `8000`, `2`, `300`, `PayFlow` |
| `PUBLIC_BASE_URL` | `publicBaseUrl` - base of the hosted checkout links customers open | `APP_URL` |
| `CHECKOUT_TOKEN_SECRET`, `CHECKOUT_TOKEN_TTL_SEC` | `checkout.tokenSecret`, `checkout.tokenTtlSec`. When `isProd`, the secret is required (see below) | a development secret (development / test only), `900` |
| `ROUTING_WINDOW_MINUTES`, `ROUTING_MIN_SAMPLES`, `ROUTING_DEFAULT_STRATEGY` | `routing.windowMinutes`, `.minSamples`, `.defaultStrategy` (`.priorSuccessRate` 0.9, `.degradedPenalty` 0.85, `.degradedBelowSuccessRate` 0.7) | `60`, `10`, `SUCCESS_RATE` |
| `PAYMENT_MAX_ATTEMPTS`, `PAYMENT_PENDING_POLL_MS`, `PAYMENT_PENDING_MAX_AGE_MS`, `PAYMENT_STUCK_AFTER_MS` | `payments.maxAttempts`, `.pendingPollMs`, `.pendingMaxAgeMs`, `.stuckAfterMs` (`.lockTtlMs` 15000, `.lockWaitMs` 5000) | `3`, `5000`, `900000`, `120000` |
| `PAYMENT_AUTHORIZED_CHECK_AFTER_MS`, `PAYMENT_AUTHORIZED_RECHECK_MS` | `payments.authorizedCheckAfterMs`, `.authorizedRecheckMs` (job `payment.sweep_authorized`) | `3600000`, `3600000` |
| `PLATFORM_FEE_BPS_DEFAULT` | `platform.defaultFeeBps` | `25` |
| `RATE_LIMIT_WINDOW_MS`, `RATE_LIMIT_MAX`, `AUTH_RATE_LIMIT_MAX` | `rateLimit.windowMs`, `.max`, `.authMax` (`rateLimit.enabled` = not test) | `60000`, `600`, `20` |
| `AUTH_ACCOUNT_RATE_LIMIT_MAX`, `AUTH_ACCOUNT_RATE_LIMIT_WINDOW_MS` | `rateLimit.authAccountMax`, `.authAccountWindowMs`: failed sign-ins per account (normalized email) from any IP, on `POST /core/auth/login` (section 4.9) | `10`, `900000` |
| - | `apiKeys.lastUsedThrottleMs` 60000, `health.diskUsageThreshold` 95, `bodyLimit` `100kb` |  |

**Production secrets.** When `isProd`, `src/config.js` refuses to load (the process does not start) unless `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` and `CHECKOUT_TOKEN_SECRET` are set, are at least 32 characters, are not a public placeholder (`change-me` ...) and the two JWT secrets differ. The error names the settings, never their values.

Under `NODE_ENV=test` (set by `tests/helpers/jest.env.js`): a fixed public `GATEWAY_CREDENTIALS_KEY`, `JOBS_ENABLED=false`, Razorpay keys forced empty (the owner's `.env` keys never reach the suite; Razorpay tests use the in-memory mock), `BCRYPT_ROUNDS=4`, `WEBHOOK_RETRY_BASE_MS=50`, `WEBHOOK_TIMEOUT_MS=1000`, `PAYMENT_PENDING_POLL_MS=50`, rate limiting off, file/console logging off.

---

## 4. Conventions

### 4.1 Response envelope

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
- `ApiResponse` runs `data` through `toPublic()`: `_id` becomes `id`, `__v` is dropped, at every depth. **JSON always says `id`, the database always says `_id`.** Fields declared `select: false` (`passwordHash`, `keyHash`, `secret`, `previousSecret`) are never returned.
- Success statuses: `200` read / update / action, `201` resource created, `202` work queued (reconciliation run). Deletes answer `200` with the deleted resource (or `{ id }`).

### 4.2 Identifiers, casing, money, dates

- **Ids** are strings: prefix + `_` + 22 base62 characters (`pay_8fK2...`). Prefixes: section 7.2. Create with `newId('payment')`; models generate their own `_id`.
- **Casing rule.** UPPER_SNAKE for everything that is a status, state, outcome, strategy, severity, type of ledger / discrepancy / job (`CAPTURED`, `SUCCESS_RATE`, `HALF_OPEN`). lowercase for roles (`admin`), payment methods (`card`, `upi`, `netbanking`, `wallet`), card networks (`visa`), gateway codes (`razorpay`), capture mode (`auto`, `manual`), payment source (`api`, `panel`), actor types (`user`, `api_key`, `system`, `gateway`). Dotted lowercase for webhook event names (`payment.captured`), job names (`webhook.deliver`), activity actions (`api_key.created`). JSON field names are camelCase.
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
router.post('/', requireRole(RoleSets.WRITE), requireMerchantScope, idempotency(), controller.createRefund);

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
| `q` | where offered: case-insensitive match documented per endpoint (escape the user input before building a RegExp) |

```js
const { parsePagination, parseSort, paginate, dateRangeFilter } = require('../../shared/utils/pagination.js');

const { page, limit } = parsePagination(query);
const { sort } = parseSort(query.sort, ['createdAt', 'amount', 'status']);       // null -> return fail(400, ...)
const filter = { ...(ctx.merchantId ? { merchantId: ctx.merchantId } : {}), ...dateRangeFilter(query.from, query.to) };
const { items, pagination } = await paginate(Payment, filter, { page, limit, sort });
return page(items, pagination);      // serviceResult.page
```

### 4.6 Authentication, roles, merchant scoping

**Merchant API (`/api/v1`)** - `validateMerchant` (`src/middleware/apiKeyAuth.js`). Two headers, both required: `X-Merchant-Id: mer_...` (the MID) and `X-Merchant-Secret: pf_sk_...` (the merchant secret). `X-API-Key` and `Authorization: Bearer pf_sk_...` are not accepted. Check order: (1) both headers present, (2) secret format, (3) key looked up by SHA-256, (4) key `ACTIVE` and not expired, (5) `key.merchantId === X-Merchant-Id`, (6) merchant exists, (7) merchant `ACTIVE`. Sets `req.merchant` (lean merchant), `req.merchantId`, `req.apiKey = { id, merchantId, name, prefix }`, `req.actor = { type: 'api_key', id }`. Errors: `401 UNAUTHENTICATED` (a header missing), `401 INVALID_CREDENTIALS` (steps 2-6: bad or unknown secret, MID mismatch, unknown merchant, revoked or expired secret - one message, so a caller cannot tell which part was wrong), `403 MERCHANT_SUSPENDED`.

**Panel API (`/core`)** - `authenticate` (`src/middleware/auth.js`). `Authorization: Bearer <access JWT>`. The token only identifies the user: role, merchant and status are read from the database on every request and the token's `tv` claim must equal `User.tokenVersion` (logout, password change and disabling take effect immediately). Sets `req.user = { id, email, name, role, merchantId, status }`, `req.actor = { type: 'user', id, email, role }`. Errors: `401 UNAUTHENTICATED`, `401 INVALID_TOKEN`, `401 TOKEN_EXPIRED`, `403 USER_DISABLED`, `403 MERCHANT_SUSPENDED` (not for admins).

**Roles** (`src/middleware/roleAccessCheck.js`), always after `authenticate`:

| Helper | Effect |
|---|---|
| `requireRole(...roles)` | `403 FORBIDDEN` unless the user's role is listed. Then sets `req.merchantId`: **owner / developer / analyst -> always their own merchant** (naming another one in `X-Merchant-Id` or `?merchantId=` is `403 FORBIDDEN`); **admin -> the merchant named in `X-Merchant-Id` / `?merchantId=`** (`404 MERCHANT_NOT_FOUND` if unknown) **or `null` = all merchants**. |
| `requireMerchantScope` | `400 MERCHANT_REQUIRED` when `req.merchantId` is null (an admin must pick a merchant for actions that need one). |
| `scopeToMerchantParam('merchantId')` | for `/core/merchants/:merchantId/...`: the path parameter becomes the scope; non-admins may only name their own merchant (`403`). |
| `merchantFilter(req)` | `{ merchantId }` or `{}` (unscoped admin). |
| `assertMerchantAccess(ctx, resource.merchantId, 'Payment', id)` | throws `404 NOT_FOUND` when a resource loaded by id belongs to another merchant (existence is never revealed). |

Role sets (`RoleSets` in `src/types/roles.js`): `ALL` = admin, owner, developer, analyst (reads); `WRITE` = admin, owner, developer; `MANAGE` = admin, owner; `ADMIN` = admin. The role required by each endpoint is stated in section 13.

**The scoping rule every service must obey:** `ctx.merchantId` is the caller's scope. When it is not null, every query filters by it and every resource loaded by id is checked against it. When it is null the caller is an admin looking at all merchants. A user must never be able to read or change another merchant's data by guessing an id.

`buildContext(req)` -> `ctx = { requestId, actor, merchantId, role, isAdmin, source: 'api' | 'panel', idempotencyKey, ip, userAgent }`. Job handlers and scripts use `systemContext(jobId, 'payment.poll_status')` (actor `{ type: 'system', id: name }`).

**Tokens** (`shared/utils/jwt.js`): HS256, issuer `payflow`. Access claims `{ sub, role, merchantId, tv, type: 'access' }` (1 h). Refresh claims `{ sub, tv, type: 'refresh' }` (7 d). `issueTokens(user)` returns `{ tokenType: 'Bearer', accessToken, refreshToken, expiresIn, refreshExpiresIn }`.

**Merchant secrets** (`shared/utils/crypto.js`): `generateApiKey()` -> `{ secret, keyHash, prefix, last4 }` (`describeApiKey(secret)` gives the same shape for a known secret); secret = `pf_sk_` + 40 base62 characters, shown once (create-merchant or regenerate response); stored `keyHash` = SHA-256 hex; `prefix` = first 12 characters; `last4`. Issued only by `issueMerchantSecret` (`src/modules/merchant/credentials.js`, section 13.2).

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

Scope of a key = the merchant. "Same request" = SHA-256 of canonical JSON of `{ method, path, body }` (key order irrelevant). Responses with status >= 500, `429`, and `409` with code `RESOURCE_LOCKED` / `CONCURRENT_MODIFICATION` are **not** stored (the client may retry with the same key). Business failures (4xx) are stored and replayed. Keys expire after 24 h. `ctx.idempotencyKey` carries the accepted key; payment and refund services store it on the document.

### 4.8 Error codes

`src/types/errorCodes.js`. Use the listed HTTP status with each code. New codes: add (additive) and report.

| HTTP | Codes |
|---|---|
| 400 | `VALIDATION_ERROR`, `BAD_REQUEST`, `MERCHANT_REQUIRED`, `IDEMPOTENCY_KEY_REQUIRED`, `IDEMPOTENCY_KEY_INVALID` |
| 400 (checkout page) | `CHECKOUT_SIGNATURE_INVALID`, `CHECKOUT_MISMATCH` (rendered as HTML pages, section 13.18) |
| 401 | `UNAUTHENTICATED`, `INVALID_TOKEN`, `TOKEN_EXPIRED`, `INVALID_CREDENTIALS` (login, and every wrong merchant API credential), `WEBHOOK_SIGNATURE_INVALID`, `CHECKOUT_TOKEN_INVALID` (checkout page) |
| 403 | `FORBIDDEN`, `USER_DISABLED`, `MERCHANT_SUSPENDED` |
| 404 | `NOT_FOUND` (any resource; `details: { resource, id }`), `ROUTE_NOT_FOUND`, `GATEWAY_NOT_FOUND`, `MERCHANT_NOT_FOUND`, `GATEWAY_CREDENTIALS_NOT_FOUND` (no stored credentials for the merchant and gateway) |
| 409 | `CONFLICT`, `CONCURRENT_MODIFICATION`, `RESOURCE_LOCKED`, `IDEMPOTENCY_IN_PROGRESS`, `EMAIL_ALREADY_EXISTS`, `LAST_SUPER_ADMIN`, `INVALID_PAYMENT_STATE`, `REFUND_NOT_ALLOWED`, `WEBHOOK_DELIVERY_NOT_REPLAYABLE`, `RECONCILIATION_IN_PROGRESS`, `JOB_NOT_RETRYABLE` |
| 413 | `PAYLOAD_TOO_LARGE` |
| 422 | `UNPROCESSABLE`, `IDEMPOTENCY_KEY_REUSED`, `AMOUNT_OUT_OF_RANGE`, `CAPTURE_AMOUNT_INVALID`, `REFUND_AMOUNT_EXCEEDS_AVAILABLE`, `INVALID_ROUTING_RULE`, `WEBHOOK_ENDPOINT_LIMIT_REACHED`, `NOTHING_TO_SETTLE`, `LEDGER_CURRENCY_MISMATCH`, `GATEWAY_CREDENTIALS_REJECTED` (the gateway refused a merchant's keys; nothing saved) |
| 429 | `RATE_LIMITED` (header `Retry-After`) |
| 500 | `INTERNAL_ERROR`, `LEDGER_UNBALANCED` |
| 501 | `NOT_IMPLEMENTED` |
| 502 | `GATEWAY_ERROR` |
| 503 | `SERVICE_UNAVAILABLE`, `NO_GATEWAY_AVAILABLE`, `GATEWAY_NOT_CONFIGURED` (no acquirer has credentials: create payment, checkout page), `GATEWAY_UNAVAILABLE` (the gateway could not be reached to verify a merchant's credentials; nothing saved) |

A **declined or failed payment is not an HTTP error**: `POST /payments` answers `201` with `data.status = "FAILED"` and `data.failure` (section 8.2). HTTP errors are for requests that could not be processed.

The error handler also maps: malformed JSON -> `400 BAD_REQUEST`; body over `100kb` -> `413 PAYLOAD_TOO_LARGE`; Mongoose `CastError` -> `400 VALIDATION_ERROR`; an untranslated duplicate key -> `409 CONFLICT`; anything unknown -> `500 INTERNAL_ERROR` with the message `Internal Server Error` (the real error is logged with the request id, never sent).

Logging of errors the handler answers: an expected `ApiError` - any 4xx, and the deliberate 5xx `503 GATEWAY_NOT_CONFIGURED` and `503 GATEWAY_UNAVAILABLE` - is logged as step `REQUEST_REJECTED` (4xx at `info`, the expected 5xx at `warn`; code, message and details, no stack). Every other 5xx `ApiError` and every unknown error is logged at `error` as `UNHANDLED_ERROR` with the stack.

### 4.9 Rate limiting, CORS, security headers

- `apiRateLimiter` (global, already applied in `app.js`): 600 requests / minute per client IP; `/health` and `/docs` are exempt. `authRateLimiter`: 20 / minute per IP - ENG-A puts it on `POST /core/auth/login`, `/refresh`. Over the limit: `429 RATE_LIMITED` + `Retry-After`. Standard `RateLimit-*` headers are sent. Disabled under test. `createRateLimiter({ windowMs, max, name })` builds another one.
- `loginAccountRateLimiter` on `POST /core/auth/login`, after `authRateLimiter`: `AUTH_ACCOUNT_RATE_LIMIT_MAX` failed sign-ins per account per `AUTH_ACCOUNT_RATE_LIMIT_WINDOW_MS`, from any IP (fixed window). Successful sign-ins and bodies that fail validation (`400`, no password is checked) do not count. Key: `login:` + SHA-256 of the normalized email (fixed size, whether or not the user exists), or of email + client network when the user signed in successfully from that network before (`User.knownLoginNetworks`: IPv4 address / IPv6 /56, the last 5). Trade-off: anybody who knows an email can throttle it - while it is throttled a sign-in from a NEW network is refused with `429` even with the right password (otherwise the limiter would tell the attacker which password is right). The user is not locked out of a network they signed in from before (failures from there are counted in their own bucket); a user who has never signed in from their current network waits for the window to pass.
- CORS: origins from `CORS_ORIGINS`; allowed headers `Content-Type, Authorization, X-Merchant-Id, X-Merchant-Secret, Idempotency-Key, X-Request-Id`; exposed headers `X-Request-Id, Idempotent-Replayed, Retry-After`.
- helmet defaults (relaxed CSP only under `/docs`; `/checkout` pages set their own nonce-based CSP that allows Razorpay's checkout domains only), `x-powered-by` off, `hpp`, JSON body limit `100kb`.

### 4.10 Logging

Winston with daily-rotated files in `logs/` (`payflow_api_YYYY_MM_DD.log`, `payflow_api_error_YYYY_MM_DD.log`). One line per event:

```
[timestamp][LEVEL][step][reqId][merchantId][paymentId][amount][currency][status][app][apiEndPoint][statusCode][durationMs] : <json payload>
```

Three layers, all writing that format:

1. **Request / response** - `centralizedLogger` middleware, automatic (`REQUEST_RECEIVED`, `RESPONSE_SENT`). Skips `/health` and `/docs`. `RESPONSE_SENT` is written at `info` below 400, `warn` for 4xx and for the expected `503 GATEWAY_NOT_CONFIGURED` (same rule as the error handler, section 4.8), `error` for any other 5xx.
2. **Controller enrichment** - `enrichLog(res, paymentOrRefundOrContext, StepStatus.X)` adds merchant / payment / amount / status columns and the step to the `RESPONSE_SENT` line of this request.
3. **Service steps** - `extraLogger(ctx.requestId, context, payload, StepStatus.X, 'info' | 'warn' | 'error')` for gateway calls, fallbacks, ledger postings, webhook deliveries, job steps.

`AppLogger.info | warn | error | debug(columns, payload)` is the underlying facade. Payloads are masked (`maskSensitiveData`: passwords, tokens, merchant secrets (`X-Merchant-Secret`, any `pf_sk_...` in text), webhook secrets, card numbers, partial emails) and truncated at 8000 characters. **`console.*` is a lint error** outside `scripts/`. Steps are `StepStatus` values (section 7.1); add new ones additively.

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

It never throws outside a transaction (a logging problem must not fail the action); inside a transaction (`session` given) it takes part in it. `changes` and `metadata` are masked. Actions: `ActivityActions`; resource types: `ActivityResourceTypes` (section 7.1). Payment creation through the merchant API is not an activity (the payment timeline covers it); panel-initiated payment actions are.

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

Paths relative to `payflow_api/src`. Read the JSDoc in each file for details.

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
| `middleware/roleAccessCheck.js` | `requireRole`, `requireMerchantScope`, `scopeToMerchantParam`, `isAdmin(req)`, `merchantFilter(req)`, `assertMerchantAccess`, `requestedMerchantId(req)` |
| `middleware/idempotency.js` | `idempotency({ required })`, `computeRequestHash(req)`, `IDEMPOTENCY_HEADER`, `IDEMPOTENCY_REPLAYED_HEADER` |
| `middleware/rateLimiter.js` | `createRateLimiter(options)`, `apiRateLimiter`, `authRateLimiter` |
| `middleware/errorHandler.js` | `apiErrorHandler`, `notFoundHandler`, `normalizeError` |
| `shared/utils/serviceResult.js` | `ok`, `created`, `page`, `fail`, `unwrap`, `notImplemented` |
| `shared/utils/context.js` | `buildContext(req)`, `systemContext(requestId, name)` |
| `shared/utils/ids.js` | `ID_PREFIX`, `newId(kind)`, `hasPrefix(id, kind)`, `randomString(length)`, `randomDigits(length)` |
| `shared/utils/money.js` | `BPS_DENOMINATOR`, `MAX_AMOUNT`, `isMinorUnits`, `assertMinorUnits`, `percentOf(amount, bps)`, `calcFee(amount, { percentBps, fixed })` (half-up, never more than the amount), `effectiveBps(amount, fee)`, `sumMinor(amounts)`, `allocate(total, weights)` (parts always add up to total), `formatMinor(amount, currency)`, `isSupportedCurrency` |
| `shared/utils/crypto.js` | `SIGNATURE_HEADER` (`X-PayFlow-Signature`), `GATEWAY_SIGNATURE_HEADER` (`X-Gateway-Signature`), `sha256Hex`, `hmacSha256Hex(secret, value)`, `timingSafeEqualStr(a, b)`, `canonicalJson(value)`, `signPayload(secretOrSecrets, rawBody, timestampSec?)`, `verifySignature(secretOrSecrets, rawBody, header, { toleranceSec, nowMs })` -> `{ valid, reason, timestampSec }`, `hashApiKey`, `generateApiKey()`, `looksLikeApiKey`, `generateWebhookSecret()` (`whsec_` + 32), `hashPassword`, `verifyPassword` |
| `shared/utils/jwt.js` | `TokenType`, `signAccessToken(user)`, `signRefreshToken(user)`, `issueTokens(user)`, `verifyAccessToken(token)`, `verifyRefreshToken(token)` (throw `401 TOKEN_EXPIRED` / `INVALID_TOKEN`) |
| `shared/utils/pagination.js` | `parsePagination(query, { defaultLimit, maxLimit })` -> `{ page, limit, skip }`, `parseSort(value, allowed, fallback)` -> `{ sort, field }`, `buildPagination(page, limit, totalItems)`, `paginate(Model, filter, { page, limit, sort, select, session })` -> `{ items, pagination }`, `dateRangeFilter(from, to, field)`, `DEFAULT_LIMIT`, `MAX_LIMIT` |
| `shared/utils/serialize.js` | `toPublic(value)`, `serialize(doc, hiddenFields)`, `serializeMany(docs, hiddenFields)` |
| `shared/utils/activity.js` | `recordActivity({ ctx, action, resourceType, resourceId, merchantId, description, changes, metadata, actor, session })` |
| `shared/utils/logger.js` | `enrichLog(res, context, step)`, `extraLogger(reqId, context, rawMessage, step, type)` |
| `shared/utils/maskSensitiveData.js` | `maskSensitiveData(value)`, `MASK` |
| `shared/utils/sleep.js` | `sleep(ms)` |
| `shared/loggers/AppLogger.js` | `AppLogger.info(columns, payload)`, `.warn`, `.error`, `.debug` (same arguments), `close()` |
| `shared/lock/index.js` | `{ lockManager, lockKey, MongoLockManager }` - section 9.6 |
| `shared/queue/index.js` | `{ queue, MongoJobQueue, UnrecoverableJobError, RetryJobLater, computeBackoffMs }` - section 11 |
| `schema/common.js` | section 4.4 |
| `types/*.js` | section 7.1 |
| `types/permissions.js` | `PermissionMatrix`, `getPermissionsForRole(role)` - section 10 |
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

#### `src/types/gatewayOutcome.js`

- `GatewayOutcome`: `SUCCESS` `FAILED` `PENDING` `TIMEOUT`
- `GatewayOperation`: `AUTHORIZE` `CAPTURE` `VOID` `REFUND` `FETCH_STATUS` `FETCH_REFUND_STATUS`
- `GatewayCode`: `RAZORPAY`=`"razorpay"` (the acquirers PayFlow ships; codes onboarded later are added here)
- `GatewayCodes` = `["razorpay"]`
- `GATEWAY_CODE_PATTERN` = `/^[a-z][a-z0-9_]{1,39}$/` - request validation also requires a registered client (`src/schema/common.js`)
- `GatewayErrorCode`: `GATEWAY_UNAVAILABLE` `GATEWAY_ERROR` `GATEWAY_TIMEOUT` `RATE_LIMITED` `CARD_DECLINED` `INSUFFICIENT_FUNDS` `EXPIRED_CARD` `INVALID_CARD` `AUTHENTICATION_FAILED` `FRAUD_SUSPECTED` `LIMIT_EXCEEDED` `INVALID_REQUEST` `INVALID_STATE` `TRANSACTION_NOT_FOUND` `AMOUNT_EXCEEDS_AUTHORIZED` `REFUND_EXCEEDS_CAPTURED`
- `RetryableGatewayErrorCodes` = `["GATEWAY_UNAVAILABLE","GATEWAY_ERROR","GATEWAY_TIMEOUT","RATE_LIMITED"]`
- `isRetryableGatewayError(...)` - function (see JSDoc in the file)
- `PaymentFailureCode`: `GATEWAY_UNAVAILABLE` `GATEWAY_ERROR` `GATEWAY_TIMEOUT` `RATE_LIMITED` `CARD_DECLINED` `INSUFFICIENT_FUNDS` `EXPIRED_CARD` `INVALID_CARD` `AUTHENTICATION_FAILED` `FRAUD_SUSPECTED` `LIMIT_EXCEEDED` `INVALID_REQUEST` `INVALID_STATE` `TRANSACTION_NOT_FOUND` `AMOUNT_EXCEEDS_AUTHORIZED` `REFUND_EXCEEDS_CAPTURED` `NO_GATEWAY_AVAILABLE` `ALL_GATEWAYS_FAILED` `PENDING_EXPIRED`
- `AttemptStatus`: `INITIATED` `SUCCESS` `FAILED` `PENDING` `TIMEOUT`
- `AttemptResolution`: `SUCCESS` `FAILED` `VOIDED`
- `GatewayTxnStatus`: `PENDING` `AUTHORIZED` `CAPTURED` `FAILED` `VOIDED` `PROCESSED`
- `GatewayTxnKind`: `PAYMENT` `REFUND`
- `HealthStatus`: `UP` `DEGRADED` `DOWN`
- `CircuitState`: `CLOSED` `OPEN` `HALF_OPEN`
- `DowntimeSource`: `HEALTH_CHECK` `CIRCUIT_BREAKER` `MANUAL`

#### `src/types/routingStrategy.js`

- `RoutingStrategy`: `SUCCESS_RATE` `LOWEST_COST` `PRIORITY` `WEIGHTED`
- `RoutingSource`: `REQUEST_OVERRIDE` `RULE` `MERCHANT_DEFAULT` `PLATFORM_DEFAULT`
- `RoutingRejectionReason`: `EXCLUDED_BY_REQUEST` `GATEWAY_DISABLED` `GATEWAY_NOT_CONFIGURED` `NOT_ENABLED_FOR_MERCHANT` `BLOCKED_BY_RULE` `NOT_ALLOWED_BY_RULE` `METHOD_NOT_SUPPORTED` `CURRENCY_NOT_SUPPORTED` `AMOUNT_OUT_OF_RANGE` `GATEWAY_DOWN` `CIRCUIT_OPEN`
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

#### `src/types/roles.js`

- `Roles`: `ADMIN`=`"admin"`, `OWNER`=`"owner"`, `DEVELOPER`=`"developer"`, `ANALYST`=`"analyst"`
- `RoleSets`:
  - `ALL`: `["admin","owner","developer","analyst"]`
  - `WRITE`: `["admin","owner","developer"]`
  - `MANAGE`: `["admin","owner"]`
  - `ADMIN`: `["admin"]`
- `MerchantRoles` = `["owner","developer","analyst"]`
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

#### `src/types/reconciliation.js`

- `SettlementStatus`: `GENERATED` `POSTED`
- `ReconReportStatus`: `QUEUED` `RUNNING` `COMPLETED` `FAILED`
- `DiscrepancyType`: `MISSING_INTERNAL` `MISSING_GATEWAY` `AMOUNT_MISMATCH` `STATUS_MISMATCH` `FEE_MISMATCH` `DUPLICATE_GATEWAY` `LEDGER_MISMATCH`
- `DiscrepancySeverity`: `LOW` `MEDIUM` `HIGH`
- `DiscrepancyStatus`: `OPEN` `RESOLVED` `IGNORED`
- `DiscrepancyEntityType`: `PAYMENT` `REFUND`
- `SimulatorAnomalyType`: `AMOUNT_MISMATCH` `FEE_MISMATCH` `STATUS_MISMATCH` `DUPLICATE` `MISSING_GATEWAY` `MISSING_INTERNAL`

#### `src/types/jobNames.js`

- `JobNames`: `WEBHOOK_DELIVER`=`"webhook.deliver"`, `PAYMENT_POLL_STATUS`=`"payment.poll_status"`, `PAYMENT_RESOLVE_TIMEOUT`=`"payment.resolve_timeout"`, `PAYMENT_SWEEP_STUCK`=`"payment.sweep_stuck"`, `PAYMENT_SWEEP_AUTHORIZED`=`"payment.sweep_authorized"`, `PAYMENT_AUTO_CAPTURE`=`"payment.auto_capture"`, `PAYMENT_REVERSE_LATE_CHARGE`=`"payment.reverse_late_charge"`, `REFUND_POLL_STATUS`=`"refund.poll_status"`, `REFUND_SWEEP_PENDING`=`"refund.sweep_pending"`, `GATEWAY_HEALTH_CHECK`=`"gateway.health_check"`, `RECONCILIATION_RUN`=`"reconciliation.run"`, `RECONCILIATION_SYNC`=`"reconciliation.sync_transactions"` (the test fixture's `gateway.sim_callback` is not an application job)
- `JobStatus`: `QUEUED` `ACTIVE` `COMPLETED` `DEAD`
- `JobBackoffType`: `EXPONENTIAL`=`"exponential"`, `FIXED`=`"fixed"`

#### `src/types/activityActions.js`

- `ActivityActions` (`AUTH_REGISTERED` and `API_KEY_CREATED` / `API_KEY_ROTATED` / `API_KEY_REVOKED` are no longer written; they stay so that the activity-log `action` filter still accepts entries recorded before self-service sign-up and `/core/api-keys` were removed): `AUTH_REGISTERED`=`"auth.registered"`, `AUTH_LOGIN`=`"auth.login"`, `AUTH_LOGIN_FAILED`=`"auth.login_failed"`, `AUTH_LOGOUT`=`"auth.logout"`, `AUTH_PASSWORD_CHANGED`=`"auth.password_changed"`, `MERCHANT_CREATED`=`"merchant.created"`, `MERCHANT_UPDATED`=`"merchant.updated"`, `MERCHANT_STATUS_CHANGED`=`"merchant.status_changed"`, `MERCHANT_SETTINGS_UPDATED`=`"merchant.settings_updated"`, `MERCHANT_CREDENTIALS_REGENERATED`=`"merchant.credentials_regenerated"`, `MERCHANT_GATEWAY_CREDENTIALS_UPDATED`=`"merchant.gateway_credentials_updated"`, `MERCHANT_GATEWAY_CREDENTIALS_STATUS_CHANGED`=`"merchant.gateway_credentials_status_changed"`, `MERCHANT_GATEWAY_CREDENTIALS_REMOVED`=`"merchant.gateway_credentials_removed"`, `USER_CREATED`=`"user.created"`, `USER_UPDATED`=`"user.updated"`, `USER_DISABLED`=`"user.disabled"`, `USER_DELETED`=`"user.deleted"`, `API_KEY_CREATED`=`"api_key.created"`, `API_KEY_ROTATED`=`"api_key.rotated"`, `API_KEY_REVOKED`=`"api_key.revoked"`, `GATEWAY_UPDATED`=`"gateway.updated"`, `GATEWAY_TRANSACTIONS_SYNCED`=`"gateway.transactions_synced"`, `GATEWAY_CIRCUIT_RESET`=`"gateway.circuit_reset"`, `GATEWAY_HEALTH_CHECKED`=`"gateway.health_checked"`, `ROUTING_RULE_CREATED`=`"routing_rule.created"`, `ROUTING_RULE_UPDATED`=`"routing_rule.updated"`, `ROUTING_RULE_DELETED`=`"routing_rule.deleted"`, `PAYMENT_CREATED`=`"payment.created"`, `PAYMENT_CAPTURED`=`"payment.captured"`, `PAYMENT_CANCELLED`=`"payment.cancelled"`, `PAYMENT_SYNCED`=`"payment.synced"`, `REFUND_CREATED`=`"refund.created"`, `WEBHOOK_ENDPOINT_CREATED`=`"webhook_endpoint.created"`, `WEBHOOK_ENDPOINT_UPDATED`=`"webhook_endpoint.updated"`, `WEBHOOK_ENDPOINT_DELETED`=`"webhook_endpoint.deleted"`, `WEBHOOK_ENDPOINT_SECRET_ROTATED`=`"webhook_endpoint.secret_rotated"`, `WEBHOOK_DELIVERY_REPLAYED`=`"webhook_delivery.replayed"`, `WEBHOOK_TEST_SENT`=`"webhook_endpoint.test_sent"`, `SETTLEMENT_GENERATED`=`"settlement.generated"`, `RECONCILIATION_STARTED`=`"reconciliation.started"`, `DISCREPANCY_UPDATED`=`"discrepancy.updated"`, `DISCREPANCY_INJECTED`=`"discrepancy.injected"`
- `ActivityResourceTypes`: `USER`=`"User"`, `MERCHANT`=`"Merchant"`, `MERCHANT_SETTINGS`=`"MerchantSettings"`, `MERCHANT_GATEWAY_CREDENTIAL`=`"MerchantGatewayCredential"`, `API_KEY`=`"ApiKey"`, `GATEWAY`=`"Gateway"`, `ROUTING_RULE`=`"RoutingRule"`, `PAYMENT`=`"Payment"`, `REFUND`=`"Refund"`, `WEBHOOK_ENDPOINT`=`"WebhookEndpoint"`, `WEBHOOK_DELIVERY`=`"WebhookDelivery"`, `SETTLEMENT`=`"Settlement"`, `RECONCILIATION_REPORT`=`"ReconciliationReport"`, `DISCREPANCY`=`"Discrepancy"`

#### `src/types/stepStatus.js`

- `StepStatus`: `REQUEST_RECEIVED` `RESPONSE_SENT` `INVALID_REQUEST` `RATE_LIMIT_EXCEEDED` `UNHANDLED_ERROR` `REQUEST_REJECTED` `API_KEY_AUTH_FAILED` `JWT_AUTH_FAILED` `ACCESS_DENIED` `LOGIN_SUCCEEDED` `LOGIN_FAILED` `IDEMPOTENT_REPLAY` `IDEMPOTENCY_CONFLICT` `PAYMENT_CREATED` `ROUTING_DECIDED` `ATTEMPT_STARTED` `ATTEMPT_SUCCEEDED` `ATTEMPT_FAILED` `ATTEMPT_TIMEOUT` `ATTEMPT_PENDING` `FALLBACK_TRIGGERED` `PAYMENT_PENDING` `PAYMENT_AUTHORIZED` `PAYMENT_CAPTURED` `PAYMENT_FAILED` `PAYMENT_CANCELLED` `CAPTURE_FAILED` `VOID_FAILED` `REFUND_CREATED` `REFUND_PROCESSED` `REFUND_FAILED` `STATUS_SYNCED` `GATEWAY_CALLBACK_RECEIVED` `TIMEOUT_RESOLVED` `PENDING_EXPIRED` `REFUND_UNRESOLVED` `REFUND_GATEWAY_CONFLICT` `GATEWAY_REQUEST` `GATEWAY_RESPONSE` `GATEWAY_HEALTH_CHANGED` `GATEWAY_CIRCUIT_CHANGED` `GATEWAY_DOWNTIME_STARTED` `GATEWAY_DOWNTIME_ENDED` `WEBHOOK_DISPATCHED` `WEBHOOK_DELIVERED` `WEBHOOK_DELIVERY_FAILED` `WEBHOOK_DELIVERY_EXHAUSTED` `INBOUND_CALLBACK_RECEIVED` `INBOUND_CALLBACK_DUPLICATE` `INBOUND_CALLBACK_REJECTED` `LEDGER_POSTED` `SETTLEMENT_GENERATED` `RECONCILIATION_STARTED` `RECONCILIATION_COMPLETED` `RECONCILIATION_FAILED` `JOB_STARTED` `JOB_COMPLETED` `JOB_RETRY_SCHEDULED` `JOB_DEAD` `JOB_STALLED` `LOCK_LEASE_LOST` `SERVER_STARTED` `SERVER_STOPPED` `DB_CONNECTED` `DB_ERROR` `DB_INDEXES_SYNCED`
- `PaymentEventTypes` = `["PAYMENT_CREATED","ROUTING_DECIDED","ATTEMPT_STARTED","ATTEMPT_SUCCEEDED","ATTEMPT_FAILED","ATTEMPT_TIMEOUT","ATTEMPT_PENDING","FALLBACK_TRIGGERED","PAYMENT_PENDING","PAYMENT_AUTHORIZED","PAYMENT_CAPTURED","PAYMENT_FAILED","PAYMENT_CANCELLED","CAPTURE_FAILED","VOID_FAILED","REFUND_CREATED","REFUND_PROCESSED","REFUND_FAILED","STATUS_SYNCED","GATEWAY_CALLBACK_RECEIVED","TIMEOUT_RESOLVED","PENDING_EXPIRED"]`

#### `src/types/errorCodes.js`

- `ErrorCodes`: `VALIDATION_ERROR` `BAD_REQUEST` `MERCHANT_REQUIRED` `IDEMPOTENCY_KEY_REQUIRED` `IDEMPOTENCY_KEY_INVALID` `UNAUTHENTICATED` `INVALID_TOKEN` `TOKEN_EXPIRED` `INVALID_CREDENTIALS` `WEBHOOK_SIGNATURE_INVALID` `FORBIDDEN` `USER_DISABLED` `MERCHANT_SUSPENDED` `NOT_FOUND` `ROUTE_NOT_FOUND` `GATEWAY_NOT_FOUND` `MERCHANT_NOT_FOUND` `GATEWAY_CREDENTIALS_NOT_FOUND` `CONFLICT` `CONCURRENT_MODIFICATION` `RESOURCE_LOCKED` `IDEMPOTENCY_IN_PROGRESS` `EMAIL_ALREADY_EXISTS` `LAST_SUPER_ADMIN` `INVALID_PAYMENT_STATE` `REFUND_NOT_ALLOWED` `WEBHOOK_DELIVERY_NOT_REPLAYABLE` `RECONCILIATION_IN_PROGRESS` `JOB_NOT_RETRYABLE` `PAYLOAD_TOO_LARGE` `UNPROCESSABLE` `IDEMPOTENCY_KEY_REUSED` `AMOUNT_OUT_OF_RANGE` `CAPTURE_AMOUNT_INVALID` `REFUND_AMOUNT_EXCEEDS_AVAILABLE` `INVALID_ROUTING_RULE` `WEBHOOK_ENDPOINT_LIMIT_REACHED` `NOTHING_TO_SETTLE` `LEDGER_CURRENCY_MISMATCH` `GATEWAY_CREDENTIALS_REJECTED` `RATE_LIMITED` `INTERNAL_ERROR` `LEDGER_UNBALANCED` `NOT_IMPLEMENTED` `GATEWAY_ERROR` `SERVICE_UNAVAILABLE` `NO_GATEWAY_AVAILABLE` `GATEWAY_NOT_CONFIGURED` `GATEWAY_UNAVAILABLE` `CHECKOUT_TOKEN_INVALID` `CHECKOUT_SIGNATURE_INVALID` `CHECKOUT_MISMATCH`

`ledgerAccountCode` and `ledgerIdempotencyKey` are builders (functions), section 12.3. `PaymentFailureCode` = every `GatewayErrorCode` plus `NO_GATEWAY_AVAILABLE`, `ALL_GATEWAYS_FAILED`, `PENDING_EXPIRED`.

### 7.2 Id prefixes (`src/shared/utils/ids.js`)

| Kind (`newId(kind)`) | Prefix |
|---|---|
| `merchant` | `mer_` |
| `merchantSettings` | `mset_` |
| `user` | `usr_` |
| `apiKey` | `key_` |
| `gateway` | `gw_` |
| `gatewayMetric` | `gwm_` |
| `gatewayDowntime` | `gwd_` |
| `merchantGatewayCredential` | `mgc_` |
| `routingRule` | `rule_` |
| `payment` | `pay_` |
| `paymentAttempt` | `att_` |
| `paymentEvent` | `pev_` |
| `refund` | `ref_` |
| `idempotencyKey` | `idem_` |
| `webhookEndpoint` | `whe_` |
| `webhookDelivery` | `whd_` |
| `inboundGatewayEvent` | `ige_` |
| `ledgerAccount` | `acc_` |
| `ledgerTransaction` | `ltx_` |
| `gatewayTransaction` | `gtx_` |
| `settlement` | `stl_` |
| `settlementItem` | `sti_` |
| `reconciliationReport` | `rec_` |
| `reconciliationDiscrepancy` | `dsc_` |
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

#### ApiKey - collection `api_keys`

Timestamps: `createdAt`, `updatedAt`.

| Field | Type | Req | Default | Notes |
|---|---|---|---|---|
| `_id` | string |  | `generated id` |  |
| `merchantId` | string | yes |  |  |
| `name` | string | yes |  | maxlength 80; trimmed |
| `keyHash` | string | yes |  | **never returned** (`select: false`) |
| `prefix` | string | yes |  |  |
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

The merchant secret (section 13.2): name `"Merchant secret"`, at most one `ACTIVE` key per merchant.

Indexes:

- `{"keyHash":1}` `{"unique":true}`
- `{"merchantId":1,"status":1,"createdAt":-1}`
- `{"merchantId":1}` `{"unique":true,"partialFilterExpression":{"status":"ACTIVE"}}` (name `merchantId_active_unique`: one active secret per merchant)

#### Gateway - collection `gateways`

One row per acquirer (today: `razorpay`). Credentials are never stored here (`.env` / `config.js`). The panel / API resource adds `configuration` (`client.configurationStatus()`: `{ configured, status, mode, reason, webhookSecretSet }`, never a secret). Rows of the test fixture gateways also carry a fixture-only `simulator` object (written with the raw driver; not part of the model).

Timestamps: `createdAt`, `updatedAt`.

| Field | Type | Req | Default | Notes |
|---|---|---|---|---|
| `_id` | string |  | `generated id` |  |
| `code` | string | yes |  |  |
| `name` | string | yes |  | maxlength 80; trimmed |
| `description` | string |  | `""` | maxlength 300 |
| `enabled` | boolean |  | `true` |  |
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
| `anomaly` | string |  | `null` |  |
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
| `eventId` | string | yes |  |  |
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
- `{"lines.accountId":1,"postedAt":-1}`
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

One merchant's credentials for one gateway (each merchant brings its own acquirer account; no platform default). Data access: `src/database/dbo/merchantGatewayCredentialDBO.js` (`findOne`, `listByMerchant`, `upsert`, `setStatus`, `remove`, `listActiveByGateway`, `countActiveByGateway`); records come back without `secret` unless `{ withSecret: true }`.

Timestamps: `createdAt`, `updatedAt`.

| Field | Type | Req | Default | Notes |
|---|---|---|---|---|
| `_id` | string |  | `generated id` |  |
| `merchantId` | string | yes |  |  |
| `gatewayCode` | string | yes |  | lowercased; trimmed |
| `status` | string |  | `"ACTIVE"` | `GatewayCredentialStatus` |
| `publicValues` | mixed |  | `{}` | the non-secret fields of the client's `credentialFields` (Razorpay: `{ keyId }`) |
| `secret` | object | yes |  | **never returned** (`select: false`, dropped by `toJSON`): `secretBox.seal()` of the JSON of the secret fields, AAD `credentialAad(merchantId, gatewayCode)` = `` `${merchantId}\|${gatewayCode}` `` (code trimmed, lower case; every seal and open uses this helper) |
| `secret.v` | number | yes |  | box / master key version (`1`) |
| `secret.iv` | string | yes |  | base64, 12 bytes |
| `secret.tag` | string | yes |  | base64, 16 bytes (GCM tag) |
| `secret.data` | string | yes |  | base64 ciphertext |
| `hints` | mixed |  | `{}` | one key per stored secret field: its last 4 characters when the secret is at least 12 characters long (`HINT_MIN_SECRET_LENGTH`), otherwise `null` (no hint); the key's presence is what `{ set: true }` reports |
| `verifiedAt` | date |  | `null` | last time the gateway accepted the credentials |
| `updatedBy` | string |  | `null` | user id |
| `createdAt` | date |  |  | immutable |
| `updatedAt` | date |  |  |  |

Indexes:

- `{"merchantId":1,"gatewayCode":1}` `{"unique":true}`
- `{"gatewayCode":1,"status":1,"verifiedAt":-1}`

#### MerchantSettings - collection `merchant_settings`

Timestamps: `createdAt`, `updatedAt`.

| Field | Type | Req | Default | Notes |
|---|---|---|---|---|
| `_id` | string |  | `generated id` |  |
| `merchantId` | string | yes |  |  |
| `defaultCurrency` | string |  | `"INR"` |  |
| `captureMode` | string |  | `"auto"` |  |
| `routing` | object |  |  |  |
| `routing.defaultStrategy` | string |  | `"SUCCESS_RATE"` |  |
| `routing.weights` | object |  |  |  |
| `routing.weights.successRate` | number |  | `50` | min 0; max 100 |
| `routing.weights.cost` | number |  | `30` | min 0; max 100 |
| `routing.weights.latency` | number |  | `10` | min 0; max 100 |
| `routing.weights.priority` | number |  | `10` | min 0; max 100 |
| `routing.enabledGateways` | string[] |  | `[]` |  |
| `routing.fallbackEnabled` | boolean |  | `true` |  |
| `routing.maxAttempts` | number |  | `3` | min 1; max 3 |
| `pricing` | object |  |  |  |
| `pricing.platformFeeBps` | number |  | `25` | min 0; max 10000 |
| `pricing.platformFeeFixed` | number |  | `0` | min 0; integer |
| `limits` | object |  |  |  |
| `limits.minAmount` | number |  | `100` | min 1; integer |
| `limits.maxAmount` | number |  | `50000000` | min 1; integer |
| `updatedBy` | string |  | `null` |  |
| `createdAt` | date |  |  | immutable |
| `updatedAt` | date |  |  |  |

Indexes:

- `{"merchantId":1}` `{"unique":true}`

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
| `idempotencyKey` | string |  | `null` |  |
| `source` | string |  | `"api"` |  |
| `createdBy` | object | yes |  |  |
| `createdBy.type` | string | yes |  |  |
| `createdBy.id` | string | yes |  |  |
| `simulate` | mixed |  | `null` | test fixture hint |
| `nextAction` | mixed |  | `null` | while `PENDING`: `{ type: 'redirect', url, expiresAt }` (hosted checkout link); cleared when the payment leaves `PENDING` |
| `returnUrl` | string |  | `null` | maxlength 2048; where the hosted checkout sends the customer afterwards |
| `authorizedAt` | date |  | `null` |  |
| `authorizationCheckedAt` | date |  | `null` | last time `payment.sweep_authorized` asked the gateway about this `AUTHORIZED` payment (bookkeeping: no `version` change) |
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
- `{"createdAt":-1}`
- `{"gatewayCode":1,"createdAt":-1}`
- `{"gatewayRef":1}` `{"partialFilterExpression":{"gatewayRef":{"$type":"string"}}}`
- `{"status":1,"updatedAt":1}`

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

#### ReconciliationDiscrepancy - collection `reconciliation_discrepancies`

Timestamps: `createdAt`, `updatedAt`.

| Field | Type | Req | Default | Notes |
|---|---|---|---|---|
| `_id` | string |  | `generated id` |  |
| `reportId` | string | yes |  |  |
| `gatewayCode` | string | yes |  |  |
| `type` | string | yes |  |  |
| `severity` | string | yes |  |  |
| `status` | string |  | `"OPEN"` |  |
| `entityType` | string | yes |  |  |
| `paymentId` | string |  | `null` |  |
| `refundId` | string |  | `null` |  |
| `merchantId` | string |  | `null` |  |
| `gatewayTransactionId` | string |  | `null` |  |
| `gatewayRef` | string |  | `null` |  |
| `gatewayRefundRef` | string |  | `null` |  |
| `internal` | object |  |  |  |
| `internal.amount` | number |  | `null` | integer |
| `internal.status` | string |  | `null` |  |
| `internal.fee` | number |  | `null` | integer |
| `gateway` | object |  |  |  |
| `gateway.amount` | number |  | `null` | integer |
| `gateway.status` | string |  | `null` |  |
| `gateway.fee` | number |  | `null` | integer |
| `differenceAmount` | number |  | `0` | integer |
| `description` | string |  | `""` |  |
| `resolutionNote` | string |  | `null` |  |
| `resolvedBy` | string |  | `null` |  |
| `resolvedAt` | date |  | `null` |  |
| `createdAt` | date |  |  | immutable |
| `updatedAt` | date |  |  |  |

Indexes:

- `{"reportId":1,"type":1,"createdAt":-1}`
- `{"status":1,"severity":1,"createdAt":-1}`
- `{"paymentId":1}`

#### ReconciliationReport - collection `reconciliation_reports`

Timestamps: `createdAt`, `updatedAt`.

| Field | Type | Req | Default | Notes |
|---|---|---|---|---|
| `_id` | string |  | `generated id` |  |
| `gatewayCodes` | string[] |  | `[]` |  |
| `periodStart` | date | yes |  |  |
| `periodEnd` | date | yes |  |  |
| `status` | string |  | `"QUEUED"` |  |
| `syncFirst` | boolean |  | `true` | pull the acquirers' transactions before comparing |
| `summary` | mixed |  | `null` |  |
| `error` | string |  | `null` |  |
| `triggeredBy` | string |  | `null` |  |
| `jobId` | string |  | `null` |  |
| `startedAt` | date |  | `null` |  |
| `completedAt` | date |  | `null` |  |
| `createdAt` | date |  |  | immutable |
| `updatedAt` | date |  |  |  |

Indexes:

- `{"createdAt":-1}`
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
| `idempotencyKey` | string |  | `null` |  |
| `createdBy` | object | yes |  |  |
| `createdBy.type` | string | yes |  |  |
| `createdBy.id` | string | yes |  |  |
| `simulate` | mixed |  | `null` |  |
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
- `{"gatewayCode":1,"createdAt":-1}`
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
| `strategy` | string |  | `"SUCCESS_RATE"` |  |
| `preferredGateways` | string[] |  | `[]` |  |
| `forcedGateways` | string[] |  | `[]` |  |
| `blockedGateways` | string[] |  | `[]` |  |
| `weights` | object |  | `null` |  |
| `weights.successRate` | number |  | `0` | min 0; max 100 |
| `weights.cost` | number |  | `0` | min 0; max 100 |
| `weights.latency` | number |  | `0` | min 0; max 100 |
| `weights.priority` | number |  | `0` | min 0; max 100 |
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
| `tokenVersion` | number |  | `0` |  |
| `lastLoginAt` | date |  | `null` |  |
| `knownLoginNetworks` | string[] |  | absent | **never returned** (`select: false`); client networks of the last 5 successful sign-ins (section 4.9) |
| `createdBy` | string |  | `null` |  |
| `createdAt` | date |  |  | immutable |
| `updatedAt` | date |  |  |  |

Indexes:

- `{"email":1}` `{"unique":true}`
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
| `secret` | string | yes |  | **never returned** (`select: false`) |
| `secretLast4` | string | yes |  |  |
| `previousSecret` | string |  | `null` | **never returned** (`select: false`) |
| `previousSecretExpiresAt` | date |  | `null` |  |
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
{ "strategy": "SUCCESS_RATE", "source": "RULE", "ruleId": "rule_...", "ruleName": "UPI to cheapest",
  "selected": "razorpay",
  "candidates": [ { "gatewayCode": "razorpay", "rank": 1, "score": 0.9, "successRate": 0.9, "estimatedFee": 11800, "healthStatus": "UP" } ],
  "rejected": [],
  "decidedAt": "2026-01-31T09:30:00.000Z" }
```

`Payment.simulate`, `Refund.simulate` - the `SimulateHint` of the request (section 9.1), or `null`. Only the test suite's fixture gateways understand it; stored only when `config.simulator.allowHints` (default: under test), else `null`. Razorpay ignores it.

`Payment.nextAction` - `{ "type": "redirect", "url": "<PUBLIC_BASE_URL>/checkout/pay_...?token=<expiresAtSec>.<hex hmac>", "expiresAt": "..." }` while the payment is `PENDING` at an acquirer that needs the customer in a browser; `null` otherwise.

`PaymentAttempt.rawResponse` - `GatewayResult.raw`. `PaymentEvent.data` - free-form details of the event (`{ gatewayCode, errorCode, latencyMs }`, `{ amount }`, ...), never secrets.

`GatewayTransaction.anomaly` - `null`, or the `SimulatorAnomalyType` the dev-only discrepancy injection applied (section 12.6). A row with an anomaly is left alone by the acquirer sync, so the demo discrepancy survives.

`WebhookDelivery.payload` - the event envelope exactly as it is sent (section 12.4). `InboundGatewayEvent.payload` - the parsed native callback body. `Job.payload` - section 11. `ActivityLog.changes` - `{ before, after }` (masked), `ActivityLog.metadata` - free-form (masked).

`ReconciliationReport.summary` - `null` until `COMPLETED`:

```json
{ "totals": { "gatewayTransactions": 128, "internalRecords": 127, "matched": 124, "discrepancies": 5, "discrepancyAmount": 15000 },
  "byType": { "MISSING_INTERNAL": 1, "MISSING_GATEWAY": 0, "AMOUNT_MISMATCH": 2, "STATUS_MISMATCH": 1, "FEE_MISMATCH": 1, "DUPLICATE_GATEWAY": 0, "LEDGER_MISMATCH": 0 },
  "bySeverity": { "LOW": 1, "MEDIUM": 2, "HIGH": 2 },
  "byGateway": [ { "gatewayCode": "razorpay", "gatewayTransactions": 80, "matched": 78, "discrepancies": 2,
                   "gatewayAmount": 40000000, "internalAmount": 39990000, "differenceAmount": 10000 } ],
  "ledger": { "balanced": true, "totalDebits": 81234500, "totalCredits": 81234500 },
  "sync": [ { "gatewayCode": "razorpay", "status": "SYNCED", "payments": 81, "refunds": 4, "requests": 2 } ] }
```

`summary.sync` is `null` for a run with `syncFirst: false`; per gateway `status` is `SYNCED`, `SKIPPED` (no client, not configured, sync not supported - `reason`) or `FAILED` (`reason`).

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
| `AUTHORIZED` | `CAPTURED`, `CANCELLED` | capture; cancel (void) |
| `CAPTURED` | `PARTIALLY_REFUNDED`, `REFUNDED` | processed refund |
| `PARTIALLY_REFUNDED` | `PARTIALLY_REFUNDED`, `REFUNDED` | processed refund |
| `FAILED`, `CANCELLED`, `REFUNDED` | none (terminal) | |

There is no `VOIDED` payment status: voiding an authorization results in `CANCELLED`. Every status change is one guarded atomic update (`paymentDBO.transitionPayment`) plus a `PaymentEvent`, inside a transaction together with its ledger posting and webhook dispatch. Refund statuses: `PENDING -> PROCESSED | FAILED`.

Amount invariants (all integers): `amountCaptured <= amountAuthorized <= amount`; `amountRefunded + amountRefundPending <= amountCaptured`; `fees.totalFee = fees.gatewayFee + fees.platformFee <= amountCaptured`.

**Fees at capture.** `gatewayFee = GatewayResult.fee`. `platformFee = min(calcFee(amountCaptured, { percentBps: settings.pricing.platformFeeBps, fixed: settings.pricing.platformFeeFixed }), amountCaptured - gatewayFee)`. Fees are not returned on refund.

### 8.2 Create payment

`paymentService.createPayment(merchantId, input, ctx)` - used by `POST /api/v1/payments` and `POST /core/payments` (identical behaviour; `source` = `ctx.source`).

0. No registered gateway client is configured (`GatewayFactory.listConfiguredCodes()` empty - e.g. Razorpay without keys) -> `503 GATEWAY_NOT_CONFIGURED` (`details: { gateways: { razorpay: 'not configured' } }`). Nothing is stored.
1. Load `settings = getMerchantSettings(merchantId)`. `currency = input.currency ?? settings.defaultCurrency`; `captureMode = input.captureMode ?? settings.captureMode`. `amount` outside `settings.limits.minAmount..maxAmount` -> `422 AMOUNT_OUT_OF_RANGE` (`details: { minAmount, maxAmount }`). Nothing is stored for a rejected request.
2. Insert the payment (`CREATED`, `idempotencyKey: ctx.idempotencyKey`, `source`, `createdBy: { type: ctx.actor.type, id: ctx.actor.id }`, `returnUrl`, `simulate` only when `config.simulator.allowHints`) and the event `PAYMENT_CREATED`. Take `lockKey.payment(id)` for the rest of the call (`ttlMs: config.payments.lockTtlMs`, auto-extend).
3. `decision = unwrap(await routingService.rankGateways({ merchantId, amount, currency, method, cardNetwork: input.methodDetails?.cardNetwork, strategyOverride: input.routing?.strategy, preferredGateway: input.routing?.preferredGateway, excludeGateways: input.routing?.excludeGateways, paymentId }, ctx))`. Store the snapshot in `payment.routing`; event `ROUTING_DECIDED`. No candidates -> the payment becomes `FAILED` with `failure = { code: 'NO_GATEWAY_AVAILABLE', message, gatewayCode: null, retryable: true }`, `payment.failed` is dispatched, the response is `201` with the failed payment.
4. Attempt loop over `decision.candidates` in rank order. Maximum attempts = `min(settings.routing.maxAttempts, config.payments.maxAttempts, candidates.length)`; `1` when `settings.routing.fallbackEnabled` is false. For attempt `n` (1-based):
   1. Insert `PaymentAttempt` (`sequence: n`, `status: INITIATED`, `isFallback: n > 1`, `routingRank`, `routingScore`, `capture: captureMode === 'auto'`), `$inc attemptCount`, event `ATTEMPT_STARTED`.
   2. `result = await GatewayFactory.getClient(code).authorize(ctx.requestId, { paymentId, attemptId, merchantId, amount, currency, method, methodDetails, capture, simulate })`. A thrown error is treated as `{ outcome: 'FAILED', retryable: true, error: { code: 'GATEWAY_ERROR' } }`.
   3. `await routingService.reportOutcome({ gatewayCode, method, outcome, retryable, errorCode, latencyMs, amount, paymentId, attemptId })` - after every attempt, whatever the outcome.
   4. By outcome:

| `result.outcome` | Attempt | Payment | Then |
|---|---|---|---|
| `SUCCESS` | `SUCCESS` | transaction: `CREATED -> CAPTURED` (auto: `amountAuthorized = amountCaptured = amount`, `fees`, `capturedAt`, `authorizedAt`) or `CREATED -> AUTHORIZED` (manual: `amountAuthorized = amount`, `authorizedAt`); set `gatewayCode`, `gatewayRef`; auto: `ledgerService.postCapture`; event `PAYMENT_CAPTURED` / `PAYMENT_AUTHORIZED`; `dispatchEvent('payment.captured' / 'payment.authorized')` | stop |
| `PENDING` | `PENDING` | transaction: `CREATED -> PENDING`, set `gatewayCode`, `gatewayRef`, `nextAction` (a `hosted_checkout` next action becomes `{ type: 'redirect', url: '<PUBLIC_BASE_URL>/checkout/<paymentId>?token=...', expiresAt }`); event `PAYMENT_PENDING`; `dispatchEvent('payment.pending')`; `queue.enqueue('payment.poll_status', { paymentId }, { delayMs: config.payments.pendingPollMs, dedupeKey: 'payment.poll_status:' + paymentId, maxAttempts: ceil(2 * pendingMaxAgeMs / pendingPollMs) + 5, session })` | stop - no fallback while a gateway holds the payment |
| `TIMEOUT` | `TIMEOUT` | unchanged; event `ATTEMPT_TIMEOUT`; `queue.enqueue('payment.resolve_timeout', { paymentId, attemptId }, { delayMs: 10000, dedupeKey: 'payment.resolve_timeout:' + attemptId })` | next candidate (event `FALLBACK_TRIGGERED`) |
| `FAILED`, `retryable: true` | `FAILED` | unchanged; event `ATTEMPT_FAILED` | next candidate (event `FALLBACK_TRIGGERED`) |
| `FAILED`, `retryable: false` (a decline) | `FAILED` | transaction: `CREATED -> FAILED`, `failure = { code: error.code, message: error.message, gatewayCode, retryable: false }`, `failedAt`; event `PAYMENT_FAILED`; `dispatchEvent('payment.failed')` | stop - **a decline is never retried on another gateway** |

5. Candidates exhausted: `CREATED -> FAILED` with `failure = { code: (one attempt ? last error code : 'ALL_GATEWAYS_FAILED'), message, gatewayCode: last gateway, retryable: true }`; event `PAYMENT_FAILED`; `dispatchEvent('payment.failed')`.
6. Response: **`201` with the payment resource in every case** (`CAPTURED`, `AUTHORIZED`, `PENDING` or `FAILED`). `message` says what happened (`Payment captured`, `Payment authorized`, `Payment pending`, `Payment failed`). `enrichLog(res, payment, StepStatus.PAYMENT_CAPTURED | ...)`.

**Razorpay.** `authorize` creates a Razorpay order and answers `PENDING` with `nextAction: hosted_checkout`, so a Razorpay payment is created `PENDING` (`gatewayRef` = the order id). The customer pays on the hosted checkout page (section 13.18); the completion (signature verified, payment read back from Razorpay) or Razorpay's webhook applies `payment.authorized` (section 8.5), and for `captureMode: auto` PayFlow then captures it (`payment.auto_capture`). A payment that is never paid expires through `payment.poll_status` after `pendingMaxAgeMs`.

Attempt fields set from the result: `status`, `gatewayRef`, `error`, `latencyMs`, `rawResponse`, `completedAt`. With an `Idempotency-Key`, a retried request never creates a second payment (section 4.7); the gateway call is idempotent on `attemptId` as a second line of defence.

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
- **Razorpay has no void API.** Its `voidPayment` is a PayFlow-side cancellation: an authorized Razorpay payment is never captured by PayFlow and Razorpay refunds the uncaptured authorization automatically; a payment Razorpay captured on its own (auto-capture accounts) is reversed with a full refund. The gateway record stays `AUTHORIZED` until Razorpay releases it (then `VOIDED`); reconciliation treats `AUTHORIZED` vs `CANCELLED` as agreeing.
- `FAILED` / `TIMEOUT` -> unchanged; event `VOID_FAILED`; `502 GATEWAY_ERROR`.

**`syncPayment(paymentId, ctx)`** (panel only) - asks the gateway for the truth: `client.fetchStatus(reqId, { gatewayRef })`. For a `PENDING` payment the result is applied exactly like a callback (section 8.5). For an `AUTHORIZED` payment whose transaction the gateway reports `VOIDED` (authorization released without a capture) -> `CANCELLED` exactly as in `capturePayment` above (`payment.cancelled` dispatched, no ledger posting). For any other status nothing is changed. Always writes the event `STATUS_SYNCED` (`data: { gatewayStatus, changed }`) and answers `200` with the payment. A payment without `gatewayCode` -> `409 INVALID_PAYMENT_STATE`.

### 8.4 Refunds (over-refund protection)

`refundService.createRefund(merchantId, { paymentId, amount?, reason?, metadata?, simulate? }, ctx)` - used by `POST /api/v1/payments/:paymentId/refunds` and `POST /core/payments/:paymentId/refunds`.

1. Under `lockKey.payment(paymentId)`: load the payment (merchant-scoped, `404 NOT_FOUND`). Status must be `CAPTURED` or `PARTIALLY_REFUNDED`, else `409 REFUND_NOT_ALLOWED` (`details: { status }`). `amount` defaults to `refundableAmount(payment)` = `amountCaptured - amountRefunded - amountRefundPending`; when that is 0 -> `422 REFUND_AMOUNT_EXCEEDS_AVAILABLE`.
2. Transaction: `reserveRefundAmount(paymentId, amount, { session })` - the atomic guard `amountRefunded + amountRefundPending + amount <= amountCaptured`. `null` -> `422 REFUND_AMOUNT_EXCEEDS_AVAILABLE` (`details: { available }`). Insert the refund (`PENDING`, `gatewayCode`, `gatewayRef` of the payment, `idempotencyKey`, `createdBy`); payment event `REFUND_CREATED`.
3. `client.refund(reqId, { paymentId, refundId, merchantId, gatewayRef, amount, currency, reason, simulate })` (outside the transaction; idempotent on `refundId`).
4. By outcome:

| Outcome | Refund | Payment | Also |
|---|---|---|---|
| `SUCCESS` | `PENDING -> PROCESSED`, `gatewayRefundRef`, `processedAt` | `applyRefundAmount` -> `PARTIALLY_REFUNDED` or `REFUNDED` | one transaction with `ledgerService.postRefund`, event `REFUND_PROCESSED`, `dispatchEvent('refund.processed', { refund, payment })` |
| `PENDING` or `TIMEOUT` | stays `PENDING` (`gatewayRefundRef` when known) | reservation stays | `dispatchEvent('refund.pending')`; `queue.enqueue('refund.poll_status', { refundId }, { delayMs: config.payments.pendingPollMs, dedupeKey: 'refund.poll_status:' + refundId, maxAttempts: refundPollMaxAttempts() })` |
| `FAILED` with a decision: `gatewayStatus: 'FAILED'` (the gateway failed the refund) or `retryable: false` (refused: invalid state, more than captured, invalid request) | `PENDING -> FAILED`, `failure`, `failedAt` | `releaseRefundAmount` | event `REFUND_FAILED`, `dispatchEvent('refund.failed')` |
| `FAILED` and `retryable: true` (outage, 5xx, rate limit, client error) | stays `PENDING`, exactly like `TIMEOUT` (warning log) | reservation stays | as `TIMEOUT`: such an answer does not prove the gateway did not pay the refund out, and releasing the reservation could refund the same money twice |

5. Response `201` with the refund resource in every case (a failed refund is `status: "FAILED"`, not an HTTP error). The same rules apply to a refund call the poll job repeats.

Because the reservation is one conditional update, N simultaneous refund requests can never reserve more than was captured - with or without the lock. The lock only keeps the order of events readable.

### 8.5 Asynchronous resolution

`paymentService.applyGatewayEvent(event, ctx)` and `refundService.applyGatewayEvent(event, ctx)` (signatures in section 9.3) are the single place where a late answer from a gateway changes state. Callers: `webhookService.receiveGatewayCallback` (inbound callbacks), the poll jobs and `syncPayment`.

Payment lookup: `event.paymentId`, else `findPaymentByGatewayRef(event.gatewayCode, event.gatewayRef)`. Not found -> `{ applied: false, reason: 'PAYMENT_NOT_FOUND' }`. `event.gatewayCode !== payment.gatewayCode` or a different `gatewayRef` -> `{ applied: false, reason: 'GATEWAY_MISMATCH' }`. Then, under the payment lock and in one transaction:

| Event `type` | Applies when payment is | Effect | Otherwise |
|---|---|---|---|
| `payment.authorized` | `PENDING` | `-> AUTHORIZED` (`amountAuthorized`, `authorizedAt`), event `PAYMENT_AUTHORIZED` (+ `GATEWAY_CALLBACK_RECEIVED`), dispatch `payment.authorized`; when the client has `autoCaptureAfterAuthorization` (Razorpay) and `captureMode` is `auto`: enqueue `payment.auto_capture` in the same transaction | `ALREADY_FINAL` |
| `payment.captured` | `PENDING` or `AUTHORIZED` | `-> CAPTURED` (`amountAuthorized`, `amountCaptured = event.amount`, fees from `event.fee`, `capturedAt`), `postCapture`, dispatch `payment.captured` | `ALREADY_FINAL` |
| `payment.failed` | `PENDING` | `-> FAILED` with `failure` from `event.error` (`retryable: false`), dispatch `payment.failed` | `ALREADY_FINAL` |
| `refund.processed` | refund `PENDING` | refund `-> PROCESSED`, `applyRefundAmount`, `postRefund`, dispatch `refund.processed` | `ALREADY_FINAL`; refund `FAILED` -> `GATEWAY_CONFLICT` (not applied, logged as an error `REFUND_GATEWAY_CONFLICT` for manual review, stored on the inbound event) (refund lookup: `event.refundId`, else by `gatewayRefundRef`; none -> `REFUND_NOT_FOUND`) |
| `refund.failed` | refund `PENDING` | refund `-> FAILED`, `releaseRefundAmount`, dispatch `refund.failed` | `ALREADY_FINAL`; refund `PROCESSED` -> `GATEWAY_CONFLICT` (as above) |
| anything else |  |  | `UNSUPPORTED_EVENT` |

Applying the same event twice is a no-op the second time (`ALREADY_FINAL`); the ledger functions are idempotent on their own as well. A `payment.captured` or `payment.authorized` for a payment that is already `FAILED` or `CANCELLED` (a late charge) is not applied: `payment.reverse_late_charge` is enqueued (one job per payment and event type) and voids the charge at the gateway (Razorpay: full refund of a capture; an authorization is never captured and is released by Razorpay) - the payment is never resurrected. Leaving `PENDING` clears `payment.nextAction`.

Jobs of the payment and refund modules (payload and policy in section 11):

- **`payment.poll_status { paymentId }`** - payment not `PENDING` -> done. `fetchStatus`: gateway status `CAPTURED` / `AUTHORIZED` / `FAILED` -> build the equivalent event and call `applyGatewayEvent`. Still pending: older than `config.payments.pendingMaxAgeMs` (twice that while the gateway reports the customer still paying, `raw.inProgress` - Razorpay: a payment in `created`) -> `voidPayment` at the gateway, `PENDING -> FAILED` with `failure.code = 'PENDING_EXPIRED'`, event `PENDING_EXPIRED`, dispatch `payment.failed`. Never when the void found an authorization (`raw.released` not empty): the status is read again and the authorization applied instead (no answer yet -> stays `PENDING`). Otherwise `throw new RetryJobLater(config.payments.pendingPollMs)`.
- **`payment.resolve_timeout { paymentId, attemptId }`** - what really happened to an attempt that timed out: `fetchStatus(reqId, { attemptId })` on the attempt's gateway. `TRANSACTION_NOT_FOUND` or failed -> `attempt.resolution = 'FAILED'`. The gateway shows `AUTHORIZED` / `CAPTURED` (a "late success" for an attempt PayFlow gave up on) -> `voidPayment` it, `attempt.resolution = 'VOIDED'`. Never resurrect the payment: the merchant has already been told another result. Event `TIMEOUT_RESOLVED` (`data: { attemptId, gatewayCode, resolution }`), `attempt.resolvedAt`.
- **`payment.sweep_stuck {}`** (recurring, every 60 s) - payments in `CREATED` older than `config.payments.stuckAfterMs` (the process died mid-create): resolve their `INITIATED` / `TIMEOUT` attempts as above, then `CREATED -> FAILED` (`failure.code = 'ALL_GATEWAYS_FAILED'`), dispatch `payment.failed`. `PENDING` payments older than `pendingMaxAgeMs + 60 s`: resolve inline exactly like `payment.poll_status`.
- **`payment.sweep_authorized {}`** (recurring, every 10 min) - `AUTHORIZED` payments with `authorizedAt` older than `config.payments.authorizedCheckAfterMs` and `authorizationCheckedAt` null or older than `config.payments.authorizedRecheckMs`, least recently checked first, 100 per run, each under the payment lock (a busy payment is left for the next run): `fetchStatus(reqId, { gatewayRef })`. Transaction `VOIDED` (outcome `FAILED`: the gateway released the authorization without a capture) -> `AUTHORIZED -> CANCELLED` as in section 8.3 (`payment.cancelled`, no ledger posting); anything else -> unchanged, `authorizationCheckedAt` set. Returns `{ examined, cancelled, errors }`.
- **`payment.auto_capture { paymentId }`** - payment `AUTHORIZED` and `captureMode: auto` -> `capturePayment` (system context); anything else -> done. A retryable capture failure is retried (maxAttempts 12); the payment stays `AUTHORIZED` meanwhile.
- **`payment.reverse_late_charge { paymentId, gatewayCode, gatewayRef }`** - payment still `FAILED` / `CANCELLED` -> `voidPayment` at the gateway, event `TIMEOUT_RESOLVED` (`data.lateCharge: true`) or `VOID_FAILED` and retry (maxAttempts 10).
- **`refund.poll_status { refundId }`** - refund not `PENDING` -> done. `fetchRefundStatus(reqId, { refundId, gatewayRefundRef?, gatewayRef, paymentId })`: processed / failed -> `refundService.applyGatewayEvent`. `TRANSACTION_NOT_FOUND` (the original call timed out before reaching the gateway) -> call `client.refund` again with the same `refundId` and apply its result. Still pending (or the gateway cannot answer) -> `RetryJobLater(refundPollDelayMs(attempt))`: `pendingPollMs` for 20 attempts, then doubling up to 1 h, for about 7 days (`refundPollMaxAttempts()`). The refund is never failed for want of an answer: after the last attempt it stays `PENDING` with its reservation (error log `REFUND_UNRESOLVED`, also when the payment lock was busy on that attempt; job `DEAD`); from then on `refund.sweep_pending` asks the gateway every hour, and the gateway's `refund.processed` / `refund.failed` still finishes it.
- **`refund.sweep_pending {}`** (recurring, every hour) - `PENDING` refunds whose `updatedAt` is older than 1 h, least recently looked at first, 100 per run: one with a live (`QUEUED` / `ACTIVE`) `refund.poll_status` job is left to it; any other is asked exactly like `refund.poll_status` does (`pollRefundStatus`: processed / failed -> applied; never sent -> sent again; still unknown -> stays `PENDING`, warning `REFUND_UNRESOLVED`). Every refund looked at gets `updatedAt` stamped, so it is asked again an hour later, without end. A busy payment is left for the next run; one refund that cannot be handled never stops the sweep. Returns `{ examined, resolved, stillPending, skipped, errors }`.

---

## 9. Cross-module interfaces

These are the only functions one module may call in another. Their files exist already as placeholders that throw `501 NOT_IMPLEMENTED` with the function name; the owner replaces the bodies and **must keep names, parameters and return shapes exactly**. The JSDoc below is copied from the code and is the contract. All service functions return a ServiceResult; callers use `unwrap(...)`.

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

`GatewayFactory` statics: `register(code, client)`, `getClient(code)`, `has(code)`, `isConfigured(code)`, `listCodes()`, `listConfiguredCodes()`, `listClients()`, `unregister(code)`, `clear()` (codes are case-insensitive). `callGateway` (`modules/payment/gatewayCall.js`) cuts a call off after `client.operationTimeoutMs` (default `config.gateways.timeoutMs` + 2 s) and answers `TIMEOUT`. Clients build every result with `buildGatewayResult(fields)` from `gateways/gatewayResult.js`, which fills defaults and enforces the invariants (`retryable` false for `SUCCESS` / `PENDING`, true for `TIMEOUT`; `error` set for `FAILED` / `TIMEOUT`).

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
 * @property {number|null} amount       minor units the call was about
 * @property {number|null} fee          gateway fee in minor units; set whenever gatewayStatus is CAPTURED
 * @property {GatewayError|null} error  set for FAILED and TIMEOUT
 * @property {number} latencyMs         time the gateway took
 * @property {NextAction|null} nextAction what the customer must do to finish a PENDING payment
 *                                      (e.g. pay on the hosted checkout page); null otherwise
 * @property {object} raw               gateway-native response body (opaque outside the client)
 */

/**
 * @typedef {object} NextAction
 * @property {'hosted_checkout'|'redirect'} type hosted_checkout = the customer pays on PayFlow's
 *           hosted checkout page (GET /checkout/:paymentId); the payment service turns it into
 *           `{ type: 'redirect', url, expiresAt }` with a short-lived signed link
 * @property {string} [url]   redirect only: where to send the customer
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
 * @typedef {object} CallbackMeta
 * Values of the inbound callback's HTTP headers the client declared in `callbackHeaders`.
 * @property {string|null} [eventId] the acquirer's event id header (Razorpay: X-Razorpay-Event-Id)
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
 * @property {number|null} fee       gateway fee, for payment.captured
 * @property {GatewayError|null} error for *.failed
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
 *    external side for settlements and reconciliation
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
	 * made with THOSE credentials (not the client's own). Called by the gateway credentials API
	 * before anything is saved. Never throws for acquirer-level problems. Razorpay:
	 * GET /payments?count=1, not retried; 401 / 403 -> REJECTED; network error, timeout, 429,
	 * any other non-2xx -> UNREACHABLE.
	 * @param {string} reqId request id for logging
	 * @param {Record<string, string>} credentials every field of `credentialFields` (public and secret)
	 * @returns {Promise<{ ok: true } | { ok: false, reason: 'REJECTED'|'UNREACHABLE', message: string }>}
	 *          message never contains a secret
	 */
	async verifyCredentials(reqId, credentials) {
		throw new Error('Method "verifyCredentials()" must be implemented.');
	}

	/**
	 * Verifies the signature of an inbound callback.
	 * @param {string} rawBody exact bytes received
	 * @param {string|undefined|null} signatureHeader value of the X-Gateway-Signature header
	 * @returns {boolean}
	 */
	verifyCallback(rawBody, signatureHeader) {
		throw new Error('Method "verifyCallback()" must be implemented.');
	}

	/**
	 * Parses the gateway-native callback body into the normalized event. An event the client does
	 * not support keeps a `type` outside GatewayCallbackTypes (e.g. 'razorpay.payment.dispute.created'):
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

	/**
	 * The credentials each merchant supplies for its own account with this acquirer (spec §8;
	 * stored per merchant in merchant_gateway_credentials). Default: none. Razorpay declares
	 * keyId (public, pattern ^rzp_(test|live)_[A-Za-z0-9]+$; live ids are still refused by
	 * resolveRazorpaySettings unless RAZORPAY_ALLOW_LIVE), keySecret and webhookSecret (secret).
	 * @returns {CredentialField[]}
	 */
	static get credentialFields() {
		return [];
	}

	/**
	 * Acquirer rules on a merchant's credential values beyond each field's `required` / `pattern`
	 * (answered 400 VALIDATION_ERROR). Default: none. Razorpay refuses a `rzp_live_` key id unless
	 * RAZORPAY_ALLOW_LIVE=true.
	 * @param {Record<string, string>} values
	 * @returns {{ path: string, message: string }[]} empty when acceptable; no message holds a value
	 */
	static checkCredentials(values) {
		return [];
	}

	/**
	 * Whether the client has what it needs to make calls (credentials). A client that is not
	 * configured is rejected by routing (GATEWAY_NOT_CONFIGURED) and reported by /health.
	 * @returns {boolean}
	 */
	isConfigured() {
		return true;
	}

	/** @returns {GatewayConfigurationStatus} shown by GET /health (never contains a secret) */
	configurationStatus() {
		return {
			configured: this.isConfigured(),
			status: this.isConfigured() ? 'configured' : 'not configured',
		};
	}

	/**
	 * HTTP headers of an inbound callback (lowercase names): `signature` is passed to
	 * verifyCallback, `eventId` (optional) to parseCallback as `meta.eventId`.
	 * @returns {{ signature: string, eventId: string|null }}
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
	 * Upper bound (ms) of one client operation, used by callGateway as its hard deadline. null =
	 * config.gateways.timeoutMs + grace. A client that makes several HTTP calls per operation
	 * declares its own.
	 * @returns {number|null}
	 */
	get operationTimeoutMs() {
		return null;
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
	 * reconciliation source). Default: not supported (null) - reconciliation then compares
	 * against what the client wrote from responses and callbacks only.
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
 * @property {string|null} [strategyOverride] RoutingStrategy from the request (routing.strategy)
 * @property {string|null} [preferredGateway] gateway code from the request; moved to rank 1 when eligible
 * @property {string[]} [excludeGateways]    gateway codes that must not be candidates
 * @property {string|null} [paymentId]       for logging
 * @property {boolean} [dryRun]              true = do not touch rule match counters (simulate endpoint)
 */

/**
 * @typedef {object} RoutingCandidate
 * @property {string} gatewayCode
 * @property {number} rank            1-based; the fallback order
 * @property {number} score           0-1, higher is better, 4 decimals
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
 * @property {string} strategy        RoutingStrategy that was applied
 * @property {string} source          RoutingSource: where the strategy came from
 * @property {string|null} ruleId     matched RoutingRule
 * @property {string|null} ruleName
 * @property {{ successRate: number, cost: number, latency: number, priority: number }|null} weights
 *           weights used (WEIGHTED strategy), else null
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
 *                                      ALREADY_FINAL | GATEWAY_CONFLICT | GATEWAY_MISMATCH | UNSUPPORTED_EVENT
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
 * Posts a gateway settlement (the gateway pays out what it collected):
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
 * itself - delivery is asynchronous, signed, retried with exponential backoff and logged.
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
 * Called by this module's HTTP routes (POST /webhooks/razorpay, POST /webhooks/gateways/:gatewayCode)
 * and, in the test suite, by the simulated fixture gateways' callback job. Before applying, the
 * client may record the event (client.recordCallback - Razorpay writes gateway_transactions).
 *
 * @param {string} gatewayCode
 * @param {string} rawBody exact bytes of the callback body
 * @param {string|undefined|null} signatureHeader value of the header the client declares
 *        (client.callbackHeaders.signature: X-Razorpay-Signature, default X-Gateway-Signature)
 * @param {import('../../shared/utils/context').RequestContext} [ctx]
 * @param {{ eventId?: string|null }} [meta] value of client.callbackHeaders.eventId (X-Razorpay-Event-Id)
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
lockKey.reconciliation(gatewayCode) // 'reconciliation:<code>'  one reconciliation run per gateway at a time
lockKey.gatewayProbe(gatewayCode)   // 'gateway-probe:<code>'   one health probe per gateway at a time
lockKey.webhookDelivery(deliveryId) // 'webhook-delivery:<id>'  one sender per delivery
lockKey.merchantSettings(merchantId)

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

---

## 10. Authentication details and permission matrix (ENG-A)

- **There is no self-service sign-up.** `POST /core/auth/register` does not exist (`404`); staff (`super_admin`, `admin`) create merchants and their users. Staff and merchant users sign in the same way.
- **Login**: wrong email or password -> `401 INVALID_CREDENTIALS` (same message for both; run `verifyPassword` even when the user does not exist). Disabled user -> `403 USER_DISABLED`. Suspended merchant -> `403 MERCHANT_SUSPENDED` (checked for merchant users only; staff have no merchant). Success: `$set lastLoginAt`, the client network added to `knownLoginNetworks` (section 4.9), activity `auth.login`; failures: activity `auth.login_failed` (with `metadata.email`).
- **Refresh**: `verifyRefreshToken`, load the user, `claims.tv === user.tokenVersion` else `401 INVALID_TOKEN`; returns new tokens (the refresh token is re-issued; old ones stay valid until they expire or `tokenVersion` changes).
- **Logout** and **change password**: `$inc tokenVersion` - every access and refresh token of that user stops working at once. Change password returns fresh tokens.
- Passwords: 8-72 characters with at least one lowercase letter, one uppercase letter, one digit and one symbol; stored with `hashPassword` (bcrypt, `config.bcryptRounds`). `passwordHash` is `select: false`: use `.select('+passwordHash')` to verify.
- The platform must always keep at least one active `super_admin`: demoting, disabling or deleting the last one -> `409 LAST_SUPER_ADMIN` (a merchant may be left with no users). Only a super admin can create or modify staff users (`super_admin`, `admin`).
- Emails are unique platform-wide (`409 EMAIL_ALREADY_EXISTS`), stored lowercased.

`permissions` (returned by login, refresh and `GET /core/auth/me`) = `getPermissionsForRole(user.role)` from `src/types/permissions.js`: the entries of this matrix the role may view, each `{ parentLabel, childLabel, canView: true, canWrite }`. The panel builds its menu and route guards from it; the API enforces the same lists with `requireRole`.

| parentLabel | childLabel | View | Write |
|---|---|---|---|
| Dashboard | Overview | admin, owner, developer, analyst | - |
| Payments | Transactions | all | admin, owner, developer |
| Payments | Refunds | all | admin, owner, developer |
| Payments | Test Payment | admin, owner, developer | admin, owner, developer |
| Routing | Rules | all | admin, owner, developer |
| Routing | Simulator | all | all |
| Gateways | Gateways | all | admin |
| Gateways | Performance | all | - |
| Webhooks | Endpoints | all | admin, owner, developer |
| Webhooks | Deliveries | all | admin, owner, developer |
| Ledger | Balances | all | - |
| Ledger | Transactions | all | - |
| Reconciliation | Settlements | admin | admin |
| Reconciliation | Reports | admin | admin |
| Settings | Merchant Profile | all | admin, owner |
| Settings | Payment Configuration | all | admin, owner |
| Settings | Users | admin, owner | admin, owner |
| Settings | API Keys | admin, owner, developer | admin, owner, developer |
| Admin | Merchants | admin | admin |
| Admin | Activity Log | admin, owner | - |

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
| `payment.poll_status` | `{ paymentId }` | ENG-C | create payment (`PENDING`) | `payment.poll_status:<paymentId>` | `RetryJobLater(pendingPollMs)` until resolved or expired; `maxAttempts: ceil(2 * pendingMaxAgeMs / pendingPollMs) + 5` (a customer still paying may keep it pending for twice `pendingMaxAgeMs`) |
| `payment.resolve_timeout` | `{ paymentId, attemptId }` | ENG-C | create payment (`TIMEOUT` attempt) | `payment.resolve_timeout:<attemptId>` | delay 10 s, `maxAttempts` 5 |
| `payment.sweep_stuck` | `{}` | ENG-C | recurring, 60000 ms | - |  |
| `payment.sweep_authorized` | `{}` | ENG-C | recurring, 600000 ms | - | cancels `AUTHORIZED` payments whose authorization the gateway released (section 8.5) |
| `payment.auto_capture` | `{ paymentId }` | ENG-C | `payment.authorized` applied for a `captureMode: auto` payment of an acquirer with `autoCaptureAfterAuthorization` | `payment.auto_capture:<paymentId>` | `maxAttempts` 12 |
| `payment.reverse_late_charge` | `{ paymentId, gatewayCode, gatewayRef }` | ENG-C | a `payment.captured` / `payment.authorized` event for a `FAILED` / `CANCELLED` payment | `payment.reverse_late_charge:<paymentId>` (capture), `payment.reverse_late_charge:<paymentId>:payment.authorized` | `maxAttempts` 10 |
| `refund.poll_status` | `{ refundId }` | ENG-C | create refund (`PENDING` / `TIMEOUT`) | `refund.poll_status:<refundId>` | `refundPollMaxAttempts()` (about 7 days, backing off to hourly); never fails the refund |
| `refund.sweep_pending` | `{}` | ENG-C | recurring, 3600000 ms | - | re-asks the gateway about `PENDING` refunds no poll job looks after (section 8.5) |
| `gateway.health_check` | `{}` | ENG-B | recurring, `config.gateways.healthCheckIntervalMs` | - |  |
| `reconciliation.run` | `{ reportId }` | ENG-E | `POST /core/reconciliation/run` | `reconciliation.run:<reportId>` | `maxAttempts` 3 |
| `reconciliation.sync_transactions` | `{ gatewayCodes?, periodStart?, periodEnd? }` | ENG-E | recurring, hourly (last 48 h) | - | refreshes `gateway_transactions` from the acquirers |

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
| `verifyCallback` / `parseCallback` | `X-Razorpay-Signature` = hex HMAC-SHA256(raw body, `RAZORPAY_WEBHOOK_SECRET`); event id `X-Razorpay-Event-Id` | `payment.authorized/captured/failed`, `order.paid` (-> `payment.captured`), `refund.processed/failed`; others -> `razorpay.<event>` (IGNORED) |
| `syncTransactions` | `GET /payments` and `GET /refunds` of the period (100 per page) | rows refreshed |

Status mapping: `created` -> `PENDING`, `authorized` -> `AUTHORIZED`, `captured` -> `CAPTURED`, `refunded` -> `CAPTURED` when it was captured (refunds are their own rows) else `VOIDED` (released authorization), `failed` -> `FAILED`. Error classification (retryable = network, 401, 429, 5xx, `SERVER_ERROR` / `GATEWAY_ERROR`; declines by `reason`): docs/ACQUIRERS.md 2.2.

Transport (`razorpay/transport.js`): Node `fetch`, HTTP Basic `key_id:key_secret`, `RAZORPAY_TIMEOUT_MS` per request, logging through `extraLogger` (bodies summarised, the Authorization header never logged), retries (backoff, `Retry-After` <= 5 s) only for GETs and refund POSTs carrying `X-Refund-Idempotency`. Creating an order and capturing are never retried blindly: an unknown outcome is `TIMEOUT`, settled by `fetchStatus` - never a double charge.

Not configured (no keys, refused live keys, `RAZORPAY_MODE != test` without `RAZORPAY_ALLOW_LIVE`): the client refuses every call without network I/O (`FAILED GATEWAY_UNAVAILABLE`, retryable), `/health` reports it, routing rejects it (`GATEWAY_NOT_CONFIGURED`), create payment answers `503 GATEWAY_NOT_CONFIGURED` when no acquirer is configured.

**Simulated gateways (test fixture only).** The former simulator lives in `payflow_api/tests/fixtures/simulatedGateway/` with neutral codes `sim_alpha` (flat dialect, cheapest), `sim_bravo` (entity dialect, priority 1), `sim_charlie` (intent dialect, multi-currency). Tests that need several gateways (routing strategies, fallback, circuit breaker, concurrency, reconciliation / settlement fixtures) call `registerSimulatedGateways()` and insert their rows with `createGateways()`; their behaviour (success rate, `forcedDown`, pending / timeout rates) sits on the fixture rows under `simulator` (`setSimulatorSettings()`), and they honour the `simulate` hint. Nothing under `src/` can register them, and the panel endpoints that controlled them (`PATCH /core/gateways/:code/simulator`, `POST .../simulator/reset`) were removed.

### 12.2 Routing engine, metrics, health and circuit breaker (ENG-B)

**Strategy resolution** (`RoutingDecision.source`): `input.strategyOverride` (`REQUEST_OVERRIDE`) -> the first matching rule (`RULE`) -> `settings.routing.defaultStrategy` (`MERCHANT_DEFAULT`) -> `config.routing.defaultStrategy` (`PLATFORM_DEFAULT`).

**Rule matching.** Candidates: enabled rules of the merchant plus enabled global rules (`merchantId: null`, managed by admins), ordered by `priority` ascending, merchant rules before global ones at equal priority, then `createdAt`. A rule matches when every condition that is set holds: `amountMin <= amount`, `amount <= amountMax` (both inclusive, `null` = no bound), `methods` contains the method, `currencies` contains the currency, `cardNetworks` contains the card network (a rule with `cardNetworks` never matches a payment without one). Empty arrays mean "any". The first match wins; unless `dryRun`, `$inc matchCount` and set `lastMatchedAt`. A rule contributes: `strategy`, `weights` (for `WEIGHTED`), `preferredGateways` (ordered; defines priority), `forcedGateways` (only these may be used), `blockedGateways` (never used).

**Eligibility.** Every gateway is checked in this order; the first failing check puts it in `rejected` with that reason:

| # | Reason | Condition |
|---|---|---|
| 1 | `EXCLUDED_BY_REQUEST` | listed in `input.excludeGateways` |
| 2 | `GATEWAY_DISABLED` | `gateway.enabled === false` |
| 2a | `GATEWAY_NOT_CONFIGURED` | no client is registered for the code, or `client.isConfigured()` is false (Razorpay without keys) |
| 3 | `NOT_ENABLED_FOR_MERCHANT` | `settings.routing.enabledGateways` is not empty and does not contain it |
| 4 | `BLOCKED_BY_RULE` | in the matched rule's `blockedGateways` |
| 5 | `NOT_ALLOWED_BY_RULE` | the matched rule has `forcedGateways` and it is not among them |
| 6 | `METHOD_NOT_SUPPORTED` | method not in `supportedMethods`, or `fees[method]` is null |
| 7 | `CURRENCY_NOT_SUPPORTED` | currency not in `supportedCurrencies` |
| 8 | `AMOUNT_OUT_OF_RANGE` | amount outside `limits.minAmount..maxAmount` |
| 9 | `GATEWAY_DOWN` | `health.status === 'DOWN'` |
| 10 | `CIRCUIT_OPEN` | `circuit.state === 'OPEN'` and `circuit.nextProbeAt` is in the future |

A gateway whose circuit is `OPEN` with `nextProbeAt` in the past (or `HALF_OPEN`) is eligible as a probe and is ranked after every candidate with a `CLOSED` circuit.

**Metrics** per gateway + method over the last `config.routing.windowMinutes` (sum of `gateway_metrics` buckets): `n = success + declined + gatewayErrors + timeouts` (pending attempts are not counted until they resolve). Smoothed success rate `= (success + prior * K) / (n + K)` with `prior = config.routing.priorSuccessRate` (0.9) and `K = config.routing.minSamples` (10) - a gateway without traffic starts at 0.9 and real data takes over as it arrives. `avgLatencyMs = latencySumMs / latencyCount` (no samples: `health.lastLatencyMs ?? 300`). `estimatedFee = calcFee(amount, gateway.fees[method])`, `costBps = effectiveBps(amount, estimatedFee)`. Effective `priority`: 1-based position in the rule's `preferredGateways` when listed, otherwise `preferredGateways.length + gateway.priority`.

**Scores** (each 0..1, over the eligible gateways): `successScore` = smoothed success rate; `costScore = 1 - (fee - minFee) / (maxFee - minFee)`; `latencyScore = 1 - (latency - minLatency) / (maxLatency - minLatency)`; `priorityScore = 1 - (position - 1) / (count - 1)` where position is the rank by effective priority (a zero denominator gives score 1).

| Strategy | `score` | Tie-break |
|---|---|---|
| `SUCCESS_RATE` | `successScore` | lower fee, then priority |
| `LOWEST_COST` | `costScore` | higher success rate, then priority |
| `PRIORITY` | `priorityScore` | - |
| `WEIGHTED` | `(w.successRate * successScore + w.cost * costScore + w.latency * latencyScore + w.priority * priorityScore) / (sum of weights)`; weights from the rule, else `settings.routing.weights`, else `DefaultRoutingWeights` (50 / 30 / 10 / 10) | priority |

Then: a gateway with `health.status === 'DEGRADED'` has its score multiplied by `config.routing.degradedPenalty` (0.85). Scores are rounded to 4 decimals. Order: `CLOSED`-circuit candidates before probes, score descending, tie-break, finally `gatewayCode` ascending. If `input.preferredGateway` is eligible it is moved to rank 1. `rank` is the final 1-based position; `reasons` explains the numbers in words (shown in the panel's routing simulator). `selected = candidates[0]?.gatewayCode ?? null`.

**`reportOutcome(report)`** - (a) upsert the metric bucket `(gatewayCode, method, metricBucketStart(now))` (helper exported by `models/gatewayMetric.js`; bucket = `config.gateways.metricBucketMs`): `$inc attempts` and exactly one of `success` (`SUCCESS`), `pending` (`PENDING`), `timeouts` (`TIMEOUT`), `gatewayErrors` (`FAILED` retryable), `declined` (`FAILED` not retryable); `latencySumMs`, `latencyCount`, `$max latencyMaxMs`; `amountSuccess` on success. (b) circuit breaker, with atomic updates on the gateway document:

- A **failure** is `TIMEOUT` or a retryable `FAILED`. A decline is a healthy answer (the gateway worked; the customer's payment was refused) and counts as a success for the breaker, like `SUCCESS` and `PENDING`.
- `CLOSED`: failure -> `circuit.consecutiveFailures + 1`; reaching `config.gateways.circuit.failureThreshold` (5) -> `OPEN`, `openedAt`, `nextProbeAt = now + config.gateways.circuit.openMs` (30 s), `reason`, `lastTransitionAt`; open a `GatewayDowntime` (`detectedBy: 'CIRCUIT_BREAKER'`) if none is open. Success -> `consecutiveFailures = 0`.
- Probe (`OPEN` past `nextProbeAt`, or `HALF_OPEN`): success -> `CLOSED`, counters reset, close the downtime (`endedAt`, `durationMs`, `isOpen: false`); failure -> `OPEN` again with a new `nextProbeAt`.
- Log `GATEWAY_CIRCUIT_CHANGED` on every transition. Never throw: catch everything and still return a success result.

**Health check job** (`gateway.health_check`, every `config.gateways.healthCheckIntervalMs`), for every enabled gateway whose client is configured (others are listed in `notConfigured`, not probed) under `lockKey.gatewayProbe(code)`: `client.healthCheck()`.

- healthy: `health.consecutiveSuccesses + 1`, `consecutiveFailures = 0`, `lastCheckedAt`, `lastUpAt`, `lastLatencyMs`. Status `DOWN` returns to `UP` after 2 consecutive successes (close the downtime). Otherwise `DEGRADED` when the window has `n >= minSamples` and the raw success rate `success / n` is below `config.routing.degradedBelowSuccessRate` (0.7), else `UP`. An `OPEN` circuit past `nextProbeAt` is closed by a healthy probe.
- unhealthy: `consecutiveFailures + 1`, `consecutiveSuccesses = 0`, `lastError`; 2 consecutive failures -> `DOWN`, `lastDownAt`, open a `GatewayDowntime` (`detectedBy: 'HEALTH_CHECK'`).
- Log `GATEWAY_HEALTH_CHANGED` when the status changes. At most one open downtime per gateway (unique partial index on `isOpen`); `failureCount` counts failures observed while it is open.

Manual controls: disabling a gateway (`enabled: false`) is not a downtime. Resetting the circuit sets `CLOSED`, zeroes the counters and closes an open downtime.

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

`data` is `{ payment }` for payment events and `{ refund, payment }` for refund events - the public resource shapes of section 14. Headers of every delivery:

| Header | Value |
|---|---|
| `X-PayFlow-Signature` | `t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>` - `signPayload(secrets, rawBody)`. During a secret rotation there is one `v1=` per valid secret. |
| `X-PayFlow-Event-Id` | envelope `id` (the merchant's dedupe key; identical on every retry and replay) |
| `X-PayFlow-Event-Type` | envelope `type` |
| `X-PayFlow-Delivery-Id` | `whd_...` |
| `X-PayFlow-Attempt` | attempt number, starting at 1 |
| `User-Agent` | `PayFlow-Webhooks/1.0` |

A merchant verifies with `verifySignature(secret, rawBody, header)`: recompute the HMAC over `"<t>.<rawBody>"`, compare in constant time, reject timestamps older than 300 s.

`dispatchEvent(input, { session })`: find the merchant's `ENABLED` endpoints subscribed to `input.type` (or `*`); for each insert a `WebhookDelivery` (`PENDING`, `payload` = the envelope, `maxAttempts = config.webhooks.maxAttempts`, `nextAttemptAt = now`) and enqueue `webhook.deliver { deliveryId }` - all with the given session. The unique index `(endpointId, eventId)` for non-replays makes a repeated dispatch of the same `eventId` a no-op.

`webhook.deliver` handler (under `lockKey.webhookDelivery(id)`): delivery not `PENDING` / `RETRYING` -> return. Endpoint deleted or `DISABLED` -> `FAILED` (`lastError: 'endpoint disabled'`). Otherwise `DELIVERING`, `POST` the exact stored payload with `fetch` (timeout `config.webhooks.timeoutMs`, no redirects followed), then push an entry to `attempts[]` (`attempt`, `startedAt`, `durationMs`, `statusCode`, `success`, `error`, `responseBody` truncated to 2000 characters):

- 2xx -> `SUCCEEDED`, `deliveredAt`; endpoint `lastSuccessAt`, `lastDeliveryAt`, `consecutiveFailures = 0`.
- anything else (non-2xx, timeout, network error) -> endpoint `lastFailureAt`, `$inc consecutiveFailures`. `attemptCount < maxAttempts` -> `RETRYING`, `nextAttemptAt = now + delay(attemptCount)`, enqueue the next `webhook.deliver` with that delay. Otherwise `FAILED` (log `WEBHOOK_DELIVERY_EXHAUSTED`).
- `delay(n) = min(config.webhooks.retryMaxMs, config.webhooks.retryBaseMs * 2^(n-1))` with +-20 % jitter - with the defaults: 5 s, 10 s, 20 s, 40 s, 80 s after attempts 1..5 (6 attempts in total).

URL rules for endpoints: `http` or `https`, at most 2048 characters; `http` and private / loopback hosts are accepted only when `config.webhooks.allowInsecureTargets` (default: `NODE_ENV` development / test; the dev sink lives on localhost). Otherwise (strict) the host is resolved at delivery time and refused when it resolves to a private / loopback address or cannot be resolved (fail closed), and the connection itself is pinned to the vetted addresses (`urlGuard.pinnedLookup`: no DNS rebinding). **Replay** creates a new delivery (`isReplay: true`, `replayOf`, same `eventId` and payload, `attemptCount 0`) and enqueues it; allowed for `SUCCEEDED` and `FAILED` deliveries only (else `409 WEBHOOK_DELIVERY_NOT_REPLAYABLE`). **Send test** dispatches a `webhook.test` event (`data: { message: 'Test event from PayFlow', endpointId }`) to that one endpoint regardless of its subscriptions. **Rotate secret**: `previousSecret = secret`, `previousSecretExpiresAt = now + config.webhooks.secretRotationGraceMs`, new `secret` (returned once); until the grace period ends deliveries are signed with both.

**Inbound (gateway) callbacks.** `POST /webhooks/razorpay` (Razorpay) and `POST /webhooks/gateways/:gatewayCode` (any registered client), raw body in `req.rawBody`, signature in the header the client declares (`client.callbackHeaders`: Razorpay `X-Razorpay-Signature` = hex HMAC-SHA256 of the raw body with `RAZORPAY_WEBHOOK_SECRET`, event id `X-Razorpay-Event-Id`; default `X-Gateway-Signature` in the `t=...,v1=...` format with `config.gateways.callbackSecret`). `receiveGatewayCallback(gatewayCode, rawBody, signatureHeader, ctx, meta)`:

1. `GatewayFactory.has(gatewayCode)` else `404 GATEWAY_NOT_FOUND`.
2. `client.verifyCallback(rawBody, signatureHeader)` false -> `401 WEBHOOK_SIGNATURE_INVALID` (log `INBOUND_CALLBACK_REJECTED`; nothing stored).
3. `event = client.parseCallback(rawBody, meta)`; a throw -> `400 VALIDATION_ERROR`. Then `client.recordCallback(event)` (Razorpay: the reported payment / refund is written to `gateway_transactions`; a storage problem is logged, never fatal).
4. Dedupe: insert `InboundGatewayEvent` (`RECEIVED`, unique `(gatewayCode, eventId)`). Duplicate key -> `$inc receivedCount` on the existing one; if it is `PROCESSED` or `IGNORED` return `{ status: 'DUPLICATE', inboundEventId }`; if it is `RECEIVED` / `FAILED` (an earlier try did not finish) continue with it.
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

### 12.6 Reconciliation (ENG-E)

Compares, per gateway and period, what the gateway says (`gateway_transactions`) with what PayFlow recorded (`payments`, `refunds`, `ledger_transactions`). Admin only.

**The external side comes from the acquirer.** `gateway_transactions` rows are written only from the acquirer's answers (`src/database/dbo/gatewayTransactionDBO.js`: `recordOrder`, `recordPayment`, `recordRefund` - statuses never move backwards, growing amounts keep their maximum, a second live charge of one order gets its own row, rows with an injected `anomaly` are left alone). Before comparing, a run pulls the acquirers' transactions of its period (`client.syncTransactions`; Razorpay `GET /payments` + `GET /refunds`) unless `syncFirst: false`; the outcome per gateway is in `summary.sync`. The same pull is available on its own as `POST /core/reconciliation/sync` and runs hourly for the last 48 hours (`reconciliation.sync_transactions`).

`POST /core/reconciliation/run` inserts a `ReconciliationReport` (`QUEUED`, `gatewayCodes` - default all, `periodStart` - default 24 h ago, `periodEnd` - default now, `triggeredBy`), enqueues `reconciliation.run { reportId }` and answers `202`. A report for an overlapping gateway that is `QUEUED` / `RUNNING` -> `409 RECONCILIATION_IN_PROGRESS`. The job (under `lockKey.reconciliation(code)` per gateway) sets `RUNNING`, compares, inserts the discrepancies, writes `summary`, sets `COMPLETED` (or `FAILED` + `error`).

Matching: gateway `PAYMENT` rows `<->` payments by `gatewayRef` (only the row of the winning attempt; rows of attempts that were voided are skipped); gateway `REFUND` rows `<->` refunds by `gatewayRefundRef` / `refundId`. Period filter: gateway row `createdAt` / payment `createdAt` within `[periodStart, periodEnd)`.

| Type | Condition | Severity | `differenceAmount` |
|---|---|---|---|
| `MISSING_INTERNAL` | a gateway row (`CAPTURED` / `PROCESSED`) with no payment / refund | HIGH | the gateway amount |
| `MISSING_GATEWAY` | a `CAPTURED` / `PARTIALLY_REFUNDED` / `REFUNDED` payment, or a `PROCESSED` refund, with no gateway row | HIGH | the internal amount |
| `AMOUNT_MISMATCH` | captured (refund: refunded) amounts differ | HIGH | gateway - internal |
| `STATUS_MISMATCH` | statuses disagree (gateway `CAPTURED` vs payment not captured, gateway `FAILED` / `VOIDED` vs payment captured, refund `PROCESSED` vs not). Agreeing pairs include gateway `PENDING` (unpaid, e.g. a Razorpay order nobody paid) with payment `CREATED` / `PENDING` / `CANCELLED` / `FAILED`, and gateway `AUTHORIZED` with payment `AUTHORIZED` / `CANCELLED` (Razorpay releases a cancelled authorization later) | MEDIUM | 0 |
| `FEE_MISMATCH` | gateway `fee` differs from `payment.fees.gatewayFee` | LOW | gateway fee - internal fee |
| `DUPLICATE_GATEWAY` | more than one live (`AUTHORIZED` / `CAPTURED`) gateway row for one payment | HIGH | the extra amount |
| `LEDGER_MISMATCH` | a captured payment without its `payment_capture:<id>` ledger transaction, or with a different amount; a processed refund without `refund:<id>` | HIGH | payment amount - ledger amount |

Each discrepancy stores both sides (`internal: { amount, status, fee }`, `gateway: { amount, status, fee }`), the references and a one-line `description`. Status `OPEN`; an admin resolves it (`RESOLVED` or `IGNORED` with a `resolutionNote`, `resolvedBy`, `resolvedAt`). Re-running a period creates a new report; discrepancies are per report.

**Dev-only discrepancy injection** (`POST /core/reconciliation/inject-discrepancy`, refused with `404 ROUTE_NOT_FOUND` when `config.isProd`): changes the gateway's side on purpose so the next run has something to find. This endpoint is the one documented exception to "do not write another module's collection" - it edits `gateway_transactions`, records what it did in `anomaly`, and touches nothing else:

| `type` (`SimulatorAnomalyType`) | Effect on the gateway side | Found as |
|---|---|---|
| `AMOUNT_MISMATCH` | `amountCaptured` and `amount` of the payment's row `-= delta` (default 100) | `AMOUNT_MISMATCH` |
| `FEE_MISMATCH` | row `fee += delta` (default 50) | `FEE_MISMATCH` |
| `STATUS_MISMATCH` | row `status = 'FAILED'` | `STATUS_MISMATCH` |
| `DUPLICATE` | insert a copy of the row with a new `gatewayRef` (and no `attemptId`) | `DUPLICATE_GATEWAY` |
| `MISSING_GATEWAY` | delete the row | `MISSING_GATEWAY` |
| `MISSING_INTERNAL` | insert a `CAPTURED` row for a payment id that does not exist | `MISSING_INTERNAL` |

Injected rows carry `anomaly`, which the acquirer sync leaves alone, so the next run still finds them. `MISSING_GATEWAY` deletes the row: with a configured acquirer the next sync writes it back from the acquirer (run with `syncFirst: false` to see that one).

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
| `POST /core/auth/change-password` | ALL | `{ currentPassword, newPassword }` | `200` -> `{ tokens }` | `401 INVALID_CREDENTIALS` (wrong current password) |

AuthSession:

```json
{ "user": { "id": "usr_...", "email": "owner@demo.payflow.local", "name": "Demo Owner", "role": "owner",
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
| `POST /core/merchants` | STAFF | `{ name, contactEmail, legalName?, website?, businessType?, firstUser: { email, name, password } }` | `201` -> `{ merchant, settings, user, credentials: { mid, secret, prefix, last4 } }` | `409 EMAIL_ALREADY_EXISTS` (first user's email), `409 CONFLICT` (slug) |
| `GET /core/merchants/:merchantId` | ALL, `scopeToMerchantParam` | - | -> Merchant (with `settings`) | `404` |
| `PATCH /core/merchants/:merchantId` | STAFF, `scopeToMerchantParam` | any of `{ name, legalName, website, businessType, contactEmail }` | -> Merchant | `404` |
| `PATCH /core/merchants/:merchantId/status` | STAFF | `{ status, reason? }` - `status` is `ACTIVE` or `SUSPENDED` | -> Merchant | `404` |
| `GET /core/merchants/:merchantId/settings` | ALL, `scopeToMerchantParam` | - | -> MerchantSettings | `404` |
| `PATCH /core/merchants/:merchantId/settings` | STAFF, `scopeToMerchantParam` | partial MerchantSettings (below) | -> MerchantSettings | `404`, `422 UNPROCESSABLE` (inconsistent values) |
| `GET /core/merchants/:merchantId/credentials` | STAFF, `scopeToMerchantParam` | - | -> `{ mid, prefix, last4, createdAt, lastUsedAt }` (never the secret; `null`s when no active secret) | `404 MERCHANT_NOT_FOUND` |
| `POST /core/merchants/:merchantId/credentials/regenerate` | STAFF, `scopeToMerchantParam` | - | `200` -> `{ mid, secret, prefix, last4, createdAt }` | `404 MERCHANT_NOT_FOUND` |
| `GET /core/merchants/:merchantId/gateway-credentials` | STAFF, `scopeToMerchantParam` | - | -> GatewayCredentialEntry[] (one per registered gateway, below) | `404 MERCHANT_NOT_FOUND` |
| `PUT /core/merchants/:merchantId/gateway-credentials/:gatewayCode` | STAFF, `scopeToMerchantParam` | the gateway's fields; Razorpay `{ keyId, keySecret?, webhookSecret? }` (secrets optional on replace) | -> GatewayCredentialEntry | `400 VALIDATION_ERROR`, `404 MERCHANT_NOT_FOUND` / `GATEWAY_NOT_FOUND`, `422 GATEWAY_CREDENTIALS_REJECTED`, `422 UNPROCESSABLE` (gateway takes no credentials), `503 GATEWAY_UNAVAILABLE` |
| `PATCH /core/merchants/:merchantId/gateway-credentials/:gatewayCode` | STAFF, `scopeToMerchantParam` | `{ status }` - `ACTIVE` or `DISABLED` | -> GatewayCredentialEntry | `400`, `404 MERCHANT_NOT_FOUND` / `GATEWAY_NOT_FOUND` / `GATEWAY_CREDENTIALS_NOT_FOUND` |
| `DELETE /core/merchants/:merchantId/gateway-credentials/:gatewayCode` | STAFF, `scopeToMerchantParam` | - | -> GatewayCredentialEntry (`status: NOT_CONFIGURED`) | `404` as PATCH |

Settings body (every field optional; nested objects are merged field by field): `{ defaultCurrency, captureMode, routing: { defaultStrategy, weights: { successRate, cost, latency, priority }, enabledGateways: string[], fallbackEnabled, maxAttempts (1-3) }, limits: { minAmount, maxAmount }, pricing: { platformFeeBps, platformFeeFixed } }`. `pricing` may be changed by an admin only (`403` otherwise). Weights are integers 0-100 with a sum > 0. `enabledGateways` must be existing gateway codes (`[]` = all). `limits.minAmount <= limits.maxAmount`. Suspending a merchant makes its merchant API calls and users fail authentication at once (`403 MERCHANT_SUSPENDED`).

**Onboarding and credentials.** `POST /core/merchants` (`provisionMerchant(input, ctx, { fixedSecret? })`) creates, in one transaction: the merchant, its default MerchantSettings, the first user (`firstUser`, required, role `merchant`) and the merchant secret (an ApiKey named `"Merchant secret"`), with activity entries `merchant.created` and `user.created`. The merchant's **MID** is its id (`mer_...`). The plain secret is in this response and in the regenerate response only; it is stored as SHA-256 and can never be read back. `fixedSecret` (a known `pf_sk_...` value, used by the seed) is refused under production (`config.isProd`).

**One active secret per merchant.** Regenerate revokes the active secret (`status: REVOKED`, `revokedAt`, `revokedBy`) and creates the new one in the same transaction (no grace period: the old secret fails with `401 INVALID_CREDENTIALS` from the next request on) and records `merchant.credentials_regenerated` (`changes` = old / new prefix and last 4; never the secret). The unique partial index on `api_keys` (`merchantId` where `status: ACTIVE`) makes the database refuse a second active key: concurrent regenerations serialise (the loser's transaction re-runs and revokes the winner's key), so exactly one of the returned secrets works afterwards.

`/core/api-keys` was removed (`404 ROUTE_NOT_FOUND`); merchant users see their MID, never the secret.

**Gateway credentials** (spec §8; service `src/modules/merchant/gatewayCredentials.js`). Each merchant brings its own acquirer account; there is no platform default and no fallback. Staff only (merchant users get `403`). One record per (merchant, gateway) in `merchant_gateway_credentials`.

- **GatewayCredentialEntry**: `{ gatewayCode, gatewayName, fields, status, values, verifiedAt, updatedAt, updatedBy, webhookUrl }`. `fields` is the client's `credentialFields` (`[{ key, label, secret, required, pattern?, help? }]`). `status` is `NOT_CONFIGURED` (no record), `ACTIVE` or `DISABLED`. `values`: public fields in plain text (`null` when not configured), secret fields as `{ set, last4 }` (`{ set: false, last4: null }` when not configured). `last4` is shown only for a secret of at least 12 characters (`HINT_MIN_SECRET_LENGTH` in the service): a shorter secret is stored without a hint and shown as `{ set: true, last4: null }`, so its last 4 characters never disclose most of it. No minimum length is imposed on secrets (a merchant enters the webhook secret it chose in Razorpay). `webhookUrl` = `` `${PUBLIC_BASE_URL}/webhooks/${gatewayCode}/${merchantId}` ``. A secret value is never in a response, an error, a log line or an activity entry.
- **PUT** creates or replaces. Values are checked against each field's `required` / `pattern` and the client's `checkCredentials()` (`400 VALIDATION_ERROR`; messages never repeat a value; unknown fields refused). On replace, an omitted secret field keeps its stored value. The resulting keys are then verified with the gateway (`verifyCredentials()`; Razorpay `GET /v1/payments?count=1`): rejected -> `422 GATEWAY_CREDENTIALS_REJECTED`, unreachable -> `503 GATEWAY_UNAVAILABLE`, and nothing is saved in either case. `verifiedAt` = the time of that verification. **Status on PUT**: a new record starts `ACTIVE`; an existing record keeps its status, so a `DISABLED` record stays `DISABLED` after a successful PUT - only PATCH changes the status. Activity `merchant.gateway_credentials_updated`, `metadata: { gatewayCode, changedFields }` (names of the fields whose value changed, never values).
- **PATCH** `{ status }`: no re-verification on `ACTIVE`. Activity `merchant.gateway_credentials_status_changed` (only when the status changes), `changes: { before: { status }, after: { status } }`, `metadata: { gatewayCode, changedFields: ['status'] }`.
- **DELETE**: removes the record. Activity `merchant.gateway_credentials_removed`, `metadata: { gatewayCode, changedFields }` (the fields that were stored).
- **Internal service API** (not reachable over HTTP): `saveGatewayCredentials(merchantId, gatewayCode, input, ctx, { verify = true })` - `verify: false` (seed, test factory) stores without calling the gateway, with `verifiedAt: null`, and throws under production (`config.isProd`); `loadActiveCredentials(merchantId, gatewayCode)` -> `{ publicValues, secrets, updatedAt }` or `null` (no record / `DISABLED`; throws `credentials could not be decrypted` when the box does not open); `onCredentialsChanged(listener)` -> unsubscribe, called with `{ merchantId, gatewayCode }` after every save, status change and removal in this process (Task 5C drops cached clients).

### 13.3 Users - `/core/users` (ENG-A)

| Method + path | Auth | Request | Success | Errors |
|---|---|---|---|---|
| `GET /core/users` | STAFF | filters `role`, `status`, `q` (name, email); sort `createdAt`, `name`, `email` | -> User[] | |
| `POST /core/users` | STAFF | `{ email, name, role, password, merchantId? }` | `201` -> User | `409 EMAIL_ALREADY_EXISTS`, `400 VALIDATION_ERROR` (merchant user without `merchantId`, staff user with one), `403` (staff role by an admin), `404 MERCHANT_NOT_FOUND`, `409 MERCHANT_SUSPENDED` |
| `GET /core/users/:userId` | STAFF | - | -> User | `404` |
| `PATCH /core/users/:userId` | STAFF | any of `{ name, role, status }` | -> User | `404`, `409 LAST_SUPER_ADMIN`, `403` (staff user, or staff target role, by an admin), `422` (staff <-> merchant role) |
| `POST /core/users/:userId/reset-password` | STAFF | `{ newPassword }` | -> User | `404`, `403` (staff user by an admin) |
| `DELETE /core/users/:userId` | STAFF | - | `200` -> `{ id }` | `404`, `409 LAST_SUPER_ADMIN`, `403` (staff user by an admin) |

Staff only (merchant users get `403` at the route). `merchantId` is required for role `merchant` (an existing, ACTIVE merchant) and forbidden for `super_admin` / `admin`; it cannot be changed afterwards. Creating, updating, resetting the password of or deleting a user whose current or target role is staff needs a super admin (`403 FORBIDDEN` for an admin). The last active super admin cannot be demoted, disabled or deleted (`409 LAST_SUPER_ADMIN`, checked under the lease lock `users:super_admins`). A selected merchant (`X-Merchant-Id`) narrows list and reads to that merchant's users. Changing `status` to `DISABLED`, a role change and a password reset `$inc tokenVersion`.

### 13.4 API keys - removed

`/core/api-keys` no longer exists. A merchant has exactly one secret, issued at onboarding and regenerated by staff: `GET /core/merchants/:merchantId/credentials` and `POST /core/merchants/:merchantId/credentials/regenerate` (section 13.2).

### 13.5 Activity log - `/core/activity-logs` (ENG-A)

| Method + path | Auth | Request | Success |
|---|---|---|---|
| `GET /core/activity-logs` | STAFF | filters `action` (csv), `resourceType`, `resourceId`, `actorId`, `q` (description); sort `createdAt` | -> ActivityLog[] |
| `GET /core/activity-logs/:activityId` | STAFF | - | -> ActivityLog (`404`) |

Owners see the entries of their merchant; an unscoped admin sees everything, including entries without a merchant (gateway changes, settlements).

### 13.6 Gateways - `/core/gateways` (ENG-B)

Gateways are platform-wide (not merchant-scoped). Everybody may read; only admins change. Each Gateway resource carries `configuration` (`{ configured, status, mode, reason, webhookSecretSet }` - whether its client has credentials; never a secret). The simulator-control endpoints were removed (the simulated gateways are a test fixture, section 12.1).

| Method + path | Auth | Request | Success | Errors |
|---|---|---|---|---|
| `GET /core/gateways/options` | ALL | - (not paginated, ordered by `priority`; registered before `/:gatewayCode`) | `200` -> `[ { code, name, enabled } ]` - exactly these three keys, for gateway pickers of every role | |
| `GET /core/gateways` | STAFF | - (not paginated: `data` is the full array, ordered by `priority`) | -> Gateway[] | |
| `GET /core/gateways/:gatewayCode` | STAFF | - | -> Gateway | `404 GATEWAY_NOT_FOUND` |
| `PATCH /core/gateways/:gatewayCode` | SUPER | any of `{ name, description, enabled, priority, supportedMethods, supportedCurrencies, fees: { card, upi, netbanking, wallet }, limits: { minAmount, maxAmount } }` | -> Gateway | `404 GATEWAY_NOT_FOUND` |
| `POST /core/gateways/:gatewayCode/health-check` | SUPER | - | -> `{ gateway: Gateway, probe: { healthy, latencyMs, error } }` | `404` |
| `POST /core/gateways/:gatewayCode/circuit/reset` | SUPER | - | -> Gateway | `404` |
| `GET /core/gateways/:gatewayCode/metrics` | STAFF | `windowMinutes?` (5-1440, default 60), `method?` | -> GatewayMetrics | `404` |
| `GET /core/gateways/:gatewayCode/downtimes` | STAFF | filter `isOpen`; `from` / `to` on `startedAt`; sort `startedAt` | -> GatewayDowntime[] | `404` |
| `GET /core/gateways/:gatewayCode/transactions` | STAFF | filters `kind`, `status`, `paymentId`, `settled` (bool) | -> GatewayTransaction[] | `404` |

Validation: rates are numbers 0..1 and `pendingRate + timeoutRate <= 1`; `latencyMinMs <= latencyMaxMs` (0..60000); a fee is `{ percentBps: 0..10000, fixed: >= 0 }` or `null` (method not offered); `priority` integer >= 1; `limits.minAmount <= limits.maxAmount`. `fees` and `limits` merge per key. The manual health check runs the same probe as the job (section 12.2) and updates `health`. Every change writes an activity entry.

GatewayMetrics:

```json
{ "gatewayCode": "razorpay", "windowMinutes": 60, "method": null,
  "totals": { "attempts": 412, "success": 391, "declined": 12, "gatewayErrors": 6, "timeouts": 3, "pending": 0,
              "successRate": 0.949, "smoothedSuccessRate": 0.9479, "avgLatencyMs": 231, "maxLatencyMs": 349, "amountSuccess": 195500000 },
  "byMethod": [ { "method": "card", "attempts": 200, "success": 188, "successRate": 0.94, "avgLatencyMs": 240 } ],
  "series": [ { "bucketStart": "2026-01-31T09:00:00.000Z", "attempts": 7, "success": 7, "declined": 0, "gatewayErrors": 0, "timeouts": 0, "avgLatencyMs": 220 } ] }
```

`successRate = success / (attempts - pending)` (0 when there is no resolved attempt); `series` has one entry per metric bucket that has data, ascending.

### 13.7 Routing - `/core/routing` (ENG-B)

| Method + path | Auth | Request | Success | Errors |
|---|---|---|---|---|
| `GET /core/routing/rules` | STAFF | filters `enabled`, `strategy`, `scope` (`merchant` / `global` / `all`, default `all`); sort `priority` (default, ascending), `createdAt`, `name` | -> RoutingRule[] | |
| `POST /core/routing/rules` | STAFF | RoutingRuleInput | `201` -> RoutingRule | `422 INVALID_ROUTING_RULE` |
| `GET /core/routing/rules/:ruleId` | STAFF | - | -> RoutingRule | `404` |
| `PATCH /core/routing/rules/:ruleId` | STAFF | partial RoutingRuleInput | -> RoutingRule | `404`, `422 INVALID_ROUTING_RULE` |
| `DELETE /core/routing/rules/:ruleId` | STAFF | - | `200` -> `{ id }` | `404` |
| `POST /core/routing/simulate` | STAFF +scope | `{ amount, currency?, method, cardNetwork?, strategy?, preferredGateway?, excludeGateways? }` | `200` -> RoutingDecision (section 9.2) | |
| `GET /core/routing/strategies` | STAFF | - | `200` -> `[ { strategy, label, description } ]` (the four strategies, for form drop-downs) | |

RoutingRuleInput: `{ name (1-80), description?, enabled? (true), priority (integer 1-1000, lower = evaluated first), conditions?: { amountMin?, amountMax?, methods?: string[], currencies?: string[], cardNetworks?: string[] }, strategy, preferredGateways?: string[], forcedGateways?: string[], blockedGateways?: string[], weights?: { successRate, cost, latency, priority } }`.

- A rule created by a merchant user belongs to that merchant. An admin creates a rule for the selected merchant, or a **global** rule (`merchantId: null`) when no merchant is selected. Merchant users see their own and the global rules (`scope`), but can change only their own (`403` on a global rule).
- `422 INVALID_ROUTING_RULE` (`details.issues`): `amountMin > amountMax`; unknown gateway code; a gateway in both `forcedGateways` and `blockedGateways`; `preferredGateways` containing a blocked gateway; `weights` missing or summing to 0 for `WEIGHTED`; `cardNetworks` set while `methods` excludes `card`.
- Simulate is a dry run of `rankGateways` (`dryRun: true`): nothing is stored, no counters move. It is what the panel's "Routing Simulator" page shows (candidates with scores and reasons, rejected gateways with reasons).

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
| `POST /core/payments/:paymentId/refunds` | ALL | yes | `{ amount?, reason?, metadata?, simulate? }` | `201` -> Refund | `404`, `409 REFUND_NOT_ALLOWED`, `409 RESOURCE_LOCKED`, `422 REFUND_AMOUNT_EXCEEDS_AVAILABLE` |
| `POST /core/payments/:paymentId/sync` | ALL | | - | -> Payment | `404`, `409 INVALID_PAYMENT_STATE`, `409 RESOURCE_LOCKED` |

List filters: `status` (csv of `PaymentStatus`), `method` (csv), `gatewayCode` (csv), `currency`, `source` (`api` / `panel`), `amountMin`, `amountMax`, `orderId`, `q` (exact payment id, exact `orderId`, exact `gatewayRef`, or a case-insensitive match on `customer.email`), `from` / `to`; sort `createdAt` (default `-createdAt`), `amount`, `status`. An unscoped admin lists all merchants' payments.

PaymentDetail = Payment + `{ "attempts": PaymentAttempt[], "events": PaymentEvent[], "refunds": Refund[] }` (the panel's detail page needs one call). `POST /core/payments` is the panel's "Test Payment" page; it behaves exactly like the merchant API with `source: "panel"` and `createdBy.type: "user"`. Capture, cancel, refund and sync from the panel write activity entries.

### 13.9 Refunds (panel) - `/core/refunds` (ENG-C)

| Method + path | Auth | Request | Success |
|---|---|---|---|
| `GET /core/refunds` | ALL | filters `status` (csv), `paymentId`, `gatewayCode`, `from` / `to`; sort `createdAt`, `amount` | -> Refund[] |
| `GET /core/refunds/:refundId` | ALL | - | -> Refund + `{ "payment": Payment }` (`404`) |

Refunds are created through the payment (`POST /core/payments/:paymentId/refunds`).

### 13.10 Webhooks (panel) - `/core/webhooks` (ENG-D)

| Method + path | Auth | Request | Success | Errors |
|---|---|---|---|---|
| `GET /core/webhooks/event-types` | ALL | - | `200` -> `[ { type, description } ]` (the subscribable types) | |
| `GET /core/webhooks/endpoints` | ALL | filter `status`; sort `createdAt` | -> WebhookEndpoint[] | |
| `POST /core/webhooks/endpoints` | ALL +scope | `{ url, events: string[], description? }` | `201` -> WebhookEndpoint + `secret` | `422 WEBHOOK_ENDPOINT_LIMIT_REACHED` |
| `GET /core/webhooks/endpoints/:endpointId` | ALL | - | -> WebhookEndpoint | `404` |
| `PATCH /core/webhooks/endpoints/:endpointId` | ALL | any of `{ url, events, description, status }` | -> WebhookEndpoint | `404` |
| `DELETE /core/webhooks/endpoints/:endpointId` | ALL | - | `200` -> `{ id }` | `404` |
| `POST /core/webhooks/endpoints/:endpointId/rotate-secret` | ALL | - | `200` -> WebhookEndpoint + `secret` | `404` |
| `POST /core/webhooks/endpoints/:endpointId/test` | ALL | - | `201` -> WebhookDelivery | `404`, `409 CONFLICT` (endpoint disabled) |
| `GET /core/webhooks/deliveries` | ALL | filters `status` (csv), `endpointId`, `eventType` (csv), `eventId`, `paymentId`, `refundId`, `isReplay`; sort `createdAt` | -> WebhookDelivery[] (without `attempts` and `payload`) | |
| `GET /core/webhooks/deliveries/:deliveryId` | ALL | - | -> WebhookDelivery (with `attempts` and `payload`) | `404` |
| `POST /core/webhooks/deliveries/:deliveryId/replay` | ALL | - | `201` -> the new WebhookDelivery | `404`, `409 WEBHOOK_DELIVERY_NOT_REPLAYABLE` |
| `GET /core/webhooks/inbound-events` | STAFF | filters `gatewayCode`, `status`, `type`, `paymentId`; sort `receivedAt` (default `-receivedAt`) | -> InboundGatewayEvent[] | |

`events`: at least one entry, each a `SubscribableWebhookEventTypes` value or `"*"`. `secret` (`whsec_...`) is returned only by create and rotate-secret; other responses carry `secretLast4`. At most `config.webhooks.maxEndpointsPerMerchant` (10) endpoints per merchant. `status` is `ENABLED` or `DISABLED`. Deleting an endpoint keeps its deliveries (history); their pending jobs end as `FAILED`.

### 13.11 Ledger - `/core/ledger` (ENG-E)

Read-only. Merchant users see their own `MERCHANT_PAYABLE` accounts and the transactions that reference their merchant; an unscoped admin sees everything.

| Method + path | Auth | Request | Success |
|---|---|---|---|
| `GET /core/ledger/accounts` | ALL | filters `kind`, `currency`, `ownerType`; sort `code` (default), `balance`, `lastPostedAt` | -> LedgerAccount[] |
| `GET /core/ledger/accounts/:accountId` | ALL | - | -> LedgerAccount (`404`) |
| `GET /core/ledger/accounts/:accountId/entries` | ALL | `from` / `to` on `postedAt` | -> LedgerEntry[] (`404`) |
| `GET /core/ledger/transactions` | ALL | filters `type` (csv), `paymentId`, `refundId`, `settlementId`, `gatewayCode`, `currency`, `from` / `to` on `postedAt`; sort `postedAt` (default `-postedAt`), `totalAmount` | -> LedgerTransaction[] |
| `GET /core/ledger/transactions/:transactionId` | ALL | - | -> LedgerTransaction (`404`) |
| `GET /core/ledger/balance` | ALL +scope | `currency?` (default INR) | `200` -> MerchantBalance (section 9.4) |
| `GET /core/ledger/trial-balance` | STAFF | `currency?` (default INR) | `200` -> TrialBalance |

LedgerEntry = one line of a transaction seen from the account: `{ "transactionId": "ltx_...", "type": "PAYMENT_CAPTURE", "direction": "CREDIT", "amount": 500000, "currency": "INR", "description": "...", "paymentId": "pay_...", "refundId": null, "settlementId": null, "postedAt": "..." }`, newest first.

TrialBalance: `{ "currency": "INR", "totalDebits": 1011250, "totalCredits": 1011250, "balanced": true, "accounts": [ { "id": "acc_...", "code": "gateway_receivable:razorpay:INR", "kind": "GATEWAY_RECEIVABLE", "type": "ASSET", "normalSide": "DEBIT", "debitTotal": 500000, "creditTotal": 110000, "balance": 390000 } ] }`.

### 13.12 Settlements - `/core/settlements` (ENG-E)

| Method + path | Auth | Request | Success | Errors |
|---|---|---|---|---|
| `GET /core/settlements` | STAFF | filters `gatewayCode`, `status`, `currency`, `from` / `to`; sort `createdAt`, `netAmount` | -> Settlement[] | |
| `POST /core/settlements/generate` | SUPER | `{ gatewayCode, currency?, periodEnd? }` | `201` -> Settlement | `404 GATEWAY_NOT_FOUND`, `409 RESOURCE_LOCKED`, `422 NOTHING_TO_SETTLE` |
| `GET /core/settlements/pending` | STAFF | `currency?` | `200` -> `[ { gatewayCode, currency, paymentCount, refundCount, grossAmount, feeAmount, refundAmount, netAmount } ]` (what a generation would settle now, per gateway) | |
| `GET /core/settlements/:settlementId` | STAFF | - | -> Settlement | `404` |
| `GET /core/settlements/:settlementId/items` | STAFF | filter `kind`; sort `occurredAt` | -> SettlementItem[] | `404` |

Rules: section 12.5.

### 13.13 Reconciliation - `/core/reconciliation` (ENG-E)

| Method + path | Auth | Request | Success | Errors |
|---|---|---|---|---|
| `POST /core/reconciliation/run` | SUPER | `{ gatewayCodes?: string[], periodStart?, periodEnd?, syncFirst? (true) }` | `202` -> ReconciliationReport (`QUEUED`) | `409 RECONCILIATION_IN_PROGRESS`, `404 GATEWAY_NOT_FOUND` |
| `POST /core/reconciliation/sync` | SUPER | `{ gatewayCodes?: string[], periodStart?, periodEnd? }` (defaults: every gateway, last 24 h, max 31 days) | `200` -> `{ periodStart, periodEnd, results: [ { gatewayCode, status: SYNCED \| SKIPPED \| FAILED, payments?, refunds?, requests?, reason? } ] }` | `404 GATEWAY_NOT_FOUND`, `400` |
| `GET /core/reconciliation/reports` | STAFF | filters `status`, `gatewayCode`; sort `createdAt` | -> ReconciliationReport[] |  |
| `GET /core/reconciliation/reports/:reportId` | STAFF | - | -> ReconciliationReport | `404` |
| `GET /core/reconciliation/reports/:reportId/discrepancies` | STAFF | filters `type` (csv), `severity` (csv), `status` (csv), `gatewayCode`; sort `createdAt`, `differenceAmount` | -> Discrepancy[] | `404` |
| `GET /core/reconciliation/discrepancies` | STAFF | same filters + `reportId`, `paymentId` | -> Discrepancy[] | |
| `PATCH /core/reconciliation/discrepancies/:discrepancyId` | SUPER | `{ status, resolutionNote? }` - `status` is `RESOLVED`, `IGNORED` or `OPEN` | -> Discrepancy | `404` |
| `POST /core/reconciliation/inject-discrepancy` | SUPER, not in production | `{ type, paymentId?, delta? }` | `201` -> GatewayTransaction | `404` (payment has no gateway transaction; route absent in production), `422 UNPROCESSABLE` |

`periodStart < periodEnd`, period at most 31 days. `paymentId` is required for every injection type except `MISSING_INTERNAL`; the payment must be captured. The panel polls `GET .../reports/:reportId` while `status` is `QUEUED` or `RUNNING`. Rules: section 12.6.

### 13.14 Dashboard - `/core/dashboard` (ENG-E)

All endpoints are merchant-scoped (an unscoped admin gets platform-wide numbers) and accept `from` / `to` (default: the last 24 hours) and `currency` (default INR). Amounts are minor units.

| Method + path | Auth | Request | Success |
|---|---|---|---|
| `GET /core/dashboard/overview` | ALL | - | DashboardOverview |
| `GET /core/dashboard/timeseries` | ALL | `interval` = `hour` (default) or `day` | `[ { bucketStart, payments, captured, failed, capturedAmount, refundedAmount, successRate } ]`, ascending, empty buckets included |
| `GET /core/dashboard/gateways` | ALL | - | `[ { gatewayCode, name, healthStatus, circuitState, payments, captured, failed, successRate, capturedAmount, avgLatencyMs, fallbackWins } ]` |
| `GET /core/dashboard/methods` | ALL | - | `[ { method, payments, captured, successRate, capturedAmount } ]` |
| `GET /core/dashboard/failures` | ALL | - | `[ { code, count, share } ]` - failed payments by `failure.code`, most frequent first |
| `GET /core/dashboard/system` | STAFF | - | `{ jobs: queue.stats(), webhooks: { pending, retrying, failedLast24h }, openDiscrepancies, gatewaysDown: string[] }` |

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
| `POST /api/v1/payments` | yes | CreatePaymentInput | `201` -> Payment (Razorpay: `PENDING` with `nextAction`) | `422 AMOUNT_OUT_OF_RANGE`, `409 IDEMPOTENCY_IN_PROGRESS`, `422 IDEMPOTENCY_KEY_REUSED`, `503 GATEWAY_NOT_CONFIGURED` |
| `GET /api/v1/payments` |  | filters `status` (csv), `method`, `orderId`, `from` / `to`; sort `createdAt`, `amount` | -> Payment[] |  |
| `GET /api/v1/payments/:paymentId` |  | - | -> Payment | `404` |
| `POST /api/v1/payments/:paymentId/capture` | yes | `{ amount? }` | `200` -> Payment | `404`, `409 INVALID_PAYMENT_STATE` (also `details.reason: AUTHORIZATION_RELEASED`: the payment is now `CANCELLED`), `409 RESOURCE_LOCKED`, `422 CAPTURE_AMOUNT_INVALID`, `502 GATEWAY_ERROR` |
| `POST /api/v1/payments/:paymentId/cancel` | yes | `{ reason? }` | `200` -> Payment | `404`, `409 INVALID_PAYMENT_STATE`, `409 RESOURCE_LOCKED`, `502 GATEWAY_ERROR` |
| `POST /api/v1/payments/:paymentId/refunds` | yes | `{ amount?, reason?, metadata?, simulate? }` | `201` -> Refund | `404`, `409 REFUND_NOT_ALLOWED`, `409 RESOURCE_LOCKED`, `422 REFUND_AMOUNT_EXCEEDS_AVAILABLE` |
| `GET /api/v1/payments/:paymentId/refunds` | | - (not paginated) | -> Refund[] | `404` |
| `GET /api/v1/refunds` | | filters `status` (csv), `paymentId`, `from` / `to` | -> Refund[] | |
| `GET /api/v1/refunds/:refundId` | | - | -> Refund | `404` |

CreatePaymentInput:

```json
{ "amount": 500000, "currency": "INR", "method": "card",
  "methodDetails": { "cardNetwork": "visa", "cardLast4": "4242" },
  "captureMode": "auto", "orderId": "order-1001",
  "customer": { "name": "Asha Rao", "email": "asha@example.com", "phone": "+919800000000" },
  "description": "Order #1001", "metadata": { "cartId": "c_77" },
  "routing": { "strategy": "LOWEST_COST", "preferredGateway": "razorpay" },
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
| `routing` | optional overrides: `strategy` (`RoutingStrategy`), `preferredGateway`, `excludeGateways` (codes of registered gateways, max 20) |
| `returnUrl` | optional `http(s)` URL, max 2048: where the hosted checkout page sends the customer afterwards (`?payflow_payment_id=...&status=...`) |
| `simulate` | optional `SimulateHint` (section 9.1), understood only by the test suite's fixture gateways; stored only when `config.simulator.allowHints` (default: under test). Real acquirers ignore it. |

The response is `201` for every outcome, including a failed payment (section 8.2). With Razorpay: `status: "PENDING"`, `gatewayCode: "razorpay"`, `gatewayRef: "order_..."`, `nextAction: { "type": "redirect", "url": "<PUBLIC_BASE_URL>/checkout/pay_...?token=...", "expiresAt": "..." }` - send the customer to `url`. With several acquirers a payment that fell back shows `attemptCount: 2` and the gateway that won.

### 13.16 Inbound callbacks and dev sink - `/webhooks` (ENG-D)

| Method + path | Auth | Request | Success | Errors |
|---|---|---|---|---|
| `POST /webhooks/razorpay` | `X-Razorpay-Signature` (hex HMAC-SHA256 of the raw body, `RAZORPAY_WEBHOOK_SECRET`), `X-Razorpay-Event-Id` (dedupe) | Razorpay's webhook body | `200` -> `{ status, inboundEventId }` | `401 WEBHOOK_SIGNATURE_INVALID` (also when no webhook secret is configured), `400 VALIDATION_ERROR` |
| `POST /webhooks/gateways/:gatewayCode` | the signature header the client declares (Razorpay: as above; default `X-Gateway-Signature`) | the gateway's native JSON body (`req.rawBody` is verified) | `200` -> `{ status, inboundEventId }` - `status` is `PROCESSED`, `DUPLICATE` or `IGNORED` | `404 GATEWAY_NOT_FOUND`, `401 WEBHOOK_SIGNATURE_INVALID`, `400 VALIDATION_ERROR` |
| `POST /webhooks/sink/:behavior` | none (absent in production) | any JSON | per behaviour (section 12.4) -> `{ received: true, eventId, attempt }` | `404 ROUTE_NOT_FOUND` for an unknown behaviour |

### 13.17 Health and documentation (FOUNDATION, implemented)

| Method + path | Response |
|---|---|
| `GET /health`, `GET /health/status` | `200` `{ timestamp, status: "healthy", service, version, environment, uptimeSec, checks: { database: { connected, latencyMs }, jobs: { enabled, workerRunning }, gateways: { registered: string[], configured: string[], <code>: { configured, status, mode, reason, webhookSecretSet } }, disk: { totalGB, usedGB, availableGB, usagePercent, threshold } } }`; `503 SERVICE_UNAVAILABLE` with the same object in `error.details` when the database is unreachable or the disk is full |
| `GET /health/live` | `200` `{ status: "alive", timestamp, uptimeSec }` (touches nothing) |
| `GET /health/ready` | `200` `{ status: "ready", checks: { database } }` or `503` |
| `GET /docs` | Swagger UI |
| `GET /docs/openapi.json` | the merged OpenAPI 3.0 document |

### 13.18 Hosted checkout - `/checkout` (customer browser)

HTML pages (EJS, `payflow_api/views/checkout`), not the JSON envelope; errors are HTML pages with the status below. Every request carries the payment's token (`?token=` or the form field `token`): `<expiresAtSec>.<hex HMAC-SHA256(CHECKOUT_TOKEN_SECRET, "<paymentId>.<expiresAtSec>")>`, valid `CHECKOUT_TOKEN_TTL_SEC` (900 s). The redirect to the result page carries a RESULT token instead (signed over `"<paymentId>.<expiresAtSec>.result"`): it opens `GET /checkout/:paymentId/result` only, never the pay page, a completion or a cancellation, so no answer of these routes renews a payment link. Content-Security-Policy per response: `default-src 'none'`, scripts by nonce + `https://checkout.razorpay.com`, frames `https://api.razorpay.com https://checkout.razorpay.com`, connect / img limited to Razorpay hosts, `form-action 'self'` + the payment's `returnUrl` origin, `frame-ancestors 'none'`.

| Method + path | Does | Answers |
|---|---|---|
| `GET /checkout/:paymentId?token=` | `PENDING` Razorpay payment: loads Razorpay Checkout (public key id, order id, amount, merchant name, `retry: { enabled: false }`); any other status: the result page | `200`; `404` unknown / malformed id; `401 CHECKOUT_TOKEN_INVALID` (missing, wrong, other payment's, expired); `503 GATEWAY_NOT_CONFIGURED` |
| `POST /checkout/:paymentId/complete` | success fields `razorpay_payment_id`, `razorpay_order_id`, `razorpay_signature`: checks the signature (constant time), the order, then reads the payment back from Razorpay (`GET /payments/:id`: order, amount, currency, status `authorized` / `captured` must match), applies `payment.authorized` (or `captured`) through `paymentService.applyGatewayEvent`, then captures for `captureMode: auto`. `status=failed`: asks Razorpay (`syncPayment`), which fails the payment. Idempotent (a replay or an earlier webhook changes nothing) | `303` to `returnUrl?payflow_payment_id=...&status=...` or to `/checkout/:id/result?token=`; `400 CHECKOUT_SIGNATURE_INVALID` / `CHECKOUT_MISMATCH` (nothing changes); `401`; `404`; `202` when Razorpay cannot be read back or the payment is busy (lock held by a webhook / capture: the webhook / poll job finishes it). An authentic token that has EXPIRED is accepted on the success path only, once the Razorpay signature checks out (the signature and the read-back prove the payment); `status=failed` with an expired token -> `401` |
| `POST /checkout/:paymentId/cancel` | asks Razorpay first (a payment that went through is completed); otherwise `cancelPayment` -> `CANCELLED` | `303` as above; `202` when Razorpay cannot be asked or the payment is busy; `401`; `404` |
| `GET /checkout/:paymentId/result?token=` | the status page (a result token or the payment link) | `200`; `401`; `404` |

---

## 14. Resource shapes

What `data` contains. Every resource is the stored document (section 7.3) with `_id` exposed as `id`, minus `select: false` fields - so the field lists of section 7.3 are authoritative; the examples show typical values. `createdAt` / `updatedAt` are present wherever the model has them.

**Payment**

```json
{ "id": "pay_8fK2mQ0vXc1LrT5yB9nHaZ", "merchantId": "mer_demo000000000000000001", "orderId": "order-1001",
  "amount": 500000, "currency": "INR",
  "amountAuthorized": 500000, "amountCaptured": 500000, "amountRefunded": 100000, "amountRefundPending": 0,
  "status": "PARTIALLY_REFUNDED", "method": "card",
  "methodDetails": { "cardNetwork": "visa", "cardLast4": "4242", "upiVpa": null, "bankCode": null, "walletProvider": null },
  "captureMode": "auto",
  "customer": { "name": "Asha Rao", "email": "asha@example.com", "phone": "+919800000000" },
  "description": "Order #1001", "metadata": { "cartId": "c_77" },
  "gatewayCode": "razorpay", "gatewayRef": "order_Mk3a9QzT2pL0xB", "nextAction": null, "returnUrl": null,
  "routing": { "strategy": "SUCCESS_RATE", "source": "PLATFORM_DEFAULT", "ruleId": null, "ruleName": null, "selected": "razorpay",
               "candidates": [ { "gatewayCode": "razorpay", "rank": 1, "score": 0.9, "successRate": 0.9, "estimatedFee": 11800, "healthStatus": "UP" } ],
               "rejected": [], "decidedAt": "2026-01-31T09:30:00.000Z" },
  "attemptCount": 1,
  "fees": { "gatewayFee": 10000, "platformFee": 1250, "totalFee": 11250 },
  "failure": null,
  "idempotencyKey": "order-1001-try-1", "source": "api", "createdBy": { "type": "api_key", "id": "key_..." },
  "simulate": null,
  "authorizedAt": "2026-01-31T09:30:00.412Z", "capturedAt": "2026-01-31T09:30:00.412Z", "failedAt": null, "cancelledAt": null, "refundedAt": null,
  "version": 3, "createdAt": "2026-01-31T09:30:00.101Z", "updatedAt": "2026-01-31T10:02:11.000Z" }
```

A failed payment: `"status": "FAILED"`, `"failure": { "code": "CARD_DECLINED", "message": "The card was declined", "gatewayCode": "razorpay", "retryable": false }`, `failedAt` set. `failure.code` is a `PaymentFailureCode`.

**PaymentAttempt**: `{ "id": "att_...", "paymentId", "merchantId", "gatewayCode": "razorpay", "sequence": 1, "isFallback": false, "routingRank": 1, "routingScore": 0.9412, "status": "SUCCESS", "amount": 500000, "currency": "INR", "method": "card", "capture": true, "gatewayRef": "order_...", "error": null, "latencyMs": 231, "resolution": null, "resolvedAt": null, "rawResponse": { }, "startedAt", "completedAt", "createdAt", "updatedAt" }`. `status` is an `AttemptStatus`; `error` = `{ code, message, retryable }`; `resolution` (`AttemptResolution`) is set for attempts that timed out and were resolved later.

**PaymentEvent** (the timeline): `{ "id": "pev_...", "paymentId", "merchantId", "type": "PAYMENT_CAPTURED", "fromStatus": "CREATED", "toStatus": "CAPTURED", "gatewayCode": "razorpay", "attemptId": "att_...", "refundId": null, "message": "Payment captured on razorpay", "data": { }, "actor": { "type": "api_key", "id": "key_..." }, "createdAt" }`. `type` is one of `PaymentEventTypes`.

**Refund**: `{ "id": "ref_...", "paymentId", "merchantId", "gatewayCode", "gatewayRef", "gatewayRefundRef": "rfnd_...", "amount": 100000, "currency": "INR", "status": "PROCESSED", "reason": "Customer returned the item", "metadata": { }, "failure": null, "idempotencyKey": null, "createdBy": { "type": "user", "id": "usr_..." }, "simulate": null, "processedAt", "failedAt": null, "version": 1, "createdAt", "updatedAt" }`. `failure` = `{ code, message, retryable }`.

**Merchant**: `{ "id": "mer_...", "name": "Demo Store", "slug": "demo-store", "legalName": null, "website": null, "businessType": null, "contactEmail": "owner@demo.payflow.local", "status": "ACTIVE", "createdAt", "updatedAt" }` - detail and create responses add `"settings": MerchantSettings`.

**MerchantSettings**: `{ "id": "mset_...", "merchantId", "defaultCurrency": "INR", "captureMode": "auto", "routing": { "defaultStrategy": "SUCCESS_RATE", "weights": { "successRate": 50, "cost": 30, "latency": 10, "priority": 10 }, "enabledGateways": [], "fallbackEnabled": true, "maxAttempts": 3 }, "pricing": { "platformFeeBps": 25, "platformFeeFixed": 0 }, "limits": { "minAmount": 100, "maxAmount": 50000000 }, "updatedBy": "usr_...", "createdAt", "updatedAt" }`.

**User**: `{ "id": "usr_...", "email", "name", "role": "developer", "merchantId": "mer_...", "status": "ACTIVE", "tokenVersion": 0, "lastLoginAt": null, "createdBy": "usr_...", "createdAt", "updatedAt" }` (never `passwordHash`).

**MerchantCredentials** (`GET .../credentials`): `{ "mid": "mer_demo000000000000000001", "prefix": "pf_sk_DemoKe", "last4": "0001", "createdAt", "lastUsedAt" }`. The regenerate response is `{ mid, secret, prefix, last4, createdAt }`; the create-merchant response carries `credentials: { mid, secret, prefix, last4 }`. The ApiKey document itself is not returned by any endpoint (never `keyHash`).

**ActivityLog**: `{ "id": "act_...", "merchantId", "actor": { "type": "user", "id": "usr_...", "email": "ow***@demo.payflow.local", "role": "owner" }, "action": "merchant.credentials_regenerated", "resourceType": "Merchant", "resourceId": "mer_...", "description": "Merchant secret of \"Demo Store\" regenerated", "changes": { "before": null, "after": { } }, "metadata": { }, "requestId": "...", "ip": "127.0.0.1", "userAgent": "...", "createdAt" }`.

**Gateway**: `{ "id": "gw_...", "code": "razorpay", "name": "Razorpay", "description": "...", "enabled": true, "priority": 1, "supportedMethods": ["card","upi","netbanking","wallet"], "supportedCurrencies": ["INR"], "fees": { "card": { "percentBps": 236, "fixed": 0 }, "upi": { "percentBps": 236, "fixed": 0 }, "netbanking": { "percentBps": 236, "fixed": 0 }, "wallet": { "percentBps": 236, "fixed": 0 } }, "limits": { "minAmount": 100, "maxAmount": 50000000 }, "configuration": { "configured": false, "status": "not configured", "mode": "test", "reason": "RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET are not set", "webhookSecretSet": false }, "health": { "status": "UP", "lastCheckedAt": null, "lastUpAt": null, "lastDownAt": null, "consecutiveFailures": 0, "consecutiveSuccesses": 0, "lastLatencyMs": null, "lastError": null }, "circuit": { "state": "CLOSED", "consecutiveFailures": 0, "openedAt": null, "nextProbeAt": null, "lastTransitionAt": null, "reason": null }, "createdAt", "updatedAt" }`. A method the gateway does not offer has `fees.<method>: null`.

**GatewayDowntime**: `{ "id": "gwd_...", "gatewayCode", "isOpen": false, "startedAt", "endedAt", "durationMs": 45210, "detectedBy": "CIRCUIT_BREAKER", "reason": "5 consecutive failures", "lastError": "GATEWAY_UNAVAILABLE", "failureCount": 9, "createdAt", "updatedAt" }`.

**GatewayTransaction** (the gateway's side; admin only): `{ "id": "gtx_...", "gatewayCode": "razorpay", "kind": "PAYMENT", "gatewayRef": "order_...", "gatewayRefundRef": null, "gatewayPaymentRef": "pay_...", "paymentId", "attemptId", "refundId": null, "merchantId", "method", "currency", "amount", "amountCaptured", "amountRefunded", "fee", "tax", "status": "CAPTURED", "gatewayStatus": "captured", "source": "WEBHOOK", "lastSyncedAt", "demo": false, "errorCode": null, "pendingOutcome": null, "pendingResolveAt": null, "captureOnResolve": false, "authorizedAt", "capturedAt", "voidedAt": null, "processedAt": null, "failedAt": null, "settlementId": null, "settledAt": null, "anomaly": null, "createdAt", "updatedAt" }`.

**RoutingRule**: `{ "id": "rule_...", "merchantId": "mer_..." , "name": "UPI to the cheapest gateway", "description": null, "enabled": true, "priority": 10, "conditions": { "amountMin": null, "amountMax": null, "methods": ["upi"], "currencies": [], "cardNetworks": [] }, "strategy": "LOWEST_COST", "preferredGateways": [], "forcedGateways": [], "blockedGateways": [], "weights": null, "matchCount": 42, "lastMatchedAt": "...", "createdBy": "usr_...", "createdAt", "updatedAt" }`. `merchantId: null` = global rule.

**WebhookEndpoint**: `{ "id": "whe_...", "merchantId", "url": "https://merchant.example/webhooks/payflow", "description": null, "events": ["payment.captured","refund.processed"], "status": "ENABLED", "secretLast4": "x9Kd", "previousSecretExpiresAt": null, "lastDeliveryAt": null, "lastSuccessAt": null, "lastFailureAt": null, "consecutiveFailures": 0, "createdBy": "usr_...", "createdAt", "updatedAt" }` (never `secret` / `previousSecret`).

**WebhookDelivery**: `{ "id": "whd_...", "merchantId", "endpointId", "url", "eventId": "evt_...", "eventType": "payment.captured", "payload": { "id": "evt_...", "type": "payment.captured", "apiVersion": "2026-01", "createdAt": "...", "merchantId": "mer_...", "data": { "payment": { } } }, "paymentId": "pay_...", "refundId": null, "status": "RETRYING", "attemptCount": 2, "maxAttempts": 6, "nextAttemptAt": "...", "lastAttemptAt": "...", "deliveredAt": null, "lastStatusCode": 500, "lastError": "HTTP 500", "attempts": [ { "attempt": 1, "startedAt": "...", "durationMs": 87, "statusCode": 500, "success": false, "error": "HTTP 500", "responseBody": "..." } ], "isReplay": false, "replayOf": null, "jobId": "job_...", "createdAt", "updatedAt" }`.

**InboundGatewayEvent**: `{ "id": "ige_...", "gatewayCode", "eventId", "type": "payment.captured", "gatewayRef", "gatewayRefundRef": null, "paymentId", "refundId": null, "merchantId", "status": "PROCESSED", "error": null, "payload": { }, "receivedCount": 1, "receivedAt", "processedAt", "createdAt", "updatedAt" }`.

**LedgerAccount**: `{ "id": "acc_...", "code": "merchant_payable:mer_demo000000000000000001:INR", "kind": "MERCHANT_PAYABLE", "name": "Payable to Demo Store (INR)", "type": "LIABILITY", "normalSide": "CREDIT", "ownerType": "MERCHANT", "ownerId": "mer_demo000000000000000001", "currency": "INR", "debitTotal": 111250, "creditTotal": 500000, "balance": 388750, "entryCount": 3, "lastPostedAt": "...", "createdAt", "updatedAt" }`. `ownerId` is the merchant id, the gateway code, or `null` for platform accounts.

**LedgerTransaction**: `{ "id": "ltx_...", "type": "PAYMENT_FEE", "idempotencyKey": "payment_fee:pay_...", "currency": "INR", "lines": [ { "accountId": "acc_...", "accountCode": "merchant_payable:mer_...:INR", "direction": "DEBIT", "amount": 11250 }, { "accountId": "acc_...", "accountCode": "gateway_receivable:razorpay:INR", "direction": "CREDIT", "amount": 10000 }, { "accountId": "acc_...", "accountCode": "platform_revenue:INR", "direction": "CREDIT", "amount": 1250 } ], "totalAmount": 11250, "description": "Fees for payment pay_...", "merchantId", "gatewayCode", "paymentId", "refundId": null, "settlementId": null, "metadata": { }, "postedAt", "createdAt" }`.

**Settlement**: `{ "id": "stl_...", "gatewayCode": "razorpay", "currency": "INR", "reference": "STL-RAZORPAY-20260131-4821", "periodStart", "periodEnd", "status": "POSTED", "grossAmount": 500000, "feeAmount": 10000, "refundAmount": 100000, "netAmount": 390000, "absorbedFeeAmount": 0, "paymentCount": 1, "refundCount": 1, "ledgerTransactionId": "ltx_...", "createdBy": "usr_...", "postedAt", "createdAt", "updatedAt" }`.

**SettlementItem**: `{ "id": "sti_...", "settlementId", "gatewayCode", "kind": "PAYMENT", "gatewayTransactionId": "gtx_...", "gatewayRef", "gatewayRefundRef": null, "paymentId", "refundId": null, "merchantId", "currency", "amount": 500000, "fee": 10000, "net": 490000, "occurredAt", "createdAt" }`.

**ReconciliationReport**: `{ "id": "rec_...", "gatewayCodes": ["razorpay"], "periodStart", "periodEnd", "status": "COMPLETED", "summary": { }, "error": null, "triggeredBy": "usr_...", "jobId": "job_...", "startedAt", "completedAt", "createdAt", "updatedAt" }` - `summary`: section 7.4.

**Discrepancy** (`ReconciliationDiscrepancy`): `{ "id": "dsc_...", "reportId", "gatewayCode", "type": "AMOUNT_MISMATCH", "severity": "HIGH", "status": "OPEN", "entityType": "PAYMENT", "paymentId", "refundId": null, "merchantId", "gatewayTransactionId": "gtx_...", "gatewayRef", "gatewayRefundRef": null, "internal": { "amount": 500000, "status": "CAPTURED", "fee": 10000 }, "gateway": { "amount": 499900, "status": "CAPTURED", "fee": 10000 }, "differenceAmount": -100, "description": "Gateway captured 4999.00 but PayFlow recorded 5000.00", "resolutionNote": null, "resolvedBy": null, "resolvedAt": null, "createdAt", "updatedAt" }`.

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
- No network, no real timers for business waiting: the job worker is off (`queue.runUntilIdle()` runs jobs on demand), webhook targets are local `http.createServer` instances on port 0 created by the test. **Razorpay is never called**: the Razorpay keys are forced empty under test, and Razorpay tests use the real client on the in-memory Razorpay mock (`tests/fixtures/razorpayMock`, `registerRazorpayMock()`), which replaces only `fetch`.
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
| `createMerchant(overrides)` | `{ ...merchant, settings }`; `overrides.settings` = partial settings |
| `createUser({ merchantId, role, password, ... })`, `createAdmin()` | returned object has `_id`, `role`, `merchantId`, `tokenVersion` and the plain `password` |
| `createApiKey(merchantId, overrides)` | `{ apiKey, secret }` - inserts a merchant secret directly (one `ACTIVE` key per merchant) |
| `createGateways(overridesByCode)` | inserts the three fixture gateway rows (raw `$set` overrides: `{ sim_alpha: { enabled: false }, sim_charlie: { 'simulator.forcedDown': true } }`); not the Razorpay row |
| `createRazorpayGateway(set?)` | inserts the production `razorpay` row (as at boot) |
| `createGatewayCredentials(merchantId, overrides?)` -> `{ keyId, keySecret, webhookSecret }` | stores ACTIVE Razorpay credentials through the service with `verify: false` (no gateway call); defaults to the Razorpay mock's account |
| `registerSimulatedGateways(codes?)`, `setSimulatorSettings`, `resetSimulatorSettings`, `SIM_CALLBACK_JOB` | `tests/fixtures/simulatedGateway` - the fixture gateways and their callback job |
| `registerRazorpayMock(clientOptions?, mockOptions?)` -> `{ mock, client }` | `tests/fixtures/razorpayMock` - a real `RazorpayClient` on the mock (`mock.customerPays(orderId)`, `mock.webhook(event, entities)`, `mock.failNext(match, 'timeout' \| 'network' \| { status, body }, { applyFirst })`, `mock.nextRefunds('pending')`, `mock.callsTo(method, path)`; every recorded call carries the `keyId` of its Basic auth; `createRazorpayMock({ accounts: [{ keyId, keySecret }, ...] })` accepts several accounts, any other key pair gets `401`) |
| `createMerchantWithTeam(overrides)` | `{ merchant, owner, developer, analyst, apiKey, apiKeySecret }` |
| `createPayment(merchantId, overrides)` | inserts a payment document directly (default `CAPTURED`, 500000 INR, card, `sim_bravo`) - no gateway row, no ledger posting |
| `api()` | unauthenticated supertest agent of the app |
| `asUser(user, { merchantId })` | client with the user's access token; `merchantId` sets `X-Merchant-Id` (admin selecting a merchant) |
| `asMerchant(merchantId, secret, { headers }?)` | merchant API client: `X-Merchant-Id` + `X-Merchant-Secret` |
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
- Send `Authorization: Bearer <accessToken>` on every call. On `401` with `error.code` `TOKEN_EXPIRED` or `INVALID_TOKEN`: call `POST /core/auth/refresh` once with the refresh token, retry the request, and sign the user out if the refresh fails. `403 USER_DISABLED` / `MERCHANT_SUSPENDED`: sign out and show the message.
- An admin picks a merchant in a selector (from `GET /core/merchants`); the panel then sends `X-Merchant-Id: <id>` on every request. No selection = all merchants (lists show a merchant column; actions that need a merchant answer `400 MERCHANT_REQUIRED` - ask the admin to pick one). Other roles never send the header.
- Build the menu and route guards from `permissions` (`parentLabel`, `childLabel`, `canView`, `canWrite`; section 10). Hide write actions when `canWrite` is false; the API refuses them anyway.
- Read `status` first, then `data`; show `message` in toasts; show `error.details.issues[]` next to form fields (`path` is the field name, dotted for nested fields); quote `X-Request-Id` in error dialogs.
- Lists: `page`, `limit`, `sort`, filters as query parameters; the `pagination` block drives the paginator. Multi-select filters are comma separated.
- Money arrives in minor units: display `amount / 100` with the currency, send integers back. Never do arithmetic on formatted values.
- Send an `Idempotency-Key` (a UUID generated when the form opens, reused on retry) with create payment, capture, cancel and refund.
- Secrets (the merchant secret, or a webhook endpoint's `secret`) are shown once, right after creation or regeneration / rotation: offer copy-to-clipboard and say that it cannot be shown again.
- Status colours: never red anywhere in the panel. Use the blue / navy / green palette of the design system with icons and labels to tell states apart (a failed state is dark navy with an icon and a clear label, a positive state green).
- Live pages (payment detail while `PENDING`, reconciliation report while `QUEUED` / `RUNNING`, gateway health, dashboard): poll every 5-10 seconds; there is no websocket.
- The dev-only tools (discrepancy injection, the webhook sink URLs `http://localhost:4000/webhooks/sink/<ok, fail, slow or flaky>`, the seeded demo history) make the demo scenarios reproducible: a Razorpay outage with an open circuit, a webhook that is retried, a reconciliation report with findings. The gateway simulator controls and the `simulate` hint no longer exist for the panel (the simulated gateways are a test fixture); a Razorpay test payment needs the owner's test keys and a browser (`nextAction.url`). Show each gateway's `configuration.status` ("not configured" without keys) and `POST /core/reconciliation/sync`.

---

## 18. Decisions that differ from the first draft

For anybody who read the earlier TypeScript-era contract: that document and the `backend/` folder are gone. The product rules (state machine, routing, simulator, ledger, webhooks, reconciliation) are the same; structure, names and casing changed.

| Topic | Now |
|---|---|
| Language / structure | CommonJS JavaScript in `payflow_api/src/{core,database,middleware,modules,schema,shared,types,docs}`; module = `route.js` + `controller.js` + `service.js` |
| Mounts | one router per prefix, mounted in `app.js`: `/api/v1/payments`, `/api/v1/refunds`, `/core/<module>`, `/webhooks`; extra router files `apiRoute.js` (payment, refund) and `inboundRoute.js` (webhook) |
| Envelope | `{ status, message, data, error: { code, type, details }, pagination }` - `status` is a boolean, pagination is `{ currentPage, limit, totalPages, totalItems }` |
| Service results | `{ success, statusCode, message, data }` objects; `unwrap()` between modules |
| Errors | `ApiError.x(message, code, details)`; codes in `src/types/errorCodes.js` |
| Casing | statuses, strategies, outcomes UPPER_SNAKE (`CAPTURED`, `SUCCESS_RATE`); roles, methods, gateway codes, capture mode lowercase |
| Payment statuses | no `VOIDED`: a voided authorization is `CANCELLED` |
| Field names | `gatewayRef` / `gatewayRefundRef` (the gateway's ids); `preferredGateways` / `forcedGateways` / `blockedGateways` on rules; `MerchantSettings` is its own collection; `SettlementItem` and `ReconciliationDiscrepancy` have their own collections |
| Events | no event bus: `webhookService.dispatchEvent(input, { session })` inside the state-change transaction |
| Gateway client | `voidPayment` (not `void`), `fetchRefundStatus` added, results built with `buildGatewayResult` |
| Jobs | each module has `jobs.js` (`registerJobs`, `scheduleRecurringJobs`); names in `src/types/jobNames.js` |
| Circular requires | `Object.assign(module.exports, {...})` + require the whole service object |
| Permissions | login / me return a `permissions` array (`parentLabel`, `childLabel`, `canView`, `canWrite`) |
| Tooling | ESLint 8 (legacy config) + Prettier, Jest 30, `uuid` pinned to v11 (v12+ is ESM-only), Express 5, Mongoose 9, Joi 18, EJS 3 (hosted checkout views) |
| Acquirers (Dec 2026) | One real acquirer, Razorpay in test mode (`razorpay`); hosted checkout page; Razorpay webhooks at `/webhooks/razorpay`; `gateway_transactions` written from Razorpay + a sync job; simulators moved to `tests/fixtures/simulatedGateway`, their codes and panel controls removed; gateway codes validated against registered clients; `503 GATEWAY_NOT_CONFIGURED` without keys. Onboarding: docs/ACQUIRERS.md |
