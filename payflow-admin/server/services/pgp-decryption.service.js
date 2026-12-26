const path = require('path');
const fs = require('fs');
const Merchant = require('../models/merchant');
const CronJob = require('../models/cron_job');
const SchedulerJourneyLog = require('../models/scheduler_journey_log');
const PGPEncryptionService = require('./pgp-encryption.service');
const SFTPService = require('./sftp.service');
const SFTPDownloadService = require('./sftp-download.service');

/**
 * PGP Decryption Service
 * Handles the complete workflow of PGP file decryption and SFTP operations
 */
class PGPDecryptionService {
    constructor() {
        this.pgpService = new PGPEncryptionService();
        this.sftpService = new SFTPService();
        this.sftpDownloadService = new SFTPDownloadService();
        this.tempDir = path.join(__dirname, '../temp/pgp');
        
        // Ensure temp directory exists
        this.ensureTempDirectory();
    }

    /**
     * Ensure temporary directory exists
     */
    ensureTempDirectory() {
        try {
            if (!fs.existsSync(this.tempDir)) {
                fs.mkdirSync(this.tempDir, { recursive: true });
            }
        } catch (error) {
        }
    }

    /**
     * Execute PGP decryption workflow for ALL merchants that have PGP configured
     * @returns {Promise<Array<Object>>} Array of execution results, one per merchant
     */
    async executeAll() {

        // Find ALL merchants with PGP configuration
        const merchants = await Merchant.find(
            { 'pgpDecryption.sourceSftp.host': { $exists: true, $ne: '' } },
            { _id: 1, name: 1 }
        ).lean();

        if (!merchants || merchants.length === 0) {
            return [{
                status: 'skipped',
                message: 'No merchants with PGP decryption configured',
                executedAt: new Date().toISOString()
            }];
        }


        const results = [];
        for (const merchant of merchants) {
            try {
  
                const result = await this.execute(merchant._id.toString());
                results.push(result);
                
            } catch (merchantError) {
                console.error(`❌ Failed to process merchant ${merchant.name}:`, merchantError.message);
                results.push({
                    status: 'failed',
                    merchantId: merchant._id,
                    merchantName: merchant.name,
                    message: merchantError.message,
                    error: merchantError.message,
                    executedAt: new Date().toISOString()
                });
            }
        }
        return results;
    }

