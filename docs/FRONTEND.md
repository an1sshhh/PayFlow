# PayFlow admin panel - frontend guide

Version 1. Companion to `docs/CONTRACT.md` (API shapes: sections 4, 10, 13, 14 and 17). This file is the single source of truth for the panel: folder ownership, the page layout standard, the shared services and models, and every `pf-` design-system component.

The panel lives in `payflow-admin/` (Angular 21; the API is `payflow-server/`). It follows the same structure as the team's existing Angular admin panel: standalone components, one folder per feature directly under `src/app/`, a shared design system in `src/app/shared/components/`, `ApiService` for all HTTP, and lazy routes guarded by `AuthGuard` + `adminPermissionGuard`.

```bash
cd payflow-admin
npm start                 # ng serve on http://localhost:4200 (API expected on http://localhost:4000)
# If 4200 is taken (e.g. by the reference panel), run `npx ng serve --port 4300` and start the
# API with CORS_ORIGINS including http://localhost:4300.
npx ng build              # production build - must finish with zero errors and zero warnings
npx ng test --watch=false # vitest unit tests
```

The only Super Admin signs in with the server-configured `SUPER_EMAIL` and `SUPER_PASS`. The panel cannot assign this role or change its credentials. Seeded development accounts include `admin@payflow.local` / `Admin@12345` (Admin), `ops@demo.payflow.local`, `finance@demo.payflow.local` / `Demo@12345` (Merchant users).

---

## 1. Ownership: who fills which folder

The panel follows the reference admin panel's menus, sub-menus, page behaviour and folder structure, in PayFlow's own design system. Work is split into packages; a package edits only the folders it owns.

| Package | Owns |
|---|---|
| **auth-profile** | `src/app/modules/auth/`, `src/app/layouts/topbar/`, `src/app/profile/` |
| **dashboard** | `src/app/modules/dashboard/` |
| **transactions** | `src/app/transactions/`, `src/app/refunds/` |
| **finance** | `src/app/settlements/`, `src/app/reconciliation/`, `src/app/ledger/`, `src/app/reports/` |
| **merchant** | `src/app/merchant/` |
| **acquirer-routing** | `src/app/acquirer-config/`, `src/app/gateway-config/`, `src/app/routing-rules/`, `src/app/routing-simulator/` |
| **users-activity** | `src/app/user-management/`, `src/app/merchant-user-management/`, `src/app/activity-list/` |
| **webhooks-settings** | `src/app/webhooks/`, `src/app/settings/` |
| **foundation** | everything else: `app.*` (routes, permissions), `layouts/sidebar`, `layouts/main-layout.*`, `shared/**`, `styles.scss`, `styles/`, `environments/`, `package.json`, configs, docs |

Rules every package follows:

- (a) Edit only your owned paths. Never edit `app.routes.ts`, `app.permissions.ts`, `layouts/sidebar`, `layouts/main-layout.*`, `shared/**`, `src/environments`, `package.json` or docs. A type nobody shares is declared locally in your feature service file.
- (b) No imports from another package's folder. Call the `/core` endpoints you need through your own feature service, even when another feature already wraps the same endpoint.
- (c) Write gating: `simpleAccess.can(MENU_PERMISSIONS.<key>, 'Edit' | 'Delete' | 'Export')` (section 4). For an API entry that has no menu child (Test Payment, Webhooks / Deliveries, Ledger / Transactions, Gateways / Performance, Settings / Payment Configuration) use `userService.canWritePage / canViewPage(PAGE_PERMISSIONS.x)`. Hide write actions without access.
- (d) Wording: where the UI means a payment gateway it says "Acquirer" (labels, columns, filters, toasts). Code, API fields and query params stay `gateway` / `gatewayCode`.
- (e) Folders: `<feature>/<feature>.component.*`, `<feature>.service.ts`, `<feature>.routes.ts` when it has sub-pages, sub-components under `<feature>/components/<name>/`. Move existing sub-folders under `components/` when you touch them.
- (f) Page pattern: page header (title + action buttons gated by access); a filter bar (`.filters-section`) with labelled filters and "Reset" / "Search" (or apply-on-change as specified); `pf-table` with row actions; `pf-pagination` ("Show entries" 10/20/50/100, default 20 - `PAGE_SIZE_OPTIONS` / `DEFAULT_PAGE_SIZE` - only when rows > 0); add / edit in `pf-modal`; a toast after every mutation; `DialogService.confirm` for destructive actions. Layout and button order: section 3 and section 2.2.
- (g) Status colours: failed / down states are navy, warnings, suspended and invalid fields are amber, destructive buttons use the amber `warning` variant. Never red.
- (h) Every page works at 390 px, every call shows a loading state, `skipErrorToast` where the page renders the error itself.

Stubs created by the foundation (replace them in your package): `merchant/merchant-routes.ts`, `acquirer-config/acquirer-config.routes.ts` (renders `gateway-config` for now), `merchant-user-management/merchant-user-management.component.*`, `reports/settlements/report-settlements.component.*`, `reports/profit-and-loss/profit-and-loss.component.*`, `profile/profile-page.component.*`. Keep the exported names (the routes import them).

### 1.1 Files per feature (exact)

```
src/app/<feature>/
  <feature>.component.ts | .html | .scss     the page (class name below - keep it)
  <feature>.service.ts                       API calls + mapping for this feature (recommended)
  <feature>.routes.ts                        only when the feature has sub-routes (UPPER_SNAKE constant)
  <sub-component>/<sub-component>.component.ts | .html | .scss    drawers, tabs, sub-views
  *.spec.ts                                  optional unit tests (vitest)
```

| Route | Folder | Export (keep) | `data.permission` (`MENU_PERMISSIONS.<key>`) |
|---|---|---|---|
| `/dashboard` | `modules/dashboard` | `DashboardComponent` | none (every signed-in user) |
| `/merchant` | `merchant` | `MerchantComponent` | `merchants` |
| `/merchant-route/**` | `merchant` | `MERCHANT_ROUTES` (`merchant-routes.ts`) | `merchants` |
| `/transactions`, `/transactions/new`, `/transactions/pageview/:paymentId` | `transactions` | `TRANSACTIONS_ROUTES` | `transactions` (`new`: `PAGE_PERMISSIONS.testPayment`) |
| `/refunds` | `refunds` | `RefundsComponent` | `refunds` |
| `/settlements/**` | `settlements` | `SETTLEMENTS_ROUTES` | `settlements` |
| `/reconcillation/**` | `reconciliation` | `RECONCILIATION_ROUTES` | `reconciliation` |
| `/ledger` | `ledger` | `LedgerComponent` | `ledger` |
| `/reports/settlements` | `reports/settlements` | `ReportSettlementsComponent` | `reportSettlements` |
| `/reports/profit-and-loss` | `reports/profit-and-loss` | `ProfitAndLossComponent` | `profitAndLoss` |
| `/acquirer-config/**` | `acquirer-config` | `ACQUIRER_CONFIG_ROUTES` | `acquirerConfig` |
| `/webhooks/**` | `webhooks` | `WEBHOOKS_ROUTES` | `webhooks` (deliveries: `PAGE_PERMISSIONS.webhookDeliveries`) |
| `/settings` | `settings` | `SettingsComponent` | `merchantConfig` |
| `/user-management` | `user-management` | `UserManagementComponent` | `users` |
| `/merchant-user-management` | `merchant-user-management` | `MerchantUserManagementComponent` | `merchantUsers` |
| `/activity-list` | `activity-list` | `ActivityListComponent` | `activityLog` |
| `/profile` | `profile` | `ProfilePageComponent` | none |

Redirects: `/reconciliation` -> `/reconcillation` (and `/reconciliation/reports/:reportId`), `/gateway-config` -> `/acquirer-config`, `/activity-log` -> `/activity-list`, `/transactions/:paymentId` -> `/transactions/pageview/:paymentId`, unknown URLs -> `/dashboard`.

**Acquirers (Dec 2026).** PayFlow ships one real acquirer, `razorpay`, in test mode (CONTRACT 12.1); the simulated gateways and their panel controls are gone. Other acquirers that process payments are onboarded in the API's code by the platform owner (docs/ACQUIRERS.md); a Super Admin can also create a credentials-only acquirer in the panel (below). The panel shows them all from `GET /gateways`, and every acquirer picker loads `GET /gateways/options` through `GatewayOptionsService`, so nothing in the panel lists acquirer codes.

