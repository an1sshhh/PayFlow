const mongoose = require('mongoose');
const MerchantBinConfig = require('../models/merchant_bin_config');
const Merchant = require('../models/merchant');
const binlist = require('../models/binlist');
const merchant_bin_mapping = require('../models/merchant_bin_mapping');
const AdminLogs = require('../models/adminLogs');
const { findUnmatchedData } = require('../middleware/audit');
const { activityLabel } = require('./base.controller');
const {
    isNewBinConfigEnabled,
    findBinOverlap,
    overlapMessageFor,
    spansOverlap,
    BIN_OVERLAP_RANGE_MESSAGE,
    BIN_OVERLAP_SINGLE_MESSAGE,
} = require('../utils/binOverlap');

/**
 * BIN Configuration Controller
 * 
 * Dedicated CRUD controller for the merchantBinConfig collection.
 * Also syncs to legacy tables (binlist, merchant_bin_mapping, merchant.monitoring.restrictbinrange)
 * so entries appear in the merchant's Velocity & Monitoring page.
 */

// ─── Legacy Sync Helpers ────────────────────────────────────────────────────

/**
 * Sync to legacy tables (binlist + merchantBinMapping + merchant.monitoring.restrictbinrange).
 * This is the "reverse dual-write" — runs AFTER merchantBinConfig is written.
 * Errors are logged but do NOT block the primary flow (fire-and-forget).
 */
async function syncToLegacy(merchantId, binFrom, binTo, status, metadata) {
    try {
        // Legacy binlist only supports Boolean status. Map 'inactive' → false.
        const statusBool = (status === 'active');
        const binFromNum = Number(binFrom);
        const binFromStr = String(binFrom);
        const binToStr = String(binTo);

        // 1. Upsert into binlist (keyed by digits) — Boolean status only
        const binlistData = {
            digits: binFromNum,
            card_type: metadata.card_type || null,
            status: statusBool,
            scheme: metadata.scheme || null,
            type: metadata.brand || null,
        };

        let binDoc = await binlist.findOneAndUpdate(
            { digits: binFromNum },
            { $set: binlistData },
            { upsert: true, new: true }
        );

        // 2. Update merchant_bin_mapping (allowed_list / blocked_list)
        if (binDoc && binDoc._id) {
            let updateQuery = {};
            if (statusBool) {
                updateQuery = {
                    $addToSet: { allowed_list: binDoc._id },
                    $pull: { blocked_list: binDoc._id }
                };
            } else {
                updateQuery = {
                    $addToSet: { blocked_list: binDoc._id },
                    $pull: { allowed_list: binDoc._id }
                };
            }

            await merchant_bin_mapping.findOneAndUpdate(
                { merchant_id: merchantId },
                updateQuery,
                { new: true, upsert: true }
            );
        }

        // 3. Add to merchant.monitoring.restrictbinrange array.
        // Store the full status string ('active', 'blocked', 'inactive') so the
        // Velocity Settings view reflects the exact state from BIN Configuration.
        const rangeEntry = {
            from: binFromStr,
            to: binToStr,
            status: status,   // preserve 'active' | 'blocked' | 'inactive' exactly
            cardType: metadata.card_type || '',
            scheme: metadata.scheme || '',
            type: metadata.brand || '',
            description: metadata.description || '',
            dynamic_descriptor_support_bin: metadata.dynamic_descriptor_support_bin === true
        };

        // Remove any existing entry with same 'from' value (handle both string and number types)
        await Merchant.findByIdAndUpdate(merchantId, {
            $pull: { 'monitoring.restrictbinrange': { from: binFromStr } }
        });
        await Merchant.findByIdAndUpdate(merchantId, {
            $pull: { 'monitoring.restrictbinrange': { from: binFromNum } }
        });
        await Merchant.findByIdAndUpdate(merchantId, {
            $push: { 'monitoring.restrictbinrange': rangeEntry }
        });

        console.log(`[BinConfig→Legacy] Synced BIN ${binFromStr}-${binToStr} for merchant ${merchantId}`);
    } catch (err) {
        // Log but do NOT throw — primary flow (merchantBinConfig) already succeeded
        console.error('[BinConfig→Legacy] Sync error:', err.message);
    }
}

/**
 * Remove from legacy tables (binlist + merchantBinMapping + merchant.monitoring.restrictbinrange).
 * This is the "reverse dual-delete" — runs AFTER merchantBinConfig is deleted.
 * Errors are logged but do NOT block the primary flow (fire-and-forget).
 */
