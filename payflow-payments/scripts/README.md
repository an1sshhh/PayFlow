**Internal**

# PayFlow payment server

`payflow-payments` is the payment project: merchant API, hosted payment pages, acquirers and webhooks. It shares the MongoDB database with `payflow-admin`.

## Run it locally

Use Node.js 24. For a new checkout the setup script defaults to MongoDB on `127.0.0.1`.
If the earlier `payflow-server/.env` is present, its Atlas URI takes precedence unless you set `DB_HOST`.
Keep existing environment files when upgrading. The API and admin panel need matching keys.

```bash
cd payflow-payments
npm ci --engine-strict=false      # package.json asks for Node >= 24.22.1; drop the flag if you have it
node scripts/setup-env.js           # writes .env with new keys; never overwrites an existing one
node scripts/create-db-user.js      # first setup on a local MongoDB only
RAZORPAY_KEY_ID=rzp_test_... RAZORPAY_KEY_SECRET=... node scripts/seed.js   # prints the demo mid and password
npm run start:dev                 # http://localhost:8000
```

The server prints nothing when it starts, because the source silences `console.log`. Check it with
`curl localhost:8000/health/live`. The health endpoints do not check MongoDB.

## Create a payment

```bash
curl -X POST localhost:8000/api/payment/intents -H 'content-type: application/json' \
  -H 'mid: payflowdemo' -H 'password: <from the seed>' -d '{
    "curr_code": "INR", "amount": "10000", "merchant_order_token": "order-1",
    "customer_email": "test@example.com", "customer_mobile": "9999999999",
    "customer_first_name": "Test", "customer_last_name": "User",
    "success_url": "https://example.com/ok", "fail_url": "https://example.com/fail",
    "pg_cancel_url": "https://example.com/cancel", "api_key": "any" }'
```

`amount` is in minor units (10000 = INR 100.00). Open the returned `ref_link` to pay.
Razorpay's webhook URL is `/core/acquirer_webhook/razwebhook`.

## Things that are easy to get wrong

- `ENCRYPT_PASSWORD` must be ciphertext made with `SECRET_KEY` and `IV`. A plain passphrase, as `.env.example` and
  `docs/ENVIRONMENT_KEYS.md` describe, stops the server from starting. `setup-env.js` creates the right form.
- `NODE_ENV` must be exactly `SIT`, `UAT` or `PROD`, or every payment page is refused.
- Run it with `TZ=UTC` (already in the generated `.env`): the admin panel shows order times as stored.
- `APP_URL` must be reachable from the server itself: it calls its own API during webhooks.
- Merchant webhooks are sent only when the acquirer's webhook arrives, not when the customer returns.
- Razorpay works in `nonseamless` mode only; the `seamless` client has no payment methods.
- The merchant schema does not list Razorpay's `MID` and `PASSWORD`. Saving a merchant through Mongoose drops them.
- Do not run `payflow-server` on this database: `merchants`, `refunds` and `status_codes` exist in both with
  different shapes.

## Tests

`npx jest` fails 104 tests in 30 suites. The same 104 fail in `payflow_host`, with its own dependencies.
