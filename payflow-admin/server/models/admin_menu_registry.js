// server/models/admin_menu_registry.js
const mongoose = require('mongoose');
const { adminLogsPlugin } = require('../middleware/audit');

const adminMenuRegistrySchema = new mongoose.Schema({
  menuId: { type: String, required: true, unique: true, maxlength: 100, trim: true },
  label: { type: String, required: true, maxlength: 150, trim: true },
  route: {
    type: String, required: false, default: '', maxlength: 200, trim: true,
    validate: {
      validator: function(v) { return v === '' || (typeof v === 'string' && v.startsWith('/')); },
      message: 'route must be empty string or begin with /'
    }
  },
  icon: { type: String, maxlength: 300, trim: true, default: '' },
  parentMenuId: { type: String, default: null, maxlength: 100 },
  order: { type: Number, required: true, min: 0, max: 9999, default: 0 },
  availablePermissions: {
    type: [{ type: String, maxlength: 50 }], default: ['View'],
    validate: { validator: function(arr) { return arr.length <= 20; }, message: 'max 20 entries' }
  },
  status: { type: Boolean, default: true }
}, { timestamps: true });

adminMenuRegistrySchema.index({ parentMenuId: 1, order: 1 });
adminMenuRegistrySchema.plugin(adminLogsPlugin);

module.exports = mongoose.model('admin_menu_registry', adminMenuRegistrySchema);