async function removeFromLegacy(merchantId, binFrom, binTo) {
    try {
        const binFromNum = Number(binFrom);
        const binFromStr = String(binFrom);
        const binToStr = binTo ? String(binTo) : null;

        // 1. Find in binlist
        const binDoc = await binlist.findOne({ digits: binFromNum }).lean();

        if (binDoc && binDoc._id) {
            // 2. Remove from merchant_bin_mapping
            await merchant_bin_mapping.findOneAndUpdate(
                { merchant_id: merchantId },
                {
                    $pull: {
                        allowed_list: binDoc._id,
                        blocked_list: binDoc._id
                    }
                },
                { new: true }
            );
        }

        // 3. Remove from merchant.monitoring.restrictbinrange
        // Use both from + to for precise matching when binTo is available
        if (binToStr) {
            await Merchant.findByIdAndUpdate(merchantId, {
                $pull: { 'monitoring.restrictbinrange': { from: binFromStr, to: binToStr } }
            });
            // Also try with numeric types for backward compatibility
            await Merchant.findByIdAndUpdate(merchantId, {
                $pull: { 'monitoring.restrictbinrange': { from: binFromNum, to: Number(binTo) } }
            });
        } else {
            // Fallback: match by 'from' only (backward compatibility)
            await Merchant.findByIdAndUpdate(merchantId, {
                $pull: { 'monitoring.restrictbinrange': { from: binFromStr } }
            });
            await Merchant.findByIdAndUpdate(merchantId, {
                $pull: { 'monitoring.restrictbinrange': { from: binFromNum } }
            });
        }

        console.log(`[BinConfig→Legacy] Removed BIN ${binFromStr}${binToStr ? '-' + binToStr : ''} for merchant ${merchantId}`);
    } catch (err) {
        // Log but do NOT throw — primary flow (merchantBinConfig) already succeeded
        console.error('[BinConfig→Legacy] Remove error:', err.message);
    }
}

// ─── Controller Methods ─────────────────────────────────────────────────────

/**
 * List BIN rules from merchant.monitoring.restrictbinrange — SAME source as Velocity Monitoring.
 * This ensures the BIN Configuration page always shows identical data to velocity.
 * POST /api/bin-config/list-monitoring
 */
module.exports.listFromMonitoring = async function (req, res) {
    try {
        const page = Math.max(1, Number(req.body.page) || 1);
        const pagesize = Math.min(100, Math.max(1, Number(req.body.pagesize) || 10));
        const filters = req.body.filters || {};

        // Build match for merchant query
        const merchantMatch = {};
        if (filters.merchant_id) {
            merchantMatch._id = new mongoose.Types.ObjectId(filters.merchant_id);
        }

        // Fetch merchants that have monitoring.restrictbinrange entries
        const merchants = await Merchant.find(
            { ...merchantMatch, 'monitoring.restrictbinrange': { $exists: true, $ne: [] } },
            { _id: 1, name: 1, mid: 1, monitoring: 1 }
        ).lean();

        // Flatten all bin ranges across merchants into a single list
        let allRules = [];
        for (const merchant of merchants) {
            const binRanges = merchant.monitoring?.restrictbinrange || [];
            for (const rule of binRanges) {
                // Apply filters
                if (filters.status) {
                    const ruleStatus = rule.status === true ? 'active'
                        : (rule.status === 'inactive' ? 'inactive'
                        : (rule.status === 'active' ? 'active' : 'blocked'));
                    if (ruleStatus !== filters.status) continue;
                }
                if (filters.card_type && rule.cardType !== filters.card_type) continue;

                allRules.push({
                    merchant_id: merchant._id,
                    merchant_name: merchant.name,
                    merchant_mid: merchant.mid,
                    from: rule.from,
                    to: rule.to,
                    status: rule.status,
                    cardType: rule.cardType || '',
                    scheme: rule.scheme || '',
                    type: rule.type || '',
                    description: rule.description || '',
                    dynamic_descriptor_support_bin: rule.dynamic_descriptor_support_bin === true
                });
            }
        }

        // Sort by most recent (last added = last in array = highest index)
        allRules.reverse();

        // Paginate
        const totalItems = allRules.length;
        const totalPages = Math.ceil(totalItems / pagesize);
        const skip = (page - 1) * pagesize;
        const paginatedItems = allRules.slice(skip, skip + pagesize);

        return res.success({
            items: paginatedItems,
            pagination: {
                totalItems,
                totalPages,
                page,
                pagesize
            }
        }, 'BIN rules fetched from monitoring');

    } catch (error) {
        console.error('[BinConfig] listFromMonitoring error:', error);
        return res.internalError('Failed to fetch BIN rules', {
            code: 500,
            type: 'DATABASE_ERROR',
            details: error.message
        });
    }
};

/**
 * List BIN config rules with pagination, filtering, sorting, and merchant name population.
 * POST /api/bin-config/list
 */
