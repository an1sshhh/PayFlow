**Internal**

# PayFlow admin panel (VePay copy)

`payflow-admin-panel` is a byte-for-byte copy of the tracked source of `payflow_admin_panel` (commit `22eaad31`): the
Angular panel (`src/`), its API (`server/`), the email service (`email_service/`) and the scheduled scripts
(`scheduler/`). Everything PayFlow added is in this `local/` folder.

It shares one database with `payflow-payments`, as the original does: the panel writes merchants, acquirers and status
codes, the payment server reads them, and the panel reads the orders and refunds it writes.

## Set it up once

Needs Node.js 24 and Chrome or Firefox. The database is the one in `payflow-payments/.env`. Set up that project first
(`payflow-payments/local/README.md`), then:

```bash
cd payflow-admin-panel
npm ci --engine-strict=false
(cd server && npm ci --engine-strict=false)
(cd email_service && npm install --engine-strict=false)
(cd scheduler && npm install --no-package-lock --engine-strict=false)
node local/setup-env.js                               # .env files and panel keys; never overwrites
ADMIN_EMAIL=you@vernost.com node local/seed.js        # prints the password once
node local/build-client.js                            # builds the panel into server/dist
```

## Run it

One terminal each, in this order. Start `payflow-payments` first, so that it creates its indexes before the panel does.

```bash
node local/mail-catcher.js            # local mailbox: sign-in codes are printed here
cd email_service && node index.js     # http://localhost:4002
cd server && node app.js              # http://localhost:3001
```

Open `http://localhost:3001`, sign in, and type the code printed by the mail catcher. The server prints nothing when it is
ready; check `curl localhost:3001/health`.

Orders whose customer never returned are followed up by `cd scheduler && node app.js`. It does one pass and exits, so run it
every 5 minutes. It skips orders younger than 5 minutes.

## Take a payment for a merchant created in the panel

1. Registrations > New Requests: register the merchant. Check/Approve Request: approve it. This creates the MID and password.
2. Configurations > Acquirer: add an acquirer of type `razorpay.nonseamless` and map its status codes.
3. Merchant List > the merchant: add the acquirer with its Razorpay test keys and turn on pay-in.
4. Set the Manual Refund Hash (Other Settings > Permissions). The panel refuses refunds without it.

## PayFlow look

`local/build-client.js` first makes a branded copy of the source in `local/.build` (`local/brand.js`) and builds that, so
`src/` and `public/` stay exact copies. The colours, logo, favicon, app icons, sidebar and sign-in artwork are in
`local/client/brand/`; they come from `payflow-admin`. Change them there and run `node local/build-client.js` again.

- Styles use amber where the original uses red; charts and statuses set in code use navy.
- A logo or favicon uploaded in the panel's site settings replaces ours. The sidebar is navy, so upload a light logo.
- The "... Subscription Vepay" strings in the subscription report are database values and are not renamed.
- PDFs and emails made by `server/` and `email_service/` still carry the VePay logo and name.

## Things that are easy to get wrong

- **Never copy a `.env` from `payflow_admin_panel`.** It can hold real servers, mailboxes and SFTP accounts.
- `AES_SECRET` and `MERCHANT_AES_KEY` are the same in both projects. If they differ, blocked cards are silently allowed.
- The panel's encryption keys are compiled into the browser code. `build-client.js` replaces that one file with
  `client/view_service.local.ts`. A plain `npm run build` keeps the original keys, and sign-in then fails.
- Run `payflow-payments` and `scheduler` with `TZ=UTC` (already in the generated files). The panel shows order times as
  stored, so any other zone shows the wrong time.
- Use `http://localhost:3001`, not an IP address: the sign-in cookies are secure-only.
- Limits built into the panel: 3 sign-in codes in 10 minutes, one session per user, sign-out after 15 idle minutes, 100
  API requests a minute. Only `vernost.com` and `vernost.in` addresses can sign in.
- Run one status poller: `scheduler/app.js` or the panel's `STATUS_CHECK` job, not both.
- Customer emails and mobiles are encrypted by the payment server (`IS_PII=true`), so the panel shows them encrypted.

## Works the same as the original, including what does not work

- Bulk payout calls an address the payment server does not have, so every row fails.
- Saved but without effect: Block Terminal Refund, the payout hash switch, the global card block, and email and mobile blocks.
- Acquirer Status Responses stays empty: nothing in this version of the payment server writes it.
- 54 of the 249 acquirer types offered have no client on the payment server.
- After 20 status checks the poller sets an order to `DROPED`, even if that check just found it paid.
- Card schema registry, Scheduler, Admin menu, Merchant route registry and Merchant roles have no menu entry and are refused.

## Tests

`cd server && JWT_KEY=any npx vitest --run`: 3 tests fail, and the same 3 fail in the original.
