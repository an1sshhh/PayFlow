# VePay Admin Panel — Project Architecture

**Ref:** VTL-ENG-ARCH-2026-001
**Product:** VePay — loyalty-funded payment-orchestration rail (PCI DSS compliant)
**Repository:** `vms-admin` (VePay Merchant/Management System — Admin Panel)
**Status:** Internal — Confidential
**Last updated:** 2026-07-09

---

## 1. Overview

The VePay Admin Panel is the internal operations and merchant-management console for the VePay payment-orchestration platform. It is a four-tier system:

1. **Frontend** — an Angular 19 single-page application (SSR-enabled) served to admin, reseller, and merchant operators.
2. **API server** — a Node.js/Express backend exposing the `/api` surface, backed by MongoDB.
3. **Scheduler** — a set of standalone Node.js cron jobs for order polling, refunds, EOD reporting, PGP file transfer, and transaction notifications.
4. **Email service** — a standalone Node.js/Express microservice for scheduled and instant email reporting.

All services share a common MongoDB data layer and communicate over HTTP/JSON with request/response payload encryption.

```
                    ┌─────────────────────────────────────────┐
                    │        Browser (Admin / Reseller /        │
                    │             Merchant operators)           │
                    └───────────────────┬───────────────────────┘
                                        │ HTTPS (encrypted payloads, httpOnly cookies)
                                        ▼
        ┌───────────────────────────────────────────────────────────┐
        │   Angular 19 SPA  (SSR via @angular/ssr + Express host)     │
        │   src/  — 238 components, 18 services, lazy-loaded routes    │
        └───────────────────────────────┬───────────────────────────┘
                                         │  /api  (AuthInterceptor: encrypt req / decrypt res)
                                         ▼
        ┌───────────────────────────────────────────────────────────┐
        │   API Server  (Express)   server/                           │
        │   12 routers · 22 controllers · 115 models · 17 services    │
        │   Middleware: CORS, helmet, rate limit, session, crypt,     │
        │               auth (JWT), audit, responseHandler            │
        └───────┬─────────────────────────────────────┬─────────────┘
                │                                       │
                ▼                                       ▼
        ┌───────────────┐                     ┌───────────────────────┐
        │   MongoDB      │◄────────────────────│  Scheduler (cron)      │
        │  (Mongoose)    │                     │  scheduler/            │
        └───────▲────────┘                     │  poll · refund · EOD · │
                │                              │  PGP · txn-notify      │
                │                              └───────────────────────┘
                │
        ┌───────┴────────────────┐
        │  Email Service (:3002)  │
        │  email_service/         │
        │  daily/weekly/monthly/  │
        │  instant report cron    │
        └─────────────────────────┘
```

---

## 2. Technology Stack

| Layer | Technology |
|-------|-----------|
| Frontend framework | Angular 19.2 (standalone components, lazy routes) |
| Frontend SSR | `@angular/ssr` + Express host (`src/server.ts`, `main.server.ts`) |
| UI | Angular Material 19, Angular CDK, FontAwesome |
| Charts | ECharts via `ngx-echarts` |
| Reporting (client) | jsPDF + jspdf-autotable |
| Date/time | moment, moment-timezone |
| Reactive | RxJS 7.8 |
| Backend runtime | Node.js + Express 4 |
| Data store | MongoDB (Mongoose ODM) |
| Auth | JWT (encrypted token) in httpOnly cookies + server sessions |
| Crypto | AES-256-GCM + RSA (payload encryption), crypto-js / node-forge / WebCrypto |
| Scheduler crypto | OpenPGP (`openpgp`), SFTP (`ssh2-sftp-client`) |
| Email | Nodemailer, PDFKit, json2csv |
| Tooling | Angular CLI, ESLint, Karma/Jasmine, Storybook, Compodoc, Lighthouse CI |

---

## 3. Frontend (`src/`)

### 3.1 Bootstrap & configuration

