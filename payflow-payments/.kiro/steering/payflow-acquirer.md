---
inclusion: fileMatch
fileMatchPattern: 'src/modules/payment/acquirers/**'
---

# PayFlow — Acquirer Integration Guide

This steering activates when working inside `src/modules/payment/acquirers/`. It covers the plugin architecture, the contract, and the step-by-step procedure for adding or modifying an acquirer.

## The Contract — IAcquirerClient

`src/modules/payment/acquirers/IAcquirerClient.js` is the abstract base class. Every acquirer client must implement:

| Method        | Signature                                                   | Purpose                                                     |
| ------------- | ----------------------------------------------------------- | ----------------------------------------------------------- |
| `createOrder` | `async createOrder(reqId, order, merchantInfo, credential)` | Initiate the payment with the acquirer                      |
| `statusCheck` | `async statusCheck(reqId, order, credential, args?)`        | Query transaction status after redirect/webhook             |
| `webhook`     | `async webhook(webhookData, credential?)`                   | Process inbound async webhook notifications                 |
| `refund`      | `async refund(reqId, order, credential, refundAmount)`      | Process refund (optional — some acquirers don't support it) |

## The Registry — AcquirerFactory

`AcquirerFactory.js` keeps a `Map<string, IAcquirerClient>` keyed by `"<ACQUIRER>_<MODE>"`:

```js
AcquirerFactory.register('RAZORPAY_NONSEAMLESS', new RazorpayNonSeamlessClient());
const client = AcquirerFactory.getClient('RAZORPAY', 'NONSEAMLESS'); // key = RAZORPAY_NONSEAMLESS
```

`registerAcquirers()` in `RegisterAcquirers.js` runs once at startup from `app.js`.

## Seamless vs Non-Seamless

Each acquirer lives in `acquirers/<name>/<mode>/index.js`:

```
acquirers/
  ngenius/
    seamless/index.js        → NgeniusSeamlessClient (S2S, PayFlow collects card)
    nonseamless/index.js     → NgeniusNonSeamlessClient (redirect to acquirer)
  razorpay/
    seamless/index.js
    nonseamless/index.js
    qr/index.js              → RazorpayQRClient
```

- **Seamless** — Card data collected on PayFlow's host page (`views/seamless.ejs` or variants). PayFlow calls the acquirer API server-to-server and drives 3DS/redirect.
- **Non-Seamless** — Customer is redirected to (or form POSTed to) the acquirer's hosted page. PayFlow gets the result back via return URL or webhook.

The mode for a transaction comes from the acquirer's `type` field in DB (format: `"<name>.<mode>"`, e.g., `"ngenius.seamless"`).

## Adding a New Acquirer — Step by Step

1. **Create the directory**: `src/modules/payment/acquirers/<name>/<mode>/index.js`
   - Copy the closest existing acquirer of the same mode as your template
   - Export: `module.exports = { <Name><Mode>Client }`

2. **Implement the contract**:
   - Extend `IAcquirerClient`
   - Constructor: `super(AcqName.<name>, Type.<mode>)`
   - Implement `createOrder`, `statusCheck`, `webhook`, optionally `refund`

3. **Add to acqNames.js** (if new acquirer name):
   - Add entry to `AcqName` frozen object

4. **Register in RegisterAcquirers.js**:
   - Add import (alphabetical order)
   - Add `AcquirerFactory.register('<NAME>_<MODE>', new <Name><Mode>Client())` in the function body

5. **Add colocated test**: `acquirers/<name>/<mode>/index.test.js` mirroring sibling tests

## createOrder Return Contract

### Non-Seamless returns:

```js
{
  success: true,
  render_type: viewTypes.RENDER,  // or viewTypes.REDIRECT
  render_data: {
    type: 'POST_FORM',           // form auto-submits to acquirer
    view_name: 'post_form',      // EJS template to render
    action_url: 'https://acquirer.com/pay',
    method: 'POST',
    form_fields: { /* hidden form fields */ },
  },
  acquirer_transaction_id: '...',  // optional: track in order
}
```

### Seamless returns (after S2S call):

```js
{
  success: true,
  render_type: viewTypes.RENDER,
  render_data: {
    view_name: 'ngenius_3ds',     // 3DS challenge page
    action_url: `${appUrl}/core/payment/response/${order._id}`,
    form_fields: { result, sdkUrl },
  },
  acquirer_type: 'NGENIUS_SL',
}
```

### Failure returns:

```js
{
  success: false,
  message: 'Human-readable error',
  acquirer_down: true/false,       // triggers downtime tracking + failover
  failure_source: 'ACQUIRER',
  failure_code: 'DECLINED',
  failure_message: '...',
  failure_step: 'CREATE_ORDER',
}
```

## statusCheck Return Contract

```js
{
  success: true/false,
  data: {
    status_code: 'Success',        // maps to acquirer's status_mapping in DB
    message: '...',
    payment_ref: '...',
    payment_id: '...',             // acquirer_transaction_id
    acquirer_transaction_id: '...',
    payment_type: 'CC',
    // On failure:
    failure_source: 'ACQUIRER',
    failure_code: '...',
    failure_message: '...',
  }
}
```

## webhook Return Contract

```js
{
  transaction_id: '...',           // PayFlow order _id — used to look up the order
  status: 'CAPTURED',
  message: '...',
  raw_response: { /* full acquirer payload */ },
  // For test/activation webhooks:
  isTestWebhook: true,
}
```

## Common Imports (copy these)

```js
const { appUrl } = require('../../../../../config.js'); // base URL for callbacks
const Order = require('../../../../../database/models/order.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');
```

Axios calls MUST use the logged axios from `shared/axios/axiosLogger.js` and pass `metadata` for step tracking:

```js
const response = await axios.post(url, payload, {
  headers: { ... },
  metadata: { reqId, order, name: AcqName.<name>, type: Type.<mode>, steps: Steps.createOrder },
});
```

## Key Rules for Acquirer Code

- **Never store raw card data in DB** — only masked (`**** **** **** 1234`)
- **Always handle `acquirer_down`** — return `{ success: false, acquirer_down: true }` if the acquirer API is unreachable (axios timeout / no response). This triggers failover to the next acquirer.
- **Always populate `failure_reason`** on failures — `source`, `code`, `message`, `step` fields
- **Use `//NOSONAR`** on intentionally complex methods per team convention
- **Test cards in non-PROD** — check `environment` before using real vs test card numbers
