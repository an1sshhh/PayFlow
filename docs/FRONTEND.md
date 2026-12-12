# PayFlow admin panel - frontend guide

Version 1. Companion to `docs/CONTRACT.md` (API shapes: sections 4, 10, 13, 14 and 17). This file is the single source of truth for the panel: folder ownership, the page layout standard, the shared services and models, and every `pf-` design-system component.

The panel lives in `payflow_admin_panel/` (Angular 21). It follows the same structure as the team's existing Angular admin panel: standalone components, one folder per feature directly under `src/app/`, a shared design system in `src/app/shared/components/`, `ApiService` for all HTTP, and lazy routes guarded by `AuthGuard` + `adminPermissionGuard`.

```bash
cd payflow_admin_panel
npm start                 # ng serve on http://localhost:4200 (API expected on http://localhost:4000)
npx ng build              # production build - must finish with zero errors and zero warnings
npx ng test --watch=false # vitest unit tests
```

Development accounts (seeded by the API): `admin@payflow.local` / `Admin@12345` (platform admin), `owner@demo.payflow.local`, `developer@demo.payflow.local`, `analyst@demo.payflow.local` / `Demo@12345`.

---

## 1. Ownership: who fills which folder

Only create or edit files inside the folders you own. Everything else is FE-LEAD (foundation); if you need a change there (a new icon, a new component input, a model field), make the smallest additive change and list it in your report, or ask.

| Engineer | Owns (create everything inside; replace the placeholder components) |
|---|---|
| **FE-1** | `src/app/modules/dashboard/` (DashboardComponent), `src/app/transactions/` (list `transactions.component`, `transaction-view/`, `refund-amount/` (create it: refund drawer / form used by transaction-view), `new-test-payment/`, `transactions.routes.ts`, optional `transactions.service.ts`), `src/app/refunds/` |
| **FE-2** | `src/app/gateway-config/`, `src/app/routing-rules/`, `src/app/routing-simulator/`, `src/app/merchant/`, `src/app/api-keys/`, `src/app/user-management/`, `src/app/settings/`, `src/app/activity-list/` |
| **FE-3** | `src/app/webhooks/`, `src/app/ledger/`, `src/app/settlements/`, `src/app/reconciliation/` |
| **FE-LEAD** | everything else: `app.*`, `app.permissions.ts`, `layouts/`, `modules/auth/`, `shared/**`, `styles.scss`, `styles/`, `environments/`, configs |

Each owned folder currently holds a **placeholder** `<feature>.component.ts|html|scss` (page header + "not available yet"). Keep the file names, the class name and the selector (the routes import them), and replace the content.

### 1.1 Files per feature (exact)

```
src/app/<feature>/
  <feature>.component.ts | .html | .scss     the page (class name below - keep it)
  <feature>.service.ts                       API calls + mapping for this feature (recommended)
  <feature>.routes.ts                        only when the feature has sub-routes (UPPER_SNAKE constant)
  <sub-component>/<sub-component>.component.ts | .html | .scss    drawers, tabs, sub-views
  *.spec.ts                                  optional unit tests (vitest)
```

| Route | Folder | Component class (keep) | Permission (`PAGE_PERMISSIONS.<key>`) | API (CONTRACT section) |
|---|---|---|---|---|
| `/dashboard` | `modules/dashboard` | `DashboardComponent` | `dashboard` | 13.14 |
| `/transactions` | `transactions` (via `TRANSACTIONS_ROUTES`) | `TransactionsComponent` | `transactions` | 13.8 |
| `/transactions/new` | `transactions/new-test-payment` | `NewTestPaymentComponent` | `testPayment` (child route) | 13.8 `POST`, 13.15 body |
| `/transactions/:paymentId` | `transactions/transaction-view` | `TransactionViewComponent` | `transactions` | 13.8 |
| `/refunds` | `refunds` | `RefundsComponent` | `refunds` | 13.9 |
| `/settlements` | `settlements` | `SettlementsComponent` | `settlements` (admin only) | 13.12 |
| `/reconciliation` | `reconciliation` | `ReconciliationComponent` | `reconciliation` (admin only) | 13.13 |
| `/ledger` | `ledger` | `LedgerComponent` | `ledger` | 13.11 |
| `/gateway-config` | `gateway-config` | `GatewayConfigComponent` | `gatewayConfig` | 13.6 |
| `/routing-rules` | `routing-rules` | `RoutingRulesComponent` | `routingRules` | 13.7 |
| `/routing-simulator` | `routing-simulator` | `RoutingSimulatorComponent` | `routingSimulator` | 13.7 `POST /routing/simulate` |
| `/api-keys` | `api-keys` | `ApiKeysComponent` | `apiKeys` | 13.4 |
| `/webhooks` | `webhooks` | `WebhooksComponent` | `webhooks` | 13.10 |
| `/merchant` | `merchant` | `MerchantComponent` | `merchants` (admin only) | 13.2 |
| `/user-management` | `user-management` | `UserManagementComponent` | `users` | 13.3 |
| `/activity-log` | `activity-list` | `ActivityListComponent` | `activityLog` | 13.5 |
| `/settings` | `settings` | `SettingsComponent` | `settings` | 13.2 (`/merchants/:id` + `/settings`) |

