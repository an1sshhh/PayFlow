/**
 * PGP Decryption Job Handler
 * 
 * This handler integrates with the scheduler framework to execute PGP decryption
 * tasks for merchants. It uses the internal PGP decryption service instead of
 * the external scheduler process.
 * 
 * Flow:
 * 1. Load merchant configuration from database
 * 2. Execute PGP decryption service workflow
 * 3. Return results to scheduler framework
 */

const Merchant = require('../../../../models/merchant');
const PGPDecryptionService = require('../../../../services/pgp-decryption.service');

/**
 * Get merchant options for PGP Decryption job
 * This method provides the list of merchants with PGP configuration for the UI dropdown
 */
async function getMerchantOptions() {
  try {
    // Find merchants that have PGP configuration
    const merchants = await Merchant.find({
      'pgpDecryption.sourceSftp.host': { $exists: true, $ne: '' }
    })
    .select('_id name pgpDecryption.sourceSftp.host pgpDecryption.destinationSftp.host')
    .lean();

    // Format for scheduler UI dropdown
    return merchants.map(merchant => ({
      value: merchant._id.toString(),
      label: `${merchant.name} (${merchant.pgpDecryption?.sourceSftp?.host || 'No Host'})`,
      merchantId: merchant._id.toString(),
      merchantName: merchant.name
    }));
  } catch (error) {
    console.error('Error fetching PGP merchants:', error.message);
    return [];
  }
}

/**
 * PGP Decryption Handler Function
 * Invoked by the scheduler with (payload, step) signature
 * 
 * @param {object} payload - Job configuration passed by scheduler
 * @param {object} step - Step recorder for audit trail
 */
async function pgpDecryptionHandler(payload, step) {
  try {    
    // Extract merchant ID from payload
    const merchantId = payload.merchantId || payload.merchant_id;
    
    // Initialize PGP Decryption Service
    const pgpService = new PGPDecryptionService();
    
    if (merchantId) {
      // ─── Single merchant mode ───
      const merchant = await Merchant.findById(merchantId)
        .select('name pgpDecryption')
        .lean();
      
      if (!merchant) {
        throw new Error(`Merchant not found: ${merchantId}`);
      }
      
      if (!merchant.pgpDecryption?.sourceSftp?.host) {
        step.skip('Execute PGP Decryption', 'PGP Decryption is not configured for this merchant');
        return {
          status: 'skipped',
          message: 'PGP Decryption is not configured for this merchant',
          merchantId: merchant._id,
          merchantName: merchant.name
        };
      }
      
      step.success('Validate Merchant Configuration', { 
        merchantId: merchant._id, 
        merchantName: merchant.name 
      });

      step.success('Initialize PGP Service', {
        serviceName: 'PGPDecryptionService',
        version: '2.0'
      });
      
      
      const result = await pgpService.execute(merchantId);
      
      step.success('Execute PGP Decryption Workflow', {
        status: result.status,
        message: result.message,
        filesProcessed: result.filesProcessed || 0
      });
      
      
      return {
        status: result.status,
        message: result.message,
        merchantId: result.merchantId,
        merchantName: result.merchantName,
        jobId: result.jobId,
        filesProcessed: result.filesProcessed || 0,
        successCount: result.successCount || 0,
        failureCount: result.failureCount || 0,
        executedAt: result.executedAt
      };
    } else {
      // ─── All merchants mode ───      
      step.success('Initialize PGP Service', {
        serviceName: 'PGPDecryptionService',
        version: '2.0',
        mode: 'all-merchants'
      });
      
      
      const results = await pgpService.executeAll();
      
      const completed = results.filter(r => r.status === 'completed' || r.status === 'partial').length;
      const failed = results.filter(r => r.status === 'failed').length;
      const skipped = results.filter(r => r.status === 'skipped').length;
      
      step.success('Execute PGP Decryption Workflow', {
        totalMerchants: results.length,
        completed,
        failed,
        skipped
      });
      
    
      return {
        status: failed > 0 ? 'partial' : 'completed',
        message: `Processed ${results.length} merchant(s): ${completed} succeeded, ${failed} failed, ${skipped} skipped`,
        totalMerchants: results.length,
        completedCount: completed,
        failedCount: failed,
        skippedCount: skipped,
        results: results,
        executedAt: new Date().toISOString()
      };
    }
    
  } catch (error) {
    if (step && typeof step.fail === 'function') {
      step.fail('PGP Decryption Execution', error);
    }
    
    return {
      status: 'failed',
      message: error.message,
      merchantId: payload.merchantId || payload.merchant_id,
      error: error.message,
      executedAt: new Date().toISOString()
    };
  }
}

// Export both the handler function and merchant options function
module.exports = pgpDecryptionHandler;
module.exports.getMerchantOptions = getMerchantOptions;
