// server/models/merchant_role.js
const mongoose = require('mongoose');
const { adminLogsPlugin } = require('../middleware/audit');

const routePermissionSchema = new mongoose.Schema({
  routeId: { type: String, required: true, maxlength: 100 },
  access: {
    view:   { type: Boolean, default: false },
    create: { type: Boolean, default: false },
    update: { type: Boolean, default: false },
    delete: { type: Boolean, default: false }
  }
}, { _id: false });

const merchantRoleSchema = new mongoose.Schema({
  name: { type: String, required: true, unique: true, maxlength: 100, trim: true },
  desc: { type: String, maxlength: 500, default: '' },
  status: { type: Boolean, default: true },
  permissions: {
    type: [routePermissionSchema], default: [],
    validate: {
      validator: function(arr) {
        if (arr.length > 500) return false;
        const ids = arr.map(function(p) { return p.routeId; });
        return ids.length === new Set(ids).size;
      },
      message: 'permissions must have at most 500 entries with unique routeId values'
    }
  }
}, { timestamps: true });

merchantRoleSchema.plugin(adminLogsPlugin);

module.exports = mongoose.model('merchant_role', merchantRoleSchema);