- `src/main.ts` / `src/main.server.ts` — client and SSR bootstrap.
- `src/app/app.config.ts` — application providers: router with `PreloadAllModules`, HTTP client with DI interceptors, client hydration with event replay, async animations, zone change detection with event/run coalescing.
- `src/app/app.config.server.ts` — SSR-specific provider overrides.
- `src/app/app.routes.ts` — the full route table (74 route entries).
- `src/environments/` — `environment.ts` (dev) and `environment.prod.ts` (prod). `apiUrl` is `/api` in both; `encryptionEnabled` toggles client-side payload encryption.

### 3.2 Routing model

Routes are lazy-loaded via `loadComponent`. Three zones:

- **Public** — `callback/confirmation/:id`.
- **Auth (guest-only)** — `auth/login`, `forgot-password`, `otp-verification`, `reset-password/:id`, `merchant-change-password/:id`.
- **Protected** — everything under the `LayoutComponent` shell, guarded by `AuthGuard`.

Protected feature areas include: `dashboard`, `transactions` (+ detail view), `settlements`, `reconcillation`, `merchant`, `registration/*`, `reseller`, `whitelabel`, `acquirer-config`, `payment-method`, `status/codes`, `panel-config`, `scheduler-config`, `smtp-config`, `kyc-configuration`, `automation/*` (risk-score, blocklists), `merchant-user-management`, `role-management`, `email_template`, `email-alert`, `card-token`, `card-vault`, `bin-list`, `offers`, `activity-list`, `web-analytics`, `merchant-onboarding-flow`, `user-management`, `profile`, `ip_whitelisting`, payout areas (`payout_customer`, `ledger_transactions`, `self_ledger`, `payout_transactions`, `bulk_payout`), `tickets`, and a large `reports/*` group.

**Reports** (`reports/*`): transactions, payout-transactions, recon transaction report, recon audit logs, recon compare, settlements, profit-and-loss, sale-rate, buy-rate, scheduler, subscriptions, sftp-scheduler-report, eod-report, order-transaction-report, funnel-report.

### 3.3 Feature modules

Feature code lives in two places:
- `src/app/modules/` — `auth`, `dashboard`, `reports`, `settings`, `users`, `courses`, plus the UI-components library.
- Top-level feature folders under `src/app/` (e.g. `merchant`, `transactions`, `settlements`, `reconcillation`, `payouts`, `card-vault`, `web-analytics`, etc.) — one folder per admin capability.

### 3.4 Shared layer (`src/app/shared/`)

- **Services (18)** — `api.service`, `backend.service`, `base.service`, `auth.service` (+ `auth.service2`), `encryption.service`, `storage.service`, `user.service`, `dialog.service`, `toaster.service`, `idle-timeout.service`, `error-handler.service` / `custom-error.service`, `simpleaccess.service`, `payment-method-config.service`, `performance-optimization.service`, `temp-data.service`.
- **Guards** — `auth.guard` (protected routes), `guest.guard` (auth pages).
- **Interceptors** — `auth.interceptor` (attaches credentials, encrypts request / decrypts response payloads); `auth.interceptor.new` variant.
- **Layout** — `layout.component` shell hosting protected routes.
- **Components** — a reusable component library grouped as `data-components` (`vms-table`, `vms-chart(s)`, `vms-list-view`, `vms-stats-widget`, `vms-timeline`, `vms-tree-view`, `vms-activity-feed`), `forms-components`, `layout-components`, `navigation-components`, `notification-components`, `ui-components`, and `common-edit`.

### 3.5 Client-side encryption

`encryption.service.ts` uses the WebCrypto API to perform AES-256-GCM encryption of request payloads (12-byte IV) with an AES key wrapped via RSA. The AES key is sourced from environment config (hex, 32 bytes). This mirrors the server-side `crypt` middleware so payloads are encrypted end-to-end over the `/api` surface.

---

## 4. API Server (`server/`)

### 4.1 Composition

