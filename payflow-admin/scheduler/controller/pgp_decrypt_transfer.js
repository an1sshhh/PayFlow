const PGPEncryptionService = require('../sevices/pgp_encryption');
const SFTPUploadService = require('../sevices/sftp_upload');
const CronJob = require('../models/cron_job');
const SchedulerJourneyLog = require('../models/scheduler_journey_log');
const config = require('../config');
const path = require('path');
const fs = require('fs');

/**
 * Log a step in the scheduler journey
 * @param {ObjectId} jobId - The cron job ID
 * @param {string} step - The step name
 * @param {string} status - The step status
 * @param {Object} options - Additional options (log_message, file_path, file_name, retry)
 * @returns {Promise<Object>} Journey log document
 */
async function logJourneyStep(jobId, step, status, options = {}) {
    const { log_message = '', file_path = '', file_name = '', retry = 0, error_details = null } = options;
    
    try {
        // Build query - include file_name if provided to ensure each file gets its own log entry
        const query = { job_id: jobId, step };
        if (file_name) {
            query.file_name = file_name;
        }
        
        // Find existing log for this job, step, and file
        let journeyLog = await SchedulerJourneyLog.findOne(query);
        
        if (journeyLog) {
            // Update existing log
            journeyLog.step_status = status;
            journeyLog.log_message = log_message;
            journeyLog.retry = retry;
            journeyLog.file_path = file_path || journeyLog.file_path;
            journeyLog.file_name = file_name || journeyLog.file_name;
            journeyLog.error_details = error_details;
            if (status === 'success' || status === 'failed') {
                journeyLog.completed_at = new Date();
            }
            await journeyLog.save();
        } else {
            // Create new log
            journeyLog = await SchedulerJourneyLog.create({
                job_id: jobId,
                step,
                step_status: status,
                log_message,
                retry,
                file_path,
                file_name,
                error_details,
                started_at: new Date(),
                completed_at: status === 'success' || status === 'failed' ? new Date() : null
            });
        }
        
        return journeyLog;
    } catch (error) {
        console.error('Error logging journey step:', error);
        throw error;
    }
}

/**
 * Execute a step with retry logic
 * @param {ObjectId} jobId - The cron job ID
 * @param {string} stepName - The step name
 * @param {Function} stepFunction - The function to execute
 * @param {Object} context - Context object containing file paths and other data
 * @returns {Promise<Object>} Step execution result
 */
async function executeStepWithRetry(jobId, stepName, stepFunction, context = {}) {
    const maxRetries = config.schedulerMaxRetries || 3;
    let lastError = null;
    
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {            
            // Log step as pending/in-progress
            await logJourneyStep(jobId, stepName, 'pending', {
                retry: attempt,
                file_path: context.filePath || '',
                file_name: context.fileName || ''
            });
            
            // Execute the step
            const result = await stepFunction(context);
            
            // Log success
            await logJourneyStep(jobId, stepName, 'success', {
                retry: attempt,
                file_path: result.filePath || context.filePath || '',
                file_name: result.fileName || context.fileName || '',
                log_message: result.message || 'Step completed successfully'
            });
            
            return { success: true, result, attempt };
            
        } catch (error) {
            lastError = error;
            console.error(`❌ Step ${stepName} failed (Attempt ${attempt + 1}/${maxRetries + 1}):`, error.message);
            
            // Log failure
            await logJourneyStep(jobId, stepName, 'failed', {
                retry: attempt,
                file_path: context.filePath || '',
                file_name: context.fileName || '',
                log_message: error.message,
                error_details: {
                    message: error.message,
                    stack: error.stack,
                    timestamp: new Date()
                }
            });
            
            // If we've exhausted all retries, break
            if (attempt >= maxRetries) {
                console.error(`🚫 Step ${stepName} failed after ${maxRetries + 1} attempts`);
                break;
            }
            
            // Wait before retrying (exponential backoff: 2s, 4s, 8s, etc.)
            const waitTime = Math.pow(2, attempt) * 1000 * 60;
            await new Promise(resolve => setTimeout(resolve, waitTime));
        }
    }
    
    // If we reach here, all retries failed
    throw new Error(`Step ${stepName} failed after ${maxRetries + 1} attempts: ${lastError.message}`);
}

/**
 * Extended SFTP service with download capability
 */
