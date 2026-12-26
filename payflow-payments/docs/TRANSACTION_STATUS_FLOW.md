# PayFlow — Transaction Status Flow (Full Lifecycle)

This document traces the complete lifecycle of a payment transaction through PayFlow, from intent creation to final settlement or refund.

---

## Status Priority Hierarchy

Statuses follow a strict priority system. A status can only transition **forward** (higher rank), never backward.

```
Rank 1 (Initial)     → CREATED | INVALID | INVALID_AMT
Rank 2 (Processing)  → INPROGRESS | PROCESSING | PENDING
Rank 3 (Authorized)  → AUTHORIZED
Rank 5 (Terminal ✓)   → CAPTURED | SUCCESS | APPROVED | SETTLED
Rank 6 (Post-Success) → REFUND_PENDING | PARTIAL_REFUNDED | REFUNDED | REFUND_FAILED
Rank 7 (Terminal ✗)   → FAIL | TIMEOUT | DECLINED | REJECT | CANCEL | DUPLICATE
```

> **Rule:** `isValidStatusUpdate(current, incoming)` — incoming rank must be ≥ current rank. Once an order reaches CAPTURED, it can only move to refund states. Once FAIL, it cannot be overwritten.

---

## The Complete Flow

```
┌─────────────────────────────────────────────────────────────────────────────────┐
│                         MERCHANT SYSTEM                                          │
└───────┬─────────────────────────────────────────────────────────┬───────────────┘
        │ 1. Create Intent                                        │ 10. Receive Webhook
        ▼                                                         ▲
┌───────────────┐     ┌──────────────┐     ┌──────────────┐     ┌───────────────┐
│  POST /api/   │     │ GET /core/   │     │ POST /api/   │     │ Merchant      │
│  payment/     │────▶│ capture/     │────▶│ payment/     │     │ Webhook       │
│  intents      │     │ :orderId     │     │ seamless/    │     │ Notification  │
│               │     │              │     │ :orderId     │     │               │
│ Status:       │     │ Status:      │     │ Status:      │     │ Triggered by  │
│ → CREATED     │     │ (validates)  │     │ → INPROGRESS │     │ status change │
└───────────────┘     └──────┬───────┘     └──────┬───────┘     └───────────────┘
                             │                     │
                             │ Non-Seamless        │ Seamless (S2S)
                             ▼                     ▼
                    ┌──────────────┐     ┌──────────────────────┐
                    │ Redirect/    │     │ Acquirer S2S Call     │
                    │ POST Form    │     │ (createOrder)         │
                    │ to Acquirer  │     │                       │
                    │              │     │ Returns:              │
                    │ Status:      │     │ • Direct success      │
                    │ → INPROGRESS │     │ • 3DS challenge       │
                    │              │     │ • Redirect URL        │
                    └──────┬───────┘     └──────────┬───────────┘
                           │                        │
                           │                        │ If 3DS needed
                           │                        ▼
                           │              ┌──────────────────────┐
                           │              │ 3DS iframe / ACS     │
                           │              │ Authentication       │
                           │              │                      │
                           │              │ Status: INPROGRESS   │
                           │              └──────────┬───────────┘
                           │                         │
                           ▼                         ▼
                    ┌────────────────────────────────────────────┐
                    │  ALL /core/payment/response/:id            │
                    │  (processPaymentResponse)                  │
                    │                                            │
                    │  1. Callback Received (journey saved)      │
                    │  2. Calls acquirer.statusCheck()           │
                    │  3. Maps acquirer code → internal status   │
                    │  4. Updates order status                   │
                    │  5. Redirects customer                     │
                    └────────────────┬───────────────────────────┘
                                     │
                    ┌────────────────┬┴────────────────┐
                    ▼                ▼                  ▼
           ┌──────────────┐ ┌──────────────┐ ┌──────────────────┐
           │  CAPTURED    │ │  PENDING     │ │  FAIL / DECLINED │
           │              │ │              │ │  CANCEL / TIMEOUT│
           │  → success_  │ │  Awaits      │ │                  │
           │    url       │ │  webhook     │ │  → fail_url      │
           └──────┬───────┘ └──────┬───────┘ └──────────────────┘
                  │                │
                  │                ▼
                  │       ┌──────────────────────────────────────┐
                  │       │  POST /core/acquirer_webhook/:type   │
                  │       │  (handleAcquirerWebHook)             │
                  │       │                                      │
                  │       │  1. Parse webhook data               │
                  │       │  2. Get acquirer client               │
                  │       │  3. Call client.webhook()            │
                  │       │  4. webhookCallAndUpdate()           │
                  │       │     → calls /api/intent/check/status │
                  │       │     → maps status                   │
                  │       │     → updates order                 │
                  │       │  5. processMerchantWebhook()         │
                  │       │     → POST to merchant webhook URL  │
                  │       └──────────────┬───────────────────────┘
                  │                      │
                  │         ┌────────────┴────────────┐
                  │         ▼                         ▼
                  │  ┌──────────────┐       ┌──────────────────┐
                  │  │  CAPTURED    │       │  FAIL            │
                  │  │  → merchant  │       │  → merchant      │
                  │  │    webhook   │       │    webhook       │
                  │  └──────────────┘       └──────────────────┘
                  │
                  ▼
         ┌──────────────────────────────────────────────────┐
         │  POST /api/intent/check/status                   │
         │  (checkPaymentStatus)                            │
         │                                                  │
         │  Merchant polls to verify final status.          │
         │  If verifySupplier=true AND status is            │
         │  INPROGRESS/PENDING → calls acquirer.statusCheck │
         │  to get fresh status from acquirer.              │
         └──────────────┬───────────────────────────────────┘
                        │
                        ▼
         ┌──────────────────────────────────────────────────┐
         │  POST /api/payment/refund                        │
         │  (refundOrderService)                            │
         │                                                  │
         │  Middleware: validateRefund + validateMerchant    │
         │            + checkRefundAccess                   │
         │                                                  │
         │  1. Validate order is CAPTURED/SUCCESS           │
         │  2. Validate refund amount ≤ remaining_amnt      │
         │  3. Call acquirer.refund()                       │
         │  4. Map acquirer refund status                   │
         │  5. Update order status                         │
         │  6. Save RefundModel record                     │
         └─────────────────────────────────────────────────┘
                        │
           ┌────────────┴──────────────────┐
           ▼                               ▼
  ┌──────────────────┐          ┌────────────────────┐
  │ REFUNDED /       │          │ REFUND_FAILED      │
  │ PARTIAL_REFUNDED │          │                    │
  │ REFUND_PENDING   │          │                    │
  └──────────────────┘          └────────────────────┘
```

