// =============================================================================
// DB update: merchant domain name
// Branch: feature/juspay-domain-name-change
//
// Run with mongosh (NOT node), once per environment — SIT, UAT, Production:
//   mongosh "<SIT_URI>/<db_name>"  server/scripts/db-update-merchant-domain-name.mongosh.js
//   mongosh "<UAT_URI>/<db_name>"  server/scripts/db-update-merchant-domain-name.mongosh.js
//   mongosh "<PROD_URI>/<db_name>" server/scripts/db-update-merchant-domain-name.mongosh.js
//
// Safe to re-run: only merchants WITHOUT the field are touched, so a domain
// name already saved through the admin panel is never overwritten.
//
// Run order: any time before or after deploying the admin panel. The app
// treats a missing field as empty, so this script is a backfill, not a
// blocker.
//
// DB changes in this release:
//   - merchants: new field `domain_name` (String, default "", no index)
//
// Rollback: no DB rollback needed. To remove the field entirely, set
// ROLLBACK = true and re-run (this deletes saved domain names too).
// =============================================================================

// Set to true to preview counts without writing anything.
const DRY_RUN = false;

// Set to true to REMOVE `domain_name` from every merchant (rollback only).
const ROLLBACK = false;

print(`\n== Merchant domain name DB update ==`);
print(`Database : ${db.getName()}`);
print(`Mode     : ${ROLLBACK ? "ROLLBACK" : "APPLY"}${DRY_RUN ? " (dry run)" : ""}\n`);

const total = db.merchants.countDocuments({});
const missing = db.merchants.countDocuments({ domain_name: { $exists: false } });
const withValue = db.merchants.countDocuments({ domain_name: { $exists: true, $ne: "" } });

print(`Merchants total               : ${total}`);
print(`Merchants missing domain_name : ${missing}`);
print(`Merchants with a domain set   : ${withValue}\n`);

if (DRY_RUN) {
  print("Dry run: no changes written.");
} else if (ROLLBACK) {
  const res = db.merchants.updateMany(
    { domain_name: { $exists: true } },
    { $unset: { domain_name: "" } }
  );
  print(`Rollback: removed domain_name from ${res.modifiedCount} merchant(s).`);
} else {
  const res = db.merchants.updateMany(
    { domain_name: { $exists: false } },
    { $set: { domain_name: "" } }
  );
  print(`Backfill: set domain_name = "" on ${res.modifiedCount} merchant(s).`);
}

// Verify
const stillMissing = db.merchants.countDocuments({ domain_name: { $exists: false } });
print(`\nVerify: merchants missing domain_name now = ${stillMissing}`);
print(ROLLBACK || DRY_RUN
  ? "Done."
  : (stillMissing === 0 ? "OK: all merchants have the field." : "WARNING: some merchants still missing the field."));
