// server/models/merchant_route_registry.js
const mongoose = require('mongoose');
const { adminLogsPlugin } = require('../middleware/audit');

const merchantRouteRegistrySchema = new mongoose.Schema({
  routeId: { type: String, required: true, unique: true, maxlength: 100, trim: true },
  title: { type: String, required: true, maxlength: 150, trim: true },
  page: {
    type: String, required: true, maxlength: 200, trim: true,
    validate: {
      validator: function(v) { return typeof v === 'string' && v.startsWith('/') && v.length > 0; },
      message: 'page must be a non-empty string starting with /'
    }
  },
  order: { type: Number, required: true, min: 0, max: 9999, default: 0 },
  status: { type: Boolean, default: true },
  parentRouteId: { type: String, default: null, maxlength: 100 },
  availablePermissions: {
    type: [{ type: String, maxlength: 50 }], default: ['view'],
    validate: { validator: function(arr) { return arr.length <= 20; }, message: 'max 20 entries' }
  }
}, { timestamps: true });

merchantRouteRegistrySchema.index({ order: 1 });
merchantRouteRegistrySchema.plugin(adminLogsPlugin);

module.exports = mongoose.model('merchant_route_registry', merchantRouteRegistrySchema);
