// =============================================================================
// DB update: soft delete for Merchant User Management and User Management
//
// Run with mongosh (NOT node):
//   mongosh "<uri>/<db_name>" server/scripts/db-update-merchant-user-delete.mongosh.js
// Safe to re-run.
//
// DB changes:
//   - permission_master: "Delete" action added to the admin pages
//     "Merchant User Management" and "User Management". The startup seed only
//     inserts missing rows, so existing rows need this update.
//   - merchant_logins, mst_users: new optional fields is_deleted / deleted_at /
//     deleted_by / status_before_delete. No backfill needed: lists hide only
//     is_deleted === true.
//
// After running: open Role Management and tick "Delete" under each page for
// every role that should be able to delete and restore users.
// =============================================================================

const PAGES = ["Merchant User Management", "User Management"];

// STEP 1: add the "Delete" action to each page's permission list.
PAGES.forEach((label) => {
  const res = db.permission_masters.updateMany(
    { panel: "admin", label },
    { $addToSet: { access: "Delete" } }
  );
  print(`STEP 1 ${label}: matched ${res.matchedCount}, modified ${res.modifiedCount}`);
  if (res.matchedCount === 0) {
    print(`  WARNING: no admin '${label}' row found. Start the server once (it seeds missing rows), then re-run.`);
  }
});

// STEP 2: report (read-only).
printjson(
  db.permission_masters
    .find({ panel: "admin", label: { $in: PAGES } }, { _id: 0, pageId: 1, label: 1, access: 1 })
    .toArray()
);
print(`merchant_logins soft-deleted: ${db.merchant_logins.countDocuments({ is_deleted: true })}`);
print(`mst_users soft-deleted: ${db.mst_users.countDocuments({ is_deleted: true })}`);
