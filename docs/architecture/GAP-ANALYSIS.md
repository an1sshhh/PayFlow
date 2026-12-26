**Internal**

**Owner: Vernost Tech Ventures Pvt. Ltd.**

# VePay and PayFlow: gap analysis

This document compares how VePay and PayFlow implement the payment flow, lists the 67 gaps found in
PayFlow, and records what was done about each one. How PayFlow works now is described in
[PAYMENT-LIFECYCLE.md](PAYMENT-LIFECYCLE.md). The API and data contract is
[../CONTRACT.md](../CONTRACT.md).

- **Method.** Both codebases were read, not run. Each gap was checked a second time against the code
  and the contract, which changed several priorities. The fixes have automated tests on a local
  MongoDB with a Razorpay mock; none was run against real Razorpay.
- **Scope.** The gaps are PayFlow's. A separate list of VePay findings was handed to the owner and is
  not repeated here.
- **Paths.** PayFlow paths are relative to `payflow-server/src`. VePay paths marked `host:` are
  relative to `vepay_new_hostpage/src`, those marked `admin:` to `vepay_new_admin_panel/server`.

## 1. Result

| Outcome | Gaps |
|---|---|
| Fixed | 51 |
| Partly fixed | 2 |
| Deliberate decision kept | 13 |
| Deferred, waiting for the owner | 1 |
| **Total** | **67** |

The priorities below are the ones after verification: 2 x P0, 12 x P1, 37 x P2, 16 x P3.

| Priority | Meaning |
|---|---|
| P0 | A wrong final money record, or money paid twice, was possible |
| P1 | Serious: money or integration risk under a realistic condition, or a blocker for the next acquirer |
| P2 | Wrong or missing behaviour with limited effect |
| P3 | Hardening, convenience or documentation |

Outcomes: **Fixed**: in the code, with the source named. **Partly fixed**: the table says what is left.
**Kept**: the contract documents the behaviour on purpose; it was not changed. **Deferred**: needs a
product decision first.

## 2. The two architectures in brief

### VePay

- Two servers. The host page server serves the merchant API, the payment page and the acquirer
  callbacks. The admin server handles onboarding, configuration and the scheduler.
- An intent creates one order (`host:modules/order/service.js` `createPaymentIntent`). The acquirer is
  chosen later, when the customer opens the payment link
  (`host:modules/payment/service.js` `captureOrder`, `host:modules/payment/util.js` `rule_engine` and
  `tryAcquirer`).
- A large set of acquirer clients sits behind one factory, keyed by acquirer and mode
  (`host:modules/payment/acquirers/AcquirerFactory.js`, `RegisterAcquirers.js`).
- The acquirer's code is translated by the acquirer's `status_mapping`, and the order document is
  updated directly. A status job on the admin server follows up unfinished orders
  (`admin:services/status-check.service.js`).

### PayFlow

- One API server with the job worker in the same process, one Angular panel, MongoDB only (locks, job
  queue and data).
- The acquirer is chosen when the payment is created (`modules/routing/service.js` `rankGateways`),
  with fallback to the next candidate in the same request
  (`modules/payment/service.js` `processNewPayment`).
- One state machine changes payments (`modules/payment/stateMachine.js` `transition`). Status,
  timeline, ledger posting, jobs and merchant webhook deliveries are written in one transaction.
- Every merchant uses its own acquirer account. One module opens the stored credentials
  (`modules/payment/gateways/merchantClients.js` `resolveMerchantClient`).
- Razorpay in test mode is the only acquirer with an integration.

## 3. Merchant credentials

**VePay.** Approval of a registration creates the merchant, its MID, its API password and its panel
login (`admin:controllers/merchant_controller.js` `updateMerchantRequests`, `saveApprovedMerchant`,
`approveMerchant`). The merchant's acquirers and their credentials are part of the merchant record. API
calls send `mid` and `password` headers (`host:middleware/intent.js` `validateMerchant`), where the IP
whitelist and block lists are also checked.

**PayFlow.** `modules/merchant/service.js` `provisionMerchant` creates the merchant, its settings, first
user and secret in one transaction. The MID is the merchant id. The secret is stored as a hash for
authentication and as an encrypted copy for viewing (`modules/merchant/credentials.js`
`issueMerchantSecret`, `revealSecret`). Calls send `X-Merchant-Id` and `X-Merchant-Secret`
(`middleware/apiKeyAuth.js` `validateMerchant`). Acquirer entries are verified with the acquirer before
they are stored encrypted (`modules/merchant/acquirers.js` `replaceAcquirers`).

