**Internal**

# PayFlow admin panel

The panel includes the Angular client, API, email service and scheduler.

It shares one database with `payflow-payments`, as the original does: the panel writes merchants, acquirers and status
codes, the payment server reads them, and the panel reads the orders and refunds it writes.

## Set it up once

Needs Node.js 24 and Chrome or Firefox. The database is the one in `payflow-payments/.env`. Set up that project first
(`payflow-payments/scripts/README.md`), then:

```bash
cd payflow-admin
npm ci --engine-strict=false
(cd server && npm ci --engine-strict=false)
(cd email_service && npm install --engine-strict=false)
(cd scheduler && npm install --no-package-lock --engine-strict=false)
node scripts/setup-env.js                         # creates missing environment files on first setup
ADMIN_EMAIL=you@payflow.local node scripts/seed.js  # prints the password once
npm run build                                     # builds the panel into server/dist
```

## Run it

Start `payflow-payments` first so it creates its indexes before the panel does.
Run these commands in separate terminals from `payflow-admin` after setup.

```bash
cd server && npm start              # http://localhost:3001
npm start                           # http://localhost:4200
```

Open `http://localhost:4200`. Check the API with `curl localhost:3001/health`.
The optional setup and seed utilities are independent of both start commands.

For local work, set `DEFAULT_OTP` (6 digits) in `server/.env` to sign in with that code. No sign-in email is sent, so the
email service and mailbox are not needed. It works only when `ENV` is `SIT` or `DEVELOPMENT`. Restart the API after changing it.

Without it, OTP delivery uses the service at `EMAIL_LOCATION`. If you host it here, run `npm start` in
`email_service`. Its `PORT` and `INTERNAL_API_TOKEN` must match the API configuration.
Keep the configured SMTP mailbox running. For the test mailbox on port 1025,
`node scripts/mail-catcher.js` prints codes in its own terminal.

Both builds call `/api` on the current origin. Angular uses `proxy.conf.json` to forward requests
to port 3001 in development. The deployed server serves both the panel and API.

## Environment configuration

The Angular builder reads `server/.env` directly with process environment variables taking precedence.
Set `ENCRYPTION_STATUS=true`, `AES_SECRET` (64 hex digits) and `RSA_PUBLIC_KEY` for the target API.
The API also needs its matching `RSA_PRIVATE_KEY`. A separate frontend build only needs the first three values.
Build again after changing keys or switching environments. No source edits are needed.

The inherited client protocol embeds the shared AES key and RSA public key in the browser bundle.
Do not commit the bundle or any environment files.

Orders whose customer never returned are followed up by `cd scheduler && node app.js`. It does one pass and exits, so run it
every 5 minutes. It skips orders younger than 5 minutes.

## Take a payment for a merchant created in the panel

1. Merchant Management > Merchant List > Create merchant. This creates the MID and password at once and emails them.
2. Configurations > Acquirer: add an acquirer of type `razorpay.nonseamless` and map its status codes.
3. Merchant List > the merchant: add the acquirer with its Razorpay test keys and turn on pay-in.
4. Set the Manual Refund Hash (Other Settings > Permissions). The panel refuses refunds without it.

## PayFlow look

Edit colours, sizes and spacing in `src/styles/_tokens.scss`, shared components in `src/app/ui/`, artwork in `public/brand/` and icons in `public/icons/`.
The sidebar and sign-in components live under `src/app/`. Both commands use these same files.

- Styles use amber where the original uses red.
- A logo or favicon uploaded in the panel's site settings replaces ours. The sidebar and top bar are light, so upload a dark logo.

## Things that are easy to get wrong

- **Never copy a `.env` from `payflow_admin_panel`.** It can hold real servers, mailboxes and SFTP accounts.
- `AES_SECRET` and `MERCHANT_AES_KEY` are the same in both projects. If they differ, blocked cards are silently allowed.
- A decryption failure can appear as "client indicates disabled". Check the API environment and restart
  `npm start` or rebuild using `npm run build`.
- Run `payflow-payments` and `scheduler` with `TZ=UTC` (already in the generated files). The panel shows order times as
  stored, so any other zone shows the wrong time.
- Use `http://localhost:3001`, not an IP address: the sign-in cookies are secure-only.
- Limits built into the panel: 3 sign-in codes in 10 minutes, one session per user, sign-out after 15 idle minutes, 100
  API requests a minute. Any email address with an admin account can sign in.
- Run one status poller: `scheduler/app.js` or the panel's `STATUS_CHECK` job, not both.
- Customer emails and mobiles are encrypted by the payment server (`IS_PII=true`), so the panel shows them encrypted.

## Works the same as the original, including what does not work

- Saved but without effect: Block Terminal Refund, and email and mobile blocks.
- Acquirer Status Responses stays empty: nothing in this version of the payment server writes it.
- 54 of the 246 acquirer types offered have no client on the payment server.
- After 20 status checks the poller sets an order to `DROPED`, even if that check just found it paid.
- Card schema registry, Scheduler, Admin menu, Merchant route registry and Merchant roles have no menu entry and are refused.

## Tests

`cd server && JWT_KEY=any npx vitest --run`: 3 tests fail, and the same 3 fail in the original.
