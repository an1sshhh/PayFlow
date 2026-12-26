# CLAUDE.md

Guidance for working in `payflow_hostpage_js` — the **PayFlow** payment host-page &
checkout backend. Read `docs/ARCHITECTURE.md` for the full map; this file is the
quick reference loaded every session.

## What this is

Node.js + **Express 5** + **MongoDB (Mongoose)** monolith. It serves the
marketing site + developer docs, hosts checkout/3DS pages (EJS), and exposes
payment APIs that orchestrate **40+ acquirers** behind a common interface.
This is a live payment system — correctness, money math, and security are
non-negotiable. Node ≥ 22.16, npm ≥ 11.4. **CommonJS only** (`require` /
`module.exports`, no ESM `import`).

## Code style (enforced by ESLint + Prettier)

- **Tabs** for indentation, **single quotes**, **semicolons** required.
- Imports ordered builtin → external → internal, alphabetised, newline between
  groups. `npm run lintfix` auto-fixes most style issues.
- `console.log` is **silenced globally in `app.js`** — never debug with it. Use
  the Winston logger.

## Module pattern (core convention)

Features live in `src/modules/<name>/` as a layered triplet:

| File | Responsibility |
|---|---|
| `route.js` | Express `Router()`; wires middleware → controller. `module.exports = router`. |
| `controller.js` | HTTP glue only: validate, call service, respond via `ApiResponse`. **No DB / business logic.** `try/catch` → `next(error)`. |
| `service.js` | Business logic + Mongoose access. Returns plain `{ success, statusCode, message, data }` (never touches `res`). |

Validation schemas live alongside the module or in `src/schema/` (Zod or Joi).
Canonical small example: **`src/modules/report/`** + `src/schema/customReport.js`.

### Controller shape
```js
const handler = async (req, res, next) => {
	try {
		const validation = validateX(req.body);
		if (!validation.success) {
			throw ApiError.badRequest(validation.message, { status: false, message: validation.message });
		}
		const result = await someService(req.body.merchant.id, validation.data);
		if (!result.success) {
			throw ApiError.internal(result.message, { status: false, message: result.message });
		}
		return ApiResponse.success(res, { status: true, message: result.message, data: result.data }, result.message);
	} catch (error) {
		next(error);
	}
};
```

### Response & errors
- Success: `ApiResponse.success | .created | .render | .redirect` (`core/ApiResponse.js`).
- Errors: throw `ApiError.badRequest|unauthorized|forbidden|notFound|internal|...`
  then `next(error)`. The global `apiErrorHandler` normalises the JSON envelope —
  don't hand-roll error responses.
- Wire new routers in **`src/app.js`** under the right mount (`/api`, `/core`,
  `/payoutapi`, `/assets`, `/`).

## Auth

Merchant-facing APIs authenticate via `mid` + `password` headers. Use
`middleware/intent.js` (`validateMerchant`, `simpleValidateMerchant`,
`validateMerchantWithCache`). Merchant context is attached to `req.body.merchant`.

## Payment acquirers

Contract: `src/modules/payment/acquirers/IAcquirerClient.js` — clients implement
`createOrder`, `statusCheck`, `webhook`. To add one:

1. Create `acquirers/<name>/<mode>/index.js` (`mode` = `seamless` | `nonseamless`,
   some have `qr`); export a class extending `IAcquirerClient`. Copy the closest
   existing acquirer of the same mode.
2. Register in `RegisterAcquirers.js`:
   `AcquirerFactory.register('<NAME>_<MODE>', new <Name><Mode>Client())`
   (key upper-cased; add import alphabetically).
3. Add a colocated `*.test.js`. Restart to pick up registration.

Resolved at runtime via `AcquirerFactory.getClient(acquirer, mode)`.

## Data layer

Models in `src/database/models/*.js`. The `orders` collection (`order.js`) is the
spine; refunds in `refundModel.js`; points in `xlsPoints.js`. Status values are
app-defined strings, not Mongoose enums. Use `src/database/dbo/` helpers where present.

## Money & security rules

- **Money is in minor units** where the models say so (e.g. `remaining_amnt`).
  Respect `prev_amount` vs `amount` for points/redemption. Verify math against
  `modules/payment/order_calculations.js`.
- **Never log PAN/CVV/secrets**; mask via `shared/utils/maskSensitiveData.js`.
- Do not weaken auth, validation, CORS/CSP, encryption (`shared/utils/crypt.js`,
  `crypto.js`, `node-jose`, `rsaExpress.js`), or rate limiting without instruction.
- Never commit `.env`, keys, or credentials.

## Build / run / quality gates

```bash
npm run start:dev   # nodemon ./src/index.js (dev)
npm run build       # clean + build.js + copy assets into dist/
npm start           # node dist/index.js
npm run lintfix     # auto-fix style
npm run lint        # must pass clean
npm test            # jest (targeted: npx jest <path-or-pattern>)
```

Run `lint` + relevant `test` before reporting a task done; state what passed and
what was skipped. Add/update Jest tests for payment/acquirer/calculation changes
(property-based tests use `fast-check`).

## Scope discipline

- Edit `src/` and `views/`; **never edit `dist/`** (build output) or `node_modules/`.
- Keep diffs minimal and focused; don't refactor unrelated code.
- Commit/push only when explicitly asked; branch first if on `master`.
