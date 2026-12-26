# Status-check rate limit: per-merchant skip flag — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A merchant-level boolean `skip_status_check_rate_limit` that, when strictly `true`, stops `POST /api/intent/check/status` from rejecting that merchant's transactions for being over `STATUS_CHECK_LIMIT`.

**Architecture:** The over-limit decision moves into one small pure helper (`statusCheckLimit.js`) so it can be unit-tested without loading the 8,000-line order service. `simpleValidateMerchant` reads the field and puts it on `req.body.merchant`; the controller hands it to `checkPaymentStatus` together with a logging callback; the service asks the helper instead of comparing the count itself. The counter keeps incrementing on every call.

**Tech Stack:** Node 22, Express 5, Mongoose, Jest (CommonJS, tabs, single quotes, semicolons).

**Spec:** `docs/superpowers/specs/2026-12-04-status-check-skip-rate-limit-design.md`

## Global Constraints

- Only a strict boolean `true` skips the limit. Missing, `false`, `'true'`, `1`, `null` all mean the limit applies.
- `status_check_count` still increments on every call (`$inc` line in `checkPaymentStatus` stays exactly as is).
- Default is off: `{ type: Boolean, default: false }`; no migration, no backfill.
- No header or body flag. `checkStatusSchema` is not touched.
- Logging must never throw into the request. No `console.log`; no credentials in any log line.
- Do not add the field to merchant-facing docs (`views/`), responses, or `/docs`: internal only.
- Do not edit `dist/` or `node_modules/`. Keep the diff to the files listed below.
- **Do not commit or push.** The user commits. Leave changes in the working tree on `feature/status-check-skip-rate-limit`.
- `npm run lint` is a bare `eslint` and unreliable here: lint the touched files directly with `npx eslint <files>` and `npx prettier --check <files>`.

## Review Focus

Likely to bite, most likely first. Each has a test in the task named in brackets.

1. The admin panel (built later) writes the field as a string or number, e.g. `'true'` or `1`: must not skip. [Task 1, Task 2]
2. Every existing merchant document lacks the field: the limit must still apply. [Task 1, Task 2]
3. Exactly `STATUS_CHECK_LIMIT` calls are allowed, the next is the first over the limit; a flagged merchant under the limit gets no "skipped" log line. [Task 1]
4. The request has no Kibana log slot (endpoint logging off) or `extraData` is missing: recording the skip must not throw. [Task 1]
5. Merchant A's flag must not leak to merchant B's next call (no shared or cached state). [Task 2]

---

## File Structure

| File | Change | Responsibility |
|---|---|---|
| `src/modules/order/statusCheckLimit.js` | create | `evaluateStatusCheckLimit`, `recordLimitSkip`: the decision and its log record |
| `src/modules/order/statusCheckLimit.test.js` | create | unit tests for both |
| `src/database/models/merchant.js` | modify (near line 226) | the new field |
| `src/middleware/intent.js` | modify (`simpleValidateMerchant`, lines ~501-565) | project the field, attach a strict boolean |
| `src/middleware/intent.skipStatusRateLimit.test.js` | create | middleware tests |
| `src/modules/order/service.js` | modify (`checkPaymentStatus`, lines ~950 and ~1050-1068) | use the helper |
| `src/modules/order/controller.js` | modify (`statusCheck`, lines ~187-200) | pass the flag and the callback |
| `src/modules/order/statusCheck.controller.test.js` | create | controller test |
| `docs/STATUS_CHECK_SKIP_RATE_LIMIT_ADMIN_PANEL_BRIEF.md` | create | hand-over for the later admin switch |

---

### Task 1: Decision helper and log record

**Files:**
- Create: `src/modules/order/statusCheckLimit.js`
- Test: `src/modules/order/statusCheckLimit.test.js`

