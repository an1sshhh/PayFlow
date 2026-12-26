const MisConfigModel = require("../models/mis-config");
const mongoose = require("mongoose");

// Valid values for a column's `type`, read straight off the schema so this can
// never drift from the enum.
const ALLOWED_COLUMN_TYPES = new Set(
  MisConfigModel.schema.path("columns").schema.path("type").enumValues
);

/**
 * Coerce column `type` values to the schema enum.
 *
 * Documents written before the enum was enforced can hold values the schema now
 * rejects (e.g. "Object" for a mapping onto the embedded merchant sub-doc, or
 * "Boolean") — update() used findByIdAndUpdate without runValidators, so they
 * were persisted silently. Those documents then blow up on any path that does
 * validate, such as copy()'s save().
 *
 * Unrecognised types become "String": the report generator resolves "String" and
 * any unknown type through the same default branch, so file output is unchanged.
 * @private
 */
function normalizeColumns(columns) {
  if (!Array.isArray(columns)) return columns;
  return columns.map((col) => {
    if (!col || typeof col !== "object") return col;
    const type = col.type == null ? "" : String(col.type).trim();
    if (!type) return { ...col, type: undefined };
    return { ...col, type: ALLOWED_COLUMN_TYPES.has(type) ? type : "String" };
  });
}

class MisConfigService {
  /**
   * Find MIS Configs with pagination and filters
   */
  async findWithPagination(filters = {}, page = 1, limit = 10, sortby = "createdAt", sortdirection = -1) {
    const query = this._buildFilters(filters);
    const skip = (page - 1) * limit;

    const [items, total] = await Promise.all([
      MisConfigModel.find(query)
        .sort({ [sortby]: sortdirection, _id: sortdirection })
        .skip(skip)
        .limit(limit)
        .lean(),
      MisConfigModel.countDocuments(query),
    ]);

    return {
      items,
      total,
      totalPages: Math.ceil(total / limit),
      currentPage: page,
    };
  }

  /**
   * Find single MIS Config by ID
   */
  async findById(id) {
    if (!mongoose.Types.ObjectId.isValid(id)) return null;
    return MisConfigModel.findById(id).lean();
  }

  /**
   * Create new MIS Config
   */
  async create(data) {
    const misConfig = new MisConfigModel({ ...data, columns: normalizeColumns(data.columns) });
    return misConfig.save();
  }

  /**
   * Update MIS Config by ID
   */
  async update(id, data) {
    if (!mongoose.Types.ObjectId.isValid(id)) return null;
    // runValidators — without it findByIdAndUpdate skips the schema entirely and
    // happily writes values the enums reject, which only surface later on a path
    // that does validate (e.g. copy()).
    return MisConfigModel.findByIdAndUpdate(
      id,
      { ...data, columns: normalizeColumns(data.columns) },
      { new: true, runValidators: true }
    ).lean();
  }

  /**
   * Duplicate an existing MIS Config (used by the Copy action).
   * Copies all configuration and appends " (copy)" to the title.
   */
  async copy(id, { createdBy, createdByName } = {}) {
    if (!mongoose.Types.ObjectId.isValid(id)) return null;
    const source = await MisConfigModel.findById(id).lean();
    if (!source || source.isDeleted) return null;

    // Ensure the copied title is unique by appending a counter if needed
    const baseTitle = `${source.title} (copy)`;
    let title = baseTitle;
    let counter = 1;
    // eslint-disable-next-line no-await-in-loop
    while (!(await this.isTitleUnique(title))) {
      counter += 1;
      title = `${baseTitle} ${counter}`;
    }

    const { _id, createdAt, updatedAt, createdBy: _cb, createdByName: _cbn, updatedBy: _ub, updatedByName: _ubn, ...rest } = source;
    const copyDoc = new MisConfigModel({
      ...rest,
      // Legacy sources may carry column types the enum rejects — sanitise so a
      // copy of an old config doesn't fail validation.
      columns: normalizeColumns(rest.columns),
      title,
      status: source.status,
      createdBy,
      createdByName,
      updatedBy: undefined,
      updatedByName: undefined,
      isDeleted: false,
    });
    return copyDoc.save();
  }

  /**
   * Delete MIS Config by ID (soft delete)
   */
  async delete(id) {
    if (!mongoose.Types.ObjectId.isValid(id)) return null;
    return MisConfigModel.findByIdAndUpdate(
      id,
      { isDeleted: true },
      { new: true }
    ).lean();
  }

  /**
   * Check if title is unique (for validation during create/update).
   *
   * Deliberately spans soft-deleted documents too: the `title_1` index is plain
   * unique with no partialFilterExpression, so a soft-deleted row still occupies
   * its title. Scoping this to { isDeleted: false } would report a title as free
   * and then fail at the DB with E11000 (surfacing as a 500 instead of a 400).
   */
  async isTitleUnique(title, excludeId = null) {
    const query = { title };
    if (excludeId) {
      query._id = { $ne: excludeId };
    }
    const existing = await MisConfigModel.findOne(query).lean();
    return !existing;
  }

  /**
   * Build MongoDB query filters from request body
   * @private
   */
  _buildFilters(rawFilters = {}) {
    const filters = { isDeleted: false };

    if (rawFilters.title?.trim()) {
      filters.title = new RegExp(rawFilters.title.trim(), "i");
    }
    if (typeof rawFilters.status === "boolean") {
      filters.status = rawFilters.status;
    }
    if (rawFilters.fileType) {
      filters.fileType = rawFilters.fileType;
    }
    if (rawFilters.from_date || rawFilters.to_date) {
      filters.createdAt = {};
      if (rawFilters.from_date) {
        filters.createdAt.$gte = new Date(rawFilters.from_date);
      }
      if (rawFilters.to_date) {
        filters.createdAt.$lte = new Date(rawFilters.to_date);
      }
    }
    if (rawFilters.createdBy) {
      filters.createdBy = rawFilters.createdBy;
    }

    return filters;
  }
}

module.exports = new MisConfigService();
