const AdminLogs = require("../models/adminLogs");
const mongoose = require("mongoose");

/**
 * Page-view beacon. The admin SPA calls this once per route navigation so the
 * audit trail records who viewed which page — instead of logging every
 * underlying GET/list request a page fires (which would be noisy and redundant).
 *
 * Fire-and-forget: we acknowledge immediately and never let a write failure
 * affect the client. Request body is decrypted by reqDecrypt before we get here.
 */
exports.logPageView = async (req, res) => {
  // Page-view ("View") audit logging is DISABLED. The endpoint is kept so the
  // frontend contract doesn't break, but it no longer writes a View entry.
  // To re-enable, restore the AdminLogs.addLogs({ action: "View", ... }) call
  // here and the this.activityLog.logPageView(...) call in app.component.ts.
  return res.status(200).json({ status: true });
};

/**
 * Export-activity beacon. Client-side exports (CSV generated in the browser
 * via Blob download) never hit an export endpoint, so the central activityAudit
 * middleware cannot capture them. The admin SPA calls this once per export so
 * the audit trail records who exported what, from which page (the
 * x-activity-page header is stamped by the frontend AuthInterceptor).
 *
 * Fire-and-forget: we acknowledge immediately and never let a write failure
 * affect the client. Request body is decrypted by reqDecrypt before we get here.
 */
exports.logExport = async (req, res) => {
  try {
    const body = req.body || {};
    const label = body.module_name || body.module_label || "Export";

    const entry = {
      req,
      action: "Export",
      module_name: label,
      module_label: label,
      // Cap client-controlled strings so a buggy/malicious client can't store
      // oversized audit documents (the central middleware does the same).
      action_description: String(body.action_description || `Exported ${label}`).slice(0, 200),
      new_data: {
        module: String(label).slice(0, 120),
        merchant_id: String(body.merchant_id || "").slice(0, 64),
        merchant_name: String(body.merchant_name || "").slice(0, 120),
        record_count: Number(body.record_count) || 0,
        file_name: String(body.file_name || "").slice(0, 200),
      },
      created_by_name:
        req.user?.first_name || req.user?.name || req.user?.email || "",
      user_role: req.user?.role || "",
      status: "Success",
      platform: "Admin Panel",
    };

    if (req.user?.id) entry.created_by = req.user.id;
    if (body.module_id && mongoose.Types.ObjectId.isValid(body.module_id)) {
      entry.module_id = body.module_id;
    }

    await AdminLogs.addLogs(entry);
    return res.status(200).json({ status: true });
  } catch (err) {
    // Auditing must never surface errors to the export flow.
    console.error("Export activity log failed:", err.message);
    return res.status(200).json({ status: true });
  }
};
