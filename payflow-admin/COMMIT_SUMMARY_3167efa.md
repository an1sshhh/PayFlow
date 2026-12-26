# Commit Summary — `3167efa24939988102383f564255796a2404d2bd` (Folder-Wise)

## Metadata

| Field | Value |
|---|---|
| **Commit** | `3167efa24939988102383f564255796a2404d2bd` |
| **Author / Committer** | Ankit Gaikwad `<ankit.gaikwad@payflow.local>` |
| **Date** | Mon, 8 Jun 2026, 15:25:54 +0530 |
| **Type** | True 2-parent merge (`10c15b9a` feature/payout_implmentation + `c5f7118f` feature/VP-2506-payflow-icici-payout) |
| **Message** | `Merge branch 'feature/VP-2506-payflow-icici-payout' ... into feature/payout_implmentation` |
| **Files changed** | 70 |
| **Lines** | +8621 / −3057 |

This is the foundational merge for ICICI Payout parity in the admin panel. Below is a folder-by-folder breakdown of every changed file.

---

## `scheduler/` — Payout Status-Polling Scheduler (7 files)

New, self-contained worker that polls pending payout orders and fires merchant webhooks on status change.

| File | Change |
|---|---|
| `scheduler/app_payout.js` | **New.** Entry point: connects to Mongo, runs `controller/pollstatus_payout.execute()` once, then exits. Meant to be invoked periodically (e.g. external cron). |
| `scheduler/config.js` | Added `payout_statuses` (from `PAYOUT_STATUSES` env var) and `payout_maxattempts` (from `PAY_MAX_ATTEMPTS`, default 20). |
| `scheduler/controller/pollstatus_payout.js` | **New.** Orchestrates: fetch orders due for polling → log a `webhooks_payout_exes` run record → process each order → mark run `FINISHED`. |
| `scheduler/models/payout_order.js` | **New.** Scheduler-local Mongoose model for polling payout orders (trans_id, acquirer info, status, merchant, cronjob attempts). |
| `scheduler/models/webhook_payout_calls.js` | **New.** TTL-indexed (24h) log of individual webhook delivery attempts. |
| `scheduler/models/webhooks_payout_exes.js` | **New.** TTL-indexed (24h) log of each polling run (`orders` count, `status`). |
| `scheduler/sevices/pollstatus_payout.js` | **New.** `PollStatusService` class: `getOrdersForPolling()`, `processOrder()` (calls hosted-page `/payoutapi/payout/status`, compares status, fires webhook on change or after max attempts), `callWebhook()` (posts to `merchant.payout_webhook.url`, logs to `webhook_payout_calls`). |

> **Note:** the current `feature/payout_revmp_imp` branch already has a *different*, push-based payout webhook mechanism (`baseController.updatePayoutSatus` → `callPayoutWebhook()`, triggered externally on status change, using `merchant.webhook_payout`/`webhook_payout_data`). This scheduler folder was **not** ported into that branch to avoid two competing webhook-firing mechanisms.

---

## `server/controllers/` (5 files)

| File | Change |
|---|---|
| `base.controller.js` | **Largest single-file diff (~953 lines).** Rewrote `capturedTransactionsCount`: wrapped in `try/catch`, added `txnId` filter, simplified date-range logic, replaced ~15 aggregation facets (merchant/acquirer/payment-method breakdowns, month-over-month stats) with 4 facets (`dateRangeData`, `statusWise`, `failedStatusMessageCount`, `today`). Smaller edits to `filter`, `createEmailSchedulerConfig`, `payoutMerchantBalance`, `generateTransactionSummaryReport`, `sendmailOTPVerify`. |
| `fraud-prevention.controller.js` | Added `getPayoutMerchnatCount` — payout counterpart to `getMerchnatCount`, reading `merchant.payout_monitoring`. |
| `merchant_controller.js` | Projection/field wiring (+54 lines) to expose the new `payout_*` settings fields to the Other Settings UI. |
| `payout_ledger.js` | `load_money_config` now returns the full `load_money` document instead of a fixed subset. `load_self_ledger`/`getAdminBalance` renamed `acc_balance` → `balanceAmount`. |
| `payoutintegrationconfig.js` | +102 lines — extended `PAYOUT_STATUS_CODES` catalogue with more acquirer integration presets (Cogentmind, Digipay, Kitzone, Metapay, Eko, Razorpay, etc.) to normalize each acquirer's raw status codes to SUCCESS/PENDING/FAILED/REJECTED. |

---

## `server/models/` (4 files)

