// =============================================================================
// DB update: Masters → Acquirer Status Responses (txn_acquirer_status_responses)
//            and removal of Masters → Kibana Logs
//
// NORMALLY NOT NEEDED: the same changes run automatically, once per database,
// when the admin server starts (services/startupMigrations.js, ids
// "2026-12-15-remove-kibana-logs-page", "2026-12-15-acquirer-status-responses-page"
// and "2026-12-15-txn-acquirer-status-responses-indexes"). Use this only where
// you have mongosh access and want to apply or check them by hand.
//
// Run with mongosh (NOT node):
//   mongosh "<uri>/<db_name>" server/scripts/db-update-acquirer-status-responses.mongosh.js
// Safe to re-run.
//
// DB changes:
//   - permission_masters: removes the admin page "Kibana Logs" (/kibana-logs);
//     roles: removes "Kibana Logs" from every role's access list.
//   - permission_masters: admin page "Acquirer Status Responses" (route
//     /acquirer-status-responses, under Masters) with actions View / Delete /
//     Export. Created if missing; if it exists, the label is set and missing
//     actions are added.
//   - txn_acquirer_status_responses: index { created_at: -1 } (created_at_-1).
//
// After deploying: open Role Management and tick View (and Delete / Export if
// needed) under "Acquirer Status Responses" for each role that should see the
// page. Superusers ("admin" role) see it without any change.
// =============================================================================

const OLD_PAGE = { panel: "admin", pageId: "kibana-logs", label: "Kibana Logs", route: "/kibana-logs" };

const PAGE = {
  panel: "admin",
  pageId: "acquirer-status-responses",
  parentId: "grp-masters",
  label: "Acquirer Status Responses",
  route: "/acquirer-status-responses",
  actions: ["View", "Delete", "Export"],
};

const markDone = (id) =>
  db.startup_migrations.updateOne(
    { _id: id },
    { $setOnInsert: { status: "done", startedAt: new Date(), finishedAt: new Date(), summary: "applied by mongosh script" } },
    { upsert: true }
  );

// STEP 1: remove the Kibana Logs page and its role grants.
{
  const pages = db.permission_masters.deleteMany({
    panel: OLD_PAGE.panel,
    $or: [{ pageId: OLD_PAGE.pageId }, { route: OLD_PAGE.route }, { label: OLD_PAGE.label }],
  });
  const nested = db.roles.updateMany(
    { "access.children.title": OLD_PAGE.label },
    { $pull: { "access.$[].children": { title: OLD_PAGE.label } } }
  );
  const flat = db.roles.updateMany({ "access.title": OLD_PAGE.label }, { $pull: { access: { title: OLD_PAGE.label } } });
  print(`STEP 1: removed ${pages.deletedCount} Kibana Logs page(s); roles updated ${nested.modifiedCount + flat.modifiedCount}`);
  markDone("2026-12-15-remove-kibana-logs-page");
}

// STEP 2: create the page, or set the label and add missing actions.
{
  const existing = db.permission_masters.findOne({
    panel: PAGE.panel,
    $or: [{ pageId: PAGE.pageId }, { route: PAGE.route }, { label: PAGE.label }],
  });
  if (existing) {
    const res = db.permission_masters.updateOne(
      { _id: existing._id },
      { $set: { label: PAGE.label, updatedAt: new Date() }, $addToSet: { access: { $each: PAGE.actions } } }
    );
    print(`STEP 2: page exists (${existing.pageId}); modified ${res.modifiedCount}`);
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
    print("STEP 2: page created");
  }
  markDone("2026-12-15-acquirer-status-responses-page");
}

// STEP 3: index for newest-first paging and the date filter.
print(`STEP 3: ${db.txn_acquirer_status_responses.createIndex({ created_at: -1 }, { name: "created_at_-1" })}`);
markDone("2026-12-15-txn-acquirer-status-responses-indexes");

// STEP 4: report (read-only).
printjson(
  db.permission_masters
    .find(
      { panel: PAGE.panel, pageId: { $in: [PAGE.pageId, OLD_PAGE.pageId] } },
      { _id: 0, pageId: 1, parentId: 1, label: 1, route: 1, access: 1, order: 1, status: 1 }
    )
    .toArray()
);
print(`txn_acquirer_status_responses rows: ${db.txn_acquirer_status_responses.estimatedDocumentCount()}`);
