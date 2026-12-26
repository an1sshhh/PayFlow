const Merchant = require('../models/merchant');
const CronJob = require('../models/cron_job');
const SchedulerJourneyLog = require('../models/scheduler_journey_log');
const SFTPService = require('../services/sftp.service');
const path = require('path');

/**
 * Validate cron expression format
 * @param {string} cronExpr - Cron expression
 * @returns {boolean} Is valid
 */
const isValidCronExpression = (cronExpr) => {
  if (!cronExpr || typeof cronExpr !== 'string') return false;
  const parts = cronExpr.trim().split(/\s+/);
  return parts.length === 5 || parts.length === 6;
};

/**
 * GET /api/merchant/:merchantId/pgp-decryption
 * Get PGP decryption configuration for a merchant
 */
exports.getPgpDecryption = async (req, res) => {
  try {
    const { merchantId } = req.params;
    
    const merchant = await Merchant.findById(merchantId)
      .select('name pgpDecryption')
      .lean();
    
    if (!merchant) {
      return res.status(404).json({
        status: false,
        message: 'Merchant not found'
      });
    }
    
    // Build clean config structure without duplicate nested passphrase
    const pgpData = merchant.pgpDecryption || {};
    const cleanConfig = {
      sourceSftp: pgpData.sourceSftp || {},
      destinationSftp: pgpData.destinationSftp || {},
      pgpDecryption: {
        // Use root-level passphrase and privateKey (not nested duplicate)
        passphrase: pgpData.passphrase || '',
        privateKey: pgpData.privateKey || ''
      }
    };
    

    
    return res.status(200).json({
      status: true,
      message: 'PGP decryption configuration retrieved successfully',
      data: cleanConfig
    });
  } catch (error) {
    console.error('❌ Error fetching PGP decryption config:', error);
    return res.status(500).json({
      status: false,
      message: error.message || 'Failed to fetch configuration'
    });
  }
};

/**
 * PUT /api/merchant/:merchantId/pgp-decryption
 * Update PGP decryption configuration for a merchant
 * Accepts simplified payload with sourceSftp, destinationSftp, and pgpDecryption
 */
