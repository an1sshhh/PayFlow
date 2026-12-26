# Apple Pay Flow — End to End

> The checkout page this flow was written for has been deleted. The server endpoints below still exist.
> HyperPay orders now open `views/nexus-checkout.ejs`, which uses the HyperPay Apple Pay widget.

## Overview

```
Intent → Page Loads (Apple SDK) → mTLS Merchant Validation → User Auth
→ Encrypted Token → POST /payment/seamless/:id → HyperPay Decrypts & Charges
→ DB Updated → Redirect to success_url
```

---

## Step-by-Step

### 1. Merchant Creates Intent
- **Route:** `POST /payment/intents`
- **Handler:** `createPaymentIntent()` → `src/modules/order/service.js`
- Order is created in DB with `success_url` and `failure_url` stored on the order document.

---

### 2. Hosted Page Loads
- **Route:** `GET /process/payment/:id`
- **Renders:** the deleted Apple Pay page
- Loads:
  - its script (deleted)
  - Apple Pay JS SDK: `https://applepay.cdn-apple.com/jsapi/v1.1.0/apple-pay-sdk.js`

---

### 3. Apple Pay Merchant Validation (mTLS)
- User taps the **Apple Pay button** → browser fires `onvalidatemerchant`
- JS calls `POST /apple-pay/validate-merchant` with Apple's `validationURL`
- **Handler:** `applePayValidateMerchant` → `src/modules/payment/controller.js`
- **Service:** `applePayValidateMerchantService(validationURL)` → `src/modules/payment/service.js`
  - Validates the `validationURL` against Apple's whitelisted hostnames
  - Makes a **mTLS HTTPS call** to Apple's gateway using:
    - `APPLE_PAY_CERT_PATH` — Merchant Identity Certificate
    - `APPLE_PAY_KEY_PATH` — Private key
    - `APPLE_PAY_MERCHANT_ID` — e.g. `merchant.com.payflow`
    - `APPLE_PAY_DOMAIN` — e.g. `checkout.payflow.com`
  - Returns a **Merchant Session** object to the browser
- JS calls `session.completeMerchantValidation(merchantSession)`

---

### 4. User Authorizes Payment
- Browser fires `onpaymentmethodselected` when a wallet card is selected → frontend calls
  `session.completePaymentMethodSelection({ newTotal })` (required by Apple Pay JS API spec, otherwise the session times out).
- User authenticates via **Face ID / Touch ID / Passcode** on their Apple device
- Apple generates an **encrypted PKPaymentToken** (containing card details, encrypted by Apple)
- `PKPaymentToken` structure:
  ```json
  {
    "paymentData": { "data": "<base64>", "header": {...}, "signature": "<base64>", "version": "EC_v1" },
    "paymentMethod": { "network": "Visa", "type": "debit", "displayName": "Visa 1234" },
    "transactionIdentifier": "<unique-txn-id>"
  }
  ```
- Browser fires `onpaymentauthorized` with `event.payment.token` (full `PKPaymentToken`)

---

### 5. Token POSTed to Server
- **Route:** `POST /payment/seamless/:orderId`
- **Body:**
  ```json
  {
    "payment_method": "APPLEPAY",
    "apple_pay": {
      "token": "<full PKPaymentToken — {paymentData, paymentMethod, transactionIdentifier}>",
      "cardNetwork": "Visa",
      "cardType": "debit"
    }
  }
  ```
  > The frontend sends the **full `PKPaymentToken`** object (not just `paymentData`) as `apple_pay.token`.
  > `cardNetwork` and `cardType` are sourced from `token.paymentMethod.network/type` by the frontend.
- **Handler:** `createSeamlessPayment()` → `src/modules/order/service.js`
- Detection logic:
  ```js
  if (decryptedData?.payment_method === 'APPLEPAY' && decryptedData?.apple_pay?.token) {
      acquirerResponse = await client.createApplePayOrder(...)
  }
  ```

---

### 6. HyperPay Charges the Card
- **Method:** `createApplePayOrder()` → `src/modules/payment/acquirers/hyperpay/seamless/index.js`
- Server extracts `token.paymentData` from the full PKPaymentToken and sends to HyperPay `/v1/payments`:
  ```
  paymentBrand=APPLEPAY
  applePay.paymentToken=<JSON.stringify(token.paymentData)>
  applePay.cardNetwork=Visa
  applePay.cardType=debit
  shopperResultUrl=<appUrl>/core/payment/response/<orderId>
  entityId=<HyperPay entity ID>
  amount=<order amount>
  currency=<order currency>
  customer.email=...
  customer.givenName=...
  customer.surname=...
  billing.street1=...
  billing.city=...
  billing.country=...
  billing.postcode=...
  ```
