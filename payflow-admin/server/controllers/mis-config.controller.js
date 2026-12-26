const misConfigService = require("../services/mis-config.service");
const schemaAnalyzerService = require("../services/schema-analyzer.service");
const merchantModel = require("../models/merchant");
const orderModel = require("../models/order_model");
const refundModel = require("../models/refund_model");

/**
 * Extract top-level field names from a Mongoose schema.
 * Nested paths (e.g. "txn_email_notifications.enabled") are ignored so that
 * only direct collection columns are surfaced to the MIS mapping UI.
 */
function extractSchemaFields(model) {
  return schemaAnalyzerService.extractSchemaFields(model);
}

/**
 * Merge and dedupe field lists, preserving insertion order.
 */
function mergeFields(...lists) {
  const seen = new Set();
  const result = [];
  lists.flat().forEach((field) => {
    if (field && !seen.has(field)) {
      seen.add(field);
      result.push(field);
    }
  });
  return result;
}

/**
 * Normalize the merchants payload into an array of { merchantId, mid, name }.
 * The full list is persisted explicitly — selecting "All Merchants" on the UI
 * sends every merchant. At least one merchant is required.
 * @returns {Array|Object} Array of merchant refs, or an error object { error: message }
 */
function normalizeMerchants(rawMerchants) {
  if (rawMerchants === undefined || rawMerchants === null || !Array.isArray(rawMerchants)) {
    return { error: "Merchants must be a non-empty array" };
  }
  if (rawMerchants.length === 0) {
    return { error: "At least one merchant must be selected" };
  }
  const normalized = [];
  const seenIds = new Set();
  for (const m of rawMerchants) {
    const merchantId = m?.merchantId ? String(m.merchantId).trim() : "";
    const mid = m?.mid ? String(m.mid).trim() : "";
    const name = m?.name ? String(m.name).trim() : "";
    if (!merchantId && !mid && !name) continue; // skip empty rows
    const key = merchantId || mid;
    if (key && seenIds.has(key)) continue; // dedupe
    if (key) seenIds.add(key);
    normalized.push({ merchantId, mid, name });
  }
  if (normalized.length === 0) {
    return { error: "At least one merchant must be selected" };
  }
  return normalized;
}

/**
 * Get paginated list of MIS Configs
 * @route POST /api/mis-config/list
 */
module.exports.list = async (req, res) => {
  try {
    const page = Number(req.body?.page) || 1;
    const limit = Number(req.body?.pagesize) || 10;
    const sortby = req.body?.sortby || "createdAt";
    const sortdirection = Number(req.body?.sortdirection) === 1 ? 1 : -1;
    const filters = req.body?.filters || {};

    const result = await misConfigService.findWithPagination(
      filters,
      page,
      limit,
      sortby,
      sortdirection
    );

    return res.success(
      result.items,
      "MIS Configs fetched successfully",
      res.createPagination(page, limit, result.total)
    );
  } catch (error) {
    console.error("Error fetching MIS Configs:", error);
    return res.internalError("Failed to fetch MIS Configs", {
      code: 500,
      type: "DATABASE_ERROR",
      details: error.message,
    });
  }
};

/**
 * Get single MIS Config by ID
 * @route GET /api/mis-config/:id
 */
module.exports.getById = async (req, res) => {
  try {
    const { id } = req.params;
    if (!id) return res.badRequest("MIS Config ID is required");

    const misConfig = await misConfigService.findById(id);
    if (!misConfig) return res.notFound("MIS Config not found");

    return res.success(misConfig, "MIS Config fetched successfully");
  } catch (error) {
    console.error("Error fetching MIS Config:", error);
    return res.internalError("Failed to fetch MIS Config", {
      details: error.message,
    });
  }
};

/**
 * Create new MIS Config
 * @route POST /api/mis-config/create
 */
module.exports.create = async (req, res) => {
  try {
    const {
      title,
      fileType,
      fieldSeparation,
      status,
      columns,
      merchants,
      fileNamePattern,
    } = req.body;

    // Validation
    if (!title || !title.trim()) {
      return res.badRequest("Title is required");
    }
    if (!fileType) {
      return res.badRequest("File Type is required");
    }
    if (!columns || columns.length === 0) {
      return res.badRequest("At least one column is required");
    }

    // Normalize merchant mappings (at least one required; "All Merchants" persists every merchant)
    const normalizedMerchants = normalizeMerchants(merchants);
    if (normalizedMerchants.error) {
      return res.badRequest(normalizedMerchants.error);
    }

    // Check title uniqueness
    const isTitleUnique = await misConfigService.isTitleUnique(title.trim());
    if (!isTitleUnique) {
      return res.badRequest("Title already exists");
    }

    const created = await misConfigService.create({
      title: title.trim(),
      fileType,
      fieldSeparation: fieldSeparation?.trim() || "",
      status: status !== false,
      columns,
      merchants: normalizedMerchants,
      fileNamePattern: fileNamePattern?.trim() || "",
      createdBy: req.user?.id,
      createdByName: req.user?.first_name,
    });

    return res.created(created, "MIS Config created successfully");
  } catch (error) {
    console.error("Error creating MIS Config:", error);
    return res.internalError("Failed to create MIS Config", {
      details: error.message,
    });
  }
};

/**
 * Update MIS Config
 * @route PUT /api/mis-config/:id
 */
