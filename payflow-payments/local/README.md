**Internal**

# PayFlow payment server

`payflow-payments` is the payment project: merchant API, hosted payment pages, acquirers and webhooks. It is a
copy of the tracked source of `payflow_host` (commit `5561c29d`), identical except for one setting: `DB_URL` in
`src/config.js`, needed for MongoDB Atlas. Everything else PayFlow added is in this
`local/` folder. It does not depend on `payflow-server`. Its admin panel is
`payflow-admin-panel`, which uses the same database.

## Run it locally

Needs Node.js 24. It uses the `MONGODB_URI` in `payflow-server/.env` as it is (Atlas, database `payflow`).
For a local MongoDB instead, run `DB_HOST=127.0.0.1 node local/setup-env.js`, then `node local/create-db-user.js`.

```bash
cd payflow-payments
npm ci --engine-strict=false      # package.json asks for Node >= 24.22.1; drop the flag if you have it
node local/setup-env.js           # writes .env with new keys; never overwrites an existing one
RAZORPAY_KEY_ID=rzp_test_... RAZORPAY_KEY_SECRET=... node local/seed.js   # prints the demo mid and password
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