module.exports.list = async function (req, res) {
    try {
        const page = Math.max(1, Number(req.body.page) || 1);
        const pagesize = Math.min(100, Math.max(1, Number(req.body.pagesize) || 10));
        const sortby = req.body.sortby || 'createdAt';
        const sortdirection = Number(req.body.sortdirection) === 1 ? 1 : -1;
        const filters = req.body.filters || {};

        // Build match stage
        const matchStage = {};

        if (filters.merchant_id) {
            matchStage.merchant_id = new mongoose.Types.ObjectId(filters.merchant_id);
        }
        if (filters.status && ['active', 'blocked', 'inactive'].includes(filters.status)) {
            matchStage.status = filters.status;
        }
        if (filters.bin_type && ['single', 'range'].includes(filters.bin_type)) {
            matchStage.bin_type = filters.bin_type;
        }
        if (filters.card_type && ['POINT', 'CASH', 'MADA'].includes(filters.card_type)) {
            matchStage.card_type = filters.card_type;
        }

        const skip = (page - 1) * pagesize;

        // Aggregation pipeline with $lookup for merchant name
        const pipeline = [
            { $match: matchStage },
            {
                $lookup: {
                    from: 'merchants',
                    localField: 'merchant_id',
                    foreignField: '_id',
                    as: 'merchant_info'
                }
            },
            {
                $addFields: {
                    merchant_name: { $ifNull: [{ $arrayElemAt: ['$merchant_info.name', 0] }, null] },
                    merchant_mid: { $ifNull: [{ $arrayElemAt: ['$merchant_info.mid', 0] }, null] }
                }
            },
            { $project: { merchant_info: 0 } },
            { $sort: { [sortby]: sortdirection, _id: sortdirection } },
            { $skip: skip },
            { $limit: pagesize }
        ];

        const countPipeline = [
            { $match: matchStage },
            { $count: 'total' }
        ];

        const [items, countResult] = await Promise.all([
            MerchantBinConfig.aggregate(pipeline),
            MerchantBinConfig.aggregate(countPipeline)
        ]);

        const totalItems = countResult.length > 0 ? countResult[0].total : 0;
        const totalPages = Math.ceil(totalItems / pagesize);

        return res.success({
            items,
            pagination: {
                totalItems,
                totalPages,
                page,
                pagesize
            }
        }, 'BIN config rules fetched successfully');

    } catch (error) {
        console.error('[BinConfig] List error:', error);
        return res.internalError('Failed to fetch BIN config rules', {
            code: 500,
            type: 'DATABASE_ERROR',
            details: error.message
        });
    }
};

/**
 * Build the shared audit-log payload for BIN Configuration operations.
 */
function auditPayload(req, action) {
    const label = activityLabel(req, 'BIN Configuration');
    return {
        req,
        module_name: label,
        module_label: label,
        action,
        action_description: `${action} — BIN Configuration`,
        created_by_id: req.user?.id || '',
        created_by_name: req.user?.first_name || '',
        user_role: req.user?.role || ''
    };
}

/**
 * Fire-and-forget audit log with consistent setup (_original, newDocData, _diff, .logs()).
 * Accepts explicit diff to avoid recomputation for create/delete where the default
 * findUnmatchedData behaviour doesn't apply.
 */
function logAudit(doc, { req, action, original, newData, diff, description }) {
    if (!doc || typeof doc.logs !== 'function') return;
    doc._original = original || {};
    doc.newDocData = newData || {};
    doc._diff = diff || findUnmatchedData(doc._original, doc.newDocData);
    doc.logs({
        ...auditPayload(req, action),
        action_description: description || `${action} — BIN Configuration`
    }).catch(err => console.error(`[BinConfig] ${action} audit log failed:`, err.message));
}

/**
 * Create a new BIN config rule.
 * POST /api/bin-config/create
 */
