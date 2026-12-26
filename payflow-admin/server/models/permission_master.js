const mongoose = require("mongoose");
const { adminLogsPlugin } = require('../middleware/audit');

/**
 * permission_master
 * ------------------
 * Single master table for routing pages / permissions consumed by BOTH:
 *  - Role Management -> Add Role -> Permission   (panel = "admin")
 *  - Merchant User Mgmt -> Add New -> Access     (panel = "merchant")
 *
 * Each row is one node of a 2-level menu tree:
 *  - Top-level group / parent : parentId = null
 *  - Leaf / submenu page      : parentId = <parent pageId>
 *
 * The two auth endpoints reconstruct their original JSON shapes from these rows
 * (see controllers/users.js -> getRolesList / getMerchantAccessList).
 */
const permissionMasterSchema = new mongoose.Schema({
    // Which UI consumes this node
    panel: { type: String, enum: ["admin", "merchant"], required: true },

    // Stable key for the node (unique within a panel). Used as the `id` for the
    // merchant access list and as a parent reference for child rows.
    pageId: { type: String, required: true },

    // null => top-level group/parent. Otherwise the parent row's pageId.
    parentId: { type: String, default: null },

    // Display title (child.label for admin, title for merchant)
    label: { type: String, required: true },

    // Route / page path. Empty for pure group/parent nodes.
    route: { type: String, default: "" },

    // Optional icon for parent groups (acccess.js parent icon / merchant icon)
    icon: { type: String, default: "" },

    // Optional per-leaf svg (admin role list carries svg)
    svg: { type: String, default: "" },

    // Action permissions for the admin/role flow, e.g. ["View","Edit","Approve"].
    // Not used by the merchant flow.
    access: { type: [String], default: [] },

    // Display ordering within a panel / parent
    order: { type: Number, default: 0 },

    status: { type: Boolean, default: true }
}, { timestamps: true });

// One pageId per panel
permissionMasterSchema.index({ panel: 1, pageId: 1 }, { unique: true });

// Efficient sort for sidebar/role queries: order ascending, then label alphabetically
permissionMasterSchema.index({ panel: 1, status: 1, order: 1, label: 1 });

permissionMasterSchema.plugin(adminLogsPlugin);

module.exports = mongoose.model("permission_master", permissionMasterSchema);
