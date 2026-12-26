// =============================================================================
// DB update (PRODUCTION): Payments → Transactions → "Order Journey" action
//
// Adds the "Order Journey" action to the admin Transactions page, so Role
// Management can grant it and the transaction popup shows the Order Journey
// to roles that have it (server/utils/modelPolicy.js → READ_ACTION_ACCESS).
//
// Run with mongosh (NOT node), against the PROD admin database:
//   mongosh "<prod_uri>/<db_name>" server/scripts/db-update-transactions-order-journey.mongosh.js
//
// Safe to re-run: $addToSet never adds the action twice.
// The script stops without changing anything unless exactly 1 Transactions
// page row is found.
//
// After running: in Role Management, tick "Order Journey" under
// Payments → Transactions for each role that should see it. Superusers
// ("admin" role) see it without any change.
//
// ROLLBACK (only if requested): run in mongosh against the same database:
//   db.permission_masters.updateOne(
//     { panel: "admin", pageId: "transactions" },
//     { $pull: { access: "Order Journey" } }
//   );
// =============================================================================

const FILTER = { panel: "admin", pageId: "transactions" };
const ACTION = "Order Journey";

print(`Database: ${db.getName()}`);

// STEP 1: check: exactly 1 row must match.
const rows = db.permission_masters.find(FILTER, { pageId: 1, label: 1, route: 1, access: 1 }).toArray();
print(`STEP 1: rows found: ${rows.length}`);
printjson(rows);

if (rows.length !== 1) {
  print(
    `STOPPED: expected exactly 1 row for ${JSON.stringify(FILTER)}, found ${rows.length}. ` +
      "Nothing was changed. Report this to the dev team."
  );
  quit(1);
}

const before = rows[0].access || [];
if (before.includes(ACTION)) {
  print(`STEP 2: skipped: "${ACTION}" is already in access. Nothing to change.`);
} else {
  // STEP 2: update.
  const res = db.permission_masters.updateOne(FILTER, { $addToSet: { access: ACTION } });
  print(`STEP 2: matchedCount ${res.matchedCount}, modifiedCount ${res.modifiedCount}`);
}

// STEP 3: verify.
const after = db.permission_masters.findOne(FILTER, { access: 1 });
printjson(after);
if (after && (after.access || []).includes(ACTION)) {
  print(`STEP 3: OK: access now includes "${ACTION}".`);
} else {
  print(`STEP 3: FAILED: "${ACTION}" is not in access. Report this to the dev team.`);
  quit(1);
}
