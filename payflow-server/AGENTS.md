# AGENTS.md - payflow-server

PayFlow's API: payment orchestration and smart routing. It ships ONE real acquirer - Razorpay in
TEST mode (`src/modules/payment/gateways/razorpay/`) - and the owner onboards others
(`../docs/ACQUIRERS.md`). Node.js 22+,
**CommonJS**, Express 5, Mongoose 9, MongoDB replica set (transactions are required). There is
no TypeScript in this project. `../docs/CONTRACT.md` is the source of truth for endpoints,
models, statuses, jobs and ledger accounts: read the relevant section before changing behaviour,
and update it when a shape changes.

```bash
npm run start:dev      # nodemon on :4000 (needs MongoDB, see ../README.md)
npm run lint           # must stay clean
npm test               # Jest + Supertest, real MongoDB, one throwaway database per test file
npm run seed -- --reset   # drop + reseed the "payflow" dev database (stop the server first);
                          # demo history through the real Razorpay client on the Razorpay mock
```

## Razorpay and secrets

- Payments use EACH MERCHANT'S OWN keys: its acquirer entry (`PUT /core/merchants/:id/acquirers`,
  stored sealed in `merchant_gateway_credentials`). Every merchant-scoped call goes through
  `resolveMerchantClient` (`src/modules/payment/gateways/merchantClients.js`, the only place that
  decrypts them; cached 60 s, dropped on acquirer changes) via `callGateway(..., { merchantId })` or
  `callForPayment`. Never call `GatewayFactory.getClient(code)` for a merchant's payment, and never
  fall back to another merchant's keys or platform keys: no usable credentials = no call
  (`GATEWAY_UNAVAILABLE`, the payment is not decided). `../docs/CONTRACT.md` 8.7.
- `.env` `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` are OPTIONAL platform
  keys, never used for payments: the seed puts them in the demo merchant's entry (else the mock's
  keys), the health probe
  use them. Never print, log, commit or copy their values or a merchant's secrets; `.env.example`
  keeps them empty. Live keys (`rzp_live_`) are refused unless `RAZORPAY_ALLOW_LIVE`;
  `RAZORPAY_MODE=test`.
- The merchant secret is stored as a hash and a sealed copy (`shared/utils/merchantSecretBox.js`). Only
  `POST /core/merchants/:id/credentials/reveal` returns it, and every view is logged. There is no regeneration.
- A merchant without a usable Razorpay entry: routing rejects it (`NO_MERCHANT_ACQUIRER`), the
  checkout page answers `503 GATEWAY_NOT_CONFIGURED`, a refund `503 GATEWAY_UNAVAILABLE`.
- A Razorpay payment is created `PENDING` with `nextAction.url` (hosted checkout page,
  `src/modules/checkout`, views in `views/checkout/`). It is finished by the page's signed
  completion or by the status job polling Razorpay with the merchant?s keys.
