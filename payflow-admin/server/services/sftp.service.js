const ssh2 = require('ssh2');
const path = require('path');

/**
 * SFTP Service
 * Provides utilities for SFTP file operations
 */
class SFTPService {
    /**
     * Test SFTP connection
     * @param {Object} config - SFTP config { host, port, username, password, remotePath }
     * @returns {Promise<Object>} Connection test result
     */
    async testConnection(config) {
        return new Promise((resolve, reject) => {
            if (!config || !config.host) {
                return reject(new Error('SFTP configuration is invalid'));
            }

            const sftp = new ssh2.Client();

            sftp.on('ready', () => {
                // Test access to remote path by listing it
                sftp.opendir(config.remotePath || '/', (err, handle) => {
                    if (err) {
                        sftp.end();
                        return reject(new Error(`Cannot access remote path: ${err.message}`));
                    }

                    sftp.closedir(handle, (err) => {
                        sftp.end();
                        if (err) {
                            return reject(new Error(`Error accessing remote path: ${err.message}`));
                        }
                        resolve({
                            status: 'connected',
                            message: 'SFTP connection successful',
                            host: config.host,
                            port: config.port || 22,
                            timestamp: new Date()
                        });
                    });
                });
            });

            sftp.on('error', (err) => {
                reject(new Error(`Connection failed: ${err.message}`));
            });

            sftp.on('close', () => {
                // Connection closed
            });

            // Connect to SFTP server
            try {
                sftp.connect({
                    host: config.host,
                    port: config.port || 22,
                    username: config.username,
                    password: config.password,
                    algorithms: {
                        // Support common key algorithms
                        serverHostKey: ['ssh-rsa', 'ssh-dss', 'ecdsa-sha2-nistp256', 'ssh-ed25519'],
                    },
                    readyTimeout: 30000
                });
            } catch (err) {
                reject(new Error(`Connection error: ${err.message}`));
            }
        });
    }

    /**
     * List files in SFTP directory
     * @param {Object} config - SFTP config
     * @param {String} filePattern - File pattern to match (e.g., '*.gpg', '*')
     * @returns {Promise<Array>} Array of files with metadata
     */
    async listFiles(config, filePattern = '*') {
        return new Promise((resolve, reject) => {
            if (!config || !config.host) {
                return reject(new Error('SFTP configuration is invalid'));
            }

            const sftp = new ssh2.Client();
            const files = [];
            const remotePath = config.remotePath || '/';

            sftp.on('ready', () => {
                sftp.readdir(remotePath, (err, list) => {
                    if (err) {
                        sftp.end();
                        return reject(new Error(`Cannot read directory: ${err.message}`));
                    }

                    // Filter files based on pattern and add stat info
                    const promises = list
                        .filter(item => this._matchesPattern(item.filename, filePattern))
                        .map(item => {
                            return new Promise((resolveFile) => {
                                sftp.stat(path.join(remotePath, item.filename), (err, stats) => {
                                    if (err) {
                                        // If stat fails, use directory listing info
                                        resolveFile({
                                            filename: item.filename,
                                            size: item.attrs.size || 0,
                                            modifiedDate: new Date((item.attrs.mtime || 0) * 1000),
                                            type: item.longname.startsWith('d') ? 'directory' : 'file',
                                            longname: item.longname
                                        });
                                    } else {
                                        resolveFile({
                                            filename: item.filename,
                                            size: stats.size,
                                            modifiedDate: new Date(stats.mtime * 1000),
                                            type: stats.isDirectory() ? 'directory' : 'file',
                                            permissions: stats.permissions,
                                            longname: item.longname
                                        });
                                    }
                                });
                            });
                        });

                    Promise.all(promises).then((filesData) => {
                        sftp.end();
                        resolve(filesData);
                    }).catch((err) => {
                        sftp.end();
                        reject(err);
                    });
                });
            });

            sftp.on('error', (err) => {
                reject(new Error(`Connection failed: ${err.message}`));
            });

            try {
                sftp.connect({
                    host: config.host,
                    port: config.port || 22,
                    username: config.username,
                    password: config.password,
                    algorithms: {
                        serverHostKey: ['ssh-rsa', 'ssh-dss', 'ecdsa-sha2-nistp256', 'ssh-ed25519'],
                    },
                    readyTimeout: 30000
                });
            } catch (err) {
                reject(new Error(`Connection error: ${err.message}`));
            }
        });
    }

    /**
     * Download file from SFTP
     * @param {Object} config - SFTP config
     * @param {String} remoteFilePath - Path to file on remote server
     * @param {String} localFilePath - Path to save locally
     * @returns {Promise<void>}
     */
    async downloadFile(config, remoteFilePath, localFilePath) {
        return new Promise((resolve, reject) => {
            const conn = new ssh2.Client();

            conn.on('ready', () => {
                conn.sftp((err, sftp) => {
                    if (err) {
                        conn.end();
                        return reject(new Error(`SFTP subsystem error: ${err.message}`));
                    }

                    sftp.fastGet(remoteFilePath, localFilePath, (err) => {
                        conn.end();
                        if (err) {
                            reject(new Error(`Download failed: ${err.message}`));
                        } else {
                            resolve();
                        }
                    });
                });
            });

            conn.on('error', (err) => {
                reject(new Error(`Connection failed: ${err.message}`));
            });

            try {
                conn.connect({
                    host: config.host,
                    port: config.port || 22,
                    username: config.username,
                    password: config.password,
                    algorithms: {
                        serverHostKey: ['ssh-rsa', 'ssh-dss', 'ecdsa-sha2-nistp256', 'ssh-ed25519'],
                    },
                    readyTimeout: 30000
                });
            } catch (err) {
                reject(new Error(`Connection error: ${err.message}`));
            }
        });
    }

