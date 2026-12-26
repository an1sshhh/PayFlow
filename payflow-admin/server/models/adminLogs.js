const mongoose = require("mongoose");
const { adminLogsPlugin } = require("../middleware/audit");

const adminLogsSchema = new mongoose.Schema(
  {
    ip: mongoose.Schema.Types.Mixed,
    module_id: {
      type: mongoose.Schema.Types.ObjectId,
    },
    module_name: String,
    module_label: String,
    // Merchant this activity relates to (when applicable) — lets the Activity
    // Logs page show "which merchant" a change was made for and filter by it.
    // Auto-populated by the adminLogsPlugin (see middleware/audit.js) when the
    // audited document is a merchant, or carries a merchant_id reference.
    merchant_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "merchant",
    },
    merchant_name: {
      type: String,
      default: "",
    },
    action: {
      type: String,
      enum: [
        "Add",
        "Create",
        "Update",
        "Delete",
        "Restore",
        "Activate",
        "Deactivate",
        "Approve",
        "Reject",
        "Role Assignment",
        "Password Reset",
        "Login",
        "Logout",
        "Timeout",
        "Provider",
        "System",
        "Failed_Login",
        // Read/access (page navigation) and data-export/download actions,
        // captured by the central activityAudit middleware + page-view beacon.
        "View",
        "Export",
      ],
    },
    action_description: {
      type: String,
      default: "",
    },
    user_role: {
      type: String,
      default: "",
    },
    user_agent: {
      type: String,
      default: "",
    },
    status: {
      type: String,
      enum: ["Success", "Failure"],
      default: "Success",
    },
    changed_fields: {
      type: [String],
      default: [],
    },
    old_data: {
      type: mongoose.Schema.Types.Mixed,
      default: "",
    },
    new_data: {
      type: mongoose.Schema.Types.Mixed,
      default: "",
    },
    created_by: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "mst_user",
    },

    created_by_name: {
      type: String,
    },
    is_session: {
      type: Boolean,
      default: false,
    },
    isdeleted: {
      type: Boolean,
      default: false,
    },
    is_error: {
      type: Boolean,
      default: false,
    },
    platform: {
      type: String,
      enum: ["Merchant Panel", "Admin Panel", "", null],
      default: "Admin Panel",
    },
  },
  { timestamps: true, versionKey: false }
);

// Indexes matching the /base/filter query + sort patterns for this append-only,
// continuously-growing audit collection. Without these, every activity-log list
// query is a collection scan that degrades as the log grows.
adminLogsSchema.index({ createdAt: -1 });
adminLogsSchema.index({ created_by: 1, createdAt: -1 });
adminLogsSchema.index({ module_name: 1, createdAt: -1 });
adminLogsSchema.index({ action: 1 });
// High-volume "View"/"Export" capture makes label- and status-filtered list
// queries common; index them so those filters stay index-backed as the log grows.
adminLogsSchema.index({ module_label: 1, createdAt: -1 });
adminLogsSchema.index({ status: 1, createdAt: -1 });
// Backs the Activity Logs "Merchant" filter (find every log entry for a given merchant).
adminLogsSchema.index({ merchant_id: 1, createdAt: -1 });

// Provides the `.addLogs()` static that the middleware, page-view beacon,
// auth.js and users.js all call as AdminLogs.addLogs(...). Without this the
// static is undefined and those writes throw (and were being swallowed).
adminLogsSchema.plugin(adminLogsPlugin);

const AdminLogs = mongoose.model("adminlogs", adminLogsSchema);

module.exports = AdminLogs;