**Interfaces:**
- Produces: `evaluateStatusCheckLimit({ count: number, limit: number, skipRateLimit: unknown }) => { blocked: boolean, skipped: boolean }`
- Produces: `recordLimitSkip(res: object, count: number) => void` (never throws)
- Both exported via `module.exports = { evaluateStatusCheckLimit, recordLimitSkip }`.

- [ ] **Step 1: Write the failing tests** in `statusCheckLimit.test.js` (plain Jest, no mocks):
  - `evaluateStatusCheckLimit` with `limit: 5`:
    - `count: 5, skipRateLimit: false` → `{ blocked: false, skipped: false }` (exactly the limit is allowed)
    - `count: 6, skipRateLimit: false` → `{ blocked: true, skipped: false }`
    - `count: 6, skipRateLimit: true` → `{ blocked: false, skipped: true }`
    - `count: 5, skipRateLimit: true` → `{ blocked: false, skipped: false }` (under the limit: nothing to log)
    - `count: 6` with `skipRateLimit` each of `undefined`, `null`, `'true'`, `1`, `'yes'` → `{ blocked: true, skipped: false }` (use `it.each`)
  - `recordLimitSkip`:
    - with `res = { locals: { __payflowLog: { req: { extraData: { method: 'POST', headers: { a: 'b' } } } } } }` and `count 7` → `extraData` equals `{ method: 'POST', headers: { a: 'b' }, statusCheckRateLimitSkipped: true, statusCheckCount: 7 }` (existing keys kept)
    - with `req` present but no `extraData` → `extraData` becomes `{ statusCheckRateLimitSkipped: true, statusCheckCount: 7 }`
    - with `res = {}`, `res = { locals: {} }`, and `res = undefined` → does not throw (`expect(() => ...).not.toThrow()`)

- [ ] **Step 2: Run it and see it fail**

Run: `npx jest src/modules/order/statusCheckLimit.test.js`
Expected: FAIL, "Cannot find module './statusCheckLimit.js'".

- [ ] **Step 3: Implement both functions in `src/modules/order/statusCheckLimit.js`.**
  `evaluateStatusCheckLimit`: `over = count > limit`; `blocked = over && skipRateLimit !== true`; `skipped = over && skipRateLimit === true`.
  `recordLimitSkip`: wrap the whole body in `try/catch` that swallows errors; write the two keys into `res.locals.__payflowLog.req.extraData` (create it if missing), spreading existing keys; do nothing when `res.locals.__payflowLog.req` is absent. Add a header comment saying why the strict `=== true` matters.

- [ ] **Step 4: Run it and see it pass**

Run: `npx jest src/modules/order/statusCheckLimit.test.js`
Expected: PASS, all tests green.

---

### Task 2: Field on the merchant, read by the status route

**Files:**
- Modify: `src/database/models/merchant.js` (after `mask_status_response`, line ~226)
- Modify: `src/middleware/intent.js` (`simpleValidateMerchant`: projection at lines ~503-516, attach block at lines ~558-565)
- Test: `src/middleware/intent.skipStatusRateLimit.test.js`

**Interfaces:**
- Produces: `req.body.merchant.skip_status_check_rate_limit: boolean` after `simpleValidateMerchant` calls `next()`. Always a boolean, `true` only when the stored value is `=== true`.

- [ ] **Step 1: Write the failing tests.** Copy the `jest.mock` header and the request/response builders from `src/middleware/intent.clientIpHeader.test.js` (it already drives `simpleValidateMerchant` with mocked `Merchant.findOne(...).lean()`). Merchant record has no `monitoring.whitelistipaddress`, so the IP block is skipped. Tests:
  - `attaches true when the stored value is true` → `req.body.merchant.skip_status_check_rate_limit === true`
  - `attaches false when the field is missing`
  - `it.each` over `'true'`, `1`, `null`, `'yes'` → attaches `false`
  - `asks the database for the field` → second argument of `Merchant.findOne` contains `skip_status_check_rate_limit: 1`
  - `does not carry one merchant's flag to the next call` → first call returns a record with the field `true`, second call (new `req`) returns one without it; second `req.body.merchant.skip_status_check_rate_limit === false`