    /**
     * Upload file to SFTP
     * @param {Object} config - SFTP config
     * @param {String} localFilePath - Path to local file
     * @param {String} remoteFilePath - Path on remote server
     * @returns {Promise<void>}
     */
    async uploadFile(config, localFilePath, remoteFilePath) {
        return new Promise((resolve, reject) => {
            const conn = new ssh2.Client();

            conn.on('ready', () => {
                conn.sftp((err, sftp) => {
                    if (err) {
                        conn.end();
                        return reject(new Error(`SFTP subsystem error: ${err.message}`));
                    }

                    sftp.fastPut(localFilePath, remoteFilePath, (err) => {
                        conn.end();
                        if (err) {
                            reject(new Error(`Upload failed: ${err.message}`));
                        } else {
                            resolve();
                        }
                    });
                });
            });

            conn.on('error', (err) => {
                reject(new Error(`Connection failed: ${err.message}`));
            });

            try {
                conn.connect({
                    host: config.host,
                    port: config.port || 22,
                    username: config.username,
                    password: config.password,
                    algorithms: {
                        serverHostKey: ['ssh-rsa', 'ssh-dss', 'ecdsa-sha2-nistp256', 'ssh-ed25519'],
                    },
                    readyTimeout: 30000
                });
            } catch (err) {
                reject(new Error(`Connection error: ${err.message}`));
            }
        });
    }

    /**
     * Check if filename matches pattern
     * @private
     * @param {String} filename - Filename to check
     * @param {String} pattern - Pattern (supports * wildcard)
     * @returns {Boolean}
     */
    _matchesPattern(filename, pattern) {
        if (pattern === '*' || !pattern) return true;

        // Convert glob pattern to regex
        const regexPattern = pattern
            .replace(/\./g, '\\.')
            .replace(/\*/g, '.*')
            .replace(/\?/g, '.');

        const regex = new RegExp(`^${regexPattern}$`);
        return regex.test(filename);
    }

    /**
     * Delete file from SFTP
     * @param {Object} config - SFTP config
     * @param {String} remoteFilePath - Path to file on remote server
     * @returns {Promise<void>}
     */
    async deleteFile(config, remoteFilePath) {
        return new Promise((resolve, reject) => {
            const sftp = new ssh2.Client();

            sftp.on('ready', () => {
                sftp.unlink(remoteFilePath, (err) => {
                    sftp.end();
                    if (err) {
                        reject(new Error(`Delete failed: ${err.message}`));
                    } else {
                        resolve();
                    }
                });
            });

            sftp.on('error', (err) => {
                reject(new Error(`Connection failed: ${err.message}`));
            });

            try {
                sftp.connect({
                    host: config.host,
                    port: config.port || 22,
                    username: config.username,
                    password: config.password,
                    readyTimeout: 30000
                });
            } catch (err) {
                reject(new Error(`Connection error: ${err.message}`));
            }
        });
    }

    /**
     * Rename/Move file on SFTP
     * @param {Object} config - SFTP config
     * @param {String} oldPath - Current file path on remote server
     * @param {String} newPath - New file path on remote server
     * @returns {Promise<void>}
     */
    async renameFile(config, oldPath, newPath) {
        return new Promise((resolve, reject) => {
            const sftp = new ssh2.Client();

            sftp.on('ready', () => {
                sftp.rename(oldPath, newPath, (err) => {
                    sftp.end();
                    if (err) {
                        reject(new Error(`Rename failed: ${err.message}`));
                    } else {
                        resolve();
                    }
                });
            });

            sftp.on('error', (err) => {
                reject(new Error(`Connection failed: ${err.message}`));
            });

            try {
                sftp.connect({
                    host: config.host,
                    port: config.port || 22,
                    username: config.username,
                    password: config.password,
                    readyTimeout: 30000
                });
            } catch (err) {
                reject(new Error(`Connection error: ${err.message}`));
            }
        });
    }

    /**
     * Create directory on SFTP
     * @param {Object} config - SFTP config
     * @param {String} remotePath - Directory path to create
     * @returns {Promise<void>}
     */
    async mkdir(config, remotePath) {
        return new Promise((resolve, reject) => {
            const sftp = new ssh2.Client();

            sftp.on('ready', () => {
                sftp.mkdir(remotePath, (err) => {
                    sftp.end();
                    if (err) {
                        // Directory might already exist, don't fail
                        if (err.code === 2) { // SSH_FX_NO_SUCH_FILE or similar
                            resolve();
                        } else {
                            reject(new Error(`Mkdir failed: ${err.message}`));
                        }
                    } else {
                        resolve();
                    }
                });
            });

            sftp.on('error', (err) => {
                reject(new Error(`Connection failed: ${err.message}`));
            });

            try {
                sftp.connect({
                    host: config.host,
                    port: config.port || 22,
                    username: config.username,
                    password: config.password,
                    readyTimeout: 30000
                });
            } catch (err) {
                reject(new Error(`Connection error: ${err.message}`));
            }
        });
    }
}

module.exports = SFTPService;
