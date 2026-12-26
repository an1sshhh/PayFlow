/**
 * GA4 Masters Controller
 * Handles CRUD operations for the ga4_master collection.
 *
 * Endpoints:
 *   GET    /api/ga4-masters        → list
 *   POST   /api/ga4-masters        → create
 *   PUT    /api/ga4-masters/:id    → update
 *   DELETE /api/ga4-masters/:id    → remove
 */

const Ga4Master = require('../models/ga4_master');
const { validateGa4Master, validateObjectId } = require('../utils/ga4-masters-validator');
const { logChange } = require('../utils/auditWrite');

const DUPLICATE_KEY_ERROR = 11000;

/**
 * GET /api/ga4-masters
 * Returns a paginated list of GA4 master records, with optional filtering
 * by type and isActive status.
 *
 * Query params:
 *   type     - 'event' | 'parameter' (optional)
 *   page     - integer >= 1 (default: 1)
 *   pageSize - integer 1–100 (default: 20)
 *   isActive - 'true' to return only active records (optional)
 *
 * Requirements: 2.2, 2.3, 1.6
 */
module.exports.list = async function (req, res) {
    try {
        const { type, isActive } = req.query;

        // Validate type when provided
        if (type !== undefined && type !== 'event' && type !== 'parameter') {
            return res.status(400).send({ status: false, message: 'type must be event or parameter' });
        }

        // Parse and clamp pagination params
        const page = Math.max(1, parseInt(req.query.page, 10) || 1);
        const pageSize = Math.min(100, Math.max(1, parseInt(req.query.pageSize, 10) || 20));
        const skip = (page - 1) * pageSize;

        // Build filter
        const filter = {};
        if (type) {
            filter.type = type;
        }
        // Only filter by isActive when the caller explicitly requests active-only records.
        // This supports the dropdown-population use case (Requirement 1.6).
        if (isActive === 'true') {
            filter.isActive = true;
        }
        // Filter by name (case-insensitive partial match)
        if (req.query.name && typeof req.query.name === 'string' && req.query.name.trim()) {
            filter.name = { $regex: req.query.name.trim(), $options: 'i' };
        }

        // Run count and data queries in parallel for efficiency
        const [totalItems, items] = await Promise.all([
            Ga4Master.countDocuments(filter),
            Ga4Master.find(filter)
                .sort({ name: 1 })
                .skip(skip)
                .limit(pageSize)
        ]);

        return res.send({
            status: true,
            data: {
                items,
                pagination: { totalItems, page, pageSize }
            }
        });
    } catch (err) {
        return res.status(500).send({ status: false, message: 'Internal server error' });
    }
};

/**
 * POST /api/ga4-masters
 * Creates a new GA4 master record.
 *
 * Body: { type, name, value, isActive? }
 *
 * Requirements: 2.4, 2.5, 1.5
 */
module.exports.create = async function (req, res) {
    try {
        const validation = validateGa4Master(req.body);
        if (!validation.valid) {
            return res.status(validation.status).send({ status: false, message: validation.message });
        }

        const { type, name, value, isActive } = req.body;

        const record = await Ga4Master.create({
            type,
            name: name.trim(),
            value: value.trim(),
            isActive: isActive ?? true
        });

        logChange({ req, action: 'Create', fallbackName: 'ga4_master', before: {}, after: record });

        return res.status(201).send({ status: true, data: record });
    } catch (err) {
        if (err.code === DUPLICATE_KEY_ERROR) {
            return res.status(409).send({
                status: false,
                message: 'Duplicate entry: name or value already exists for this type'
            });
        }
        return res.status(500).send({ status: false, message: 'Internal server error' });
    }
};

/**
 * PUT /api/ga4-masters/:id
 * Updates an existing GA4 master record by ID.
 *
 * Params: id - MongoDB ObjectId
 * Body:   { type, name, value, isActive? }
 *
 * Requirements: 2.6, 2.7, 2.8, 1.5
 */
module.exports.update = async function (req, res) {
    try {
        const { id } = req.params;

        if (!validateObjectId(id)) {
            return res.status(400).send({ status: false, message: 'Invalid ID format' });
        }

        const validation = validateGa4Master(req.body);
        if (!validation.valid) {
            return res.status(validation.status).send({ status: false, message: validation.message });
        }

        const { type, name, value, isActive } = req.body;

        const oldDoc = await Ga4Master.findById(id).lean();
        if (!oldDoc) {
            return res.status(404).send({ status: false, message: 'Record not found' });
        }

        const updated = await Ga4Master.findByIdAndUpdate(
            id,
            { type, name: name.trim(), value: value.trim(), ...(isActive !== undefined && { isActive }) },
            { new: true, runValidators: true }
        );
        if (!updated) {
            return res.status(404).send({ status: false, message: 'Record not found' });
        }

        logChange({ req, action: 'Update', fallbackName: 'ga4_master', before: oldDoc, after: updated });

        return res.send({ status: true, data: updated });
    } catch (err) {
        if (err.code === DUPLICATE_KEY_ERROR) {
            return res.status(409).send({
                status: false,
                message: 'Duplicate entry: name or value already exists for this type'
            });
        }
        return res.status(500).send({ status: false, message: 'Internal server error' });
    }
};

/**
 * DELETE /api/ga4-masters/:id
 * Deletes a GA4 master record by ID.
 *
 * Params: id - MongoDB ObjectId
 *
 * Requirements: 2.9, 2.10, 3.4
 */
module.exports.remove = async function (req, res) {
    try {
        const { id } = req.params;

        if (!validateObjectId(id)) {
            return res.status(400).send({ status: false, message: 'Invalid ID format' });
        }

        const deleted = await Ga4Master.findByIdAndDelete(id);

        if (!deleted) {
            return res.status(404).send({ status: false, message: 'Record not found' });
        }

        logChange({ req, action: 'Delete', fallbackName: 'ga4_master', before: deleted, after: {} });

        return res.send({ status: true, message: 'Record deleted successfully' });
    } catch (err) {
        return res.status(500).send({ status: false, message: 'Internal server error' });
    }
};