    /**
     * Execute PGP decryption workflow for a specific merchant
     * @param {string} merchantId - Merchant ID (required)
     * @returns {Promise<Object>} Execution result
     */
    async execute(merchantId) {
        let cronJob = null;
        const jobDate = new Date();
        
        try {
            // STEP 1: Load merchant configuration            
            if (!merchantId) {
                throw new Error('Merchant ID is required');
            }
            
            // Load specific merchant
            const merchant = await Merchant.findById(merchantId)
                .select('name pgpDecryption')
                .lean();
            
            if (!merchant) {
                throw new Error(`Merchant not found: ${merchantId}`);
            }
            
            const pgpConfig = merchant.pgpDecryption;
            if (!pgpConfig || !pgpConfig.sourceSftp?.host) {
                throw new Error(`PGP Decryption not configured for merchant: ${merchant.name}`);
            }
            
            // STEP 2: Create cron job record
            const formattedDate = jobDate.toISOString().split('T')[0].split('-').reverse().join('-');
            const jobName = `pgp_decrypt_${merchant._id}_${formattedDate}`;
            
            cronJob = await CronJob.create({
                name: jobName,
                job_date: jobDate,
                status: 'in_progress',
                started_at: new Date(),
                merchant_id: merchant._id
            });

            await this.logJourneyStep(cronJob._id, 'sftp_search_files', 'success', {
                log_message: `Loaded config for merchant: ${merchant.name}`,
                file_name: jobName
            });

            // STEP 3: Validate PGP configuration            
            if (!pgpConfig.privateKey) {
                throw new Error('PGP private key not configured for this merchant');
            }

            if (!pgpConfig.sourceSftp?.host) {
                throw new Error('Source SFTP configuration not found');
            }

            if (!pgpConfig.destinationSftp?.host) {
                throw new Error('Destination SFTP configuration not found');
            }

  
            await this.logJourneyStep(cronJob._id, 'sftp_search_files', 'success', {
                log_message: 'PGP configuration validated successfully'
            });

            // STEP 4: Search for encrypted files (*.gpg, *.pgp) to DECRYPT            
            const encryptedFiles = await this.findEncryptedFiles(pgpConfig.sourceSftp, jobDate);
            
            if (encryptedFiles.length === 0) {
                
                await this.logJourneyStep(cronJob._id, 'sftp_search_files', 'success', {
                    log_message: 'No encrypted files found to process'
                });

                // Update job status
                await CronJob.findByIdAndUpdate(cronJob._id, {
                    status: 'completed',
                    completed_at: new Date(),
                    metadata: { filesProcessed: 0, message: 'No files to process' }
                });

                return {
                    status: 'completed',
                    message: 'No encrypted files found to process',
                    filesProcessed: 0,
                    executedAt: new Date().toISOString()
                };
            }

            await this.logJourneyStep(cronJob._id, 'sftp_search_files', 'success', {
                log_message: `Found ${encryptedFiles.length} encrypted files to process`
            });

            // STEP 5: Process each encrypted file            
            let successCount = 0;
            let failureCount = 0;
            const processedFiles = [];

            for (const file of encryptedFiles) {
                try {                    
                    const result = await this.processEncryptedFile(
                        file, 
                        pgpConfig, 
                        cronJob._id
                    );
                    
                    if (result.success) {
                        successCount++;
                        processedFiles.push({
                            fileName: file.name,
                            status: 'success',
                            message: result.message
                        });
                    } else {
                        failureCount++;
                        processedFiles.push({
                            fileName: file.name,
                            status: 'failed',
                            error: result.error
                        });
                    }
                } catch (fileError) {
                    console.error(`   ❌ Error processing ${file.name}:`, fileError.message);
                    failureCount++;
                    
                    await this.logJourneyStep(cronJob._id, 'cleanup_files', 'failed', {
                        log_message: `Failed to process ${file.name}: ${fileError.message}`,
                        file_name: file.name,
                        error_details: fileError.message
                    });
                }
            }

            // STEP 6: Update execution statistics
            
            const executionStats = {
                totalFiles: encryptedFiles.length,
                successCount,
                failureCount,
                processedFiles
            };

            await Merchant.findByIdAndUpdate(merchant._id, {
                $set: {
                    'pgpDecryption.lastExecutionTime': new Date(),
                    'pgpDecryption.lastExecutionStatus': failureCount > 0 ? 'partial' : 'success',
                    'pgpDecryption.lastExecutionMessage': `Processed ${successCount}/${encryptedFiles.length} files successfully`
                },
                $inc: {
                    'pgpDecryption.totalExecutions': 1,
                    'pgpDecryption.successfulExecutions': failureCount === 0 ? 1 : 0,
                    'pgpDecryption.failedExecutions': failureCount > 0 ? 1 : 0
                }
            });

            // Update cron job status
            await CronJob.findByIdAndUpdate(cronJob._id, {
                status: failureCount > 0 ? 'partial' : 'completed',
                completed_at: new Date(),
                metadata: executionStats
            });

            await this.logJourneyStep(cronJob._id, 'cleanup_files', 'success', {
                log_message: `Execution completed: ${successCount} success, ${failureCount} failed`
            });

            // Clean up temp files
            this.cleanupTempFiles();

            return {
                status: failureCount > 0 ? 'partial' : 'completed',
                message: `Processed ${successCount}/${encryptedFiles.length} files successfully`,
                merchantId: merchant._id,
                merchantName: merchant.name,
                jobId: cronJob._id,
                ...executionStats,
                executedAt: new Date().toISOString()
            };

        } catch (error) {
            console.error('\n❌ PGP Decryption execution failed:', error.message);

            // Update cron job on failure
            if (cronJob) {
                await CronJob.findByIdAndUpdate(cronJob._id, {
                    status: 'failed',
                    completed_at: new Date(),
                    error_message: error.message
                });

                await this.logJourneyStep(cronJob._id, 'pgp_decryption', 'failed', {
                    log_message: `Execution failed: ${error.message}`,
                    error_details: error.message
                });
            }

            // Update merchant statistics on failure
            if (merchantId) {
                await Merchant.findByIdAndUpdate(merchantId, {
                    $set: {
                        'pgpDecryption.lastExecutionTime': new Date(),
                        'pgpDecryption.lastExecutionStatus': 'failed',
                        'pgpDecryption.lastExecutionMessage': error.message
                    },
                    $inc: {
                        'pgpDecryption.totalExecutions': 1,
                        'pgpDecryption.failedExecutions': 1
                    }
                });
            }

            // Clean up temp files
            this.cleanupTempFiles();

            return {
                status: 'failed',
                message: error.message,
                error: error.message,
                executedAt: new Date().toISOString()
            };
        }
    }