- `applePay.paymentToken` = **`paymentData`** sub-object only (the ECIES-encrypted blob Apple generates).
  HyperPay decrypts it server-side using their Payment Processing Certificate.
- Falls back to the raw token value if `paymentData` is absent.
- Returns a transaction `id` (HyperPay transaction reference).

---

### 7. Status Check & Order Update
- `statusCheck()` is called on HyperPay using the transaction `id`
- HyperPay returns final transaction result (result code checked against known success/pending/fail patterns)
- Order status updated in DB (`SUCCESS` / `FAILED`)
- `handleSuccessfulPayment()` fires:
  - Webhook notification to merchant
  - Order journey log saved

---

### 8. Frontend Session Completion & Redirect
- Server returns JSON to the frontend (`success: true/false`, optional `redirect_url` / `data.action_url` / `data.success_url`)
- Frontend calls `session.completePayment({ status: ApplePaySession.STATUS_SUCCESS })` or `STATUS_FAILURE`
  (result-object form required for Apple Pay JS API v3+ — allows passing error details on failure)
- On success → `window.location.href` is set to (in priority order):
  1. `result.data.action_url` (3DS redirect, rare for Apple Pay)
  2. `result.redirect_url`
  3. `result.data.success_url`
  4. `order.success_url` (from the inline page data)
- On failure → inline error displayed; `order.failure_url` redirect after 1.5 s if available

---

## Key Files

| Layer        | File                                                                 |
|--------------|----------------------------------------------------------------------|
| Route        | `src/modules/payment/route.js`                                       |
| Route        | `src/modules/order/route.js`                                         |
| Controller   | `src/modules/payment/controller.js` — `applePayValidateMerchant`     |
| Controller   | `src/modules/order/controller.js` — `seamlessPayment`                |
| Service      | `src/modules/payment/service.js` — `applePayValidateMerchantService` |
| Service      | `src/modules/order/service.js` — `createSeamlessPayment`             |
| Acquirer     | `src/modules/payment/acquirers/hyperpay/seamless/index.js`           |
| View         | the deleted Apple Pay page                                     |
| Frontend JS  | its script (deleted)                                  |

---

## Environment Variables Required

| Variable              | Description                                 |
|-----------------------|---------------------------------------------|
| `APPLE_PAY_MERCHANT_ID` | Apple Merchant ID (e.g. `merchant.com.payflow`) |
| `APPLE_PAY_DOMAIN`      | Registered domain (e.g. `checkout.payflow.com`) |
| `APPLE_PAY_CERT_PATH`   | Absolute path to Merchant Identity Cert (.pem) |
| `APPLE_PAY_KEY_PATH`    | Absolute path to private key (.key)            |
| `APPLE_PAY_DISPLAY_NAME` | Display name shown in the Apple Pay sheet (default: `PayFlow`) |

---

## HyperPay Apple Pay API Reference (Path A — Token Passthrough)

| Field | Value |
|-------|-------|
| `paymentBrand` | `APPLEPAY` |
| `applePay.paymentToken` | `JSON.stringify(token.paymentData)` — the ECIES-encrypted blob |
| `applePay.cardNetwork` | Optional — `token.paymentMethod.network` (e.g. `Visa`) |
| `applePay.cardType` | Optional — `token.paymentMethod.type` (e.g. `debit`) |
| `shopperResultUrl` | Required for 3DS async fallback |

> **Why `paymentData` only?**  
> Apple's `PKPaymentToken.paymentData` is the actual encrypted token HyperPay decrypts.  
> The `paymentMethod` and `transactionIdentifier` fields are unencrypted metadata — they are  
> already passed via the separate `applePay.cardNetwork` / `applePay.cardType` parameters.

---

## Architecture Notes

- **Credential exposure** — the full acquirer object is embedded in the page's inline JSON to support  
  the encrypted payload flow used by card payments. Sensitive keys (`HYPERPAY_ACCESS_TOKEN` etc.)  
  are now stripped in the page before rendering so they never reach the browser.  
  The card payment still works because the server resolves credentials from the DB using the order/merchant ID.
- **Apple Pay JS API version** — version 5 is used for SAR/mada (mada network requires v5+), version 3 for all others.
- **`onpaymentmethodselected`** — must always be handled; without it, the Apple Pay sheet can time out on some iOS devices.
