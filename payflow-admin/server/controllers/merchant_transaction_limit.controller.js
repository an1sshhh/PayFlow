const merchantTransactionLimitService = require('../services/merchant_transaction_limit.service');

/**
 * Get paginated list of transaction limits
 * @route POST /api/merchant-transaction-limit/list
 */
module.exports.list = async (req, res) => {
  try {
    const page = Number(req.body?.page) || 1;
    const limit = Number(req.body?.pagesize) || 10;
    const sortby = req.body?.sortby || 'createdAt';
    const sortdirection = Number(req.body?.sortdirection) === 1 ? 1 : -1;
    const filters = req.body?.filters || {};

    const result = await merchantTransactionLimitService.findWithPagination(
      filters,
      page,
      limit,
      sortby,
      sortdirection
    );

    return res.success(
      result.items,
      'Transaction limits fetched successfully',
      res.createPagination(page, limit, result.total)
    );
  } catch (error) {
    console.error('Error fetching transaction limits:', error);
    return res.internalError('Failed to fetch transaction limits', {
      code: 500,
      type: 'DATABASE_ERROR',
      details: error.message
    });
  }
};

/**
 * Get single transaction limit by ID
 * @route GET /api/merchant-transaction-limit/byid/:id
 */
module.exports.getById = async (req, res) => {
  try {
    const { id } = req.params;
    if (!id) return res.badRequest('Transaction limit ID is required');

    const limit = await merchantTransactionLimitService.findById(id);
    if (!limit) return res.notFound('Transaction limit not found');

    return res.success(limit, 'Transaction limit fetched successfully');
  } catch (error) {
    console.error('Error fetching transaction limit:', error);
    return res.internalError('Failed to fetch transaction limit', { details: error.message });
  }
};

/**
 * Get transaction limit by merchant ID
 * @route GET /api/merchant-transaction-limit/by-merchant/:merchantId
 */
module.exports.getByMerchantId = async (req, res) => {
  try {
    const { merchantId } = req.params;
    console.log('[TransactionLimit] getByMerchantId called with merchantId:', merchantId);
    
    if (!merchantId) return res.badRequest('Merchant ID is required');

    const limit = await merchantTransactionLimitService.findByMerchantId(merchantId);
    console.log('[TransactionLimit] findByMerchantId result:', limit);
    
    if (!limit) return res.notFound('Transaction limit not found for this merchant');

    return res.success(limit, 'Transaction limit fetched successfully');
  } catch (error) {
    console.error('[TransactionLimit] Error fetching transaction limit:', error);
    return res.internalError('Failed to fetch transaction limit', { details: error.message });
  }
};


/**
 * Create new transaction limit
 * @route POST /api/merchant-transaction-limit/create
 */
module.exports.create = async (req, res) => {
  try {
    const { mid, merchant_id, velocity_mapping, per_transaction_limits } = req.body;

    // Validation
    if (!mid || !mid.trim()) {
      return res.badRequest('Merchant ID (mid) is required');
    }
    if (!merchant_id) {
      return res.badRequest('Merchant ObjectId (merchant_id) is required');
    }

    // Check if limit already exists
    const existing = await merchantTransactionLimitService.findByMerchantId(mid);
    if (existing) {
      return res.badRequest('Transaction limit already exists for this merchant');
    }

    const created = await merchantTransactionLimitService.create({
      mid: mid.trim(),
      merchant_id,
      velocity_mapping: velocity_mapping || {},
      per_transaction_limits: per_transaction_limits || {},
      is_active: true,
      created_by: req.user?.id,
      created_by_name: req.user?.first_name
    });

    return res.created(created, 'Transaction limit created successfully');
  } catch (error) {
    console.error('Error creating transaction limit:', error);
    return res.internalError('Failed to create transaction limit', { details: error.message });
  }
};

/**
 * Update transaction limit by ID
 * @route PUT /api/merchant-transaction-limit/update/:id
 */
module.exports.update = async (req, res) => {
  try {
    const { id } = req.params;
    const updateData = req.body;

    if (!id) return res.badRequest('Transaction limit ID is required');

    const updated = await merchantTransactionLimitService.update(id, {
      ...updateData,
      updated_by: req.user?.id,
      updated_by_name: req.user?.first_name
    });

    if (!updated) return res.notFound('Transaction limit not found');

    return res.success(updated, 'Transaction limit updated successfully');
  } catch (error) {
    console.error('Error updating transaction limit:', error);
    return res.internalError('Failed to update transaction limit', { details: error.message });
  }
};

/**
 * Update transaction limit by merchant ID
 * @route PUT /api/merchant-transaction-limit/update-by-merchant/:merchantId
 */
