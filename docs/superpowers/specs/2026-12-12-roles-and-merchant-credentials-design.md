# Roles, merchant onboarding credentials and merchant user logins — design

Date: 2026-12-12 · Status: approved (option 1; gateway data option A) · Scope: `payflow_api/` and `payflow_admin_panel/`

## 1. Intent

PayFlow is operated by PayFlow staff, and clients (merchants) are onboarded by that staff. For example, PayFlow onboards Parle.

- **Onboarding a merchant** generates its server credentials: a unique **MID** and a **secret**. The merchant's server sends both in headers on every merchant-API call (today `/api/v1/payments`, `/api/v1/refunds`; later the client-facing `/intents`, status and refund endpoints). PayFlow uses them to know which merchant the call is for.
- **Staff** (Super Admin, Admin) see every merchant's data in the panel.
- **Merchant employees** (for example Ramesh at Parle) get panel logins, created by staff. They see only their own merchant's data and can act on it: refund, capture, cancel, create test payments.

Why: to run PayFlow the way PayFlow runs PayFlow. PayFlow operates the platform, and each client gets credentials and logins limited to its own data.

## 2. Goals

1. Exactly three kinds of panel login: `super_admin`, `admin`, `merchant`. These replace `admin`, `owner`, `developer` and `analyst`.
2. Onboarding a merchant automatically creates its MID and its one active secret. The secret is shown once.
3. The merchant API authenticates with `X-Merchant-Id` + `X-Merchant-Secret`.
4. Staff create merchant user logins under a merchant. A merchant can have any number of them, and all have the same permissions.
5. A merchant user can never read or change another merchant's data. This is enforced by the API, not only hidden in the panel.

## 3. Non-goals

