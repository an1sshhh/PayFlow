---
inclusion: fileMatch
fileMatchPattern: 'views/**,public/js/**,public/css/**'
---

# PayFlow — Seamless Flow & Frontend Guide

This steering activates when working on EJS views, checkout JS, or CSS. It covers the seamless payment page architecture where PayFlow controls the card collection UI and makes S2S calls.

## The Seamless Flow (end to end)

```
1. GET /core/capture/:orderId
   → captureOrder() detects SEAMLESS mode
   → Does NOT call acquirer yet
   → Returns render_data with view_name + order/merchant/acquirer context
   → Controller renders the EJS checkout page

2. Customer fills card on PayFlow's page
   → checkout.js encrypts payload (AES-CBC via CryptoUtils)
   → POST /api/payment/seamless/:orderId with { payload: encrypted }

3. Backend decrypts → calls AcquirerFactory.getClient(ACQ, SEAMLESS).createOrder()
   → Acquirer returns: direct success | 3DS challenge | redirect

4. If 3DS needed:
   → Response includes { is3DS: true, action_url: acsUrl, callbackUrl }
   → checkout.js opens 3DS iframe overlay (open3DSIframe)
   → ACS page loads inside iframe
   → After auth, ACS redirects to /core/payment/response/:id?iframe=1
   → url_redirect.ejs posts window.parent.postMessage({ type:'3ds-complete', url })
   → Parent listener catches message, removes overlay, navigates top window

5. Final redirect to merchant success_url or fail_url
```

## View Variants (by merchant template / acquirer)

| View                                        | When used                         | Key difference                                                |
| ------------------------------------------- | --------------------------------- | ------------------------------------------------------------- |
| `seamless.ejs`                              | Default (most acquirers)          | Standard card form, includes `partials/seamless_payment_card` |
| `seamless_enbd.ejs`                         | NGenius + ENBD_Template merchants | Points redemption slider + card form                          |
| `seamless_bookingBash1.ejs`                 | HyperPay seamless                 | Copy & Pay widget loaded from acquirer URL                    |
| `hostpage_tez.ejs`                          | TezJet template merchants         | Multi-acquirer tabbed page (card + wallet)                    |
| `indigo_hostedpage.ejs`                     | Juspay seamless                   | UPI/NB/Wallet/Card tabs, Indigo branding                      |
| `hostpage_card_token.ejs`                   | Tokenized card payments           | Pre-filled masked card, CVV-only input                        |
| `hostpage_card_token_dynamic.ejs`           | Dynamic token with merchant HTML  | Merchant provides custom card_token_payment_html              |
| `ngenius_3ds.ejs`                           | NGenius 3DS challenge             | Loads NI SDK for 3DS authentication                           |
| `POST_FORM_3DS.ejs` / `POST_FORM_3DSV2.ejs` | Generic 3DS form submit           | Auto-posts to ACS URL                                         |
| `post_form.ejs`                             | Non-seamless (all)                | Hidden form auto-submits to acquirer                          |
| `url_redirect.ejs`                          | Iframe breakout                   | postMessage to parent for 3DS completion                      |

## EJS Data Context

Every seamless view receives this data from `tryAcquirer()`:

```js
{
  order: { _id, amount, currency, curr_code, merchant_order_token, email, phone, cancel_url, billing_details, ... },
  merchant: { _id, name, points_multiplier, APPLE_PAY_MERCHANT_ID },
  acquirer: { _id, type, name, HYPERPAY_URL, showApplePay, showSamsungPay, showGooglePay },
  dec_key: config.encrypt_password,  // for client-side encryption
  card_block_active: boolean,
  fetch_card: boolean,               // VAC card-only mode
  vac_card_details: object|null,
}
```

Data is injected into the page via a JSON script block:

```html
<script type="application/json" id="payment-data">
	<%- JSON.stringify({ acquirer, order, merchant }) %>
</script>
```

## Frontend JS Architecture (`public/js/`)

| File                        | Purpose                                                                                                                |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `checkout.js`               | Default seamless card form: validation, Luhn, card type detection, AES encryption, 3DS iframe overlay, form submission |
| `checkout_enbd.js`          | ENBD variant: points slider, balance inquiry, mixed payment                                                            |
| `checkout_bookingBash1.js`  | HyperPay: Copy & Pay widget integration                                                                                |
| `tez_tab.js`                | TezJet multi-tab switcher (card/wallet/M-Bank)                                                                         |
| `mbank_tab.js`              | M-Bank wallet component logic                                                                                          |
| `indigocheckout.js`         | Indigo/Juspay: UPI, NB, wallet, card tabs                                                                              |
| `curacao.js`                | Curacao-specific payment logic                                                                                         |
| `secureCardTokenPayment.js` | Card token payment form                                                                                                |
| `loaders/credit-card.js`    | Payment processing animation                                                                                           |

## Client-Side Encryption Pattern

Card data is **never sent in plaintext**. The `CryptoUtils` class in each checkout JS:

```js
const cryptoUtils = new CryptoUtils(encryptionKey); // key from dec_key
const encryptedPayload = await cryptoUtils.encryptJSON({
  order: orderData,
  merchant: merchantData,
  acquirer: acquirerData,
  payType: 'CARD',
  cardNumber, cardExpiry, cardCvv, cardHolder,
  payment_method_details: { type, card_details: { ... } }
});
// POST as { payload: encryptedPayload }
```

## CSS Structure (`public/css/`)

| File                        | Pairs with                  |
| --------------------------- | --------------------------- |
| `checkout.css`              | `seamless.ejs` (default)    |
| `checkout_enbd.css`         | `seamless_enbd.ejs`         |
| `checkout_bookingBash1.css` | `seamless_bookingBash1.ejs` |
| `tez_style.css` + `tez.css` | `hostpage_tez.ejs`          |
| `curacao.css`               | `hostpage_curacao.ejs`      |
| `indigocheckout.css`        | `indigo_hostedpage.ejs`     |
| `card_token_payment.css`    | `hostpage_card_token.ejs`   |
| `loaders/credit-card.css`   | Loader animation            |

## Key Rules for Frontend Work

1. **Never expose raw card data in DOM** — card details only exist in JS memory, encrypted before transmission
2. **Copy-paste prevention** — all card inputs have copy/cut/paste disabled
3. **Luhn validation** — card number is validated client-side before submission
4. **Card type detection** — regex patterns detect Visa/Mastercard/Amex/etc. for icon display
5. **No external CDNs for sensitive pages** — assets served from PayFlow's own `/public/`
6. **3DS iframe must be unsandboxed** — ACS pages need unrestricted iframe access
7. **DEV_MODE flag** — `const DEV_MODE = false;` at top of checkout.js. Set to `true` only for local testing. Never commit as `true`.
8. **Responsive design** — all checkout pages must work on mobile (tested via `device_type` passed from backend)
9. **PCI DSS compliance** — the checkout page shows "Secured by PayFlow" badge and shield icon
10. **Timeout handling** — 90s timeout on 3DS iframe shows "Taking too long? Click here" fallback link

## Adding a New Checkout Variant

1. Create `views/<variant_name>.ejs` — include partials where possible
2. Create `public/css/<variant_name>.css` — match the brand
3. Create `public/js/<variant_name>.js` — copy `checkout.js` as base, customize
4. In `tryAcquirer()` (src/modules/payment/util.js), add the condition that sets `viewName = '<variant_name>'`
5. Ensure the JSON data block and encryption key are passed consistently