**Acquirers (Dec 2026).** PayFlow ships one real acquirer, `razorpay`, in test mode (CONTRACT 12.1); the simulated gateways and their panel controls are gone. Other acquirers are onboarded in the API's code by the platform owner (docs/ACQUIRERS.md); the panel then shows them from `GET /gateways` (add the code to `GATEWAY_CODES` in `common.model.ts` so it also appears in the list filters).

- Gateway Configuration shows each gateway's `configuration` (configured / not configured / refused, mode, webhook secret set or not - flags only, never a key or secret), plus enabled, priority, fees, limits, health, circuit and metrics, and a note that acquirers are onboarded in code.
- New test payment: a payment at an acquirer with a hosted checkout is created `PENDING` with `nextAction: { type: 'redirect', url, expiresAt }`. The page offers "Open checkout page" (new tab, `noopener`) and "Refresh status"; the payment page shows the same link in its pending banner and keeps polling. `503 GATEWAY_NOT_CONFIGURED` (no acquirer has keys) is shown as its own banner with a link to Gateway Configuration; nothing was stored, so the same form can be submitted again once keys exist. There are no simulation hints any more.
- Reconciliation: "Acquirer sync" (`POST /reconciliation/sync`, admin) pulls the acquirers' transactions of a period before a run; the run drawer sends `syncFirst` (default on) and the report shows `summary.sync`.

Need sub-routes (e.g. `/webhooks/deliveries/:id`)? Create `<feature>.routes.ts` exporting `export const WEBHOOKS_ROUTES: Routes = [...]` (lazy `loadComponent` children, `canActivate: [adminPermissionGuard]` + `data.permission` on children that need a different permission), and ask FE-LEAD to switch the entry in `app.routes.ts` from `loadComponent` to `loadChildren`. FE-1's `transactions.routes.ts` already works that way and is the example. Tabs inside one page (pf-tabs) need no routes.

---

## 2. Rules (non-negotiable)

- **Standalone components only**, `templateUrl` + `styleUrls` (no inline templates or styles), new control flow (`@if`, `@for`, `@switch`), **Reactive Forms** only, zone-based change detection. Signals (`signal`, `computed`, `input()`, `output()`) are the default for component state.
- **No `any`** anywhere (use the models; `unknown` + narrowing for free-form JSON).
- **All HTTP through `ApiService`** (never inject `HttpClient` in a feature). Endpoints are relative to `/core`: `this.api.get<Payment[]>('payments', query)`.
- **Business logic in services** (`<feature>.service.ts`): building queries and bodies, mapping API records to table rows / timeline items / chart series, polling. Components hold state and react to events.
- **Every API call shows a loading state** (`pf-table [loading]`, `pf-button [loading]`, `pf-card [loading]`, `pf-spinner`, skeletons). Errors: the interceptor already shows a snackbar; add `skipErrorToast: true` only when you render the error yourself (form field errors, inline banner).
- **Use the pf- components**, never raw `<button>`, `<input>`, `<select>`, `<table>` in feature pages.
- **Theming only through CSS variables** from `src/styles.scss` (`var(--color_primary)`, `var(--spacing-md)` ...). Never hardcode a colour. **Never use red** (failures are navy or amber, see pf-badge). Arial everywhere (inherited). White page background.
- **Responsive**: every page works at 390px wide. Use the global layout classes and the mixins (`@use 'mixins' as *;` then `@include mobile { ... }`, `tablet`, `desktop`, `below-desktop`).
- **Money** arrives and is sent as integer minor units. Display with `pfMoney` / `formatMoney`; convert typed amounts with `toMinorUnits()`; never do arithmetic on formatted strings or floats.
- **Product name** "PayFlow" only; no company names anywhere in the UI or code comments.
- `npx ng build` must stay at zero errors and zero warnings (unused imports in a standalone component are warnings).

