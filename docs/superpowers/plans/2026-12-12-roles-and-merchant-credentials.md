# Roles, merchant credentials and merchant user logins — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the four panel roles with `super_admin` / `admin` / `merchant`. Onboarding a merchant issues a MID and a one-time secret, which the merchant API checks through the `X-Merchant-Id` + `X-Merchant-Secret` headers. Staff create merchant user logins, and those users only ever reach their own merchant.

**Architecture:**
- **Scoping** (`requireRole` → `req.merchantId` → services filter) keeps its mechanism. "Unscoped" now means *staff* (either staff role) instead of `admin`.
- **The merchant secret** is an `ApiKey` record created inside `provisionMerchant`'s transaction. The `/core/api-keys` module is replaced by two credentials endpoints on the merchant.
- **The panel** follows the same permission matrix it reads from `/core/auth/me`.

**Tech Stack:** Node.js 22 CommonJS, Express 5, Mongoose 9, Joi, Jest + Supertest (real MongoDB replica set); Angular 21 standalone components, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-12-roles-and-merchant-credentials-design.md` — read it first; section numbers below (§6.x) refer to it.

## Global Constraints

- Role values exactly: `super_admin`, `admin`, `merchant`. Panel labels: "Super Admin", "Admin", "Merchant user".
- Merchant API headers exactly: `X-Merchant-Id`, `X-Merchant-Secret`. `X-API-Key` and `Authorization: Bearer pf_sk_…` are no longer accepted.
- Secret format stays `pf_sk_…`. Only its SHA-256 is stored, and the plain value is returned exactly once (create-merchant response or regenerate response).
- One active secret per merchant. Regenerate revokes the old one immediately (no grace period).
- Merchant-API auth failures for a bad or unknown secret, a MID mismatch, an unknown merchant, or a revoked or expired key all return `401 INVALID_CREDENTIALS` with the same message. A missing header returns `401 UNAUTHENTICATED`. A suspended merchant returns `403 MERCHANT_SUSPENDED`.
- Project rules from `payflow_api/CLAUDE.md` apply:
  - tabs, CommonJS, config only through `src/config.js`, no `console.log` in `src/`;
  - every route documented in OpenAPI (`tests/openapiCoverage.test.js` enforces it), `npm run lint` clean;
  - the `docs/CONTRACT.md` sections touched are updated in the same task.
- Panel: `npx ng build` finishes with 0 errors and 0 warnings; follow `docs/FRONTEND.md` (`pf-` components, all HTTP through `api.service.ts`).
- Seed logins (§6.6):
  - `superadmin@payflow.local` / `SuperAdmin@12345`
  - `admin@payflow.local` / `Admin@12345`
  - `ops@demo.payflow.local` and `finance@demo.payflow.local` / `Demo@12345`

  The Demo Store keeps MID `mer_demo000000000000000001` and secret `pf_sk_DemoKeyPayFlowLocalDevelopment0000000001`.
- The repository is **not a git repository**, so there are no commit steps. Each task ends with a checkpoint run instead. If the user runs `git init` first, commit at each checkpoint.

## Route guard table (decided; every task that touches a route uses it)

`ALL` = super_admin, admin, merchant · `STAFF` = super_admin, admin · `SUPER` = super_admin.

| Mount | Routes | Guard |
|---|---|---|
| `/core/auth` | `me`, `logout`, `change-password` | ALL (`register` removed) |
| `/core/dashboard` | `overview`, `timeseries`, `gateways`, `methods`, `failures` | ALL |
| `/core/dashboard` | `system` | STAFF |
| `/core/payments`, `/core/refunds` | every route (reads and writes) | ALL |
| `/core/webhooks` | `event-types`, `endpoints*`, `deliveries*` (incl. writes, replay, rotate, test) | ALL |
| `/core/webhooks` | `inbound-events` | STAFF |
| `/core/ledger` | `accounts*`, `transactions*`, `balance` | ALL |
| `/core/ledger` | `trial-balance` | STAFF |
| `/core/routing` | every route | STAFF |
| `/core/gateways` | `GET /options` (new, mounted before `/:gatewayCode`) | ALL |
| `/core/gateways` | `GET /`, `/:code`, `/:code/metrics`, `/:code/downtimes`, `/:code/transactions` | STAFF |
| `/core/gateways` | `PATCH /:code`, `POST /:code/health-check`, `POST /:code/circuit/reset` | SUPER |
| `/core/settlements` | every GET | STAFF |
| `/core/settlements` | `POST /generate` | SUPER |
| `/core/reconciliation` | every GET | STAFF |
| `/core/reconciliation` | `POST /run`, `POST /sync`, `PATCH /discrepancies/:id` | SUPER |
| `/core/activity-logs` | every route | STAFF |
| `/core/merchants` | `GET /`, `POST /`, every PATCH, `GET/POST /:id/credentials…` | STAFF |
| `/core/merchants` | `GET /:id`, `GET /:id/settings` | ALL + `scopeToMerchantParam` |
| `/core/users` | every route | STAFF (+ service rules, Task 3) |
| `/core/api-keys` | removed | — |

## Review Focus

1. **A merchant user names another merchant**, through `X-Merchant-Id`, `?merchantId=`, or a resource id from another merchant. Expected: `403` on scope, or `404` by id. Never data. (Task 2, isolation suite)
2. **A valid secret of merchant A sent with merchant B's MID.** Expected: `401 INVALID_CREDENTIALS`, not B's data and not A's data. (Task 5)
3. **An Admin tries to promote a merchant user to `admin`/`super_admin`, or edit, disable, reset or delete a staff user.** Expected: `403`. (Task 3)
4. **The last active super admin demotes or disables themselves.** Expected: `409 LAST_SUPER_ADMIN`. (Task 3)
5. **`GET /core/gateways/options` as a merchant user.** Expected: each item has exactly the keys `code`, `name`, `enabled`, with no `fees`, `limits`, `health` or `circuit`. (Task 2)

---

### Task 1: Role model, scoping core and test helpers (API)

**Files:**
- Modify: `payflow_api/src/types/roles.js`, `src/types/permissions.js`, `src/types/errorCodes.js`, `src/shared/utils/context.js`, `src/middleware/roleAccessCheck.js`, `src/middleware/auth.js`
- Modify: `payflow_api/tests/helpers/factories.js`, `tests/helpers/request.js` (role parts only; `asMerchant` comes in Task 5)
- Test: `payflow_api/src/middleware/roleAccessCheck.test.js` (create if absent), `src/types/permissions.test.js` (create if absent)

**Interfaces:**
- Produces:
  - `Roles = { SUPER_ADMIN: 'super_admin', ADMIN: 'admin', MERCHANT: 'merchant' }`
  - `StaffRoles = [SUPER_ADMIN, ADMIN]`
  - `RoleSets = { ALL, STAFF, SUPER }` (frozen arrays)
  - `isStaffRole(role: string): boolean`
  - `MerchantRoles` is removed.
- Produces: `RequestContext` gains `isStaff: boolean` and `isSuperAdmin: boolean`; `isAdmin` is **removed**. Replace every `ctx.isAdmin` / `isAdmin(req)` (18 API sites: `context.js`, `roleAccessCheck.js`, `user`, `merchant`, `apiKey`, `routing` and `activityLog` services, `scripts/lib/seedContext.js`) with `isStaff`.
- Produces: `roleAccessCheck` exports `isStaff(req)` instead of `isAdmin(req)`.
- Produces: `ErrorCodes.LAST_SUPER_ADMIN`. `LAST_OWNER` is removed in Task 3.
- Produces (factories):
  - `createUser(overrides)` defaults `role` to `Roles.MERCHANT` and requires `merchantId` unless the role is staff;
  - `createAdmin(overrides)`, `createSuperAdmin(overrides)`;
  - `createMerchantWithTeam(overrides)` → `{ merchant, user, user2, apiKey, apiKeySecret }` (two merchant users).

- [ ] **Step 1: Write the failing tests**
  - `roleAccessCheck.test.js`:
    - `admin and super_admin are unscoped: req.merchantId = X-Merchant-Id or null`;
    - `merchant user is pinned to own merchantId and gets 403 FORBIDDEN naming another merchant`;
    - `requireRole(RoleSets.SUPER) refuses admin with 403`;
    - `scopeToMerchantParam lets both staff roles name any merchant`.
  - `permissions.test.js`: `getPermissionsForRole('merchant')` has exactly these view entries:
    - Dashboard/Overview;
    - Payments/Transactions, Refunds, Test Payment;
    - Webhooks/Endpoints, Deliveries;
    - Ledger/Balances, Transactions;
    - Settings/Merchant Profile, Payment Configuration.

    It has write on Transactions, Refunds, Test Payment, Endpoints and Deliveries only. `getPermissionsForRole('admin')` has no write on Gateways/Gateways or Reconciliation/*, and `super_admin` has write on both. The matrix is §6.2 of the spec, with the API Keys row removed.
- [ ] **Step 2: Run them and confirm they fail.** Run `cd payflow_api && npx jest src/middleware/roleAccessCheck.test.js src/types/permissions.test.js`. Expected: FAIL (unknown role values).
- [ ] **Step 3: Implement.**
  - `roles.js`, `permissions.js` (matrix = §6.2), `context.js` (`isStaff = isStaffRole(role)`, `isSuperAdmin = role === Roles.SUPER_ADMIN`), `roleAccessCheck.js` (staff branch replaces the `Roles.ADMIN` comparisons), `auth.js` line ~54 (skip the merchant-status check for staff roles).
  - Then update `factories.js` and the `asUser` docs in `request.js`.
- [ ] **Step 4: Run the two test files again.** Expected: PASS. (The rest of the suite stays red until Task 2.)

### Task 2: Route guards, gateway options endpoint, isolation suite

**Files:**
- Modify: every `payflow_api/src/modules/*/route.js` listed in the route guard table; `src/modules/gateway/{route,controller,service}.js`; `src/docs/paths/` (gateway options); `docs/CONTRACT.md` §13 role columns
- Modify: the module tests that use old roles. Mechanical: `owner|developer` → `user`, `analyst` cases are deleted or become "merchant user" cases, `createAdmin` stays.
- Create: `payflow_api/tests/merchantIsolation.test.js`

**Interfaces:**
- Consumes: `RoleSets` (Task 1).
- Produces: `GET /core/gateways/options` → `200 data: [{ code, name, enabled }]`; service fn `listGatewayOptions(): Promise<ServiceResult>`; controller `listGatewayOptions`.

- [ ] **Step 1: Write `tests/merchantIsolation.test.js`.**
  - Setup: two merchants from `createMerchantWithTeam`, each with a payment (`createPayment`), a refund and a webhook endpoint.
  - As merchant A's user, for each family (payments list and by-id, refunds list and by-id, webhook endpoints and deliveries, ledger accounts and transactions, dashboard overview and gateways, merchant `GET /:id` and settings):
    - the list contains no B ids;
    - fetching B's id gives 404 (merchant `GET /:id` of B gives 403);
    - sending `X-Merchant-Id: B` gives 403.
  - Also as A's user:
    - every STAFF route in the table gives 403 (`/core/routing/rules`, `/core/gateways`, `/core/settlements`, `/core/reconciliation/reports`, `/core/activity-logs`, `/core/users`, `/core/merchants`);
    - `GET /core/gateways/options` gives 200, and every item has `Object.keys(item).sort()` equal to `['code','enabled','name']`.
  - As admin: `PATCH /core/gateways/razorpay`, `POST /core/settlements/generate` and `POST /core/reconciliation/run` give 403. As super_admin, the same calls are not refused (status ≠ 403).
- [ ] **Step 2: Run it and confirm it fails.** Run `npx jest tests/merchantIsolation.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Apply the guard table to every route file.
  - Add `listGatewayOptions` and register `router.get('/options', …)` above `/:gatewayCode`.
  - Add the OpenAPI path and update CONTRACT §13 role columns.
- [ ] **Step 4: Update the module tests to the new roles** (all `src/modules/**/*.test.js` and `tests/*.test.js` that reference owner, developer or analyst, except users, auth and apiKey, which belong to Tasks 3–5).
- [ ] **Step 5: Run the checkpoint.** Run `npm run lint && npx jest --testPathIgnorePatterns 'user|auth|apiKey|razorpay|paymentLifecycle|concurrency|foundation'`. Expected: PASS. Files that still use `asApiKey` are fixed in Task 5.

### Task 3: Users (staff vs merchant users, last super admin)

**Files:**
- Modify: `payflow_api/src/schema/user.js`, `src/modules/user/service.js`, `src/database/dbo/userDBO.js`, `src/types/errorCodes.js`, `src/modules/user/user.test.js` (or the existing user test file), CONTRACT users section

**Interfaces:**
- Produces: `countActiveSuperAdmins({ excludeUserId }?): Promise<number>` in `userDBO.js`. `countActiveOwners` and `LAST_OWNER` are removed, and so is the team lock (`withTeamLock`), which only served the owner rule.
- Rules (service):
  - `merchantId` is forbidden for staff roles and required for `merchant` (Joi `when` with `valid(...StaffRoles)`).
  - Create, update, reset or delete of a user whose current or target role is staff requires `ctx.isSuperAdmin`; otherwise `403 FORBIDDEN`.
  - A `merchant` user's `merchantId` must exist and be ACTIVE. Otherwise `404 MERCHANT_NOT_FOUND`, or `409 MERCHANT_SUSPENDED` for a suspended merchant.
  - Demoting, disabling or deleting the last active `super_admin` returns `409 LAST_SUPER_ADMIN`, "At least one active Super Admin must remain".
  - Changing a user's `merchantId` is not supported (not in the update schema).

- [ ] **Step 1: Write the failing tests:**
  - `admin creates a merchant user for any merchant` (201);
  - `admin cannot create an admin or super_admin` (403);
  - `admin cannot update, reset password of, or delete a staff user` (403 each);
  - `admin cannot promote a merchant user to admin` (403);
  - `super_admin creates an admin` (201, merchantId null);
  - `merchant user without merchantId` (400 VALIDATION_ERROR);
  - `staff user with merchantId` (400);
  - `user for a suspended merchant` (409 MERCHANT_SUSPENDED);
  - `last active super_admin cannot disable, demote or delete themselves` (409 LAST_SUPER_ADMIN), and with a second super_admin it succeeds;
  - `merchant user calling /core/users` (403).
- [ ] **Step 2: Run them and confirm they fail.** Run `npx jest src/modules/user`. Expected: FAIL.
- [ ] **Step 3: Implement the rules above.** The last-super-admin check runs inside a lease lock `lockKey`-style key `'users:super_admins'` so two concurrent demotions cannot both pass.
- [ ] **Step 4: Run them again.** Run `npx jest src/modules/user`. Expected: PASS.

### Task 4: Remove self-service sign-up

**Files:**
- Modify: `payflow_api/src/modules/auth/{route,controller,service}.js`, `src/schema/auth.js`, `src/docs/paths/` (delete register path), `src/types/activityActions` (drop `AUTH_REGISTERED` if unused), auth tests, CONTRACT auth section
- Modify: `auth/service.js` merchant check (`user.role === Roles.ADMIN` → `isStaffRole(user.role)`)

- [ ] **Step 1: Write the failing tests:**
  - `POST /core/auth/register` → 404;
  - login as super_admin, admin and merchant user each returns `permissions` equal to `getPermissionsForRole(role)`;
  - a merchant user of a suspended merchant gets the existing suspended-merchant login failure.
- [ ] **Step 2: Run them and confirm they fail.** Run `npx jest src/modules/auth`. Expected: FAIL (register still 201).
- [ ] **Step 3: Implement.** Delete the register route, controller, service, schema and OpenAPI entry, and the `selfService` option of `provisionMerchant`.
- [ ] **Step 4: Run them again.** Run `npx jest src/modules/auth tests/openapiCoverage.test.js`. Expected: PASS.

### Task 5: Merchant credentials (MID + secret) and merchant API auth

**Files:**
- Create: `payflow_api/src/modules/merchant/credentials.js`
- Modify:
  - `src/modules/merchant/{service,controller,route}.js` and `src/schema/merchant.js`;
  - `src/middleware/apiKeyAuth.js`, `src/app.js` (CORS headers), `src/shared/utils/maskSensitiveData.js`;
  - `tests/helpers/request.js`, `tests/helpers/factories.js`;
  - the 9 test files using `asApiKey`/`X-API-Key`;
  - OpenAPI (credentials paths and merchant-API security scheme), CONTRACT §13.15 and merchants.
- Delete: `payflow_api/src/modules/apiKey/` (route, controller, service, test), its mount in `app.js`, its OpenAPI paths. Keep `models/apiKey.js` and `shared/utils/crypto.js` `generateApiKey` / `hashApiKey`.

**Interfaces:**
- Produces (`credentials.js`):
  - `issueMerchantSecret(merchantId, ctx, { session, fixedSecret? }) → Promise<{ apiKey, secret }>`. It revokes any ACTIVE key of the merchant and creates one named "Merchant secret". `fixedSecret` is refused (throws) when `config.isProduction`.
  - `getCredentials(merchantId, ctx) → ServiceResult` with `{ mid, prefix, last4, createdAt, lastUsedAt }`.
  - `regenerateCredentials(merchantId, ctx) → ServiceResult` with `{ mid, secret, prefix, last4, createdAt }`. It runs in `withTransaction` and records the activity `MERCHANT_CREDENTIALS_REGENERATED`.
- Produces: `provisionMerchant(input, ctx, { fixedSecret? })`. `input.firstUser = { email, name, password }` is **required**; the old `owner` field is renamed to `firstUser`. The first user is created with `role: 'merchant'`. It returns data `{ merchant, settings, user, credentials: { mid, secret, prefix, last4 } }`, and `POST /core/merchants` returns that same shape.
- Produces: routes `GET /core/merchants/:merchantId/credentials` and `POST /core/merchants/:merchantId/credentials/regenerate` (STAFF).
- Produces: `extractMerchantCredentials(req) → { merchantId, secret } | null`. `validateMerchant` runs the check order of spec §6.8, and `req.apiKey` and `req.actor` are unchanged.
- Produces (test helper): `asMerchant(merchantId, secret, options?)`, replacing `asApiKey`.

- [ ] **Step 1: Write the failing tests:**
  - `POST /core/merchants as admin returns credentials.secret starting pf_sk_ once`. A following `GET …/credentials` has `prefix`/`last4` and no `secret` key.
  - `firstUser missing` → 400.
  - The secret works on `GET /api/v1/payments` with both headers (200).
  - `missing X-Merchant-Secret` → 401 UNAUTHENTICATED.
  - `merchant A secret with merchant B MID` → 401 INVALID_CREDENTIALS.
  - `unknown secret` → 401 INVALID_CREDENTIALS, with the same message as the mismatch.
  - `X-API-Key alone` → 401 UNAUTHENTICATED.
  - `regenerate`: old secret → 401, new secret → 200; the activity log has an entry.
  - `merchant user cannot GET credentials` → 403.
  - `suspended merchant` → 403 MERCHANT_SUSPENDED.
  - `maskSensitiveData({ 'x-merchant-secret': 'pf_sk_x' })` masks the value.
  - `CORS preflight allows X-Merchant-Secret`.
- [ ] **Step 2: Run them and confirm they fail.** Run `npx jest src/modules/merchant src/middleware`. Expected: FAIL.
- [ ] **Step 3: Implement** the interfaces above. Delete the apiKey module and update the 9 `asApiKey` test files to `asMerchant(merchant._id, apiKeySecret)`.
- [ ] **Step 4: Run the full API checkpoint.** Run `npm run lint && npm test`. Expected: all suites PASS, including `openapiCoverage`.

### Task 6: Seed, super-admin bootstrap, simulate script

**Files:**
- Modify: `payflow_api/scripts/seed.js` (header comment), `scripts/lib/seedRunner.js`, `scripts/lib/seedContext.js`, `scripts/simulateTraffic.js`
- Create: `payflow_api/scripts/createSuperAdmin.js`; add `"create-super-admin": "node ./scripts/createSuperAdmin.js"` to `package.json`

**Interfaces:**
- Consumes: `provisionMerchant(input, ctx, { fixedSecret })` (Task 5); `Roles` (Task 1).
- `createSuperAdmin.js`:
  - args `--email`, `--name`, `--force`;
  - reads the password from a hidden TTY prompt (or `PAYFLOW_SUPER_ADMIN_PASSWORD` when not a TTY) and validates it with the auth schema's password rule;
  - exits with status 1 when a super admin exists and `--force` is absent;
  - works in any `NODE_ENV`, never prints the password, and connects with `Database.connect()`.

- [ ] **Step 1: Write the failing test.** `scripts/createSuperAdmin.test.js` calls the script's exported `run({ email, name, password, force })` against a test DB. It checks:
  - first call creates a `super_admin`;
  - a second call without `force` rejects with "A Super Admin already exists";
  - with `force` it creates a second one.
- [ ] **Step 2: Run it and confirm it fails.** Run `npx jest scripts/createSuperAdmin.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement** the script.
  - Seed users: super admin and admin with no merchant; `ops@` and `finance@demo.payflow.local` as `merchant` users.
  - The Demo Store is provisioned with `firstUser` = ops and `fixedSecret` = the dev secret.
  - Update the seed summary printout and `simulateTraffic.js` headers (`X-Merchant-Id` + `X-Merchant-Secret`).
- [ ] **Step 4: Verify** against a local or scratch database, never `payflow` on Atlas without the user's go-ahead.
  - Run the test, then `MONGODB_URI=mongodb://127.0.0.1:27017/payflow_seedcheck?replicaSet=rs0 npm run seed -- --reset` with the local `mongod` running.
  - Expected: the summary lists the 4 logins and the Demo Store MID; the exit code is 0. Afterwards drop `payflow_seedcheck`.

### Task 7: Panel — roles, guards, navigation, removed pages

**Files:**
- Modify (panel `src/app/`):
  - `shared/models/auth.model.ts`, `shared/services/user.service.ts`, `shared/guards/admin-permission.guard.ts` (+ spec);
  - `shared/interceptors/auth.interceptor.ts`, `shared/layout/layout.component.ts`, `layouts/topbar/topbar.component.html`, `layouts/sidebar/*`;
  - `app.permissions.ts`, `app.routes.ts`, `modules/auth/auth.routes.ts`, the login page's register link;
  - every other `isAdmin()` use (27 sites: ledger, settings, routing-rules, transaction-view, user-management).
- Delete: `modules/auth/register/`, `api-keys/` and its route and permission entry.

**Interfaces:**
- Produces:
  - `UserRole = 'super_admin' | 'admin' | 'merchant'`, `STAFF_ROLES`, `ROLE_LABELS` (labels per Global Constraints);
  - `UserService.isStaff` and `UserService.isSuperAdmin` computed signals, replacing `isAdmin`. Merchant selection and the X-Merchant-Id header apply when `isStaff()`.

- [ ] **Step 1: Update the guard spec** with cases where a merchant user is refused `/routing-rules` and `/merchant`, an admin is allowed `/merchant`, and a super_admin is allowed `/gateway-config`. Run `npx ng test --watch=false`. Expected: FAIL.
- [ ] **Step 2: Implement** the interfaces and replace the `isAdmin()` uses, choosing `isStaff()` or `isSuperAdmin()` per the §6.2 matrix. Delete the register and API-keys pages.
- [ ] **Step 3: Run the checkpoint.** Run `npx ng test --watch=false && npx ng build`. Expected: tests PASS; the build has 0 errors and 0 warnings.

### Task 8: Panel — merchant onboarding, credentials, users, gateway names

**Files:**
- Modify (panel `src/app/`):
  - `merchant/merchant.service.ts`, `merchant/merchant-form/*`, `merchant/merchant-view/*`;
  - `user-management/*` (component, form, service);
  - `transactions/transactions.service.ts:328`, `settings/payment-configuration/payment-configuration.component.ts:177`;
  - `gateway-config/gateway-config.service.ts`, `routing-rules/routing-rules.service.ts`, `shared/models/gateway.model.ts`;
  - `settings/*` (show the MID on Merchant Profile).

**Interfaces:**
- Consumes: the API from Tasks 2, 3 and 5.
- Produces:
  - `MerchantService.createMerchant(value) → Observable<{ merchant, user, credentials }>`. The form's first-user fields are always required, and the `createOwner` toggle is removed.
  - `MerchantService.getCredentials(id)` and `regenerateCredentials(id)`.
  - `GatewayConfigService.listGatewayOptions() → Observable<GatewayOption[]>` with `GatewayOption = { code: string; name: string; enabled: boolean }`.
  - Strategy labels come from `STRATEGY_DESCRIPTIONS` and `ROUTING_STRATEGIES` constants. There's no `routing/strategies` call for merchant users.

- [ ] **Step 1: Write the failing spec(s).**
  - `merchant-form` spec: submitting without first-user email is invalid. After a successful create, the view shows the MID and the secret plus "This secret will not be shown again", and closing clears the secret from component state.
  - `user-form` spec:
    - an Admin's role options are `['merchant']`;
    - a Super Admin's are all three;
    - the merchant picker is required when the role is `merchant` and hidden for staff roles.
- [ ] **Step 2: Run them and confirm they fail.** Run `npx ng test --watch=false`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Merchant view: a Credentials section with MID, `prefix…last4` and last used, and a Regenerate button behind a confirm dialog that says the old secret stops working immediately; the new secret is shown once. A Users section lists the merchant's users (`GET /core/users?merchantId=`) with "Add user", which opens the user form preset to this merchant.
  - Transactions and Payment Configuration call `listGatewayOptions()`.
- [ ] **Step 4: Run the checkpoint.** Run `npx ng test --watch=false && npx ng build`. Expected: PASS, 0 errors and 0 warnings.

### Task 9: Docs and end-to-end verification

**Files:**
- Modify: `README.md` (logins table, curl example with the two headers, remove the Register and API-key mentions), `docs/FRONTEND.md` (roles, removed pages, merchant view sections), `docs/CONTRACT.md` (anything Tasks 2–5 did not already cover: role list, permission matrix, error codes `LAST_SUPER_ADMIN` / `INVALID_CREDENTIALS` on `/api/v1`), `payflow_api/CLAUDE.md` and `payflow_admin_panel/CLAUDE.md` where they name roles or `X-API-Key`.

- [ ] **Step 1: Search for leftovers.** Run `grep -rn -E "owner|developer|analyst|X-API-Key|api-keys|register" README.md docs payflow_api/src payflow_api/scripts payflow_admin_panel/src --include=*.{md,js,ts,html,yaml}`. Expected: no hits that refer to the removed roles, header, pages or endpoint.
- [ ] **Step 2: Run the full checks.** Run `cd payflow_api && npm run lint && npm test` and `cd payflow_admin_panel && npx ng test --watch=false && npx ng build`. Expected: all pass, 0 warnings.
- [ ] **Step 3: Smoke-test against the local seeded DB** (the `payflow_seedcheck` database from Task 6, re-seeded):
  1. Start the API.
  2. Log in as `admin@payflow.local`.
  3. Create a merchant "Parle" with first user `ramesh@parle.test` and note the secret.
  4. Run `curl` on `GET /api/v1/payments` with Parle's MID and secret: 200.
  5. Log in as Ramesh: the merchant picker is absent and the Demo Store's data is not visible.
- [ ] **Step 4: Hand back to the user.** Re-seeding the Atlas `payflow` database (`npm run seed -- --reset`, API stopped) deletes its current development data, so ask the user before doing it.
