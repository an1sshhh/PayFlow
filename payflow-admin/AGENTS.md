# AGENTS.md - payflow-admin

PayFlow's admin panel: Angular 21, standalone components, zone-based change detection,
TypeScript strict. It talks only to the API's panel endpoints (`http://localhost:4000/core`,
`src/environments/environment.ts`). API shapes come from `../docs/CONTRACT.md`; panel rules and
the full `pf-` component reference are in `../docs/FRONTEND.md`.

```bash
npm start                   # ng serve on :4200 (API on :4000)
npx ng build                # must end with 0 errors and 0 warnings
npx ng test --watch=false   # Vitest
```

## Rules

- Standalone components only (no NgModules), `templateUrl` + `styleUrls` (no inline templates or
  styles), built-in control flow (`@if`, `@for`, `@switch`), signals for component state.
- Reactive Forms only.
- No `any`. Use the models in `shared/models`; `unknown` + narrowing for free-form JSON.
- All HTTP goes through `ApiService` (`shared/services/api.service.ts`); never inject
  `HttpClient` in a feature. Endpoints are relative to `/core`:
  `this.api.get<Payment[]>('payments', query)`.
- Never keep or show a secret by default: the merchant secret stays masked and is fetched with
  `MerchantService.revealSecret()` only when the user presses the eye button.
- Business logic (query and body building, mapping API records to rows, charts and timelines,
  polling) lives in the feature's service. Components hold state and react to events.
- Every API call shows a loading state (`pf-table [loading]`, `pf-button [loading]`,
  `pf-card [loading]`, `pf-spinner`). The interceptor already toasts errors; pass
  `skipErrorToast: true` only when the page renders the error itself.
- Feature pages use the `pf-` components, never raw `<button>`, `<input>`, `<select>` or `<table>`.
- Every page works at 390 px wide (`@use 'mixins' as *;` then `@include mobile { ... }`).

## Where things go

| What | Where |
|---|---|
| A feature page | `src/app/<feature>/<feature>.component.ts|html|scss` |
| Its API calls and mapping | `src/app/<feature>/<feature>.service.ts` |
| Its sub-routes | `src/app/<feature>/<feature>.routes.ts` exporting `export const FEATURE_ROUTES: Routes` |
| Dialogs, tabs, sub-views | `src/app/<feature>/<sub-component>/` |
| Auth pages / dashboard | `src/app/modules/auth/`, `src/app/modules/dashboard/` |
| Route registration | `src/app/app.routes.ts`: lazy `loadComponent` / `loadChildren` under the layout route with `canActivate: [AuthGuard, adminPermissionGuard]` and `data: { permission: PAGE_PERMISSIONS.<key> }` |
| Page permissions | `src/app/app.permissions.ts` (`{ parentLabel, childLabel }`, matched against the permissions returned at login) |
| Shell | `src/app/layouts/` (main layout, sidebar, topbar) |
| Design system | `src/app/shared/components/{forms,data,ui,layout,notification,navigation}-components/`, exported from each `index.ts` |
| Guards / interceptor | `src/app/shared/guards/`, `src/app/shared/interceptors/auth.interceptor.ts` |
| API types | `src/app/shared/models/*.model.ts` (barrel `index.ts`) |
| Shared services | `src/app/shared/services/` (api, auth, storage, toaster, dialog, user) |
| Helpers / pipes | `src/app/shared/utils/` (money, date, form), `src/app/shared/pipes/` (`pfMoney`, date) |

## Talking to the API

- Every response is `ApiResponse<T>` = `{ status, message, data, error, pagination? }`. Lists
  carry `pagination: { currentPage, limit, totalPages, totalItems }`; unwrap single records
  with `.pipe(toData())`.
- Failures arrive as `ApiError` (`message`, `status`, `code`, `issues`). Map validation issues
  onto form controls with `applyServerIssues(form, error.issues)`.
- List filters are plain query objects; arrays are sent comma separated, dates as ISO strings.
  Sorting uses one field with an optional `-` prefix (`-createdAt`).
- Create payment, capture, cancel and refund send an `idempotencyKey` generated when the form
  or dialog opens.
- `AuthInterceptor` adds the bearer token, sends the staff user's selected merchant as
  `X-Merchant-Id`, refreshes an expired session once, and signs out on a disabled user or a
  suspended merchant.
- Roles: `super_admin` and `admin` (staff, every merchant), `merchant` (one merchant). Hide
  write actions with `userService.canWritePage(PAGE_PERMISSIONS.x)`; the API enforces the same
  rules.

## Money and display

- Amounts are integer minor units in both directions. Show them with `pfMoney` / `formatMoney`;
  convert typed input with `toMinorUnits()` and back with `fromMinorUnits()`. Never do arithmetic
  on formatted strings or floats.
- Rates from the API are 0-1 ratios; fees are basis points (`formatBps`).

## Theme

- Colours, fonts and spacing only through the CSS custom properties in `src/styles.scss`
  (`var(--color_primary)`, `var(--spacing-md)` ...). Never hardcode a colour in a component.
- Primary `#1A5FBE`, navy `#0D1B2A`, accent green `#3CB371`, white page background, Arial
  everywhere.
- Never use red. Failed and error states use the amber warning variables or navy tones.
- The product is called "PayFlow"; no other company or brand names in the UI or comments.