class SFTPDownloadService extends SFTPUploadService {
    /**
     * Download a file from SFTP server
     * @param {string} remoteFilePath - Path to the remote file
     * @param {string} localFilePath - Path to save the file locally
     * @param {Object} sftpConfig - SFTP configuration
     * @returns {Promise<Object>} Download result
     */
    async downloadFile(remoteFilePath, localFilePath, sftpConfig) {
        try {
            
            // Connect to SFTP server
            await this.sftp.connect({
                host: sftpConfig.host,
                port: sftpConfig.port,
                username: sftpConfig.username,
                password: sftpConfig.password,
                readyTimeout: 60000,
                connectTimeout: 60000,
                retries: 3,
                algorithms: {
                    serverHostKey: ['ssh-rsa', 'ssh-dss', 'ecdsa-sha2-nistp256']
                }
            });

            // Check if remote file exists
            const fileExists = await this.sftp.exists(remoteFilePath);
            if (!fileExists) {
                throw new Error(`Remote file not found: ${remoteFilePath}`);
            }

            // Ensure local directory exists
            const localDir = path.dirname(localFilePath);
            if (!fs.existsSync(localDir)) {
                fs.mkdirSync(localDir, { recursive: true });
            }

            // Download file
            await this.sftp.get(remoteFilePath, localFilePath);
            
            // Verify download
            if (!fs.existsSync(localFilePath)) {
                throw new Error('File download failed - local file not created');
            }

            const localFileStats = await fs.promises.stat(localFilePath);

            // Close connection
            await this.sftp.end();

            return {
                success: true,
                remoteFile: remoteFilePath,
                localFile: localFilePath,
                fileName: path.basename(localFilePath),
                fileSize: localFileStats.size,
                downloadedAt: new Date().toISOString()
            };
        } catch (error) {
            console.error('❌ SFTP download failed:', error.message);
            
            // Ensure connection is closed
            try {
                await this.sftp.end();
            } catch (closeError) {
                // Ignore close errors
            }

            return {
                success: false,
                error: error.message,
                remoteFile: remoteFilePath,
                localFile: localFilePath
            };
        }
    }

    /**
     * List files in remote directory with pattern matching
     * @param {Object} sftpConfig - SFTP configuration
     * @param {string} remotePath - Remote directory path
     * @param {string} pattern - File pattern to match (e.g., '*.pgp')
     * @returns {Promise<Array>} List of matching files with full paths
     */
    async listFilesWithPattern(sftpConfig, remotePath, pattern = null) {
        try {
            await this.sftp.connect({
                host: sftpConfig.host,
                port: sftpConfig.port,
                username: sftpConfig.username,
                password: sftpConfig.password,
                readyTimeout: 60000,
                connectTimeout: 60000,
                retries: 3
            });

            try {
                const fileList = await this.sftp.list(remotePath);
                
                let matchedFiles = fileList.filter(file => file.type === '-'); // Only regular files
                
                // Apply pattern matching if provided
                if (pattern) {
                    const regex = new RegExp(pattern.replace('*', '.*'));
                    matchedFiles = matchedFiles.filter(file => regex.test(file.name));
                }
                
                // Add full path to each file
                matchedFiles = matchedFiles.map(file => ({
                    ...file,
                    fullPath: path.posix.join(remotePath, file.name)
                }));
                
                return matchedFiles;
            } finally {
                try {
                    await this.sftp.end();
                } catch (_) {
                    // ignore close errors
                }
            }
        } catch (error) {
            console.error('❌ Failed to list files:', error.message);
            
            try {
                await this.sftp.end();
            } catch (closeError) {
                // Ignore
            }

            throw error;
        }
    }

    /**
     * Find files in subdirectories (recursive search)
     * @param {Object} sftpConfig - SFTP configuration
     * @param {string} basePath - Base directory path
     * @param {string} pattern - File pattern to match
     * @param {number} maxDepth - Maximum directory depth to search
     * @returns {Promise<Array>} List of matching files with full paths
     */
    async findFilesRecursive(sftpConfig, basePath, pattern = null, maxDepth = 3) {
        try {
            await this.sftp.connect({
                host: sftpConfig.host,
                port: sftpConfig.port,
                username: sftpConfig.username,
                password: sftpConfig.password,
                readyTimeout: 60000,
                connectTimeout: 60000,
                retries: 3
            });

            const matchedFiles = [];

            async function searchDirectory(currentPath, depth) {
                if (depth > maxDepth) return;

                try {
                    const items = await this.sftp.list(currentPath);
                    
                    for (const item of items) {
                        const fullPath = path.posix.join(currentPath, item.name);
                        
                        if (item.type === 'd') {
                            // Recursively search subdirectory
                            await searchDirectory.call(this, fullPath, depth + 1);
                        } else if (item.type === '-') {
                            // Check if file matches pattern
                            if (!pattern || new RegExp(pattern.replace('*', '.*')).test(item.name)) {
                                matchedFiles.push({
                                    ...item,
                                    fullPath: fullPath,
                                    directory: currentPath
                                });
                            }
                        }
                    }
                } catch (err) {
                    console.warn(`⚠️  Could not access directory ${currentPath}:`, err.message);
                }
            }

            await searchDirectory.call(this, basePath, 0);
            
            await this.sftp.end();

            return matchedFiles;
        } catch (error) {
            console.error('❌ Recursive file search failed:', error.message);
            
            try {
                await this.sftp.end();
            } catch (closeError) {
                // Ignore
            }

            throw error;
        }
    }
}

