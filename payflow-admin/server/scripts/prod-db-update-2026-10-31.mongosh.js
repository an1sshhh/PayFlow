// =============================================================================
// Production DB update: auth / OTP security release (2026-10-31)
// Admin branch:    feature/open-pr-merging (commits 30d4089f..c7132cac)
// Merchant branch: feature/application-security (4cec36f1) — shares otp_stores
//                  and the email service, so it must ship in the same release.
//
// Run with mongosh (NOT node):
//   mongosh "<prod_uri>/<prod_db_name>" server/scripts/prod-db-update-2026-10-31.mongosh.js
// Or paste section by section into a mongosh session.
// Safe to re-run: every step checks before it changes anything.
//
// Only STEP 2 and STEP 2b are required. New fields (otpHash, otpFailedCount, otpFailedFor,
// loginTicketHash, loginTicketExpiresAt, previousRefreshToken, refreshRotatedAt,
// merchant_reset_passwords.expiresAt) need no backfill — the code writes them
// on first use.
//
// ORDER:
//   1. STEP 2 + STEP 2b BEFORE the deploy. Without 2b, OTP login on BOTH the
//      admin and merchant panels fails after the first successful login.
//   2. Deploy together: email_service + admin server (feature/open-pr-merging)
//      and merchant server (feature/application-security), all with the SAME
//      ENCRYPT_PASSWORD (OTP hashes are HMAC-keyed with it).
//   3. STEP 3 only AFTER the new code is live (otherwise the old code could
//      re-create plain-text reset tokens / OTPs).
//
// ENVIRONMENT LOG (update when run):
//   payflowdbrvp — otp_stores.otp_1 dropped manually 2026-10-31.
//   prod       — pending.
//
// BACKUP FIRST (run from a shell, not mongosh):
//   mongodump --uri="<prod_uri>" --db=<prod_db_name> --collection=user_sessions            --out=./backup_2026-10-31
//   mongodump --uri="<prod_uri>" --db=<prod_db_name> --collection=otp_stores               --out=./backup_2026-10-31
//   mongodump --uri="<prod_uri>" --db=<prod_db_name> --collection=user_reset_passwords     --out=./backup_2026-10-31
//   mongodump --uri="<prod_uri>" --db=<prod_db_name> --collection=merchant_reset_passwords --out=./backup_2026-10-31
// =============================================================================

// Set to true to run the optional STEP 3 cleanup (deletes legacy records).
const RUN_CLEANUP = false;

// ----- STEP 0: Pre-checks ----------------------------------------------------
// Collection names are Mongoose defaults (pluralised model names). Confirm they exist.
const expected = ["otp_stores", "user_sessions", "user_reset_passwords", "merchant_reset_passwords", "mst_users"];
const existing = db.getCollectionNames();
expected.forEach(c => print(`${existing.includes(c) ? "OK     " : "MISSING"}  ${c}`));
print("Current user_sessions indexes:");
printjson(db.user_sessions.getIndexes().map(i => i.name));

// ----- STEP 2: REQUIRED — new index for refresh-token reuse detection -------
db.user_sessions.createIndex(
  { previousRefreshToken: 1 },
  { sparse: true, name: "previousRefreshToken_1", background: true }
);
print("Verify new index:");
printjson(db.user_sessions.getIndexes().filter(i => i.name === "previousRefreshToken_1"));

// ----- STEP 2b: REQUIRED — drop stray unique index on otp_stores.otp ---------
// Some environments have a UNIQUE index `otp_1` on otp_stores.otp that no
// model in this repo declares. Admin and merchant panels share otp_stores via
// the email service, which stores only `otpHash` and unsets `otp`, so records
// share otp = null and the next OTP request fails with:
//   E11000 duplicate key error collection: <db>.otp_stores index: otp_1 dup key: { otp: null }
// It also fails whenever two users draw the same 6-digit code. Drop it BEFORE
// deploying the new email service / admin / merchant panel builds.
// Matched by key, not just name, in case it was created under another name.
// Only `email` should be unique on this collection.
const isOtpIndex = i => i.name === "otp_1" || Object.keys(i.key).includes("otp");
const otpIdxs = db.otp_stores.getIndexes().filter(isOtpIndex);
if (otpIdxs.length) {
  otpIdxs.forEach(i => {
    printjson(i);
    printjson(db.otp_stores.dropIndex(i.name));
  });
} else {
  print("No index on otp_stores.otp — nothing to drop.");
}
const otpIdxNames = db.otp_stores.getIndexes().map(i => i.name);
print("otp_stores indexes now:");
printjson(otpIdxNames);
if (db.otp_stores.getIndexes().some(isOtpIndex)) {
  throw new Error("otp_stores still has an index on `otp` — dropIndex failed (check DB user privileges). OTP login WILL fail.");
}
print("OK: no index on otp_stores.otp.");

// ----- STEP 3: OPTIONAL — purge pre-deploy plain-text secrets ---------------
// These records stop working after deploy anyway (code now compares hashes).
// A hashed token is a 64-char hex SHA-256.
const RAW_TOKEN = { $not: /^[a-f0-9]{64}$/ };

print(`Raw user reset tokens:     ${db.user_reset_passwords.countDocuments({ token: RAW_TOKEN })}`);
print(`Raw merchant reset tokens: ${db.merchant_reset_passwords.countDocuments({ token: { $exists: true, ...RAW_TOKEN } })}`);
print(`Legacy OTPs (no otpHash):  ${db.otp_stores.countDocuments({ otpHash: { $exists: false } })}`);

if (RUN_CLEANUP) {
  printjson(db.user_reset_passwords.deleteMany({ token: RAW_TOKEN }));
  printjson(db.merchant_reset_passwords.deleteMany({ token: { $exists: true, ...RAW_TOKEN } }));
  printjson(db.otp_stores.deleteMany({ otpHash: { $exists: false } }));
} else {
  print("STEP 3 skipped (RUN_CLEANUP = false).");
}

// ----- STEP 4: CHECK ONLY — password expiry ---------------------------------
// Users with no expiry or one beyond the 15-day policy (old 2050 / 90-day dates)
// get a fresh window at next login. Do NOT bulk-update: it would make everyone
// expire on the same day.
print(`Users who will get a fresh 15-day expiry at next login: ${db.mst_users.countDocuments({
  $or: [
    { passwordExpiration: { $exists: false } },
    { passwordExpiration: null },
    { passwordExpiration: { $gt: new Date(Date.now() + 15 * 24 * 60 * 60 * 1000) } }
  ]
})}`);

// ----- ROLLBACK (only if the deploy is reverted) ----------------------------
// db.user_sessions.dropIndex("previousRefreshToken_1")
// NEVER recreate otp_stores.otp_1 — no version of the code needs it, and with
// it present OTP login breaks for every user after the first.
// New fields can stay; the old code ignores them.