- Separate merchant panel (PayFlow's `payflow_new_merchant_panel` model). Everyone uses the one panel.
- Permission levels inside a merchant (viewer vs operator). All merchant users are equal.
- Merchants creating their own users or regenerating their own secret.
- The client-facing `/intents`, status and refund endpoints. They were proposed separately and will use the authentication defined here.
- Migrating existing user records. Only development data exists, so the database is re-seeded.

## 4. Anti-goals (would be a failure even if it works)

- Any path through which a merchant user, or a merchant's credentials, reaches another merchant's data.
- The secret stored or logged in a readable form, or shown more than once.
- Self-service sign-up remaining reachable (`POST /core/auth/register` or the Register page).
- The system ending up with no active Super Admin.

## 5. Approaches considered

1. **Change the existing roles in place; build the MID + secret on the existing API-key mechanism.** This is the one chosen.
   It reuses the tested merchant scoping (`middleware/roleAccessCheck.js`: `requireRole` sets `req.merchantId`, and services filter by it), and the hashed key storage, revocation and last-used tracking (`database/models/apiKey.js`, `middleware/apiKeyAuth.js`). The cost is churn in tests and the seed: about 22 test files use the old role names and about 9 use `X-API-Key`.
2. Store the secret hash on the merchant record and drop API keys. Rejected: it rewrites credential handling and loses revoke history and last-used tracking, for no gain.
3. A separate Angular merchant panel. Rejected: it duplicates every shared screen, and the user wants merchants in the same panel.

## 6. Decisions

### 6.1 Roles (`src/types/roles.js`)

| Role | `merchantId` on the user | Sees | Notes |
|---|---|---|---|
| `super_admin` | null | all merchants | everything `admin` can do, plus the Super-Admin-only actions below |
| `admin` | null | all merchants | onboards and manages merchants and merchant users |
| `merchant` | required | own merchant only | "Merchant user" in the panel |

Super-Admin-only actions:
- manage staff users: create, edit, disable, reset the password of `admin` / `super_admin` users;
- write gateway configuration (enable/disable, limits, circuit reset);
- generate settlements and run reconciliation.

Admin can view gateways, settlements and reconciliation.

Merchant scoping is unchanged in mechanism. The "unscoped, may pick any merchant" branch in `requireRole` / `scopeToMerchantParam` / `isAdmin` applies to both staff roles. Every other role is pinned to `req.user.merchantId`. Introduce a `StaffRoles` set and use it everywhere the code now compares with `Roles.ADMIN`.

Guard: the last active `super_admin` cannot be disabled, deleted or changed to another role (`409`).

### 6.2 Permission matrix (`src/types/permissions.js`)

Legend: **S** = super_admin, **A** = admin, **M** = merchant. "write" means the page's actions.

| Page | view | write |
|---|---|---|
| Dashboard / Overview | S A M | — |
| Payments / Transactions | S A M | S A M (refund, capture, cancel, sync) |
| Payments / Refunds | S A M | S A M |
| Payments / Test Payment | S A M | S A M |
| Routing / Rules | S A | S A |
| Routing / Simulator | S A | S A |
| Gateways / Gateways | S A | S |
| Gateways / Performance | S A | — |
| Webhooks / Endpoints | S A M | S A M |
| Webhooks / Deliveries | S A M | S A M (replay) |
| Ledger / Balances, Transactions | S A M | — |
| Reconciliation / Settlements, Reports | S A | S |
| Settings / Merchant Profile | S A M | S A |
| Settings / Payment Configuration | S A M | S A |
| Settings / Users | S A | S A (merchant users); S only for staff users |
| Admin / Merchants | S A | S A |
| Admin / Activity Log | S A | — |

The **Settings / API Keys** page is removed (replaced by 6.4).

Route `requireRole(...)` calls must match this table. The panel reads the same matrix through `/core/auth/me` as today.

### 6.3 Users

- `User.role` holds one of the three values, and `merchantId` is required exactly when the role is `merchant`.
- `/core/users`:
  - Staff list and filter users across merchants. Merchant users get `403`.
  - Creating a `merchant` user requires a `merchantId` of an existing, active merchant.
  - Creating, editing or disabling a staff user requires `super_admin`.
  - An `admin` acting on a staff user gets `403`.
  - The password is set by the staff member at creation and can be reset by staff. The existing change-password flow stays for every user.
- Remove `POST /core/auth/register`, its schema, its OpenAPI path and the panel's Register page and route.

### 6.4 Merchant credentials (MID + secret)

- **MID** = the merchant's existing id (`mer_...`), shown on the merchant page.
- **Secret** = an API key record (the existing `ApiKey` model), created in the same transaction as the merchant by `provisionMerchant`, named "Merchant secret".
  - Format stays `pf_sk_...`, stored only as a SHA-256 hash.
  - The plain secret is returned once, in the create-merchant response, and shown once in the panel with a copy button and the warning that it will not be shown again.
- **One active secret per merchant.** Staff can **Regenerate** it on the merchant page. The old one is revoked immediately (no grace period) and the new one is shown once. Each regeneration is written to the activity log.
- **Merchant API authentication** (`middleware/apiKeyAuth.js` `validateMerchant`):
  - Read `X-Merchant-Id` and `X-Merchant-Secret`. A missing header gets `401 UNAUTHENTICATED`.
  - Look up the key by hash and require `key.merchantId === X-Merchant-Id`.
  - A mismatch, unknown secret, unknown merchant or revoked secret all get `401 INVALID_CREDENTIALS`. Use one answer so a caller cannot probe which part was wrong.
  - A suspended merchant gets `403 MERCHANT_SUSPENDED` as today.
  - `X-API-Key` and `Authorization: Bearer pf_sk_...` are no longer accepted.
- The `/core/api-keys` panel endpoints are removed. Replace them with:
  - `GET /core/merchants/:merchantId/credentials` (S A): MID, secret prefix and last 4, created at, last used at;
  - `POST /core/merchants/:merchantId/credentials/regenerate` (S A).
- Merchant users see their MID (not the secret) on the Merchant Profile page.

### 6.5 Panel

- `UserRole` becomes `'super_admin' | 'admin' | 'merchant'`. The labels are "Super Admin", "Admin" and "Merchant user".
- Staff keep the top-bar merchant picker (all merchants, or one). Merchant users have no picker and are always scoped to their merchant.
- **New merchant drawer:**
  - Fields: merchant details, plus the first merchant user (name, email, password), which is now required.
  - On success it shows the MID and the one-time secret.
- **Merchant detail:** a Credentials section (MID, secret prefix, last used, Regenerate with confirmation) and a Users section listing that merchant's users with "Add user".
- **Users page:** staff-only.
  - A Super Admin can create any role.
  - An Admin can create only `merchant` users.
  - Creating a merchant user requires choosing the merchant.
- The sidebar and guards follow the matrix in 6.2.

### 6.6 Seed, docs, tests

- **Seed** (`scripts/seed.js`, `scripts/lib/`):
  - Logins: `superadmin@payflow.local` / `SuperAdmin@12345`, `admin@payflow.local` / `Admin@12345`, and two Demo Store merchant users `ops@demo.payflow.local` and `finance@demo.payflow.local` / `Demo@12345`.
  - The Demo Store secret stays the fixed development value `pf_sk_DemoKeyPayFlowLocalDevelopment0000000001`, so the simulate script and docs keep working with the new headers.
- **Production bootstrap:** `npm run create-super-admin -- --email ... --name ...` (`scripts/createSuperAdmin.js`). It prompts for the password, refuses if a super admin already exists unless `--force` is given, and runs in any `NODE_ENV`.
- **Atlas:** after the change, re-seed with `npm run seed -- --reset`. This drops the current development data in `payflow`; the API must be stopped.
- **Docs to update:**
  - `docs/CONTRACT.md` (roles, permissions, users, merchant API auth, removed endpoints, new credentials endpoints);
  - `README.md` (logins table, curl examples with the new headers);
  - `docs/FRONTEND.md`;
  - OpenAPI under `src/docs/` (the coverage test enforces it);
  - `scripts/simulateTraffic.js` headers.
- **Tests:**
  - Update the existing suites to the new roles and headers.
  - Add tests for: a merchant user is refused another merchant's data on every scoped endpoint family; an Admin cannot manage staff users; the last super admin is protected; register is gone; MID/secret mismatch → 401; regenerate revokes the old secret immediately.
  - Panel: guard and user-form specs updated, `ng build` with 0 errors and 0 warnings.

### 6.7 Gateway data for merchant users (designer's call, option A)

- Every existing `/core/gateways` endpoint becomes staff-only. That includes the list, detail, metrics and downtimes, because they hold PayFlow's acquirer fees, limits, health, circuit state, and totals across all merchants.
- `/core/routing/*` becomes staff-only.
- New endpoint `GET /core/gateways/options` (S A M) returns only `[{ code, name, enabled }]`. It needs its own OpenAPI entry and tests, including a test that the response holds no other fields.
- Merchant users' Transactions view and Payment Configuration page use it for gateway names and the enabled-gateways picker.
- Payment Configuration's strategy labels come from a constant in the panel instead of `GET /core/routing/strategies`. The strategy list is fixed.

### 6.8 Settled during review (designer's calls)

- **"Last owner" rule:** the old rule (`LAST_OWNER`) is removed. A merchant may be left with no active users, because staff can always add one. The only last-account guard is the Super Admin guard in 6.1.
- **`create-super-admin --force`:** creates an additional super admin even when one exists. Without it, the script refuses.
- **Staff-only writes:** for gateways, "write" covers every POST/PATCH/DELETE under `/core/gateways`. For reconciliation it covers every POST/PATCH under `/core/settlements` and `/core/reconciliation`, including resolving discrepancies. All of these are `super_admin` only.
- **Check order in `validateMerchant`:**
  1. both headers present;
  2. secret format;
  3. lookup by hash;
  4. key active and not expired;
  5. `key.merchantId === X-Merchant-Id`;
  6. merchant exists;
  7. merchant active.

  Steps 2–6 all fail with the same `401`.
- **Headers:** `X-Merchant-Id` and `X-Merchant-Secret` are added to the CORS allowed headers. `X-Merchant-Secret` is added to the logger's sensitive-data masking.
- **Seed:** `provisionMerchant` accepts an optional fixed secret for development only. The seed uses it; it is refused under `NODE_ENV=production`.

## 7. Left to the builder

- Order of work, file-level structure, and how to split the test updates.
- Exact error-message wording, panel copy and layout within the existing `pf-` design system.
- Whether `INVALID_CREDENTIALS` reuses the existing error code used by login, or gets a merchant-API-specific code.
- Whether the removed `/core/api-keys` module is deleted outright or reduced to the credentials service.

---

## 8. Merchant gateway credentials (added 2026-12-12, approved)

### 8.1 Intent

Acquirer credentials (Razorpay key id, key secret, webhook secret) are no longer read from `.env`. Each merchant brings its **own** acquirer account. Staff enter that account's credentials on the merchant's page in Merchant Management ("Gateway credentials"), and PayFlow stores them in the database, the way PayFlow keeps acquirer credentials on each merchant. Why: a merchant's acquirer account can be onboarded from the panel without editing `.env` or redeploying, and each merchant's money moves through its own account.

Decided by the user:
- every merchant brings its own account;
- there is **no** platform or PayFlow default account and no fallback.

A merchant without active credentials for a gateway cannot use that gateway.

### 8.2 Goals

1. Staff configure, update, disable and remove a merchant's credentials for each registered gateway (Razorpay today) from the merchant page.
2. Each gateway client declares the credential fields it needs. The panel form is built from that declaration, so an acquirer the user onboards later needs no panel change.
3. Every gateway call (payment, capture, refund, void, status, checkout signature, webhook verification, transaction sync) uses the credentials of the merchant the call is for.
4. Secrets are encrypted at rest and never returned by any API or written to any log.

### 8.3 Non-goals

- A platform default account, or falling back to another merchant's credentials.
- Merchant users viewing or editing credentials (staff only).
- Live mode. The test-mode guard stays as it is.
- Rotating the master encryption key. The record stores a key version so rotation can be added later.
- Moving the old `.env` keys into the database automatically. Only development data exists; staff re-enter the keys in the panel and the seed writes demo credentials.
- Onboarding any acquirer other than Razorpay. Only the seam is built.

### 8.4 Anti-goals

- A payment, refund, status check or sync of merchant A made with merchant B's credentials.
- A webhook posted to merchant A's URL accepted with merchant B's secret, or applied to merchant B's payment.
- A secret in any API response, log line, activity-log entry or error message.
- An encrypted record copied onto another merchant (or gateway) that still decrypts.
- One merchant's wrong keys tripping the platform-wide circuit breaker or health status for everyone.

### 8.5 Approaches considered

1. **Separate `merchant_gateway_credentials` collection, one encrypted record per merchant and gateway; a per-merchant client built on demand.** Chosen.
   - Secrets never ride along on merchant reads or lists.
   - It gets a unique index on `(merchantId, gatewayCode)` and its own audit trail.
2. **An `acquirers[]` array on the merchant document (PayFlow's shape).** Rejected. Every merchant read would carry ciphertext, and list or update paths would risk returning it. It also mixes routing priority, which PayFlow keeps in routing rules, with credentials.
3. **Keep one platform account in the DB (Gateways page) instead of per merchant.** Rejected by the user: each merchant brings its own account.

### 8.6 Design

**Field declaration.** `IGatewayClient` gains a static `credentialFields`: `[{ key, label, secret, required, pattern?, help? }]`. Razorpay declares:

| key | label | secret | rule |
|---|---|---|---|
| `keyId` | Key ID | no | `rzp_test_…` (`rzp_live_…` only when `RAZORPAY_ALLOW_LIVE=true`) |
| `keySecret` | Key secret | yes | required |
| `webhookSecret` | Webhook secret | yes | required |

The key id is public (Razorpay Checkout sends it to the browser), so it is stored and shown in plain text.

**Storage** (`database/models/merchantGatewayCredential.js`). Fields:
- `merchantId`, `gatewayCode`;
- `status`: `ACTIVE` or `DISABLED`;
- `publicValues`: `{ keyId }`;
- `secret`: `{ v, iv, tag, data }`, AES-256-GCM of the JSON of the secret fields;
- `hints`: the last 4 characters of each secret field;
- `verifiedAt`, `updatedBy`, timestamps.

It has a unique index on `(merchantId, gatewayCode)`.
- The AES additional data is `merchantId|gatewayCode`, so a record copied elsewhere fails to decrypt.
- The master key is `GATEWAY_CREDENTIALS_KEY` (32 bytes, base64) in `.env`, read through `src/config.js`. It is required, and the API refuses to start without it (my call: fail fast rather than boot half-working). Tests set it in `tests/helpers/jest.env.js`.

**API** (STAFF; merchant users get `403`, consistent with §6.2 Admin / Merchants):
- `GET /core/merchants/:merchantId/gateway-credentials`: one entry per registered gateway, whether configured or not:
  - `gatewayCode`, `gatewayName`, `fields` (the declaration), `status` (`NOT_CONFIGURED` | `ACTIVE` | `DISABLED`);
  - `values`: public fields in plain text, secret fields as `{ set: true, last4 }`;
  - `verifiedAt`, `updatedAt`, `updatedBy`, `webhookUrl`.
- `PUT /core/merchants/:merchantId/gateway-credentials/:gatewayCode` with body `{ keyId, keySecret, webhookSecret }`:
  - Creates or replaces the credentials. On replace, an omitted secret field keeps its stored value (secrets are write-only).
  - Validates the field rules.
  - Before saving, verifies the keys with one authenticated read call to the gateway. A new client method, `verifyCredentials()`, does this; Razorpay calls `GET /v1/payments?count=1`.
    - A key the gateway rejects → `422 GATEWAY_CREDENTIALS_REJECTED`, and nothing is saved.
    - A gateway that can't be reached → `503 GATEWAY_UNAVAILABLE`, and nothing is saved.
  - Writes activity `MERCHANT_GATEWAY_CREDENTIALS_UPDATED` (gateway code and which fields changed, never values).
- `PATCH …/:gatewayCode` with `{ status: 'ACTIVE' | 'DISABLED' }`; activity logged.
- `DELETE …/:gatewayCode`; activity logged.
- Saving, disabling or removing credentials drops that merchant's cached client.

**Runtime.**
- `GatewayFactory` keeps one registered client per gateway for metadata only: `code`, `callbackHeaders`, capability flags and `credentialFields`.
- Calls get a client through a new `GatewayFactory.getClientFor(gatewayCode, merchantId)`. It loads the ACTIVE record, decrypts it, and builds the client with those credentials (`RazorpayClient` takes `{ keyId, keySecret, webhookSecret }` in place of `config.razorpay`'s keys).
- Built clients are cached per `(merchantId, gatewayCode, record updatedAt)` for 60 s (my call), so several API instances pick up a change within a minute.
- No credentials, or DISABLED credentials → the client reports not configured.
- The non-secret Razorpay settings stay in `config.razorpay`: mode, `allowLive`, timeouts, retries, URLs and display name.

**Call sites that change** (each now passes the merchant):
- `callGateway(gatewayCode, merchantId, …)` in `payment/gatewayCall.js`;
- checkout signature (`checkout/service.js`, `payment.merchantId`);
- routing and createPayment: a gateway is a candidate only if the merchant has ACTIVE credentials for it. If none qualify → `503 GATEWAY_NOT_CONFIGURED`, with the message "This merchant has no active gateway credentials", and nothing is stored.
- reconciliation sync: runs once per merchant with ACTIVE credentials for the gateway, with results per `{ gatewayCode, merchantId }`;
- `/health` and the staff gateway list: show "configured for N merchants" instead of configured or not, with no secrets.

**Rejected credentials don't count against the gateway.** When Razorpay answers `401`/`403` to a merchant's call, the result is `FAILED` with the new `GatewayErrorCode.CREDENTIALS_INVALID`. It is not retryable on the same gateway, and it is excluded from the circuit breaker's failure count and from gateway health metrics.

**Health probe.** It uses the credentials of the most recently verified ACTIVE merchant. With none, the probe is skipped and the gateway shows "not configured".

**Webhooks.**
- Razorpay webhooks move to `POST /webhooks/razorpay/:merchantId`, and the generic route to `POST /webhooks/gateways/:gatewayCode/:merchantId`. The panel shows this URL with a copy button for pasting into the merchant's Razorpay dashboard.
- The signature is verified with that merchant's webhook secret. An unknown merchant, missing credentials or a bad signature all get the same `401 WEBHOOK_SIGNATURE_INVALID`.
- After parsing, if the event's payment or refund belongs to another merchant, the event is stored as `IGNORED` with a warning and changes nothing.
- The old `POST /webhooks/razorpay` and `POST /webhooks/gateways/:gatewayCode` routes (without a merchant) are removed.

**Config.**
- `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET` are removed from `config.js` and `.env.example`.
- If any of them is still set, startup logs one warning that it is ignored (my call).
- `GATEWAY_CREDENTIALS_KEY` is added, with a generate command in `.env.example`.

**Logging.** `maskSensitiveData` masks `keySecret`, `webhookSecret`, `secret.data` and `GATEWAY_CREDENTIALS_KEY`.

**Panel.** The merchant drawer gets a **Gateway credentials** card (staff only), with one row per gateway showing:
- the name and a status badge;
- the Key ID, and each secret as `•••• last4`;
- when the keys were last verified;
- the webhook URL with a copy button;
- the actions Configure / Update, Disable / Enable, and Remove (with a confirmation).

Configure opens a form built from `fields`:
- secret inputs are password fields;
- on update, they are empty with the hint "Leave blank to keep the current value";
- saving shows the verification error inline when the gateway rejects the keys.

On the staff Gateways page, the "configured" column becomes "Merchants configured".

**Seed and tests.**
- The seed stores demo Razorpay test credentials for the Demo Store through the credentials service, skipping verification. Skipping is allowed only outside production, through an internal option, because the seed already uses the in-memory Razorpay mock.
- New factory: `createGatewayCredentials(merchantId, overrides)`.
- New tests, one per anti-goal in 8.4:
  - merchant A's call uses A's keys (asserted on the mock's Basic-auth header);
  - a webhook on A's URL signed with B's secret → 401;
  - a webhook on A's URL for B's payment → IGNORED, nothing changes;
  - no response, log or activity entry contains a secret;
  - a record copied to another merchant fails to decrypt;
  - a `401` from Razorpay doesn't open the circuit.
- Docs: `docs/ACQUIRERS.md` (declare `credentialFields`, implement `verifyCredentials`), `docs/CONTRACT.md`, `README.md` setup, and the OpenAPI paths.

### 8.7 Left to the builder

- The file layout of the credentials service (a `merchant/gatewayCredentials.js` beside `credentials.js` is the obvious place).
- Exact copy, and the error-message wording beyond the codes named above.
- Whether verification uses `healthCheck()` internally or a separate request, as long as it proves the keys authenticate.
