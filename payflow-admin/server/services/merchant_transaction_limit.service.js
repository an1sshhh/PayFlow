const MerchantTransactionLimit = require('../models/merchant_transaction_limit');
const mongoose = require('mongoose');
const ApiError = require('../core/ApiError');

class MerchantTransactionLimitService {
  /**
   * Find transaction limits with pagination and filters
   */
  async findWithPagination(filters = {}, page = 1, limit = 10, sortby = 'createdAt', sortdirection = -1) {
    const query = this._buildFilters(filters);
    const skip = (page - 1) * limit;

    const [items, total] = await Promise.all([
      MerchantTransactionLimit.find(query)
        .sort({ [sortby]: sortdirection, _id: sortdirection })
        .skip(skip)
        .limit(limit)
        .lean(),
      MerchantTransactionLimit.countDocuments(query)
    ]);

    return { items, total, totalPages: Math.ceil(total / limit), currentPage: page };
  }

  /**
   * Find single transaction limit by ID
   */
  async findById(id) {
    if (!mongoose.Types.ObjectId.isValid(id)) return null;
    return MerchantTransactionLimit.findById(id).lean();
  }

  /**
   * Find transaction limit by merchant ID (mid or merchant_id)
   */

  /**
   * Find transaction limit by merchant ID (mid or merchant_id)
   */
  async findByMerchantId(merchantId) {
    if (!merchantId) return null;
    
    console.log('[MerchantTransactionLimitService] findByMerchantId called with:', merchantId);
    
    // Always search by merchant_id first (ObjectId - the unique identifier)
    if (mongoose.Types.ObjectId.isValid(merchantId)) {
      let limit = await MerchantTransactionLimit.findOne({ merchant_id: merchantId }).lean();
      console.log('[MerchantTransactionLimitService] Search by merchant_id result:', limit ? 'FOUND' : 'NOT_FOUND');
      if (limit) return limit;
    }
    
    // Fallback: try by mid (string code)
    let limit = await MerchantTransactionLimit.findOne({ mid: merchantId }).lean();
    console.log('[MerchantTransactionLimitService] Search by mid result:', limit ? 'FOUND' : 'NOT_FOUND');
    
    if (limit) {
      console.log('[MerchantTransactionLimitService] Document found:', {
        _id: limit._id,
        mid: limit.mid,
        merchant_id: limit.merchant_id,
        has_velocity_mapping: !!limit.velocity_mapping,
        has_per_transaction_limits: !!limit.per_transaction_limits
      });
    }
    
    return limit;
  }

  /**
   * Create new transaction limit
   */
  async create(data) {
    const transactionLimit = new MerchantTransactionLimit(data);
    return transactionLimit.save();
  }

  /**
   * Update transaction limit by ID
   */
  async update(id, data) {
    if (!mongoose.Types.ObjectId.isValid(id)) return null;
    return MerchantTransactionLimit.findByIdAndUpdate(id, data, { new: true }).lean();
  }

  /**
   * Update transaction limit by merchant ID (UPSERT)
   * CRITICAL: Always searches by merchant_id ObjectId, which has unique constraint
   * This ensures ONE record per merchant, updates don't create duplicates
   */
  async updateByMerchantId(merchantId, data) {
    if (!merchantId) return null;
    
    console.log('[MerchantTransactionLimitService] updateByMerchantId called with merchantId:', merchantId, 'data keys:', Object.keys(data));
    
    // ALWAYS search and update by merchant_id ObjectId (this is the unique identifier)
    // This prevents duplicate records for the same merchant
    if (!mongoose.Types.ObjectId.isValid(merchantId)) {
      console.error('[MerchantTransactionLimitService] Invalid ObjectId format:', merchantId);
      return null;
    }
    
    try {
      // Use merchant_id for upsert (unique constraint prevents duplicates)
      const updated = await MerchantTransactionLimit.findOneAndUpdate(
        { merchant_id: merchantId },  // Search by ObjectId (unique)
        data,
        { new: true, upsert: true }   // upsert: create if not found, update if found
      ).lean();

      console.log('[MerchantTransactionLimitService] Update result:', updated ? 'SUCCESS' : 'FAILED');
      
      if (updated) {
        console.log('[MerchantTransactionLimitService] Document after update:', {
          _id: updated._id,
          mid: updated.mid,
          merchant_id: updated.merchant_id,
          has_velocity_mapping: !!updated.velocity_mapping,
          has_per_transaction_limits: !!updated.per_transaction_limits,
          updatedAt: updated.updatedAt
        });
      }

      return updated;
    } catch (error) {
      console.error('[MerchantTransactionLimitService] Error in updateByMerchantId:', error.message);
      throw error;
    }
  }

  /**
   * Delete transaction limit (soft delete)
   */
  async delete(id) {
    if (!mongoose.Types.ObjectId.isValid(id)) return null;
    return MerchantTransactionLimit.findByIdAndUpdate(
      id,
      { is_active: false },
      { new: true }
    ).lean();
  }

  /**
   * Deactivate all limits for a merchant
   */
  async deactivateForMerchant(merchantId) {
    if (!merchantId) return null;

    return MerchantTransactionLimit.updateMany(
      { $or: [{ mid: merchantId }, { merchant_id: merchantId }] },
      { is_active: false }
    );
  }

  /**
   * Check if merchant has active limits
   */
  async hasActiveLimits(merchantId) {
    if (!merchantId) return false;

    const exists = await MerchantTransactionLimit.findOne({
      $or: [{ mid: merchantId }, { merchant_id: merchantId }],
      is_active: true
    }).lean();

    return !!exists;
  }

  /**
   * Get velocity mapping for a merchant
   */
  async getVelocityMapping(merchantId) {
    const limit = await this.findByMerchantId(merchantId);
    return limit?.velocity_mapping || null;
  }

  /**
   * Get per-transaction limits for a merchant
   */
  async getPerTransactionLimits(merchantId) {
    const limit = await this.findByMerchantId(merchantId);
    return limit?.per_transaction_limits || null;
  }

  /**
   * Update velocity mapping for a merchant
   */
  async updateVelocityMapping(merchantId, velocityData) {
    return this.updateByMerchantId(merchantId, { velocity_mapping: velocityData });
  }

  /**
   * Update per-transaction limits for a merchant
   */
  async updatePerTransactionLimits(merchantId, limitsData) {
    return this.updateByMerchantId(merchantId, { per_transaction_limits: limitsData });
  }

  /**
   * Build MongoDB query filters from request body
   * @private
   */
  _buildFilters(rawFilters = {}) {
    const filters = { is_active: true };

    if (rawFilters.mid?.trim()) {
      filters.mid = rawFilters.mid.trim();
    }

    if (rawFilters.merchant_id) {
      if (mongoose.Types.ObjectId.isValid(rawFilters.merchant_id)) {
        filters.merchant_id = rawFilters.merchant_id;
      }
    }

    if (rawFilters.from_date || rawFilters.to_date) {
      filters.createdAt = {};
      if (rawFilters.from_date) filters.createdAt.$gte = new Date(rawFilters.from_date);
      if (rawFilters.to_date) filters.createdAt.$lte = new Date(rawFilters.to_date);
    }

    return filters;
  }
}

module.exports = new MerchantTransactionLimitService();