- `gateway_transactions` is the acquirer's own record: write it only from the acquirer's answers via
  `src/database/dbo/gatewayTransactionDBO.js` (never PayFlow's guesses).
- No automated test may call Razorpay: tests use `tests/fixtures/razorpayMock` (`registerRazorpayMock()`).

## Code style (ESLint + Prettier enforce it)

- Tabs, single quotes, semicolons, `require` / `module.exports` only.
- Imports ordered builtin -> external -> internal, with a blank line between groups.
- App logging goes through `src/shared/loggers` (Winston, daily rotate). No `console.log` in `src/`.
- Read configuration only from `src/config.js`; never read `process.env` elsewhere. New settings
  go into `config.js` and `.env.example` together.

## Where things go

| What | Where |
|---|---|
| A feature | `src/modules/<name>/route.js`, `controller.js`, `service.js`, `<name>.test.js` (+ helper files) |
| Request validation | `src/schema/<name>.js`: `validateX(payload) -> { success, message, data }` via `runValidation` |
| Mongoose model | `src/database/models/<name>.js` (camelCase file, one model per file), exported from `models/index.js` |
| Reusable queries | `src/database/dbo/<name>DBO.js` |
| Status / type constants | `src/types/*.js` (frozen string objects; models store plain strings, no Mongoose enums) |
| Cross-cutting middleware | `src/middleware/` |
| Utilities | `src/shared/utils/` (money, ids, crypto/HMAC, pagination, maskSensitiveData) |
| Locks / jobs | `src/shared/lock/` (lease locks), `src/shared/queue/` (job queue; handlers in `modules/<name>/jobs.js`, registered in `RegisterJobs.js`) |
| A new acquirer | `src/modules/payment/gateways/<code>/index.js` extending `IGatewayClient`, registered in `RegisterGateways.js`, row in `DEFAULT_GATEWAYS` - follow `../docs/ACQUIRERS.md` |
| A credentials-only acquirer (no code) | created at runtime with `POST /core/gateways` (row `credentialsOnly: true`, generic `gateways/credentialsOnly/` client, registered per process by `modules/gateway/credentialsOnly.js` at boot): it stores credential fields and merchants' values and must NEVER take a payment, be routed, probed or synced. Keep `registerGateways()` and `DEFAULT_GATEWAYS` for code-backed acquirers only - `../docs/ACQUIRERS.md` 3.2 |
| Server-rendered pages | `views/` (EJS) - only the hosted checkout (`views/checkout/`) |
| OpenAPI | `src/docs/openapi.yaml` + `src/docs/paths/` (a test fails if a route is undocumented) |
| Cross-module tests | `tests/` (helpers in `tests/helpers/`) |

Mounts (`src/app.js`): `/api/v1` merchant API (API key, `req.merchant`), `/core` panel API
(JWT + `requireRole`), `/webhooks` supported gateway callbacks and the development sink, `/checkout`
hosted checkout pages (signed token, HTML), `/health`, `/docs`.

## Module pattern

- **route.js** wires middleware to controller methods and exports the router. Role checks
  (`requireRole(RoleSets.X)`, `requireMerchantScope`) and `idempotency()` are attached here.
- **controller.js** is HTTP glue only, always the same shape:

  ```js
  const createApiKey = async (req, res, next) => {
  	try {
  		const validation = validateCreateApiKey(req.body);
  		if (!validation.success) throw ApiError.validation(validation.message, validation.details);

  		const result = await service.createApiKey(req.merchantId, validation.data, buildContext(req));
  		if (!result.success) throw ApiError.fromResult(result);

  		return ApiResponse.fromResult(res, result);
  	} catch (error) {
  		return next(error);
  	}
  };
  ```

  No Mongoose, no business rules. `buildContext(req)` (`shared/utils/context.js`) passes the
  actor, request id and IP to the service as plain values.
- **service.js** holds the business logic and data access. It takes plain arguments (ids,
  validated body, context), returns `{ success, statusCode, message, data, pagination? }` or
  throws `ApiError`, and never touches `req` / `res`.

## Responses and errors

Every response is `{ status, message, data, error, pagination? }`, except the success bodies of
`/api/v1` create payment, get payment and create refund, which have VePay's shape
(`src/modules/payment/merchantResponse.js`, `../docs/CONTRACT.md` 13.15):

- success: `ApiResponse.fromResult / success / created / accepted / paginated` ->
  `{ status: true, message, data, error: null }`; lists add
  `pagination: { currentPage, limit, totalPages, totalItems }`. `data` goes through `toPublic()`
  (`_id` -> `id`, dates -> ISO strings).
- failure: throw `ApiError.badRequest | validation | unauthorized | forbidden | notFound |
  conflict | unprocessableEntity | internal(...)` with a specific code from
  `src/types/errorCodes.js`.
  The terminal `apiErrorHandler` renders `{ status: false, message, data: null,
  error: { code, type, details } }`. Never send hand-written error JSON.

## Money, state and concurrency

- Money is an integer in minor units everywhere (`src/shared/utils/money.js`). No floats, no
  `toFixed` arithmetic.
- Anything that moves money (payment state + ledger, capture, refund, settlement) runs inside
  `withTransaction(session => ...)`, and every write in it passes `{ session }`.
- Status changes go through the state machine (`modules/payment/stateMachine.js`) and use the
  `version` field for optimistic concurrency.
- Serialise work on one payment / refund with `lockManager` + `lockKey.payment(id)`.
- Side effects that must not be lost (webhook deliveries, polls) are written as jobs in the
  same transaction.

## Tests

- Colocated `*.test.js` per module; flows across modules in `tests/`.
- Use `tests/helpers` (`createTestDb` / `useTestDb` / `dropTestDb`, factories, request helpers,
  `webhookReceiver`). Each file gets its own database and drops it; never point a test at
  `payflow`.
- The app registers only the Razorpay client (no platform keys under test: `jest.env.js` forces the
  keys empty and points `RAZORPAY_API_BASE_URL` at a closed port). Razorpay tests:
  `registerRazorpayMock()` from `tests/fixtures/razorpayMock` (the real client, only `fetch`
  replaced); merchants get the mock's keys from the factories, several accounts with
  `registerRazorpayMock({}, { accounts: [...] })` (see `tests/merchantAccounts.test.js`). Tests that need several gateways (routing, fallback, circuit
  breaker, concurrency, settlement fixtures) register the simulated TEST-FIXTURE gateways
  explicitly - `registerSimulatedGateways()` from `tests/fixtures/simulatedGateway` (codes
  `sim_alpha`, `sim_bravo`, `sim_charlie`; `createGateways()` inserts their rows) - and force
  outcomes with the `simulate` hint, `setSimulatorSettings()` or the fake gateway helper instead of
  mocking modules. Nothing under `src/` may require `tests/`.