**Gap.** Two staff saving at once could restore an old acquirer secret, and a suspended merchant could
still collect money through the panel and through open links. Four further points are documented
decisions with real operational cost; the first one needs the owner's attention.

| Gap id | Gap | Priority | Outcome |
|---|---|---|---|
| `merchant-acquirer-lost-update` | Concurrent acquirer saves could restore an old secret | P2 | Fixed: `replaceAcquirers` reads the list again in its transaction and answers `409 CONCURRENT_MODIFICATION` |
| `merchant-secret-no-revocation` | A leaked merchant secret can only be stopped by suspending the merchant, and reactivation makes it valid again | P1 | Kept (CONTRACT 13.2, 17). The owner should reconsider it |
| `merchant-suspended-still-pays` | Suspended merchants could still collect money | P2 | Fixed: `createPayment` answers `403 MERCHANT_SUSPENDED`; `getCheckoutPage` shows a 403 page. Completion, return, cancel, capture, refund and polls keep working |
| `merchant-disabled-acquirer-strands-payments` | Disabling an entry also blocks refunds, captures and status reads of existing payments | P2 | Kept (CONTRACT 8.4, 8.5, 8.7). To stop new traffic only, set `paymentsEnabled: false` or use a routing rule |
| `merchant-ip-whitelist-creation-only` | The IP whitelist covers payment creation only | P2 | Kept (CONTRACT 8.9: it is a risk rule, not API access control) |
| `merchant-master-key-rotation` | A new `GATEWAY_CREDENTIALS_KEY` makes stored acquirer credentials unreadable | P2 | Kept (CONTRACT 3): staff enter the credentials again |
| `merchant-create-response-cacheable` | The create-merchant answer carries the secret without a no-store header | P3 | Fixed: `modules/merchant/controller.js` `createMerchant` |
| `merchant-reveal-throttle` | Viewing secrets had no limit of its own | P3 | Fixed: `modules/merchant/route.js`, 20 requests per 15 minutes per user |

**Breaking changes.** None for merchants. Staff clients of `PUT /core/merchants/:merchantId/acquirers`
must handle the new `409` answers.

## 4. Transaction ids

**VePay.** An order has a database id, a `trans_id` built when it is saved
(`host:database/models/order.js`), and the merchant's `merchant_order_token`, which must be unique per
merchant. A second intent with the same token is refused with `406`.

