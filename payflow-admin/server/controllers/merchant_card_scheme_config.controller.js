const mongoose = require('mongoose');
const MerchantCardSchemeConfig = require('../models/merchant_card_scheme_config');
const CardSchemaRegex = require('../models/card_schema_regex');

/**
 * Merchant Card Scheme Config Controller
 *
 * CRUD operations for per-merchant card scheme allow/block configuration.
 * Manages which card schemes (Visa, Mastercard, etc.) are allowed or blocked
 * for each merchant on the HPP.
 */

/**
 * Get card scheme config for a specific merchant.
 * GET /api/merchant-card-scheme-config/:merchantId
 */
module.exports.getByMerchant = async function (req, res) {
  try {
    const { merchantId } = req.params;

    if (!merchantId || !mongoose.Types.ObjectId.isValid(merchantId)) {
      return res.badRequest('Valid Merchant ID is required');
    }

    const config = await MerchantCardSchemeConfig.findOne({ merchant_id: merchantId })
      .populate('allowed_schemes', 'name regex description status')
      .populate('blocked_schemes', 'name regex description status')
      .lean();

    if (!config) {
      // Return default empty config if none exists
      return res.success(
        {
          merchant_id: merchantId,
          enabled: false,
          allowed_schemes: [],
          blocked_schemes: [],
        },
        'No card scheme config found for this merchant — returning defaults'
      );
    }

    return res.success(config, 'Merchant card scheme config fetched successfully');
  } catch (error) {
    console.error('[MerchantCardSchemeConfig] GetByMerchant error:', error);
    return res.internalError('Failed to fetch merchant card scheme config', {
      code: 500,
      type: 'DATABASE_ERROR',
      details: error.message,
    });
  }
};

/**
 * Create or update merchant card scheme configuration.
 * POST /api/merchant-card-scheme-config/upsert
 */
module.exports.upsert = async function (req, res) {
  try {
    const { merchant_id, enabled, allowed_schemes, blocked_schemes } = req.body;

    // Validate merchant_id
    if (!merchant_id || !mongoose.Types.ObjectId.isValid(merchant_id)) {
      return res.badRequest('Valid Merchant ID is required');
    }

    // Normalize arrays
    const allowedArr = Array.isArray(allowed_schemes) ? allowed_schemes : [];
    const blockedArr = Array.isArray(blocked_schemes) ? blocked_schemes : [];

    // Validate all IDs are valid ObjectIds
    const allIds = [...allowedArr, ...blockedArr];
    for (const id of allIds) {
      if (!mongoose.Types.ObjectId.isValid(id)) {
        return res.badRequest(`Invalid scheme ID: ${id}`);
      }
    }

    // Validate: same scheme cannot be in both allowed AND blocked lists
    const overlap = allowedArr.filter(id => blockedArr.includes(id));
    if (overlap.length > 0) {
      return res.badRequest(
        'A scheme cannot be in both allowed and blocked lists. Overlapping IDs: ' + overlap.join(', ')
      );
    }

    // Validate: all scheme IDs exist in cardSchemaRegex collection
    if (allIds.length > 0) {
      const uniqueIds = [...new Set(allIds)];
      const existingCount = await CardSchemaRegex.countDocuments({
        _id: { $in: uniqueIds.map(id => new mongoose.Types.ObjectId(id)) },
      });

      if (existingCount !== uniqueIds.length) {
        return res.badRequest(
          'One or more scheme IDs do not exist in the card schema registry'
        );
      }
    }

    // Upsert the config
    const updateData = {
      merchant_id,
      enabled: enabled === true || enabled === 'true',
      allowed_schemes: allowedArr,
      blocked_schemes: blockedArr,
      updated_by: req.user?.id || null,
      updated_by_name: req.user?.first_name || null,
    };

    const existing = await MerchantCardSchemeConfig.findOne({ merchant_id }).lean();

    let result;
    if (existing) {
      // Update
      result = await MerchantCardSchemeConfig.findOneAndUpdate(
        { merchant_id },
        updateData,
        { new: true }
      )
        .populate('allowed_schemes', 'name regex description status')
        .populate('blocked_schemes', 'name regex description status')
        .lean();

      return res.success(result, 'Merchant card scheme config updated successfully');
    } else {
      // Create
      updateData.created_by = req.user?.id || null;
      updateData.created_by_name = req.user?.first_name || null;

      const newConfig = new MerchantCardSchemeConfig(updateData);
      const saved = await newConfig.save();

      result = await MerchantCardSchemeConfig.findById(saved._id)
        .populate('allowed_schemes', 'name regex description status')
        .populate('blocked_schemes', 'name regex description status')
        .lean();

      return res.created(result, 'Merchant card scheme config created successfully');
    }
  } catch (error) {
    console.error('[MerchantCardSchemeConfig] Upsert error:', error);

    if (error.code === 11000) {
      return res.badRequest('A config for this merchant already exists. Use update instead.');
    }

    return res.internalError('Failed to upsert merchant card scheme config', {
      code: 500,
      type: 'DATABASE_ERROR',
      details: error.message,
    });
  }
};

