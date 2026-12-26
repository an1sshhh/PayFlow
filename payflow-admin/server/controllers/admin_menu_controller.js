// server/controllers/admin_menu_controller.js
'use strict';

const AdminMenuRegistry = require('../models/admin_menu_registry');
const adminMenuCache    = require('../middleware/adminMenuCache');
const { logChange }     = require('../utils/auditWrite');

// GET /api/admin-menu/list
module.exports.list = async function(req, res) {
  try {
    const page     = Math.max(1, parseInt(req.query.page) || 1);
    const pagesize = Math.min(100, Math.max(1, parseInt(req.query.pagesize) || 20));
    const skip     = (page - 1) * pagesize;

    const filter = {};
    if (req.query.status !== undefined && req.query.status !== '') {
      filter.status = req.query.status === 'true' || req.query.status === true;
    }
    if (req.query.search) {
      const re = new RegExp(req.query.search, 'i');
      filter.$or = [{ label: re }, { route: re }];
    }

    const [items, totalItems] = await Promise.all([
      AdminMenuRegistry.find(filter).sort({ parentMenuId: 1, order: 1 }).skip(skip).limit(pagesize).lean(),
      AdminMenuRegistry.countDocuments(filter)
    ]);

    const totalPages = Math.ceil(totalItems / pagesize);

    return res.status(200).json({
      status: true,
      data: { items: items, pagination: { page: page, pageSize: pagesize, totalItems: totalItems, totalPages: totalPages } }
    });
  } catch (err) {
    console.error('[admin_menu_controller.list]', err);
    return res.status(500).json({ status: false, message: 'Internal server error' });
  }
};

// POST /api/admin-menu/create
module.exports.create = async function(req, res) {
  try {
    const { menuId, label, route, icon, parentMenuId, order, availablePermissions, status } = req.body;

    if (!menuId || !label || order === undefined || order === null || !availablePermissions) {
      return res.status(400).json({ status: false, message: 'menuId, label, order, and availablePermissions are required' });
    }

    const existing = await AdminMenuRegistry.findOne({ menuId });
    if (existing) return res.status(400).json({ status: false, message: 'Menu ID already exists' });

    const doc = new AdminMenuRegistry({
      menuId: menuId, label: label, route: route || '', icon: icon || '',
      parentMenuId: parentMenuId || null, order: order,
      availablePermissions: availablePermissions, status: status !== undefined ? status : true
    });
    await doc.save();

    logChange({ req, action: 'Add', fallbackName: 'admin_menu_registry', before: {}, after: doc });

    adminMenuCache.invalidate();
    return res.status(200).json({ status: true, message: 'Menu entry created successfully', data: doc });
  } catch (err) {
    if (err.code === 11000) return res.status(400).json({ status: false, message: 'Menu ID already exists' });
    if (err.name === 'ValidationError') return res.status(400).json({ status: false, message: err.message });
    console.error('[admin_menu_controller.create]', err);
    return res.status(500).json({ status: false, message: 'Internal server error' });
  }
};

// PATCH /api/admin-menu/:id
module.exports.update = async function(req, res) {
  try {
    const before = await AdminMenuRegistry.findById(req.params.id).lean();
    const doc = await AdminMenuRegistry.findByIdAndUpdate(req.params.id, { $set: req.body }, { new: true, runValidators: true });
    if (!doc) return res.status(404).json({ status: false, message: 'Menu entry not found' });

    logChange({ req, action: 'Update', fallbackName: 'admin_menu_registry', before: before || {}, after: doc });

    adminMenuCache.invalidate();
    return res.status(200).json({ status: true, message: 'Menu entry updated successfully', data: doc });
  } catch (err) {
    if (err.name === 'ValidationError') return res.status(400).json({ status: false, message: err.message });
    console.error('[admin_menu_controller.update]', err);
    return res.status(500).json({ status: false, message: 'Internal server error' });
  }
};