- **12 routers** (`server/routes/`) — `auth`, `base_routes`, `acquirer`, `merchant`, `reseller`, `user_management`, `coupon_management`, `fraud-prevention`, `tickets`, `emailConfigRoutes`, `email`, `example.routes`.
- **22 controllers** (`server/controllers/`) — merchant, reseller, users, acquirer, coupon, settlements, tickets, user-management, site-config, smtp-config, integration/integrationconfig, payout ledger, order calculation, fraud-prevention, funnel-report-scheduler, plus `base.controller` and `common_controller`.
- **115 models** (`server/models/`) — Mongoose schemas covering the full domain (see §7).
- **17 services** (`server/services/`) — `crypto`, `keystore`, `email`, `smtp.service`, `sessionService`, `order`, `offline_payment`, `cardtokendata`, `web_analysis`, and reporting services (`eod_report`, `payout_reports`, `profitandloss_report`, `subscription_report`, `order_transaction_report.service`, `recon_download`, `reports`, `paymentledger_report`).

### 4.2 Request pipeline (`server/app.js`)

Middleware order:

1. `centralizedLogger` — request logging.
2. **CORS** — origin allow-list from `WHITELIST_URLS` (credentials enabled for cookies).
3. **express-session** — server-side sessions.
4. **helmet** + **permissions-policy** — security headers; `X-Powered-By` stripped.
5. Body parsing — `express.json`, `urlencoded`, `express-fileupload`, `busboy`, `body-parser`, `cookie-parser`.
6. `responseMiddleware` — standardized success envelope.
7. **Route mounting:**
   - `/api/auth` → `authRouter` (public + auth endpoints; not session-gated).
   - `/api/` → **`apiRateLimiter`** then **`validateSession`** (applied globally before feature routers).
   - `/api/base`, `/api/acquirer`, `/api/merchant`, `/api/user_management`, `/api/restrict` (fraud), `/api/tickets`, `/api/reseller`, `/api/coupon_mgmt`, `/api/email-alert`.
   - `/db-migrations` → migration route.
8. Static hosting of `public/` and the built `dist/` SPA; SPA fallback.
9. `globalErrorHandler` + `notFoundHandler` — standardized error envelope.

MongoDB is connected at boot via `mongoose.connect(config.mongoDB)`. Timezone is forced to `Asia/Calcutta` (`set-tz`).

### 4.3 Middleware (`server/middleware/`)

| Middleware | Responsibility |
|-----------|----------------|
| `auth.js` | JWT verification. Reads token from httpOnly cookie (falls back to `Authorization: Bearer` for migration), AES-decrypts it, verifies against `JWT_KEY`, attaches `req.user`. Emits `TOKEN_MISSING` / expiry codes. |
| `crypt.js` | Request decrypt / response encrypt (AES-256-GCM + RSA), using `services/crypto` + `services/keystore`. |
| `sessionValidator.js` | Validates the active server session per request under `/api/`. |
| `rateLimiter.js` | `apiRateLimiter`, `uploadRateLimiter`, `authRateLimiter`, `passwordResetRateLimiter`. |
| `acccess.js` / `merchantAccess.js` | Role/scope-based access control. |
| `audit.js` | Admin action audit logging. |
| `responseHandler.js` | Injects standardized response helpers (see `core/ApiResponse`). |
| `errorHandler.js` | Global error handler + 404 (`core/ApiError`). |
| `logger.js` | Centralized request logging. |
| `webpush.js` | Web-push notification support. |

### 4.4 Core primitives (`server/core/`)

- `ApiResponse.js` — standard success envelope.
- `ApiError.js` — typed API errors consumed by the global error handler.

### 4.5 Configuration (`server/config.js`)

Environment-driven: `PORT` (default 3001), `MONGODB_URI` (+ `MONGODB1`, `MONGODB2`), `JWT_KEY`, `AES_SECRET`, `HOSTED_PAGE_URL(1)`, `ENBD_EOD_REPORT_MID`, RSA private key. Secrets are supplied via environment, not committed.

### 4.6 Authentication & session flow