---

## Step-by-Step Breakdown

### 1. Intent Creation (`POST /api/payment/intents`)

| Aspect | Detail |
|--------|--------|
| **Route** | `src/modules/order/route.js` |
| **Middleware** | `validateMerchant` → `validateIntent` → `validateMerchantHash` |
| **Service** | `createPaymentIntent()` in `src/modules/order/service.js` |
| **Status Set** | `CREATED` (Order model default) |
| **What Happens** | Validates merchant auth (mid+password hash), validates payload schema, creates Order in MongoDB, returns `order_id` + `payment_url` to merchant |

**Key validations:**
- Duplicate check via `merchant_order_token`
- Currency conversion (base + platform)
- PII encryption if `isPII` enabled

**Response to merchant:**
```json
{
  "status": true,
  "order_id": "667f...",
  "payment_url": "https://payflow.com/core/capture/667f..."
}
```

---

### 2. Capture / Host Page Load (`GET /core/capture/:orderId`)

| Aspect | Detail |
|--------|--------|
| **Route** | `src/modules/payment/route.js` |
| **Service** | `captureOrder()` in `src/modules/payment/service.js` |
| **Status Guard** | Must be `CREATED` (rejects if already processed) |
| **What Happens** | Loads order + merchant + acquirer data, determines mode (seamless/non-seamless), renders the checkout page |

**For Seamless mode:**
- Does NOT call acquirer yet
- Renders EJS checkout page (e.g. `seamless.ejs`, `seamless_enbd.ejs`)
- Passes `{ order, merchant, acquirer, dec_key }` to the view
- Customer fills card on PayFlow's page

