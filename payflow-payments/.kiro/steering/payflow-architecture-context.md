---
inclusion: always
---

# PayFlow — Project Architecture & Transaction Flow

For full project context, two key documents describe how PayFlow works end-to-end. Read them before making any architectural decision or tracing a payment flow.

## Architecture Overview (`docs/ARCHITECTURE.md`)

- **What:** Node.js + Express monolith, MongoDB (Mongoose), EJS views, CommonJS
- **Structure:** `src/modules/<name>/` follows route → controller → service pattern
- **42+ acquirers** behind `IAcquirerClient` interface + `AcquirerFactory` registry
- **Two modes:** Seamless (PayFlow collects card, S2S call) vs Non-Seamless (redirect to acquirer)
- **Auth:** `mid` + `password` headers → `validateMerchant` middleware → `req.body.merchant`
- **Response envelope:** `ApiResponse.success()` / `ApiError.badRequest()` — never hand-roll JSON
- **Build:** `npm run build` → `dist/` (esbuild + asset copy)

### Route Map

| Mount | Module | Purpose |
|-------|--------|---------|
| `/api` | `modules/order` | Intent, seamless, status check, refund, subscriptions |
| `/core` | `modules/payment` | Capture, payment response, acquirer webhooks |
| `/payoutapi` | `modules/payout` | Payout / fund transfer |
| `/api` | `modules/report` | Custom reports |

### Key Entry Points

- `src/index.js` → boot (server + DB + cache)
- `src/app.js` → Express pipeline + `registerAcquirers()`
- `src/config.js` → all config (env-driven, DB per environment)

## Transaction Status Flow (`docs/TRANSACTION_STATUS_FLOW.md`)

### Status Priority (can only move forward)

```
Rank 1: CREATED
Rank 2: INPROGRESS | PENDING
Rank 3: AUTHORIZED
Rank 5: CAPTURED | SUCCESS
Rank 6: REFUNDED | PARTIAL_REFUNDED | REFUND_PENDING
Rank 7: FAIL | DECLINED | CANCEL | TIMEOUT
```

### The Pipeline

```
1. POST /api/payment/intents        → Order created (status: CREATED)
2. GET  /core/capture/:orderId      → Checkout page rendered (validates CREATED)
3. POST /api/payment/seamless/:id   → Card submitted, acquirer called (→ INPROGRESS)
4. ALL  /core/payment/response/:id  → Callback: statusCheck + status mapping (→ CAPTURED/FAIL)
5. ALL  /core/acquirer_webhook/:type → Async webhook: update order + notify merchant
6. POST /api/intent/check/status    → Merchant polls for final status
7. POST /api/payment/refund         → Refund processed (→ REFUNDED/PARTIAL_REFUNDED)
```

### Status Mapping

```
Acquirer response code → acquirer.status_mapping[].aqcode
  → internal code → StatusCode.abbreviation → Order.status
```

### Key Functions

| Function | File | Does |
|----------|------|------|
| `createPaymentIntent()` | order/service.js | Creates order, returns payment_url |
| `captureOrder()` | payment/service.js | Validates order, renders checkout |
| `createSeamlessPayment()` | order/service.js | Decrypts card, calls acquirer S2S |
| `processPaymentResponse()` | payment/service.js | Callback handler, statusCheck + redirect |
| `handleAcquirerWebHook()` | payment/service.js | Async webhook processing |
| `webhookCallAndUpdate()` | payment/service.js | Status sync + merchant notification |
| `checkPaymentStatus()` | order/service.js | Merchant-facing status check |
| `refundOrderService()` | order/service.js | Full/partial refund |
| `processMerchantWebhook()` | payment/service.js | POSTs status to merchant webhook URLs |

### Failure Tracking

Every failure persists a structured `failure_reason`:
```json
{ "source": "ACQUIRER", "code": "DECLINED", "message": "...", "step": "CREATE_ORDER" }
```

Acquirer failover: if `acquirer_down: true`, `tryAcquirer()` tries the next acquirer in priority.

## When to Read the Full Docs

- **Adding a new endpoint** → read Architecture §3-6 (module pattern, routes)
- **Debugging a payment** → read Transaction Flow (full pipeline with status at each step)
- **Adding an acquirer** → read Architecture §8 + `.kiro/steering/payflow-acquirer.md`
- **Understanding a status** → read Transaction Flow (Status Priority + State Machine)