---

## 3. Page layout standard

Every page:

```html
<div class="page-container">
  <!-- 1. Header: title, subtitle, actions (write actions only when canWrite) -->
  <pf-page-header title="Transactions" subtitle="Every payment routed through PayFlow">
    @if (canWrite) {
      <pf-button page-actions label="New test payment" icon="plus" (clicked)="create()"></pf-button>
    }
    <pf-button page-actions icon="refresh" variant="ghost" ariaLabel="Refresh" (clicked)="reload()"></pf-button>
  </pf-page-header>

  <!-- 2. Filters -->
  <form class="filters-section" [formGroup]="filters">
    <pf-search-bar class="filter-grow" formControlName="q" placeholder="Payment id, order id or email" (search)="apply()"></pf-search-bar>
    <pf-multi-select formControlName="status" placeholder="All statuses" [options]="statusOptions"></pf-multi-select>
    <pf-date-picker formControlName="from" placeholder="From"></pf-date-picker>
    <div class="filter-actions">
      <pf-button label="Apply" size="sm" (clicked)="apply()"></pf-button>
      <pf-button label="Reset" size="sm" variant="ghost" (clicked)="reset()"></pf-button>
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

Global layout classes (`src/styles.scss`): `.page-container`, `.page-header` (rendered by pf-page-header), `.filters-section` (children `.filter-grow`, `.filter-actions`), `.pagination-wrapper`, `.form-grid` (+ `.form-grid-full` child), `.form-actions`, `.stats-grid` (KPI tiles), `.card-grid` (cards), `.section-title`, utilities `.text-muted`, `.text-strong`, `.text-right`, `.text-nowrap`, `.tabular-nums`, `.mono`, `.visually-hidden`, `.hide-on-mobile`, `.show-on-mobile`, `.pf-skeleton`.

Detail pages: `pf-page-header` with `backLink` and `breadcrumbs`, a status `pf-badge` in the `page-title-extra` slot, then `pf-card`s holding `pf-list-view`, `pf-tabs`, `pf-timeline`, `pf-table`, `pf-json-viewer`. Create / edit forms open in a `pf-drawer` (form id + submit button in the `drawer-footer` with `form="<id>"`).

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

  protected readonly loading = signal(false);
  protected readonly rows = signal<Payment[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  protected readonly query = signal<PaymentListQuery>({ page: 1, limit: DEFAULT_PAGE_SIZE, sort: '-createdAt' });
  protected readonly canWrite = this.userService.canWritePage(PAGE_PERMISSIONS.transactions);

  protected readonly columns: PfTableColumn<Payment>[] = [
    { key: 'id', label: 'Payment', type: 'code', copyable: true, subKey: 'orderId', link: (row) => ['/transactions', row.id] },
    { key: 'amount', label: 'Amount', type: 'money', sortable: true },
    { key: 'status', label: 'Status', type: 'badge', badgeDomain: 'payment' },
    { key: 'gatewayCode', label: 'Gateway', format: (row) => gatewayLabel(row.gatewayCode), hideOn: 'mobile' },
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

---

## 4. Routes and permissions

- `src/app/app.routes.ts`: `/auth/**` (public, `AUTH_ROUTES`), then the protected layout route `canActivate: [AuthGuard]` with one lazy child per page, each `canActivate: [AuthGuard, adminPermissionGuard]` and `data: { permission: PAGE_PERMISSIONS.<key> }`.
- `src/app/app.permissions.ts`: `PAGE_PERMISSIONS` maps each page to an entry `{ parentLabel, childLabel }` of the API's permission matrix (CONTRACT section 10). The sidebar uses the same map, so menu and guards never disagree. Extra entries for in-page checks: `ledgerTransactions`, `gatewayPerformance`, `webhookDeliveries`, `paymentConfiguration`, `testPayment`.
- `adminPermissionGuard` (functional) allows the route when the signed-in role has `canView` for `data.permission` (and the role is in `data.roles` when that is set); otherwise it shows a toast and redirects to `/dashboard`.
- Hide write actions when the role cannot write: `userService.canWritePage(PAGE_PERMISSIONS.routingRules)` (or `canWrite(parentLabel, childLabel)`). The API refuses them anyway.

| Key | parentLabel / childLabel | View | Write |
|---|---|---|---|
| dashboard | Dashboard / Overview | all | - |
| transactions | Payments / Transactions | all | admin, owner, developer |
| testPayment | Payments / Test Payment | admin, owner, developer | same |
| refunds | Payments / Refunds | all | admin, owner, developer |
| routingRules | Routing / Rules | all | admin, owner, developer |
| routingSimulator | Routing / Simulator | all | all |
| gatewayConfig | Gateways / Gateways | all | admin |
| gatewayPerformance | Gateways / Performance | all | - |
| webhooks, webhookDeliveries | Webhooks / Endpoints, Deliveries | all | admin, owner, developer |
| ledger, ledgerTransactions | Ledger / Balances, Transactions | all | - |
| settlements, reconciliation | Reconciliation / Settlements, Reports | admin | admin |
| settings, paymentConfiguration | Settings / Merchant Profile, Payment Configuration | all | admin, owner |
| users | Settings / Users | admin, owner | admin, owner |
| apiKeys | Settings / API Keys | admin, owner, developer | same |
| merchants | Admin / Merchants | admin | admin |
| activityLog | Admin / Activity Log | admin, owner | - |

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

`login(LoginRequest)`, `register(RegisterRequest)`, `refreshSession()`, `loadProfile()`, `ensureSession()`, `changePassword(ChangePasswordRequest)`, `logout()`, `signOutLocally(reason?, returnUrl?)`, `isAuthenticated()`, `getAccessToken()`, `getRefreshToken()`. Feature pages rarely need it.

### UserService (`user.service.ts`) - who is signed in

Signals: `user`, `role`, `isAdmin`, `isLoggedIn`, `permissions`, `merchant` (own merchant, null for admins), `selectedMerchantId` (admin selection), `activeMerchantId` (scope of every request; null = admin on all merchants), `isAllMerchants`, `activeMerchantName`, `merchants`, `merchantOptions`, `merchantsLoading`.
Methods: `canView(parent, child)`, `canWrite(parent, child)`, `canViewPage(PAGE_PERMISSIONS.x)`, `canWritePage(PAGE_PERMISSIONS.x)`, `hasRole(...roles)`, `selectMerchant(id | null)`, `loadMerchants()`.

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
| `common.model.ts` | `ApiResponse<T>`, `Pagination`, `ApiErrorBody`, `ApiValidationIssue`, `ListQuery`, `PageChangeEvent`, `SelectOption<T>`, `Currency`, `PaymentMethod`, `CardNetwork`, `CaptureMode`, `GatewayCode`, `ActorRef`, `Metadata`, `JsonValue`; constants `CURRENCIES`, `PAYMENT_METHODS`, `CARD_NETWORKS`, `GATEWAY_CODES`, `DEFAULT_PAGE_SIZE`, `PAGE_SIZE_OPTIONS`, `CURRENCY_OPTIONS`, `PAYMENT_METHOD_OPTIONS`, `CARD_NETWORK_OPTIONS` |
| `auth.model.ts` | `User`, `UserRole`, `UserStatus`, `AuthSession`, `AuthProfile`, `AuthTokens`, `Permission`, `RoutePermission`, `SessionMerchant`, `LoginRequest`, `RegisterRequest`, `ChangePasswordRequest`, `CreateUserRequest`, `UpdateUserRequest`, `ResetUserPasswordRequest`, `UserListQuery`; `ROLE_LABELS`, `USER_ROLES`, `MERCHANT_ROLES`, `PASSWORD_PATTERN`, `PASSWORD_HINT` |
| `merchant.model.ts` | `Merchant`, `MerchantSettings` (+ routing / pricing / limits parts), `CreateMerchantRequest`, `UpdateMerchantRequest`, `UpdateMerchantStatusRequest`, `UpdateMerchantSettingsRequest`, `MerchantListQuery`; **also** `ApiKey`, `ApiKeyWithSecret`, `CreateApiKeyRequest`, `RotateApiKeyRequest`, `ApiKeyListQuery`, `ActivityLog`, `ActivityActor`, `ActivityResourceType`, `ActivityLogListQuery` |
| `gateway.model.ts` | `Gateway`, `GatewayFees`, `GatewayFee`, `GatewayLimits`, `GatewayConfiguration` (credential flags only, never a secret), `GatewayHealth`, `GatewayCircuit`, `HealthStatus`, `CircuitState`, `UpdateGatewayRequest`, `GatewayHealthCheckResult`, `GatewayMetrics` (+ totals / byMethod / series), `GatewayMetricsQuery`, `GatewayDowntime`, `GatewayTransaction`, query types |
| `routing.model.ts` | `RoutingRule`, `RoutingRuleInput`, `RoutingRuleConditions`, `RoutingWeights`, `RoutingStrategy`, `RoutingStrategyInfo`, `RoutingSimulationRequest`, `RoutingDecision`, `RoutingCandidate`, `RoutingRejection`; `ROUTING_STRATEGIES`, `ROUTING_STRATEGY_LABELS`, `ROUTING_REJECTION_LABELS`, `DEFAULT_ROUTING_WEIGHTS` |
| `payment.model.ts` | `Payment`, `PaymentDetail` (+ attempts, events, refunds), `PaymentAttempt`, `PaymentEvent`, `Refund`, `RefundDetail`, `PaymentStatus`, `RefundStatus`, `AttemptStatus`, `PaymentFailure`, `PaymentNextAction` (hosted checkout link), `CreatePaymentRequest`, `CapturePaymentRequest`, `CancelPaymentRequest`, `CreateRefundRequest`, `PaymentListQuery`, `RefundListQuery`; `PAYMENT_STATUSES`, `REFUND_STATUSES`, `REFUNDABLE_PAYMENT_STATUSES`, `TERMINAL_PAYMENT_STATUSES` |
| `webhook.model.ts` | `WebhookEndpoint`, `WebhookEndpointWithSecret`, `WebhookDelivery`, `WebhookDeliveryAttempt`, `WebhookEventPayload`, `WebhookEventTypeInfo`, `InboundGatewayEvent`, create / update / query types; `SUBSCRIBABLE_WEBHOOK_EVENT_TYPES`, `WEBHOOK_ALL_EVENTS`, `WEBHOOK_DELIVERY_STATUSES` |
| `ledger.model.ts` | `LedgerAccount`, `LedgerTransaction`, `LedgerLine`, `LedgerEntry`, `MerchantBalance`, `TrialBalance`, query types; `LEDGER_ACCOUNT_KINDS`, `LEDGER_TXN_TYPES` |
| `settlement.model.ts` | `Settlement`, `SettlementItem`, `PendingSettlement`, `GenerateSettlementRequest`, query types |
| `reconciliation.model.ts` | `ReconciliationReport`, `ReconciliationSummary`, `Discrepancy`, `RunReconciliationRequest`, `UpdateDiscrepancyRequest`, `InjectDiscrepancyRequest`, query types; `DISCREPANCY_TYPES`, `DISCREPANCY_SEVERITIES`, `DISCREPANCY_STATUSES`, `SIMULATOR_ANOMALY_TYPES`, `ACTIVE_RECON_STATUSES` |
| `dashboard.model.ts` | `DashboardOverview`, `DashboardTimeseriesPoint`, `DashboardGatewayStat`, `DashboardMethodStat`, `DashboardFailureStat`, `DashboardSystem`, `JobQueueStats`, `DashboardQuery`, `DashboardTimeseriesQuery` |

---

## 7. Pipes and utilities

Pipes (`shared/pipes`, standalone): `{{ amount | pfMoney: currency }}` (`₹5,000.00`; third argument `'compact'` -> `₹61.2L`), `{{ iso | pfDate }}` (`'datetime'` default, `'date'`, `'precise'` (seconds), `'relative'`, or any Angular format).

Utilities (`shared/utils`, barrel `index.ts`):

| Function | Use |
|---|---|
| `formatMoney(minor, currency)`, `formatMoneyCompact(...)` | money text |
| `toMinorUnits('5,000.50')` -> `500050` / null, `fromMinorUnits(500050)` -> `'5000.50'` | amount inputs (decimal-string based, no float maths) |
| `formatBps(200)` -> `2.00%`, `formatPercent(0.9412)` -> `94.1%`, `formatNumber(n)` | rates, counts |
| `formatDateTime`, `formatRelativeTime`, `formatDuration(ms)` | dates |
| `toIsoStartOfDay('2026-01-31')`, `toIsoEndOfDayExclusive(...)`, `toIsoDateTime(...)`, `toDateInputValue(iso)`, `isoHoursAgo(24)` | `from` / `to` filters and pf-date-picker values |
| `applyServerIssues(form, error.issues)` | puts `error.details.issues[]` under the matching fields; returns the unmatched issues (show them in a banner) |
| `revealErrors(form)` | mark all touched on submit |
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

Secrets (API key `secret`, webhook `secret`) are shown once: render them in a `pf-notification-banner` with a `pf-copy-button` and the sentence "Copy it now: it cannot be shown again."

---

## 8. Design system reference (`src/app/shared/components`)

Import from the barrel: `import { PfButtonComponent, PfTableComponent, PfTableColumn } from '../shared/components';` (adjust the relative path; from `modules/dashboard` it is `../../shared/components`). Every component is standalone, prefixed `pf-`, keyboard accessible, and themed by the CSS variables.

### 8.1 Form components (`forms-components/`)

All form controls work with `formControlName` / `[formControl]` **and** without forms (`[value]` + `(valueChange)`). Shared inputs (from `PfControlBase`): `label`, `hint`, `placeholder`, `required` (also inferred from `Validators.required`), `disabled` (for use without forms; with forms use `control.disable()`), `readonly`, `error` (explicit message), `errorMessages` (per-validator overrides, e.g. `{ pattern: '4 digits' }`), `fieldId`, `value`. Shared outputs: `valueChange`, `blurred`. Validation messages appear once the control is touched, including `server` errors set by `applyServerIssues`.

| Selector | Extra inputs | Extra outputs | Value |
|---|---|---|---|
| `pf-input` | `type` (`text` `email` `password` `number` `url` `tel` `search`), `size` (`sm` `md`), `prefixIcon`, `prefixText`, `suffixText`, `autocomplete`, `inputmode`, `maxLength`, `min`, `max`, `step`, `monospace`, `autofocus` | `enterPressed` | `string` (number type: `number \| null`) |
| `pf-select` | `options: SelectOption[]`, `allowEmpty`, `size`; `placeholder` adds an empty first entry that emits `null` | | option value (string / number / boolean) or `null` |
| `pf-multi-select` | `options`, `searchThreshold` (search box above N options, default 8), `size` | | `(string \| number)[]` in option order |
| `pf-checkbox` | `description`, `indeterminate`; label via `label` or content | | `boolean` |
| `pf-switch` | `description`, `size`, `labelFirst` | | `boolean` |
| `pf-text-area` | `rows`, `maxLength`, `showCount`, `monospace`, `resize` | | `string` |
| `pf-date-picker` | `mode` (`date` / `datetime`), `min`, `max`, `size`, `clearable` | | `'2026-01-31'` / `'2026-01-31T09:30'` (convert with date utils) |
| `pf-search-bar` | `debounceMs` (350), `size`, `ariaLabel` | `search` (debounced, immediate on Enter, `''` on clear) | `string` |
| `pf-button` | `label`, `variant` (`primary` `secondary` `outline` `ghost` `warning` `link`), `size` (`sm` `md` `lg`), `type` (`button` `submit` `reset`), `form` (id of a form outside the button), `icon`, `iconPosition`, `loading`, `disabled`, `fullWidth`, `ariaLabel` (required when icon-only), `title`, `pressed` | `clicked` | - |
| `pf-validation-message` | `message`, or `control` + `label` + `errorMessages` | | - |
| `pf-field-group` | `legend`, `description`, `columns` (0 = auto, 1-4), `error`, `bordered` | | wraps controls in a fieldset + form grid |

```html
<form [formGroup]="form" id="rule-form" (ngSubmit)="save()">
  <pf-field-group legend="Conditions" [columns]="2">
    <pf-input formControlName="amountMin" label="Minimum amount" type="number" prefixText="₹" [step]="0.01"></pf-input>
    <pf-multi-select formControlName="methods" label="Methods" [options]="methodOptions" placeholder="Any method"></pf-multi-select>
    <pf-select formControlName="strategy" label="Strategy" [options]="strategyOptions"></pf-select>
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
| `emptyMessage`, `emptyDescription`, `emptyIcon` | empty state |
| `dense`, `caption` | compact rows; accessible table name |
| **Outputs** | `actionClicked: { action, row }`, `rowSelected: T`, `pageChange: { page, limit }`, `sortChange: string` (`'-field'` / `'field'`) |

`PfTableColumn<T>`: `key` (dotted path, also the custom-template key), `label`, `type` (`text` default, `badge`, `date`, `money`, `number`, `percent`, `code`, `action`), `badgeDomain`, `badgeMapping` (`{ STATUS: 'success' }`), `currencyKey` (default `'currency'`), `currency`, `dateFormat` (`datetime` / `date` / `precise` / `relative` / Angular format), `subKey` (second line), `format(row)` (custom text), `link(row)` (router link), `copyable`, `width`, `align`, `sortable`, `sortKey`, `hideOn` (`mobile` / `tablet`), `emptyText`, `mono`.
`PfTableAction<T>`: `id`, `label`, `icon?`, `tone?` (`warning` for destructive), `hidden?(row)`, `disabled?(row)`.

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
| `pf-badge` | `status`, `domain` (BadgeDomain), `label`, `tone`, `icon`, `showIcon`, `size` | | `<pf-badge [status]="p.status" domain="payment">` |
| `pf-chip` | `label` (req.), `icon`, `removable`, `selectable`, `selected`, `disabled`, `tone`, `monospace` | `removed`, `toggled(boolean)` | active filters, gateway codes |
| `pf-empty-state` | `title`, `description`, `icon`, `compact`, `tone`; actions as content | | |
| `pf-icon` | `name` (IconName, req.), `size` (18), `strokeWidth`, `label` (when meaningful), `spin` | | `<pf-icon name="refresh" [size]="16">` |
| `pf-spinner` | `size` (`sm` `md` `lg`), `label`, `overlay` (covers positioned parent), `block`, `inverse` | | |
| `pf-tooltip` | `text` (req.), `position`, `focusable`; wraps content | | `<pf-tooltip text="..."><pf-icon name="info"></pf-icon></pf-tooltip>` |
| `pf-progress-bar` | `value`, `max` (100), `label` (printed above the bar), `ariaLabel` (accessible name only, for table cells and bars next to their own text), `showValue`, `format` (`percent` / `fraction`), `tone`, `size`, `indeterminate` | | success rates, quotas |
| `pf-tabs` | `tabs: PfTab[]` (`{ id, label, icon?, count?, disabled? }`), `activeTab` (two-way `[(activeTab)]`), `ariaLabel` | `activeTabChange` | page renders the panel with `@switch` |
| `pf-copy-button` | `value` (req.), `label`, `subject`, `toast`, `size` | `copied` | ids, secrets |

Badge domains and tones (`pf-badge.mapping.ts`, `BADGE_STYLES`): `payment`, `refund`, `attempt`, `webhook-delivery`, `webhook-endpoint`, `inbound-event`, `gateway-health`, `circuit`, `settlement`, `reconciliation`, `discrepancy`, `severity`, `merchant`, `user`, `api-key`, `role`, `job`, `enabled`, `acquirer` (`CONFIGURED` / `NOT_CONFIGURED` / `REFUSED`, from `GatewayConfigService.configurationView()`), `acquirer-sync` (`SYNCED` / `SKIPPED` / `FAILED`). Tones: `success` (green: captured, processed, succeeded, up, closed), `primary` (blue: authorized, working), `info` (pending, queued), `warning` (amber: retrying, degraded, half-open, open discrepancy, suspended), `navy` (failed, down, circuit open, high severity), `neutral` (cancelled, disabled, revoked). Every badge has a label and (where it matters) an icon, so colour is never the only cue.

Icons (`pf-icon.registry.ts`, `PF_ICON_NAMES`): dashboard, payments, refund, settlement, reconciliation, ledger, gateway, routing, simulator, key, webhook, merchant, users, user, activity, settings, sliders, bank, wallet, shield, code, search, plus, minus, close, check, edit, trash, eye, eye-off, copy, download, upload, refresh, filter, send, play, pause, link, external-link, log-out, lock, mail, zap, menu, more-vertical, more-horizontal, check-circle, x-circle, alert-triangle, alert-circle, info, help-circle, clock, calendar, bell, inbox, file-text, percent, circle, loader, trending-up, trending-down, chevron-down/up/left/right, chevrons-left/right, arrow-up/down/left/right. Need another one? Ask FE-LEAD (additive).

### 8.4 Layout components (`layout-components/`)

**pf-page-header**: `title` (req.), `subtitle`, `breadcrumbs: BreadcrumbItem[]`, `backLink`, `backLabel`. Slots: `[page-actions]`, `[page-title-extra]`.

**pf-card**: `title`, `subtitle`, `icon`, `padding` (`none` `sm` `md` `lg`), `loading`, `highlighted`. Slots: default body, `[card-actions]`, `[card-footer]`.

**pf-drawer**: `open` (two-way `[(open)]`), `title`, `subtitle`, `size` (`sm` 420, `md` 560, `lg` 720, `xl` 960), `closeOnBackdrop`, `busy` (blocks closing). Output `closed`. Slots: default body, `[drawer-footer]`, `[drawer-header-actions]`. Escape / backdrop / close button close it; focus is trapped inside and restored on close.

```html
<pf-drawer [(open)]="drawerOpen" title="New API key" size="sm" [busy]="saving()" (closed)="resetForm()">
  <form id="api-key-form" [formGroup]="form" (ngSubmit)="save()">...</form>
  <div drawer-footer>
    <pf-button label="Cancel" variant="ghost" (clicked)="drawerOpen.set(false)"></pf-button>
    <pf-button label="Create key" type="submit" form="api-key-form" [loading]="saving()"></pf-button>
  </div>
</pf-drawer>
```

### 8.5 Notification components (`notification-components/`)

**pf-confirmation-dialog**: `open`, `title`, `message`, `confirmLabel`, `cancelLabel`, `tone` (`primary` / `warning`), `icon`, `busy`; outputs `confirmed`, `cancelled`. Prefer `DialogService.confirm()`; use the component directly when the dialog must show `busy` while the request runs.

**pf-notification-banner**: `tone` (`info` `success` `warning` `navy`), `title`, `message`, `icon`, `dismissible`; output `dismissed`; actions as content.

**pf-snackbar**: rendered once by the root component; use `ToasterService`.

### 8.6 Navigation components (`navigation-components/`)

**pf-pagination**: `pagination` (the API block), `pageSizeOptions`, `showPageSize`, `showSummary`, `disabled`; output `pageChange: { page, limit }` (a page-size change emits page 1).

**pf-breadcrumb**: `items: { label, link? }[]` (the last item is the current page).

---

## 9. Shell (FE-LEAD, for reference)

- `src/app/shared/layout/layout.component.*` - route component of the protected area; loads the admin's merchant list; re-creates the page on merchant switch.
- `src/app/layouts/main-layout.component.*` - sidebar + top bar + content, global progress bar, skip link; sidebar collapses to an icon rail (remembered) and becomes off-canvas below 992px.
- `src/app/layouts/sidebar/` - grouped menu (`menu.config.ts`): Dashboard; Payments (Transactions, Refunds, Settlements, Reconciliation, Ledger); Routing (Gateway Configuration, Routing Rules, Routing Simulator); Developers (API Keys, Webhooks); Administration (Merchant List, User Management, Activity Log, Settings). Items the role may not view are hidden.
- `src/app/layouts/topbar/` - merchant context (admin selector / merchant name), "Test mode" marker (the acquirer runs in test mode), user menu with Change password (drawer) and Sign out.
- `src/app/modules/auth/` - `login`, `register` (merchant self-registration), shared `auth-layout`, `auth.routes.ts` (`AUTH_ROUTES`, `guestGuard`).
- Theme: `src/styles.scss` (CSS variables, global layout classes, form-field shell), `src/styles/_variables.scss` (4px spacing scale, breakpoints 576 / 768 / 992 / 1200, shell sizes), `src/styles/_mixins.scss` (`mobile`, `tablet`, `desktop`, `below-desktop`, `wide`, `focus-ring`, `truncate`, `visually-hidden`, `button-reset`, `card-surface`, `field-*`).