module.exports.updateByMerchantId = async (req, res) => {
  try {
    const { merchantId } = req.params;
    const updateData = req.body;

    if (!merchantId) return res.badRequest('Merchant ID is required');

    // Fetch merchant to get the actual mid (merchant code)
    const MerchantModel = require('../models/merchant');
    const merchant = await MerchantModel.findById(merchantId).select('mid').lean();
    
    if (!merchant) return res.notFound('Merchant not found');

    // Update with correct mid from merchant record
    const updated = await merchantTransactionLimitService.updateByMerchantId(merchantId, {
      ...updateData,
      mid: merchant.mid, // Use actual merchant mid, not the ObjectId
      merchant_id: merchantId, // Keep merchant_id as ObjectId reference
      updated_by: req.user?.id,
      updated_by_name: req.user?.first_name
    });

    if (!updated) return res.notFound('Transaction limit not found for this merchant');

    return res.success(updated, 'Transaction limit updated successfully');
  } catch (error) {
    console.error('Error updating transaction limit:', error);
    return res.internalError('Failed to update transaction limit', { details: error.message });
  }
};

/**
 * Delete transaction limit (soft delete)
 * @route DELETE /api/merchant-transaction-limit/delete/:id
 */
module.exports.delete = async (req, res) => {
  try {
    const { id } = req.params;
    if (!id) return res.badRequest('Transaction limit ID is required');

    const deleted = await merchantTransactionLimitService.delete(id);
    if (!deleted) return res.notFound('Transaction limit not found');

    return res.success(deleted, 'Transaction limit deleted successfully');
  } catch (error) {
    console.error('Error deleting transaction limit:', error);
    return res.internalError('Failed to delete transaction limit', { details: error.message });
  }
};

/**
 * Get velocity mapping for a merchant
 * @route GET /api/merchant-transaction-limit/velocity-mapping/:merchantId
 */
module.exports.getVelocityMapping = async (req, res) => {
  try {
    const { merchantId } = req.params;
    if (!merchantId) return res.badRequest('Merchant ID is required');

    const velocityMapping = await merchantTransactionLimitService.getVelocityMapping(merchantId);
    if (!velocityMapping) return res.notFound('Velocity mapping not found');

    return res.success(velocityMapping, 'Velocity mapping fetched successfully');
  } catch (error) {
    console.error('Error fetching velocity mapping:', error);
    return res.internalError('Failed to fetch velocity mapping', { details: error.message });
  }
};

/**
 * Update velocity mapping for a merchant
 * @route PUT /api/merchant-transaction-limit/velocity-mapping/:merchantId
 */
module.exports.updateVelocityMapping = async (req, res) => {
  try {
    const { merchantId } = req.params;
    const velocityData = req.body;

    if (!merchantId) return res.badRequest('Merchant ID is required');
    if (!velocityData || Object.keys(velocityData).length === 0) {
      return res.badRequest('Velocity mapping data is required');
    }

    const updated = await merchantTransactionLimitService.updateVelocityMapping(merchantId, velocityData);
    if (!updated) return res.notFound('Transaction limit not found for this merchant');

    return res.success(updated, 'Velocity mapping updated successfully');
  } catch (error) {
    console.error('Error updating velocity mapping:', error);
    return res.internalError('Failed to update velocity mapping', { details: error.message });
  }
};

/**
 * Get per-transaction limits for a merchant
 * @route GET /api/merchant-transaction-limit/per-transaction-limits/:merchantId
 */
module.exports.getPerTransactionLimits = async (req, res) => {
  try {
    const { merchantId } = req.params;
    if (!merchantId) return res.badRequest('Merchant ID is required');

    const limits = await merchantTransactionLimitService.getPerTransactionLimits(merchantId);
    if (!limits) return res.notFound('Per-transaction limits not found');

    return res.success(limits, 'Per-transaction limits fetched successfully');
  } catch (error) {
    console.error('Error fetching per-transaction limits:', error);
    return res.internalError('Failed to fetch per-transaction limits', { details: error.message });
  }
};

/**
 * Update per-transaction limits for a merchant
 * @route PUT /api/merchant-transaction-limit/per-transaction-limits/:merchantId
 */
module.exports.updatePerTransactionLimits = async (req, res) => {
  try {
    const { merchantId } = req.params;
    const limitsData = req.body;

    if (!merchantId) return res.badRequest('Merchant ID is required');
    if (!limitsData || Object.keys(limitsData).length === 0) {
      return res.badRequest('Per-transaction limits data is required');
    }

    const updated = await merchantTransactionLimitService.updatePerTransactionLimits(merchantId, limitsData);
    if (!updated) return res.notFound('Transaction limit not found for this merchant');

    return res.success(updated, 'Per-transaction limits updated successfully');
  } catch (error) {
    console.error('Error updating per-transaction limits:', error);
    return res.internalError('Failed to update per-transaction limits', { details: error.message });
  }
};
