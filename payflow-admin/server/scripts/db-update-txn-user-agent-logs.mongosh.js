// =============================================================================
// DB update: Masters → User-Agent Logs (txn_ip_audit_logs)
//
// NORMALLY NOT NEEDED: the same changes run automatically, once per database,
// when the admin server starts (services/startupMigrations.js, ids
// "2026-11-03-user-agent-logs-page" and "2026-11-03-txn-ip-audit-logs-indexes"). Use this only where you have mongosh
// access and want to apply or check it by hand.
//
// Run with mongosh (NOT node):
//   mongosh "<uri>/<db_name>" server/scripts/db-update-txn-user-agent-logs.mongosh.js
// Safe to re-run.
//
// DB changes:
//   - permission_masters: admin page "User-Agent Logs" (route
//     /txn-user-agent-logs, under Masters) with actions View / Delete / Export.
//     Created if missing; if it exists, the label is set and missing actions
//     are added.
//   - roles: the earlier label "Transaction User-Agent Logs" is renamed to
//     "User-Agent Logs" inside role permissions, so granted roles keep access.
//   - txn_ip_audit_logs (written by the payment API): two indexes for the
//     page's Merchant and Type filters, { mid: 1, created_at: -1 } and
//     { type: 1, created_at: -1 }. No data changes.
//
// After deploying: open Role Management and tick View (and Delete / Export if
// needed) under "User-Agent Logs" for each role that should see
// the page. Superusers ("admin" role) see it without any change.
// =============================================================================

const PAGE = {
  panel: "admin",
  pageId: "txn-user-agent-logs",
  parentId: "grp-masters",
  label: "User-Agent Logs",
  oldLabels: ["Transaction User-Agent Logs"],
  route: "/txn-user-agent-logs",
  actions: ["View", "Delete", "Export"],
};

// STEP 0: rename the old label inside role permissions (both role formats).
const oldLabel = { $in: PAGE.oldLabels };
const r1 = db.roles.updateMany(
  { "access.children.title": oldLabel },
  { $set: { "access.$[].children.$[page].title": PAGE.label } },
  { arrayFilters: [{ "page.title": oldLabel }] }
);
const r2 = db.roles.updateMany(
  { "access.title": oldLabel },
  { $set: { "access.$[page].title": PAGE.label } },
  { arrayFilters: [{ "page.title": oldLabel }] }
);
print(`STEP 0: roles renamed ${r1.modifiedCount + r2.modifiedCount}`);

// STEP 1: create the page, or set the label and add missing actions.
const existing = db.permission_masters.findOne({
  panel: PAGE.panel,
  $or: [{ pageId: PAGE.pageId }, { route: PAGE.route }, { label: { $in: [PAGE.label, ...PAGE.oldLabels] } }],
});

if (existing) {
  const res = db.permission_masters.updateOne(
    { _id: existing._id },
    { $set: { label: PAGE.label, updatedAt: new Date() }, $addToSet: { access: { $each: PAGE.actions } } }
  );
  print(`STEP 1: page exists (${existing.pageId}); modified ${res.modifiedCount}`);
} else {
  const last = db.permission_masters
    .find({ panel: PAGE.panel, parentId: PAGE.parentId }, { order: 1 })
    .sort({ order: -1 })
    .limit(1)
    .toArray()[0];
  const now = new Date();
  db.permission_masters.insertOne({
    panel: PAGE.panel,
    pageId: PAGE.pageId,
    parentId: PAGE.parentId,
    label: PAGE.label,
    route: PAGE.route,
    icon: "",
    svg: "",
    access: PAGE.actions,
    order: last && typeof last.order === "number" ? last.order + 1 : 0,
    status: true,
    createdAt: now,
    updatedAt: now,
  });
  print("STEP 1: page created");
}

// STEP 2: indexes for the Merchant and Type filters (no-op if they exist).
print("STEP 2: " + db.txn_ip_audit_logs.createIndex({ mid: 1, created_at: -1 }, { name: "mid_1_created_at_-1" }));
print("STEP 2: " + db.txn_ip_audit_logs.createIndex({ type: 1, created_at: -1 }, { name: "type_1_created_at_-1" }));

// STEP 3: record both so the startup migrations do not run again on this DB.
["2026-11-03-user-agent-logs-page", "2026-11-03-txn-ip-audit-logs-indexes"].forEach((id) => {
  db.startup_migrations.updateOne(
    { _id: id },
    { $setOnInsert: { status: "done", startedAt: new Date(), finishedAt: new Date(), summary: "applied by mongosh script" } },
    { upsert: true }
  );
});

// STEP 4: report (read-only).
printjson(
  db.permission_masters
    .find({ panel: PAGE.panel, pageId: PAGE.pageId }, { _id: 0, pageId: 1, parentId: 1, label: 1, route: 1, access: 1, order: 1, status: 1 })
    .toArray()
);
print(`txn_ip_audit_logs rows: ${db.txn_ip_audit_logs.estimatedDocumentCount()}`);
printjson(db.txn_ip_audit_logs.getIndexes().map((i) => i.name));