**PayFlow.** The payment id (`pay_...`, `shared/utils/ids.js` `newId`) is stored before any acquirer is
called. `orderId` is the merchant's reference and is not unique. The `Idempotency-Key` header protects
against a repeated request (`middleware/idempotency.js`). The complete list of identifiers is in
[PAYMENT-LIFECYCLE.md](PAYMENT-LIFECYCLE.md#2-identifiers).

**Gap.** The key protected the common case only. It was released when the client disconnected, and a
retry after a crash, a 5xx or an expired 60 s lock created a second payment. Now `createPayment` also
looks the payment up by the key, under its own lock.

| Gap id | Gap | Priority | Outcome |
|---|---|---|---|
| `intent-1` | A client disconnect freed the key while the payment was still being created | P1 | Fixed: `attachResponseRecorder` in `middleware/idempotency.js` keeps the record until the controller answers |
| `intent-2` | A retry after a crash, a 5xx or an expired lock created a second payment | P1 | Fixed: `findRepeatedPayment` in `modules/payment/service.js`, `lockKey.paymentIdempotency`, new index on `payments` |
| `intent-5` | No opt-in rule against two live payments for one order | P3 | Kept (CONTRACT 13.15: `orderId` is not unique). Merchants should derive the key from their order |

**Behaviour changes.** A retry while the first request runs gets `409 IDEMPOTENCY_IN_PROGRESS`, also
after a disconnect. Reusing a key for a different amount, currency, method or order gets
`422 IDEMPOTENCY_KEY_REUSED`.

## 5. Acquirer factory

**VePay.** `RegisterAcquirers.js` registers one client per acquirer and mode, and
`AcquirerFactory.getClient(acquirer, mode)` returns it. The credential is passed with each call. Some
shared code branches on the acquirer.

**PayFlow.** A client extends `modules/payment/gateways/IGatewayClient.js` and is registered in
`RegisterGateways.js` (`GatewayFactory.register`). A merchant's call uses a client built with that
merchant's credentials, through `callGateway` (`modules/payment/gatewayCall.js`) or `callForPayment`
(`modules/payment/merchantAccount.js`). Clients return one normalised result, and
`modules/payment/statusResolution.js` applies the status mapping.

**Gap.** The interface was sound, but shared code still named Razorpay in the hosted checkout, the
late-charge watch, the account fingerprint and the credential fields. A redirect acquirer had no return
route. An authorize call that threw was treated as a safe failure. Changing an account while work was
open could close a payment that the old account had charged. These are now client hooks or shared rules.

| Gap id | Gap | Priority | Outcome |
|---|---|---|---|
| `acquirer-account-change-in-flight` | The account could change while payments and refunds on it were open | P1 | Fixed: `replaceAcquirers` answers `409 ACQUIRER_ACCOUNT_IN_USE` while open payments, pending refunds, queued charge reversals or unresolved attempts use the account; `callForPayment` treats "not found" from another account as undecided |
| `acquirer-unknown-outcome-failover` | An exception in authorize counted as a safe failure | P1 | Fixed: `callGateway` answers `TIMEOUT` for authorize, so `payment.resolve_timeout` looks for a charge. The next acquirer is still tried |
| `acquirer-late-charge-watch` | The late-charge watch ran for Razorpay only | P2 | Fixed: `IGatewayClient.canChargeAfterClose`, on by default, read in `stateMachine.js` |
| `acquirer-checkout-hardcoded` | The hosted checkout worked for Razorpay only | P2 | Fixed: `checkoutView`, `hostedCheckoutPage`, `verifyCheckoutCompletion`; Razorpay's part is in `razorpay/checkout.js` |
| `acquirer-redirect-return` | No return route for redirect acquirers; an unknown next action was dropped silently | P1 | Fixed: `returnFromAcquirer` in `modules/checkout/service.js` (GET and POST); `refuseNextAction` fails the payment. A form POST page towards an acquirer is not built |
| `acquirer-authorize-request` | Authorize lacked data redirect acquirers need | P1 | Fixed: `returnUrl`, `customer`, `description`, `orderId` in `processNewPayment` |
| `acquirer-callback-headers` | Callback verification received one header only | P2 | Fixed: `callbackHeaders.extra`, passed as `meta` to `verifyCallback` and `parseCallback` |
| `acquirer-account-fingerprint` | Account identity had a Razorpay exception in shared code | P2 | Fixed: static `accountIdentity`; stored Razorpay fingerprints stay the same |
| `acquirer-status-code-scope` | The status mapping does not know which operation a code belongs to | P3 | Kept (CONTRACT 8.6). A new client should return distinct codes when its acquirer reuses a word |
| `acquirer-registration-checks` | An incomplete client could be registered | P2 | Fixed: `GatewayFactory.register` names the missing methods and throws |
| `acquirer-credentials-only-upgrade` | Turning a credentials-only acquirer into a coded one needs a data change | P3 | Kept (ACQUIRERS 3.2) |
| `acquirer-status-seed-new-codes` | Codes added by a later client version are not seeded | P3 | Kept (CONTRACT 8.6). An unmapped code keeps the client's outcome and is reported |
| `acquirer-docs-stale` | Two wrong statements in the acquirer guide | P3 | Fixed: ACQUIRERS.md |

**Breaking changes.** For acquirer authors: the server does not start with an incomplete client. For
staff: an acquirer account cannot be changed or removed while `CREATED`, `PENDING` or `AUTHORIZED`
payments or `PENDING` refunds use it. A new secret for the same account is allowed. A new Razorpay key id
counts as another account, and there is no override.

## 6. Intents

**VePay.** `POST /api/payment/intents` requires the amount, currency, order token, customer name, email
and mobile, and three result URLs (`host:schema/intent.js`). `createPaymentIntent` stores the order, and
`host:modules/order/utils.js` `buildResponse` returns the link as `ref_link`. The payment method is not
required.

**PayFlow.** `POST /api/v1/payments` requires `amount` and `method` (`schema/payment.js`).
`createPayment` checks limits and risk rules, stores the payment, routes it and calls the acquirer
before it answers. `modules/payment/merchantResponse.js` `intentResponse` answers in VePay's shape. The
panel's `POST /core/payments` answers with the full payment and `nextAction.url`.

**Gap.** The answer did not say what state the payment was in or when the link expires. Two differences
from VePay are design choices.

| Gap id | Gap | Priority | Outcome |
|---|---|---|---|
| `intent-3` | The create answer lacked status, order id, amount, currency, expiry and error code | P2 | Fixed: `intentResponse` adds `payment_status`, `order_id`, `amount_minor`, `currency`, `expires_at`, `error_code` |
| `intent-6` | `method` is required, so the customer cannot choose freely on the page | P2 | Kept (CONTRACT 8.8, 13.15). Routing, velocity limits and metrics depend on the method |
| `intent-8` | One return URL instead of separate success, failure and cancel URLs | P3 | Kept (CONTRACT 13.15). Branch on `status` for display only |

**Breaking changes.** None. The new fields are additions.

## 7. Status check

**VePay.** `POST /api/intent/check/status` accepts the order id, `trans_id` or order token
(`checkPaymentStatus`). It asks the acquirer when the caller sets `verifySupplier` or the acquirer
is on a fixed list. The number of checks per order is limited (50 by default).

**PayFlow.** `GET /api/v1/payments/:paymentId` returns the stored state (`getPayment`,
`statusResponse`). Jobs keep it fresh: `payment.poll_status`, `payment.sweep_stuck` and
`payment.sweep_authorized` (`modules/payment/jobs.js`, `asyncResolution.js`). The panel can ask the
acquirer directly (`syncPayment`).

**Gap.** The most serious one: when the acquirer had captured an `AUTHORIZED` payment outside PayFlow,
the sweep and the sync read that and ignored it. The customer was charged while the payment and the
ledger said otherwise.

| Gap id | Gap | Priority | Outcome |
|---|---|---|---|
| `status-1` | A capture reported on an `AUTHORIZED` payment was never booked | P0 | Fixed: `applyStatusToAuthorized` in `asyncResolution.js`, used by sweep and sync |
| `status-2` | After expiry, cancel or manual close the message described the previous state | P2 | Fixed: `NO_ACQUIRER_STATUS` clears the old answer; `statusMessage` prefers the failure text |
| `status-3` | The merchant's status check cannot ask for a refresh | P2 | Kept (CONTRACT 8.3, 8.5). The poll job supplies the fresh state |
| `status-4` | Status polls competed with captures and webhooks | P2 | Fixed: polls run at lower priority and slow down after 2 minutes (`pendingPollDelayMs`) |
| `status-5` | The late-charge watch was tied to Razorpay | P2 | Fixed together with the acquirer factory finding on the same code (section 5) |
| `status-6` | Sync ignored a capture on a `FAILED` or `CANCELLED` payment | P2 | Fixed: `syncPayment` queues the reversal and says so |
| `status-7` | The sweep of stuck payments could keep returning to the same ones | P2 | Fixed: `pendingCheckedAt`, least recently checked first (`sweepStuckPayments`) |
| `status-8` | No status check by order id in the status-check format | P3 | Kept (CONTRACT 13.15). Use `GET /api/v1/payments?orderId=`, or repeat the create with the same key |
| `status-9` | The status answer lacked a failure code and timestamps | P3 | Fixed with the captured-amount finding below. The acquirer's charge id was left out on purpose |
| `intent-4` | The status answer hid captured amount, failure code and expiry | P2 | Fixed: `statusResponse` adds `amount_captured`, `amount_refunded`, `failure_code`, `created_at`, and `ref_link` with `expires_at` while the link is open |

**Behaviour changes.** `message` of a failed payment is now the failure's own text. `acquirerCode`,
`statusCode`, `statusMessage` and `supplierMessage` are `null` after expiry, cancel and manual close, in
the API and in webhooks. A `payment.captured` webhook can now follow a capture made in the acquirer's
dashboard.

## 8. Refunds

**VePay.** `refundOrderService` (`host:modules/order/service.js`) checks the merchant and acquirer refund
flags, the order status and the refundable amount, calls the acquirer and stores the refund with the
merchant's `mrt_refund_id`. Pending refunds are refreshed by a status check.

**PayFlow.** `createRefund` (`modules/refund/service.js`) reserves the amount and stores the refund as
`PENDING` before it calls the acquirer. `completeRefund` books it and `rejectRefund` releases the
reservation, each in one transaction. `pollRefundStatus` and `sweepPendingRefunds` finish refunds without
a final answer.

**Gap.** If the merchant's acquirer account changed while a refund was pending, "not found" from the new
account could fail a refund that the old account had paid, and release its reservation. The merchant's
own refund reference was missing.

| Gap id | Gap | Priority | Outcome |
|---|---|---|---|
| `refund-1` | An account change could fail a paid refund and release its reservation | P0 | Fixed: `pollRefundStatus` and `resendRefund` leave such a refund `PENDING` and log `REFUND_UNRESOLVED` |
| `refund-2` | No merchant refund reference | P1 | Fixed: `merchantRefundId`, unique per merchant, returned as `mrt_refund_id`, filter on `GET /api/v1/refunds`. The panel has no field for it yet |
| `refund-3` | Remaining amount and status misleading when refunds overlap | P2 | Fixed: `refundPositions` in `merchantResponse.js` |
| `refund-4` | The acquirer's refund id was lost on failed or polled refunds | P2 | Fixed: `rememberGatewayRefundRef`, `rejectRefund` |
| `refund-5` | A reused key returned the old refund for a different request | P2 | Fixed: `requestHash` on the refund, `422 IDEMPOTENCY_KEY_REUSED`, unique index |
| `refund-6` | A payment with an open or lost chargeback can still be refunded in full | P2 | Deferred: the owner decides between a warning and a block (CONTRACT 8.11 treats chargebacks as case tracking) |
| `refund-7` | Refunds made in the acquirer's dashboard are not known to the payment | P2 | Partly fixed: `reportExternalRefunds` in `modules/settlement/transactionSync.js` writes `EXTERNAL_REFUND_DETECTED` once. Nothing is booked; importing them is a separate decision |
| `refund-8` | The lookup by PayFlow refund id read one page only | P3 | Fixed: up to 10 pages of 100 in the Razorpay client's `fetchRefundStatus` |
| `refund-9` | No check of a pending refund on demand | P3 | Fixed: the panel sync also asks about pending refunds (`syncPendingRefunds`) |

**Behaviour changes.** `remaining_amnt` now also subtracts pending refunds. `mrt_refund_id` carries the
merchant's reference instead of always being empty. A second refund with a used `merchantRefundId` answers
`409 DUPLICATE_MERCHANT_REFUND_ID`, also when the first one failed.

## 9. Callbacks and redirects

**VePay.** The merchant sends a success, a failure and a cancel URL. The acquirer returns the browser to
the host page (`processPaymentResponse`), and server callbacks arrive at one route per acquirer type
(`handleAcquirerWebHook`). Merchants are notified through a list of endpoints
(`processMerchantWebhook`).

**PayFlow.** The merchant sends one `returnUrl`. The customer's browser uses signed `/checkout` links
(`modules/checkout`). Acquirer callbacks go through `receiveGatewayCallback`
(`modules/webhook/service.js`); Razorpay does not use them and is polled. Merchant notifications are
stored with the state change and delivered by a job with retries (`dispatchEvent`,
`modules/webhook/deliveryWorker.js`).

**Gap.** The return URL parameters were not documented as untrusted, customers could get stuck on expired
pages, and failed notifications were retried for about 2.5 minutes only.

| Gap id | Gap | Priority | Outcome |
|---|---|---|---|
| `callback-1` | The return to the merchant was not documented as untrusted | P2 | Fixed: CONTRACT 13.15 and 13.18, OpenAPI and README call it a hint. It stays unsigned |
| `callback-2` | With `allowStatusCheck: false` a merchant cannot verify an outcome | P2 | Kept (CONTRACT 12.4, 13.15). Leave the flag on for every merchant that uses webhooks. A panel warning is not built |
| `callback-3` | No return endpoint for redirect acquirers | P2 | Fixed together with the return route in section 5 |
| `callback-4` | Customers were stranded on expired and result pages | P3 | Fixed: `merchantReturnUrl`, `expiredLinkPage` |
| `callback-5` | A pay page left open could charge after expiry | P2 | Fixed: `payableMs` disables the pay button at expiry. A form that is already open can still finish; the late-charge reversal covers it |
| `callback-6` | The late-charge watch was tied to Razorpay | P2 | Fixed: same change as in section 5 |
| `callback-7` | Merchant notifications were retried for about 2.5 minutes | P2 | Fixed: 14 attempts by default, about 4.5 hours |
| `callback-8` | Smaller checkout and callback items | P3 | Partly fixed: every `/checkout` error is a page (`renderError`). `http` return URLs are still accepted, and `form-action` still lists only the origin of `returnUrl` |
| `intent-7` | The return carried no order id | P2 | Fixed: `payflow_order_id` when the payment has an `orderId` |

**Behaviour changes.** The return URL has one more parameter. Errors under `/checkout` that used to be
JSON are HTML pages.

## 10. Cross-cutting

**VePay.** Request logging masks fields by pattern and prints the transaction id and order token
(`host:middleware/logger.js`). The admin server limits requests per user and address
(`admin:middleware/rateLimiter.js`).

**PayFlow.** `app.js` fixes the middleware order. Logging goes through `shared/loggers`, masking through
`shared/utils/maskSensitiveData.js`, settings through `config.js`.

| Gap id | Gap | Priority | Outcome |
|---|---|---|---|
| `crosscut-checkout-token-in-logs` | Checkout links were written to the logs in full | P1 | Fixed: `maskString` masks `token=`; log lines use the path without its query |
| `crosscut-postman-webhook-signature` | The Postman collection describes a webhook signature that is never sent | P1 | Fixed: the collection in `docs/postman` says that notifications are unsigned, with the real headers and retry schedule (CONTRACT 12.4) |
| `crosscut-winston-error-listener` | A log write failure could stop the process | P1 | Fixed: error listeners in `shared/loggers/WinstonLogger.js` |
| `crosscut-rate-limit-key` | Merchants could share one rate limit behind a load balancer | P1 | Fixed: `TRUST_PROXY`, `merchantRateLimiter` (`RATE_LIMIT_MERCHANT_MAX`) |
| `crosscut-postman-coverage` | The Postman collection covers 3 of 9 merchant operations | P3 | Fixed: the collection covers all nine merchant operations, the error cases and idempotency |
| `crosscut-unparseable-body-untraced` | Unreadable bodies had no request id, CORS headers or limit | P2 | Fixed: `assignRequestId`, CORS and the limiter run before the parsers |
| `crosscut-log-correlation` | Gateway log lines could not be tied to a payment | P2 | Fixed: `callGateway` logs gateway, merchant, payment and refund ids. `WEBHOOK_DISPATCHED` lines still have no request id |
| `crosscut-pii-masking` | Some personal data was logged in full | P2 | Fixed for emails, phone numbers and VPAs, including block lists. Customer names are still logged |
| `crosscut-env-example` | The sample environment pointed at a remote database | P2 | Fixed: local URI; `scripts/lib/resetGuard.js` guards `seed --reset` |
| `crosscut-doc-drift` | Documents disagreed with the code | P2 | Fixed: CONTRACT, OpenAPI, README and `payflow-guide.html`. `payflow-guide.pdf` is older than the HTML |
| `crosscut-simulate-script` | The traffic script could not authenticate | P2 | Fixed: `--merchant`; the script sends both headers |
| `crosscut-process-handlers` | Process-level failures left nothing in the log file | P3 | Fixed: `shared/utils/fatalHandlers.js`: one log line, shutdown within 5 s, exit code 1 |

**Behaviour changes.** The merchant API has an extra limit of 1200 requests per minute and merchant. The
server refuses to start with an invalid `TRUST_PROXY` or `RATE_LIMIT_MERCHANT_MAX`. The activity log shows
emails and block lists shortened. `seed --reset` needs `--confirm-reset <database>` for any database
other than the local `payflow`.

## 11. Before you deploy

1. Behind a proxy or load balancer on another host, set `TRUST_PROXY` to its address or subnet.
2. If the environment sets `WEBHOOK_MAX_ATTEMPTS`, the old value stays in force. The new default is 14.
3. New indexes are built at the next start: two on `payments`, two on `refunds`, one on
   `gateway_transactions`. The old `payments` index on `status, pendingExpiresAt` is no longer declared
   and has to be dropped by hand.
4. Refunds made in an acquirer dashboard within the synchronised period can produce
   `EXTERNAL_REFUND_DETECTED` events right after deployment.
5. Tell merchants: new response fields, `payflow_order_id`, the meaning of `remaining_amnt`, and
   `409` and `422` for reused references and keys.

## 12. Still to do or decide

| Item | Who decides |
|---|---|
| Replace or revoke a merchant secret without suspending the merchant | Owner |
| Refunds on a payment with an open or lost chargeback | Owner |
| Import refunds made in the acquirer's dashboard | Owner |
| No staff override when an account change is refused because work is open | Owner |
| Page size limit and idempotency key lifetime of Razorpay refunds, and Razorpay's error text for an order of another account, were not verified against Razorpay | API team |
| Regenerate `docs/payflow-guide.pdf` from the HTML | API team |

---

Internal. Vernost Tech Ventures Pvt. Ltd.