exports.updatePgpDecryption = async (req, res) => {
  try {
    const { merchantId } = req.params;
    const { sourceSftp, destinationSftp, pgpDecryption } = req.body;
    
    
    // Validate source SFTP
    if (sourceSftp) {
      if (!sourceSftp.host || !sourceSftp.username || !sourceSftp.remotePath) {
        return res.status(400).json({
          status: false,
          message: 'Source SFTP: host, username, and remote path are required'
        });
      }
      
      if (!sourceSftp.password || sourceSftp.password.includes('•')) {
        return res.status(400).json({
          status: false,
          message: 'Source SFTP password is required and must be re-entered'
        });
      }
    }
    
    // Validate destination SFTP
    if (destinationSftp) {
      if (!destinationSftp.host || !destinationSftp.username || !destinationSftp.remotePath) {
        return res.status(400).json({
          status: false,
          message: 'Destination SFTP: host, username, and remote path are required'
        });
      }
      
      if (!destinationSftp.password || destinationSftp.password.includes('•')) {
        return res.status(400).json({
          status: false,
          message: 'Destination SFTP password is required and must be re-entered'
        });
      }
    }
    
    // Validate PGP Configuration
    if (pgpDecryption) {
      if (!pgpDecryption.privateKey || !pgpDecryption.privateKey.trim() || 
          pgpDecryption.privateKey.includes('•')) {
        return res.status(400).json({
          status: false,
          message: 'PGP private key is required and must be re-entered'
        });
      }
    }
    
    // Build update object matching the actual database schema
    // Root level: privateKey, passphrase (main PGP keys)
    // Nested: sourceSftp, destinationSftp, pgpDecryption (per-environment settings)
    const updateData = {
      'pgpDecryption.sourceSftp': sourceSftp || {},
      'pgpDecryption.destinationSftp': destinationSftp || {}
    };
    
    // Add PGP keys at root level
    if (pgpDecryption) {
      if (pgpDecryption.privateKey) {
        updateData['pgpDecryption.privateKey'] = pgpDecryption.privateKey;
      }
      if (pgpDecryption.passphrase) {
        updateData['pgpDecryption.passphrase'] = pgpDecryption.passphrase;
      }
    }
    
 
    
    // Fetch the old document before update for audit logging
    const oldMerchant = await Merchant.findById(merchantId).lean();

    // Update merchant configuration
    const merchant = await Merchant.findByIdAndUpdate(
      merchantId,
      { $set: updateData },
      { new: true, runValidators: true, select: 'pgpDecryption name email' }
    );
    
    if (!merchant) {
      return res.status(404).json({
        status: false,
        message: 'Merchant not found'
      });
    }
    
    // Create audit log entry
    if (typeof merchant.logs === 'function') {
      merchant._original = oldMerchant || {};
      // Build newDocData with proper nested structure (not dot-notation) for accurate diff
      merchant.newDocData = {
        pgpDecryption: {
          ...(oldMerchant?.pgpDecryption || {}),
          ...(sourceSftp ? { sourceSftp } : {}),
          ...(destinationSftp ? { destinationSftp } : {}),
          ...(pgpDecryption?.privateKey ? { privateKey: pgpDecryption.privateKey } : {}),
          ...(pgpDecryption?.passphrase ? { passphrase: pgpDecryption.passphrase } : {}),
        }
      };

      merchant.logs({
        req,
        module_label: 'PGP Decryption',
        action: 'Update',
        action_description: `Updated PGP Decryption configuration for merchant: ${merchant.name || merchantId}`,
        created_by_id: req.user?.id || '',
        created_by_name: req.user?.first_name || req.user?.name || '',
        user_role: req.user?.role || '',
      }).catch(err => console.error('updatePgpDecryption audit log failed:', err.message));
    }

    return res.status(200).json({
      status: true,
      message: 'PGP decryption configuration updated successfully',
      data: {
        sourceSftp: merchant.pgpDecryption?.sourceSftp,
        destinationSftp: merchant.pgpDecryption?.destinationSftp,
        pgpDecryption: {
          passphrase: merchant.pgpDecryption?.passphrase,
          privateKey: merchant.pgpDecryption?.privateKey
        }
      }
    });
  } catch (error) {
    console.error('❌ Error updating PGP decryption config:', error);
    return res.status(500).json({
      status: false,
      message: error.message || 'Failed to update configuration'
    });
  }
};

/**
 * POST /api/merchant/:merchantId/pgp-decryption/manual-run
 * Trigger manual PGP decryption execution
 */
exports.manualRunPgpDecryption = async (req, res) => {
  try {
    const { merchantId } = req.params;
    
    
    const merchant = await Merchant.findById(merchantId)
      .select('name pgpDecryption')
      .lean();
    
    if (!merchant) {
      return res.status(404).json({
        status: false,
        message: 'Merchant not found'
      });
    }
    
    if (!merchant.pgpDecryption?.sourceSftp?.host) {
      return res.status(400).json({
        status: false,
        message: 'PGP Decryption is not configured for this merchant'
      });
    }
    
    // Execute PGP decryption using the new service
    const PGPDecryptionService = require('../services/pgp-decryption.service');
    const pgpService = new PGPDecryptionService();
    
    // Execute asynchronously (fire and forget for quick response)
    const executeAsync = async () => {
      try {
         await pgpService.execute(merchantId);
      } catch (error) {
      }
    };
    
    // Start execution in background
    setImmediate(() => {
      executeAsync().catch(err => {
        console.error('❌ Async PGP execution error:', err);
      });
    });
    
    return res.status(200).json({
      status: true,
      message: 'PGP decryption execution triggered successfully',
      data: {
        merchantId: merchantId,
        merchantName: merchant.name,
        triggeredAt: new Date().toISOString(),
        status: 'initiated'
      }
    });
  } catch (error) {
    console.error('❌ Error triggering manual PGP execution:', error);
    return res.status(500).json({
      status: false,
      message: error.message || 'Failed to trigger execution'
    });
  }
};

/**
 * POST /api/merchant/:merchantId/pgp-decryption/validate-key
 * Validate PGP private key
 */