/**
 * Toggle enabled/disabled for a merchant's card scheme config.
 * PUT /api/merchant-card-scheme-config/toggle/:merchantId
 */
module.exports.toggle = async function (req, res) {
  try {
    const { merchantId } = req.params;

    if (!merchantId || !mongoose.Types.ObjectId.isValid(merchantId)) {
      return res.badRequest('Valid Merchant ID is required');
    }

    const config = await MerchantCardSchemeConfig.findOne({ merchant_id: merchantId });

    if (!config) {
      return res.notFound('No card scheme config found for this merchant');
    }

    config.enabled = !config.enabled;
    config.updated_by = req.user?.id || null;
    config.updated_by_name = req.user?.first_name || null;

    await config.save();

    const populated = await MerchantCardSchemeConfig.findById(config._id)
      .populate('allowed_schemes', 'name regex description status')
      .populate('blocked_schemes', 'name regex description status')
      .lean();

    return res.success(
      populated,
      `Card scheme config ${populated.enabled ? 'enabled' : 'disabled'} for merchant`
    );
  } catch (error) {
    console.error('[MerchantCardSchemeConfig] Toggle error:', error);
    return res.internalError('Failed to toggle merchant card scheme config', {
      code: 500,
      type: 'DATABASE_ERROR',
      details: error.message,
    });
  }
};

/**
 * HPP endpoint — Returns merged card scheme config for runtime validation.
 * GET /api/merchant-card-scheme-config/hpp/:merchantId
 *
 * Called by the HPP server (uses verifyInternalToken, not verifyToken).
 * Returns populated scheme details (name + regex) so HPP can validate card numbers.
 */
module.exports.getHppConfig = async function (req, res) {
  try {
    const { merchantId } = req.params;

    if (!merchantId || !mongoose.Types.ObjectId.isValid(merchantId)) {
      return res.badRequest('Valid Merchant ID is required');
    }

    const config = await MerchantCardSchemeConfig.findOne({ merchant_id: merchantId })
      .populate('allowed_schemes', 'name regex')
      .populate('blocked_schemes', 'name regex')
      .lean();

    // If config doesn't exist or enabled=false, return disabled state
    if (!config || !config.enabled) {
      return res.success(
        { enabled: false, allowed_schemes: [], blocked_schemes: [] },
        'Card scheme config is disabled or not configured for this merchant'
      );
    }

    // Filter out only active schemes from the populated arrays
    const activeAllowed = (config.allowed_schemes || []).filter(s => s !== null);
    const activeBlocked = (config.blocked_schemes || []).filter(s => s !== null);

    return res.success(
      {
        enabled: true,
        allowed_schemes: activeAllowed.map(s => ({ name: s.name, regex: s.regex })),
        blocked_schemes: activeBlocked.map(s => ({ name: s.name, regex: s.regex })),
      },
      'HPP card scheme config fetched successfully'
    );
  } catch (error) {
    console.error('[MerchantCardSchemeConfig] GetHppConfig error:', error);
    return res.internalError('Failed to fetch HPP card scheme config', {
      code: 500,
      type: 'DATABASE_ERROR',
      details: error.message,
    });
  }
};
