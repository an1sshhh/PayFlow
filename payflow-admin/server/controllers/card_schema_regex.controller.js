const mongoose = require('mongoose');
const CardSchemaRegex = require('../models/card_schema_regex');
const { logChange } = require('../utils/auditWrite');

/**
 * Card Schema Regex Controller
 *
 * CRUD operations for the global card scheme regex registry.
 * Manages card network patterns (Visa, Mastercard, AMEX, etc.)
 */

/**
 * List card schema regex entries with pagination, filtering, and sorting.
 * POST /api/card-schema-regex/list
 */
module.exports.list = async function (req, res) {
  try {
    const page = Math.max(1, Number(req.body.page) || 1);
    const pagesize = Math.min(100, Math.max(1, Number(req.body.pagesize) || 10));
    const sortby = req.body.sortby || 'createdAt';
    const sortdirection = Number(req.body.sortdirection) === 1 ? 1 : -1;
    const filters = req.body.filters || {};

    // Build query filters
    const query = {};

    if (filters.name && filters.name.trim()) {
      query.name = new RegExp(filters.name.trim(), 'i');
    }
    if (filters.status && ['active', 'inactive'].includes(filters.status)) {
      query.status = filters.status;
    }

    const skip = (page - 1) * pagesize;

    const [items, totalItems] = await Promise.all([
      CardSchemaRegex.find(query)
        .sort({ [sortby]: sortdirection, _id: sortdirection })
        .skip(skip)
        .limit(pagesize)
        .lean(),
      CardSchemaRegex.countDocuments(query),
    ]);

    const totalPages = Math.ceil(totalItems / pagesize);

    return res.success(
      items,
      'Card schema regex entries fetched successfully',
      res.createPagination(page, pagesize, totalItems)
    );
  } catch (error) {
    console.error('[CardSchemaRegex] List error:', error);
    return res.internalError('Failed to fetch card schema regex entries', {
      code: 500,
      type: 'DATABASE_ERROR',
      details: error.message,
    });
  }
};

/**
 * Get a single card schema regex by ID.
 * GET /api/card-schema-regex/:id
 */
module.exports.getById = async function (req, res) {
  try {
    const { id } = req.params;

    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
      return res.badRequest('Valid Card Schema Regex ID is required');
    }

    const item = await CardSchemaRegex.findById(id).lean();
    if (!item) {
      return res.notFound('Card schema regex not found');
    }

    return res.success(item, 'Card schema regex fetched successfully');
  } catch (error) {
    console.error('[CardSchemaRegex] GetById error:', error);
    return res.internalError('Failed to fetch card schema regex', {
      code: 500,
      type: 'DATABASE_ERROR',
      details: error.message,
    });
  }
};

/**
 * Create a new card schema regex entry.
 * POST /api/card-schema-regex/create
 */
module.exports.create = async function (req, res) {
  try {
    const { name, regex, status, description } = req.body;

    // Validate required fields
    if (!name || !name.trim()) {
      return res.badRequest('Name is required');
    }
    if (!regex || !regex.trim()) {
      return res.badRequest('Regex pattern is required');
    }

    // Validate regex is a valid pattern
    try {
      new RegExp(regex.trim());
    } catch (regexError) {
      return res.badRequest('Invalid regex pattern: ' + regexError.message);
    }

    // Check name uniqueness
    const existing = await CardSchemaRegex.findOne({
      name: { $regex: new RegExp(`^${name.trim()}$`, 'i') },
    }).lean();

    if (existing) {
      return res.badRequest('A card schema with this name already exists');
    }

    const newEntry = new CardSchemaRegex({
      name: name.trim(),
      regex: regex.trim(),
      status: status || 'active',
      description: description?.trim() || '',
      created_by: req.user?.id || null,
      created_by_name: req.user?.first_name || null,
    });

    const saved = await newEntry.save();

    logChange({ req, action: 'Create', fallbackName: 'cardSchemaRegex', before: {}, after: saved });

    return res.created(saved, 'Card schema regex created successfully');
  } catch (error) {
    console.error('[CardSchemaRegex] Create error:', error);

    // Handle duplicate key error
    if (error.code === 11000) {
      return res.badRequest('A card schema with this name already exists');
    }

    return res.internalError('Failed to create card schema regex', {
      code: 500,
      type: 'DATABASE_ERROR',
      details: error.message,
    });
  }
};

