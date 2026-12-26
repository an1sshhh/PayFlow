---
inclusion: always
---

# PayFlow Host Page — Core Conventions

This is `payflow_hostpage_js` — a payment host-page and checkout backend serving 42+ acquirers.
Stack: **Node.js 22+ / Express / MongoDB (Mongoose) / EJS views / CommonJS**.

Read `docs/ARCHITECTURE.md` if you need the full structural map. Use `graphify query` for targeted discovery.

## Golden Rules

1. **Match existing patterns exactly.** Before writing, read 1–2 sibling files and mirror structure, naming, imports, error handling. Do not introduce new patterns, libraries, or abstractions unless explicitly asked.
2. **CommonJS only** — `require` / `module.exports`. No ESM `import/export`.
3. **Tabs for indentation, single quotes, semicolons** (enforced by ESLint + Prettier). Import order: builtin → external → internal, alphabetised, newline-separated groups.
4. **Never log secrets or raw card/PAN/CVV data.** Use the Winston logger (not `console.log` — it is silenced in `app.js`). Use `shared/utils/maskSensitiveData.js` for any sensitive field.
5. **Money is in minor units** (×100) in the `orders` model (`amount`, `remaining_amnt`). Divide by 100 for display. Respect `prev_amount` vs `amount` for points/redemption. Verify math against `modules/payment/order_calculations.js`.
6. **Verify before claiming done.** Run `npm run lintfix` then `npm run lint`. Run targeted tests with `npx jest <path>`. State plainly what passed and what you skipped.

---

## Request Lifecycle (MANDATORY — every new API must follow this)

### The Full Pipeline

```
Client Request
    │
    ▼
┌─────────────────────────────────────────────────────────────┐
│  EXPRESS MIDDLEWARE PIPELINE (app.js)                        │
│                                                             │
│  1. express.json() / express.urlencoded()  ← body parsing  │
│  2. hpp()                         ← HTTP param pollution    │
│  3. securityHeaders               ← CSP, X-Frame, etc.     │
│  4. centralizedLogger             ← REQUEST LOGGED (Kibana) │
│  5. express.static(public/)       ← static assets           │
│  6. Route mounts (/api, /core, /payoutapi, /assets)        │
│  7. apiErrorHandler               ← terminal error handler  │
└─────────────────────────────────────────────────────────────┘
    │
    ▼
┌─────────────────────────────────────────────────────────────┐
│  ROUTE (src/modules/<name>/route.js)                        │
│                                                             │
│  router.post('/endpoint',                                   │
│      validateMerchant,        ← auth middleware             │
│      validateSchema,          ← input validation            │
│      controller.handler       ← controller function         │
│  );                                                         │
└─────────────────────────────────────────────────────────────┘
    │
    ▼
┌─────────────────────────────────────────────────────────────┐
│  CONTROLLER (src/modules/<name>/controller.js)              │
│                                                             │
│  1. Extract reqId from req.requestId                        │
│  2. Call service function                                   │
│  3. enrichLogWithOrder(order, res, reqMsg, resMsg, status)  │
│     ← ENRICHES Kibana log with order context                │
│  4. Return via ApiResponse.success() or throw ApiError      │
│  5. catch → next(error) → apiErrorHandler                   │
└─────────────────────────────────────────────────────────────┘
    │
    ▼
┌─────────────────────────────────────────────────────────────┐
│  SERVICE (src/modules/<name>/service.js)                    │
│                                                             │
│  1. Business logic + Mongoose DB calls                      │
│  2. extraLogger(reqId, order, data, stepName)               │
│     ← INTERMEDIATE Kibana logs (acquirer calls, etc.)       │
│  3. Returns { success, statusCode, message, data }          │
│  4. Never touches req/res                                   │
└─────────────────────────────────────────────────────────────┘
    │
    ▼
┌─────────────────────────────────────────────────────────────┐
│  RESPONSE (back through centralizedLogger)                  │
│                                                             │
│  res.send() / res.redirect() is intercepted                 │
│  → RESPONSE LOGGED (Kibana) with status, duration, body     │
│  → Log includes: reqId, merchantId, orderId, step,          │
│    amount, currency, status, apiResTime                     │
└─────────────────────────────────────────────────────────────┘
```

---

## Kibana Logging System (MANDATORY for every new API)

### How It Works

PayFlow uses a **structured logging pipeline** that feeds into Kibana/ELK:

1. **WinstonLogger** writes daily-rotated log files with a specific bracket-delimited format
2. **Filebeat/Logstash** ships these logs to Elasticsearch
3. **Kibana** indexes and allows querying by `reqId`, `orderId`, `merchantId`, `step`, etc.

### Log Format (what appears in Kibana)

```
[timestamp][LEVEL][step][reqId][merchantOrderToken][payflowTxnId][merchantId][amount][currency][status][appName][apiEndPoint][userAgent][statusCode][apiResTime][extraData] : [rawMessage]
```

### Three Layers of Logging

#### Layer 1: `centralizedLogger` (Automatic — Request + Response)

