// =============================================================================
// DB update: sign-in alert emails + known devices
// Branch: feature/VP-login-domain-device-alerts
//
// Jira: VP-3653 (PR #469)
//
// Run with mongosh (NOT node):
//   mongosh "<uri>/<db_name>" server/scripts/db-update-login-alerts.mongosh.js
// Safe to re-run. Templates are inserted only if missing ($setOnInsert), so
// edits made later through the admin panel are never overwritten.
//
// ORDER (same release as VP-3652):
//   1. server/scripts/prod-db-update-2026-10-31.mongosh.js  (VP-3652, PR #468)
//   2. this script                                          (VP-3653, PR #469)
//   Both before deploying develop. Review STEP 4's list before go-live.
//
// DB changes in this release:
//   - email_templates: LOGIN_INITIATED, NEW_DEVICE_LOGIN (new rows)
//   - known_devices: new collection + unique index {email, deviceKey}
//   - login_attempts: success:true rows are no longer used (optional cleanup)
//   - no schema change to mst_users (existing `status` is now enforced)

// Set to true to delete the unused login_attempts success:true rows (STEP 5).
const RUN_CLEANUP = false;
//
// Templates used by server/services/loginAlerts.js (placeholders filled by the
// email service): {{firstName}} {{email}} {{loginTime}} {{browser}} {{os}}
// {{device}} {{ipAddress}} {{APPLICATION_NAME}} {{LOGO}}
// =============================================================================

const wrap = (heading, intro, footer) => `<!DOCTYPE html>
<html><body style="margin:0;padding:0;background:#FFFFFF;font-family:Arial,sans-serif;color:#0D1B2A;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FFFFFF;">
<tr><td align="center" style="padding:24px 16px;">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;border:1px solid #D6E2F3;">
<tr><td style="padding:20px 24px;border-bottom:3px solid #1A5FBE;"><img src="{{LOGO}}" alt="{{APPLICATION_NAME}}" height="32"></td></tr>
<tr><td style="padding:24px;">
<h2 style="margin:0 0 16px;font-size:20px;color:#1A5FBE;">${heading}</h2>
<p style="margin:0 0 16px;font-size:14px;line-height:1.5;">Hi {{firstName}},</p>
<p style="margin:0 0 16px;font-size:14px;line-height:1.5;">${intro}</p>
<table role="presentation" cellpadding="6" cellspacing="0" style="font-size:14px;margin:0 0 16px;">
<tr><td style="color:#1A5FBE;font-weight:bold;">Account</td><td>{{email}}</td></tr>
<tr><td style="color:#1A5FBE;font-weight:bold;">Time</td><td>{{loginTime}}</td></tr>
<tr><td style="color:#1A5FBE;font-weight:bold;">Device</td><td>{{device}}</td></tr>
<tr><td style="color:#1A5FBE;font-weight:bold;">Browser</td><td>{{browser}}</td></tr>
<tr><td style="color:#1A5FBE;font-weight:bold;">Operating system</td><td>{{os}}</td></tr>
<tr><td style="color:#1A5FBE;font-weight:bold;">IP address</td><td>{{ipAddress}}</td></tr>
</table>
<p style="margin:0 0 16px;font-size:14px;line-height:1.5;">${footer}</p>
<p style="margin:0;font-size:14px;line-height:1.5;">{{APPLICATION_NAME}} Security</p>
</td></tr>
</table>
</td></tr>
</table>
</body></html>`;

const templates = [
  {
    tmp_code: "LOGIN_INITIATED",
    tmp_desc: "Sign-in started (password accepted) on a known device",
    subject: "{{APPLICATION_NAME}}: sign-in started on your account",
    tmp_template: wrap(
      "Sign-in started",
      "A sign-in to your {{APPLICATION_NAME}} account has started. The correct password was entered and a one-time code was sent to this email address.",
      "If this was you, no action is needed. If it wasn't, do not share the one-time code, change your password now and contact your administrator."
    )
  },
  {
    tmp_code: "NEW_DEVICE_LOGIN",
    tmp_desc: "Sign-in started from a device not used before",
    subject: "{{APPLICATION_NAME}}: new device trying to sign in",
    tmp_template: wrap(
      "New device trying to sign in",
      "Someone is signing in to your {{APPLICATION_NAME}} account from a device or browser that hasn't been used with your account before. The correct password was entered and a one-time code was sent to this email address.",
      "If this was you, complete the sign-in and this device will be remembered. If it wasn't, do not share the one-time code, change your password immediately and contact your administrator."
    )
  }
];

templates.forEach(t => {
  const r = db.email_templates.updateOne(
    { tmp_code: t.tmp_code },
    { $setOnInsert: { ...t, createdAt: new Date(), updatedAt: new Date() } },
    { upsert: true }
  );
  print(`${t.tmp_code}: ${r.upsertedCount ? "inserted" : "already present (left unchanged)"}`);
});

// known_devices: one record per (user, device); created by Mongoose too when autoIndex is on.
db.known_devices.createIndex({ email: 1, deviceKey: 1 }, { unique: true, name: "email_1_deviceKey_1" });
print("known_devices indexes:");
printjson(db.known_devices.getIndexes().map(i => i.name));

// Pre-check for the email-domain restriction (ALLOWED_LOGIN_DOMAINS, default
// payflow.local,payflow.test): these admin users will no longer be able to sign in.
const blocked = db.mst_users.find(
  { email: { $not: /@(payflow\.local|payflow\.test)$/i } },
  { email: 1, status: 1 }
).toArray();
print(`Admin users outside @payflow.local / @payflow.test (will be blocked): ${blocked.length}`);
blocked.forEach(u => print(`  ${u.email}`));

// ----- STEP 4b: CHECK ONLY — suspended users ---------------------------------
// Suspended status (status:false) is now enforced at sign-in. Confirm these are
// meant to be blocked; users with no status field are treated as active.
const suspended = db.mst_users.find({ status: false }, { email: 1 }).toArray();
print(`Suspended admin users (status:false, will be blocked at sign-in): ${suspended.length}`);
suspended.forEach(u => print(`  ${u.email}`));

// ----- STEP 5: OPTIONAL — remove unused login_attempts success rows ---------
// The old new-device check (user-agent of the last successful login) was
// replaced by known_devices. Failed-attempt rows (success:false) are still
// used for lockout and are NOT touched.
print(`Unused login_attempts success:true rows: ${db.login_attempts.countDocuments({ success: true })}`);
if (RUN_CLEANUP) {
  printjson(db.login_attempts.deleteMany({ success: true }));
} else {
  print("STEP 5 skipped (RUN_CLEANUP = false).");
}

// ROLLBACK (only if the release is reverted):
// db.email_templates.deleteMany({ tmp_code: { $in: ["LOGIN_INITIATED", "NEW_DEVICE_LOGIN"] } })
// db.known_devices.drop()
// STEP 5 cannot be undone, but the old code only used those rows to compare the
// last browser; it recreates them on the next sign-in.
