# Merchant Other Settings and Notifications Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Merchant edit > Other Settings gets two enforced permission switches (Allow Refund, Allow Status Check API) and a stored More Contacts list on the PayFlow settings API; the reference-only fields and the Notifications tab are removed.

**Architecture:** The three new fields live on `MerchantSettings` and are written by the existing staff-only `PATCH /core/merchants/:id/settings`. Refunds read `permissions.allowRefund` inside the payment lock; a middleware on the five `/api/v1` read routes reads `permissions.allowStatusCheck`. The panel tab saves the switches with capture mode and limits in one PATCH; the More Contacts modal PATCHes `contacts` alone.

**Tech Stack:** API `vpay2/`: Node.js, Express, Mongoose, Joi, Jest + supertest (local MongoDB replica set). Panel `vpay1/`: Angular standalone components, signals, reactive forms, Vitest via `ng test`.

**Spec:** `docs/reference-port/PLAN-merchant-other-settings.md`

## Global Constraints

- Defaults: `permissions.allowRefund: true`, `permissions.allowStatusCheck: true`, `contacts: []`. No migration: an old settings document reads as the defaults.
- Refund refused: `409 REFUND_NOT_ALLOWED`, `details.reason: 'MERCHANT_REFUND_DISABLED'`, on `/api/v1` and `/core`, checked before the acquirer entry's `ACQUIRER_REFUND_DISABLED`.
- Status check refused: `403`, code `STATUS_CHECK_NOT_ALLOWED`, only for merchant API credentials on `GET /api/v1/payments`, `/api/v1/payments/:paymentId`, `/api/v1/payments/:paymentId/refunds`, `/api/v1/refunds`, `/api/v1/refunds/:refundId`. Never on `/core`, never on POSTs.
- Contacts: at most 20; `name` trimmed 1-120 chars required; `email` required, valid, lowercased; `phone` optional, `null` or `^\+?[0-9]{6,15}$`. A PATCH with `contacts` replaces the whole list.
- The CIF tab (`cifOnly` mode) keeps its current load/save (`merchant/others/byid`, `saveMerchant`) unchanged.
- Panel rules (vpay1 CLAUDE.md): no `any`, Pf components only (no raw HTML controls), no hardcoded colours, no red, no `console.log`, no `HttpClient` outside `ApiService`, no client or brand names.
- Do not commit. The user commits only when asked.

## Review Focus

- A PATCH sending only `permissions.allowRefund` must leave `allowStatusCheck` as it was → Task 1 test `merges one permission without resetting the other`.
- A refund replayed with the same Idempotency-Key after Allow Refund was turned off returns the original refund (201), not 409 → Task 2 test `replays an earlier refund after the switch is turned off`.
- With status check off, `POST /api/v1/payments` and capture still answer with the payment body → Task 3 test `still creates and captures`.
- A merchant user (not staff) cannot change permissions or contacts → Task 1 test `merchant users cannot change permissions or contacts`.
- After saving contacts in the modal, reopening it shows the saved list without a page reload → Task 4 test `reopening More Contacts shows the saved list`.

---

### Task 1: API settings fields (permissions, contacts)

**Files:**
- Modify: `vpay2/src/database/models/merchantSettings.js`
- Modify: `vpay2/src/schema/merchant.js` (`updateSettingsSchema`)
- Modify: `vpay2/src/modules/merchant/service.js` (`mergeSettings`)
- Modify: `vpay2/src/docs/paths/merchant.yaml`, `vpay2/src/docs/openapi.yaml` (MerchantSettings and the PATCH body), `docs/CONTRACT.md` (MerchantSettings fields, PATCH settings row)
- Test: `vpay2/src/modules/merchant/merchant.test.js` (in the `GET` and `PATCH /core/merchants/:merchantId/settings` blocks)

**Interfaces:**
- Produces: `MerchantSettings.permissions = { allowRefund: boolean, allowStatusCheck: boolean }`, `MerchantSettings.contacts = [{ name: string, phone: string|null, email: string }]`, returned by `GET` / `PATCH /core/merchants/:id/settings` and by `getMerchantSettings(merchantId)` (`database/dbo/merchantDBO.js`).

- [ ] **Step 1: Write the failing tests**

