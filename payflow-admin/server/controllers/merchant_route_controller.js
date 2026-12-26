// server/controllers/merchant_route_controller.js
'use strict';

const MerchantRouteRegistry = require('../models/merchant_route_registry');
const MerchantRole = require('../models/merchant_role');
const routeRegistryCache = require('../middleware/routeRegistryCache');
const { logChange } = require('../utils/auditWrite');

/**
 * Grants full access to the ADMIN merchant role for a newly created routeId.
 * Called automatically after every successful route create.
 */
async function grantAdminPermissions(routeId) {
  try {
    const adminRole = await MerchantRole.findOne({ name: 'ADMIN' });
    if (!adminRole) {
      console.error('[grantAdminPermissions] ADMIN merchant role not found — cannot add permissions for routeId:', routeId);
      return;
    }
    const alreadyExists = adminRole.permissions.some(function(p) { return p.routeId === routeId; });
    if (!alreadyExists) {
      adminRole.permissions.push({ routeId: routeId, access: { view: true, create: true, update: true, delete: true } });
      await adminRole.save();
    }
  } catch (err) {
    console.error('[grantAdminPermissions] Error:', err.message);
  }
}

// GET /api/merchant-routes/list
module.exports.list = async function(req, res) {
  try {
    const page     = Math.max(1, parseInt(req.query.page) || 1);
    const pagesize = Math.min(100, Math.max(1, parseInt(req.query.pagesize) || 20));
    const skip     = (page - 1) * pagesize;

    const query = {};
    if (req.query.status !== undefined && req.query.status !== '') {
      query.status = req.query.status === 'true' || req.query.status === true;
    }
    if (req.query.search) {
      const regex = new RegExp(req.query.search, 'i');
      query.$or = [{ title: regex }, { page: regex }];
    }

    const [items, totalItems] = await Promise.all([
      MerchantRouteRegistry.find(query).sort({ order: 1 }).skip(skip).limit(pagesize).lean(),
      MerchantRouteRegistry.countDocuments(query)
    ]);

    return res.status(200).json({
      status: true,
      data: { items: items, pagination: { totalItems: totalItems, page: page, pagesize: pagesize } }
    });
  } catch (err) {
    console.error('[merchant_route_controller.list]', err);
    return res.status(500).json({ status: false, message: 'Internal server error' });
  }
};

// POST /api/merchant-routes/create
module.exports.create = async function(req, res) {
  try {
    const { routeId, title, page, order, availablePermissions, parentRouteId, status } = req.body;

    if (!routeId || !title || !page || order === undefined || order === null || !availablePermissions) {
      return res.status(400).json({ status: false, message: 'routeId, title, page, order, and availablePermissions are required' });
    }

    const existing = await MerchantRouteRegistry.findOne({ routeId: routeId });
    if (existing) {
      return res.status(400).json({ status: false, message: 'routeId already exists' });
    }

    const doc = new MerchantRouteRegistry({
      routeId: routeId, title: title, page: page, order: order,
      availablePermissions: availablePermissions, parentRouteId: parentRouteId || null,
      status: status !== undefined ? status : true
    });
    const saved = await doc.save();

    logChange({ req, action: 'Add', fallbackName: 'merchant_route_registry', before: {}, after: saved });

    await grantAdminPermissions(routeId);
    routeRegistryCache.invalidate();
    return res.status(201).json({ status: true, data: saved });
  } catch (err) {
    if (err.code === 11000) return res.status(400).json({ status: false, message: 'routeId already exists' });
    if (err.name === 'ValidationError') return res.status(400).json({ status: false, message: err.message });
    console.error('[merchant_route_controller.create]', err);
    return res.status(500).json({ status: false, message: 'Internal server error' });
  }
};

// PATCH /api/merchant-routes/:id
module.exports.update = async function(req, res) {
  try {
    const doc = await MerchantRouteRegistry.findById(req.params.id);
    if (!doc) return res.status(404).json({ status: false, message: 'Route not found' });

    const before = doc.toObject();
    const updatableFields = ['title', 'page', 'order', 'status', 'parentRouteId', 'availablePermissions'];
    updatableFields.forEach(function(field) { if (req.body[field] !== undefined) doc[field] = req.body[field]; });

    const updated = await doc.save();

    logChange({ req, action: 'Update', fallbackName: 'merchant_route_registry', before, after: updated });

    routeRegistryCache.invalidate();
    return res.status(200).json({ status: true, data: updated });
  } catch (err) {
    if (err.name === 'ValidationError') return res.status(400).json({ status: false, message: err.message });
    console.error('[merchant_route_controller.update]', err);
    return res.status(500).json({ status: false, message: 'Internal server error' });
  }
};
