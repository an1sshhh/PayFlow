const Client = require('ssh2-sftp-client');
const path = require('path');
const fs = require('fs');

/**
 * Service for downloading files from SFTP server
 */
class SFTPDownloadService {
    constructor() {
        this.sftp = new Client();
    }

    /**
     * List files with pattern matching
     * @param {Object} sftpConfig - SFTP configuration
     * @param {string} remotePath - Remote directory path
     * @param {string} pattern - Regex pattern to match files
     * @returns {Promise<Array>} Array of matching files
     */
    async listFilesWithPattern(sftpConfig, remotePath, pattern = '.*\\.(gpg|pgp)$') {
        try {

            // Connect to SFTP
            await this.sftp.connect({
                host: sftpConfig.host,
                port: sftpConfig.port || 22,
                username: sftpConfig.username,
                password: sftpConfig.password,
                readyTimeout: 60000,
                connectTimeout: 60000,
                retries: 3,
                algorithms: {
                    serverHostKey: ['ssh-rsa', 'ssh-dss', 'ecdsa-sha2-nistp256']
                }
            });

            // List files in directory
            const fileList = await this.sftp.list(remotePath);
            
            // Filter files by pattern
            const regex = new RegExp(pattern, 'i');
            const matchingFiles = fileList.filter(file => {
                // Only include files (not directories)
                return file.type === '-' && regex.test(file.name);
            });


            // Close connection
            await this.sftp.end();

            return matchingFiles.map(file => ({
                name: file.name,
                size: file.size,
                modifiedDate: new Date(file.modifyTime),
                remotePath: path.posix.join(remotePath, file.name)
            }));

        } catch (error) {
            
            // Ensure connection is closed
            try {
                await this.sftp.end();
            } catch (closeError) {
                // Ignore close errors
            }

            throw error;
        }
    }