- [ ] **Step 2: Run it and see it fail**

Run: `npx jest src/middleware/intent.skipStatusRateLimit.test.js`
Expected: FAIL (field not attached; projection missing it).

- [ ] **Step 3: Implement.**
  In `merchant.js` add `skip_status_check_rate_limit: { type: Boolean, default: false },` with a two-line comment (per-merchant, temporary, skips the per-transaction status-check limit; strict `true` only).
  In `simpleValidateMerchant` add `skip_status_check_rate_limit: 1` to the projection and `skip_status_check_rate_limit: checkmerchant.skip_status_check_rate_limit === true` to the object assigned to `req.body.merchant`. Do not change `validateMerchantWithCache` or any other function.

- [ ] **Step 4: Run it and see it pass**

Run: `npx jest src/middleware/intent.skipStatusRateLimit.test.js src/middleware/intent.clientIpHeader.test.js`
Expected: PASS for both files (the second proves nothing else in `simpleValidateMerchant` moved).

---

### Task 3: Service and controller wiring

**Files:**
- Modify: `src/modules/order/service.js` (`checkPaymentStatus` destructure at line ~952; limit block at lines ~1050-1068; add the `require` for the helper with the other local requires, alphabetised)
- Modify: `src/modules/order/controller.js` (`statusCheck`, the `checkPaymentStatus({...})` call at lines ~190-196; add the `require` for the helper)
- Test: `src/modules/order/statusCheck.controller.test.js`

**Interfaces:**
- Consumes: `evaluateStatusCheckLimit`, `recordLimitSkip` (Task 1); `req.body.merchant.skip_status_check_rate_limit` (Task 2).
- Produces: `checkPaymentStatus(payload)` payload now also accepts `skipRateLimit?: boolean` and `onLimitSkipped?: (count: number) => void`. The return shape is unchanged.

- [ ] **Step 1: Write the failing controller tests.** Copy the `jest.mock` header from `src/modules/order/intentClientIp.controller.test.js`, change the mocked `./service.js` to export `checkPaymentStatus: jest.fn()`, and add a `../../config.js` mock with `statusCheckLimit: 5` plus whatever else `controller.js` needs at load time. `checkPaymentStatus` resolves `{ success: true, data: { status: 'ok' }, order: { _id: 'order-1' }, stepStatus: 'CHECK_DONE' }`. Request is `{ query: {}, requestId: 'req-1', headers: { mid: 'M1' }, body: { identifier: 'T1', merchant: { id: 'm-id', skip_status_check_rate_limit: true } } }`. Tests:
  - `passes skipRateLimit true when the merchant flag is true` → `checkPaymentStatus` called with `expect.objectContaining({ skipRateLimit: true })`
  - `it.each` merchant flag `false`, `undefined`, `'true'` → called with `skipRateLimit: false`
  - `the callback records the skip on the request log` → take `onLimitSkipped` from the call's payload, call it with `7` on a `res` whose `locals.__payflowLog.req.extraData` is `{ method: 'POST' }`; expect `extraData` to equal `{ method: 'POST', statusCheckRateLimitSkipped: true, statusCheckCount: 7 }`
  - `the response to the merchant is unchanged` → `ApiResponse.success` called with the same `data` as before the change (no new keys)

- [ ] **Step 2: Run it and see it fail**

Run: `npx jest src/modules/order/statusCheck.controller.test.js`
Expected: FAIL (`skipRateLimit` not passed, `onLimitSkipped` undefined).

- [ ] **Step 3: Implement the controller.** In `statusCheck`, add to the `checkPaymentStatus({...})` argument: `skipRateLimit: req.body.merchant?.skip_status_check_rate_limit === true` and `onLimitSkipped: (count) => recordLimitSkip(res, count)`.