**For Non-Seamless mode:**
- Calls `tryAcquirer()` → `acquirer.createOrder()`
- Returns form/redirect data for the acquirer's hosted page
- Status → `INPROGRESS`

**Session timeout:**
- After 15 min of inactivity → `SESSION_EXPIRED`

---

### 3. Seamless Payment Submission (`POST /api/payment/seamless/:orderId`)

| Aspect | Detail |
|--------|--------|
| **Route** | `src/modules/order/route.js` |
| **Service** | `createSeamlessPayment()` in `src/modules/order/service.js` |
| **Status Set** | `INPROGRESS` → (after acquirer responds) → `PENDING` or terminal |
| **What Happens** | Decrypts card payload, validates BIN, calls `AcquirerFactory.getClient()`.createOrder() S2S |

**Status transitions within this step:**
```
CREATED → INPROGRESS    (card submitted, calling acquirer)
INPROGRESS → PENDING    (acquirer returned non-terminal: 3DS, redirect)
INPROGRESS → CAPTURED   (direct approval — rare for card payments)
INPROGRESS → FAIL       (acquirer declined immediately)
```

**If 3DS challenge required:**
- Response includes `{ is3DS: true, action_url, callbackUrl }`
- Frontend `checkout.js` opens 3DS iframe overlay
- ACS authentication happens inside iframe
- After auth → redirects to `/core/payment/response/:id?iframe=1`

---

### 4. Payment Response / Callback (`ALL /core/payment/response/:id`)

| Aspect | Detail |
|--------|--------|
| **Route** | `src/modules/payment/route.js` |
| **Service** | `processPaymentResponse()` in `src/modules/payment/service.js` |
| **Triggered By** | Acquirer redirect-back, 3DS completion, form POST |
| **What Happens** | The critical status resolution step |

**Process:**
1. Save "Callback Received" journey
2. Get acquirer client from `AcquirerFactory`
3. Call `client.statusCheck(reqId, order, credential, req)` — queries acquirer for final status
4. Map acquirer's response code → internal status via `acquirer.status_mapping[]`
5. Look up mapped code in `StatusCode` collection → get `abbreviation` (CAPTURED, FAIL, etc.)
6. Update order with: `{ status, message, supplier_message, acquirer_transaction_id, failure_reason }`
7. Redirect customer to `success_url` or `fail_url`

**Status mapping flow:**
```
Acquirer response code (e.g. "000")
    → acquirer.status_mapping[].aqcode match
        → internal code (e.g. "VS001")
            → StatusCode.abbreviation (e.g. "CAPTURED")
                → Order.status = "CAPTURED"
```

**Terminal statuses that trigger redirect:**
- `CAPTURED` / `PURCHASED` / `AUTHORIZED` → `success_url`
- `FAIL` / `DECLINED` / `CANCEL` / `TIMEOUT` → `fail_url`
- `PENDING` → Stays pending, awaits webhook

---

### 5. Acquirer Webhook (`POST /core/acquirer_webhook/:type`)

| Aspect | Detail |
|--------|--------|
| **Route** | `src/modules/payment/route.js` |
| **Service** | `handleAcquirerWebHook()` in `src/modules/payment/service.js` |
| **Triggered By** | Async notification from acquirer (delayed capture, settlement, etc.) |
| **What Happens** | Updates order status and notifies merchant |

**Process:**
1. Parse `:type` param → determine acquirer (e.g. `razorpay`, `hyperpay`)
2. Get acquirer client from factory
3. Call `client.webhook(webhookData)` — returns `{ transaction_id, status }`
4. `webhookCallAndUpdate()`:
   - Finds order by `trans_id` or `acquirer_transaction_id`
   - Calls internal status check API (`/api/intent/check/status`)
   - Status gets properly mapped and order updated
5. If status ≠ PENDING → `processMerchantWebhook()`:
   - Fetches merchant's webhook URL config
   - POSTs payment status to merchant's server
   - Saves delivery record in `WebhookData` collection

**Typical webhook scenarios:**
- Delayed capture confirmation
- Settlement notification
- Auto-refund by acquirer
- Chargeback notification

---

### 6. Status Check (`POST /api/intent/check/status`)