module.exports.create = async function (req, res) {
    try {
        const data = req.body;

        // Validate required fields
        if (!data.merchant_id) {
            return res.error('merchant_id is required', 400);
        }
        if (!data.bin_type || !['single', 'range'].includes(data.bin_type)) {
            return res.error('bin_type must be "single" or "range"', 400);
        }
        if (!data.status || !['active', 'blocked', 'inactive'].includes(data.status)) {
            return res.error('status must be "active", "blocked", or "inactive"', 400);
        }

        // Conditional field validation
        if (data.bin_type === 'single') {
            if (data.bin_value === undefined || data.bin_value === null || data.bin_value === '') {
                return res.error('bin_value is required when bin_type is "single"', 400);
            }
            const binVal = Number(data.bin_value);
            if (isNaN(binVal) || binVal <= 0) {
                return res.error('bin_value must be a valid positive number', 400);
            }
            const binValStr = String(data.bin_value).trim();
            if (binValStr.length < 6 || binValStr.length > 12) {
                return res.error('BIN value must be 6 to 12 digits', 400);
            }
            if (/^0+$/.test(binValStr)) {
                return res.error('BIN value cannot be all zeros', 400);
            }
            if (binValStr.startsWith('0')) {
                return res.error('BIN value cannot start with 0', 400);
            }
        } else if (data.bin_type === 'range') {
            if (data.bin_from === undefined || data.bin_from === null || data.bin_from === '') {
                return res.error('bin_from is required when bin_type is "range"', 400);
            }
            if (data.bin_to === undefined || data.bin_to === null || data.bin_to === '') {
                return res.error('bin_to is required when bin_type is "range"', 400);
            }
            const binFrom = Number(data.bin_from);
            const binTo = Number(data.bin_to);
            if (isNaN(binFrom) || isNaN(binTo)) {
                return res.error('bin_from and bin_to must be valid numbers', 400);
            }
            const binFromStr = String(data.bin_from).trim();
            const binToStr = String(data.bin_to).trim();
            if (binFromStr.length < 6 || binFromStr.length > 12) {
                return res.error('BIN From must be 6 to 12 digits', 400);
            }
            if (binToStr.length < 6 || binToStr.length > 12) {
                return res.error('BIN To must be 6 to 12 digits', 400);
            }
            if (/^0+$/.test(binFromStr) || /^0+$/.test(binToStr)) {
                return res.error('BIN From/To cannot be all zeros', 400);
            }
            if (binFromStr.startsWith('0') || binToStr.startsWith('0')) {
                return res.error('BIN From/To cannot start with 0', 400);
            }
            if (binFromStr.length !== binToStr.length) {
                return res.error('BIN From and BIN To must have the same number of digits', 400);
            }
            if (binFrom >= binTo) {
                return res.error('bin_from must be less than bin_to', 400);
            }
        }

        // Validate card_type if provided
        if (data.card_type && !['POINT', 'CASH', 'MADA'].includes(data.card_type)) {
            return res.error('card_type must be "POINT", "CASH", or "MADA"', 400);
        }

        // Validate description length
        if (data.description && data.description.length > 255) {
            return res.error('description must not exceed 255 characters', 400);
        }

        // Determine BIN from/to values
        const binFrom = data.bin_type === 'single' ? Number(data.bin_value) : Number(data.bin_from);
        const binTo = data.bin_type === 'single' ? Number(data.bin_value) : Number(data.bin_to);

        // ── No BIN may be configured twice, as a single entry or inside a range ──
        // Applies only to merchants on the new BIN config flow; legacy merchants
        // keep their previous behaviour. The span being saved is excluded so
        // re-saving an identical rule still resolves to the upsert below.
        if (await isNewBinConfigEnabled(data.merchant_id)) {
            const overlap = await findBinOverlap({
                merchantId: data.merchant_id,
                binFrom,
                binTo,
                isGlobal: data.is_global === true,
                excludeSpans: [{ from: binFrom, to: binTo }],
            });
            if (overlap) {
                return res.badRequest(overlapMessageFor(overlap));
            }
        }

        // Build document
        const configData = {
            merchant_id: data.merchant_id,
            is_global: data.is_global || false,
            bin_type: data.bin_type,
            bin_value: data.bin_type === 'single' ? binFrom : null,
            bin_from: data.bin_type === 'range' ? binFrom : null,
            bin_to: data.bin_type === 'range' ? binTo : null,
            status: data.status,
            card_type: data.card_type || null,
            brand: data.brand || null,
            scheme: data.scheme || null,
            bank: data.bank || null,
            description: data.description || null,
            dynamic_descriptor_support_bin: data.dynamic_descriptor_support_bin === true,
            created_by: req.user?.first_name || req.user?.email || null,
            updated_by: null
        };

        // Upsert to prevent duplicates — match by merchant_id + bin_from + bin_to
        // This ensures that if the same rule was already created from Velocity Monitoring,
        // we update it instead of creating a duplicate.
        const upsertFilter = { merchant_id: data.merchant_id };
        if (data.bin_type === 'single') {
            upsertFilter.bin_type = 'single';
            upsertFilter.bin_value = binFrom;
        } else {
            upsertFilter.bin_type = 'range';
            upsertFilter.bin_from = binFrom;
            upsertFilter.bin_to = binTo;
        }

        // ── Check if this is a new record or an update ──
        const existingDoc = await MerchantBinConfig.findOne(upsertFilter).lean();
        const isNewRecord = !existingDoc;

        const created = await MerchantBinConfig.findOneAndUpdate(
            upsertFilter,
            { $set: configData },
            { upsert: true, new: true }
        );

        // ── Activity logging with correct action type ──
        if (isNewRecord) {
            logAudit(created, {
                req, action: 'Create',
                original: {},
                newData: created?.toObject(),
                diff: { before: {}, after: created?.toObject() },
                description: 'Created BIN Configuration'
            });
        } else {
            logAudit(created, {
                req, action: 'Update',
                original: existingDoc,
                newData: created?.toObject(),
                description: 'Updated BIN Configuration'
            });
        }

        // ── Sync to legacy tables (binlist + merchantBinMapping + merchant.monitoring) ──
        await syncToLegacy(data.merchant_id, binFrom, binTo, data.status, {
            card_type: data.card_type,
            scheme: data.scheme,
            brand: data.brand,
            description: data.description,
            dynamic_descriptor_support_bin: data.dynamic_descriptor_support_bin === true
        });

        return res.success(created, 'BIN config rule created successfully');

    } catch (error) {
        console.error('[BinConfig] Create error:', error);
        return res.internalError('Failed to create BIN config rule', {
            code: 500,
            type: 'DATABASE_ERROR',
            details: error.message
        });
    }
};

/**
 * Update an existing BIN config rule.
 * PUT /api/bin-config/:id
 */