- [ ] **Step 4: Implement the service.** Add `skipRateLimit` and `onLimitSkipped` to the payload destructure. Keep the `findByIdAndUpdate` `$inc` and `currentCount` lines untouched. Replace `if (currentCount > statusCheckLimit) {` with `const { blocked, skipped } = evaluateStatusCheckLimit({ count: currentCount, limit: statusCheckLimit, skipRateLimit });` and `if (blocked) {`, leaving the returned object as is. After that block, `if (skipped)` call `onLimitSkipped?.(currentCount)` inside a `try/catch` that swallows errors (a logging fault must not stop the check). Update the step comment ("Step 2.5") to mention the merchant skip.

- [ ] **Step 5: Run the controller test and the helper test**

Run: `npx jest src/modules/order/statusCheck.controller.test.js src/modules/order/statusCheckLimit.test.js`
Expected: PASS.

- [ ] **Step 6: Check the service wiring by reading the diff.** The real `checkPaymentStatus` is not unit-tested (loading it needs ~45 mocks, and `binLookup.integration.test.js` avoids it for the same reason).

Run: `git diff -U4 src/modules/order/service.js`
Expected: only the destructure, the helper call, `if (blocked)`, and the `if (skipped)` callback block changed; the `$inc` and `currentCount` lines are identical.

---

### Task 4: Hand-over brief and final gates

**Files:**
- Create: `docs/STATUS_CHECK_SKIP_RATE_LIMIT_ADMIN_PANEL_BRIEF.md`

- [ ] **Step 1: Write the brief** for the person building the admin switch. Header: "Internal / Confidential", ref `VTL-ENG-STATUSRL-2026-001` (dept code and sequence assumed). Plain, direct, short. Cover: what it does; collection `merchants`, field `skip_status_check_rate_limit`, type Boolean, absent = off; write exactly `true` or `false` (a string or number will not skip); label suggestion "Skip status check rate limit" in the merchant details tab; takes effect on the merchant's next status call, no restart or cache clear; the transaction counter keeps counting while it is on, so turning it off re-applies the limit to transactions already over it; each skipped call shows `statusCheckRateLimitSkipped: true` and `statusCheckCount` in the Kibana request line's `extraData`; it is temporary, so list who has it on with `{ skip_status_check_rate_limit: true }`; internal only, not for merchant docs or API responses. Markdown only; do not add a `.docx` unless asked.

- [ ] **Step 2: Run the targeted tests**

Run: `npx jest src/modules/order/statusCheckLimit.test.js src/modules/order/statusCheck.controller.test.js src/middleware/intent.skipStatusRateLimit.test.js src/middleware/intent.clientIpHeader.test.js`
Expected: PASS, all four files green.

- [ ] **Step 3: Lint and format the touched files**

Run: `npx eslint src/modules/order/statusCheckLimit.js src/modules/order/statusCheckLimit.test.js src/modules/order/statusCheck.controller.test.js src/middleware/intent.skipStatusRateLimit.test.js src/database/models/merchant.js && npx prettier --check src/modules/order/statusCheckLimit.js src/modules/order/statusCheckLimit.test.js src/modules/order/statusCheck.controller.test.js src/middleware/intent.skipStatusRateLimit.test.js src/modules/order/service.js src/modules/order/controller.js src/middleware/intent.js src/database/models/merchant.js`
Expected: no new eslint errors in the new files; prettier reports all files formatted. `service.js`, `controller.js` and `intent.js` are large legacy files: run `npx eslint` on each and report only errors on lines this diff touches (check against `git diff -U0`); the `hasOwnProperty` error in `controller.js` is pre-existing.

- [ ] **Step 4: Confirm the scope.**

Run: `git status --short`
Expected: exactly the nine files in the File Structure table, plus the untracked spec and plan under `docs/superpowers/`; nothing else, nothing staged or committed.

- [ ] **Step 5: Report.** State what passed, and that the real `checkPaymentStatus` was verified by diff reading, not by a test. The full suite is not run: it has known pre-existing failures (118 tests as of 2026-12-02), so only the targeted files above are claimed.