    /**
     * Find encrypted files (*.gpg, *.pgp) in source SFTP for DECRYPTION
     * @param {Object} sourceSftpConfig - Source SFTP configuration (incoming path)
     * @param {Date} jobDate - Job execution date
     * @returns {Promise<Array>} Array of encrypted files found
     */
    async findEncryptedFiles(sourceSftpConfig, jobDate) {
        let encryptedFiles = [];

        try {
            // Try to find files in today's subdirectory (YYYY/MM/DD)
            const year = jobDate.getFullYear();
            const month = String(jobDate.getMonth() + 1).padStart(2, '0');
            const day = String(jobDate.getDate()).padStart(2, '0');
            const subdirectoryPath = path.posix.join(sourceSftpConfig.remotePath, year.toString(), month, day);

            try {
                encryptedFiles = await this.sftpDownloadService.listFilesWithPattern(
                    sourceSftpConfig,
                    subdirectoryPath,
                    '.*\.(gpg|pgp)$'
                );
            } catch (subdirError) {
                
                // Fallback 1: Search in base path
                try {
                    encryptedFiles = await this.sftpDownloadService.listFilesWithPattern(
                        sourceSftpConfig,
                        sourceSftpConfig.remotePath,
                        '.*\.(gpg|pgp)$'
                    );
                } catch (baseError) {
                    
                    // Fallback 2: Recursive search
                    encryptedFiles = await this.sftpDownloadService.findFilesRecursive(
                        sourceSftpConfig,
                        sourceSftpConfig.remotePath,
                        '*',
                        2 // Search up to 2 levels deep — broad match (last fallback)
                    );
                }
            }

            return encryptedFiles;

        } catch (error) {
            console.error('❌ Failed to find encrypted files:', error.message);
            throw error;
        }
    }

