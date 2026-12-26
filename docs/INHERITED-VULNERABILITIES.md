**Internal**

**Owner: Vernost Tech Ventures Pvt. Ltd.**

# Vulnerabilities inherited from the VePay copies

`payflow-payments` and `payflow-admin-panel` are exact copies, so they have the weaknesses of the originals. Nothing here
has been fixed, by decision of the owner. **Do not put either project on a public address before the critical items are fixed.**

"Reproduced" means it was done on a local copy with test data. "Code" means it was read in the code and not run.

## Fix first

1. Stop forged payments: PAY-1 to PAY-4.
2. Close the ticket routes: ADM-1 to ADM-3. They bypass every other permission check.
3. Add role checks to SMTP, PGP, refund and generic write routes: ADM-4 to ADM-8.
4. Replace every key and password in KEY-1 to KEY-5, in the originals too.

## Keys and personal data in the source

| No. | What | Where |
|---|---|---|
| KEY-1 | PGP private keys, including one named PROD | `payflow-admin-panel/scheduler/pgp_enc_keys/*/private.key` |
| KEY-2 | 10,370 order records with customer names, emails and mobiles | `payflow-admin-panel/scheduler/orders_data.json` |
| KEY-3 | Mailbox login | `payflow-payments/src/shared/utils/imap/index.js:17` |
| KEY-4 | Credentials in payout, Tata Neu and ENBD checkout code | `payflow-payments/src`, `public/js/checkout_enbd1.js` |
| KEY-5 | Key-encryption keys and browser AES keys | `payflow-admin-panel/server/KEK.json`, `src/app/shared/view_service.ts`, `src/environments/environment.prod.ts` |
| KEY-6 | `.env` files that were committed once and later removed | Git history of `payflow_admin_panel` |

KEY-1, KEY-2, `KEK.json` and `db_migration_data/` are in PayFlow's `.gitignore`, so they are not committed here. The files
under KEY-3, KEY-4 and the rest of KEY-5 **will be committed** with the source unless they are changed first.

## Payment server (`payflow-payments`)

| No. | Severity | Weakness | Status |
|---|---|---|---|
| PAY-1 | Critical | A forged Razorpay webhook without a signature marks an unpaid order CAPTURED and notifies the merchant | Reproduced |
| PAY-2 | Critical | `POST /api/call_qpaywebhook` marks an order CAPTURED without authentication | Reproduced |
| PAY-3 | Critical | `POST /core/payment/confirmation` marks an order CAPTURED from SMS text without authentication | Code |
| PAY-4 | Critical | `/core/updatemerchantpassword` changes a merchant password without authentication | Code |
| PAY-5 | High | `GET /core/sessiontimeout/:id` turns a paid order into FAILED without authentication | Reproduced |
| PAY-6 | High | Cancel by user turns a captured order into FAIL (needs the merchant's password) | Reproduced |
| PAY-7 | High | `/core/payment/charge`, `authcapture`, `upi_response/:id?timeout=true` and most `/payoutapi` routes have no authentication | Code |
| PAY-8 | High | The merchant password, and on some pages gateway credentials, are sent to the browser | Code |
| PAY-9 | High | Merchant passwords are stored as plain text | Code |
| PAY-10 | High | Refunds can exceed the payment by mixing `refundv1.0` and `/refund` | Code |
| PAY-11 | High | Server-side request forgery in `/core/track/qr/qr.jpg` and `verifyvpa` | Code |
| PAY-12 | Medium | `X-Forwarded-For` is trusted, so the IP whitelist and rate limit can be avoided | Code |
| PAY-13 | Medium | Default JWT secret when none is set | Code |
| PAY-14 | Medium | Open redirect in `submitstagingform`; unescaped values in `post_form.ejs` | Code |
| PAY-15 | Medium | `/core/payment/response/:id` does not check the order's current status; `/intents/direct` can charge twice | Code |

## Admin panel (`payflow-admin-panel`)

"Any user" means any signed-in panel user, whatever the role.

| No. | Severity | Weakness | Where | Status |
|---|---|---|---|---|
| ADM-1 | Critical | Any user can make themselves superuser, or take over another account, through `POST /api/tickets/create/:model` | `server/controllers/tickets.controller.js:16` | @1 |
| ADM-2 | Critical | Any user can read whole collections, such as merchants with their passwords | `tickets.controller.js:63` | @2 |
| ADM-3 | Critical | Any user can overwrite server files by upload. Under `npm start` the new code runs at once | `tickets.controller.js:75`, `base.controller.js:5410`, `coupon_controller.js:125` | Code |
| ADM-4 | Critical | Any user can replace the mail server and so receive sign-in codes and reset links | `server/controllers/smtp_config.js:6` | Code |
| ADM-5 | Critical | Any user can read merchants' PGP private keys and SFTP passwords, and redirect the files | `pgp-decryption-merchant.controller.js:22` | Code |
| ADM-6 | High | Any user can refund any order | `merchant_controller.js:1518` | @3 |
| ADM-7 | High | Writes are allowed on every data type except 10: merchants, orders, ledgers, acquirers | `server/utils/modelPolicy.js:25` | Code |
| ADM-8 | High | View permission is enough to write where a role is checked, including changing one's own role | `server/middleware/roleAccessCheck.js:86` | Code |
| ADM-9 | High | Any user can change transaction status, UTR, payouts, settlements, limits and fraud rules | `server/routes/base_routes.js:97-168` | Code |
| ADM-10 | High | Any user can open KYC details: PAN card and bank account | `merchant_controller.js:1970` | Code |
| ADM-11 | High | Any user can create, change and run scheduler jobs and mailed reports | `server/modules/scheduler`, `reports.routes.js:839` | Code |
| ADM-12 | High | `AES_SECRET`, which protects stored values, is sent to every browser | `src/app/shared/view_service.ts:3` | Code |
| ADM-13 | High | The email service accepts anyone if `INTERNAL_API_TOKEN` is empty. The local setup always sets it | `email_service/middleware/internalToken.js:22` | Code |
| ADM-14 | High | Server-side request forgery through merchant webhook addresses | `base.controller.js:6049, 6892` | Code |
| ADM-15 | High | The settlement report is uploaded unencrypted when PGP encryption fails | `enbd-report-job.js:390` | Code |
| ADM-16 | Medium | A fixed sign-in code can be stored for SIT and DEVELOPMENT. The local setup does not create one | `base.controller.js:125` | Code |
| ADM-17 | Medium | SFTP test connects to any address given; host keys are never checked | `pgp-decryption-merchant.controller.js:334` | Code |
| ADM-18 | Medium | Weak encryption: fixed IV and salt, response reuses the request's IV, missing integrity check | `server/services/crypto.js:6`, `middleware/crypt.js:233`, `base.controller.js:9304` | Code |
| ADM-19 | Medium | Files up to any size are stored before sign-in is checked | `server/app.js:299` | Code |
| ADM-20 | Medium | The activity log can be changed through the ticket route | `tickets.controller.js:16` | Code |
| ADM-21 | Medium | Reseller password hashes and an unsalted SHA-1 of email and password are returned | `reseller_controller.js:7`, `base.controller.js:8051` | Code |
| ADM-22 | Low | Costly search patterns, raw error messages, reset-link text that reveals accounts, unescaped mail content | several | Code |

What the panel already does well: hashed one-time codes with a retry limit, single-use reset links, refresh-token
rotation, 15-minute idle sign-out, secure cookies, a strict content policy and an allow-list of origins.

## Not checked

Known weaknesses in third-party packages, real gateway accounts, and any acquirer other than Razorpay at runtime.