/**
 * Update an existing card schema regex entry.
 * PUT /api/card-schema-regex/:id
 */
module.exports.update = async function (req, res) {
  try {
    const { id } = req.params;
    const { name, regex, status, description } = req.body;

    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
      return res.badRequest('Valid Card Schema Regex ID is required');
    }

    // Build update data
    const updateData = {
      updated_by: req.user?.id || null,
      updated_by_name: req.user?.first_name || null,
    };

    if (name && name.trim()) {
      // Check name uniqueness (excluding current record)
      const existing = await CardSchemaRegex.findOne({
        name: { $regex: new RegExp(`^${name.trim()}$`, 'i') },
        _id: { $ne: id },
      }).lean();

      if (existing) {
        return res.badRequest('A card schema with this name already exists');
      }
      updateData.name = name.trim();
    }

    if (regex && regex.trim()) {
      // Validate regex is a valid pattern
      try {
        new RegExp(regex.trim());
      } catch (regexError) {
        return res.badRequest('Invalid regex pattern: ' + regexError.message);
      }
      updateData.regex = regex.trim();
    }

    if (status && ['active', 'inactive'].includes(status)) {
      updateData.status = status;
    }

    if (description !== undefined) {
      updateData.description = description?.trim() || '';
    }

    const oldDoc = await CardSchemaRegex.findById(id).lean();
    if (!oldDoc) {
      return res.notFound('Card schema regex not found');
    }

    const updated = await CardSchemaRegex.findByIdAndUpdate(id, updateData, { new: true }).lean();
    if (!updated) {
      return res.notFound('Card schema regex not found');
    }

    logChange({ req, action: 'Update', fallbackName: 'cardSchemaRegex', before: oldDoc, after: updated });

    return res.success(updated, 'Card schema regex updated successfully');
  } catch (error) {
    console.error('[CardSchemaRegex] Update error:', error);

    if (error.code === 11000) {
      return res.badRequest('A card schema with this name already exists');
    }

    return res.internalError('Failed to update card schema regex', {
      code: 500,
      type: 'DATABASE_ERROR',
      details: error.message,
    });
  }
};

/**
 * Soft delete a card schema regex entry (set status to 'inactive').
 * DELETE /api/card-schema-regex/:id
 */
module.exports.remove = async function (req, res) {
  try {
    const { id } = req.params;

    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
      return res.badRequest('Valid Card Schema Regex ID is required');
    }

    const oldDoc = await CardSchemaRegex.findById(id).lean();
    if (!oldDoc) {
      return res.notFound('Card schema regex not found');
    }

    const updated = await CardSchemaRegex.findByIdAndUpdate(
      id,
      {
        status: 'inactive',
        updated_by: req.user?.id || null,
        updated_by_name: req.user?.first_name || null,
      },
      { new: true }
    ).lean();
    if (!updated) {
      return res.notFound('Card schema regex not found');
    }

    logChange({ req, action: 'Delete', fallbackName: 'cardSchemaRegex', before: oldDoc, after: updated });

    return res.success(updated, 'Card schema regex deactivated successfully');
  } catch (error) {
    console.error('[CardSchemaRegex] Remove error:', error);
    return res.internalError('Failed to deactivate card schema regex', {
      code: 500,
      type: 'DATABASE_ERROR',
      details: error.message,
    });
  }
};

/**
 * Get all active card schema regex entries (for dropdowns).
 * GET /api/card-schema-regex/active
 */
module.exports.getActive = async function (req, res) {
  try {
    const items = await CardSchemaRegex.find({ status: 'active' })
      .sort({ name: 1 })
      .select('name regex description')
      .lean();

    return res.success(items, 'Active card schema regex entries fetched successfully');
  } catch (error) {
    console.error('[CardSchemaRegex] GetActive error:', error);
    return res.internalError('Failed to fetch active card schema regex entries', {
      code: 500,
      type: 'DATABASE_ERROR',
      details: error.message,
    });
  }
};
