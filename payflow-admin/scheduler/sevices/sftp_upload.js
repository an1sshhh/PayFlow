const Client = require('ssh2-sftp-client');
const path = require('path');
const fs = require('fs');

/**
 * Service for uploading files to SFTP server
 */
class SFTPUploadService {
    constructor() {
        this.sftp = new Client();
    }

    /**
     * Upload a file to SFTP server
     * @param {string} localFilePath - Path to the local file to upload
     * @param {Object} sftpConfig - SFTP configuration
     * @param {string} sftpConfig.host - SFTP host
     * @param {number} sftpConfig.port - SFTP port
     * @param {string} sftpConfig.username - SFTP username
     * @param {string} sftpConfig.password - SFTP password
     * @param {string} sftpConfig.remotePath - Remote directory path
     * @returns {Promise<Object>} Upload result
     */
    async uploadFile(localFilePath, sftpConfig) {
        try {
            
            // Validate local file exists
            if (!fs.existsSync(localFilePath)) {
                throw new Error(`Local file not found: ${localFilePath}`);
            }

            const fileName = path.basename(localFilePath);
            const remoteFilePath = path.posix.join(sftpConfig.remotePath, fileName);

            console.log(`➡️  Uploading file: ${localFilePath} to ${sftpConfig.host}:${remoteFilePath}`);

            // Connect to SFTP server
            await this.sftp.connect({
                host: sftpConfig.host,
                port: sftpConfig.port,
                username: sftpConfig.username,
                password: sftpConfig.password,
                readyTimeout: 60000,    // Increased from 30s to 60s
                connectTimeout: 60000,  // Added explicit connect timeout
                retries: 3,              // Increased retry attempts
                algorithms: {
                    serverHostKey: ['ssh-rsa', 'ssh-dss', 'ecdsa-sha2-nistp256']
                }
            });

            // Check if remote directory exists, create if not
            try {
                const dirExists = await this.sftp.exists(sftpConfig.remotePath);
                console.log(`   Remote directory exists: ${dirExists}`);
                console.log(`   Ensuring remote directory: ${sftpConfig.remotePath}`);
                if (!dirExists) {
                    await this.sftp.mkdir(sftpConfig.remotePath, true);
                }
            } catch (error) {
                await this.sftp.mkdir(sftpConfig.remotePath, true);
            }

            // Upload file
            await this.sftp.put(localFilePath, remoteFilePath);
            
            // Verify upload
            const remoteFileInfo = await this.sftp.stat(remoteFilePath);
            const localFileStats = await fs.promises.stat(localFilePath);

            // Close connection
            await this.sftp.end();

            return {
                success: true,
                localFile: localFilePath,
                remoteFile: remoteFilePath,
                fileName: fileName,
                fileSize: localFileStats.size,
                uploadedAt: new Date().toISOString()
            };
        } catch (error) {
            console.error('❌ SFTP upload failed:', error.message);
            
            // Ensure connection is closed
            try {
                await this.sftp.end();
            } catch (closeError) {
                // Ignore close errors
            }

            return {
                success: false,
                error: error.message,
                localFile: localFilePath,
            };
        }
    }

    /**
     * Upload multiple files to SFTP server
     * @param {Array<string>} filePaths - Array of local file paths
     * @param {Object} sftpConfig - SFTP configuration
     * @returns {Promise<Object>} Batch upload results
     */
    async uploadMultipleFiles(filePaths, sftpConfig) {
        const results = {
            success: [],
            failed: [],
            total: filePaths.length,
        };

        for (const filePath of filePaths) {
            const result = await this.uploadFile(filePath, sftpConfig);
            
            if (result.success) {
                results.success.push(result);
            } else {
                results.failed.push(result);
            }
        }

        return results;
    }

    /**
     * List files in remote directory
     * @param {Object} sftpConfig - SFTP configuration
     * @param {string} remotePath - Remote directory path (optional)
     * @returns {Promise<Array>} List of files
     */
    async listFiles(sftpConfig, remotePath = null) {
        try {
            const remoteDir = remotePath || sftpConfig.remotePath;
            
            await this.sftp.connect({
                host: sftpConfig.host,
                port: sftpConfig.port,
                username: sftpConfig.username,
                password: sftpConfig.password,
                readyTimeout: 60000,    // Increased timeout
                connectTimeout: 60000,
                retries: 3
            });

            try {
                const fileList = await this.sftp.list(remoteDir);
                return fileList;
            } finally {
                // ensure the client is always closed for this operation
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
     * Test SFTP connection
     * @param {Object} sftpConfig - SFTP configuration
     * @returns {Promise<boolean>} Connection test result
     */
    async testConnection(sftpConfig) {
        try {
            
            await this.sftp.connect({
                host: sftpConfig.host,
                port: sftpConfig.port,
                username: sftpConfig.username,
                password: sftpConfig.password,
                readyTimeout: 60000,    // Increased from 10s to 60s
                connectTimeout: 60000,
                retries: 3
            });

            // Try to list remote directory
            const files = await this.sftp.list(sftpConfig.remotePath || '/');
            
            await this.sftp.end();
            
            return true;
        } catch (error) {
            console.error(`❌ SFTP connection failed: ${error.message}`);
            
            try {
                await this.sftp.end();
            } catch (closeError) {
                // Ignore
            }
            
            return false;
        }
    }
}

module.exports = SFTPUploadService;