Located in `src/middleware/logger.js`. Runs on EVERY request. You don't need to add this — it's global middleware.

**What it captures automatically:**
- Request: timestamp, IP, user-agent, endpoint, body
- Response: status code, response time (ms), response body
- Assigns `req.requestId` (UUID) for the entire request lifecycle

**How it works:**
- Intercepts `res.send()` and `res.redirect()` to capture response data
- Stores log state in `res.locals.__payflowLog`
- Calls `logWithEnrichment()` when response is sent

#### Layer 2: `enrichLogWithOrder()` (MANDATORY in Controller)

Located in `src/shared/utils/logger.js`. Called in the **controller** after the service returns.

**Purpose:** Enriches the automatic req/res log with order-specific context (so you can search by orderId, merchantId, etc. in Kibana).

```js
// In controller — ALWAYS call after service returns
await enrichLogWithOrder(
    order,              // order object (has merchant_order_token, trans_id, merchant.mid, etc.)
    res,                // Express response (writes to res.locals.__payflowLog)
    { orderId },        // rawMessage for the REQUEST log entry
    { ...serviceResult }, // rawMessage for the RESPONSE log entry
    result.stepStatus,  // StepStatus enum value (e.g. StepStatus.INTENT_CREATED)
    logType.info        // or logType.error for failures
);
```

**What it adds to the log:**
- `merchantOrderToken` — merchant's order reference
- `payflowTxnId` — PayFlow transaction ID
- `merchantId` — merchant MID
- `merchantName` — merchant name
- `amount` / `currency` — transaction values
- `status` — current step status (from StepStatus enum)
- `orderId` — MongoDB order _id
- `timezone` — merchant-specific timezone

#### Layer 3: `extraLogger()` (In Service — for intermediate steps)

Located in `src/shared/utils/logger.js`. Called in the **service** for intermediate operations that need their own Kibana entries.

```js
// In service — for acquirer calls, intermediate steps, errors
await extraLogger(
    reqId,              // from req.requestId (passed down from controller)
    order,              // order object
    responseData,       // raw message (acquirer response, error details, etc.)
    'STEP_NAME',        // descriptive step label (shows as step in Kibana)
    logType.info        // or logType.error
);
```

**Common step names pattern:**
- `ACQUIRER_(RAZORPAY, SEAMLESS)_INTEGRATION_STATUS`
- `ACQUIRER_DOWN_LOG`
- `MERCHANT_WEBHOOK_DELIVERED`
- Use `extraLoggerTypes` enum from `src/types/enums/extraLogger.js`

#### Layer 4: `axiosLogger` (Automatic for outgoing HTTP)

Located in `src/shared/axios/axiosLogger.js`. Every outgoing axios call that passes `metadata: { reqId, order, name, type, steps }` gets:
- Request logged: `ACQ_<name>_<type>_<steps>_Req`
- Response logged: `ACQ_<name>_<type>_<steps>_Res`
- Error logged with full error payload

```js
// In acquirer service
const response = await axios.post(url, payload, {
    headers: { ... },
    metadata: {
        reqId,
        order,
        name: AcqName.razorpay,    // acquirer name
        type: Type.seamless,       // mode
        steps: Steps.createOrder,  // which step
    },
});
```

---

## Module Pattern (the core convention)

Every feature in `src/modules/<name>/` follows:

| File            | Responsibility                                                                                                                         |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `route.js`      | Express Router — wires middleware → controller. `module.exports = router`                                                              |
| `controller.js` | HTTP glue: validate input, call service, shape response via ApiResponse. **No DB / business logic.** Wrap in try/catch + `next(error)` |
| `service.js`    | Business logic + Mongoose. Returns `{ success, statusCode, message, data }`. Never touches `res`.                                      |

Validation schemas live alongside the module or in `src/schema/`. Canonical small example: `src/modules/report/`.

### Controller Template (copy this for new APIs)

```js
const { someService } = require('./service.js');
const ApiError = require('../../core/ApiError.js');
const { ApiResponse } = require('../../core/ApiResponse.js');
const { logType } = require('../../shared/loggers/types.js');
const { enrichLogWithOrder } = require('../../shared/utils/index.js');
const { StepStatus } = require('../../types/stepStatus.js');
const { validateX } = require('../../schema/x.js');

const handler = async (req, res, next) => {
	try {
		const reqId = req.requestId;  // ← UUID assigned by centralizedLogger

		// 1. Validate input
		const validation = validateX(req.body);
		if (!validation.success) {
			throw ApiError.badRequest(validation.message, { status: false, message: validation.message });
		}

		// 2. Call service
		const result = await someService(req.body.merchant.id, validation.data, reqId);

		// 3. Enrich Kibana log (MANDATORY)
		if (result.order) {
			await enrichLogWithOrder(
				result.order,
				res,
				req.body,           // what came in (request raw message)
				result,             // what goes out (response raw message)
				result.stepStatus,  // StepStatus value
				result.success ? logType.info : logType.error
			);
		}

		// 4. Return response
		if (!result.success) {
			throw ApiError.internal(result.message, { status: false, message: result.message });
		}
		return ApiResponse.success(res, { status: true, message: result.message, data: result.data }, result.message);
	} catch (error) {
		next(error);  // → apiErrorHandler handles it
	}
};
module.exports = { handler };
```