```js
it('returns the default permissions and no contacts for an old settings document', async () => {
	await MerchantSettings.updateOne({ merchantId }, { $unset: { permissions: '', contacts: '' } });
	const res = await asUser(staff).get(`/core/merchants/${merchantId}/settings`);
	expect(res.status).toBe(200);
	expect(res.body.data.permissions).toEqual({ allowRefund: true, allowStatusCheck: true });
	expect(res.body.data.contacts).toEqual([]);
});

it('merges one permission without resetting the other', async () => {
	await patch({ permissions: { allowStatusCheck: false } });
	const res = await patch({ permissions: { allowRefund: false } });
	expect(res.status).toBe(200);
	expect(res.body.data.permissions).toEqual({ allowRefund: false, allowStatusCheck: false });
});

it('replaces the whole contacts list and lowercases emails', async () => {
	await patch({ contacts: [{ name: 'Ops', phone: '+919800000000', email: 'Ops@Example.com' }, { name: 'Finance', email: 'fin@example.com' }] });
	const res = await patch({ contacts: [{ name: 'Ops', phone: null, email: 'ops@example.com' }] });
	expect(res.body.data.contacts).toEqual([{ name: 'Ops', phone: null, email: 'ops@example.com' }]);
	expect((await patch({ contacts: [] })).body.data.contacts).toEqual([]);
});

it('validates contacts and permissions', async () => {
	const bad = [
		{ contacts: [{ name: '', email: 'a@example.com' }] },
		{ contacts: [{ name: 'A', email: 'not-an-email' }] },
		{ contacts: [{ name: 'A', email: 'a@example.com', phone: '12' }] },
		{ contacts: Array.from({ length: 21 }, (_, i) => ({ name: `C${i}`, email: `c${i}@example.com` })) },
		{ permissions: { allowRefund: 'yes' } },
		{ permissions: {} },
	];
	for (const body of bad) expect((await patch(body)).status).toBe(400);
});

it('merchant users cannot change permissions or contacts', async () => {
	const res = await asUser(team.user).patch(`/core/merchants/${merchantId}/settings`).send({ permissions: { allowRefund: false } });
	expect(res.status).toBe(403);
});
```

`patch(body)` is the block's staff PATCH helper (add it if the block has none); `staff`, `team`, `merchantId` follow the file's existing fixtures.

- [ ] **Step 2: Run them and confirm they fail**

Run (from `vpay2/`, MongoDB started as in PROGRESS.md): `npx jest src/modules/merchant/merchant.test.js -t "settings"`
Expected: the new tests FAIL (unknown fields rejected with 400 / `permissions` undefined).