    /**
     * Download a file from SFTP to local path
     * @param {Object} sftpConfig - SFTP configuration
     * @param {string} remoteFilePath - Remote file path
     * @param {string} localFilePath - Local file path to save
     * @returns {Promise<Object>} Download result
     */
    async downloadFile(sftpConfig, remoteFilePath, localFilePath) {
        try {

            // Ensure local directory exists
            const localDir = path.dirname(localFilePath);
            if (!fs.existsSync(localDir)) {
                fs.mkdirSync(localDir, { recursive: true });
            }

            // Connect to SFTP
            await this.sftp.connect({
                host: sftpConfig.host,
                port: sftpConfig.port || 22,
                username: sftpConfig.username,
                password: sftpConfig.password,
                readyTimeout: 60000,
                connectTimeout: 60000,
                retries: 3,
                algorithms: {
                    serverHostKey: ['ssh-rsa', 'ssh-dss', 'ecdsa-sha2-nistp256']
                }
            });

            // Download file
            await this.sftp.fastGet(remoteFilePath, localFilePath);

            // Get file stats for verification
            const stats = await fs.promises.stat(localFilePath);

            // Close connection
            await this.sftp.end();


            return {
                success: true,
                remoteFile: remoteFilePath,
                localFile: localFilePath,
                fileName: path.basename(localFilePath),
                fileSize: stats.size,
                downloadedAt: new Date().toISOString()
            };

        } catch (error) {
            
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
     * Find files recursively in subdirectories
     * @param {Object} sftpConfig - SFTP configuration
     * @param {string} basePath - Base path to search from
     * @param {string} filePattern - File pattern to match
     * @param {number} maxDepth - Maximum search depth
     * @returns {Promise<Array>} Array of found files
     */
    async findFilesRecursive(sftpConfig, basePath, filePattern = '*.pgp', maxDepth = 3) {
        try {

            const foundFiles = [];
            
            // Connect to SFTP
            await this.sftp.connect({
                host: sftpConfig.host,
                port: sftpConfig.port || 22,
                username: sftpConfig.username,
                password: sftpConfig.password,
                readyTimeout: 60000,
                connectTimeout: 60000,
                retries: 3,
                algorithms: {
                    serverHostKey: ['ssh-rsa', 'ssh-dss', 'ecdsa-sha2-nistp256']
                }
            });

            // Recursive search function
            const searchDirectory = async (currentPath, currentDepth) => {
                if (currentDepth > maxDepth) return;

                try {
                    const fileList = await this.sftp.list(currentPath);
                    
                    for (const item of fileList) {
                        const itemPath = path.posix.join(currentPath, item.name);
                        
                        if (item.type === 'd' && item.name !== '.' && item.name !== '..') {
                            // Directory - recurse if within depth limit
                            await searchDirectory(itemPath, currentDepth + 1);
                        } else if (item.type === '-') {
                            // File - check if it matches pattern
                            if (this.matchesGlobPattern(item.name, filePattern)) {
                                foundFiles.push({
                                    name: item.name,
                                    size: item.size,
                                    modifiedDate: new Date(item.modifyTime),
                                    remotePath: itemPath,
                                    directory: currentPath
                                });
                            }
                        }
                    }
                } catch (dirError) {
                }
            };

            await searchDirectory(basePath, 0);

            // Close connection
            await this.sftp.end();

            return foundFiles;

        } catch (error) {
            
            try {
                await this.sftp.end();
            } catch (closeError) {
                // Ignore close errors
            }

            throw error;
        }
    }

    /**
     * Move/archive file on remote SFTP server
     * @param {Object} sftpConfig - SFTP configuration
     * @param {string} sourceFilePath - Current file path
     * @param {string} targetFilePath - Target file path (archive location)
     * @returns {Promise<Object>} Move result
     */
    async moveFile(sftpConfig, sourceFilePath, targetFilePath) {
        try {

            // Connect to SFTP
            await this.sftp.connect({
                host: sftpConfig.host,
                port: sftpConfig.port || 22,
                username: sftpConfig.username,
                password: sftpConfig.password,
                readyTimeout: 60000,
                connectTimeout: 60000,
                retries: 3,
                algorithms: {
                    serverHostKey: ['ssh-rsa', 'ssh-dss', 'ecdsa-sha2-nistp256']
                }
            });

            // Ensure target directory exists
            const targetDir = path.posix.dirname(targetFilePath);
            try {
                await this.sftp.mkdir(targetDir, true);
            } catch (mkdirError) {
                // Directory might already exist, continue
            }

            // Move the file
            await this.sftp.rename(sourceFilePath, targetFilePath);

            // Close connection
            await this.sftp.end();


            return {
                success: true,
                sourceFile: sourceFilePath,
                targetFile: targetFilePath,
                archivedAt: new Date().toISOString()
            };

        } catch (error) {
            
            try {
                await this.sftp.end();
            } catch (closeError) {
                // Ignore close errors
            }

            return {
                success: false,
                error: error.message,
                sourceFile: sourceFilePath,
                targetFile: targetFilePath
            };
        }
    }

    /**
     * Check if filename matches glob pattern
     * @param {string} filename - Filename to check
     * @param {string} pattern - Glob pattern (supports * and ?)
     * @returns {boolean} Match result
     */
    matchesGlobPattern(filename, pattern) {
        // Convert glob pattern to regex
        const regexPattern = pattern
            .replace(/\./g, '\\.')  // Escape dots
            .replace(/\*/g, '.*')   // * becomes .*
            .replace(/\?/g, '.');   // ? becomes .

        const regex = new RegExp(`^${regexPattern}$`, 'i');
        return regex.test(filename);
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
                port: sftpConfig.port || 22,
                username: sftpConfig.username,
                password: sftpConfig.password,
                readyTimeout: 30000,
                connectTimeout: 30000,
                retries: 1
            });

            // Try to list the remote directory
            await this.sftp.list(sftpConfig.remotePath || '/');

            await this.sftp.end();

            return true;

        } catch (error) {

            try {
                await this.sftp.end();
            } catch (closeError) {
                // Ignore close errors
            }

            return false;
        }
    }
}

module.exports = SFTPDownloadService;