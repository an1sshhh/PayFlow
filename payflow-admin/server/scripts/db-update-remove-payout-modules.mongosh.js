// =============================================================================
// DB update: menu, role, template and report type entries of the removed modules
//
// Removes Payouts, Reseller Management, Whitelabel, Automation, Tickets, the
// Payout Dashboard, the Payments > Settlements and Reconcillation pages, the
// Payout Transactions, Settlements and Recon Transaction (Report, Audit Logs,
// Compare) reports, the SFTP Scheduler Report, the ENBD EOD report and
// checkout template and the merchant payout, ticket and ENBD EOD pages. The
// remaining "Payin Dashboard" page is renamed to "Dashboard".
//
// Run with mongosh (NOT node), after deploying the matching server code (the
// startup seed of the older code puts missing rows back):
//   mongosh "<uri>/<db_name>" server/scripts/db-update-remove-payout-modules.mongosh.js
// Safe to re-run. With APPLY = false it only prints what it would change.
//
// DB changes:
//   - permission_masters: rows removed / renamed (sidebar, role pickers)
//   - roles: the same pages removed / renamed in each saved role. A role that
//     would be left with no granted page is listed and NOT changed: the panel
//     shows the full menu to a role with no grants. Give it another page in
//     Role Management, then run this again.
//   - merchant_templates: the ENBD_Template row removed (Template list)
//   - reportserverconfigs: the ENBD EOD and Recon report types removed
// Business data (payout orders, tickets, resellers, whitelabels, blocklists,
// settlements, recon records), merchants, saved report schedules and scheduler
// jobs are not touched: the server skips schedules and jobs it can no longer run.
// Merchants that still use ENBD_Template are listed: give them another template.
// The merchant settlement and recon pages stay.
// =============================================================================

const APPLY = false;

const ADMIN_PARENTS = ["Reseller Management", "Whitelabel", "Payouts", "Automation", "Tickets"];
const ADMIN_PAGES = [
  // [pageId, parent label, label]
  ["payout-dashboard", "Dashboard", "Payout Dashboard"],
  ["settlements", "Payments", "Settlements"],
  ["reconcillation", "Payments", "Reconcillation"],
  ["reports-payout-transactions", "Reports", "Payout Transactions"],
  ["reports-settlements", "Reports", "Settlements"],
  ["reports-recon-transaction-report", "Reports", "Recon Transaction Report"],
  ["reports-recon-txn-audit-logs", "Reports", "Recon Transaction Audit Logs"],
  ["reports-recon-txn-compare", "Reports", "Recon Transaction Compare"],
  ["reports-sftp-scheduler-report", "Reports", "SFTP Scheduler Report"],
  ["reports-eod-report", "Reports", "ENBD EOD"],
  ["reseller", "Reseller Management", "Reseller List"],
  ["whitelabel", "Whitelabel", "Whitelabel List"],
  ["payloads", "Payouts", "Load Money"],
  ["payout-customer", "Payouts", "Customer"],
  ["ledger-transactions", "Payouts", "Merchant Ledger"],
  ["self-ledger", "Payouts", "Self Ledger"],
  ["ip-whitelisting", "Payouts", "IP Whitelisting"],
  ["payout-transactions", "Payouts", "Transactions"],
  ["bulk-payout", "Payouts", "Bulk Payout"],
  ["automation-risk-score-settings", "Automation", "Risk Score Settings"],
  ["automation-blocklists", "Automation", "Blocklists"],
  ["tickets", "Tickets", "Tickets"],
];
const ADMIN_PARENT_IDS = ["grp-reseller-management", "grp-whitelabel", "grp-payouts", "grp-automation", "grp-tickets"];
const MERCHANT_IDS = [
  "payout", "makepayment", "contacts", "bulk_payout",
  "payout_transactions", "payout_transaction_report", "tickets",
  "reports_eod_report",
];
const TEMPLATE_ID = "ENBD_Template";
const REPORT_TYPES = ["enbd-eod", "recon-transaction", "recon-txn-audit-logs", "recon-txn-compare"];

const pages = db.permission_masters;

// Same test as getSideMenuAccess (server/controllers/users.js).
const isGranted = (item) => Array.isArray(item.access) && item.access.some((a) => a.access === true);
const hasGrant = (access) => access.some((parent) => isGranted(parent) || (parent.children || []).some(isGranted));
const skippedRoles = [];

// STEP 1: remove the menu rows.
[
  { panel: "admin", pageId: { $in: ADMIN_PARENT_IDS.concat(ADMIN_PAGES.map((p) => p[0])) } },
  { panel: "merchant", pageId: { $in: MERCHANT_IDS } },
].forEach((filter) => {
  pages.find(filter).toArray().forEach((r) => print(`STEP 1 remove ${r.panel}: ${r.pageId} (${r.label})`));
  if (APPLY) print(`STEP 1 ${filter.panel}: deleted ${pages.deleteMany(filter).deletedCount}`);
});

// STEP 2: one Dashboard entry, named "Dashboard".
const oldDashboard = { panel: "admin", pageId: "dashboard", label: "Payin Dashboard" };
print(`STEP 2 rows to rename: ${pages.countDocuments(oldDashboard)}`);
if (APPLY) pages.updateMany(oldDashboard, { $set: { label: "Dashboard" } });

// STEP 3: the same changes in saved roles, matched by parent and page title.
db.roles.find({}).toArray().forEach((role) => {
  if (!Array.isArray(role.access)) return;
  const access = role.access
    .filter((parent) => !ADMIN_PARENTS.includes(parent.title))
    .map((parent) => {
      if (!Array.isArray(parent.children)) return parent;
      const removed = ADMIN_PAGES.filter((p) => p[1] === parent.title).map((p) => p[2]);
      const children = parent.children
        .filter((child) => !removed.includes(child.title))
        .map((child) =>
          parent.title === "Dashboard" && child.title === "Payin Dashboard"
            ? Object.assign({}, child, { title: "Dashboard" })
            : child
        );
      return Object.assign({}, parent, { children });
    });
  if (JSON.stringify(access) === JSON.stringify(role.access)) return;
  if (hasGrant(role.access) && !hasGrant(access)) {
    skippedRoles.push(role.name);
    print(`STEP 3 role SKIPPED, only removed pages are granted: ${role.name}`);
    return;
  }
  print(`STEP 3 role to update: ${role.name}`);
  if (APPLY) db.roles.updateOne({ _id: role._id }, { $set: { access } });
});

// STEP 4: remove the checkout template.
print(`STEP 4 template rows to remove: ${db.merchant_templates.countDocuments({ id: TEMPLATE_ID })}`);
db.merchants.find({ template: TEMPLATE_ID }, { mid: 1, name: 1 }).toArray()
  .forEach((m) => print(`STEP 4 merchant still uses ${TEMPLATE_ID}: ${m.mid} (${m.name})`));
if (APPLY) print(`STEP 4 deleted ${db.merchant_templates.deleteMany({ id: TEMPLATE_ID }).deletedCount}`);

// STEP 5: remove the report types.
const reportTypes = { reportType: { $in: REPORT_TYPES } };
db.reportserverconfigs.find(reportTypes).toArray().forEach((r) => print(`STEP 5 remove report type: ${r.reportType}`));
if (APPLY) print(`STEP 5 deleted ${db.reportserverconfigs.deleteMany(reportTypes).deletedCount}`);

if (skippedRoles.length) print(`Roles to reassign by hand: ${skippedRoles.join(", ")}`);
print(APPLY ? "Done. Users see the new menu after their next sign-in or page reload." : "Nothing changed (APPLY = false).");
