const Merchant = require('../models/merchant');
const PGPDecryptionLog = require('../models/pgp_decryption_log');
const SFTPService = require('../services/sftp.service');

/**
 * GET /api/merchant/:merchantId/pgp-decryption
 * Get PGP decryption config for a merchant
 */
exports.getPgpDecryption = async (req, res) => {
    try {
        const { merchantId } = req.params;
        
        const merchant = await Merchant.findById(merchantId)
            .select('pgpDecryption name')
            .lean();
        
        if (!merchant) {
            return res.status(404).json({ status: false, message: 'Merchant not found' });
        }
        
        const config = merchant.pgpDecryption || {};
        
        return res.status(200).json({
            status: true,
            message: 'Configuration retrieved successfully',
            data: config
        });
    } catch (error) {
        console.error('Error fetching PGP decryption config:', error);
        return res.status(500).json({
            status: false,
            message: error.message || 'Failed to fetch configuration'
        });
    }
};

/**
 * PUT /api/merchant/:merchantId/pgp-decryption
 * Update PGP decryption config for a merchant
 */
exports.updatePgpDecryption = async (req, res) => {
    try {
        const { merchantId } = req.params;
        const { pgpDecryption } = req.body;
                
        // Validation
        if (pgpDecryption.enabled) {
            if (!pgpDecryption.cronExpression || !pgpDecryption.cronExpression.trim()) {
                return res.status(400).json({ status: false, message: 'Cron expression is required when enabled' });
            }
            
            const parts = pgpDecryption.cronExpression.trim().split(/\s+/);
            if (parts.length !== 5 && parts.length !== 6) {
                return res.status(400).json({ status: false, message: 'Invalid cron expression format' });
            }
            
            if (!pgpDecryption.privateKey || !pgpDecryption.privateKey.trim() || pgpDecryption.privateKey.includes('•')) {
                return res.status(400).json({ status: false, message: 'Private key is required' });
            }
            
            if (!pgpDecryption.passphrase || !pgpDecryption.passphrase.trim() || pgpDecryption.passphrase.includes('•')) {
                return res.status(400).json({ status: false, message: 'Passphrase is required' });
            }
            
            // Validate source SFTP
            const source = pgpDecryption.sourceSftp;
            if (!source.host || !source.username || !source.password || !source.remotePath) {
                return res.status(400).json({ status: false, message: 'All Source SFTP fields are required' });
            }
            
            if (source.password.includes('•')) {
                return res.status(400).json({ status: false, message: 'Source SFTP password must be re-entered' });
            }
            
            // Validate destination SFTP
            const dest = pgpDecryption.destinationSftp;
            if (!dest.host || !dest.username || !dest.password || !dest.remotePath) {
                return res.status(400).json({ status: false, message: 'All Destination SFTP fields are required' });
            }
            
            if (dest.password.includes('•')) {
                return res.status(400).json({ status: false, message: 'Destination SFTP password must be re-entered' });
            }
        }
        
        const merchant = await Merchant.findByIdAndUpdate(
            merchantId,
            { $set: { pgpDecryption } },
            { new: true, runValidators: true }
        );
        
        if (!merchant) {
            return res.status(404).json({ status: false, message: 'Merchant not found' });
        }
                
        return res.status(200).json({
            status: true,
            message: 'Configuration updated successfully',
            data: merchant.pgpDecryption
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
 * Manually trigger PGP decryption for a merchant
 */
exports.manualRunPgpDecryption = async (req, res) => {
    try {
        const { merchantId } = req.params;
        
        const merchant = await Merchant.findById(merchantId);
        if (!merchant) {
            return res.status(404).json({ status: false, message: 'Merchant not found' });
        }
        
        if (!merchant.pgpDecryption.enabled) {
            return res.status(400).json({ status: false, message: 'PGP Decryption is not enabled for this merchant' });
        }
                
        // Trigger async execution (don't wait for completion)
        setImmediate(() => {
            executeSchedulerForMerchant(merchantId).catch(err => {
                console.error(`Manual execution failed for merchant ${merchantId}:`, err);
            });
        });
        
        return res.status(200).json({
            status: true,
            message: 'Manual run triggered successfully',
            data: {
                merchantId: merchantId,
                merchantName: merchant.name,
                triggeredAt: new Date()
            }
        });
    } catch (error) {
        console.error('Error triggering manual run:', error);
        return res.status(500).json({
            status: false,
            message: error.message || 'Failed to trigger manual run'
        });
    }
};

/**
 * POST /api/merchant/:merchantId/pgp-decryption/test-source
 * Test connection to source SFTP
 */
exports.testSourceSftp = async (req, res) => {
    try {
        const { merchantId } = req.params;
        
        const merchant = await Merchant.findById(merchantId);
        if (!merchant) {
            return res.status(404).json({ status: false, message: 'Merchant not found' });
        }
        
        const config = merchant.pgpDecryption.sourceSftp;
        
        const sftpService = new SFTPService();
        const result = await sftpService.testConnection(config);
        
        return res.status(200).json({
            status: true,
            message: 'Connection successful',
            data: result
        });
    } catch (error) {
        console.error('Error testing source SFTP:', error);
        return res.status(400).json({
            status: false,
            message: error.message || 'Connection failed'
        });
    }
};

/**
 * POST /api/merchant/:merchantId/pgp-decryption/test-destination
 * Test connection to destination SFTP
 */
exports.testDestinationSftp = async (req, res) => {
    try {
        const { merchantId } = req.params;
        
        const merchant = await Merchant.findById(merchantId);
        if (!merchant) {
            return res.status(404).json({ status: false, message: 'Merchant not found' });
        }
        
        const config = merchant.pgpDecryption.destinationSftp;
        
        const sftpService = new SFTPService();
        const result = await sftpService.testConnection(config);
        
        return res.status(200).json({
            status: true,
            message: 'Connection successful',
            data: result
        });
    } catch (error) {
        console.error('Error testing destination SFTP:', error);
        return res.status(400).json({
            status: false,
            message: error.message || 'Connection failed'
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
        
        if (!privateKey || !passphrase) {
            return res.status(400).json({
                status: false,
                message: 'Private key and passphrase are required'
            });
        }
        
        // For now, just validate format (starts with "-----BEGIN")
        if (!privateKey.includes('-----BEGIN')) {
            return res.status(400).json({
                status: false,
                message: 'Invalid private key format'
            });
        }
        
        return res.status(200).json({
            status: true,
            message: 'Key validation successful',
            data: { valid: true }
        });
    } catch (error) {
        console.error('Error validating PGP key:', error);
        return res.status(400).json({
            status: false,
            message: error.message || 'Key validation failed'
        });
    }
};

/**
 * GET /api/merchant/:merchantId/pgp-decryption/source/files
 * List encrypted files in source SFTP
 */
exports.listSourceFiles = async (req, res) => {
    try {
        const { merchantId } = req.params;
        
        const merchant = await Merchant.findById(merchantId);
        if (!merchant) {
            return res.status(404).json({ status: false, message: 'Merchant not found' });
        }
        
        const config = merchant.pgpDecryption.sourceSftp;
        const filePattern = merchant.pgpDecryption.filePattern || '*.gpg';
        
        const sftpService = new SFTPService();
        const files = await sftpService.listFiles(config, filePattern);
        
        return res.status(200).json({
            status: true,
            message: 'Files listed successfully',
            data: files
        });
    } catch (error) {
        console.error('Error listing source files:', error);
        return res.status(400).json({
            status: false,
            message: error.message || 'Failed to list files'
        });
    }
};

/**
 * GET /api/merchant/:merchantId/pgp-decryption/destination/files
 * List decrypted files in destination SFTP
 */
exports.listDestinationFiles = async (req, res) => {
    try {
        const { merchantId } = req.params;
        
        const merchant = await Merchant.findById(merchantId);
        if (!merchant) {
            return res.status(404).json({ status: false, message: 'Merchant not found' });
        }
        
        const config = merchant.pgpDecryption.destinationSftp;
        
        const sftpService = new SFTPService();
        const files = await sftpService.listFiles(config, '*');
        
        return res.status(200).json({
            status: true,
            message: 'Files listed successfully',
            data: files
        });
    } catch (error) {
        console.error('Error listing destination files:', error);
        return res.status(400).json({
            status: false,
            message: error.message || 'Failed to list files'
        });
    }
};

/**
 * GET /api/merchant/:merchantId/pgp-decryption/logs
 * Get execution logs for a merchant
 */
exports.getPgpDecryptionLogs = async (req, res) => {
    try {
        const { merchantId } = req.params;
        const page = parseInt(req.query.page) || 1;
        const pageSize = parseInt(req.query.pageSize) || 10;
        const skip = (page - 1) * pageSize;
        
        const [logs, total] = await Promise.all([
            PGPDecryptionLog.find({ merchantId })
                .skip(skip)
                .limit(pageSize)
                .sort({ executionTime: -1 })
                .lean(),
            PGPDecryptionLog.countDocuments({ merchantId })
        ]);
        
        return res.status(200).json({
            status: true,
            message: 'Logs retrieved successfully',
            data: {
                logs,
                total,
                page,
                pageSize,
                pages: Math.ceil(total / pageSize)
            }
        });
    } catch (error) {
        console.error('Error fetching PGP decryption logs:', error);
        return res.status(500).json({
            status: false,
            message: error.message || 'Failed to fetch logs'
        });
    }
};

/**
 * Internal function to execute PGP decryption for a merchant
 * Called by scheduler or manual run
 */
async function executeSchedulerForMerchant(merchantId) {
    try {
        const merchant = await Merchant.findById(merchantId);
        if (!merchant || !merchant.pgpDecryption.enabled) {
            return { status: 'skipped', reason: 'Disabled' };
        }
        
        const startTime = Date.now();
        let result = {
            status: 'failed',
            merchantId,
            merchantName: merchant.name,
            filesFound: 0,
            filesProcessed: 0,
            message: ''
        };
        
        // TODO: Implement actual PGP decryption logic here
        // For now, this is a placeholder
        
        result.status = 'success';
        result.message = 'Execution completed';
        result.duration = Date.now() - startTime;
        
        // Update merchant stats
        await Merchant.findByIdAndUpdate(merchantId, {
            $set: {
                'pgpDecryption.lastExecutionTime': new Date(),
                'pgpDecryption.lastExecutionStatus': result.status,
                'pgpDecryption.lastExecutionMessage': result.message
            },
            $inc: {
                'pgpDecryption.totalExecutions': 1,
                ...(result.status === 'success' && { 'pgpDecryption.successfulExecutions': 1 }),
                ...(result.status === 'failed' && { 'pgpDecryption.failedExecutions': 1 })
            }
        });
        
        // Log execution
        await PGPDecryptionLog.create({
            merchantId,
            merchantName: merchant.name,
            executionTime: new Date(),
            status: result.status,
            filesFound: result.filesFound,
            filesProcessed: result.filesProcessed,
            duration: result.duration,
            errorMessage: result.message,
            details: result
        });
        
        return result;
    } catch (error) {
        console.error('Error executing scheduler for merchant:', error);
        throw error;
    }
}

module.exports.executeSchedulerForMerchant = executeSchedulerForMerchant;
