// server/controllers/merchant_role_controller.js
'use strict';

const MerchantRole  = require('../models/merchant_role');
const MerchantLogin = require('../models/merchant_login');
const MstUser       = require('../models/user_management');
const { logChange } = require('../utils/auditWrite');

// GET /api/merchant-roles/list
module.exports.list = async function(req, res) {
  try {
    const page     = Math.max(1, parseInt(req.query.page) || 1);
    const pagesize = Math.min(100, Math.max(1, parseInt(req.query.pagesize) || 20));
    const skip     = (page - 1) * pagesize;

    const [items, totalItems] = await Promise.all([
      MerchantRole.find({}).sort({ createdAt: -1 }).skip(skip).limit(pagesize).lean(),
      MerchantRole.countDocuments({})
    ]);

    return res.status(200).json({ status: true, data: { items: items, pagination: { totalItems: totalItems, page: page, pagesize: pagesize } } });
  } catch (err) {
    console.error('[merchant_role_controller.list]', err);
    return res.status(500).json({ status: false, message: 'Internal server error' });
  }
};

// POST /api/merchant-roles/create
module.exports.create = async function(req, res) {
  try {
    const { name, desc, status, permissions } = req.body;
    if (!name || !name.trim()) return res.status(400).json({ status: false, message: 'name is required' });

    const existing = await MerchantRole.findOne({ name: name.trim() });
    if (existing) return res.status(400).json({ status: false, message: 'Role name already exists' });

    const doc = new MerchantRole({ name: name.trim(), desc: desc || '', status: status !== undefined ? status : true, permissions: permissions || [] });
    const saved = await doc.save();

    logChange({ req, action: 'Add', fallbackName: 'merchant_role', before: {}, after: saved });

    return res.status(201).json({ status: true, data: saved });
  } catch (err) {
    if (err.code === 11000) return res.status(400).json({ status: false, message: 'Role name already exists' });
    if (err.name === 'ValidationError') return res.status(400).json({ status: false, message: err.message });
    console.error('[merchant_role_controller.create]', err);
    return res.status(500).json({ status: false, message: 'Internal server error' });
  }
};

// PATCH /api/merchant-roles/:id
module.exports.update = async function(req, res) {
  try {
    const doc = await MerchantRole.findById(req.params.id);
    if (!doc) return res.status(404).json({ status: false, message: 'Role not found' });

    const before = doc.toObject();
    const updatableFields = ['name', 'desc', 'status', 'permissions'];
    updatableFields.forEach(function(field) { if (req.body[field] !== undefined) doc[field] = req.body[field]; });
    const updated = await doc.save();

    logChange({ req, action: 'Update', fallbackName: 'merchant_role', before, after: updated });

    return res.status(200).json({ status: true, data: updated });
  } catch (err) {
    if (err.code === 11000) return res.status(400).json({ status: false, message: 'Role name already exists' });
    if (err.name === 'ValidationError') return res.status(400).json({ status: false, message: err.message });
    console.error('[merchant_role_controller.update]', err);
    return res.status(500).json({ status: false, message: 'Internal server error' });
  }
};

// DELETE /api/merchant-roles/:id
module.exports.remove = async function(req, res) {
  try {
    const doc = await MerchantRole.findById(req.params.id);
    if (!doc) return res.status(404).json({ status: false, message: 'Role not found' });

    const [mlCount, umCount] = await Promise.all([
      MerchantLogin.countDocuments({ merchant_role_id: doc._id }),
      MstUser.countDocuments({ merchant_role_id: doc._id })
    ]);
    const totalCount = mlCount + umCount;

    if (totalCount > 0) return res.status(409).json({ status: false, message: 'Role is in use and cannot be deleted', count: totalCount });

    const before = doc.toObject();
    await MerchantRole.findByIdAndDelete(req.params.id);

    logChange({ req, action: 'Delete', fallbackName: 'merchant_role', before, after: {} });

    return res.status(200).json({ status: true, message: 'Role deleted successfully' });
  } catch (err) {
    console.error('[merchant_role_controller.remove]', err);
    return res.status(500).json({ status: false, message: 'Internal server error' });
  }
};

// GET /api/merchant-roles/:id/in-use
module.exports.checkInUse = async function(req, res) {
  try {
    const doc = await MerchantRole.findById(req.params.id, { _id: 1 });
    if (!doc) return res.status(404).json({ status: false, message: 'Role not found' });

    const [mlCount, umCount] = await Promise.all([
      MerchantLogin.countDocuments({ merchant_role_id: doc._id }),
      MstUser.countDocuments({ merchant_role_id: doc._id })
    ]);

    return res.status(200).json({ status: true, count: mlCount + umCount });
  } catch (err) {
    console.error('[merchant_role_controller.checkInUse]', err);
    return res.status(500).json({ status: false, message: 'Internal server error' });
  }
};
