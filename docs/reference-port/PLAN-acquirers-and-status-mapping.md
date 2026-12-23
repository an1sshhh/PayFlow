# Plan: VePay-style merchant acquirers and runtime status mapping

Status: approved on 2026-12-18. Parts A, B and C are done and verified (see PROGRESS.md, session 3).

Decisions:
- No mapping found: keep the adapter's outcome and log `STATUS_MAPPING_FAILED`. The payment is not failed.
- The `/core/merchants/:id/gateway-credentials` endpoints and table are replaced by the acquirer list, as in part C.

## A. Status Codes and acquirer status mapping: storage and endpoints (done)

- **Status Codes master**, collection `status_codes`:
  - `GET/POST /core/status-codes`, `GET/PATCH /core/status-codes/:id`, `GET /core/status-codes/options`.
  - No delete: a code is suspended instead. A code that is in use cannot be renamed.
- **Acquirer status mapping**, one document per gateway:
  - `GET/PUT /core/gateways/:code/status-mapping` replaces the whole list atomically.
  - Each row: acquirer code (unique), transaction code, PayFlow status code (must exist and be
    active), description. Writes are super-admin only.
- **Integration info:** `GET /core/gateways/integrations` returns each acquirer's credential
  fields and the raw status codes its adapter can report. It replaces VePay's `base/acqinfo`.
- **Resolver:** `resolveStatusCode(gatewayCode, acquirerCode)`.
- **Panel:** the Status Codes page and the Acquirer Configuration > Status Coding Mapping tab
  use these endpoints.

## B. Runtime status mapping, as VePay does it

How VePay works (host-page payment service): after each acquirer response it looks up the
acquirer's mapping by the raw `status_code` (`aqcode`).

- The mapped Status Code's `abbreviation` **becomes the order status**.
- Its `message` becomes the order message.
- The acquirer's text is kept as `supplier_message`.
- A journey entry records "status X mapped with Y".
- With no mapping, or a missing status code, the order **fails** with `STATUS_MAPPING_FAILED`.
- Refunds work the same way, guarded by `isValidStatusUpdate`.

PayFlow equivalent:

1. `StatusCode.abbreviation` must be a PayFlow payment or refund status, for example `CAPTURED`,
   `AUTHORIZED`, `FAILED`, `PENDING`, `REFUNDED`. That is what the mapping sets.
2. After every acquirer answer, the outcome is resolved through the gateway's mapping. This covers
   authorize, capture, the status poll, the webhook, the checkout completion, refunds and the
   refund status poll. The raw code is `gatewayStatus` or the acquirer error code.
   - The payment or refund moves to the mapped status, but only if the existing state machine
     allows the transition (VePay's `isValidStatusUpdate`).
   - It stores `statusCode`, `statusMessage` (the code's message) and `supplierMessage` (the
     acquirer's text).
   - The payment API and webhooks expose `statusCode` and `statusMessage`.
   - A payment event records "acquirer status X mapped to Y".
3. Default status codes and a default Razorpay mapping are seeded at boot, like the gateway
   rows. This reproduces today's outcomes exactly, so nothing changes until someone edits a
   mapping.
4. **No mapping found. This is the decision needed:**
   - VePay fails the payment.
   - Risk: an authorized or captured payment with an unmapped code would be marked failed while
     the money moved.
   - **Recommended:** keep the adapter's own outcome, record a `STATUS_MAPPING_FAILED` payment
     event and an activity warning, and do not fail the payment.

## C. Merchant acquirers, as VePay does it (one store, others discarded)

How VePay works: each merchant has an `acquirers` list. Each entry has a title, acquirer,
priority, status, credentials (secrets redacted on read), session timeout and permissions
(Allow Refund). The list is saved whole, and payments are routed by that priority.

PayFlow equivalent, on the existing encrypted credential store. Payments read the Razorpay keys
from that store, so it stays.

1. **Endpoints:**
   - `GET /core/merchants/:id/acquirers` returns `{ allowPayin, acquirers: [...] }`. Each entry
     has title, gatewayCode, priority, active, allowRefund, sessionTimeout, the public credential
     values, hints for secrets (never the secrets), and verifiedAt.
   - `PUT /core/merchants/:id/acquirers` replaces the list.
     - Priority is unique, 1-999. One entry per acquirer.
     - New or changed credentials are verified with the acquirer before saving.
     - A blank secret keeps the stored one.
     - Removed entries are deleted.
     - Staff only.
2. **Storage:** `merchant_gateway_credentials` gains `title`, `priority`, `allowRefund` and
   `sessionTimeout`. The secret encryption is unchanged.
3. **Routing:** a merchant's payments go only to its active acquirers that have verified
   credentials, in priority order. This replaces today's "use for routing" switch. Smart routing
   rules still apply on top, as in VePay.
4. **Allow Refund:** a refund on a payment whose acquirer entry has Allow Refund off is refused
   with `409 REFUND_NOT_ALLOWED`.
5. **Discarded:** the current `/core/merchants/:id/gateway-credentials` endpoints and the
   PayFlow-only credentials table on the merchant Acquirers tab. The ported VePay block becomes
   the only UI. Pay-Out acquirers are not built, because PayFlow has no payouts.

## Tests and docs

CONTRACT.md, OpenAPI and the Jest suites get updated: payment lifecycle with mapping, refund
permission, routing by merchant priority, and acquirer list validation. The panel specs for the
Acquirers tab also get updated.