    /**
     * Process a single encrypted file - DECRYPT and upload
     * Flow: Download encrypted → Decrypt → Upload decrypted → Archive original
     * @param {Object} file - Encrypted file information from source SFTP
     * @param {Object} pgpConfig - PGP configuration
     * @param {string} jobId - Cron job ID
     * @returns {Promise<Object>} Processing result
     */
    async processEncryptedFile(file, pgpConfig, jobId) {
        const fileName = file.name;
        const tempDownloadPath = path.join(this.tempDir, fileName);
        const tempDecryptedPath = tempDownloadPath.replace(/\.(gpg|pgp)$/, '');

        try {
            // Step 1: Check if file was already FULLY processed (duplicate prevention)
            // Only skip if: step_status=success AND outprocessing_file_status=true (file was actually uploaded)
            // If outprocessing_file_status=false, user has reset it — reprocess the file
            const existingLog = await SchedulerJourneyLog.findOne({
                job_id: { $exists: true },
                file_name: fileName,
                step: 'sftp_upload_decrypted',
                step_status: 'success',
                outprocessing_file_status: true
            }).sort({ _id: -1 }).limit(1);

            if (existingLog) {                
                await this.logJourneyStep(jobId, 'sftp_search_files', 'success', {
                    log_message: `File already processed, skipping: ${fileName}`,
                    file_name: fileName
                });

                return {
                    success: true,
                    message: `File already processed: ${fileName}`,
                    skipped: true
                };
            }
            
            // Also clear any stale 'failed' records for this file so a fresh run can start clean
            await SchedulerJourneyLog.deleteMany({
                file_name: fileName,
                step_status: { $in: ['failed', 'pending'] }
            });

            // Step 2: Download encrypted file            
            const downloadResult = await this.sftpDownloadService.downloadFile(
                pgpConfig.sourceSftp,
                file.remotePath,
                tempDownloadPath
            );

            if (!downloadResult.success) {
                throw new Error(`Download failed: ${downloadResult.error}`);
            }

            await this.logJourneyStep(jobId, 'sftp_download_outer_file', 'success', {
                log_message: `Downloaded file: ${fileName} (${downloadResult.fileSize} bytes)`,
                file_name: fileName,
                file_path: tempDownloadPath
            });

            // Step 3: Decrypt file            
            const decryptResult = await this.pgpService.decryptFileWithKeyContent(
                tempDownloadPath,
                pgpConfig.privateKey,
                pgpConfig.passphrase || '',
                tempDecryptedPath
            );

            if (!decryptResult.success) {
                throw new Error(`Decryption failed: ${decryptResult.error}`);
            }

            await this.logJourneyStep(jobId, 'pgp_decryption', 'success', {
                log_message: `Decrypted file: ${fileName} → ${path.basename(tempDecryptedPath)}`,
                file_name: fileName,
                file_path: tempDecryptedPath
            });

            // Step 4: Upload decrypted file to destination            
            const decryptedFileName = path.basename(tempDecryptedPath);
            const remoteDecryptedPath = path.posix.join(pgpConfig.destinationSftp.remotePath, decryptedFileName);

    
            try {
                await this.sftpService.uploadFile(
                    pgpConfig.destinationSftp,
                    tempDecryptedPath,
                    remoteDecryptedPath
                );
                                
                await this.logJourneyStep(jobId, 'sftp_upload_decrypted', 'success', {
                    log_message: `Uploaded decrypted file: ${decryptedFileName} to ${remoteDecryptedPath}`,
                    file_name: fileName,
                    file_path: remoteDecryptedPath,
                    outprocessing_file_name: decryptedFileName,
                    outprocessing_file_status: true
                });
            } catch (uploadError) {
                console.error(`   ❌ Upload failed:`, uploadError.message);
                throw new Error(`Upload failed: ${uploadError.message}`);
            }

            return {
                success: true,
                message: `File processed successfully: ${fileName}`,
                originalFile: fileName,
                decryptedFile: decryptedFileName,
                uploadPath: remoteDecryptedPath
            };

        } catch (error) {
            await this.logJourneyStep(jobId, 'cleanup_files', 'failed', {
                log_message: `Failed to process ${fileName}: ${error.message}`,
                file_name: fileName,
                error_details: error.message
            });

            return {
                success: false,
                error: error.message,
                originalFile: fileName
            };
        } finally {
            // Clean up temporary files for this specific file
            try {
                if (fs.existsSync(tempDownloadPath)) {
                    fs.unlinkSync(tempDownloadPath);
                }
                if (fs.existsSync(tempDecryptedPath)) {
                    fs.unlinkSync(tempDecryptedPath);
                }
            } catch (cleanupError) {
                console.warn(`   ⚠️  Failed to cleanup temp files: ${cleanupError.message}`);
            }
        }
    }

    /**
     * Log a journey step
     * @param {string} jobId - Cron job ID
     * @param {string} step - Step name (must be one of the enum values)
     * @param {string} status - Step status
     * @param {Object} options - Additional options
     */
    async logJourneyStep(jobId, step, status, options = {}) {
        try {
            const { 
                log_message = '', 
                file_path = '', 
                file_name = '', 
                retry = 0, 
                error_details = null,
                outprocessing_file_name = '',
                outprocessing_file_status = false
            } = options;

            await SchedulerJourneyLog.create({
                job_id: jobId,
                step,
                step_status: status,
                log_message,
                retry,
                file_path,
                file_name,
                error_details,
                outprocessing_file_name,
                outprocessing_file_status,
                started_at: new Date(),
                completed_at: new Date()
            });
        } catch (error) {
            console.error('Error logging journey step:', error.message);
        }
    }

    /**
     * Clean up temporary files
     */
    cleanupTempFiles() {
        try {
            if (fs.existsSync(this.tempDir)) {
                const files = fs.readdirSync(this.tempDir);
                for (const file of files) {
                    const filePath = path.join(this.tempDir, file);
                    if (fs.statSync(filePath).isFile()) {
                        fs.unlinkSync(filePath);
                    }
                }
            }
        } catch (error) {
            console.warn(`⚠️  Failed to cleanup temp files: ${error.message}`);
        }
    }
}

module.exports = PGPDecryptionService;