| File | Change |
|---|---|
| `merchant.js` | Added the full `payout_*` field set mirroring every Pay-In setting (settlement, RSA keys, hash key/iv/salt/payload_keys, headers, webhook, APIs, etc.), plus `WEBHOOK_DEC_KEY`/`WEBHOOK_SECRET`. |
| `load_money.js` | **Redesigned** from a flat "one load-money transaction" record (`payment_mode`, `recharge_amount`, `bank_ref_no`) into a funding **rate-limit configuration**: `paymentMode` (IMPS/NEFT/RTGS/UPI), `frequency` (NONE/DAILY/WEEKLY/CUSTOM), `amount`/`count` vs `maxAmount`/`maxTxnCount`, `startDate`/`endDate`, `weekStartDay`. |
| `payment_ledger.js` | **Redesigned** into a windowed usage tracker: `merchant_id` (proper `ref`), `paymentMode`, `frequency` (DAILY/WEEKLY), `windowStart`/`windowEnd`, `amountUsed`/`txnCountUsed`, `balanceAmount`/`balanceCount` — replacing the old flat `payment_type`/`amount`/`balance` ledger shape. |
| `self_ledger.js` | Renamed `acc_balance` → `balanceAmount`, added `recharge_count`; updated the `pre('save')` balance carry-forward hook. |

> **Note:** `load_money.js` and `payment_ledger.js`'s redesign was **not** ported to `feature/payout_revmp_imp` — that branch's ledger models have already evolved independently (with their own `payment_ledger_balance` reference, `pay_id`, live balance-tracking logic in `base.controller.js` and `payout_ledger.js`). Applying the commit's schema would have broken payout reversal handling and the balance aggregation/CR-ledger flow.

---

## `server/routes/` (2 files)

| File | Change |
|---|---|
| `base_routes.js` | +1 line: `GET /load_moneys/byid/:id` → `payloadController.load_money_config`. |
| `fraud-prevention.js` | +1 line: `POST /getPayoutMerchantCount` → `getPayoutMerchnatCount`. |

## `server/services/` (1 file)

| File | Change |
|---|---|
| `payout_reports.js` | 17 lines changed — field references aligned to the ledger schema renames above. |

---

## `src/app/acquirer-config/components/` (3 files)

Acquirer configuration extended with **NEFT / IMPS / RTGS** as first-class payout bank-transfer methods.

| File | Change |
|---|---|
| `basic-information/basic-information.component.ts` | Added `neft`/`imps`/`rtgs` to the services shape; normalized `pay_type` to always be a string; ensures all expected service keys (including the 3 new ones) exist even if parent data predates them. |
| `basic-information/basic-information.component.html` | Form updated to bind the new NEFT/IMPS/RTGS toggles. |
| `edit-acquirer/edit-acquirer.component.ts` | Same NEFT/IMPS/RTGS additions to `ServiceConfig`/required-services list; reworked validation — integration `type` is now only required when the selected `pay_type` (pay_in/pay_out) actually has matching integration info available. |

---

## `src/app/merchant/components/edit-merchant/` (23 files)

### `components/bank-service/` (2 files)
Bank service config renamed `upi`→`upis` and added `neft`/`imps`/`rtgs`; on load, ensures `payout_services.{upis,neft,imps,rtgs}` all default to `{ selected: false }` if missing.

### `components/other-settings/` (3 files)
The commit that **first introduced** the full Payout mirror of every Pay-In "Other Settings" card (settlement, encryption keys, hash config with multi-select payload keys, webhook, headers, VAC-adjacent fields) as parallel `payout_*`-bound sections. *(This area was reimplemented from scratch in the current branch in a follow-up session — see below.)*

### `components/velocity-monitoring/` (12 files)
- `velocity-monitoring.component.{ts,html,scss}` — added `activeTab` (payin/payout), a full parallel `payoutCustomer`/`payoutCountData` state, and `sapayflowoutVelocitySettings()`/`getPayoutCount()`/`addPayoutRule()`/`viewPayoutRule()` methods.
- `add-rule/add-rule.component.{ts,html,scss}` — added `isPayout` input; branches between `monitoring` and `payout_monitoring` merchant fields.
- `view-rules/view-rules.component.{ts,html}` — same `isPayout` branching for viewing/deleting rules.
- `view-rules/edit-bin-rule/edit-bin-rule.component.ts` — `isPayout` support for BIN-range edits.
- `view-rules/edit-ip-rule/` **(new folder, 3 files)** — dedicated IP allow/deny rule editor (single IP or range, Allow/Reject) with an `isPayout` flag.

