# Plan: transaction actions (status change, chargeback, notifications)

Status: built (PROGRESS.md, session 6c).

The reference transaction view has three actions with no PayFlow API: 'Update Status' (any status),
a Chargeback tab (one note per captured payment) and a Notifications tab (email logs).

## Decisions (user, 2026-12-20)

1. **Status change = close a stuck payment only.** Staff (super_admin, admin) may move a CREATED or
   PENDING payment to FAILED or CANCELLED with a required note. It goes through the state machine;
   no money moves. Capture and void keep their own buttons.
2. **Webhook:** a checkbox, ticked by default; unticked = no merchant webhook for the change.
3. **Chargebacks = case tracking, no money.** One chargeback per captured payment: amount
   (default captured minus refunded), reason, status OPEN -> WON | LOST with a resolution note.
   No ledger posting, payment status unchanged.
4. **Notifications tab removed.** PayFlow sends no email; webhook deliveries stay on the audit tab.

## API

- `POST /core/payments/:paymentId/status` (STAFF) `{ status: FAILED|CANCELLED, note (1-500),
  notifyMerchant = true }` -> 200 Payment.
  - Only from PENDING, or CREATED older than `config.payments.stuckAfterMs` (a younger CREATED
    payment may still be routing: 409 INVALID_PAYMENT_STATE).
  - Under the payment lock; `stateMachine.transition`, timeline event PAYMENT_FAILED /
    PAYMENT_CANCELLED with `data.manual = true`, the note and the actor; FAILED sets
    `failure.code = MANUALLY_CLOSED`; CANCELLED sets `cancelledAt`. An unresolved PENDING attempt
    is resolved FAILED. Webhook only when `notifyMerchant`. Activity `payment.status_changed`.
  - No gateway call. A charge the acquirer reports later is reversed by the existing late-charge
    job (FAILED / CANCELLED payments never come back). The panel suggests a sync first.
- Chargebacks (`chargebacks` collection, id prefix `cbk`), unique per payment:
  - `GET /core/payments/:paymentId/chargeback` (ALL, merchant-scoped) -> Chargeback | null.
  - `POST /core/payments/:paymentId/chargeback` (STAFF) `{ reason (1-1000), amount? }` -> 201.
    Payment CAPTURED or PARTIALLY_REFUNDED (409 INVALID_PAYMENT_STATE), amount 1..captured-refunded
    (422 CHARGEBACK_AMOUNT_EXCEEDS_AVAILABLE), a second one 409 CHARGEBACK_EXISTS.
  - `PATCH /core/payments/:paymentId/chargeback` (STAFF) `{ status: WON|LOST, resolutionNote
    (1-1000) }` -> 200; only while OPEN (409 CHARGEBACK_RESOLVED).
  - Timeline events CHARGEBACK_OPENED / CHARGEBACK_RESOLVED; activity `chargeback.created` /
    `chargeback.resolved`. No merchant webhook, no ledger.

## Panel

- Transaction Audit: 'Update Status' becomes a card button shown to staff for closable payments;
  the modal offers Failed / Cancelled, a required note and "Notify the merchant's webhook" (ticked).
- Chargeback tab: for CAPTURED / PARTIALLY_REFUNDED payments or when a chargeback exists. Shows the
  chargeback (status, amount, reason, resolution) or, for staff, the raise form; staff resolve an
  OPEN one as Won / Lost.
- Notifications tab, component and models removed.

## Not included

Chargebacks from acquirer dispute webhooks, chargeback webhooks to merchants, a chargeback list
page, and any ledger effect.