1. `POST /api/auth/login` — payload decrypted, credentials verified; JWT issued (AES-encrypted), set as httpOnly cookie; server session created via `SessionService`.
2. All `/api/*` calls pass `apiRateLimiter` → `validateSession` → route → `verifyToken`.
3. `POST /api/auth/refresh-token` — token refresh.
4. `POST /api/auth/logout` — `SessionService.deactivateSession` + clears auth cookies.
5. Frontend `idle-timeout.service` enforces client-side inactivity logout.

Supporting flows: OTP verification (`otp_store`, `golden_otp`), password reset (`merchant_reset_password`, `passwordHistory`), login-attempt lockout (`login_attempts`, `merchant_login_attempts`).

> See `SESSION_ARCHITECTURE.md` and `server/RATE_LIMITING_ARCHITECTURE.md` for deep dives on session and rate-limiting design.

---

## 5. Scheduler (`scheduler/`)

Standalone Node.js cron workers (`vepay-scheduler`), each an independent entry point that connects to MongoDB, runs one controller to completion, and exits — designed to be driven by an external cron/orchestrator.

| Entry point | npm script | Purpose |
|-------------|-----------|---------|
| `app.js` | `start` | Order status polling (`controller/pollstatus`). |
| `app_enbd.js` | `enbd` | Emirates NBD report generation (`enbd_report`). |
| `app_3.js` | `pgp-decrypt` | PGP decrypt + SFTP transfer (`pgp_decrypt_transfer`). |
| `app_eod_report.js` | `eod-report` | End-of-day report email (`eod_report_email`). |
| `app_txn_notify.js` | — | Transaction notifications (`txn_notification`). |

- **Controllers** — `pollstatus`, `refund`, `token`, `enbd_report`, `eod_report_email`, `pgp_decrypt_transfer`, `txn_notification`.
- **Services (`sevices/`)** — `pollstatus`, `refund`, `refund_report`, `token`, `enbd_report`, `eod_report_email`, `pgp_encryption`, `sftp_upload`, `txn_notification`.
- **Crypto/transport** — OpenPGP encryption/decryption (`pgp_enc_keys/`, `decrypt_pgp_util.js`), SFTP upload, XLSX generation, encrypted ZIP archiving.
- **Models** — a scheduler-local subset of Mongoose schemas (orders, refunds, tokens, webhooks, terminals, SMTP config, journey logs).