| Aspect | Detail |
|--------|--------|
| **Route** | `src/modules/order/route.js` |
| **Middleware** | `validateCheckStatus` + `simpleValidateMerchant` |
| **Service** | `checkPaymentStatus()` in `src/modules/order/service.js` |
| **What Happens** | Merchant queries PayFlow for transaction status |

**Process:**
1. Find order by `identifier` (order_id, trans_id, or merchant_order_token)
2. If `verifySupplier=true` AND status is `INPROGRESS`/`PENDING`:
   - Calls `acquirer.statusCheck()` to get fresh status from acquirer
   - Maps and updates order if status changed
3. Return current order status to merchant

**Response:**
```json
{
  "status": true,
  "order_status": "CAPTURED",
  "amount": 10000,
  "currency": "AED",
  "trans_id": "VE_TXN_xyz",
  "payment_type": "CC",
  "acquirer_transaction_id": "acq_123"
}
```

---

### 7. Refund (`POST /api/payment/refund`)

| Aspect | Detail |
|--------|--------|
| **Route** | `src/modules/order/route.js` |
| **Middleware** | `validateRefund` → `validateMerchant` → `checkRefundAccess` |
| **Service** | `refundOrderService()` in `src/modules/order/service.js` |
| **Status Guard** | Order must be in a refundable state (typically `CAPTURED`) |
| **What Happens** | Processes full or partial refund |

**Process:**
1. Validate order exists and is captured
2. Validate refund amount ≤ `remaining_amnt` (prevents over-refund)
3. Get acquirer client
4. Call `client.refund(reqId, order, credential, refundAmount)`
5. Map acquirer refund response → internal status
6. Update order status
7. Save `RefundModel` record with amounts

**Status transitions:**
```
CAPTURED → REFUNDED           (full refund)
CAPTURED → PARTIAL_REFUNDED   (partial refund, remaining_amnt > 0)
CAPTURED → REFUND_PENDING     (acquirer processing async)
CAPTURED → REFUND_FAILED      (acquirer rejected refund)
```

**Refund status check:** `POST /api/payment/refundStatus`

---

## Order Journey Tracking

Every significant event is recorded in `OrderJourney`:

| Step | Journey Entry |
|------|---------------|
| Intent created | "Intent Created" |
| Capture started | "Core Capture Started" |
| Capture failed (invalid ID) | "Core Capture Failed" |
| Card submitted (seamless) | "Seamless Payment Request" |
| Acquirer called | "Acquirer CreateOrder" |
| Callback received | "Callback Received" |
| Status check done | "{AcquirerType} Status Check Success/Failed" |
| Status mapped | "{AcquirerType} status is X mapped with Y" |
| Customer redirected | "User Redirected to Success/Failed URL" |
| Webhook received | "PayFlow Webhook Response" |
| Merchant webhook sent | "Merchant Webhook Request" |
| Status updated via webhook | "Status Updated via Webhook" |
| Refund processed | "Refund Request" |

---

## Status State Machine Summary

```
                    ┌──────────────────────┐
                    │       CREATED        │ ← Initial (intent created)
                    │       (Rank 1)       │
                    └──────────┬───────────┘
                               │
                    captureOrder / seamlessPayment
                               │
                    ┌──────────▼───────────┐
                    │     INPROGRESS       │ ← Acquirer contacted
                    │       (Rank 2)       │
                    └──────────┬───────────┘
                               │
              ┌────────────────┼────────────────┐
              │                │                │
    ┌─────────▼────┐  ┌───────▼──────┐  ┌─────▼──────────┐
    │   PENDING    │  │  AUTHORIZED  │  │  FAIL/DECLINED │
    │   (Rank 2)   │  │   (Rank 3)   │  │   (Rank 7)    │
    └──────┬───────┘  └──────┬───────┘  └────────────────┘
           │                 │                 TERMINAL ✗
           │ webhook /       │ capture
           │ status-check    │ confirmation
           │                 │
    ┌──────▼─────────────────▼──────┐
    │          CAPTURED             │ ← Payment successful
    │          (Rank 5)             │
    └──────────────┬────────────────┘
                   │                       TERMINAL ✓
                   │ refund request
                   │
    ┌──────────────▼────────────────┐
    │  REFUNDED / PARTIAL_REFUNDED  │
    │  REFUND_PENDING / REFUND_FAILED│
    │          (Rank 6)             │
    └───────────────────────────────┘

    Special terminal states:
    ┌────────────────────┐
    │  SESSION_EXPIRED   │ ← 15 min timeout on checkout page
    │  CANCELLED_BY_USER │ ← User clicked cancel
    └────────────────────┘
```

