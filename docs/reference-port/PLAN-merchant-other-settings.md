# Merchant Other Settings and Notifications: design

Status: approved by the user, 2026-12-21 ("sounds right, remove Notifications and go ahead").

## Intent

Make the merchant edit page's Other Settings tab work end to end, keeping only settings that do
something in PayFlow. The Notifications tab goes: every setting on it is an email, and PayFlow
sends no email (there is no mail sender, and the SMTP Configurations page has no backend).

## Goals

- Other Settings keeps Payments (capture mode) and Amount limits, which already work.
- New **Permissions** card with two enforced switches, both default on:
  - **Allow Refund**: merchant-wide. Off means every refund (merchant API `/api/v1` and panel
    `/core`) fails with `409 REFUND_NOT_ALLOWED`, `details.reason: MERCHANT_REFUND_DISABLED`. It
    applies on top of the acquirer entry's own Allow Refund (`ACQUIRER_REFUND_DISABLED`), and is
    checked first.
  - **Allow Status Check API**: off means calls made with the merchant's API credentials can't
    read payments or refunds (`GET /api/v1/payments`, `/:paymentId`, `/:paymentId/refunds`,
    `GET /api/v1/refunds`, `/:refundId`). They get `403` with a new error code
    `STATUS_CHECK_NOT_ALLOWED`. Creating, capturing, cancelling and refunding still work, and
    their own responses are unchanged. The panel (`/core`) is never affected.
- **More Contacts**: a list of extra contacts (name, phone, email), stored only. Nothing sends to
  them.
- Remove the Notifications tab completely.

## Non-goals

- Email of any kind (status emails, retries, end-of-day reports, SMTP).
- Every other reference field on Other Settings: the payment direction sub-tabs, templates,
  encryption keys, hash configuration, OAuth, session timeout (it is on each acquirer entry),
  headers, VAC, settlement cycles, fees, costs, file encryption, and the status-check rate-limit
  switch (PayFlow has no such rate limit).
- The CIF tab (`cifOnly` mode of the same component) stays as it is.

## Approaches

1. **Chosen: extend `MerchantSettings` and the existing `PATCH /core/merchants/:id/settings`.**
   Add `permissions { allowRefund, allowStatusCheck }` and `contacts [{ name, phone, email }]`.
   The PATCH is already staff-only, locked, validated and activity-logged, and it already
   replaces arrays whole. The panel reads them from the settings it already loads.
2. A new endpoint and collection per feature, as the reference does (`merchant/others/byid`,
   `more-contact`). Rejected: more routes, permissions and tests for three small fields.
3. Store all the reference fields as they are ("store only"). Rejected: most configure features
   PayFlow doesn't have, so the page would promise behaviour that never happens.

## Design

- **API:**
  - Model `merchantSettings.js`: `permissions.allowRefund` and `permissions.allowStatusCheck`
    (Boolean, default true), and `contacts` (array, at most 20 rows; name 1-120 chars, phone
    optional and up to 20 chars, email valid and lowercased). Merchants without the fields read
    as the defaults, so no migration is needed.
  - Schema `schema/merchant.js` `validateUpdateSettings` accepts both. A PATCH that sends
    `contacts` replaces the whole list.
  - Refunds `modules/refund/service.js` `createRefund`: read the merchant's settings inside the
    payment lock, before the acquirer-entry check.
  - Status check: a small guard on the five `/api/v1` read routes (payment and refund
    `apiRoute.js`) that reads the merchant's settings and refuses when the switch is off. Add
    `STATUS_CHECK_NOT_ALLOWED` to `types/errorCodes.js`.
  - Tests: refunds refused on both channels with the switch off and allowed with it on; the
    five reads refused on `/api/v1` and allowed on `/core`; writes still work; validation
    (bad email, too many contacts); defaults for an old settings document.
  - Docs: CONTRACT.md (MerchantSettings fields, refund errors, the new code, the `/api/v1`
    reads) and OpenAPI.
- **Panel:**
  - Other Settings: remove the payment direction sub-tabs, the extended sections, the planned
    `merchant/others/byid` load and save, the template load, the status-check rate-limit switch
    and the pending-API banner. Add the Permissions card (two switches saved with the tab's Save,
    in the same PATCH as capture mode and limits). Keep the More Contacts button: the modal edits
    `settings.contacts` and saves it with its own PATCH. `other-settings.models.ts` shrinks to
    what is still used.
  - Remove the Notifications tab: its folder, the tab entry and wiring in `edit-merchant`, and
    spec references. A spec checks that it stays gone.
  - Merchant `Merchant` / settings models gain `permissions` and `contacts`.
  - FRONTEND.md and PROGRESS.md are updated.

## Left to the builder

- The exact wording of messages and hints.
- Whether the status-check guard is a middleware or a check in the two controllers.
- Merchant users see Other Settings read-only (the PATCH is staff-only); keep it that way.
