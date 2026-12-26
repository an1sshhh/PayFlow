# Stripe Flows in PayFlow (`nonseamless` vs `seamless`)

This document explains how Stripe is integrated in this codebase for both flows:

- `nonseamless`: Stripe-hosted Checkout Session redirect flow
- `seamless`: server-side PaymentIntent flow driven by UI-entered card details

---

## 1. High-Level Difference

### Nonseamless
- Customer is redirected to a Stripe-hosted payment page (Checkout Session URL).
- Stripe handles card UI and collection.
- PayFlow stores Stripe Checkout Session ID in `temp_order_id`.

### Seamless
- Payment is created and confirmed via Stripe PaymentIntent API from server-side code.
- The UI sends raw card fields (`card_number`, `exp_date`, `card_cvv`, `card_holder_name`) to PayFlow, and PayFlow forwards them to Stripe.
- PayFlow stores Stripe PaymentIntent ID in `temp_order_id`.

---

## 2. Flow Comparison Table

| Area | Nonseamless | Seamless |
|---|---|---|
| Stripe API used for create | `POST /v1/checkout/sessions` | `POST /v1/payment_intents` |
| Who hosts payment page | Stripe (Checkout URL) | PayFlow orchestrates; Stripe may require redirect action |
| Primary stored Stripe ID | Checkout Session ID (`cs_...`) | PaymentIntent ID (`pi_...`) |
| Status check endpoint | Checkout Session endpoint | PaymentIntent endpoint |
| Redirect behavior | Always redirect to Stripe Checkout URL | Redirect to `next_action.redirect_to_url` if required, else to PayFlow response URL |
| Typical response object shape | `success + render_type/action_url` | `success + render_type/action_url` |
| Refund basis | Resolve Checkout Session to PaymentIntent, then refund | Refund using stored PaymentIntent |

---

## 3. Nonseamless: How It Works

### Create Order
1. Build Checkout Session payload:
   - mode: `payment`
   - line items (amount in minor units)
   - success/cancel URLs back to PayFlow
   - metadata with `trans_id`
2. Call Stripe `checkout/sessions` API.
3. Save session ID (`resp.id`) into order `temp_order_id`.
4. Return redirect action to `resp.url`.

### Customer Journey
1. Customer is redirected to Stripe-hosted Checkout page.
2. Customer completes payment on Stripe UI.
3. Stripe redirects back to PayFlow response URL.
4. PayFlow reconciles final status via status-check/webhook path.

### Status Check
- Reads order `temp_order_id` as Checkout Session ID.
- Calls `GET /v1/checkout/sessions/{id}`.
- Maps Stripe fields into normalized result (`status_code`, `payment_id`, etc.).

### Refund
1. Resolve PaymentIntent from Checkout Session.
2. Call `POST /v1/refunds` with `payment_intent` and converted amount.
3. Return normalized refund response.

---

## 4. Seamless: How It Works

### Create Order
1. Validate payment type is CARD.
2. Build PaymentIntent payload:
   - `amount` in minor units
   - `currency`
   - `confirm: true`
   - `payment_method_data.card.number`
   - `payment_method_data.card.exp_month`
   - `payment_method_data.card.exp_year`
   - `payment_method_data.card.cvc`
   - `payment_method_data.billing_details`
   - metadata with `trans_id`
3. Call Stripe `payment_intents` API.
4. Save PaymentIntent ID (`resp.id`) into order `temp_order_id`.
5. Branch response:
   - If `requires_action` + redirect URL: return redirect to Stripe action URL.
   - If terminal/in-progress state (`succeeded`, `processing`, `requires_capture`): redirect to PayFlow response URL.
   - Else return error render payload.

### Customer Journey
- If authentication is required, customer is redirected to Stripe action URL.
- Otherwise flow returns to PayFlow response handler directly.

### Status Check
- Uses order `temp_order_id` as PaymentIntent ID.
- Calls `GET /v1/payment_intents/{id}` directly.
- Maps result into normalized status response.

### Refund
- Calls `POST /v1/refunds` with `payment_intent: temp_order_id`.
- Returns normalized refund data.

---

## 5. Execution Path in PayFlow

### Nonseamless client
- `src/modules/payment/acquirers/stripe/nonseamless/index.js`

### Seamless client
- `src/modules/payment/acquirers/stripe/seamless/index.js`

### Generic entry points
- Order route starts payment intent creation and seamless execution:
  - `src/modules/order/route.js`
- Payment route handles response and webhooks:
  - `src/modules/payment/route.js`

---

## 6. Return Contract Notes (Important)

In this codebase, acquirer `createOrder` responses are consumed by orchestration layers expecting:

- `success: true/false`
- `render_type` and/or `action_url` for next-step routing

Using only `status` without `success` can cause orchestration to treat successful creates as failure.

---

## 7. Stripe API Notes Relevant to This Repo

1. Checkout Session IDs (`cs_...`) and PaymentIntent IDs (`pi_...`) are different resources.
2. A `pi_...` must be status-checked via PaymentIntent endpoints, not Checkout Session endpoints.
3. Stripe may reject raw card numbers unless the account has raw card data API access enabled. If that capability is disabled, the seamless create call will fail even though the UI payload is correct.
4. Refunds are issued through `POST /v1/refunds`, generally tied to a PaymentIntent/charge.

---

## 8. Which Flow to Use?

Use `nonseamless` when:
- You want Stripe-hosted UI and lowest PCI surface area in app UI handling.

Use `seamless` when:
- You need tighter server-side orchestration and direct control of PaymentIntent lifecycle.
- You are managing Stripe-required auth/redirect handling from your own orchestration.

---

## 9. Current Practical Limitations

- Seamless implementation now uses direct UI card fields. It will only work in Stripe accounts that allow raw card data API access.
- Additional startup warnings/errors seen in logs (Adobe JSON parse, geoip null read, mongoose duplicate indexes) are separate concerns and not specific to Stripe flow logic.