exports.validatePgpKey = async (req, res) => {
  try {
    const { merchantId } = req.params;
    const { privateKey, passphrase } = req.body;
    
    if (!privateKey) {
      return res.status(400).json({
        status: false,
        message: 'Private key is required'
      });
    }
    
    // Validate PGP key format
    if (!privateKey.includes('BEGIN PGP PRIVATE KEY')) {
      return res.status(400).json({
        status: false,
        message: 'Invalid PGP private key format'
      });
    }
    
    // Try to parse the key (basic validation)
    try {
      // In production, you would use openpgp library to validate the key
      const openpgp = require('openpgp');
      
      const pgpKey = await openpgp.readPrivateKey({ armoredKey: privateKey });
      
      if (passphrase) {
        await openpgp.decryptKey({
          privateKey: pgpKey,
          passphrase: passphrase
        });
      }
      
      return res.status(200).json({
        status: true,
        message: 'PGP private key is valid',
        data: {
          keyId: pgpKey.getKeyID().toHex(),
          userId: pgpKey.getPrimaryUser()?.user?.userID?.userID || 'Unknown'
        }
      });
    } catch (keyError) {
      return res.status(400).json({
        status: false,
        message: 'Invalid PGP key or incorrect passphrase: ' + keyError.message
      });
    }
  } catch (error) {
    console.error('❌ PGP key validation error:', error);
    return res.status(500).json({
      status: false,
      message: error.message || 'Failed to validate PGP key'
    });
  }
};

/**
 * POST /api/merchant/:merchantId/pgp/test-source
 * Test source SFTP connection
 */
exports.testSourceSftpV2 = async (req, res) => {
  try {
    const { merchantId } = req.params;
    const { host, port, username, password } = req.body;
    
    const sftp = new SFTPService();
    const result = await sftp.testConnection({
      host,
      port: port || 22,
      username,
      password
    });
    
    return res.status(200).json({
      status: true,
      message: 'Source SFTP connection successful',
      data: result
    });
  } catch (error) {
    console.error('❌ Source SFTP test error:', error);
    return res.status(500).json({
      status: false,
      message: error.message || 'Source SFTP connection test failed'
    });
  }
};

/**
 * POST /api/merchant/:merchantId/pgp/test-destination
 * Test destination SFTP connection
 */
exports.testDestinationSftpV2 = async (req, res) => {
  try {
    const { merchantId } = req.params;
    const { host, port, username, password } = req.body;
    
    const sftp = new SFTPService();
    const result = await sftp.testConnection({
      host,
      port: port || 22,
      username,
      password
    });
    
    return res.status(200).json({
      status: true,
      message: 'Destination SFTP connection successful',
      data: result
    });
  } catch (error) {
    console.error('❌ Destination SFTP test error:', error);
    return res.status(500).json({
      status: false,
      message: error.message || 'Destination SFTP connection test failed'
    });
  }
};

/**
 * GET /api/merchant/:merchantId/pgp/logs
 * Retrieve execution logs for PGP decryption (v2 endpoint)
 */
exports.getPgpExecutionLogsV2 = async (req, res) => {
  try {
    const { merchantId } = req.params;
    const { limit = 50, skip = 0 } = req.query;
    
    // Find jobs for this merchant
    const query = { merchant_id: merchantId };
    
    const jobs = await CronJob.find(query)
      .sort({ job_date: -1 })
      .limit(parseInt(limit))
      .skip(parseInt(skip))
      .lean();
    
    if (jobs.length === 0) {
      return res.status(200).json({
        status: true,
        message: 'No execution logs found',
        data: []
      });
    }
    
    // Get journey logs for these jobs
    const jobIds = jobs.map(j => j._id);
    const journeyLogs = await SchedulerJourneyLog.find({
      job_id: { $in: jobIds }
    }).lean();
    
    // Group logs by job
    const enrichedJobs = jobs.map(job => ({
      ...job,
      journeyLogs: journeyLogs.filter(log => log.job_id.toString() === job._id.toString())
    }));
    
    return res.status(200).json({
      status: true,
      message: 'Execution logs retrieved successfully',
      data: enrichedJobs
    });
  } catch (error) {
    console.error('❌ Error fetching execution logs:', error);
    return res.status(500).json({
      status: false,
      message: error.message || 'Failed to fetch execution logs'
    });
  }
};