/**
 * Execute PGP decrypt and transfer job
 * This job:
 * 1. Downloads encrypted PGP file from NI SFTP OUT folder
 * 2. Decrypts the PGP file using private key
 * 3. Uploads the decrypted file to EN-VER SFTP OUT folder
 * 
 * @returns {Promise<Object>} Execution result
 */
module.exports.execute = async () => {
    let cronJob = null;
    
    try {
        // Create job entry with current date
        const jobDate = new Date();
        const formattedDate = jobDate.toISOString().split('T')[0].split('-').reverse().join('-'); // DD-MM-YYYY
        const jobName = `pgp_decrypt_transfer_${formattedDate}`;
        
        // Check if job already exists for today
        const existingJob = await CronJob.findOne({ 
            name: jobName,
            status: { $in: ['pending', 'in_progress'] }
        });
        
        if (existingJob) {
            cronJob = existingJob;
        } else {
            cronJob = await CronJob.create({
                name: jobName,
                job_date: jobDate,
                status: 'in_progress',
                started_at: new Date()
            });
        }

        const finalResult = {
            status: 'success',
            jobId: cronJob._id,
            jobName: jobName
        };

        // Validate configuration
        if (!config?.sftp?.host) {
            throw new Error('SFTP configuration not found in config');
        }

        if (!config?.sftp?.niProd?.username) {
            throw new Error('NI PROD SFTP credentials not configured');
        }

        if (!config?.sftp?.enVer?.username) {
            throw new Error('EN-VER SFTP credentials not configured');
        }

        // Step 1: Search for encrypted PGP files in NI SFTP OUT folder
        
        const sftpDownloadService = new SFTPDownloadService();
        
        // NI PROD SFTP Configuration (source - encrypted files)
        const niSftpConfig = {
            host: config.sftp.host,
            port: config.sftp.port,
            username: config.sftp.niProd.username,
            password: config.sftp.niProd.password,
            remotePath: config.sftp.niProd.remotePath
        };

        // Build subdirectory path based on current date (YYYY/MM/DD)
        const year = jobDate.getFullYear();
        const month = String(jobDate.getMonth() + 1).padStart(2, '0');
        const day = String(jobDate.getDate()).padStart(2, '0');
        const subdirectoryPath = path.posix.join(niSftpConfig.remotePath,);
        

        let encryptedFiles = [];
        
        try {
            // Try to find files in today's subdirectory
            encryptedFiles = await sftpDownloadService.listFilesWithPattern(
                niSftpConfig,
                subdirectoryPath,
                '*.gpg'
            );
            
        } catch (subdirError) {
            console.error(`   ⚠️  Subdirectory not found or inaccessible, searching base OUT folder...`);
            
            // Fallback: Search in base OUT folder
            try {
                const baseOutPath = path.posix.join(niSftpConfig.remotePath, 'OUT');
                encryptedFiles = await sftpDownloadService.findFilesRecursive(
                    niSftpConfig,
                    baseOutPath,
                    '*.pgp',
                    3 // Search up to 3 levels deep
                );
                
                console.error(`   Found ${encryptedFiles.length} PGP file(s) via recursive search`);
            } catch (recursiveError) {
                throw new Error(`Failed to find PGP files: ${recursiveError.message}`);
            }
        }

        if (encryptedFiles.length === 0) {
            
            await logJourneyStep(cronJob._id, 'sftp_download_outer_file', 'success', {
                log_message: 'No PGP files found to process for today'
            });

            // Mark job as completed (no files to process is not an error)
            await CronJob.findByIdAndUpdate(cronJob._id, {
                status: 'completed',
                completed_at: new Date(),
                metadata: {
                    filesProcessed: 0,
                    message: 'No PGP files found to process'
                }
            });

            return {
                status: 'success',
                message: 'No PGP files found to process',
                jobId: cronJob._id,
                filesProcessed: 0
            };
        }


        // Process each encrypted file
        const processedFiles = [];
        const failedFiles = [];

        for (const encryptedFile of encryptedFiles) {
            try {
                const remoteFilePath = encryptedFile.fullPath;
                const fileName = encryptedFile.name;


                // ✅ DUPLICATE CHECK: Check if file already processed
                const existingLog = await SchedulerJourneyLog.findOne({
                    outprocessing_file_name: fileName,
                    outprocessing_file_status: true
                }).lean();

                if (existingLog) {

                    continue; // Skip to next file
                }

                // Create downloads directory if it doesn't exist
                const downloadsDir = path.join(__dirname, '..', 'downloads');
                if (!fs.existsSync(downloadsDir)) {
                    fs.mkdirSync(downloadsDir, { recursive: true });
                }

                const localEncryptedFilePath = path.join(downloadsDir, fileName);

                // Step 2: Download encrypted file from NI SFTP
                
                const downloadContext = {
                    remoteFilePath: remoteFilePath,
                    localFilePath: localEncryptedFilePath,
                    fileName: fileName
                };

                const downloadStep = await executeStepWithRetry(
                    cronJob._id,
                    'sftp_download_outer_file',
                    async (ctx) => {
                        const downloadResult = await sftpDownloadService.downloadFile(
                            ctx.remoteFilePath,
                            ctx.localFilePath,
                            niSftpConfig
                        );

                        if (!downloadResult.success) {
                            throw new Error(downloadResult.error || 'Download failed');
                        }

                        return {
                            success: true,
                            filePath: downloadResult.localFile,
                            fileName: downloadResult.fileName,
                            message: `File downloaded successfully from ${remoteFilePath}`
                        };
                    },
                    downloadContext
                );

                const downloadedFilePath = downloadStep.result.filePath;

                // Step 3: Decrypt the PGP file
                
                // Create decrypted directory
                const decryptedDir = path.join(__dirname, '..', 'decrypted_files');
                if (!fs.existsSync(decryptedDir)) {
                    fs.mkdirSync(decryptedDir, { recursive: true });
                }

                const decryptedFileName = fileName.replace(/\.gpg$/, '').replace(/\.pgp$/, '');
                const decryptedFilePath = path.join(decryptedDir, decryptedFileName);

                const decryptionContext = {
                    encryptedFilePath: downloadedFilePath,
                    decryptedFilePath: decryptedFilePath,
                    fileName: decryptedFileName
                };

                const decryptionStep = await executeStepWithRetry(
                    cronJob._id,
                    'pgp_decryption',
                    async (ctx) => {
                        const pgpService = new PGPEncryptionService();
                        
                        // Get private key path
                        const nodeEnv = config.nodeEnv || 'SIT';
                        const privateKeyPath = path.join(__dirname, '..', 'pgp_enc_keys', nodeEnv, 'private.key');
                        
                        if (!fs.existsSync(privateKeyPath)) {
                            throw new Error(`Private key not found for environment: ${nodeEnv} at ${privateKeyPath}`);
                        }

                        // Decrypt file (passphrase can be configured if needed)
                        const passphrase = config.pgpPrivateKeyPassphrase || '';
                        
                        const decryptionResult = await pgpService.decryptFile(
                            ctx.encryptedFilePath,
                            privateKeyPath,
                            passphrase,
                            ctx.decryptedFilePath
                        );

                        if (!decryptionResult.success) {
                            throw new Error(decryptionResult.error || 'Decryption failed');
                        }

                        return {
                            success: true,
                            filePath: decryptionResult.decryptedFile,
                            fileName: ctx.fileName,
                            message: 'File decrypted successfully'
                        };
                    },
                    decryptionContext
                );

                const finalDecryptedFilePath = decryptionStep.result.filePath;

                // Step 4: Upload decrypted file to EN-VER SFTP OUT folder
                
                // EN-VER SFTP Configuration (destination - decrypted files)
                const enVerSftpConfig = {
                    host: config.sftp.host,
                    port: config.sftp.port,
                    username: config.sftp.enVer.username,
                    password: config.sftp.enVer.password,
                    remotePath: config.sftp.enVer.workingDirectory || '/enbd_d/OUT'
                };

                const uploadContext = {
                    filePath: finalDecryptedFilePath,
                    fileName: decryptedFileName
                };

                const uploadStep = await executeStepWithRetry(
                    cronJob._id,
                    'sftp_upload_decrypted',
                    async (ctx) => {
                        const sftpService = new SFTPUploadService();

                        const uploadResult = await sftpService.uploadFile(
                            ctx.filePath,
                            enVerSftpConfig
                        );

                        if (!uploadResult.success) {
                            throw new Error(uploadResult.error || 'SFTP upload failed');
                        }

                        // ✅ UPDATE DB: Mark file as processed after successful upload
                        await SchedulerJourneyLog.findOneAndUpdate(
                            {
                                job_id: cronJob._id,
                                step: 'sftp_upload_decrypted',
                                file_name: ctx.fileName
                            },
                            {
                                outprocessing_file_name: fileName,
                                outprocessing_file_status: true
                            },
                            { new: true, upsert: true },
                        );

                        return {
                            success: true,
                            filePath: ctx.filePath,
                            fileName: ctx.fileName,
                            remoteFile: uploadResult.remoteFile,
                            uploadedAt: uploadResult.uploadedAt,
                            message: 'File uploaded to EN-VER SFTP successfully'
                        };
                    },
                    uploadContext
                );


                // Clean up downloaded and decrypted files
                try {
                    if (fs.existsSync(downloadedFilePath)) {
                        fs.unlinkSync(downloadedFilePath);
                    }
                    if (fs.existsSync(finalDecryptedFilePath)) {
                        fs.unlinkSync(finalDecryptedFilePath);
                    }
                } catch (cleanupError) {
                    console.warn(`   ⚠️  Cleanup warning: ${cleanupError.message}`);
                }

                processedFiles.push({
                    fileName: fileName,
                    remoteEncryptedFile: remoteFilePath,
                    remoteDecryptedFile: uploadStep.result.remoteFile,
                    status: 'success'
                });


            } catch (fileError) {
                console.error(`\n   ❌ Failed to process ${encryptedFile.name}:`, fileError.message);
                
                failedFiles.push({
                    fileName: encryptedFile.name,
                    error: fileError.message,
                    status: 'failed'
                });
            }
        }

        // Update final result
        finalResult.processedFiles = processedFiles;
        finalResult.failedFiles = failedFiles;
        finalResult.totalFiles = encryptedFiles.length;
        finalResult.successCount = processedFiles.length;
        finalResult.failureCount = failedFiles.length;

        // Determine overall job status
        const jobStatus = failedFiles.length === 0 ? 'completed' : 
                         processedFiles.length === 0 ? 'failed' : 'completed_with_errors';

        // Update cron job as completed
        await CronJob.findByIdAndUpdate(cronJob._id, {
            status: jobStatus,
            completed_at: new Date(),
            metadata: {
                totalFiles: encryptedFiles.length,
                successCount: processedFiles.length,
                failureCount: failedFiles.length,
                processedFiles: processedFiles.map(f => f.fileName),
                failedFiles: failedFiles.map(f => f.fileName)
            }
        });

        return finalResult;

    } catch (error) {
        console.error('\n❌ Error in PGP decrypt & transfer execution:', error);
        
        // Update cron job as failed
        if (cronJob) {
            await CronJob.findByIdAndUpdate(cronJob._id, {
                status: 'failed',
                completed_at: new Date(),
                error_message: error.message
            });
        }
        
        return {
            status: 'error',
            error: error.message,
            stack: error.stack,
            jobId: cronJob ? cronJob._id : null
        };
    }
};

/**
 * Retry a failed PGP decrypt & transfer job
 * @param {string} jobId - The cron job ID to retry
 * @returns {Promise<Object>} Retry execution result
 */
module.exports.retryJob = async (jobId) => {
    try {
        const cronJob = await CronJob.findById(jobId);
        if (!cronJob) {
            throw new Error(`Job not found with ID: ${jobId}`);
        }


        // Update job status to in_progress
        await CronJob.findByIdAndUpdate(jobId, {
            status: 'in_progress'
        });

        // Simply re-execute the entire job
        return await module.exports.execute();

    } catch (error) {
        console.error('❌ Error in job retry:', error);
        
        await CronJob.findByIdAndUpdate(jobId, {
            status: 'failed',
            error_message: error.message
        });
        
        return {
            status: 'error',
            error: error.message,
            jobId: jobId
        };
    }
};

module.exports.SFTPDownloadService = SFTPDownloadService;