module.exports.update = async function (req, res) {
    try {
        const { id } = req.params;
        const data = req.body;

        if (!mongoose.Types.ObjectId.isValid(id)) {
            return res.error('Invalid document ID', 400);
        }

        // Check if document exists
        const existing = await MerchantBinConfig.findById(id);
        if (!existing) {
            return res.error('BIN rule not found', 404);
        }

        // Validate fields (same as create)
        if (data.bin_type && !['single', 'range'].includes(data.bin_type)) {
            return res.error('bin_type must be "single" or "range"', 400);
        }
        if (data.status && !['active', 'blocked', 'inactive'].includes(data.status)) {
            return res.error('status must be "active", "blocked", or "inactive"', 400);
        }

        const binType = data.bin_type || existing.bin_type;

        if (binType === 'single') {
            if (data.bin_value === undefined || data.bin_value === null || data.bin_value === '') {
                return res.error('bin_value is required when bin_type is "single"', 400);
            }
            const binVal = Number(data.bin_value);
            if (isNaN(binVal) || binVal <= 0) {
                return res.error('bin_value must be a valid positive number', 400);
            }
            const binValStr = String(data.bin_value).trim();
            if (binValStr.length < 6 || binValStr.length > 12) {
                return res.error('BIN value must be 6 to 12 digits', 400);
            }
            if (/^0+$/.test(binValStr)) {
                return res.error('BIN value cannot be all zeros', 400);
            }
            if (binValStr.startsWith('0')) {
                return res.error('BIN value cannot start with 0', 400);
            }
        } else if (binType === 'range') {
            if (data.bin_from === undefined || data.bin_from === null || data.bin_from === '') {
                return res.error('bin_from is required when bin_type is "range"', 400);
            }
            if (data.bin_to === undefined || data.bin_to === null || data.bin_to === '') {
                return res.error('bin_to is required when bin_type is "range"', 400);
            }
            const binFrom = Number(data.bin_from);
            const binTo = Number(data.bin_to);
            if (isNaN(binFrom) || isNaN(binTo)) {
                return res.error('bin_from and bin_to must be valid numbers', 400);
            }
            const binFromStr = String(data.bin_from).trim();
            const binToStr = String(data.bin_to).trim();
            if (binFromStr.length < 6 || binFromStr.length > 12) {
                return res.error('BIN From must be 6 to 12 digits', 400);
            }
            if (binToStr.length < 6 || binToStr.length > 12) {
                return res.error('BIN To must be 6 to 12 digits', 400);
            }
            if (/^0+$/.test(binFromStr) || /^0+$/.test(binToStr)) {
                return res.error('BIN From/To cannot be all zeros', 400);
            }
            if (binFromStr.startsWith('0') || binToStr.startsWith('0')) {
                return res.error('BIN From/To cannot start with 0', 400);
            }
            if (binFromStr.length !== binToStr.length) {
                return res.error('BIN From and BIN To must have the same number of digits', 400);
            }
            if (binFrom >= binTo) {
                return res.error('bin_from must be less than bin_to', 400);
            }
        }

        if (data.card_type && !['POINT', 'CASH', 'MADA'].includes(data.card_type)) {
            return res.error('card_type must be "POINT", "CASH", or "MADA"', 400);
        }

        if (data.description && data.description.length > 255) {
            return res.error('description must not exceed 255 characters', 400);
        }

        // Capture old BIN from value before update (for legacy cleanup)
        const oldBinFrom = existing.bin_type === 'single' ? existing.bin_value : existing.bin_from;
        const oldBinTo = existing.bin_type === 'single' ? existing.bin_value : existing.bin_to;
        const oldMerchantId = existing.merchant_id;

        // New BIN values
        const newBinFrom = binType === 'single' ? Number(data.bin_value) : Number(data.bin_from);
        const newBinTo = binType === 'single' ? Number(data.bin_value) : Number(data.bin_to);
        const newMerchantId = data.merchant_id || existing.merchant_id;

        // ── No BIN may be configured twice, as a single entry or inside a range ──
        // Applies only to merchants on the new BIN config flow. The row being
        // edited is excluded so an in-place edit never conflicts with itself.
        if (await isNewBinConfigEnabled(newMerchantId)) {
            const overlap = await findBinOverlap({
                merchantId: newMerchantId,
                binFrom: newBinFrom,
                binTo: newBinTo,
                isGlobal: data.is_global !== undefined ? data.is_global === true : existing.is_global === true,
                excludeId: id,
            });
            if (overlap) {
                return res.badRequest(overlapMessageFor(overlap));
            }
        }

        // Build update payload
        const updateData = {
            merchant_id: newMerchantId,
            is_global: data.is_global !== undefined ? data.is_global : existing.is_global,
            bin_type: binType,
            bin_value: binType === 'single' ? newBinFrom : null,
            bin_from: binType === 'range' ? newBinFrom : null,
            bin_to: binType === 'range' ? newBinTo : null,
            status: data.status || existing.status,
            card_type: data.card_type !== undefined ? data.card_type : existing.card_type,
            brand: data.brand !== undefined ? data.brand : existing.brand,
            scheme: data.scheme !== undefined ? data.scheme : existing.scheme,
            bank: data.bank !== undefined ? data.bank : existing.bank,
            description: data.description !== undefined ? data.description : existing.description,
            dynamic_descriptor_support_bin: data.dynamic_descriptor_support_bin !== undefined
                ? data.dynamic_descriptor_support_bin === true
                : existing.dynamic_descriptor_support_bin === true,
            updated_by: req.user?.first_name || req.user?.email || null
        };

        const updated = await MerchantBinConfig.findByIdAndUpdate(id, { $set: updateData }, { new: true });

        // ── Activity logging with correct action type ──
        logAudit(updated, {
            req, action: 'Update',
            original: existing.toObject(),
            newData: updated?.toObject(),
            description: 'Updated BIN Configuration'
        });

        // ── Sync to legacy tables ──
        // If BIN 'from' value or merchant changed, remove old legacy entry first
        if (oldBinFrom !== newBinFrom || String(oldMerchantId) !== String(newMerchantId)) {
            await removeFromLegacy(oldMerchantId, oldBinFrom, oldBinTo);
        }
        // Sync the new/updated entry
        const finalStatus = data.status || existing.status;
        await syncToLegacy(newMerchantId, newBinFrom, newBinTo, finalStatus, {
            card_type: updateData.card_type,
            scheme: updateData.scheme,
            brand: updateData.brand,
            description: updateData.description,
            dynamic_descriptor_support_bin: updateData.dynamic_descriptor_support_bin
        });

        return res.success(updated, 'BIN config rule updated successfully');

    } catch (error) {
        console.error('[BinConfig] Update error:', error);
        return res.internalError('Failed to update BIN config rule', {
            code: 500,
            type: 'DATABASE_ERROR',
            details: error.message
        });
    }
};