/**
 * POST /api/merchant/:merchantId/pgp/manual-run
 * Trigger manual PGP decryption execution (v2 endpoint)
 */
exports.manualRunPgpDecryptionV2 = async (req, res) => {
  try {
    const { merchantId } = req.params;
        
    const merchant = await Merchant.findById(merchantId)
      .select('name pgpDecryption')
      .lean();
    
    if (!merchant) {
      return res.status(404).json({
        status: false,
        message: 'Merchant not found'
      });
    }
    
    if (!merchant.pgpDecryption?.sourceSftp?.host) {
      return res.status(400).json({
        status: false,
        message: 'PGP Decryption is not configured for this merchant'
      });
    }
    
    // Execute PGP decryption using the new service
    const PGPDecryptionService = require('../services/pgp-decryption.service');
    const pgpService = new PGPDecryptionService();
    
    // Execute asynchronously (fire and forget for quick response)
    const executeAsync = async () => {
      try {
        await pgpService.execute(merchantId);
      } catch (error) {
      }
    };
    
    // Start execution in background
    setImmediate(() => {
      executeAsync().catch(err => {
        console.error('❌ Async PGP execution error:', err);
      });
    });
    
    return res.status(200).json({
      status: true,
      message: 'PGP decryption execution triggered successfully',
      data: {
        merchantId: merchantId,
        merchantName: merchant.name,
        triggeredAt: new Date().toISOString(),
        status: 'initiated'
      }
    });
  } catch (error) {
    console.error('❌ Error triggering manual PGP execution:', error);
    return res.status(500).json({
      status: false,
      message: error.message || 'Failed to trigger execution'
    });
  }
};

/**
 * POST /api/merchant/pgp-decryption/test-service
 * Test the PGP decryption service (without merchant ID - auto-detects)
 */
exports.testPgpService = async (req, res) => {
  try {
    
    // Import and test the service
    const PGPDecryptionService = require('../services/pgp-decryption.service');
    const pgpService = new PGPDecryptionService();
    
    // Run a dry test across ALL merchants with PGP config
    const result = await pgpService.executeAll();
    
    return res.status(200).json({
      status: true,
      message: 'PGP decryption service test completed',
      data: {
        merchantsProcessed: result.length,
        results: result,
        testedAt: new Date().toISOString()
      }
    });
  } catch (error) {
    return res.status(500).json({
      status: false,
      message: error.message || 'PGP service test failed',
      error: error.message
    });
  }
};

/**
 * GET /api/merchant/:merchantId/pgp-decryption/logs
 * Retrieve execution logs for PGP decryption
 */
exports.getPgpExecutionLogs = async (req, res) => {
  try {
    const { merchantId } = req.params;
    const { limit = 50, skip = 0, status = null } = req.query;
    
    // Find jobs for this merchant
    const query = { merchant_id: merchantId };
    
    const jobs = await CronJob.find(query)
      .sort({ job_date: -1 })
      .limit(parseInt(limit))
      .skip(parseInt(skip))
      .lean();
    
    if (jobs.length === 0) {
      return res.status(200).json({
        status: true,
        message: 'No execution logs found',
        data: []
      });
    }
    
    // Get journey logs for these jobs
    const jobIds = jobs.map(j => j._id);
    const journeyLogs = await SchedulerJourneyLog.find({
      job_id: { $in: jobIds }
    }).lean();
    
    // Group logs by job
    const enrichedJobs = jobs.map(job => ({
      ...job,
      journeyLogs: journeyLogs.filter(log => log.job_id.toString() === job._id.toString())
    }));
    
    return res.status(200).json({
      status: true,
      message: 'Execution logs retrieved successfully',
      data: enrichedJobs
    });
  } catch (error) {
    console.error('❌ Error fetching execution logs:', error);
    return res.status(500).json({
      status: false,
      message: error.message || 'Failed to fetch execution logs'
    });
  }
};
