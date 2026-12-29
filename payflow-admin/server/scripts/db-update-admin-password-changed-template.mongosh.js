// =============================================================================
// DB update: ADMIN_PASSWORD_CHANGED email template
//
// Jira: VP-3807 (PR #515 — server/services/passwordAlerts.js)
//
// PR #515 sends ADMIN_PASSWORD_CHANGED after an admin user's password is
// changed (profile page) or reset (forgot-password link). Without this row in
// email_templates the email service answers "TEMPLATE IS NOT AVAILABLE" and the
// alert is silently skipped. Run once per environment, before or with the
// deploy of PR #515.
//
// Run with mongosh (NOT node):
//   1. Dry run: shows what would change, writes nothing:
//        DRY_RUN=1 mongosh "<uri>/<db_name>" server/scripts/db-update-admin-password-changed-template.mongosh.js
//   2. Apply (inserts the template only if it is missing):
//        mongosh "<uri>/<db_name>" server/scripts/db-update-admin-password-changed-template.mongosh.js
//   3. Optional: overwrite an existing template (e.g. after editing this file).
//      The current row is first copied to email_templates_backup:
//        FORCE=1 mongosh "<uri>/<db_name>" server/scripts/db-update-admin-password-changed-template.mongosh.js
//
// Safe to re-run. Without FORCE an existing template (possibly edited later in
// the admin panel) is never overwritten.
//
// Placeholders (filled by passwordAlerts.js / the email service):
//   {{firstName}} {{email}} {{changedAt}} {{method}} {{device}} {{browser}}
//   {{os}} {{ipAddress}} {{resetLink}} {{APPLICATION_NAME}} {{LOGO}}
// =============================================================================

const flag = (name) => ["1", "true", "yes"].includes(String(process.env[name] || "").toLowerCase());
const dryRun = flag("DRY_RUN");
const force = flag("FORCE");

const row = (label, value) =>
  `<tr><td width="130" style="color:#6B5A72;">${label}</td><td>${value}</td></tr>`;

const TEMPLATE = {
  tmp_code: "ADMIN_PASSWORD_CHANGED",
  tmp_desc: "Sent to an admin user after their password is changed from the profile page or reset with an emailed link",
  subject: "{{APPLICATION_NAME}}: your password was changed",
  tmp_template: `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"></head><body bgcolor="#FFFFFF" style="margin:0;padding:0;background:#FFFFFF;font-family:Arial,sans-serif;color:#25122C;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#FFFFFF" style="background:#FFFFFF;">
<tr><td align="center" style="padding:24px 16px;">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" bgcolor="#FFFFFF" style="max-width:560px;width:100%;background:#FFFFFF;border:1px solid #EDE6EF;border-radius:12px;">
<tr><td style="padding:20px 24px;border-bottom:1px solid #EDE6EF;"><img src="{{LOGO}}" alt="{{APPLICATION_NAME}}" height="32"></td></tr>
<tr><td style="padding:24px;">
<h2 style="margin:0 0 16px;font-size:22px;color:#25122C;">Your password was changed</h2>
<p style="margin:0 0 16px;font-size:14px;line-height:1.5;">Hi {{firstName}},</p>
<p style="margin:0 0 16px;font-size:14px;line-height:1.5;">The password for your {{APPLICATION_NAME}} account was changed. Other signed-in sessions have been signed out.</p>
<table role="presentation" width="100%" cellpadding="8" cellspacing="0" bgcolor="#FBF7FC" style="font-size:14px;color:#25122C;background:#FBF7FC;border-radius:8px;margin:0 0 16px;">
${[
  row("Account", "{{email}}"),
  row("Time", "{{changedAt}}"),
  row("Method", "{{method}}"),
  row("Device", "{{device}}"),
  row("Browser", "{{browser}}"),
  row("Operating system", "{{os}}"),
  row("IP address", "{{ipAddress}}"),
].join("\n")}
</table>
<p style="margin:0 0 16px;font-size:14px;line-height:1.5;">If you made this change, no action is needed.</p>
<p style="margin:0 0 20px;font-size:14px;line-height:1.5;font-weight:bold;">If you didn't, reset your password now and contact your administrator.</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 20px;"><tr>
<td bgcolor="#59176B" style="background:#59176B;border-radius:9px;"><a href="{{resetLink}}" style="display:inline-block;padding:12px 24px;color:#FFFFFF;font-size:14px;font-weight:bold;text-decoration:none;">Reset password</a></td>
</tr></table>
<p style="margin:0;font-size:14px;line-height:1.5;">{{APPLICATION_NAME}} Security</p>
</td></tr>
</table>
<p style="margin:12px 0 0;font-size:12px;color:#6B5A72;">This is an automated message. Please do not reply to this email.</p>
</td></tr>
</table>
</body></html>`,
};

const col = db.email_templates;
const existing = col.findOne({ tmp_code: TEMPLATE.tmp_code });
const identical = !!existing
  && existing.tmp_template === TEMPLATE.tmp_template
  && existing.subject === TEMPLATE.subject;

print(`Database: ${db.getName()}`);
print(`${TEMPLATE.tmp_code}: ${existing
  ? `present (updated ${existing.updatedAt ? existing.updatedAt.toISOString() : "unknown"})${identical ? ", identical to this script" : ", differs from this script"}`
  : "missing"}`);

let action = "none";
if (!existing) action = "insert";
else if (!identical && force) action = "overwrite";

if (action === "none") {
  print(existing && !identical
    ? "Leaving the existing template unchanged (it may have been edited in the admin panel). Use FORCE=1 to overwrite."
    : "Nothing to do.");
  quit(0);
}
if (dryRun) {
  print(`DRY RUN: would ${action.toUpperCase()} the template. Nothing written.`);
  quit(0);
}

const now = new Date();
if (action === "insert") {
  col.updateOne(
    { tmp_code: TEMPLATE.tmp_code },
    { $setOnInsert: { ...TEMPLATE, createdAt: now, updatedAt: now } },
    { upsert: true }
  );
} else {
  const { _id, ...copy } = existing;
  const backupId = db.email_templates_backup.insertOne({ ...copy, backupOf: _id, backedUpAt: now }).insertedId;
  print(`Backup: email_templates_backup ${backupId}`);
  col.updateOne(
    { _id: existing._id },
    { $set: { tmp_desc: TEMPLATE.tmp_desc, subject: TEMPLATE.subject, tmp_template: TEMPLATE.tmp_template, updatedAt: now } }
  );
}

const after = col.findOne({ tmp_code: TEMPLATE.tmp_code });
if (!after || after.tmp_template !== TEMPLATE.tmp_template || after.subject !== TEMPLATE.subject) {
  print("ERROR: verification failed, stored template does not match.");
  quit(1);
}
print(`Done: ${action === "insert" ? "inserted" : "overwrote"} ${TEMPLATE.tmp_code} (verified).`);