/**
 * Delete a BIN config rule.
 * DELETE /api/bin-config/:id
 */
module.exports.remove = async function (req, res) {
    try {
        const { id } = req.params;

        if (!mongoose.Types.ObjectId.isValid(id)) {
            return res.error('Invalid document ID', 400);
        }

        const deleted = await MerchantBinConfig.findByIdAndDelete(id);

        if (!deleted) {
            return res.error('BIN rule not found', 404);
        }

        // ── Activity logging with correct action type ──
        logAudit(deleted, {
            req, action: 'Delete',
            original: deleted.toObject(),
            newData: {},
            diff: { before: deleted.toObject(), after: {} },
            description: 'Deleted BIN Configuration'
        });

        // ── Remove from legacy tables ──
        const binFrom = deleted.bin_type === 'single' ? deleted.bin_value : deleted.bin_from;
        const binTo = deleted.bin_type === 'single' ? deleted.bin_value : deleted.bin_to;
        await removeFromLegacy(deleted.merchant_id, binFrom, binTo);

        return res.success({ _id: id }, 'BIN config rule deleted successfully');

    } catch (error) {
        console.error('[BinConfig] Delete error:', error);
        return res.internalError('Failed to delete BIN config rule', {
            code: 500,
            type: 'DATABASE_ERROR',
            details: error.message
        });
    }
};

/**
 * Get merchant list for dropdown (active merchants with _id, name, mid).
 * GET /api/bin-config/merchants
 */
module.exports.getMerchants = async function (req, res) {
    try {
        // Return all merchants (not just status 'A') so BIN Config page
        // can manage rules for any merchant visible in the admin panel.
        // This matches the merchant list available in Velocity Monitoring.
        const merchants = await Merchant.find(
            {},
            { _id: 1, name: 1, mid: 1, status: 1 }
        ).sort({ name: 1 }).lean();

        return res.success(merchants, 'Merchants fetched successfully');

    } catch (error) {
        console.error('[BinConfig] getMerchants error:', error);
        return res.internalError('Failed to fetch merchants', {
            code: 500,
            type: 'DATABASE_ERROR',
            details: error.message
        });
    }
};

/**
 * Bulk create BIN config rules from CSV data.
 * POST /api/bin-config/bulk-create
 */