### `edit-merchant.component.ts` (1 file)
Save-step logic (velocity monitoring step) now branches on `velocityMonitoringComponent.activeTab` to call `sapayflowoutVelocitySettings()` vs `saveVelocitySettings()`.

---

## `src/app/modules/dashboard/` (7 files)

| File | Change |
|---|---|
| `component/dashboard-1-details/` **(new folder, 4 files)** | New drill-down/details view (`.ts`, `.html`, `.scss`, `.spec.ts`) showing per-transaction info + charts, fetched via `/base/filter` against `order_model` or `payout_order` depending on transaction type. |
| `dashboard.component.{html,scss,ts}` | Near-total rewrite (ts +1565/−1565, scss +1890, html +321) — new stats-card/table/chart-card layout consuming the simplified `capturedTransactionsCount` response (`statusWise`, `failedMessageCount`) instead of the old merchant/acquirer/payment-method facets. |

---

## `src/app/payouts/` (19 files)

Reworked to match the redesigned `load_money`/`payment_ledger` rate-limit schema described above.

| Area | Files | Change |
|---|---|---|
| `load-money/` | `load-money.component.{html,ts}`, `components/create/create-load-money/*` (html/scss/ts), `components/view/view-load-money/*` (html/ts) — 7 files | List/create/view UI reworked from flat recharge-entry fields (`payment_mode`, `recharge_amount`, `bank_ref_no`) to the new rate-limit fields (`paymentMode`, `maxAmount`, `maxTxnCount`, `frequency`, `startDate`/`endDate`, `weekStartDay`, `amountUsed`, `txnCountUsed`). Edit action now disabled once a limit has any usage (`amountUsed`/`txnCountUsed` non-zero). |
| `merchant-ledger/` | `merchant-ledger.component.{html,ts}`, `components/view-merchant-ledger/*` (html/ts) — 4 files | Columns/fields updated to the new `payment_ledger` shape: `ballance`→`balanceAmount`, `payment_type`→`paymentMode`, `transaction_id`→`trans_id`, added `merchant_name`. |
| `self-ledger/` | `self-ledger.component.{html,ts}`, `components/add-self-ledger/*` (html/ts) — 4 files | `acc_balance` → `balanceAmount` throughout; admin ID now cached on the component instead of re-read from `localStorage` on every call. |
| `transactions/` | `transactions.component.ts`, `payout-transactions.component.html`, `transaction-view/transaction-view.component.{html,ts}` — 4 files | Status column upgraded to a full color-coded badge mapping (CREATED/CAPTURED/FAILED/INPROGRESS/REFUNDED/CANCELLED/PENDING/etc.); transaction-view detail additions. |

## `src/app/reports/payout-transaction/` (1 file)
`payout-transaction.component.ts` — re-enabled the `statusDisplay` badge column; **disabled** the PDF download format option (commented out), leaving only CSV.

---

## `src/app/shared/components/data-components/vms-table/` (2 files)

`vms-table.component.{ts,html}` — added a `disabled` option to `ActionOption` (static boolean or `(row) => boolean` function) plus an `isOptionDisabled()` helper, so per-row action buttons (e.g. "Edit") can be conditionally disabled — used by the Load Money "Edit" action above.

---

## `src/environments/environment.ts` (1 file)

`apiUrl` changed from `/api` (relative, proxy-based) to `http://localhost:3001/api` (absolute, local dev port) — looks like a local development convenience change that landed in the merge; worth confirming before it ships further.

---

## What Was / Wasn't Carried Into `feature/payout_revmp_imp`

A follow-up implementation session on the current branch selectively ported this commit, skipping pieces that would have broken already-evolved code:

| Ported | Skipped (and why) |
|---|---|
| `merchant.js` schema `payout_*` fields | Ledger/load-money rate-limit redesign (`payment_ledger.js`, `load_money.js` — would break live balance-tracking in `base.controller.js`/`payout_ledger.js`) |
| Fraud-prevention `getPayoutMerchnatCount` endpoint + route | Payout status-polling scheduler (`scheduler/*_payout.js` — redundant with the existing push-based `callPayoutWebhook` flow already on this branch) |
| `capturedTransactionsCount` rewrite (verbatim, on request) | — |
| Dashboard rework + `dashboard-1-details` (with `SimpleAccessService` permission gate re-added) | — |
| Velocity Monitoring payin/payout tabs + `edit-ip-rule` component | — |
| Other Settings payout-mirrored UI (rebuilt with payin/payout tabs, not the commit's flat layout) | — |
| `vms-table` disabled-action support | — |