Uses Mongoose 5 (older than the main server's line) and `puppeteer-core` (report rendering).

---

## 6. Email Service (`email_service/`)

A standalone Express microservice (default port **3002**) dedicated to scheduled and on-demand email reporting, decoupled from the main API for independent scaling and failure isolation.

- **Entry** — `index.js` mounts `/api` → `routes/emailRouter` (+ `routes/reports`).
- **Controllers** — `scheduler.controller` plus cadence-specific controllers: `daily_scheduler`, `weekly_scheduler`, `monthly_scheduler`, `instant_report`, and `email.controller`.
- **Services** — `scheduler.service` (node-cron), `email.service` (Nodemailer), `smtp.service`, `report.service` (PDFKit / json2csv), `logger.service`.
- **Models** — cadence email logs (`daily/weekly/monthly/instant_email_log`, `baseEmailLog`), `email_scheduler_config`, `email_template`, `smtp_config`, `site_config`, `merchant`, `order_model`, `acquirer`, `otp_store`, `appLog`.
- Uses `node-cron` for in-process scheduling, Mongoose 9, Express 5.

---

## 7. Data Model (MongoDB / Mongoose)

The server defines ~115 schemas. Principal domains:

- **Merchant & onboarding** — `merchant`, `merchant_registration`, `approve_merchant_requests`, `merchant_customer`, `merchant_login(_attempts)`, `merchantPasswordHistory`, `businesstypes`, `designation`, `document`, `account_information`, `banks`, `countries`.
- **Acquirer & routing** — `acquirer`, `acquirerDowntime`, `binlist`, `binsmapping`, `merchant_bin_mapping`, `integration_config`.
- **Cards & tokenization** — `cards`, `customer_card`, `card_token_details`, `card_token_audit`, `mrt_card_token_details`, `mst_card_token_details`.
- **Orders & transactions** — `order_model`, `order_journey`, `order_logs`, `order_transaction_reports`, `load_money`, `proration`.
- **Payouts & ledger** — `payout_order(_logs)`, `payout_reports`, `payment_ledger`, `bulk_payout(_event)`.
- **Reconciliation** — `recon_mrt_transactions`, recon reports/audit.
- **Auth & security** — `login_attempts`, `otp_store`, `golden_otp`, `passwordHistory`, `merchant_reset_password`, `ip_whitelisting`, `adminLogs`.
- **Email & scheduling** — `emailConfig`, `email_template`, `email_scheduler_config`, `*_email_log` (daily/monthly/instant/funnel/order), `cron_job`, `funnel_report_config`.
- **Reference/config** — `currencies`, `exchange_rates`, `coupons`, `bulksms`, `documentations`.

> A local JSON reference dataset for geography lives in `server/database/` (`countries.json`, `states.json`, `cities.json`).

---

## 8. Cross-Cutting Concerns

- **Security** — end-to-end payload encryption (AES-256-GCM + RSA) on both client and server; JWT in httpOnly cookies; helmet + permissions-policy headers; CORS origin allow-list with credentials; tiered rate limiting; server-side session validation; PGP + SFTP for outbound file exchange (e.g. ENBD).
- **Auditing** — `audit` middleware and `adminLogs` model record privileged actions.
- **Logging** — `centralizedLogger` middleware; `server/shared/loggers`; sensitive-data masking (`utils/maskSensitiveData.js`). Note: `console.log` is disabled in production entry points.
- **Error/response contract** — every response passes through `responseMiddleware` / `globalErrorHandler`, backed by `ApiResponse`/`ApiError`, giving the SPA a uniform envelope.
- **Performance** — SSR with client hydration + event replay, route preloading, `performance-optimization.service`, Lighthouse CI (`lighthouserc.js`, `performance.config.json`).
- **Timezone** — server pinned to `Asia/Calcutta`; date helpers in `utils/dateHelper.js` and `utils/timezone.js`.

---

## 9. Build, Test & Tooling

| Task | Command |
|------|---------|
| Dev serve | `npm start` (`ng serve`) |
| Prod build | `npm run build` (`ng build --configuration production`) |
| SSR serve | `npm run serve:ssr:VMS-admin` (`node dist/vms-admin/server/server.mjs`) |
| Unit tests | `npm test` (Karma + Jasmine), `test:coverage` |
| Lint | `npm run lint` (ESLint + angular-eslint) |
| Component docs | Storybook (`storybook`, `build-storybook`); Compodoc (`documentation.json`) |
| Bundle analysis | `npm run analyze` |
| Perf | `npm run lighthouse` / `lighthouse:ci` |
| Backend | `server/` — `node app.js` (Express, MongoDB) |
| Scheduler | `scheduler/` — `npm start` / `enbd` / `eod-report` / `pgp-decrypt` |
| Email service | `email_service/` — `npm start` (port 3002) |

Build orchestration also includes `build.sh`, `angular.json`, `webpack.config.js` (server), and TypeScript project refs (`tsconfig.app.json`, `tsconfig.spec.json`).

---

## 10. Related Documents

- `ARCHITECTURE_DIAGRAM.md` — visual architecture diagrams.
- `SESSION_ARCHITECTURE.md` — session lifecycle and validation design.
- `server/RATE_LIMITING_ARCHITECTURE.md`, `server/RATE_LIMITING_DOCS.md` — rate-limiting design.
- `server/RESPONSE_HANDLER_DOCS.md` — response/error envelope contract.
- `ENBD_PGP_Encryption_Specification.docx` — Emirates NBD PGP file-exchange spec.

---

*Strictly Confidential — Vernost Tech Ventures Pvt. Ltd.*
