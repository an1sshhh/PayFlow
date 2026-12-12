# Roles, merchant onboarding credentials and merchant user logins — design

Date: 2026-12-12 · Status: approved (option 1; gateway data option A) · Scope: `payflow_api/` and `payflow_admin_panel/`

## 1. Intent

PayFlow is operated by Vernost staff, and clients (merchants) are onboarded by that staff. For example, Vernost onboards Parle.

- **Onboarding a merchant** generates its server credentials: a unique **MID** and a **secret**. The merchant's server sends both in headers on every merchant-API call (today `/api/v1/payments`, `/api/v1/refunds`; later the client-facing `/intents`, status and refund endpoints). PayFlow uses them to know which merchant the call is for.
- **Staff** (Super Admin, Admin) see every merchant's data in the panel.
- **Merchant employees** (for example Ramesh at Parle) get panel logins, created by staff. They see only their own merchant's data and can act on it: refund, capture, cancel, create test payments.

Why: to run PayFlow the way Vernost runs VePay. Vernost operates the platform, and each client gets credentials and logins limited to its own data.

## 2. Goals

1. Exactly three kinds of panel login: `super_admin`, `admin`, `merchant`. These replace `admin`, `owner`, `developer` and `analyst`.
2. Onboarding a merchant automatically creates its MID and its one active secret. The secret is shown once.
3. The merchant API authenticates with `X-Merchant-Id` + `X-Merchant-Secret`.
4. Staff create merchant user logins under a merchant. A merchant can have any number of them, and all have the same permissions.
5. A merchant user can never read or change another merchant's data. This is enforced by the API, not only hidden in the panel.

## 3. Non-goals

- Separate merchant panel (VePay's `vepay_new_merchant_panel` model). Everyone uses the one panel.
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

- Every existing `/core/gateways` endpoint becomes staff-only. That includes the list, detail, metrics and downtimes, because they hold Vernost's acquirer fees, limits, health, circuit state, and totals across all merchants.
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