### Service Template (copy this for new APIs)

```js
const config = require('../../config.js');
const Order = require('../../database/models/order.js');
const { extraLogger } = require('../../shared/utils/logger.js');
const { logType } = require('../../shared/loggers/types.js');
const { StepStatus } = require('../../types/stepStatus.js');

async function someService(merchantId, data, reqId) {
	try {
		const order = await Order.findOne({ ... }).lean();

		// Log intermediate step (shows in Kibana as its own entry)
		await extraLogger(reqId, order, { data }, 'SOME_OPERATION_STEP');

		// Business logic here...

		return {
			success: true,
			statusCode: 200,
			message: 'Operation completed',
			data: { ... },
			order,                          // pass back for controller's enrichLogWithOrder
			stepStatus: StepStatus.COMPLETED,
		};
	} catch (error) {
		await extraLogger(reqId, {}, { error: error.message }, 'SOME_OPERATION_ERROR', logType.error);
		return {
			success: false,
			statusCode: 500,
			message: error.message,
			stepStatus: StepStatus.FAILED,
		};
	}
}

module.exports = { someService };
```

### Response & Error Envelope

- **Success:** `ApiResponse.success(res, data, message, statusCode)` / `.created(...)` / `.render(res, view, viewData)` / `.redirect(res, url)`
- **Errors:** throw `ApiError.badRequest|unauthorized|forbidden|notFound|internal|...` then `next(error)`. The global `apiErrorHandler` normalises everything.
- **Never hand-roll error JSON** — use the envelope.

### Wiring a New Route

Add the router in `src/app.js` under the correct mount (`/api`, `/core`, `/payoutapi`, `/assets`, `/`). Auth middleware from `middleware/intent.js`: `validateMerchant`, `simpleValidateMerchant`, `validateMerchantWithCache`. Merchant context lands on `req.body.merchant`.

---

## Checklist: New API Endpoint (MUST DO ALL)

- [ ] **Route:** Wire in `route.js` with correct middleware chain
- [ ] **Validation:** Zod/Joi schema for input validation
- [ ] **Controller:** try/catch + `next(error)`, call `enrichLogWithOrder()` after service
- [ ] **Service:** Business logic, returns `{ success, statusCode, message, data, order, stepStatus }`
- [ ] **Logging:** `extraLogger()` for intermediate steps, `enrichLogWithOrder()` in controller
- [ ] **StepStatus:** Add new step statuses to `src/types/stepStatus.js` if needed
- [ ] **Error handling:** Use ApiError classes, never raw JSON
- [ ] **Sensitive data:** Never log card numbers, CVV, raw keys — use maskSensitiveData
- [ ] **Test:** Jest test file alongside the module
- [ ] **Lint:** `npm run lintfix && npm run lint` passes

---

## Axios Logging for Outgoing HTTP Calls

**Always use the project's axios wrapper** — never raw `require('axios')`:

```js
const axios = require('../../shared/axios/axiosLogger.js');  // for payment modules
// OR
const axios = require('../../shared/axios/axiosLoggerPayout.js');  // for payout modules
```

Pass `metadata` on every request so it appears in Kibana:

```js
const response = await axios.post(url, payload, {
    headers: { 'Content-Type': 'application/json', ...credentials },
    metadata: {
        reqId,                       // request UUID (from controller)
        order,                       // order object (for log enrichment)
        name: AcqName.razorpay,      // acquirer name
        type: Type.seamless,         // mode
        steps: Steps.createOrder,    // pipeline step
    },
});
```

---

## Data Layer

- Models: `src/database/models/*.js`. The `orders` collection is the spine.
- Status values are app-defined strings (`CREATED`, `INPROGRESS`, `PENDING`, `SUCCESS`, `FAIL`, `CAPTURED`, `SESSION_EXPIRED`, etc.), not Mongoose enums.
- Use DBO helpers in `src/database/dbo/` where they exist.

## Quality Gates

```bash
npm run lintfix     # eslint --fix
npm run lint        # must pass clean
npm test            # jest; targeted: npx jest <path-or-pattern>
npm run start:dev   # nodemon — smoke-test locally if change affects runtime
```

## Safety & Scope

- This repo handles **live money and PII**. Do NOT weaken auth, validation, CORS/CSP, encryption, or rate limiting without explicit instruction.
- Do not edit `dist/` (build output) or `node_modules/`. Edit `src/` and let `npm run build` regenerate.
- Keep diffs minimal. Don't refactor unrelated code.
- When ambiguous, state your assumption and proceed (or ask if it changes the design).

## Reporting Back

End with: what changed (files + why), how you verified (lint/test output), anything skipped or risky, any new dependencies added and why.