module.exports.update = async (req, res) => {
  try {
    const { id } = req.params;
    const {
      title,
      fileType,
      fieldSeparation,
      status,
      columns,
      merchants,
      fileNamePattern,
    } = req.body;

    if (!id) return res.badRequest("MIS Config ID is required");
    if (!title || !title.trim()) {
      return res.badRequest("Title is required");
    }
    if (!fileType) {
      return res.badRequest("File Type is required");
    }
    if (!columns || columns.length === 0) {
      return res.badRequest("At least one column is required");
    }

    // Normalize merchant mappings (at least one required; "All Merchants" persists every merchant)
    const normalizedMerchants = normalizeMerchants(merchants);
    if (normalizedMerchants.error) {
      return res.badRequest(normalizedMerchants.error);
    }

    // Check title uniqueness (excluding current record)
    const isTitleUnique = await misConfigService.isTitleUnique(title.trim(), id);
    if (!isTitleUnique) {
      return res.badRequest("Title already exists");
    }

    const updated = await misConfigService.update(id, {
      title: title.trim(),
      fileType,
      fieldSeparation: fieldSeparation?.trim() || "",
      status: status !== false,
      columns,
      merchants: normalizedMerchants,
      fileNamePattern: fileNamePattern?.trim() || "",
      updatedBy: req.user?.id,
      updatedByName: req.user?.first_name,
    });

    if (!updated) return res.notFound("MIS Config not found");

    return res.success(updated, "MIS Config updated successfully");
  } catch (error) {
    console.error("Error updating MIS Config:", error);
    return res.internalError("Failed to update MIS Config", {
      details: error.message,
    });
  }
};

/**
 * Delete MIS Config (soft delete)
 * @route DELETE /api/mis-config/:id
 */
module.exports.delete = async (req, res) => {
  try {
    const { id } = req.params;
    if (!id) return res.badRequest("MIS Config ID is required");

    const deleted = await misConfigService.delete(id);
    if (!deleted) return res.notFound("MIS Config not found");

    return res.success(deleted, "MIS Config deleted successfully");
  } catch (error) {
    console.error("Error deleting MIS Config:", error);
    return res.internalError("Failed to delete MIS Config", {
      details: error.message,
    });
  }
};

/**
 * Copy an existing MIS Config
 * @route POST /api/mis-config/copy/:id
 */
module.exports.copy = async (req, res) => {
  try {
    const { id } = req.params;
    if (!id) return res.badRequest("MIS Config ID is required");

    const copied = await misConfigService.copy(id, {
      createdBy: req.user?.id,
      createdByName: req.user?.first_name,
    });
    if (!copied) return res.notFound("MIS Config not found");

    return res.created(copied, "MIS Config copied successfully");
  } catch (error) {
    console.error("Error copying MIS Config:", error);
    return res.internalError("Failed to copy MIS Config", {
      details: error.message,
    });
  }
};

/**
 * Get reference data for form dropdowns
 * @route GET /api/mis-config/reference/all
 *
 * Field names for the header/body mapping dropdowns are derived live from the
 * actual refund, order and merchant collections so the UI always stays in sync
 * with the real table columns.
 *
 * Includes accurate field type mapping extracted from MongoDB schemas:
 * - fieldTypeMapping: { fieldName: { type: 'String|Number|Date|Boolean|Object|...', isRequired: boolean, description: '...' } }
 */
module.exports.getReferenceData = async (req, res) => {
  try {
    const merchantColumns = extractSchemaFields(merchantModel);
    const orderColumns = extractSchemaFields(orderModel);
    const refundColumns = extractSchemaFields(refundModel);

    // Column mapping rows map transaction data — source fields come from the
    // Merchant + Order + Refund collections.
    const columnFieldNames = mergeFields(merchantColumns, orderColumns, refundColumns);

    // Extract field type mappings from actual MongoDB schemas
    const merchantFieldTypes = schemaAnalyzerService.extractFieldTypeMapping(merchantModel);
    const orderFieldTypes = schemaAnalyzerService.extractFieldTypeMapping(orderModel);
    const refundFieldTypes = schemaAnalyzerService.extractFieldTypeMapping(refundModel);

    // Combine all field type mappings
    const fieldTypeMapping = schemaAnalyzerService.mergeFieldTypeMappings(
      merchantFieldTypes,
      orderFieldTypes,
      refundFieldTypes
    );

    // File type options.
    // Frozen to CSV for now — TXT/XLSX/WRI/RPT are not in use yet. Nothing else
    // was removed: the model enum still accepts them and the report generator
    // still implements every layout (see mis-report-generator.service.js), so
    // re-enabling a format is just uncommenting its entry here.
    const fileTypeOptions = [
      "CSV",
      // "TXT",
      // "XLSX",
      // "WRI",
      // "RPT",
    ];

    // Field type options for column rows
    const typeOptions = ["String", "Number", "AlphaNumeric", "Date", "Time"];

    // Alignment options
    const alignmentOptions = ["Left", "Right"];

    // Regex patterns by type
    const regexPatterns = {
      String: ".*",
      Number: "^\\d+$",
      AlphaNumeric: "^[a-zA-Z0-9]+$",
      Date: "^\\d{4}-\\d{2}-\\d{2}$",
      Time: "^\\d{2}:\\d{2}:\\d{2}$",
    };

    return res.success(
      {
        columnFieldNames,
        merchantColumns,
        orderColumns,
        refundColumns,
        fieldTypeMapping,
        fileTypeOptions,
        typeOptions,
        alignmentOptions,
        regexPatterns,
      },
      "Reference data fetched successfully"
    );
  } catch (error) {
    console.error("Error fetching reference data:", error);
    return res.internalError("Failed to fetch reference data", {
      details: error.message,
    });
  }
};