---

## Key Files

| File | Role in Status Flow |
|------|---------------------|
| `src/modules/order/route.js` | Intent, seamless payment, status check, refund routes |
| `src/modules/payment/route.js` | Capture, payment response, webhook routes |
| `src/modules/order/service.js` | createPaymentIntent, createSeamlessPayment, checkPaymentStatus, refundOrderService |
| `src/modules/payment/service.js` | captureOrder, processPaymentResponse, handleAcquirerWebHook, webhookCallAndUpdate, processMerchantWebhook |
| `src/modules/payment/util.js` | tryAcquirer (acquirer selection + failover) |
| `src/modules/payment/acquirers/*/index.js` | createOrder, statusCheck, webhook, refund per acquirer |
| `src/shared/utils/common.js` | `isValidStatusUpdate()`, `STATUS_PRIORITY` |
| `src/shared/utils/orderStatus.js` | Status check response formatting for merchant API |
| `src/database/models/order.js` | Order schema (status default: 'CREATED') |
| `src/database/models/orderJourney.js` | Audit trail of all status changes |
| `src/database/models/refundModel.js` | Refund records |
| `src/database/models/webhookData.js` | Merchant webhook delivery records |
| `src/database/models/statusCode.js` | Status code → abbreviation mapping table |

---

## API Endpoints Summary

| # | Endpoint | Method | Purpose | Status Transition |
|---|----------|--------|---------|-------------------|
| 1 | `/api/payment/intents` | POST | Create payment intent | → CREATED |
| 2 | `/core/capture/:orderId` | GET | Load checkout page | CREATED (validated) |
| 3 | `/api/payment/seamless/:orderId` | POST | Submit card (seamless) | CREATED → INPROGRESS → PENDING/CAPTURED/FAIL |
| 4 | `/core/payment/response/:id` | ALL | Acquirer callback | INPROGRESS → CAPTURED/FAIL/PENDING |
| 5 | `/core/acquirer_webhook/:type` | ALL | Acquirer async webhook | PENDING → CAPTURED/FAIL |
| 6 | `/api/intent/check/status` | POST | Merchant status poll | (reads, may trigger fresh check) |
| 7 | `/api/payment/refund` | POST | Process refund | CAPTURED → REFUNDED/PARTIAL_REFUNDED |
| 8 | `/api/payment/refundStatus` | POST | Check refund status | (reads refund record) |
| 9 | `/core/payment/process/hosted/page` | POST | Non-seamless form submit | CREATED → INPROGRESS |
| 10 | `/api/payment/cancel/byuser` | POST | User cancellation | → CANCELLED_BY_USER |

---

## Merchant Webhook Payload

When PayFlow notifies the merchant (after webhook from acquirer or status change):

```json
{
  "trans_id": "VE_TXN_xyz",
  "merchant_order_token": "ORD-123",
  "status": "CAPTURED",
  "amount": 10000,
  "currency": "AED",
  "payment_type": "CC",
  "message": "Payment Captured Successfully",
  "acquirer_transaction_id": "acq_payment_123"
}
```

Delivered via POST (or configured method) to all merchant webhook URLs in parallel.

---

## Error & Failure Handling

Every failure is tracked with a structured `failure_reason` on the order:

```json
{
  "failure_reason": {
    "source": "ACQUIRER",       // ACQUIRER | SYSTEM | USER
    "code": "DECLINED",         // acquirer-specific code
    "message": "Insufficient funds",
    "step": "CREATE_ORDER",     // which pipeline step failed
    "raw": null                 // raw acquirer response (never exposed to merchant)
  }
}
```

**Failover:** If `acquirer_down: true` is returned from createOrder, PayFlow tries the next acquirer in priority order (handled by `tryAcquirer()` in `util.js`).