module.exports.bulkCreate = async function (req, res) {
    try {
        const { merchant_id, bins } = req.body;

        // Validate input
        if (!merchant_id) {
            return res.badRequest('merchant_id is required');
        }

        if (!Array.isArray(bins) || bins.length === 0) {
            return res.badRequest('bins array is required and must contain at least one entry');
        }

        if (bins.length > 10000) {
            return res.badRequest('Maximum 10000 BINs can be uploaded at once');
        }

        // Validate merchant exists
        const merchant = await Merchant.findById(merchant_id).lean();
        if (!merchant) {
            return res.notFound('Merchant not found');
        }

        const errors = [];
        const createdBins = [];
        const resultDetails = []; // Track status for each row
        const acceptedMonitoringEntries = []; // Accepted rows mirrored into monitoring.restrictbinrange

        // Overlap/duplicate is checked against the merchant's authoritative,
        // user-visible monitoring.restrictbinrange — the SAME source the manual
        // Add/Edit flow uses. merchant_bin_config is deliberately NOT used as the
        // baseline here: stale rows left there by an out-of-sync delete would
        // otherwise reject valid BINs ("already exists") just like they did on
        // manual Add. The spans this batch accepts are appended as it goes, so no
        // BIN can be configured twice across rows or against existing rules.
        const existingMonitoring = Array.isArray(merchant.monitoring?.restrictbinrange)
            ? merchant.monitoring.restrictbinrange
            : [];

        const configuredSpans = existingMonitoring
            .map(item => {
                const spanFrom = Number(item.from);
                const spanTo = Number(item.to);
                return { from: spanFrom, to: spanTo, isRange: spanFrom !== spanTo };
            })
            .filter(span => Number.isFinite(span.from) && Number.isFinite(span.to));

        // Legacy merchants keep the old rule — only an exact duplicate BIN 'from'
        // is rejected. New-BIN-config merchants get the full overlap rule.
        const enforceOverlap = merchant.use_new_bin_config === true;
        const configuredFromValues = new Set(configuredSpans.map(span => String(span.from)));

        /** Reason this row cannot be accepted, or "" when it is free. */
        const rowConflictError = (from, to) => {
            if (enforceOverlap) {
                const overlap = configuredSpans.find(
                    span => spansOverlap(Number(from), Number(to), span.from, span.to)
                );
                if (!overlap) {
                    return "";
                }
                return overlap.isRange
                    ? BIN_OVERLAP_RANGE_MESSAGE
                    : BIN_OVERLAP_SINGLE_MESSAGE;
            }
            return configuredFromValues.has(String(Number(from)))
                ? "BIN 'from' value already exists for this merchant"
                : "";
        };

        // Process each BIN
        for (let i = 0; i < bins.length; i++) {
            const binData = bins[i];
            const rowNumber = i + 2; // +2 because row 1 is header, array is 0-indexed
            let rowStatus = { inserted: false, error: "" };

            try {
                // Validate required fields
                if (!binData.from) {
                    rowStatus.error = "From Card is required";
                    errors.push(`Row ${rowNumber}: ${rowStatus.error}`);
                    resultDetails.push(rowStatus);
                    continue;
                }
                if (!binData.to) {
                    rowStatus.error = "To Card is required";
                    errors.push(`Row ${rowNumber}: ${rowStatus.error}`);
                    resultDetails.push(rowStatus);
                    continue;
                }
                if (binData.status === undefined || binData.status === null) {
                    rowStatus.error = "Status is required";
                    errors.push(`Row ${rowNumber}: ${rowStatus.error}`);
                    resultDetails.push(rowStatus);
                    continue;
                }

                const from = String(binData.from).trim();
                const to = String(binData.to).trim();
                const status = binData.status;

                // Validate BIN format
                if (!/^\d+$/.test(from) || /^0+$/.test(from)) {
                    rowStatus.error = "From Card must be numeric and cannot be all zeros";
                    errors.push(`Row ${rowNumber}: ${rowStatus.error}`);
                    resultDetails.push(rowStatus);
                    continue;
                }
                if (!/^\d+$/.test(to) || /^0+$/.test(to)) {
                    rowStatus.error = "To Card must be numeric and cannot be all zeros";
                    errors.push(`Row ${rowNumber}: ${rowStatus.error}`);
                    resultDetails.push(rowStatus);
                    continue;
                }

                // Each BIN must be 6 to 12 digits (same as manual Add)
                if (from.length < 6 || from.length > 12) {
                    rowStatus.error = "From Card must be 6 to 12 digits";
                    errors.push(`Row ${rowNumber}: ${rowStatus.error}`);
                    resultDetails.push(rowStatus);
                    continue;
                }
                if (to.length < 6 || to.length > 12) {
                    rowStatus.error = "To Card must be 6 to 12 digits";
                    errors.push(`Row ${rowNumber}: ${rowStatus.error}`);
                    resultDetails.push(rowStatus);
                    continue;
                }

                // A BIN never starts with 0; stored as a number it would lose that digit
                if (from.startsWith('0') || to.startsWith('0')) {
                    rowStatus.error = "From and To Card cannot start with 0";
                    errors.push(`Row ${rowNumber}: ${rowStatus.error}`);
                    resultDetails.push(rowStatus);
                    continue;
                }

                // From and To must have the same number of digits
                if (from.length !== to.length) {
                    rowStatus.error = "BIN length not matched";
                    errors.push(`Row ${rowNumber}: ${rowStatus.error}`);
                    resultDetails.push(rowStatus);
                    continue;
                }

                // To must be greater than or equal to From
                if (Number(from) > Number(to)) {
                    rowStatus.error = "To Card must be greater than or equal to From Card";
                    errors.push(`Row ${rowNumber}: ${rowStatus.error}`);
                    resultDetails.push(rowStatus);
                    continue;
                }

                // Validate status value
                const validStatuses = [true, false, 'inactive'];
                if (!validStatuses.includes(status)) {
                    rowStatus.error = "Invalid status value";
                    errors.push(`Row ${rowNumber}: ${rowStatus.error}`);
                    resultDetails.push(rowStatus);
                    continue;
                }

                const conflictError = rowConflictError(from, to);
                if (conflictError) {
                    rowStatus.error = conflictError;
                    errors.push(`Row ${rowNumber}: ${rowStatus.error}`);
                    resultDetails.push(rowStatus);
                    continue;
                }

                // Validate card_type if provided
                if (binData.cardType && !['POINT', 'CASH', 'MADA'].includes(binData.cardType)) {
                    rowStatus.error = "Invalid card type";
                    errors.push(`Row ${rowNumber}: ${rowStatus.error}`);
                    resultDetails.push(rowStatus);
                    continue;
                }

                // Validate description length
                if (binData.description && binData.description.length > 255) {
                    rowStatus.error = "Description exceeds 255 characters";
                    errors.push(`Row ${rowNumber}: ${rowStatus.error}`);
                    resultDetails.push(rowStatus);
                    continue;
                }

                // Build document
                const configData = {
                    merchant_id,
                    is_global: false,
                    bin_type: 'range',
                    bin_value: null,
                    bin_from: Number(from),
                    bin_to: Number(to),
                    status: status === true ? 'active' : (status === false ? 'blocked' : 'inactive'), // Convert boolean to string enum
                    card_type: binData.cardType || null,
                    // Velocity "Type" (Credit/Debit) is stored as brand — same
                    // mapping as the manual Add dual-write
                    brand: binData.type || null,
                    scheme: binData.scheme || null,
                    bank: null,
                    description: binData.description || '',
                    dynamic_descriptor_support_bin: binData.dynamic_descriptor_support_bin === true,
                    created_by: req.user?.first_name || req.user?.email || null,
                    updated_by: null
                };

                // Upsert rather than insert: a stale/orphan row for the same span
                // would otherwise throw a duplicate-key error and fail the row.
                const created = await MerchantBinConfig.findOneAndUpdate(
                    { merchant_id, bin_type: 'range', bin_from: Number(from), bin_to: Number(to) },
                    { $set: configData },
                    { upsert: true, new: true }
                );
                createdBins.push(created);
                configuredSpans.push({ from: Number(from), to: Number(to), isRange: Number(from) !== Number(to) });
                configuredFromValues.add(String(Number(from)));

                // Mirror the accepted row into monitoring.restrictbinrange so it
                // appears in Velocity → Manage Bin Range (the manual flow's store).
                // Status is kept as boolean/'inactive', matching the manual Add shape.
                acceptedMonitoringEntries.push({
                    from: from,
                    to: to,
                    status: status,
                    cardType: binData.cardType || null,
                    scheme: binData.scheme || null,
                    type: binData.type || null,
                    description: binData.description || ''
                });

                rowStatus.inserted = true;
                resultDetails.push(rowStatus);

                // Sync to legacy tables asynchronously (don't wait).
                // syncToLegacy expects the enum status ('active'/'blocked'/'inactive')
                // and re-writes the monitoring.restrictbinrange entry from this
                // metadata, so `brand` must carry the Type or it is wiped to ''.
                syncToLegacy(merchant_id, Number(from), Number(to), configData.status, {
                    card_type: binData.cardType,
                    scheme: binData.scheme,
                    brand: binData.type || null,
                    description: binData.description,
                    dynamic_descriptor_support_bin: binData.dynamic_descriptor_support_bin === true
                }).catch(err => {
                    console.error(`[BulkCreate] Legacy sync failed for BIN ${from}:`, err.message);
                });

            } catch (itemError) {
                rowStatus.error = itemError.message;
                errors.push(`Row ${rowNumber}: ${rowStatus.error}`);
                resultDetails.push(rowStatus);
            }
        }

        // Persist accepted rows into the merchant's monitoring.restrictbinrange so
        // bulk-uploaded BINs show up in Velocity → Manage Bin Range, exactly like
        // BINs added manually.
        if (acceptedMonitoringEntries.length > 0) {
            await Merchant.findByIdAndUpdate(merchant_id, {
                $push: { 'monitoring.restrictbinrange': { $each: acceptedMonitoringEntries } }
            });
        }

        const result = {
            insertedCount: createdBins.length,
            skippedCount: errors.length,
            errors: errors.slice(0, 100), // Limit error details to first 100
            resultDetails: resultDetails // Include detailed results for each row
        };

        // Create activity log entry for bulk BIN upload — ALWAYS logged, even
        // when 0 BINs were inserted (duplicate/invalid rows), so every upload
        // attempt appears in the audit trail.
        try {
            // Reconstruct the attempted rows (from the request) merged with the
            // per-row result, so the log shows what was attempted AND what happened.
            const attemptedBins = bins.map((bin, index) => {
                const rowResult = resultDetails[index] || {};
                return {
                    from: bin.from,
                    to: bin.to,
                    status: bin.status,
                    card_type: bin.cardType || null,
                    scheme: bin.scheme || null,
                    description: bin.description || "",
                    dynamic_descriptor_support_bin: bin.dynamic_descriptor_support_bin === true,
                    inserted: rowResult.inserted === true,
                    error: rowResult.error || ""
                };
            });

            const logData = {
                req: req,
                module_name: 'BIN Configuration',
                module_label: 'BIN Configuration',
                action: 'Create',
                action_description: createdBins.length > 0
                    ? `Bulk uploaded ${createdBins.length} BIN rule(s)${errors.length > 0 ? ` with ${errors.length} error(s)` : ''}`
                    : `Bulk BIN upload failed — 0 inserted, ${errors.length} error(s)`,
                created_by: req.user?.id || "",
                created_by_name: req.user?.first_name || req.user?.name || "",
                user_role: req.user?.role || "",
                // AdminLogs status only accepts 'Success' | 'Failure'.
                status: errors.length > 0 ? 'Failure' : 'Success',
                new_data: {
                    merchant_id: merchant_id,
                    merchant_name: merchant?.name || "",
                    inserted_count: createdBins.length,
                    skipped_count: errors.length,
                    bins: attemptedBins.slice(0, 50)
                }
            };
            await AdminLogs.addLogs(logData);
        } catch (logErr) {
            console.error("Bulk BIN upload activity log failed:", logErr.message);
        }

        if (createdBins.length === 0) {
            return res.success(result, `No BINs were inserted. ${errors.length} error(s) found`);
        }

        return res.success(result, `Successfully inserted ${createdBins.length} BIN(s)${errors.length > 0 ? ` with ${errors.length} error(s)` : ''}`);

    } catch (error) {
        console.error('[BinConfig] Bulk create error:', error);
        return res.internalError('Failed to bulk create BIN config rules', {
            code: 500,
            type: 'DATABASE_ERROR',
            details: error.message
        });
    }
};

