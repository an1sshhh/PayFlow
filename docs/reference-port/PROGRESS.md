# Reference admin panel port: progress

Last updated 2026-12-25. Session 9 covers webhook changes in `payflow-admin/` and
`payflow-server/`. Earlier sessions use the application names and menu layout from that time.
See [Next steps](#next-steps) for open work.

## Goal

Give the PayFlow admin panel (`vpay1/`, Angular) the same project structure, menus, sub-menus,
sub-routes and page functionality as the reference panel
`~/Workspace/PayFlow/payflow_new_admin_panel` (design and CSS ignored). Scope is the payment core:
merchant management, acquirer configuration (status mapping, credentials, TDR, MOP, services),
payments, status codes.

## Decisions (from the user)

- **Depth: full UI, no backend.** Pages without a PayFlow API endpoint call their planned
  endpoint with `skipErrorToast: true`. On `404 ROUTE_NOT_FOUND` they show
  `<pf-api-pending-banner />` (helper: `vpay1/src/app/shared/utils/api-pending.util.ts`), and work
  unchanged once the API serves that endpoint. No backend code was written.
- **Dropped:**
  - Reports > ENBD EOD (no client or brand names).
  - All new Reports pages, and all of Reports Server.
  - Card tokenization, completely (user, 2026-12-19: "forget about card token"): Card Token,
    Merchant Card Token and Card Vaults pages, and the last leftovers. The hash payload keys
    `cust_id` and `card_token_details.*` were removed from `other-settings.models.ts`, so a
    merchant's hash payload keys may no longer name them. Do not reintroduce card-token code.
  - Ga4 Pages and Web Analytics.
  - Their folders were deleted.
- **Kept:**
  - The two existing reports: Reports > Settlements and Reports > Profit and Loss.
  - The PayFlow-only pages, at the end of their parent: Refunds, Ledger, Routing Rules, Routing
    Simulator, Webhook Configuration, Merchant Configuration.
- The user said "no card tokenization, GA4 etc.". Asked on 2026-12-20, they also dropped Offers,
  Exchange Rates, Reseller, Whitelabel and Tickets. SMTP and Email Template / Alert stay. Ask
  before removing anything else.

## Reference menu at the time of the port (8 parents, 41 children)

| Parent | Children |
|---|---|
| Dashboard | Payin Dashboard |
| Registrations | New Requests, Check/Approve Request |
| Merchant Management | Merchant List |
| Payments | Transactions, Settlements, Reconcillation, Refunds, Ledger |
| Reports | Settlements, Profit and Loss |
| Configurations | Acquirer, Panel, Scheduler, KYC, SMTP, Email Template, Email Alert Configuration; Scheduler; Routing Rules, Routing Simulator, Webhook Configuration, Merchant Configuration |
| Status Codes | Status Codes List |
| Masters | Payment Methods, Business Type, User Management, Role Management, Merchant Onboarding Workflow, Activity Logs, Bin List, BIN Configuration, Merchant User Management, Routing Pages, Merchant SL Templates, User-Agent Logs, Acquirer Status Responses, Admin Menu, Merchant Routes, Merchant Roles, Card Schema Registry |

Public pages added:
- `/auth/forgot-password`
- `/auth/otp-verification`
- `/auth/reset-password/:id`
- `/auth/merchant-change-password/:id`
- `/callback/confirmation/:id`

Alias added: `/acquirer-route` redirects to `/acquirer-config`.

## What is done

**Central wiring.** These are generated from `docs/reference-port/manifest.js`: `regen.js`
rewrites them, with the dropped-page keys listed in its `DROP` set.

- `vpay1/src/app/layouts/sidebar/side-access.config.ts`: the menu tree.
- `vpay1/src/app/app.permissions.ts`: `MENU_PERMISSIONS` and the ported `PAGE_PERMISSIONS`
  entries.
- `vpay1/src/app/app.routes.ts`: the block "Pages ported from the reference panel".
- `vpay2/src/types/permissions.js`: 34 staff-only entries, with super-admin-only writes for Panel,
  SMTP and MCP Configuration, Role Management, Admin Menu and Merchant Roles. Tests are in
  `permissions.test.js` (8/8 pass, lint clean).

**Shared code.**
- `AccessName` now also includes Add, Approve, Order Journey, Change Acquirer, TDR Changes,
  Velocity Changes and Change Rules.
- New `PfApiPendingBannerComponent`.
- New `api-pending.util.ts`.

**Ported and verified** (port agent, then adversarial verify agent, both type-check clean). Each
batch's report is in `agent-reports-payment-core.txt`.

- Acquirer Configuration (`acquirer-config/`):
  - 7 reference tabs: Basic Information, Services Mapping, MOP Settings, TDR, Tax, Other
    Settings, Status Coding Mapping (pre-filled from the integration type).
  - Create Acquirer flow.
  - The existing Performance tab is kept.
- Status Codes (`status-codes/`), Merchant Acquirer Copy, Acquirer Status Responses, Payment
  Methods, Automation (Risk Score Settings, Blocklists).
- Payments gaps: Transactions, Settlements, Reconciliation.
- Users, Merchant Users, Activity Logs and Profile gaps.
- Payin Dashboard, Reports > Settlements and Profit and Loss gaps.
- Auth pages and the confirmation page.
- Registrations, Reseller, Whitelabel.
- The other Configurations and Masters pages, and Tickets.

**Merchant (`merchant/`).** Done and verified.

- Create flow: Profile, Documents, Bank, GST, Contacts.
- Edit/View with 14 tabs: Basic, Bank Services, Acquirers (Pay-In / QR, credentials
  modal), TDR, Other Settings, Velocity & Monitoring, Smart Routing Rule, Webhooks,
  Notifications, SFTP Details, PGP Decryption, Terminals, MCP Access, CIF.
- Session 2 removed:
  - the TOKEN CONFIG and ANALYTICS tabs and their components;
  - card tokenization leftovers: the hash validation switches, Card Token HTML templates and
    Card Token Expiry in Other Settings, and the Card Token switch in Bank Services.
- Session 2 fixes:
  - Acquirer credential fields now follow the acquirer's integration type, as in the
    reference. They fall back to the catalogue list when that lookup fails.
  - Saves send an activity-log action.
  - The Test Booking link is read where the reference sends it.
- Remaining small gaps:
  - Velocity bulk BIN upload merges rows into the merchant's velocity rules instead of calling
    the reference's `bin-config/bulk-create`.
  - Velocity's own merchant-list call is not ported.

## Verification (end of session 2)

- Panel: `npx ng build` finishes with 0 errors and 0 warnings. `npx ng test --watch=false`
  passes 51 files and 325 tests.
- Spec changes in session 2:
  - `simple-access.service.spec.ts` expects the new Payments order and the "Order Journey"
    action.
  - `dashboard.service.spec.ts` answers the dashboard's new calls: `gateways/options`, plus
    `base/dashboard/summary` and `filter-options`, which return 404 `ROUTE_NOT_FOUND`.
  - The merchant failures were fixed in the components, not the specs:
    - `onboarding-details` copies `COUNTRY_OPTIONS`.
    - In `payin-acquirers`, each request now settles on its own, so a failed mapping no
      longer cancels the catalogue and downtime requests.
- API: `npm test` passes 50 suites and 994 tests against the local MongoDB. `npm run lint` is
  clean.
  - Start MongoDB: `mongod --dbpath .localdb/mongo --replSet rs0 --bind_ip 127.0.0.1 --port 27017 --fork --logpath .localdb/logs/mongod.log`
    from the repo root.
  - Stop it again afterwards.
- Rule sweep of all ported code: no `any`, no raw HTML controls (except hidden file inputs),
  no hardcoded colours or red, no `console.log` or `HttpClient`, no brand names.

## Session 3 (2026-12-18): backend for status mapping and merchant acquirers

Plan and decisions: `docs/reference-port/PLAN-acquirers-and-status-mapping.md` (approved).
The user chose: when no mapping is found, keep the outcome and log it; replace the old
gateway-credentials endpoints with the PayFlow-style acquirer list.

- **A. Status codes and mapping storage (done).**
  - Endpoints: `/core/status-codes` (CRUD without delete, plus options),
    `GET/PUT /core/gateways/:code/status-mapping` and `GET /core/gateways/integrations`.
  - Panel: the Status Codes page and Acquirer Configuration > Status Coding Mapping use them.
- **B. Runtime mapping (done).**
  - `vpay2/src/modules/payment/statusResolution.js` runs after every acquirer answer and
    steers the existing outcome paths. It never writes a status directly.
  - Payments and refunds gain `acquirerCode`, `statusCode`, `statusMessage` and
    `supplierMessage`.
  - New events: `STATUS_MAPPED`, `STATUS_MAPPING_NOT_APPLIED` and `STATUS_MAPPING_FAILED`.
    `STATUS_MAPPING_FAILED` also writes an activity entry.
  - Seeded at boot, insert-only: 9 default status codes and a Razorpay mapping for 45 codes.
    Today's outcomes are unchanged.
- **C. Merchant acquirers (done).**
  - `GET/PUT /core/merchants/:id/acquirers`, with title, priority, active, allowRefund,
    sessionTimeout, credentials (verified before save, encrypted) and `allowPayin`.
  - Routing uses only the merchant's ACTIVE, verified entries, ordered by its priority. The new
    rejection reason is `NO_MERCHANT_ACQUIRER`.
  - Refunds answer `409 REFUND_NOT_ALLOWED` when the entry's Allow Refund is off.
  - Removed: `/core/merchants/:id/gateway-credentials`, `routing.enabledGateways` (boot
    migration), and the panel's old credentials table.
  - Panel: the merchant Acquirers tab (PAY-IN) uses the new endpoints.
- **Open points:**
  - `sessionTimeout` is stored but not applied.
  - ~~If an authorize attempt fails with a code and the fallback acquirer succeeds, the payment
    keeps statusCode FAILED.~~ Fixed in session 6.
  - A merchant with no acquirer entries can no longer route a payment.
  - Known timing flakes under a full run, each passing alone: `LockManager.test.js`
    (auto-extend) and `razorpay.test.js` (voidPayment reversal).
- **Verification (end of session 3):**
  - API: lint clean; `npm test` 55 suites, 1050 tests passing.
  - Panel: `ng build` with 0 errors and 0 warnings; `ng test` 53 files, 348 tests passing.
  - MongoDB was stopped afterwards.

## Session 3b (2026-12-18): payments use each merchant's own acquirer keys

- **Per-merchant clients:** `vpay2/src/modules/payment/gateways/merchantClients.js`
  (`resolveMerchantClient`) is the only code that decrypts a merchant's keys. It builds a client
  with `withCredentials()`, cached for 60 s and dropped when the acquirer list changes.
- **Covered calls:** authorize, capture, void, refunds, polls and sweeps, hosted checkout (key id,
  signature, read-back), reconciliation sync (per merchant) and the health probe. All go through
  `callGateway(..., { merchantId })`.
- **No fallback:** never to another merchant's keys or to the platform keys. With unusable
  credentials no call is made and the payment stays undecided (GATEWAY_UNAVAILABLE).
- **Which account a payment used:** `acquirerAccount { credentialId, fingerprint }` on payments,
  attempts and refunds. If the keys change later, an `ACQUIRER_ACCOUNT_CHANGED` event is recorded.
- **Webhooks:** this session introduced per-merchant Razorpay callbacks. Session 9 replaced
  those callbacks with authenticated status polling.
- **`.env` keys:** `RAZORPAY_*` are optional and never used for payments. The seed stores them as
  the demo merchant's entry.
- **My fix after review:** the health probe treated a merchant's refused keys (401/403) as a
  gateway failure, so one merchant's revoked keys could take Razorpay DOWN for everyone. Now it
  tries another merchant (up to 3), and otherwise leaves the health unchanged. A test was added.
- **Risks to know:**
  - Disabling an entry freezes captures, refunds and polls for that merchant's existing payments.
    They stay PENDING and nothing is failed.
  - Switching a merchant to a different account breaks follow-ups on its old payments.
  - Another API process can use stale keys for up to 60 s.
  - Webhooks already configured at the old platform URL must be moved to each merchant's URL.
- **Verification:**
  - API: lint clean; `npm test` 56 suites, 1070 tests passing.
  - Panel: `ng build` with 0 errors and 0 warnings; `ng test` 53 files, 349 tests passing.
  - MongoDB was stopped afterwards.
  - A pre-change snapshot is in the session scratchpad (`baseline/`); it isn't durable.

## Session 3c (2026-12-18): acquirer services and payment methods (MOP)

Plan and decisions: `PLAN-acquirer-services-and-payment-methods.md`. The user's decisions were
"store only, like PayFlow" (payments are never refused because of a merchant's methods) and
"restrict checkout".

- **Masters** (`/core/payment-methods/:kind`, where kind is cards, upi, banks or wallets):
  - list, options, get, create and update. There is no delete.
  - logos: png, jpeg or webp, 200 KB at most, type sniffed from the bytes, no SVG.
  - `409 PAYMENT_METHOD_ALREADY_EXISTS`; a bank or wallet code that is in use cannot be renamed
    (`409 PAYMENT_METHOD_IN_USE`).
  - defaults are seeded insert-only, at boot and by the seed.
- **BIN mapping** (`/core/payment-methods/bins`):
  - CRUD, with hard delete.
  - `409 BIN_RANGE_OVERLAP`.
  - CSV upload (header `country,bank,type,bin_from,bin_to`, 5000 rows and 1 MB at most) is all or
    nothing, with errors per row.
  - Still a stored master only: nothing reads BINs at payment time, the same as the reference.
- **Acquirer services** (`/core/gateways/:code/services`; GET is staff, PUT is super only):
  - the card, UPI, netbanking and wallet switches are the gateway's `supportedMethods` plus a
    non-null fee, the same rule routing uses. Switching on a method without a fee gives 422.
  - bank and wallet lists merge the active masters with the stored rows (`selected`,
    `acquirerCode`, `description`).
  - the panel's Basic Information, Services Mapping and MOP Settings tabs use it.
- **Merchant payment methods** (`/core/merchants/:id/payment-methods`, staff):
  - stored on MerchantSettings; by default everything is on and every bank and wallet is
    allowed.
  - stored only: a test confirms that payments with disabled methods are still created and
    routed.
  - the panel's Bank Services tab uses it. The QR and subscription flags were removed because PayFlow has none of these features.
- **Checkout restriction:**
  - the hosted page shows Razorpay Checkout only what both the merchant and the acquirer allow,
    for the declared method: a new `checkoutMethodConfig` hook that fills `config.display`.
  - when nothing is allowed, the page opens unrestricted and a `CHECKOUT_METHODS_UNRESTRICTED`
    event is recorded. A payment is never blocked by this.
  - Razorpay's own bank codes come from a new static hook, `defaultAcquirerCode` (SBI -> SBIN,
    AXIS -> UTIB, and so on), unless the acquirer row sets `acquirerCode`.
- **Paid method:**
  - the method actually paid is stored as `payment.paidMethod` (`method`, `acquirerMethod`,
    `bankCode`, `walletCode`, `cardNetwork`, `cardType`). It is recorded only when the payment
    becomes or is AUTHORIZED or CAPTURED.
  - when it differs from what was declared or allowed, a `PAID_METHOD_MISMATCH` event, an
    activity entry and a warning are recorded, and the outcome is kept.
  - the panel's transaction view shows "Paid With".
- **Review:** 3 reviewers found 9 problems (1 medium, 8 low). All 9 were confirmed and fixed with
  tests. The medium one: a late webhook from an earlier failed attempt could overwrite the paid
  method and write a false mismatch.
- **Open points:**
  - Razorpay facts that could not be confirmed without real keys:
    - PAYTM and FREECHARGE are no longer in Razorpay's wallet list.
    - whether webhook payloads include card details.
    - how Checkout behaves when a listed bank is not enabled on the account.

    They are flagged in `docs/ACQUIRERS.md` section 9.
  - Two successful attempts on one order are told apart only by method, because the acquirer's
    payment id is not stored (CONTRACT 8.8).
  - New dependency `multer` in `vpay2/package.json`, used for uploads.
  - Prettier flags `payment-method.component.ts`, `payment-method.countries.ts` and
    `transactions.service.ts` in the panel (existing lines). Lint is clean.
- **Verification (I ran these myself after the workflow):**
  - API: lint clean; `npm test` 61 suites, 1134 tests passing.
  - Panel: `ng build` with 0 errors and 0 warnings; `ng test` 59 files, 401 tests passing.
  - MongoDB was stopped afterwards.

## Not needed (user, 2026-12-19)

No backend will be built for these, and the small gaps will not be closed:

- Merchant Acquirer Copy API (copying acquirer entries and payment methods).
- TDR: the acquirer and merchant TDR tabs.
- The small merchant gaps: velocity bulk BIN upload via `bin-config/bulk-create`, and Velocity's
  own merchant-list call.
- Acquirer Configuration: the Tax and Other Settings tabs.
- Automation: Risk Score Settings and Blocklists.
- Configurations: MIS and MCP.

The user chose to **remove** these from the panel (2026-12-19), including the merchant edit page's
MCP Access tab. The acquirer TDR and Other Settings tabs stay, because they hold the working
per-method fees and min/max amounts: only their reference extras go (GST, thresholds, per-bank
fees, costs, rolling reserve, settlement cycle). The Tax tab is deleted. Reseller's own TDR
setting is not part of this.

## Session 4 (2026-12-19): sessionTimeout applied, dropped pages removed

Plan and decisions: `PLAN-session-timeout.md` (option B: the link and the PENDING payment expire
together; no countdown on the checkout page).

- **sessionTimeout (API):**
  - `markPending` (the only CREATED -> PENDING path) reads the merchant's entry for the gateway
    the payment is actually PENDING on (so after a fallback, the fallback's entry). It stores
    `payment.sessionTimeoutSec` (null = default) and `payment.pendingExpiresAt` = createdAt +
    timeout (or `pendingMaxAgeMs`). Never recomputed: an entry edit only affects new payments.
    If the entry can't be read, the default applies and a warning is logged.
  - The hosted checkout link expires at `pendingExpiresAt` when a timeout is set; with 0 it is
    unchanged (now + `CHECKOUT_TOKEN_TTL_SEC`). The RESULT link keeps the global TTL.
  - `resolvePendingPayment`, the poll budget and `PENDING_EXPIRED` (message and event data
    `timeoutSource`, `sessionTimeoutSec`, `maxAgeMs`, `customerStillPaying`) use the payment's
    own max age. The x2 still-paying rule and void-before-fail are unchanged.
  - The sweep selects by `pendingExpiresAt` (new index `{ status, pendingExpiresAt }`), and legacy
    PENDING docs without it by the old `updatedAt` rule. There is no backfill.
  - New module `vpay2/src/modules/payment/sessionTimeout.js`. Tests in `payment.test.js`,
    `asyncResolution.test.js` and `checkout.test.js` (the real page at 2, 60 and 0 minutes).
  - Panel: the Acquirers tab hint explains it. CONTRACT.md (8.2, 8.5, 13.2, 13.18, Payment fields),
    ACQUIRERS.md, README, FRONTEND.md and OpenAPI are updated.
- **Pages removed (panel):**
  - Folders deleted: `merchant-acquirer-copy/`, `automation/`, `mis-config/`,
    `mcp-configuration/`, merchant `tdr-setting/` and `mcp-access/`, acquirer `tax/` and
    `tdr/tdr-threshold/`.
  - `regen.js`: five keys added to `DROP`, and a new `DROP_ACCESS` set filters the `TDR Changes`
    access name (removed from `AccessName`). The menu is now 11 parents and 46 children, with 29
    ported pages, and the API permission matrix lost the same five rows.
  - Acquirer TDR tab: only `AcquirerForm.fees`. Other Settings: only `minAmount` / `maxAmount`.
    The profile form lost GST, UPI threshold, tax, costs and the per-wallet/bank threshold, fee
    and GST fields. An existing acquirer's save sends stored extras back unchanged.
    `PROFILE_ERROR_TABS` sends wallet/bank errors to `mop`.
  - Tests check that the removed pages and tabs stay gone (`permissions.test.js`,
    `edit-merchant.component.spec.ts`).
- **Review:** 2 reviewers found 13 problems (1 medium: CONTRACT.md still listed the removed
  pages; 12 low). All were fixed, except one that was documented as a deliberate choice: the
  timeout counts from `createdAt`, so with a short timeout and slow fallbacks the link can reach
  the merchant with little time left. Measuring from link issue would let the link outlive the
  payment.
- **Open points:**
  - Velocity & Monitoring still has an unreachable `'mcp'` scope (`velocity-scope.ts`,
    `velocity-monitoring.service.ts`, `add-rule`, `RULE_CARDS` flags). Remove it with item 4.
  - `manifest.js` still lists `TDR Changes` for Merchant List; `regen.js` filters it.
  - Prettier warns on 7 edited panel files (236 files already fail it); lint is clean.
- **Verification (I ran these myself after the workflow):**
  - API: lint clean; `npm test` 61 suites, 1149 tests passing.
  - Panel: `ng build` with 0 errors and 0 warnings; `ng test` 59 files, 400 tests passing.
  - MongoDB was stopped afterwards.

## Session 5 (2026-12-19/20): Velocity & Monitoring

Plan and decisions: `PLAN-velocity-monitoring.md` (enforce; Pay-In only; one Card limit; PENDING +
AUTHORIZED + CAPTURED in IST windows). Built without the separate review step, at the user's
request. Defaults the user accepted: limits apply in the merchant's default currency only; period
totals also count CREATED (and refunded) payments; the IP whitelist applies to API-key calls only;
duplicates give 400 with an issue path, not 409.

- **API:**
  - New `MerchantRiskSettings` (`merchant_risk_settings`, id prefix `mrs_`) and the staff
    endpoints `GET/PUT /core/merchants/:id/monitoring-rules` and `/velocity-limits`. A PUT
    replaces its whole object. `velocityLimits.currency` is read-only, and the GET returns usage
    per period.
  - Enforcement (`modules/payment/riskControls.js`) runs in `createPayment` before routing, for
    `POST /api/v1/payments` and `/core/payments`. The order is: the amount range, then the rules
    (IP whitelist, currency, email, domain, phone, VPA), then the per-transaction limit, then the
    period limits from daily to yearly.
  - A refused payment is 201 FAILED with no attempt and no acquirer call, the same as a routing
    rejection. Its failure is `RISK_RULE_BLOCKED` with `details.rule`, or `VELOCITY_LIMIT_EXCEEDED`
    with `details`. New `failure.details` field on payments.
  - A threshold that is reached records a `VELOCITY_THRESHOLD_REACHED` event and the activity
    `payment.velocity_threshold_reached`, and the payment goes on.
  - A per-merchant velocity lock is held only while limits apply. If it is still busy after 5 s,
    the answer is 409 `RESOURCE_LOCKED`. A test confirms that without the lock, two parallel
    payments both pass.
  - Index `{ merchantId, currency, createdAt }` on payments. CONTRACT.md has a new section 8.9
    and section 13.2 rows. OpenAPI: `merchantRisk.yaml`.
- **Panel (merchant edit > Velocity & Monitoring):**
  - Six rule cards: Whitelist IP, Block Email, Mobile, UPI/VPA and Domains, and Allowed
    Currencies. Each change saves at once by re-reading the rules and putting back the whole
    object.
  - Velocity Limits form: on/off switch, the six periods and four methods (Card, UPI, Wallet, Net
    Banking), in major units on screen and minor units on the wire. Each period shows "Used X of
    Y" with a bar. A warning appears when the merchant's default currency differs from the
    limits' currency.
  - Removed: the `'mcp'` scope, Card Scheme Blocking, Block Terminal Refund, bulk BIN
    upload, the BIN, card number and country lists, the debit/credit rows, and `country-utils.ts`.
    Onboarding now takes its country list from `payment-method.countries.ts`.
  - The payment timeline and the activity list know the new events and actions. FRONTEND.md has
    a new "Merchant risk controls" entry.
- **Open points:**
  - Masters > BIN Configuration (`bin-config.service.ts`) still calls the old planned
    `merchant/velocity/byid`. It is a separate pending page.
  - Changing a merchant's default currency moves the saved limits to it only at the next save,
    without converting the amounts. The panel warns about this.
  - The test runner leaves a class field set straight to an imported constant undefined when two
    spec files share a module. The component copies the constants instead.
  - Allowed currencies can't be edited in place; they are added or deleted.
- **Verification (I ran these myself after the workflow):**
  - API: lint clean; `npm test` 63 suites, 1178 tests passing.
  - Panel: `ng build` with 0 errors and 0 warnings; `ng test` 61 files, 419 tests passing.
  - MongoDB was stopped afterwards.

## Session 6 (2026-12-20): fallback statusCode, five more pages removed

- **Fallback statusCode (API):**
  - Root cause: `resolveAnswer` writes the four status-mapping fields only for an answer with an
    acquirer code. A fallback attempt that succeeded (or failed) without a code left the earlier
    attempt's `acquirerCode` / `statusCode` FAILED on the payment.
  - Fix: `startAttempt` (`payment/service.js`) clears `acquirerCode`, `statusCode`,
    `statusMessage` and `supplierMessage` with `acquirerAccount`, in the attempt's own
    transaction. The payment describes its latest attempt only. The earlier attempt's code stays on
    its `STATUS_MAPPED` / `STATUS_MAPPING_FAILED` timeline entry.
  - Tests: 2 new in `statusResolution.test.js` (fallback success, and fallback failure without a
    code). Both failed before the fix. CONTRACT.md: the Payment field row and section 8.6 notes.
- **Pages removed (user's answer about "etc."):** Offers, Exchange Rates, Reseller Management,
  Whitelabel, Tickets.
  - `regen.js` `DROP` gains `offers`, `exchangeRates`, `reseller`, `whitelabel`, `tickets`.
    The menu is now 8 parents and 41 children, with 24 ported pages. The API permission matrix lost
    the same five rows, and `permissions.test.js` checks that they stay gone.
  - Folders deleted: `reseller/`, `whitelabel/`, `offers-management/`, `exchange-rates/`,
    `tickets/`, `transactions/components/transaction-tickets/`.
  - Also removed: the transaction view's Ticket tab (with its service method and models), the
    Transactions Whitelabel filter (and its planned option endpoint), and the Reseller and
    Whitelabel selects on the merchant BASIC tab. FRONTEND.md's menu line is updated.
- **Verification:**
  - API: lint clean; `npm test` 63 suites, 1180 tests passing (before the page removal);
    `permissions.test.js` 9/9 after it.
  - Panel: `ng build` with 0 errors and 0 warnings; `ng test` 61 files, 419 tests passing. The
    panel has no lint target.
  - MongoDB was stopped afterwards.

## Session 6b (2026-12-20): routing is manual; merchant Webhooks and Smart Routing tabs

Plan and decisions: `PLAN-rules-and-default-priority.md`. The user wants only the rules, the rule
engine and a default manual priority (used when no rule matches or none is configured).

- **API (routing is manual):**
  - `RoutingStrategy` is only `PRIORITY`. SUCCESS_RATE, LOWEST_COST and WEIGHTED, and all weights,
    are gone from the engine, rules, merchant settings, the simulator and `config.js`
    (`ROUTING_DEFAULT_STRATEGY` and `degradedPenalty` removed).
  - Order: the matching rule's preferred gateways (forced / blocked still apply), then the
    merchant's acquirer priority; with no matching rule only the acquirer priority. `source` is
    `RULE` or `MERCHANT_PRIORITY`. Success rate, fee and latency appear only in `reasons`. A
    DEGRADED gateway keeps its position; DOWN and open circuits are still rejected, probes go last.
  - Refused with 400: `routing.strategy` on payments and the simulator, a rule `strategy` other
    than PRIORITY, rule `weights`, settings `routing.defaultStrategy` / `routing.weights`.
    `GET /core/routing/strategies` was removed, and the rule-list `strategy` filter with it.
  - Boot migration `migrateManualRouting` (`modules/routing/migration.js`, idempotent): rules get
    `strategy: PRIORITY` and lose `weights`; merchant settings lose `defaultStrategy` / `weights`.
  - The seed's rules are now manual (UPI forced to Razorpay; high-value cards prefer Razorpay).
  - CONTRACT.md (section 12.2 rewritten, plus models, endpoints, examples), OpenAPI, README and
    ACQUIRERS.md are updated. The OpenAPI rejection enum now lists `GATEWAY_NOT_CONFIGURED` and
    `NO_MERCHANT_ACQUIRER` instead of the stale `NOT_ENABLED_FOR_MERCHANT`.
- **Panel:**
  - Merchant > WEBHOOKS: the Send Custom Webhook switch was removed.
  - Merchant > SMART ROUTING RULE: the rules list stays (its STRATEGY column is now ACQUIRER).
    Post Pay Rule, Auto Routing (priority modes, weights), the routing email notifications and
    Today's Acquirer Stats (`routing-insights/`, deleted) were removed. The new Default Priority card
    lists the merchant's ACTIVE, verified acquirers by priority, with Automatic fallback and
    Attempts per payment. Neither tab waits on an API any more.
  - Configurations > Routing Rules, Routing Simulator and Merchant Configuration, and the
    transaction view and New Test Payment, no longer offer strategies or weights. Stored decisions
    with retired values are labelled through `routingStrategyLabel()` / `routingSourceLabel()`.
    Three subagents did these pages; I reviewed their reports and reran everything.
- **Open points:**
  - The simulator's candidate notes match the engine's reason text ("Priority ...", "Preferred by
    the request..."). If that wording changes, they fall back to "Priority N".
  - Older payments keep their stored decisions (for example SUCCESS_RATE / PLATFORM_DEFAULT); they
    are shown as "(retired)".
- **Verification (I ran these myself):**
  - API: lint clean; `npm test` 63 suites, 1175 tests passing.
  - Panel: `ng build` with 0 errors and 0 warnings; `ng test` 63 files, 429 tests passing.
  - MongoDB was stopped afterwards.

## Session 6c (2026-12-20): transaction actions

Plan and decisions: `PLAN-transaction-actions.md`.

- **API:**
  - `POST /core/payments/:id/status` (staff) closes a stuck payment by hand: PENDING, or CREATED
    older than `PAYMENT_STUCK_AFTER_MS`, becomes FAILED (`failure.code` MANUALLY_CLOSED) or
    CANCELLED with a required note. It goes through the state machine under the payment lock; no
    gateway call, no money. A later acquirer charge is reversed by the existing late-charge job.
    The webhook goes only when `notifyMerchant` (default true). Activity `payment.status_changed`.
  - Chargebacks (`modules/chargeback`, collection `chargebacks`, ids `cbk_`): one per payment,
    `GET/POST/PATCH /core/payments/:id/chargeback` (writes staff only). Raise on CAPTURED /
    PARTIALLY_REFUNDED, amount default captured minus refunded; OPEN -> WON | LOST. Case tracking
    only: no ledger, payment unchanged, no webhook. Timeline CHARGEBACK_OPENED / _RESOLVED,
    activity `chargeback.created` / `.resolved`.
  - CONTRACT.md sections 8.10, 8.11, the Chargeback collection, enums and 13.8; OpenAPI.
  - Tests: `payment/manualStatus.test.js` (10), `chargeback/chargeback.test.js` (13).
- **Panel:**
  - Transaction Audit: the per-row 'Update Status' action became a card button (staff, CREATED /
    PENDING only). The modal offers Failed / Cancelled, a required note and "Notify the merchant's
    webhook" (ticked), with a banner to sync first.
  - Chargeback tab rewritten: shows the chargeback, a raise form (optional amount, reason) and a
    resolve form (Won / Lost, note) for staff with Edit.
  - Notifications tab, its component, models and the placeholder email-log call were removed.
  - Activity Logs: the three new actions and the Chargeback resource are filterable.
- **Not included:** chargebacks from acquirer dispute webhooks, chargeback webhooks to merchants,
  a chargeback list page, any ledger effect, email notifications.
- **Verification (I ran these myself):**
  - API: lint clean; `npm test` 65 suites, 1198 tests passing.
  - Panel: `ng build` with 0 errors and 0 warnings; `ng test` 63 files, 433 tests passing.

## Session 7 (2026-12-21): merchant Other Settings; Notifications tab removed

Design: `PLAN-merchant-other-settings.md`; plan: `PLAN-merchant-other-settings-impl.md`. The user
chose Merchant Other Settings & Notifications from the pick-list, kept Routing Pages and Merchant SL
Templates, and approved: remove Notifications (all email; PayFlow sends none), keep on Other
Settings only what PayFlow does.

- **API:**
  - `MerchantSettings` gains `permissions { allowRefund, allowStatusCheck }` (default true) and
    `contacts [{ name, phone|null, email }]` (at most 20, stored only), written by the existing
    staff-only `PATCH /core/merchants/:id/settings` (`contacts` replaces the list). Old documents
    read as the defaults: `withSettingsDefaults()` in `merchantDBO.js`, used by
    `getMerchantSettings` and the PATCH answer.
  - Allow Refund off: every refund (`/api/v1` and `/core`) answers `409 REFUND_NOT_ALLOWED`,
    `details.reason: MERCHANT_REFUND_DISABLED`, checked before the acquirer entry's switch; an
    idempotent replay still returns the earlier refund.
  - Allow Status Check off: `requireStatusCheckAllowed` (`src/middleware/statusCheck.js`) refuses the
    five `/api/v1` GETs (payments list/detail/refunds, refunds list/detail) with
    `403 STATUS_CHECK_NOT_ALLOWED` (new error code). POSTs and `/core` are not affected.
  - CONTRACT.md (MerchantSettings, refund flow, 13.2, 13.15, error codes) and OpenAPI updated.
  - Tests: `merchant.test.js` (+6), `refund.test.js` (+3), new `middleware/statusCheck.test.js` (4).
- **Panel:**
  - Other Settings: Payments, Amount limits, a Permissions card (two switches, saved with the tab in
    one PATCH) and a More Contacts card (dialog saves `contacts` at once). The extended settings, template load, status-check rate-limit switch and pending banner are gone;
    `other-settings.models.ts` was deleted. The CIF tab (`cifOnly`) keeps its planned
    `merchant/others/byid` load and save.
  - Notifications tab and folder removed; `edit-merchant.component.spec.ts` checks it stays gone.
  - New `other-settings.component.spec.ts` (6). FRONTEND.md updated.
- **Found after the plan:**
  - Live browser run: a contact email on a non-public domain (`finance@demo.test`) was refused; contacts
    now use `accountEmail` (any top-level domain, like user emails). Test added.
  - Final review (Important): contacts saved in the dialog went stale after a tab switch, so the next
    dialog save dropped them. Other Settings now emits `changed` (the page keeps the merchant) and the
    form resets only when its own fields change. Test added.
  - Deferred minors: a whitespace-only contact name is refused only at Save; no test for the
    service's own replay lookup after the idempotency record expires; status-check test does not cover
    cancel / refund-create.
- **Verification (I ran these myself):**
  - API: lint clean; `npm test` 66 suites, 1212 tests passing.
  - Panel: `ng build` with 0 errors and 0 warnings; `ng test` 64 files, 440 tests passing.
  - Browser (headless Chrome against the dev API and panel): added a contact, turned Allow Refund
    off, saved, reloaded; both read back, and a refund was refused with `MERCHANT_REFUND_DISABLED`.
    The demo merchant was restored afterwards.

## Session 8 (2026-12-22): CSS revamp, design and bug sweep

The user asked to "revamp the whole css, check design and bugs". This was done in three rounds
of agents, each round followed by an independent screenshot review and a QA sweep of every route
at 1440 and 390 px. Everything for continuing is in `docs/reference-port/css-revamp/`:

- `DESIGN-SPEC.md`: the design spec every change follows ("operations ledger": navy shell,
  white workspace, PayFlow Blue only for action and selection). It covers the token values,
  type scale, radius by hierarchy, the layout standard, the component specs, the copy rules and
  the "Round 2 conventions". Read it before touching any style.
- `shot.mjs`: the screenshot and bug probe. It signs in as the seeded admin through the API
  (the UI login has an OTP step), shoots full pages, and writes `report-<width>.json` listing
  console errors, HTTP >= 400 and page-level sideways overflow.
  Usage: `node docs/reference-port/css-revamp/shot.mjs <outDir> <width> <route...>`. Append
  `@click=<css>` to a route to click something and shoot again. Shoot `auth/` routes in a
  separate run, because they redirect once you are signed in.
- `round1-qa-issues.json`, `round1-global-requests.txt`, `round1-not-fixed.txt`,
  `round2-summary.txt`: the findings of rounds 1 and 2 and what was left open.

How to run it (this matters):
- **Port 4200 is NOT this panel.** It runs the reference panel (`payflow_new_admin_panel`). Serve
  this panel with `npx ng serve --port 4300` from `vpay1/`. Start the API with
  `CORS_ORIGINS=http://localhost:4200,http://localhost:4300 npm start` from `vpay2/`; this only
  overrides the env for that run, `.env` stays unchanged. Dev login:
  `admin@payflow.local` / `Admin@12345` (seed).
- `vpay1/` is untracked in git. Before the revamp, the original `src/` was saved to
  `~/an1sshhh/vpay1-panel-src-backup-2026-12-22.tgz`.

What changed:
- **Tokens:** every existing CSS variable name was kept and its value changed. New tokens:
  `--color_primary_pressed`, `--color_warning_fill`/`_hover` (the old amber button failed AA
  at 3.6:1), `--neutral_25/100/300/400`, `--nav_*`, `--row_selected_background`, overlay and
  spinner tokens, `--focus_ring_inset`, `--overlay_hover`, `--font_size_24`, line heights,
  `--spacing-6`, `--spacing-20` and `--page_max_width`. Body text moved from warm grey to
  navy-tinted `#2B3A4C`. Mixins were added: `surface`, `floating-surface`,
  `dropdown-option`, `scroll-x`, `scroll-x-fade`, `tabular`, `amount`, `mono-id`,
  `label-text` and `list-reset`.
- **Global classes:** `.filters-section` is now a grid with a full-row `.filter-actions`
  (`.filter-actions--inline` for short bars). New: `.table-toolbar`, `.form-grid--2`, and
  utilities (`.text-amount`, `.text-id`, `.truncate`, `.scroll-x`).
- **Shell:** the navy sidebar gets a blue "rail" on the active item (the one signature
  element), with display labels in sentence case. Permission-matched label strings are
  untouched; display text comes from `MENU_DISPLAY_LABELS` in `side-access.config.ts`. The
  collapse toggle moved to the sidebar footer. The topbar is 56 px.
- **Shared components:**
  - `secondary` buttons are now neutral (they used to be a navy fill).
  - `pf-table`: scrolls inside its own container, empty state inside the body, `[minWidth]`,
    `subMono`, per-row action `loading`, and flush corners inside cards.
  - `ariaLabel` on `pf-select`, `pf-multi-select`, `pf-input`, `pf-switch` and
    `pf-date-picker`.
  - `hideLabel` on `pf-checkbox`; a read-only look on `pf-input`.
  - `pf-tabs`: aligned, an edge fade, and `--pf-tabs-tab-padding`.
  - `pf-page-header`: `backQueryParams` and `subtitleMono`; `pf-breadcrumb` gained
    `queryParams`.
  - `pf-api-pending-banner` no longer doubles the page gap.
- **One date format** app-wide through the shared date util: `dd MMM yyyy, HH:mm`.
- **Bugs:** 281 were fixed in rounds 1 and 2 (174 + 107). Examples:
  - `/transactions` scrolled sideways at 390 px.
  - Filter fields misaligned when one field had a hint.
  - Two calendar icons in date inputs.
  - Tabs clipped on mobile.
  - Closed off-canvas menu links were still keyboard-focusable.
  - Request races.
  - Errors reported twice (a toast plus a banner).
  - Dialogs closable mid-save.
  - Routing-rule move up/down crossing scopes.
  - Title Case and colon copy.
- **One regression found and reverted by the lead:** the dashboard Apply button had been given
  `[loading]`, which disabled it during a background refresh. It must stay clickable (Round 2
  conventions).

State when paused (verified 2026-12-22 08:00 UTC): `npx ng build` gives 0 errors and
0 warnings, and `npx ng test --watch=false` passes all 481 tests in 68 files. Round 1's QA
issues are resolved (19 of 20; the last one is part of round 3). The round-2 final QA found
no sideways page scroll at 390 px, no console exceptions, no hardcoded colours and no red.

Round 3 (stopped before its review ran):
- Done: `pf-date-picker` now shows the value as `22 Dec 2026` (a formatted overlay over the
  native input, which remains the real control), with specs.
- Done but not reviewed: the agent for the last ten round-2 QA items (menu labels vs page
  titles, one date placeholder 'Select date', 'Reset' everywhere, subtitles on six pages,
  'Delete all matching' as warning, IDs in titles, copy nits, 'Target acquirer' wording, the
  password checklist on merchant-change-password, and an 'All time' chip on webhook
  deliveries) was stopped mid-run. Its edits compile and pass the tests. A spot-check suggests
  most items landed, but nothing was reviewed. To check: 'Payin dashboard' (menu) vs
  'Dashboard' (page title), the transaction-view card title, and the IDs in the activity
  details. These files were touched in round 3: acquirer-config, acquirer-status-responses,
  activity-list (+ activity-details), app.routes.ts, business-type.service,
  layouts/sidebar (side-access.config, sidebar.html), ledger, edit-smart-routing-rule,
  merchant (+ spec), merchant-change-password, dashboard (+ info-tip), panel-config.service,
  profile-page, reconciliation (+ add/upload/uploads), reports (P&L, settlements),
  scheduler add-jobs, settlements (list, page, new, service + spec), transactions
  (new-test-payment, transaction-view), txn-user-agent-logs, webhooks (deliveries,
  delivery-view).

Open product decisions the agents raised (ask the user; do not decide alone):
1. Dashboard Reset: return to the top-bar merchant, or to all merchants?
2. The dashboard acquirer/status/type/terminal filters only narrow the summary sections. The
   other sections need an API parameter. Accept the current scope, or extend the API?
3. Dashboard failure rows all open the same FAILED list. Add a `failureCode` filter to
   `/transactions` (the API does not support one), or make the rows unclickable?
4. Merchant list: when both a MID and a name are typed, only the name is sent (the API has a
   single `q`).
5. Lists (transactions, refunds and others) do not reload when staff switch the top-bar
   merchant. Should every list reload on `activeMerchantId` changes?
6. Attempt chain: show the resolved payment status instead of the stored `attempt.status`?
7. Reconciliation runs and BIN config search filter only the loaded page. Add server-side
   filters (API change), or load everything?
8. The public payment-confirmation page shows the staff-facing api-pending banner. Hide it or
   reword it for customers?
9. Registration request modal: its Documents tab is editable but never saved. Make it
   read-only, or add saving?
10. P&L proration: allow saving an empty proration (clear all shares)?
11. Seeded routing rules with an "Any acquirer" strategy (left over from scored routing) open
    with an empty, required Acquirer field. Delete or migrate them?
12. Smaller items:
    - mobile column choices for the reconciliation tables
    - card layout for the registration review on mobile
    - quick-range chips that wait for Search on status responses and user-agent logs
    - the Refund type tone (amber) on user-agent logs
    - the toolbar count repeating the footer on payment methods
   - webhook deliveries' quick-range chips also wait for Search (same question as status responses)
   - merchant set-password now enforces the checklist it shows (upper, lower, digit, special,
     no spaces, 12-72 characters; shared with Add user). "No spaces" is stricter than the API.
     Keep it?
    - a firm `overflow: clip` on flush cards (rejected: it clips menus)
13. Known limitation: Firefox draws its own calendar button in date inputs, and CSS cannot hide
    it.

## Session 8b (2026-12-22): CSS revamp finished

- The round-3 edits were reviewed independently (two reviewers, code and screenshots), and the
  issues they found were fixed:
  - A partly typed date survived Reset. Fixed in `pf-date-picker`, which also hides its
    overlay in forced-colors (high-contrast) mode.
  - In the webhook delivery view, the Event ID hint was forced onto the copy icon's line.
  - Activity details: Module/ID wrapping; the link no longer has a raw ID in its label.
  - The webhook deliveries chip now always matches the searched dates.
  - The merchant view/edit subtitle is now the MID only, in mono.
  - Ledger journal messages show IDs in mono.
  - The sidebar scrolls the active item into view.
  - 'Approve registration requests' was shortened to 'Approve registrations' in the menu
    display label, the page title and the tab title.
  - Copy nits, and the settlement tab title is now 'Settlement details'.
- Checked against the backup: the permission-matched menu strings and `app.permissions.ts`
  are unchanged; only display labels changed.
- `docs/FRONTEND.md` now documents the design system as built: section 2.1 theme and tokens,
  2.2 copy and UI conventions, 3.2 global classes, 3.3 mixins, the component inputs in
  section 8 and the shell in section 9. Folder names were updated to `vpay1/` and `vpay2/`,
  the page-size rule was corrected, and there is a port-4300 note.
- Final QA (lead, 2026-12-22): 21 routes at 1440 and 390 px. No page scrolls sideways, there
  are no console errors (only the expected pending-API 404s) and no redirects.
  `npx ng build` gives 0 errors and 0 warnings; `npx ng test --watch=false` passes 482 of 482
  tests in 68 files.
- Leftover, low priority: the activity details and the webhook delivery view keep a copy
  button on its value's line in two different local ways. A shared rule in `pf-list-view` would
  unify them.
- Session ended 2026-12-22 at the user's request: the panel (:4300) and API (:4000) dev
  servers were stopped. To look again, start them as described in session 8 ("How to run it").
  The reference panel on :4200 is a separate app and was left alone.

## Session 8c (2026-12-23): free-hosting plan (not done yet)

The user asked how to host the project on free services, and whether that needs one GitHub repo
or two. Nothing is deployed or pushed yet, and the repo has no git remote.

- One repo is enough. Each host builds from a sub-folder: the panel from `vpay1/`, the API from
  `vpay2/`. Make the repo private, because this is company code.
- Database: MongoDB Atlas free M0. It is already a replica set, which the API needs for
  transactions.
- API (`vpay2/`): it needs an always-on Node process, because the Mongo-backed job queue runs
  webhooks, reconciliation and payment sweeps. Serverless functions (Vercel or Netlify) will
  not work for it.
  - Free option: a Render web service (root `vpay2`, build `npm ci`, start `npm start`).
  - Limits of the free tier: it sleeps after about 15 minutes idle (first request about 1 min),
    jobs pause while it sleeps, and the disk is temporary, so set `LOG_CONSOLE=true`.
  - The process honours `PORT`.
- Panel (`vpay1/`): a static site on Netlify, Vercel or Cloudflare Pages.
  - Base `vpay1`, build `npx ng build`, publish `dist/<project>/browser`.
  - It needs an SPA fallback, so a deep link like /transactions does not 404.
- Code change needed before deploying: `vpay1/src/environments/environment.prod.ts` has
  `apiUrl: 'http://localhost:4000/core'`. It must point at the hosted API.
- API env on the host:
  - `NODE_ENV=production`
  - `MONGODB_URI`
  - `CORS_ORIGINS=<panel URL>`
  - `APP_URL` / `PUBLIC_BASE_URL=<API URL>`
  - new random `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `CHECKOUT_TOKEN_SECRET`,
    and `GATEWAY_CREDENTIALS_KEY`
  - Razorpay test keys only.
  - `.env` is git-ignored. Never commit it.
- Seed once against the hosted DB (`npm run seed`). Then change the seed admin password.

## Session 9 (2026-12-25) — Acquirer and merchant webhook changes

- **PayU onboarding.** The panel can map a registered acquirer to a merchant. PayU still needs
  an API client, registration and a default gateway entry. The Create acquirer form calls
  the planned `POST /core/base/create` endpoint. See [Acquirer onboarding](../ACQUIRERS.md).
- **Razorpay.** Removed the webhook credential, configuration flag and callback routes. PayFlow
  verifies checkout and polls Razorpay using each merchant's API keys. The panel hides the
  callback URL for Razorpay. A separate job checks failed or cancelled orders for late captures
  every five minutes for up to 24 hours and queues a reversal when it finds one.
- **Merchant notifications.** Removed signing, secret rotation and the signature help screen.
  Deliveries are unsigned. Receivers that require `X-PayFlow-Signature` need to update their
  handling. Use the event ID to deduplicate retries and replays, and verify payment or refund
  status through the authenticated API before acting on a notification.
- **Existing records.** At startup the API removes old endpoint signing data and reseals readable
  Razorpay credentials without the retired field. The migration test checked that the merchant's
  API keys and custom credentials survive repeated runs.
- **Verification.** The Angular build passed. All 300 targeted API tests passed across 13 suites
  using an isolated MongoDB replica set and the Razorpay mock. Targeted panel tests passed,
  including callback URL visibility. Changed server files passed lint. Repository-wide lint
  still reports formatting issues in unrelated files.

## Next steps

1. CSS revamp: done (sessions 8 and 8b). What's left is the open product decisions in the
   session 8 list. The user has not picked them yet, so offer them as a pick-list.
2. Port work, as before. Offer the user a pick-list of what's still pending. Candidates:
   - Reconciliation upload; BIN List / BIN Configuration; Acquirer Status Responses.
   - Optional transaction-action follow-ups (left out in session 6c): chargebacks from acquirer
     dispute webhooks, chargeback webhooks to merchants, a chargeback list page, email
     notifications (would need SMTP sending first).
   - The CIF tab still uses the planned `merchant/others/byid` document.
3. Not yet checked in a browser: the session 6c screens (Update Status button and modal, the
   Chargeback tab's raise / resolve forms).
4. The user kept Routing Pages and Merchant SL Templates (2026-12-21).
5. The working branch is `roles-and-merchant-credentials` and the repo has an `origin` remote.
   Commit only when the user asks.
6. Hosting (session 8c): use `payflow-server/` for the API and `payflow-admin/` for the panel.
   Point `payflow-admin/src/environments/environment.prod.ts` at the hosted API before deploying
   the API (Render) and the panel
   (Netlify/Vercel/Cloudflare Pages). Pushing and deploying need the user's go-ahead.