- Gateway Configuration shows each gateway's `configuration` (configured / not configured / refused; Razorpay: "merchant credentials" plus the state of the optional platform keys; mode - flags only, never a key or secret), plus enabled, priority, fees, limits, health, circuit and metrics, and a note that acquirers that process payments are onboarded in code.
- New test payment: a payment at an acquirer with a hosted checkout is created `PENDING` with `nextAction: { type: 'redirect', url, expiresAt }`. The page offers "Open checkout page" (new tab, `noopener`) and "Refresh status"; the payment page shows the same link in its pending banner and keeps polling. `503 GATEWAY_NOT_CONFIGURED` (no acquirer has keys) is shown as its own banner with a link to Gateway Configuration; nothing was stored, so the same form can be submitted again once keys exist. There are no simulation hints any more.
- Transaction view actions (CONTRACT 8.10, 8.11): **Update Status** (Transaction Audit card, staff with Transactions 'Edit', CREATED / PENDING payments only) closes a stuck payment as Failed or Cancelled with a required note and a "Notify the merchant's webhook" checkbox (ticked by default); it is not a free status change. The **Chargeback** tab (CAPTURED / PARTIALLY_REFUNDED, and REFUNDED to show an earlier one) reads `GET /payments/:id/chargeback`; staff raise one (optional amount, default captured minus refunded; reason) and resolve it Won / Lost. Case tracking only: no money moves. There is no Notifications tab (PayFlow sends no email; webhook deliveries are on the Transaction Audit tab).
- Reconciliation: "Acquirer sync" (`POST /reconciliation/sync`, admin) pulls the acquirers' transactions of a period before a run; the run drawer sends `syncFirst` (default on) and the report shows `summary.sync`.
- Configurations > Acquirer configuration > **Create acquirer** (Super Admin; `acquirer-config/components/create-acquirer/`, `AcquirerConfigService.buildCreate` / `create`): a dialog with Code (2-40 letters, digits and underscores starting with a letter; sent trimmed and in lower case), Name (1-80) and Description (optional, max 300) posts `POST /gateways` (CONTRACT 13.6, `skipErrorToast`). It creates a credentials-only acquirer: it stores merchants' credentials and cannot process payments until its integration is written in the API. On success the list shows the row with a "Credentials only" badge (`Gateway.credentialsOnly`) and the Credential fields dialog opens for it. Validation issues go on their fields (`code`, `name`, `description`); `409 GATEWAY_ALREADY_EXISTS`, `403` and other errors show in the dialog. A merchant's entry for such an acquirer always reads "Not verified" (the API stores it unverified). The page's info note says that acquirers that process payments are onboarded in code. The reference panel's full create form (planned `base/create`) is no longer opened by the button.
- Merchant credential values: at most 4096 characters each (`CREDENTIAL_MAX_LENGTH`, same as the API). The inputs are single-line (`pf-input`), so line breaks are not kept: a multi-line value such as a PEM key must be sent through the API (`PUT /merchants/:id/acquirers`).
- Configurations > Acquirer configuration > Credential fields (Super Admin). The list starts empty. Add field only requires a name. For Razorpay, add the required public key `keyId` and secret key `keySecret`. A blank key is generated on save. Clear Secret for readable text such as Base URL. A manually entered public key named `apiBaseUrl` enables Razorpay's approved endpoint selector. Save fields, then open the merchant's Pay-in > Credentials to enter values. Secret inputs stay masked. Public values are readable by staff with access.
- Merchant acquirers (Merchant edit > ACQUIRERS, staff only): tabs PAY-IN and QR Mapping (always shown; QR Mapping still calls its planned endpoint) and a Test Booking button for users who can edit. PAY-IN is the "Acquirer Mapping" card (`acquirer-merchant/payin-acquirers/`, API calls, body building and error mapping in `payin-acquirers.service.ts`): `GET /merchants/:id/acquirers` plus `GET /gateways/integrations` (the acquirer select and each entry's credential fields) load it; one `FormGroup { allowPayin, acquirers: FormArray<{ title, gatewayCode, priority, active, allowRefund, sessionTimeout, credentials: FormRecord }> }` mirrors the API paths, so `applyServerIssues` puts `acquirers.<i>.title` / `.priority` / `.credentials.<key>` ... on their controls (issues on the list or a whole row go to the banner). Each row: Title, Acquirer (one entry per acquirer: options used by another row are disabled), Priority (1-999, duplicates block Save), Active, "Verified <date>" / "Not verified", Credentials, Remove; a saved entry shows its **Webhook URL** when the integration supports callbacks. Razorpay uses polling and has no URL. The credentials dialog shows the same URL above its tabs, when present. Add Acquirer adds a row with the next free priority (and the acquirer and its name as title when only one is left; choosing an acquirer fills a blank title). The PAY-IN switch (`allowPayin`) is saved with the list; while it is off a warning says every payment of the merchant is refused. Save sends `PUT /merchants/:id/acquirers` with the whole list (`skipErrorToast`): public credential values as they are, a secret only when one was typed (blank keeps the stored one). The credentials dialog (tabs Credentials / Permissions) edits the row itself (Cancel puts it back): fields from `credentialFields` (secrets as empty password inputs with the placeholder `Saved •••• abcd` / `Saved` and the hint "Leave blank to keep the current value"; required only while nothing is stored; `pattern` checked), Session Timeout (minutes 0-1440, 0 = PayFlow's default of 15: how long the hosted checkout link and a pending payment stay open for payments on this acquirer; the value is copied onto a payment when it becomes pending, so a change applies only to new payments), Allow Refund; its Save applies and saves the whole list. Errors: `422 GATEWAY_CREDENTIALS_REJECTED` -> banner "<message>: <reason>" and the row's "Credentials: ..." message; `503` -> "The acquirer could not be reached. Nothing was saved."; `400` -> on the controls. After a save the form reloads from the response, and `MerchantSettings.allowPayin` is passed up to the page. Without write access everything is disabled, Add / Save / Remove are hidden and the dialog is view-only ("View Credentials"). There is no per-merchant "enabled acquirers" setting any more: routing uses the merchant's active entries with verified credentials, by the merchant's priority (rejection `NO_MERCHANT_ACQUIRER`). Allow Refund off makes refunds answer `409 REFUND_NOT_ALLOWED` (`details.reason: 'ACQUIRER_REFUND_DISABLED'`), which the refund popup explains.
- Acquirer services (Acquirer Configuration modal, existing acquirer): Basic Information offers a single set of pay-in service checkboxes (Cards, UPI, Net Banking, Wallets - the four PayFlow methods; no credit / debit split). The checkboxes, Services Mapping (ticked banks and wallets) and MOP Settings (acquirer code, blank = the PayFlow master code; description) load from `GET /gateways/:code/services` (`skipErrorToast`; the two tabs show the error with Retry) and save with `PUT /gateways/:code/services` after the `PATCH` (which still sends `supportedMethods` with the fees, so a method and its fee change together). The PUT is partial and only carries what changed since the GET: a changed switch sends its `enabled`, a changed bank / wallet list is sent whole in row order (inactive masters included, so they are kept); nothing changed, nothing sent. Rows are one per active master plus stored rows whose master is inactive ("Inactive" under the checkbox, "- inactive" in MOP Settings). Row issues (`services.netbanking.banks.<i>.acquirerCode` / `.description`) go onto MOP Settings (`banks.<i>.mopCode` / `.mopDesc`), others to the modal banner; the PATCH is never undone and the modal stays open. Codes are checked in the panel too (0-40 of `A-Za-z0-9_.-`; description 0-200, no `{ } [ ]`). The planned profile body (`base/create`) no longer owns an existing acquirer's services: every saved service is sent back as loaded and only the per-service fee (`percentfees`, `fixedfees`) is overlaid, so no tab can wipe another's data. Super admin only (`canWrite`). A new acquirer (planned `base/create`) is unchanged. Service helpers: `AcquirerConfigService.loadServices / saveServices / fillServiceRows / buildServicesUpdate / toServicesIssues`.
- Acquirer Configuration modal tabs: Basic Information, Services Mapping, MOP Settings, TDR Settings, Other Settings, Status Coding Mapping (+ Performance for users with Gateways / Performance). **TDR Settings** edits only the working per-service fee of each selected service (`AcquirerForm.fees.<card|upi|netbanking|wallet>`: percentage + fixed, sent in the `PATCH`'s `supportedMethods`, used by routing). **Other Settings** edits only the amount limits (`minAmount` / `maxAmount`, `PATCH` `limits`). The reference panel's Tax tab and its TDR / Other extras (GST, UPI and wallet thresholds, per-wallet and per-bank fees, setup / maintenance cost, rolling reserve, refund and chargeback fees, settlement cycle) were removed (user decision 2026-12-19): the panel no longer shows or edits them. A new acquirer's profile body (`base/create`) leaves them out; for an existing acquirer, any of them already stored on a service is sent back unchanged, because `buildProfile` keeps every loaded service key and only overlays the fee.
- Merchant edit tabs in order are Basic, Bank services, Acquirers, Velocity and monitoring, Smart routing, Webhooks and Terminals. Basic, Bank services and Velocity and monitoring use the shared Save footer.
- Routing is manual (2026-12-20, CONTRACT 12.2): a matching rule forces, prefers or blocks acquirers; with no matching rule the merchant's acquirer priority decides. There are no strategies (only `PRIORITY`), no weights, no `GET /routing/strategies` and no per-payment `routing.strategy`. Stored decisions may carry retired strategy / source strings: show them with `routingStrategyLabel()` / `routingSourceLabel()` (`shared/models/routing.model.ts`).
  - Merchant edit > SMART ROUTING RULE: the Routing Rules List (each rule sends matching payments to one acquirer) and a **Default Priority** card: the merchant's ACTIVE, verified acquirer entries by priority (`GET /merchants/:id/acquirers`, `MerchantService.defaultPriorityOrder`; edited on the ACQUIRERS tab) with Automatic fallback and Attempts per payment (`PATCH /merchants/:id/settings` `routing.fallbackEnabled` / `maxAttempts`). The reference Post Pay Rule, Auto Routing priority modes, routing email notifications and Today's Acquirer Stats were removed.
  - Merchant edit > WEBHOOKS: webhook endpoints only; the reference Send Custom Webhook switch was removed (PayFlow's webhooks already cover every status change).
- Masters > Merchant user management saves the merchant role and permissions together with the user (CONTRACT 13.3). Merchant Admin includes every merchant permission. Merchant User includes dashboard access and the checked rows. Both stay scoped to one merchant.
- Staff create merchants manually through Merchant management > Merchant list > Create merchant. Complete Profile and Contact person to create the merchant and its first user in one request. The panel displays the merchant secret once.
- Merchant risk controls (Merchant edit > VELOCITY & MONITORING, staff; CONTRACT 8.9, 13.2): Pay-In only, on the real API, no api-pending banner. API calls, form building, body building, normalisation and error mapping are in `velocity-monitoring/velocity-monitoring.service.ts`; constants and form types in `velocity-monitoring.models.ts`; API types (`MerchantMonitoringRules`, `WhitelistIpEntry`, `MerchantVelocityLimits`, `VelocityPeriodUsage`, `VELOCITY_PERIODS`, `VELOCITY_METHODS` ...) in `shared/models/merchant.model.ts`. Every call is `skipErrorToast` (the tab shows its own errors). A help line says the API checks the rules and limits when a payment is created, before an acquirer is chosen, and a payment that breaks one is FAILED (`RISK_RULE_BLOCKED` / `VELOCITY_LIMIT_EXCEEDED`, `failure.details`) with no acquirer call.
  - **Monitoring Rules** (`GET` / `PUT /merchants/:id/monitoring-rules`, body `{ monitoringRules }`): six cards with a count and Add / View - Whitelist IP Address (`Active n · Inactive m`; only API-key calls are checked, panel payments are not), Block Email Address, Block Mobile Number, Block UPI / VPA, Block Domains (the email's domain and its subdomains), Allowed Currencies (subtitle "Every currency" while empty; picker = the shared `CURRENCY_OPTIONS` not allowed yet). Add (`add-rule/`) and View (`view-rules/`: search, Export CSV, Edit, Delete with confirm; currencies have Delete only) save as you go: the service reads the rules again, applies the one change (an edit or delete finds its entry again by value, so entries another user added meanwhile are kept) and PUTs the whole object; the tab then shows the saved, normalised object. The form checks values the way the API normalises them (IPv4 only, range end not below the address, `active` switch; email; phone 7-15 digits with spaces and `+ - ( ) .`; `name@handle`; domain or URL reduced to the host) and refuses duplicates after normalisation and lists over 500. A refused save: an issue on the entry being written (`monitoringRules.<list>.<i>`, `.value`, `.rangeEnd`, `.active`) goes on its field, any other issue or error into the dialog's message.
  - **Velocity Limits** (`GET` / `PUT /merchants/:id/velocity-limits`, body `{ velocityLimits: { active, periods, perTransaction } }`, never `currency`), saved by the page footer: the Enable Velocity Limits switch (off = nothing checked; saved with Save), then Threshold and Limit per period (Daily, Weekly, Monthly, Quarterly, Half Yearly, Yearly) and per method (Card - one limit for debit and credit -, UPI, Wallet, Net Banking). Amounts are typed in major units with `amountValidator` (empty = none) and sent as minor units with `toMinorUnits()`; they are shown with `fromMinorUnits()` and the limits' currency (`velocityLimits.currency`, read only) as suffix. A threshold above its limit is refused in the form and by the API. Under each period row: its current window in India time ("19 Dec 2026" or "14 Dec 2026 - 20 Dec 2026"), "Used X of Y" from `usage` (pending, authorized and captured payments in that currency; refunds do not lower it) and a progress bar (amber once the threshold is reached or the limit is full). The form's control paths are the API's issue paths (`velocityLimits.periods.daily.limit` ...), so `applyServerIssues` puts them on their fields; other issues, `409 RESOURCE_LOCKED` ("Someone else is saving these settings") and other errors go to the "Velocity limits not saved" banner. When the merchant's default currency differs from the saved limits' currency, a warning says the limits apply to the old currency until the next save, which moves them without converting the amounts. A load failure shows a banner with Retry, and the footer's Save stays disabled until the limits are loaded.
  - Without Merchant List Edit access (or on `view/:id`) the tab is view only: no Add, no Edit / Delete, the limits form disabled.
  - Removed from the reference tab (user decision 2026-12-19), because PayFlow cannot enforce them: the MCP scope, Card Scheme Blocking and BIN range / bulk BIN upload / card number rules (the card number never reaches PayFlow: the acquirer's checkout collects it), Block Terminal Refund (no terminals), issuer and user country rules (no country data), and the separate debit and credit card limits (the card type is known only after payment; one Card limit replaces them).
  - Elsewhere: the payment journey styles the events `RISK_RULE_BLOCKED`, `VELOCITY_LIMIT_EXCEEDED` and `VELOCITY_THRESHOLD_REACHED`; the activity list knows the actions `merchant.monitoring_rules_updated`, `merchant.velocity_limits_updated`, `payment.velocity_threshold_reached` and the resource `MerchantRiskSettings` ("Velocity & monitoring").
- Merchant payment methods (Merchant edit > BANK SERVICES, staff): `GET /merchants/:id/payment-methods` with `GET /payment-methods/banks/options` and `/wallets/options` (API calls and body building in `bank-service/bank-service.service.ts`), saved by the page footer with `PUT /merchants/:id/payment-methods` (full replace). Pay-In switches Cards / UPI / Net Banking / Wallets; while Net Banking / Wallets is on, an "All banks" / "All wallets" checkbox (sent as `'all'`; ticks and locks the list) and one checkbox per active master (popular banks marked "Popular"; a saved code that is no longer an active master is kept and marked "Inactive"). A help text says these settings decide what the hosted checkout shows and that payments are never refused because of them. Save is disabled until the methods were read.
- Masters > Payment Methods (`payment-method/`, staff; write = Edit access): six tabs on the real API (CONTRACT 13.20, 13.21), no api-pending banner any more. **Debit Card / Credit Card / UPI / Wallets / Banks**: `GET /payment-methods/:kind` (`page`, `limit`, one `search` on code or name, `active`, `cardType` DEBIT / CREDIT on the card tabs, `sort` code / name; default `name`); Code / Name / Logo / (Banks: Popular) / Status columns; Add (`POST`, 201) and Edit (`PATCH` with the changed fields only; a code is compared trimmed and upper-cased) in the shared `common-edit` form whose control names are the API fields, so `applyServerIssues` maps issues; `409 PAYMENT_METHOD_ALREADY_EXISTS` / `PAYMENT_METHOD_IN_USE` show on the code field. Row actions Activate / Deactivate (`PATCH { active }`, deactivation confirmed) - there is no delete. Banks have a Popular switch. Logos: `PUT .../:id/logo` (multipart `logo`; PNG / JPEG / WebP, at most 200 KB, checked before upload), `DELETE .../:id/logo` (Remove logo), shown from `GET .../:id/logo` fetched as a blob with `ApiService.getBlob` and displayed as an object URL (`PaymentMethodLogoStore`: fetches the rows' logos keyed by `updatedAt`, revokes URLs of rows no longer shown and all of them on destroy). A record saved whose logo step failed is kept and a warning toast says so. **Bin Numbers Mapping**: `GET /payment-methods/bins` (`search` on BIN / bank code / card type, `country`, `active`, `sort` binFrom or `-createdAt`), Add / Edit (`POST` / `PATCH` changed fields; country picker, BIN From / To 6-8 digits of the same length with To >= From checked in the form, free-text bank code and card type), Activate / Deactivate, Delete (`DELETE`, confirmed, the only hard delete); `409 BIN_RANGE_OVERLAP` shows on BIN From with the conflicting range. Bank names come from `GET /payment-methods/banks/options` (else the code). Download Sample CSV (header `country,bank,type,bin_from,bin_to`) and Upload CSV (`POST /payment-methods/bins/upload`, multipart `file`; the panel checks the extension, 1 MB and the header in any order / case): success toasts the created count; a `400` lists every issue (`rows.<n>.<column>` -> Row n / column / problem, `file` -> File) in a warning banner with a table (first 50, "and N more"), since nothing is stored.

Sub-routes live in the owner's `<feature>.routes.ts` (lazy `loadComponent` children; `canActivate: [adminPermissionGuard]` + `data.permission` on children that need a different, usually `PAGE_PERMISSIONS`, entry). `app.routes.ts` already loads every route file listed above. Tabs inside one page (pf-tabs) need no routes.

---

## 2. Rules (non-negotiable)

- **Standalone components only**, `templateUrl` + `styleUrls` (no inline templates or styles), new control flow (`@if`, `@for`, `@switch`), **Reactive Forms** only, zone-based change detection. Signals (`signal`, `computed`, `input()`, `output()`) are the default for component state.
- **No `any`** anywhere (use the models; `unknown` + narrowing for free-form JSON).
- **All HTTP through `ApiService`** (never inject `HttpClient` in a feature). Endpoints are relative to `/core`: `this.api.get<Payment[]>('payments', query)`.
- **Business logic in services** (`<feature>.service.ts`): building queries and bodies, mapping API records to table rows / timeline items / chart series, polling. Components hold state and react to events.
- **Every API call shows a loading state** (`pf-table [loading]`, `pf-button [loading]`, `pf-card [loading]`, `pf-spinner`, skeletons). Errors: the interceptor already shows a snackbar; add `skipErrorToast: true` only when you render the error yourself (form field errors, inline banner).
- **Use the pf- components**, never raw `<button>`, `<input>`, `<select>`, `<table>` in feature pages.
- **Theming only through CSS variables** from `src/styles.scss` (`var(--color_primary)`, `var(--spacing-md)` ...). Never hardcode a colour, rgba overlays included (use the overlay tokens). **Never use red** (failures are navy, warnings amber, see pf-badge). Arial everywhere (`var(--font_family)`, inherited); monospace (`var(--font_family_mono)`) only for IDs, codes and JSON. White page background. Section 2.1 lists the tokens.
- **Responsive**: every page works at 390px wide and nothing makes the page itself scroll sideways (wide tables, tab bars and chip rows scroll inside their own container). Use the global layout classes and the mixins (`@use 'mixins' as *;` then `@include mobile { ... }`, `above-mobile`, `tablet`, `desktop`, `below-desktop`; section 3.3).
- **Money** arrives and is sent as integer minor units. Display with `pfMoney` / `formatMoney`; convert typed amounts with `toMinorUnits()`; never do arithmetic on formatted strings or floats.
- **Product name** "PayFlow" only; no company names anywhere in the UI or code comments.
- `npx ng build` must stay at zero errors and zero warnings (unused imports in a standalone component are warnings).

### 2.1 Theme: "operations ledger"

The users are payment-operations staff and merchants who read money, statuses and IDs all day, so the panel is a precise working tool. A navy shell (sidebar) frames a white, high-legibility workspace. Vernost Blue is reserved for action and selection: primary buttons, links, the active menu item, focus, the selected tab or row. Numbers and IDs are the content: tabular figures, right-aligned amounts, monospace IDs. Everything else is quiet. The one decorated element is the sidebar's active item (section 9); no other place gets decoration.

Colour roles (tokens in `src/styles.scss`; every older token name was kept, only values changed):

| Role | Tokens |
|---|---|
| Action, selection, links (Vernost Blue `#1A5FBE`) | `--color_primary`, hover `--color_primary_dark`, active `--color_primary_pressed`; tints `--color_light_background` (50: hover, selected), `--color_primary_soft` (100: selected, info), `--color_primary_border` (200: outline buttons, info borders) |
| Navy (`#0D1B2A`): shell, titles, failed badges | `--color_primary_navy`, `--color_navy_soft`, `--color_navy_muted`, `--color_navy_border`, `--color_navy_text_muted` |
| Sidebar | `--nav_text`, `--nav_item_hover_background`, `--nav_item_active_background` |
| Success (green `#3CB371` for the logo tick and dots only, never text) | `--color_accent_green` / `--color_success`, text `--color_success_dark`, `--color_success_background`, `--color_success_border` |
| Warning, invalid, destructive (amber) | `--color_warning` (icons, borders, dots), text `--color_warning_dark`, button fill `--color_warning_fill` / `--color_warning_fill_hover`, `--color_warning_background`, `--color_warning_border` |
| Neutral (cool grey) | `--color_neutral` (chip and table header text), `--color_neutral_background`, `--color_neutral_border`, ramp `--neutral_25` / `_100` / `_300` / `_400` |
| Surfaces | `--page_background`, `--card_background`, `--card_border_color`, `--divider_color`, `--row_hover_background`, `--row_selected_background`, `--table_header_background`, `--skeleton_base` / `_highlight` |
| Overlays | `--overlay_backdrop` (modal / drawer), `--overlay_spinner_backdrop`, `--overlay_hover` / `--overlay_active` (icon buttons on tinted surfaces), `--spinner_track_inverse` |
| Text | `--font_color_title` and `--font_color_tertiary` (navy: titles, values), `--font_color_secondary` (body `#2B3A4C`), `--font_color_muted`, `--font_color_placeholder`, `--font_color_primary`, `--font_color_inverse` |
| Inputs | `--input_background`, `--input_background_disabled`, `--input_border_color` (meets 3:1), `--input_border_color_hover` |
| Charts (fixed order) | `--chart_color_1..5` (blue, green, amber, light blue, teal), `--chart_axis_color`, `--chart_grid_color` |

Type (Arial; hierarchy through size and weight only, never uppercase or letter-spaced labels):

| Role | Size / weight | Token |
|---|---|---|
| Page title (`h2` in `.page-header`) | 22px / 700, line-height 1.25 (20px on mobile) | `--font_size_header` |
| Stat value | 24px / 700, tabular | `--font_size_24` |
| Modal title | 18px / 600 | `--font_size_18` |
| Section / card title, topbar greeting | 16px / 600 | `--font_size_16` |
| Body, controls, table cells | 14px / 400, line-height 1.5 | `--font_size_14` |
| Dense secondary text, IDs | 13px | `--font_size_13` |
| Field labels, table headers, chips (600); hints (400) | 12px | `--font_size_12` |
| Legal / version only | 11px | `--font_size_11` |

Weights `--font_weight_400/500/600/700`; line heights `--line_height_tight` (1.25), `--line_height_snug` (1.4), `--line_height_base` (1.5). Amounts, counts and dates in tables and stats use tabular figures; amount columns are right aligned; IDs are mono 13px.

Shape, elevation, spacing, sizes, focus and motion:

- **Radius by hierarchy**: `--radius_sm` 6px controls (buttons, inputs, selects, small tags); `--radius_md` 8px surfaces (cards, tables, filter bar, banners, dropdown panels); `--radius_lg` 12px overlays (modal, drawer edge); `--radius_pill` chips and status badges.
- **Elevation**: surfaces at rest have no shadow (cards, tables, stats tiles, filter bar). Only floating things get one: `--shadow_sm` sticky headers, `--shadow_md` dropdowns and popovers, `--shadow_lg` modals, drawers and toasts.
- **Spacing** (4px scale): `--spacing-xs` 4, `--spacing-6` 6 (label to control), `--spacing-sm` 8, `--spacing-12` 12, `--spacing-md` 16, `--spacing-20` 20 (card body), `--spacing-lg` 24 (between page blocks), `--spacing-xl` 32, `--spacing-2xl` 48. The same values exist as SCSS variables in `src/styles/_variables.scss`.
- **Control heights**: `--control_height` 36px for inputs, selects, date pickers, search bars and buttons; `--control_height_sm` 30px in tables, dense toolbars and quick-range chips; `--control_height_lg` 42px on auth forms only. Controls in one row have the same height.
- **Focus**: every interactive element shows a visible `:focus-visible` state: `--focus_ring` (plus a primary border on controls), `--focus_ring_warning` on invalid fields, `--focus_ring_inverse` on navy, `--focus_ring_inset` inside clipped containers (dropdown options, scroll areas). A zero-specificity outline in `styles.scss` covers anything that styles no focus of its own.
- **Motion**: `--transition_fast` 120ms (hover, press), `--transition_base` 200ms (open, close). No entrance animations on page load; `prefers-reduced-motion` is honoured globally.
- **Shell and layers**: `--sidebar_width` 248px, `--sidebar_collapsed_width` 64px, `--topbar_height` 56px, `--page_max_width` 1680px; `--z_topbar` < `--z_sidebar` < `--z_dropdown` < `--z_drawer` < `--z_dialog` < `--z_snackbar`.

### 2.2 Copy and UI conventions

- **Sentence case** for page titles, tab labels, dialog titles, buttons, field labels, table headers and menu items ("New settlement", "Reset"), acronyms kept (BIN, KYC, SMTP, MID, ID, IP, OTP, UPI, P&L, SL). Buttons start with a verb. No colon at the end of a label (`PfControlBase` drops one anyway), no "!" in UI copy, no hyphenated labels like "New-Settlement".
- **Page subtitles** are one line without a full stop. An ID belongs in the mono subtitle (`[subtitleMono]="true"`), not in the title; titles and card titles are words ("Transaction"). In prose and list values, put the ID part in mono with `overflow-wrap: anywhere` (`.text-id` / `mono-id`) and keep a copy button on the same line as its value.
- **Filter bars**: every control has a visible label (12px/600); no placeholder-only filters; placeholders never end with "...". An empty date picker shows "Select date". The reset button reads "Reset" everywhere.
- **Button order in `.filter-actions`**, left to right: Reset (`ghost`), Advanced search / Export (`secondary`; CSV and PDF may be two secondary buttons), then Search or Apply (`primary`, last). One primary per bar. Export lives here, never in a row of its own.
- **Button order in `.page-actions`**, left to right: refresh (`ghost`, icon only) first, then secondary actions, then the primary action last. An "Add ..." action that belongs to one tab goes in the page header or in a `.table-toolbar` above the table, never in the filter bar.
- **Apply / Search are never disabled by a background refresh**: do not bind `[loading]` on a filter bar's Apply or Search button, because the user must be able to re-apply with corrected filters (requests go through `switchMap`). Show the loading state on the table or section instead.
- **Dates**: one display format app-wide, browser time zone, 24h: `dd MMM yyyy, HH:mm` ("22 Dec 2026, 14:05"); `dd MMM yyyy` for a day; seconds (`dd MMM yyyy, HH:mm:ss`) only where they matter (audit and activity details). In templates use the `pfDate` pipe (`'datetime'` default, `'date'`, `'seconds'`, `'relative'`); in TypeScript `formatDisplayDateTime`, `formatDisplayDate`, `formatDisplayDateTimeSeconds` (`shared/utils/date.util.ts`, constants `DEFAULT_DATE_TIME_FORMAT`, `DEFAULT_DATE_FORMAT`, `PRECISE_DATE_TIME_FORMAT`). Never ISO strings, `toLocaleString()` or locale defaults in the UI; CSV / PDF exports may keep their own formats. `pf-date-picker` shows its value in the same format.
- **Quick-range chips** come from the shared `DATE_PRESETS` (`shared/utils/date-presets.util.ts`). A page whose default is no date range adds an "All time" chip, selected while no dates are set (webhook deliveries).
- **Status colours**: failed / down = navy badge; warnings, suspended, retrying and invalid fields = amber; destructive buttons and bulk deletes ("Delete all matching (n)") = `warning` variant.
- **Sidebar text**: menu items show display labels that match the page titles; the permission strings never change (section 9).

---

## 3. Page layout standard

Every page, top to bottom: header, optional tabs or quick-range chips, filter bar, table (or content), pagination. Content is left aligned; the page container separates blocks by 24px (16px on mobile).

```html
<div class="page-container">
  <!-- 1. Header: title, one-line subtitle, actions: refresh first, primary last (write actions only when canWrite) -->
  <pf-page-header title="Transactions" subtitle="Search, monitor and manage payment transactions">
    <pf-button page-actions icon="refresh" variant="ghost" ariaLabel="Refresh" (clicked)="reload()"></pf-button>
    @if (canWrite()) {
      <pf-button page-actions label="New test payment" icon="plus" (clicked)="create()"></pf-button>
    }
  </pf-page-header>

  <!-- 2. Filters: every control labelled; actions Reset, secondary, primary last -->
  <form class="filters-section" [formGroup]="filters">
    <pf-search-bar class="filter-grow" formControlName="q" label="Search" placeholder="Payment ID, order ID or email" (search)="apply()"></pf-search-bar>
    <pf-multi-select formControlName="status" label="Status" placeholder="All statuses" [options]="statusOptions"></pf-multi-select>
    <pf-date-picker formControlName="from" label="From date" placeholder="Select date"></pf-date-picker>
    <div class="filter-actions">
      <pf-button label="Reset" variant="ghost" (clicked)="reset()"></pf-button>
      <pf-button label="Export" icon="download" variant="secondary" (clicked)="export()"></pf-button>
      <pf-button label="Search" (clicked)="apply()"></pf-button>   <!-- no [loading] here -->
    </div>
  </form>

  <!-- 3. Table (with its pagination) -->
  <pf-table
    [columns]="columns" [data]="rows()" [actions]="actions" [loading]="loading()"
    [pagination]="pagination()" [sort]="query().sort" [rowClickable]="true"
    emptyMessage="No payments match these filters"
    (rowSelected)="open($event)" (actionClicked)="onAction($event)"
    (pageChange)="onPage($event)" (sortChange)="onSort($event)">
  </pf-table>
</div>
```

If a list is not rendered by pf-table, put the paginator in the standard wrapper:

```html
<div class="pagination-wrapper"><pf-pagination [pagination]="pagination()" (pageChange)="onPage($event)"></pf-pagination></div>
```

The global layout classes and the mixins are listed in 3.2 and 3.3. Features use them and do not re-implement them.

Detail pages: `pf-page-header` with `backLink` (and `backQueryParams` to reopen a tab) and `breadcrumbs`, the ID in a mono subtitle (`[subtitleMono]="true"`), a status `pf-badge` in the `page-title-extra` slot, then `pf-card`s holding `pf-list-view`, `pf-tabs`, `pf-timeline`, `pf-table`, `pf-json-viewer`. Create / edit forms open in a `pf-drawer` or `pf-modal` (form id + submit button in the footer with `form="<id>"`).

### 3.1 Typical list page (component + service)

```ts
// transactions/transactions.service.ts
@Injectable({ providedIn: 'root' })
export class TransactionsService {
  private readonly api = inject(ApiService);

  list(query: PaymentListQuery): Observable<ApiResponse<Payment[]>> {
    return this.api.get<Payment[]>('payments', query);
  }
}

// transactions/transactions.component.ts
export class TransactionsComponent implements OnInit {
  private readonly service = inject(TransactionsService);
  protected readonly userService = inject(UserService);
  private readonly simpleAccess = inject(SimpleAccessService);

  protected readonly loading = signal(false);
  protected readonly rows = signal<Payment[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  protected readonly query = signal<PaymentListQuery>({ page: 1, limit: DEFAULT_PAGE_SIZE, sort: '-createdAt' });
  protected readonly canWrite = computed(() => this.simpleAccess.can(MENU_PERMISSIONS.transactions, 'Edit'));

  protected readonly columns: PfTableColumn<Payment>[] = [
    { key: 'id', label: 'Payment', type: 'code', copyable: true, subKey: 'orderId', subMono: true, link: (row) => ['/transactions', 'pageview', row.id] },
    { key: 'amount', label: 'Amount', type: 'money', sortable: true },
    { key: 'status', label: 'Status', type: 'badge', badgeDomain: 'payment' },
    { key: 'gatewayCode', label: 'Acquirer', format: (row) => gatewayLabel(row.gatewayCode), hideOn: 'mobile' },
    { key: 'createdAt', label: 'Created', type: 'date', sortable: true },
  ];

  ngOnInit(): void { this.load(); }

  protected load(): void {
    this.loading.set(true);
    this.service.list(this.query()).pipe(finalize(() => this.loading.set(false))).subscribe({
      next: (response) => { this.rows.set(response.data); this.pagination.set(response.pagination ?? null); },
      error: () => this.rows.set([]),          // the interceptor already showed the message
    });
  }

  protected onPage(event: PageChangeEvent): void { this.query.update((q) => ({ ...q, ...event })); this.load(); }
  protected onSort(sort: string): void { this.query.update((q) => ({ ...q, sort, page: 1 })); this.load(); }
}
```

Merchant context: when an admin picks another merchant in the top bar, the shell **re-creates the current page** (LayoutComponent), so `ngOnInit` runs again and the request carries the new `X-Merchant-Id`. Pages do not need to listen for the change. Use `userService.isAllMerchants()` to show a Merchant column when an admin is looking at all merchants, and show a `pf-notification-banner` ("Select a merchant") before actions that need one (`400 MERCHANT_REQUIRED`).

Polling (payment detail while `PENDING`, reconciliation report while `QUEUED` / `RUNNING`, gateway health): `timer(0, environment.pollIntervalMs)` + `switchMap` + `takeWhile` + `takeUntilDestroyed()` inside the feature service or component; stop polling once the state is final.

### 3.2 Global layout classes (`src/styles.scss`)

| Class | What it does |
|---|---|
| `.page-container` | The page: flex column, 24px gap between blocks, padding 24px 32px 32px (24px on tablet, 16px and a 16px gap on mobile), `max-width: var(--page_max_width)` |
| `.page-header` | Rendered by pf-page-header: `h2` title and `.page-subtitle` (14px muted, 4px below) on the left, `.page-actions` on the right, centred on the title's first line. A min-height keeps the header the same height with or without actions. On mobile labelled actions go full width under the title; icon-only actions stay beside it |
| `.filters-section` | The filter bar: a grid `repeat(auto-fill, minmax(200px, 1fr))`, gap 16px, `align-items: start` (fields line up even when one has a hint), padding 16px, `--neutral_25` background, 1px border, radius md. One column on mobile |
| `.filter-grow` | A filter that spans two columns (a search bar); one column on mobile |
| `.filter-actions` | The bar's buttons on their own full row (`grid-column: 1 / -1`), right aligned, gap 8px, wrapping. On mobile each labelled button grows to fill the row |
| `.filter-actions--inline` | Add to `.filter-actions` in short bars (two or three filters and Reset): the actions take the remaining tracks of the last filter row, lined up with the controls, instead of a row of their own. At most two buttons |
| `.table-toolbar` | Row directly above a table: `.table-toolbar__text` (count or hint, 13px muted) on the left, `.table-toolbar__actions` (tab-specific "Add ..." buttons) on the right; on mobile the actions go full width under the text |
| `.pagination-wrapper` | Wrapper of a pf-pagination that is not rendered by pf-table; sits 8px under its table |
| `.form-grid` | Form fields in a grid `repeat(auto-fit, minmax(260px, 1fr))`, gap 16px; one column on mobile. `.form-grid-full` on a child spans the whole row |
| `.form-grid--2` | Add to `.form-grid` for exactly two equal columns from 768px up (paired fields) |
| `.form-actions` | Form buttons right aligned, primary last (rightmost); on mobile stacked full width with the primary on top |
| `.stats-grid` | KPI tiles (`pf-stats-widget`): `auto-fit, minmax(210px, 1fr)`, gap 16px; one column on mobile |
| `.card-grid` | Cards: `auto-fit, minmax(min(340px, 100%), 1fr)`, gap 16px; one column on mobile |
| `.section-title` | 16px / 600 title of a block that has no pf-card header |
| `.pf-field`, `.pf-field__label`, `.pf-field__hint`, `.pf-field__required`, `.pf-field__footer`, `.pf-field__counter` | The form-field shell every pf- form control renders (label 12px/600 above, 6px gap, hint 12px below) |

Utilities: `.text-muted`, `.text-strong`, `.text-success`, `.text-warning`, `.text-right`, `.text-nowrap`, `.tabular-nums`, `.text-amount` (tabular, right aligned, no wrap), `.text-id` / `.mono` (mono 13px; `.text-id` also wraps anywhere), `.truncate`, `.scroll-x`, `.scroll-x-fade`, `.visually-hidden`, `.hide-on-mobile`, `.show-on-mobile`, `.pf-skeleton`. Set by the shell and overlays: `.pf-scroll-locked` (modal / drawer open), `.pf-nav-locked` (off-canvas menu open).

```html
<div class="table-toolbar">
  <p class="table-toolbar__text">12 debit cards</p>
  <div class="table-toolbar__actions"><pf-button label="Add debit card" icon="plus" (clicked)="add()"></pf-button></div>
</div>
```

### 3.3 Mixins (`src/styles/_mixins.scss`)

Use from any component stylesheet with `@use 'mixins' as *;`. Breakpoints come from `src/styles/_variables.scss` (576 / 768 / 992 / 1200).

| Mixin | Use |
|---|---|
| `mobile` | styles below 768px |
| `above-mobile` | styles from 768px up |
| `tablet` | 768px to 991px only |
| `desktop` | from 992px up |
| `below-desktop` | below 992px (off-canvas menu range) |
| `wide` | from 1200px up |
| `focus-ring` | standard keyboard focus (`--focus_ring`) on a custom interactive element |
| `focus-ring-inverse` | focus on navy (sidebar, toasts) |
| `focus-ring-inset` | focus drawn inside the element (options in dropdowns, rows in clipped scroll areas) |
| `truncate` | one line with an ellipsis |
| `visually-hidden` | hidden but read by screen readers |
| `button-reset` | strip a native `<button>` before styling it (shared components only) |
| `list-reset` | strip a `<ul>` / `<ol>` used for layout |
| `surface` | resting surface: white, 1px border, radius md, no shadow |
| `card-surface` | older name of `surface`, kept for existing callers |
| `floating-surface($elevation: md, $radius: var(--radius_md))` | dropdowns and popovers (`md`) or drawers and toasts (`lg`); pass `var(--radius_lg)` for modals |
| `dropdown-option($selected: '.is-selected')` | one 36px option row in a dropdown panel: neutral hover, selected row (that class or `aria-selected`) in primary 600 |
| `scroll-x` | one row that scrolls sideways inside itself with the scrollbar hidden (tab bars, chip rows, toolbars) |
| `scroll-x-fade` | `scroll-x` plus an edge fade on the side with more content (takes the element's `animation` property) |
| `tabular` | tabular figures for numbers in columns |
| `amount` | money: tabular, right aligned, no wrap |
| `mono-id` | IDs and codes: mono 13px, wraps anywhere instead of widening its container |
| `label-text` | 12px / 600 sentence-case label (field labels, table headers) |
| `field-shell`, `field-label`, `field-control`, `field-invalid`, `field-hint` | the form-field parts used by the pf- form controls; use them for a custom control so it matches (36px, radius sm, amber border and ring when invalid) |

---

## 4. Routes and permissions

Two label sets, one access model (no API change):

- `PAGE_PERMISSIONS` (`app.permissions.ts`): the API matrix pairs from `payflow-server/src/types/permissions.js`. `GET /core/auth/me` returns `canView` / `canWrite` per pair. KEEP IN SYNC: every value equals an entry of `permissions.js` character for character.
- `MENU_PERMISSIONS` (`app.permissions.ts`): the sidebar parent / child labels (`Dashboard / Payin Dashboard`, `Payments / Reconcillation`, `Configurations / Acquirer Configuration` ...). Routes carry them as `data.permission`; pages ask with them.
- `SIDE_MENU` (`layouts/sidebar/side-access.config.ts`): the static menu tree. Each child has `route`, `activeMatch?`, `availableAccess` and the API entries that decide it (`viewPermission`, `writePermission?`). KEEP IN SYNC: each parent / child label pair equals a `MENU_PERMISSIONS` value (a unit test checks it). These labels are permission keys, not display text: never change them to fix wording. The sidebar shows `menuDisplayLabel(label, parentLabel)` instead (section 9).
- `SimpleAccessService` builds the user's tree: a child is kept when `canViewPage(viewPermission)`; its access is `'View'`, `'Export'` when viewable, `'Edit'` / `'Delete'` only with `canWritePage(writePermission ?? viewPermission)`.
- `adminPermissionGuard`: no `data.permission` / `data.roles` -> allowed. A menu pair needs `'View'` on that menu child; a pair that is not in the menu falls back to `userService.canView` (so sub-routes may use `PAGE_PERMISSIONS.testPayment`, `PAGE_PERMISSIONS.webhookDeliveries`). `data.roles` still restricts roles. Refused -> `/auth/login?reason=unauthorized` (guestGuard lets `unauthorized`, `expired` and `password-changed` through while the session lives). No session -> `/auth/login`.

In a page:

```ts
private readonly simpleAccess = inject(SimpleAccessService);
protected readonly canEdit = computed(() => this.simpleAccess.can(MENU_PERMISSIONS.transactions, 'Edit'));
protected readonly canExport = computed(() => this.simpleAccess.can(MENU_PERMISSIONS.transactions, 'Export'));
// VePay style, also available:
this.simpleAccess.getData('Payments', 'Transactions').subscribe((child) => this.editAccess.set(child?.access.includes('Edit') ?? false));
// API entries without a menu child:
protected readonly canReplay = this.userService.canWritePage(PAGE_PERMISSIONS.webhookDeliveries);
```

API matrix (what the access above resolves to):

| Key | parentLabel / childLabel | View | Write |
|---|---|---|---|
| dashboard | Dashboard / Overview | all | - |
| transactions | Payments / Transactions | all | super_admin, admin, merchant |
| testPayment | Payments / Test Payment | all | same |
| refunds | Payments / Refunds | all | all |
| gatewayConfig | Gateways / Gateways | staff | super_admin |
| gatewayPerformance | Gateways / Performance | staff | - |
| webhooks, webhookDeliveries | Webhooks / Endpoints, Deliveries | all | all |
| ledger, ledgerTransactions | Ledger / Balances, Transactions | all | - |
| settlements, reconciliation | Reconciliation / Settlements, Reports | staff | super_admin |
| settings, paymentConfiguration | Settings / Merchant Profile, Payment Configuration | all | staff |
| users | Settings / Users | staff | staff (staff users: super_admin only) |
| merchants | Admin / Merchants | staff | staff |
| activityLog | Admin / Activity Log | staff | - |
| (ported pages) | the menu labels themselves, e.g. Status Codes / Status Codes List | staff | staff; super_admin only for SMTP Configuration |

`staff` = super_admin and admin.

---

## 5. Shared services (`src/app/shared/services`, barrel `index.ts`)

### ApiService (`api.service.ts`)

| Method | Returns |
|---|---|
| `get<T>(endpoint, params?, options?)` | `Observable<ApiResponse<T>>` |
| `post<T>(endpoint, body?, options?)` | `Observable<ApiResponse<T>>` |
| `put<T>(endpoint, body?, options?)` | `Observable<ApiResponse<T>>` |
| `patch<T>(endpoint, body?, options?)` | `Observable<ApiResponse<T>>` |
| `delete<T>(endpoint, params?, options?)` | `Observable<ApiResponse<T>>` |
| `getBlob(endpoint, params?, options?)` | `Observable<Blob>`: raw bytes of an endpoint that answers with a file, not the envelope (payment method logos); fails with an `ApiError` |
| `loading` (signal), `loading$` | true while any request runs (drives the top progress bar) |
| `ApiService.buildParams(object)` | skips `undefined` / `null` / `''` / `[]`, joins arrays with commas (multi-value filters), `Date` -> ISO |
| `ApiService.toApiError(unknown)` | converts anything into an `ApiError` |
| `toData<T>()` (operator) | `api.get<Payment>('payments/x').pipe(toData())` -> `Observable<Payment>` |

`endpoint` is relative to `environment.apiUrl` (`http://localhost:4000/core`), e.g. `'payments'`, `` `payments/${id}/capture` ``. `ApiResponse<T>` = `{ status, message, data: T, error, pagination? }` (`common.model.ts`).

`ApiRequestOptions`: `idempotencyKey` (sent as `Idempotency-Key`), `skipErrorToast` (you render the error), `headers`, `timeoutMs`, `skipMerchantScope` (do not send the admin's `X-Merchant-Id`), `skipAuth`, `skipAuthRefresh`.

Errors are `ApiError` (exported from `api.service.ts`): `message` (safe to show), `status`, `code` (`VALIDATION_ERROR`, `INVALID_PAYMENT_STATE` ...), `type`, `details`, `requestId`, `issues` (validation issues), `isValidation`, `isNetwork`. Show `requestId` in error banners for 5xx.

### AuthInterceptor (already registered)

Adds `Authorization: Bearer`, adds `X-Merchant-Id` for an admin with a selected merchant, refreshes the session once on `401 TOKEN_EXPIRED / INVALID_TOKEN` and retries, signs out on refresh failure and on `403 USER_DISABLED / MERCHANT_SUSPENDED`, and shows every other failure in the snackbar (unless `skipErrorToast`).

### AuthService (`auth.service.ts`)

`login(LoginRequest)`, `refreshSession()`, `loadProfile()`, `ensureSession()`, `changePassword(ChangePasswordRequest)`, `logout(reason?)` (`'expired' | 'unauthorized' | 'password-changed' | ...`: the login page gets `?reason=`; e.g. `auth.logout('password-changed').subscribe()`), `signOutLocally(reason?, returnUrl?)`, `isAuthenticated()`, `getAccessToken()`, `getRefreshToken()`. Feature pages rarely need it.

### UserService (`user.service.ts`) - who is signed in

Signals: `user`, `role`, `isStaff` (super_admin + admin), `isSuperAdmin`, `isLoggedIn`, `permissions`, `merchant` (own merchant, null for staff), `selectedMerchantId` (staff selection), `activeMerchantId` (scope of every request; null = staff on all merchants), `isAllMerchants`, `activeMerchantName`, `merchants`, `merchantOptions`, `merchantsLoading`.
Methods: `canView(parent, child)`, `canWrite(parent, child)`, `canViewPage(PAGE_PERMISSIONS.x)`, `canWritePage(PAGE_PERMISSIONS.x)`, `hasRole(...roles)`, `selectMerchant(id | null)`, `loadMerchants()`.

### SimpleAccessService (`simple-access.service.ts`) - menu and page access

`access` (signal) / `userAccess$` (BehaviorSubject stream): `SimpleUserAccess | null` (`shared/models/access.model.ts`). `loadUserAccess()`, `getCurrentUserAccess()`, `getData(parentLabel, childLabel)` (Observable of `ComponentAccessChild | null`), `findChild(parentLabel, childLabel)`, `can(MENU_PERMISSIONS.x, 'View' | 'Edit' | 'Delete' | 'Export')` (synchronous, signal-reactive: use it in `computed()`), `isMenuEntry(pair)`, `active` (signal: the menu pair of the current URL). Sidebar only: `updateMenuVisibilityByRoute(url)`, `toggleParent(label)`, `collapseAll()`.

### GatewayOptionsService (`gateway-options.service.ts`) - acquirer pickers

`list()` (`GET /gateways/options`, quiet: `{ code, name, enabled }` in priority order, every role), `listOrEmpty()` (empty list on failure), `selectOptions(options, inactiveSuffix = '(suspended)')`, `loadSelectOptions(inactiveSuffix?)`. Feature services call it instead of wrapping the endpoint themselves.

### IdleTimeoutService (`idle-timeout.service.ts`)

`start()` / `stop()`; AppComponent runs it on every page outside `/auth`. After `environment.idleTimeoutMinutes` (15) without input it calls `AuthService.logout('expired')` (login page with `?reason=expired`).

### ToasterService (`toaster.service.ts`)

`success(message, { title?, detail?, duration? })`, `info(...)`, `warning(...)`, `error(...)` (amber, never red), `dismiss(id)`, `clear()`. Rendered by the single `<pf-snackbar>` in the root component. Show the API's `message` after a successful mutation.

### DialogService (`dialog.service.ts`)

```ts
const confirmed = await this.dialog.confirm({
  title: 'Revoke API key', message: 'Requests using this key will fail at once.',
  confirmLabel: 'Revoke', tone: 'warning',          // icon optional
});
if (!confirmed) return;
```

### StorageService (`storage.service.ts`)

Typed `get<T>(key)`, `set(key, value)`, `remove(key)`, `has(key)`, `clear()` over localStorage / sessionStorage (namespaced `payflow.`). Keys used by the shell: `StorageKeys`.

---

## 6. Models (`src/app/shared/models`, barrel `index.ts`)

Typed interfaces for every resource of CONTRACT sections 13-14 (field names exactly as the API returns them; dates are ISO strings; money is `number` minor units).

| File | Main types |
|---|---|
| `common.model.ts` | `ApiResponse<T>`, `Pagination`, `ApiErrorBody`, `ApiValidationIssue`, `ListQuery`, `PageChangeEvent`, `SelectOption<T>`, `Currency`, `PaymentMethod`, `CardNetwork`, `CaptureMode`, `ActorRef`, `Metadata`, `JsonValue`; constants `CURRENCIES`, `PAYMENT_METHODS`, `CARD_NETWORKS`, `DEFAULT_PAGE_SIZE`, `PAGE_SIZE_OPTIONS`, `CURRENCY_OPTIONS`, `PAYMENT_METHOD_OPTIONS`, `CARD_NETWORK_OPTIONS` |
| `auth.model.ts` | `User`, `UserRole`, `UserStatus`, `AuthSession`, `AuthProfile`, `AuthTokens`, `Permission`, `RoutePermission`, `SessionMerchant`, `LoginRequest`, `ChangePasswordRequest`, `CreateUserRequest`, `UpdateUserRequest`, `ResetUserPasswordRequest`, `UserListQuery`; `ROLE_LABELS`, `USER_STATUS_LABELS` (DISABLED reads "Suspended"), `USER_ROLES`, `STAFF_ROLES`, `MERCHANT_ROLES`, `PASSWORD_PATTERN`, `PASSWORD_HINT` (`UserListQuery.role` takes one role or an array, sent comma separated) |
| `merchant.model.ts` | `Merchant`, `MerchantSettings` (+ routing / pricing / limits parts; `allowPayin` is read only here, written with the acquirers), `MerchantAcquirer`, `MerchantAcquirers`, `MerchantAcquirerInput`, `ReplaceMerchantAcquirersRequest`, `MerchantPaymentMethods`, `MerchantMethodSelection` (`'all'` or codes), `ReplaceMerchantPaymentMethodsRequest` (BANK SERVICES; `MerchantSettings.paymentMethods` is read only here), `CreateMerchantRequest`, `UpdateMerchantRequest`, `UpdateMerchantStatusRequest`, `UpdateMerchantSettingsRequest`, `MerchantListQuery`; **also** `ActivityLog`, `ActivityActor`, `ActivityResourceType`, `ActivityLogListQuery` |
| `gateway.model.ts` | `Gateway`, `GatewayFees`, `GatewayFee`, `GatewayLimits`, `GatewayConfiguration` (credential flags only, never a secret), `GatewayHealth`, `GatewayCircuit`, `HealthStatus`, `CircuitState`, `UpdateGatewayRequest`, `GatewayHealthCheckResult`, `GatewayMetrics` (+ totals / byMethod / series), `GatewayMetricsQuery`, `GatewayDowntime`, `GatewayTransaction`, `GatewayOption`, query types; credential fields: `GatewayCredentialField`; integration info and status mapping: `GatewayIntegration`, `GatewayAcquirerStatusCode`, `GatewayStatusMapping`, `GatewayStatusMappingRow`, `ReplaceGatewayStatusMappingRequest`; services: `GatewayServices`, `GatewayServiceMethod`, `GatewayServicesResponse`, `GatewayServiceMethodInput`, `UpdateGatewayServicesRequest` |
| `status-code.model.ts` | `StatusCode`, `StatusCodeListQuery`, `StatusCodeSort`, `CreateStatusCodeRequest`, `UpdateStatusCodeRequest`, `StatusCodeOption` |
| `routing.model.ts` | `RoutingRule`, `RoutingRuleInput`, `RoutingRuleConditions`, `RoutingStrategy` (`'PRIORITY'`), `RoutingSource`, `RoutingSimulationRequest`, `RoutingDecision` (`strategy` / `source` typed `string`: stored decisions may be retired values), `RoutingCandidate`, `RoutingRejection`; `ROUTING_REJECTION_LABELS`, `routingStrategyLabel()`, `routingSourceLabel()` |
| `payment.model.ts` | `Payment`, `PaymentDetail` (+ attempts, events, refunds), `Chargeback` / `CreateChargebackRequest` / `ResolveChargebackRequest`, `ChangePaymentStatusRequest` (`ManualCloseStatus`), `PaymentAttempt`, `PaymentEvent`, `Refund`, `RefundDetail`, `PaymentStatus`, `RefundStatus`, `AttemptStatus`, `PaymentFailure`, `PaymentNextAction` (hosted checkout link), `PaidMethod` (`Payment.paidMethod`: the method actually paid, CONTRACT 8.8; shown as "Paid With" in the transaction view), `PaymentEventType` (incl. `CHECKOUT_METHODS_UNRESTRICTED` and `PAID_METHOD_MISMATCH`, warning tone in the order journey), `CreatePaymentRequest`, `CapturePaymentRequest`, `CancelPaymentRequest`, `CreateRefundRequest`, `PaymentListQuery`, `RefundListQuery`; `PAYMENT_STATUSES`, `REFUND_STATUSES`, `REFUNDABLE_PAYMENT_STATUSES`, `TERMINAL_PAYMENT_STATUSES` |
| `webhook.model.ts` | `WebhookEndpoint`, `WebhookDelivery`, `WebhookDeliveryAttempt`, `WebhookEventPayload`, `WebhookEventTypeInfo`, `InboundGatewayEvent`, create / update / query types; `SUBSCRIBABLE_WEBHOOK_EVENT_TYPES`, `WEBHOOK_ALL_EVENTS`, `WEBHOOK_DELIVERY_STATUSES` |
| `ledger.model.ts` | `LedgerAccount`, `LedgerTransaction`, `LedgerLine`, `LedgerEntry`, `MerchantBalance`, `TrialBalance`, query types; `LEDGER_ACCOUNT_KINDS`, `LEDGER_TXN_TYPES` |
| `settlement.model.ts` | `Settlement`, `SettlementItem`, `PendingSettlement`, `GenerateSettlementRequest`, query types |
| `reconciliation.model.ts` | `ReconciliationReport`, `ReconciliationSummary`, `Discrepancy`, `RunReconciliationRequest`, `UpdateDiscrepancyRequest`, `InjectDiscrepancyRequest`, query types; `DISCREPANCY_TYPES`, `DISCREPANCY_SEVERITIES`, `DISCREPANCY_STATUSES`, `SIMULATOR_ANOMALY_TYPES`, `ACTIVE_RECON_STATUSES` |
| `payment-method-master.model.ts` | `PaymentMethodKind`, `PaymentMethodCardType`, `PaymentMethodMaster`, `PaymentMethodOption`, `CreatePaymentMethodBody`, `UpdatePaymentMethodBody`, `PaymentMethodListQuery`, `BinRange`, `CreateBinRangeBody`, `UpdateBinRangeBody`, `BinRangeListQuery`, `BinUploadResult`, `BinRangeOverlapDetails`; `PAYMENT_METHOD_KINDS` |
| `dashboard.model.ts` | `DashboardOverview`, `DashboardTimeseriesPoint`, `DashboardGatewayStat`, `DashboardMethodStat`, `DashboardFailureStat`, `DashboardSystem`, `JobQueueStats`, `DashboardQuery`, `DashboardTimeseriesQuery` |

---

## 7. Pipes and utilities

Pipes (`shared/pipes`, standalone): `{{ amount | pfMoney: currency }}` (`₹5,000.00`; third argument `'compact'` -> `₹61.2L`), `{{ iso | pfDate }}` (`'datetime'` default -> `31 Jan 2026, 15:00`, `'date'` -> `31 Jan 2026`, `'seconds'` (or the older name `'precise'`) -> `31 Jan 2026, 15:00:07`, `'relative'` -> `3 minutes ago`; it also takes any Angular format, but the UI keeps the one display format of section 2.2).

Utilities (`shared/utils`, barrel `index.ts`):

| Function | Use |
|---|---|
| `formatMoney(minor, currency)`, `formatMoneyCompact(...)` | money text |
| `toMinorUnits('5,000.50')` -> `500050` / null, `fromMinorUnits(500050)` -> `'5000.50'` | amount inputs (decimal-string based, no float maths) |
| `formatBps(200)` -> `2.00%`, `formatPercent(0.9412)` -> `94.1%`, `formatNumber(n)` | rates, counts |
| `formatDisplayDateTime(iso)`, `formatDisplayDate(iso)`, `formatDisplayDateTimeSeconds(iso)`; `DEFAULT_DATE_TIME_FORMAT` (`dd MMM yyyy, HH:mm`), `DEFAULT_DATE_FORMAT`, `PRECISE_DATE_TIME_FORMAT` | display dates in TypeScript (same output as `pfDate`) |
| `formatDateTime(value, format?)`, `formatRelativeTime`, `formatDuration(ms)` | lower-level date text, relative times, durations |
| `toIsoStartOfDay('2026-01-31')`, `toIsoEndOfDayExclusive(...)`, `toIsoDateTime(...)` | `from` / `to` filters and pf-date-picker values |
| `DATE_PRESETS` (Today, Yesterday, Weekly, This month, Last month, Custom), `presetRangeValues(key)` -> `{ from, to }` picker values, `presetRange(key)` -> local-midnight Dates, `istTodayValue()` / `istToday()` | quick-range chips (build them from these presets, not a local list; add an "All time" chip in the page when no range is the default) and the pickers' `[max]` (IST calendar days) |
| `toApiRange(from, to)` -> `{ from, to }` ISO or null, `validateDateRange(from, to)` -> message or null, `rangeDays(from, to)` | `from` (IST start, inclusive) / `to` (start of the next IST day, capped at now, exclusive) |
| `toCsv(rows, [{ key, label, format? }])`, `csvCell(value)`, `downloadFile(name, content, mime?)` | client-side CSV export (RFC 4180, formula-safe, UTF-8 BOM) |
| `applyServerIssues(form, error.issues)` | puts `error.details.issues[]` under the matching fields; returns the unmatched issues (show them in a banner) |
| `revealErrors(form)` | mark all touched on submit |
| `amountValidator` (major units, at most 2 decimals, key `amount`), `percentValidator` (0-100, 2 decimals) | amount / percentage inputs (empty passes: pair with `Validators.required`) |
| `paginateRows(rows, page, limit)` -> `{ rows, pagination }` | client-side paging of a list held in memory |
| `generatePassword(length?, rules?)`, `STAFF_PASSWORD_RULES`, `MERCHANT_PASSWORD_RULES`, `checkPassword(value, rules)`, `passwordRulesValidator(rules)`, `PASSWORD_MAX_LENGTH` | user forms: strong password generator (CSPRNG) and the live checklist (`pf-password-checklist`) |
| `buildUserListParams`, `canManageUser`, `runSequentialDeletes`, `deleteOutcome`, `deleteConfirmation`, `pageAfterDelete`, `USER_PAGE_SIZE`, `NO_PERMISSION_MESSAGES` | the two user list pages |
| `validationMessage(errors, label)` | message of a validator error |
| `newIdempotencyKey()` | one per form opening; reuse it when retrying the same submission (create payment, capture, cancel, refund) |
| `humanize('PARTIALLY_REFUNDED')`, `gatewayLabel('razorpay')`, `getByPath(obj, 'a.b')`, `compact(body)`, `uniqueId()` | text / objects |

Form submit pattern:

```ts
protected submit(): void {
  if (this.form.invalid) { revealErrors(this.form); return; }
  this.saving.set(true);
  this.service.create(this.form.getRawValue(), this.idempotencyKey).pipe(finalize(() => this.saving.set(false))).subscribe({
    next: (response) => { this.toaster.success(response.message); this.open.set(false); this.reload(); },
    error: (error: unknown) => {
      const apiError = ApiService.toApiError(error);
      const unmatched = applyServerIssues(this.form, apiError.issues);
      if (!apiError.isValidation || unmatched.length) this.formError.set(apiError.message);
    },
  });
}
```
(call the service with `{ skipErrorToast: true }` when the form shows the error itself.)

Merchant API keys are shown once: render them in a `pf-notification-banner` with a `pf-copy-button` and the sentence "Copy it now: it cannot be shown again."

---

## 8. Design system reference (`src/app/shared/components`)

Import from the barrel: `import { PfButtonComponent, PfTableComponent, PfTableColumn } from '../shared/components';` (adjust the relative path; from `modules/dashboard` it is `../../shared/components`). Every component is standalone, prefixed `pf-`, keyboard accessible, and themed by the CSS variables.

### 8.1 Form components (`forms-components/`)

All form controls work with `formControlName` / `[formControl]` **and** without forms (`[value]` + `(valueChange)`). Shared inputs (from `PfControlBase`): `label` (a trailing colon is dropped), `hint`, `placeholder`, `ariaLabel` (accessible name when there is no visible `label`, e.g. a control in a table cell or a header; falls back to the placeholder; ignored while a label is shown), `required` (also inferred from `Validators.required`), `disabled` (for use without forms; with forms use `control.disable()`), `readonly`, `error` (explicit message), `errorMessages` (per-validator overrides, e.g. `{ pattern: '4 digits' }`), `fieldId`, `value`. Shared outputs: `valueChange`, `blurred`. Validation messages appear once the control is touched, including `server` errors set by `applyServerIssues`. Every control is 36px (`size="sm"`: 30px), radius sm, with a 12px/600 label above and a 12px hint or message below; an invalid control gets an amber border, an amber focus ring and the message in amber text with a warning icon. Filter-bar controls always have a visible `label` (section 2.2).

| Selector | Extra inputs | Extra outputs | Value |
|---|---|---|---|
| `pf-input` | `type` (`text` `email` `password` `number` `url` `tel` `search`), `size` (`sm` `md`), `prefixIcon`, `prefixText`, `suffixText`, `autocomplete`, `inputmode`, `maxLength`, `min`, `max`, `step`, `monospace`, `autofocus`. `readonly` gets its own look: a flat grey box like disabled, but the text keeps full contrast, the cursor stays an arrow and keyboard focus still shows the ring (for values to read and copy) | `enterPressed` (while bound, Enter's implicit form submit is prevented, so `(enterPressed)` and `(ngSubmit)` never both run) | `string` (number type: `number \| null`) |
| `pf-select` | `options: SelectOption[]`, `allowEmpty`, `size`; `placeholder` adds an empty first entry that emits `null` | | option value (string / number / boolean) or `null` |
| `pf-multi-select` | `options`, `searchThreshold` (search box above N options, default 8), `size` | | `(string \| number)[]` in option order |
| `pf-checkbox` | `description`, `indeterminate`, `hideLabel` (keeps the label and description for screen readers but hides them, for a checkbox under a column or row header that already shows the words, e.g. permission matrices); label via `label` or content | | `boolean` |
| `pf-switch` | `description`, `size`, `labelFirst` | | `boolean` |
| `pf-text-area` | `rows`, `maxLength`, `showCount`, `monospace`, `resize` | | `string` |
| `pf-date-picker` | `mode` (`date` / `datetime`), `min`, `max`, `size`, `clearable` | | `'2026-01-31'` / `'2026-01-31T09:30'` (convert with date utils) |
| `pf-search-bar` | `debounceMs` (350), `size`; accessible name without a `label`: `ariaLabel`, then the placeholder, then "Search" | `search` (debounced, immediate on Enter, `''` on clear) | `string` |
| `pf-button` | `label`, `variant` (below), `size` (`sm` 30px, `md` 36px, `lg` 42px), `type` (`button` `submit` `reset`), `form` (id of a form outside the button), `icon`, `iconPosition`, `loading` (disables and shows a spinner), `disabled`, `fullWidth`, `ariaLabel` (required when icon-only), `title`, `pressed` | `clicked` | - |

**pf-date-picker display.** The native date input stays the real control (value, validation, keyboard, calendar, what screen readers announce). While it is not focused, a filled picker shows its value in the app's display format (`22 Dec 2026`, or `22 Dec 2026, 09:30` in `datetime` mode) over the native segments, so the browser's locale format (`12/22/2026`) never shows; an empty one shows its `placeholder` (use "Select date"). Focus brings the native segments back for typing; a `readonly` picker keeps the display format even when focused. Only one calendar icon is visible (Firefox still draws its own button, which CSS cannot hide).

**pf-button variants and their roles** (one primary per group):

| Variant | Look | Use for |
|---|---|---|
| `primary` | Vernost Blue fill, white text; hover `--color_primary_dark`, active `--color_primary_pressed` | the one main action of a page, form, dialog or filter bar (Save, Search, Create) |
| `outline` | white, `--color_primary_border` border, blue text | a secondary action that should still read as blue, e.g. "New test payment" alone in a header |
| `secondary` | white, neutral border (`--neutral_300`), navy text (no longer a navy fill) | secondary actions: Export, Advanced search, Download sample |
| `ghost` | transparent, body text, neutral hover | Reset, Cancel, icon-only refresh |
| `warning` | amber fill (`--color_warning_fill`), white text | destructive actions: Delete, Revoke, "Delete all matching (n)" |
| `link` | inline blue text, underline on hover | actions inside running text |

Disabled buttons use the disabled background, placeholder-coloured text and a not-allowed cursor (ghost and link stay transparent).
| `pf-validation-message` | `message`, or `control` + `label` + `errorMessages` | | - |
| `pf-field-group` | `legend`, `description`, `columns` (0 = auto, 1-4), `error`, `bordered` | | wraps controls in a fieldset + form grid |
| `pf-password-checklist` | `checks` (`checkPassword(value, rules)`), `heading` | | live tick list under a password field (shown by the two add-user forms, the auth reset-password page and merchant change-password) |

```html
<form [formGroup]="form" id="rule-form" (ngSubmit)="save()">
  <pf-field-group legend="Conditions" [columns]="2">
    <pf-input formControlName="amountMin" label="Minimum amount" type="number" prefixText="₹" [step]="0.01"></pf-input>
    <pf-multi-select formControlName="methods" label="Methods" [options]="methodOptions" placeholder="Any method"></pf-multi-select>
    <pf-multi-select formControlName="currencies" label="Currencies" [options]="currencyOptions" placeholder="Any currency"></pf-multi-select>
    <pf-switch formControlName="enabled" label="Enabled" description="Evaluate this rule for new payments"></pf-switch>
    <pf-text-area class="form-grid-full" formControlName="description" label="Description" [maxLength]="500"></pf-text-area>
  </pf-field-group>
</form>
```

### 8.2 Data components (`data-components/`)

**pf-table** - `PfTableComponent<T>`

| Inputs | |
|---|---|
| `columns: PfTableColumn<T>[]` (required) | see below |
| `data: T[] \| null` | rows |
| `actions: PfTableAction<T>[]` | row actions: up to `inlineActionLimit` (2) visible actions render as inline buttons (icon buttons when `icon` is set), more become a menu |
| `loading` | skeleton rows on first load, spinner over the rows on reload |
| `pagination: Pagination \| null` | renders pf-pagination under the table |
| `pageSizeOptions` | default `[10, 20, 50, 100]` |
| `sort` | current sort (`'-createdAt'`) for the header indicators |
| `rowKey` | path of the unique key (default `'id'`) |
| `rowClickable`, `activeRowKey` | clickable rows (Enter works too), highlighted row |
| `expandable` | adds an expand toggle; content from `<ng-template pfTableExpand>` |
| `emptyMessage`, `emptyDescription`, `emptyIcon` | empty state, drawn inside the table body (24px icon, a 14px/600 line, a 13px muted hint, about 160px tall): "No transactions for these filters" |
| `dense`, `caption` | compact rows (36px); accessible table name |
| `minWidth` | width before the table scrolls sideways inside its own frame (number = px, or any CSS length). Default 640px; pass `0` for 2-3 column tables that should fit a 390px screen |
| **Outputs** | `actionClicked: { action, row }`, `rowSelected: T`, `pageChange: { page, limit }`, `sortChange: string` (`'-field'` / `'field'`) |

Look: 1px frame, radius md, no shadow; header 40px, `--table_header_background`, 12px/600 sentence case; rows at least 44px, hover `--row_hover_background`, active row `--row_selected_background`; cells 10px 16px; amounts right aligned and tabular, IDs mono 13px. A wide table never widens the page: it scrolls inside its frame.

`PfTableColumn<T>`: `key` (dotted path, also the custom-template key), `label`, `type` (`text` default, `badge`, `date`, `money`, `number`, `percent`, `code`, `action`), `badgeDomain`, `badgeMapping` (`{ STATUS: 'success' }`), `currencyKey` (default `'currency'`), `currency`, `dateFormat` (`datetime` / `date` / `precise` / `relative` / Angular format), `subKey` (second line), `format(row)` (custom text), `link(row)` (router link), `copyable`, `width`, `align`, `sortable`, `sortKey`, `hideOn` (`mobile` / `tablet`), `sticky` (pins the column on the left while the table scrolls sideways, desktop only; give a px `width`, pinned columns first, not with `expandable`), `emptyText`, `mono` (monospace value; default true for `code`; only the value, not the `subKey` line), `subMono` (the `subKey` line in mono too, when it is itself an ID; default false).
`PfTableAction<T>`: `id`, `label`, `icon?`, `tone?` (`warning` for destructive), `hidden?(row)`, `disabled?(row)`, `loading?(row)` (shows a spinner on that row's action, e.g. while its detail loads; a loading action is not clickable and the other rows keep working).

CSS custom properties (set on pf-table; the min width also on any ancestor). Lengths need a unit (`0px`, not `0`):

| Property | Default | |
|---|---|---|
| `--pf-table-min-width` | 640px | same as `[minWidth]` |
| `--pf-table-border-width` | 1px | frame width |
| `--pf-table-radius` | `--radius_md` | frame radius; `--pf-table-radius-top` / `--pf-table-radius-bottom` override one edge |
| `--pf-table-edge-padding` | 16px (12px dense) | padding of the outer cells and the footer |
| `--pf-table-edge-padding-mobile` | 12px | the same below 768px |

A pf-table placed directly in a `pf-card padding="none"` body sets these itself: no frame, outer cells lined up with the card title (20px, 16px on mobile), corners rounded to the card's inner radius. Do not add `overflow: hidden` to such a card: it would clip row-action menus.

Custom cells and expanded rows are typed through `pfTableCellOf` / `pfTableExpandOf` (pass the same rows):

```html
<pf-table [columns]="columns" [data]="payments()" [expandable]="true">
  <ng-template pfTableCell="amount" [pfTableCellOf]="payments()" let-row>
    {{ row.amount | pfMoney: row.currency }}
    @if (row.amountRefunded > 0) { <small class="text-muted">refunded {{ row.amountRefunded | pfMoney: row.currency }}</small> }
  </ng-template>
  <ng-template pfTableExpand [pfTableExpandOf]="payments()" let-row>
    <pf-list-view [items]="detailItems(row)"></pf-list-view>
  </ng-template>
</pf-table>
```

**pf-chart** (echarts, loaded lazily in its own chunk): inputs `type` (`line` `area` `bar` `donut`), `ariaLabel` (required), `categories: string[]`, `series: PfChartSeries[]` (`{ name, data: (number|null)[], color?: '--chart_color_2', stack?, secondaryAxis? }`), `slices: PfChartSlice[]` (donut: `{ name, value, color? }`), `height` (280), `valueFormat` (`number` `money` `percent` `ms`), `secondaryFormat`, `currency`, `stacked`, `horizontal` (bar), `showLegend`, `loading`, `emptyMessage`. Palette = `--chart_color_1..5` in order (blue, green, amber, light blue, teal); never pass literal colours.

```html
<pf-chart type="area" ariaLabel="Captured volume per hour" valueFormat="money" [loading]="loading()"
          [categories]="hours()" [series]="[{ name: 'Captured', data: captured() }]"></pf-chart>
<pf-chart type="bar" ariaLabel="Success rate by gateway" valueFormat="percent" [horizontal]="true"
          [categories]="gatewayNames()" [series]="[{ name: 'Success rate', data: rates() }]"></pf-chart>
<pf-chart type="donut" ariaLabel="Payments by method" [slices]="methodSlices()"></pf-chart>
```

**pf-stats-widget**: `label` (required), `value`, `format` (`number` `money` `percent` `ms` `text`), `currency`, `compact`, `hint`, `icon`, `tone` (`primary` `success` `warning` `navy` `neutral`), `trend: { direction: 'up'|'down'|'flat', label, positive? }`, `loading`, `link`. Put tiles in `<div class="stats-grid">`.

**pf-timeline**: `items: PfTimelineItem[]` (`{ id?, title, description?, timestamp?, tone?, icon?, meta?, tags? }`), `loading`, `emptyMessage`, `dateFormat` (`precise`). Map PaymentEvents / delivery attempts to items in the feature service.

**pf-list-view**: `items: PfListItem[]` (`{ label, value, type?: text|money|date|code|badge|number|percent|boolean, currency?, badgeDomain?, copyable?, hint?, link?, fullWidth? }`), `columns` (1-4, collapses on small screens), `dense`, `loading`.

**pf-json-viewer**: `data` (object or JSON string), `title`, `maxHeight` (360, expandable), `copyable`, `maxChars`. Renders text only (never HTML).

### 8.3 UI components (`ui-components/`)

| Selector | Inputs | Outputs | Example |
|---|---|---|---|
| `pf-badge` | `status`, `domain` (BadgeDomain), `label`, `tone`, `icon` (drawn instead of the dot), `showIcon` (false hides that icon), `size` (`md` 22px, `sm` 20px) | | `<pf-badge [status]="p.status" domain="payment">` |
| `pf-chip` | `label` (req.), `icon`, `removable`, `selectable`, `selected`, `disabled`, `tone` (`default` `primary` `navy` `success` `warning`), `monospace` | `removed`, `toggled(boolean)` | active filters, gateway codes, quick-range chips |
| `pf-empty-state` | `title`, `description`, `icon`, `compact` (bare 24px icon, for table bodies and cards), `tone` (`default` / `warning`); actions as content. Default: 40px icon in a 64px neutral circle, title 16/600, text 14 muted | | |
| `pf-icon` | `name` (IconName, req.), `size` (18), `strokeWidth`, `label` (when meaningful), `spin` | | `<pf-icon name="refresh" [size]="16">` |
| `pf-spinner` | `size` (`sm` `md` `lg`), `label`, `overlay` (covers positioned parent), `block`, `inverse` | | |
| `pf-tooltip` | `text` (req.), `position`, `focusable`; wraps content | | `<pf-tooltip text="..."><pf-icon name="info"></pf-icon></pf-tooltip>` |
| `pf-progress-bar` | `value`, `max` (100), `label` (printed above the bar), `ariaLabel` (accessible name only, for table cells and bars next to their own text), `showValue`, `format` (`percent` / `fraction`), `tone`, `size`, `indeterminate` | | success rates, quotas |
| `pf-tabs` | `tabs: PfTab[]` (`{ id, label, icon?, count?, disabled? }`), `activeTab` (two-way `[(activeTab)]`), `ariaLabel` (default "Sections"), `orientation` (`horizontal` default / `vertical`: side list, horizontal again below 768px) | `activeTabChange` | page renders the panel with `@switch` |
| `pf-copy-button` | `value` (req.), `label`, `subject`, `toast`, `size` | `copied` | ids, secrets; keep it on the same line as its value |

**pf-tabs** details: underline tabs, 14px/600, inactive muted, active primary with a 2px bar; a divider runs under the whole bar. The horizontal bar is one row that scrolls sideways inside itself when the tabs do not fit (scrollbar hidden, the edge with more tabs fades out, the active tab scrolls into view); labels are never clipped or wrapped. The first label starts on the host's left edge. Tab buttons have the id `pf-tab-<id>`.
- Trailing action: project an element with the `pfTabsActions` attribute; it sits at the right end of the bar and the divider runs under it: `<pf-tabs [tabs]="tabs" [(activeTab)]="tab"><pf-button pfTabsActions variant="secondary" size="sm" label="Test booking" (clicked)="test()"></pf-button></pf-tabs>`.
- Density: `--pf-tabs-tab-padding` (inline padding of each tab, one length, default 12px) on pf-tabs or an ancestor: `pf-tabs { --pf-tabs-tab-padding: var(--spacing-sm); }`.

**pf-chip** has two looks. Static chips (tags, active filters): 22px pill, 12px/600, tone colours, a 6px dot when the chip has a tone and no icon. Selectable chips (`[selectable]="true"`, quick-range "Today / Yesterday ..."): 30px pill, 13px, white with a neutral border; selected = primary soft fill, primary border and text plus a check icon. `tone` does not colour a selectable chip.

**pf-badge**: a pill (22px, 12px/600, padding 0 8px) with a 6px dot in the tone colour before the label. The dot colour is the `--pf-badge-dot` custom property, set per tone. An explicit `icon` replaces the dot (for non-status labels such as "Global" or "Fallback"); the icons listed in the mapping are not drawn. Every badge has a text label, so colour is never the only cue.

Badge domains and tones (`pf-badge.mapping.ts`, `BADGE_STYLES`): `payment`, `refund`, `attempt`, `webhook-delivery`, `webhook-endpoint`, `inbound-event`, `gateway-health`, `circuit`, `settlement`, `reconciliation`, `discrepancy`, `severity`, `merchant`, `user`, `role`, `job`, `enabled`, `acquirer` (`CONFIGURED` / `NOT_CONFIGURED` / `REFUSED`, from `GatewayConfigService.configurationView()`), `acquirer-sync` (`SYNCED` / `SKIPPED` / `FAILED`). Tones: `success` (green background, green text: captured, processed, succeeded, up, closed), `primary` (primary soft, blue text: authorized, delivering, running), `info` (lighter primary tint: pending, queued), `warning` (amber: retrying, degraded, half-open, open discrepancy, suspended merchant, timeout), `navy` (solid navy, white text: failed, down, circuit open, high severity, super admin), `neutral` (grey: created, cancelled, disabled, ignored). Failed stays navy (unit tests assert it).

Icons (`pf-icon.registry.ts`, `PF_ICON_NAMES`): dashboard, payments, refund, settlement, reconciliation, ledger, gateway, routing, simulator, key, webhook, merchant, users, user, activity, settings, sliders, bank, wallet, shield, code, search, plus, minus, close, check, edit, trash, eye, eye-off, copy, download, upload, refresh, filter, send, play, pause, link, external-link, log-out, lock, mail, zap, menu, more-vertical, more-horizontal, check-circle, x-circle, alert-triangle, alert-circle, info, help-circle, clock, calendar, bell, inbox, file-text, percent, circle, loader, trending-up, trending-down, chevron-down/up/left/right, chevrons-left/right, arrow-up/down/left/right. Need another one? Ask the foundation owner (additive).

### 8.4 Layout components (`layout-components/`)

**pf-page-header**: `title` (req.), `subtitle` (one line, no full stop), `subtitleMono` (renders the subtitle in the mono ID style when it is an ID or reference), `breadcrumbs: BreadcrumbItem[]`, `backLink`, `backQueryParams` (query params of the back link, e.g. `{ tab: 'routing' }` to reopen a tab), `backLabel` (default "Back"). Slots: `[page-actions]` (order: refresh, secondary, primary last), `[page-title-extra]`. Renders the `.page-header` layout class (section 3.2).

```html
<pf-page-header title="Transaction" [subtitle]="payment.id" [subtitleMono]="true"
                backLink="/transactions" [backQueryParams]="{ tab: 'refunds' }" backLabel="Transactions"></pf-page-header>
```

**pf-card**: `title`, `subtitle`, `icon`, `padding` (`none`, `sm` 12px, `md` 20px default, `lg` 24px; `md` and `lg` drop to 16px on mobile), `loading`, `highlighted`. Slots: default body, `[card-actions]`, `[card-footer]`. White, 1px border, radius md, no shadow; header 16px/600 with a divider below. With `padding="none"` a pf-table placed directly in the body goes flush (8.2).

**pf-modal**: `open` (two-way `[(open)]`), `title`, `size` (`small` 420, `medium` 640 (default), `large` 960, `fullscreen`), `closable` (default true), `closeOnBackdrop` (default true), `centered`, `busy` (blocks closing). Output `closed`. Slots: default body, `[pfModalFooter]`. Escape / backdrop / close button close it when closable; focus is trapped and restored; page scroll locked; stackable; full width at 390 px.

```html
<pf-modal [(open)]="editOpen" title="Edit webhook" size="medium" (closed)="onClosed()">
  <form id="webhook-form" [formGroup]="form" (ngSubmit)="save()">...</form>
  <div pfModalFooter>
    <pf-button label="Cancel" variant="ghost" (clicked)="editOpen.set(false)"></pf-button>
    <pf-button label="Save" type="submit" form="webhook-form" [loading]="saving()"></pf-button>
  </div>
</pf-modal>
```

**pf-drawer**: `open` (two-way `[(open)]`), `title`, `subtitle`, `size` (`sm` 420, `md` 560, `lg` 720, `xl` 960), `closeOnBackdrop`, `busy` (blocks closing). Output `closed`. Slots: default body, `[drawer-footer]`, `[drawer-header-actions]`. Escape / backdrop / close button close it; focus is trapped inside and restored on close.

```html
<pf-drawer [(open)]="drawerOpen" title="New webhook endpoint" size="sm" [busy]="saving()" (closed)="resetForm()">
  <form id="endpoint-form" [formGroup]="form" (ngSubmit)="save()">...</form>
  <div drawer-footer>
    <pf-button label="Cancel" variant="ghost" (clicked)="drawerOpen.set(false)"></pf-button>
    <pf-button label="Create endpoint" type="submit" form="endpoint-form" [loading]="saving()"></pf-button>
  </div>
</pf-drawer>
```

### 8.5 Notification components (`notification-components/`)

**pf-confirmation-dialog**: `open`, `title`, `message`, `confirmLabel`, `cancelLabel`, `tone` (`primary` / `warning`), `icon`, `busy`; outputs `confirmed`, `cancelled`. Prefer `DialogService.confirm()`; use the component directly when the dialog must show `busy` while the request runs.

**pf-notification-banner**: `tone` (`info` `success` `warning` `navy`), `title`, `message`, `icon`, `dismissible`; output `dismissed`; actions as content. Radius md, a 1px border and background in the tone's tokens (no thick left stripe), 16px icon in the tone colour, title 14/600, body 13px.

**pf-api-pending-banner**: `title`, `message` (defaults from `shared/utils/api-pending.util.ts`). Used as a direct child of `.page-container` it adds no margin of its own; the page gap separates it.

**pf-snackbar**: rendered once by the root component; use `ToasterService`. Toasts are navy with white text, radius md, shadow lg; the tone shows in a coloured icon, not a coloured fill.

### 8.6 Navigation components (`navigation-components/`)

**pf-pagination**: `pagination` (the API block), `pageSizeOptions`, `showPageSize`, `showSummary`, `disabled`; output `pageChange: { page, limit }` (a page-size change emits page 1).

**pf-breadcrumb**: `items: BreadcrumbItem[]` = `{ label, link?, queryParams? }[]` (the last item is the current page and is never a link; `queryParams` reopens a tab, e.g. `{ tab: 'routing' }`).

---

## 9. Shell (foundation, for reference)

- `src/app/shared/layout/layout.component.*` - route component of the protected area; loads the admin's merchant list; re-creates the page on merchant switch.
- `src/app/layouts/main-layout.component.*` - sidebar + top bar + content, global progress bar, "Skip to content" link; a full-screen loader (logo + spinner) until the menu and the user are loaded (the page renders underneath, so charts and tables get their real size). Desktop: the sidebar is fixed and collapses to a 64px icon rail; the choice is remembered (`StorageKeys.SIDEBAR_COLLAPSED`) and applied on load without animating. Below 992px the sidebar is off-canvas (overlay click, Escape or a link tap close it; body scroll locked with `.pf-nav-locked`; while closed it is hidden, so its links cannot take keyboard focus).
- `src/app/layouts/sidebar/` - `SIDE_MENU` (`side-access.config.ts`) filtered by SimpleAccessService: the reference admin panel's sidebar (same parents, children, order and access names) without Reports (except the two existing reports), Reports Server, card tokenization (Card Token, Merchant Card Token, Card Vaults), Ga4 Pages and Web Analytics, and the pages dropped on 2026-12-19 (Merchant Acquirer Copy, Automation > Risk Score Settings and Blocklists, Configurations > MIS and MCP Configuration) and on 2026-12-20 (Reseller Management, Whitelabel, Masters > Offers and Exchange Rates, Tickets), plus the PayFlow-only pages at the end of their parent: Dashboard (Payin Dashboard); Merchant Management (Merchant List); Payments (Transactions, Settlements, Reconcillation, + Refunds, Ledger); Reports (Settlements, Profit and Loss); Configurations (Acquirer, KYC, SMTP, Email Template, Email Alert Configuration, Scheduler, + Webhook Configuration, Merchant Configuration); Status Codes; Masters (including Card Schema Registry). Pages whose API is not built call their planned endpoint and show `<pf-api-pending-banner />` on `404 ROUTE_NOT_FOUND` (`shared/utils/api-pending.util.ts`).
  - Look: navy, 248px wide. Items use `--nav_text`, hover `--nav_item_hover_background`. The active item is the one decorated element of the app: a 3px Vernost Blue rail on its left edge, the lifted `--nav_item_active_background`, white bold text. On the collapsed rail the parent holding the current page carries that treatment.
  - Two-level accordion (icon, label, chevron) with a 1px connector track under the parent icon down to the active child.
  - Collapse toggle in the sidebar footer: a chevron plus "Collapse" when expanded, chevron only on the rail; accessible name "Collapse sidebar" / "Expand sidebar". The choice is remembered.
  - The collapsed rail shows parent icons only (name in `aria-label` and `title`); a click opens a flyout with the parent's name and children, opening upward or downward depending on the room below.
  - **Display labels**: the `SIDE_MENU` labels are permission keys (section 4) and never change. The text shown comes from `menuDisplayLabel(label, parentLabel?)`: `MENU_CHILD_DISPLAY_LABELS` first (keyed `'<parent> > <child>'`, for a label shared by two parents, e.g. `'Reports > Settlements'` -> "Settlements report"), then `MENU_DISPLAY_LABELS` (e.g. `Reconcillation` -> "Reconciliation", `'Bin List'` -> "BIN list"), else the label as is. A display label is sentence case and equals the page title of its route; when you rename a page, change its display label with it, never the key.
- `src/app/layouts/topbar/` - 56px bar. Left: the menu button (below desktop; "Open navigation" / "Close navigation") and the greeting "Welcome, <name>" (16px/600, hidden on mobile). Right, one 30px strip: merchant context (a small `pf-select`, placeholder "All merchants", for staff; the merchant's name for merchant users), the "Test mode" marker (the acquirer runs in test mode), and the account menu (initials avatar; name, email and role badge; View profile, Sign out; last login in the display format or "First login"; app version). View profile opens "Profile settings" in a large `pf-modal` holding the profile page (`app-profile`, tabs personal, account and password).
- `src/app/modules/auth/` - `login`, shared `auth-layout`, `auth.routes.ts` (`AUTH_ROUTES`, `guestGuard`).
- Theme: `src/styles.scss` (CSS variables, base styles, global layout classes, form-field shell, utilities; section 2.1 and 3.2), `src/styles/_variables.scss` (SCSS spacing scale 4 / 6 / 8 / 12 / 16 / 20 / 24 / 32 / 48, breakpoints 576 / 768 / 992 / 1200, sidebar 248 / 64, topbar 56, page max width 1680), `src/styles/_mixins.scss` (breakpoints, focus, surfaces, scroll rows, number and ID text, field parts; section 3.3).