- [ ] **Step 3: Implement**
  - Model: `permissionsSchema` (`allowRefund`, `allowStatusCheck`: `{ type: Boolean, default: true }`, built with the file's `SUB` options) as `permissions: { type: permissionsSchema, default: () => ({}) }`; `contactSchema` (`name`, `phone` default null, `email`) as `contacts: { type: [contactSchema], default: [] }`.
  - Schema: `permissions: Joi.object({ allowRefund: Joi.boolean(), allowStatusCheck: Joi.boolean() }).min(1)`; `contacts: Joi.array().max(20).items(Joi.object({ name: Joi.string().trim().min(1).max(120).required(), phone: Joi.string().trim().pattern(/^\+?[0-9]{6,15}$/).allow(null).default(null), email: Joi.string().trim().lowercase().email().max(254).required() }))`.
  - `mergeSettings`: add `permissions: { ...current.permissions, ...input.permissions }` and `contacts: input.contacts ?? current.contacts`. `flatten` already writes arrays whole.
  - Docs: OpenAPI schema and CONTRACT.md rows for both fields with the Global Constraints values.

- [ ] **Step 4: Run them and confirm they pass**

Run: `npx jest src/modules/merchant/merchant.test.js tests/openapiCoverage.test.js`
Expected: PASS.

- [ ] **Step 5: No commit** (the user commits only when asked).

### Task 2: Merchant-wide Allow Refund

**Files:**
- Modify: `vpay2/src/modules/refund/service.js` (`createRefund`)
- Modify: `docs/CONTRACT.md` (refund errors), `vpay2/src/docs/paths/refund.yaml` / `payment.yaml` (the 409 reasons)
- Test: `vpay2/src/modules/refund/refund.test.js` (new `describe("the merchant's Allow Refund permission")` next to the acquirer one)

**Interfaces:**
- Consumes: `getMerchantSettings(merchantId, { session? })` from Task 1, returning `permissions.allowRefund`.

- [ ] **Step 1: Write the failing tests**

```js
const refundsOff = () => MerchantSettings.updateOne({ merchantId: team.merchant._id }, { $set: { 'permissions.allowRefund': false } });

it('Allow Refund off: 409 MERCHANT_REFUND_DISABLED on /api/v1 and /core, nothing reserved, no acquirer call', async () => {
	const payment = await createPayment(team.merchant._id);
	await refundsOff();
	const viaApi = await refundOf(payment, { amount: 1000 });
	expect(viaApi.status).toBe(409);
	expect(viaApi.body.error).toMatchObject({ code: 'REFUND_NOT_ALLOWED', details: { reason: 'MERCHANT_REFUND_DISABLED' } });
	const viaPanel = await asUser(team.user).post(`/core/payments/${payment._id}/refunds`).set('Idempotency-Key', 'panel-merchant-off').send({ amount: 1000 });
	expect(viaPanel.body.error.details.reason).toBe('MERCHANT_REFUND_DISABLED');
	expect(await Refund.countDocuments({ paymentId: payment._id })).toBe(0);
	expect(gateways.sim_bravo.refund).not.toHaveBeenCalled();
});

it('is checked before the acquirer entry', async () => {
	await createAcquirer(team.merchant._id, 'sim_bravo', { priority: 1, allowRefund: false });
	const payment = await createPayment(team.merchant._id);
	await refundsOff();
	expect((await refundOf(payment, { amount: 1000 })).body.error.details.reason).toBe('MERCHANT_REFUND_DISABLED');
});

it('replays an earlier refund after the switch is turned off', async () => {
	const payment = await createPayment(team.merchant._id);
	const first = await refundOf(payment, { amount: 1000 }, 'replay-key');
	await refundsOff();
	const again = await refundOf(payment, { amount: 1000 }, 'replay-key');
	expect(again.status).toBe(201);
	expect(again.body.data.id).toBe(first.body.data.id);
});
```

Use the fake-gateway spy name the file already uses for refund calls in place of `gateways.sim_bravo.refund`.

- [ ] **Step 2: Run them and confirm they fail**

Run: `npx jest src/modules/refund/refund.test.js -t "merchant's Allow Refund"`
Expected: FAIL (201 instead of 409).

- [ ] **Step 3: Implement** in `createRefund`, inside the lock, after the `earlier` replay and the refundable-status check, before the acquirer-entry check: read the payment's merchant settings; when `permissions?.allowRefund === false` return `fail(HttpStatus.CONFLICT, 'Refunds are turned off for this merchant', ErrorCodes.REFUND_NOT_ALLOWED, { reason: 'MERCHANT_REFUND_DISABLED' })`. Document the reason in CONTRACT.md and OpenAPI.

- [ ] **Step 4: Run them and confirm they pass**

Run: `npx jest src/modules/refund/refund.test.js`
Expected: PASS (old acquirer tests included).

- [ ] **Step 5: No commit.**

### Task 3: Allow Status Check API guard

**Files:**
- Create: `vpay2/src/middleware/statusCheck.js`
- Modify: `vpay2/src/modules/payment/apiRoute.js`, `vpay2/src/modules/refund/apiRoute.js`, `vpay2/src/types/errorCodes.js`
- Modify: `docs/CONTRACT.md` (section 13.15 and the error-code list), `vpay2/src/docs/paths/payment.yaml`, `refund.yaml` (403 on the five GETs)
- Test: `vpay2/src/middleware/statusCheck.test.js`

**Interfaces:**
- Consumes: `getMerchantSettings` (Task 1); `req.merchantId` set by `validateMerchant`.
- Produces: `requireStatusCheckAllowed(req, res, next)` (async Express middleware) and `ErrorCodes.STATUS_CHECK_NOT_ALLOWED = 'STATUS_CHECK_NOT_ALLOWED'`.

- [ ] **Step 1: Write the failing tests** (same fixtures as `refund.test.js`: `createMerchantWithTeam`, `createPayment`, `asMerchant`, `asUser`)

```js
const reads = (p, r) => [`/api/v1/payments`, `/api/v1/payments/${p}`, `/api/v1/payments/${p}/refunds`, `/api/v1/refunds`, `/api/v1/refunds/${r}`];

it('refuses the five merchant API reads with 403 STATUS_CHECK_NOT_ALLOWED when off', async () => {
	await statusCheckOff();
	for (const path of reads(payment._id, refund._id)) {
		const res = await api().get(path);
		expect(res.status).toBe(403);
		expect(res.body.error.code).toBe('STATUS_CHECK_NOT_ALLOWED');
	}
});

it('allows them when on', async () => {
	for (const path of reads(payment._id, refund._id)) expect((await api().get(path)).status).toBe(200);
});

it('never affects the panel', async () => {
	await statusCheckOff();
	expect((await asUser(team.user).get(`/core/payments/${payment._id}`)).status).toBe(200);
	expect((await asUser(team.user).get('/core/refunds')).status).toBe(200);
});

it('still creates and captures', async () => {
	await statusCheckOff();
	const created = await api().post('/api/v1/payments').set('Idempotency-Key', 'sc-create').send(validPaymentBody());
	expect(created.status).toBe(201);
	expect(created.body.data.id).toMatch(/^pay_/);
});
```

`statusCheckOff()` sets `permissions.allowStatusCheck: false` on the team's settings; `refund` is made with the existing refund factory or a POST refund; `validPaymentBody()` copies the body `payment.test.js` uses for `/api/v1/payments`. Add a capture call too if a manual-capture payment fixture exists.

- [ ] **Step 2: Run them and confirm they fail**

Run: `npx jest src/middleware/statusCheck.test.js`
Expected: FAIL (200 instead of 403; module missing).

- [ ] **Step 3: Implement** `requireStatusCheckAllowed`: `getMerchantSettings(req.merchantId)`; when `permissions?.allowStatusCheck === false` call `next(ApiError.forbidden('The status check API is turned off for this merchant', ErrorCodes.STATUS_CHECK_NOT_ALLOWED))`, otherwise `next()`; errors go to `next(error)`. Put it on the three GET routes in `payment/apiRoute.js` and the two in `refund/apiRoute.js`, after `validateMerchant`. Docs as listed.

- [ ] **Step 4: Run the API gates**

Run: `npm run lint && npm test`
Expected: lint clean; all suites pass (the known timing flakes `LockManager.test.js` / `razorpay.test.js` pass when rerun alone).

- [ ] **Step 5: No commit.**

### Task 4: Panel Other Settings (Permissions, More Contacts, reference fields removed)

**Files:**
- Modify: `vpay1/src/app/shared/models/merchant.model.ts`
- Modify: `vpay1/src/app/merchant/components/edit-merchant/components/other-settings/other-settings.component.{ts,html,scss}`
- Modify: `.../other-settings/other-settings.models.ts` (keep only `MerchantContact`, renamed fields)
- Modify: `.../other-settings/add-contact/add-contact.component.{ts,html}`
- Test: create `.../other-settings/other-settings.component.spec.ts`

**Interfaces:**
- Consumes: Task 1 fields on `PATCH merchants/:id/settings` via `MerchantService.updateSettings(id, body)`.
- Produces (panel types):
  - `MerchantPermissions { allowRefund: boolean; allowStatusCheck: boolean }`
  - `MerchantContact { name: string; phone: string | null; email: string }` (moved into `merchant.model.ts`, exported from `shared/models`)
  - `MerchantSettings` gains `permissions: MerchantPermissions; contacts: MerchantContact[]`
  - `UpdateMerchantSettingsRequest` gains `permissions?: Partial<MerchantPermissions>; contacts?: MerchantContact[]`
  - `AddContactComponent` inputs `merchantId: string`, `contacts: MerchantContact[]`, `readOnly: boolean`; outputs `saved: MerchantContact[]`, `closed: void`. The `apiPending` output goes.

- [ ] **Step 1: Write the failing spec** (`HttpTestingController`, the same setup as `bank-service.component.spec.ts`)

```ts
it('shows Payments, Amount limits and Permissions, and no reference sections', () => {
  for (const label of ['Capture mode', 'Amount limits', 'Allow Refund', 'Allow Status Check API', 'More Contacts']) expect(text()).toContain(label);
  for (const gone of ['Pay-Out', 'Hash Configuration', 'OAuth', 'Settlement', 'Status Check Rate Limit']) expect(text()).not.toContain(gone);
  http.expectNone((req) => req.url.includes('merchant/others/byid'));
});

it('saves permissions with capture mode and limits in one PATCH', () => {
  setSwitch('allowRefund', false);
  component.save().subscribe();
  const req = http.expectOne((r) => r.method === 'PATCH' && r.url.endsWith('/merchants/mer_1/settings'));
  expect(req.request.body).toEqual({ captureMode: 'auto', limits: { minAmount: 100, maxAmount: 50000000 }, permissions: { allowRefund: false, allowStatusCheck: true } });
});

it('disables the switches when read only', () => { /* readOnly input true -> both switch controls disabled */ });

it('reopening More Contacts shows the saved list', () => {
  openContacts(); addContact({ name: 'Ops', phone: '', email: 'ops@example.com' }); saveContacts();
  const req = http.expectOne((r) => r.method === 'PATCH');
  expect(req.request.body).toEqual({ contacts: [{ name: 'Ops', phone: null, email: 'ops@example.com' }] });
  req.flush(okSettings({ contacts: [{ name: 'Ops', phone: null, email: 'ops@example.com' }] }));
  openContacts();
  expect(text()).toContain('ops@example.com');
});

it('keeps the CIF mode on its own load', () => {
  createCifOnly();
  http.expectOne((r) => r.url.includes('merchant/others/byid'));
});
```

The helper names (`text`, `setSwitch`, `openContacts`, `addContact`, `saveContacts`, `okSettings`, `createCifOnly`) are the spec's own small helpers. The merchant fixture has `id: 'mer_1'` and default settings.

- [ ] **Step 2: Run it and confirm it fails**

Run (from `vpay1/`): `npx ng test --watch=false --include='**/other-settings.component.spec.ts'`
Expected: FAIL.

- [ ] **Step 3: Implement**
  - Form gains `permissions: FormGroup({ allowRefund, allowStatusCheck })` (nonNullable booleans), reset from `settings?.permissions ?? { allowRefund: true, allowStatusCheck: true }`. `saveCore` sends it in the same `updateSettings` body.
  - Template: a "Permissions" `pf-card` with two `pf-switch`es and descriptions: Allow Refund ("Off: every refund for this merchant is refused, from the API and the panel."), Allow Status Check API ("Off: the merchant's API credentials can't read payments or refunds. The panel is not affected."). The More Contacts button sits in that card's area. When not `cifOnly`: no sub-tabs, no extended sections, no spinner, no hash banner, no pending banner.
  - Remove the `extended` group, `PAYIN_SECTIONS`/`PAYOUT_SECTIONS`/templates, `toggleStatusCheck`, `skipStatusCheck`, hash and JSON helpers, and the template `base/filter` call. When `cifOnly`, keep loading `merchant/others/byid` into `cifTab().apply(doc)` and saving `cifTab().values()` with `config.saveMerchant`, as today. Drop imports that are no longer used.
  - `contacts = signal<MerchantContact[]>` reset from `merchant().settings?.contacts ?? []`, passed to the modal, and replaced on its `saved` output.
  - `AddContactComponent`: no loading; start from the `contacts` input; form fields `name` (required, max 120), `phone` (optional, `^\+?[0-9]{6,15}$`), `email` (required, email); columns Name / Phone / Email; `save()` calls `MerchantService.updateSettings(merchantId, { contacts })` with `phone: ''` sent as `null`, then emits `saved(settings.contacts)` and `closed`. Errors are toasted with `apiErrorMessage`.

- [ ] **Step 4: Run it and confirm it passes**

Run: `npx ng test --watch=false --include='**/other-settings.component.spec.ts'`
Expected: PASS.

- [ ] **Step 5: No commit.**

### Task 5: Remove the Notifications tab, final gates, docs

**Files:**
- Delete: `vpay1/src/app/merchant/components/edit-merchant/components/notifications/` (folder)
- Modify: `.../edit-merchant/edit-merchant.component.ts` (tab id union, footer-saved list, `tabs` entry, import, `notificationsTab` viewChild and its `case`), `.../edit-merchant.component.html` (the `@case ('notifications')` block)
- Modify: `docs/FRONTEND.md` (merchant edit tabs; Other Settings now Permissions and More Contacts), `docs/reference-port/PROGRESS.md` (new session 7 section and Next steps)
- Test: `.../edit-merchant/edit-merchant.component.spec.ts`

- [ ] **Step 1: Write the failing test**: in the tab-list test next to the TDR / MCP ACCESS lines, add `expect(text()).not.toContain('NOTIFICATIONS');`.

- [ ] **Step 2: Run it and confirm it fails**

Run: `npx ng test --watch=false --include='**/edit-merchant.component.spec.ts'`
Expected: FAIL.

- [ ] **Step 3: Implement**: delete the folder and every reference listed above; `grep -rn "notifications/notifications\|NotificationsComponent\|txn-notifications" vpay1/src` returns nothing. Update FRONTEND.md and PROGRESS.md (what was built, the decisions from the design doc, verification numbers).

- [ ] **Step 4: Run the panel gates**

Run: `npx ng build && npx ng test --watch=false`
Expected: build with 0 errors and 0 warnings; all spec files pass.

- [ ] **Step 5: Stop MongoDB if this session started it. No commit.**
