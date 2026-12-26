const fs = require('fs');
const path = require('path');
const openpgp = require('openpgp');

/**
 * Service for PGP encryption of files
 */
class PGPEncryptionService {
    /**
     * Encrypt a file using PGP public key
     * @param {string} filePath - Path to the file to encrypt
     * @param {string} publicKeyPath - Path to the public key file
     * @param {string} outputDir - Directory to save encrypted file (optional)
     * @returns {Promise<Object>} Encryption result with encrypted file path
     */
    async encryptFile(filePath, publicKeyPath, outputDir = null) {
        try {
            
            // 1. Validate input file exists
            if (!fs.existsSync(filePath)) {
                throw new Error(`Input file not found: ${filePath}`);
            }

            // 2. Validate public key exists
            if (!fs.existsSync(publicKeyPath)) {
                throw new Error(`Public key not found: ${publicKeyPath}`);
            }

            // 3. Read the file to encrypt (binary)
            const fileBuffer = fs.readFileSync(filePath);

            // 4. Read public key
            const publicKeyArmored = fs.readFileSync(publicKeyPath, 'utf8');
            const publicKey = await openpgp.readKey({
                armoredKey: publicKeyArmored,
            });

            // 5. Create PGP message from binary data
            const message = await openpgp.createMessage({
                binary: fileBuffer,
            });

            // 6. Encrypt the message
            const encrypted = await openpgp.encrypt({
                message,
                encryptionKeys: publicKey,
                format: 'binary', // Important for files
            });

            // 7. Determine output path
            const fileName = path.basename(filePath);
            const encryptedFileName = `${fileName}.pgp`;
            
            let encryptedFilePath;
            if (outputDir) {
                // Use specified output directory
                if (!fs.existsSync(outputDir)) {
                    fs.mkdirSync(outputDir, { recursive: true });
                }
                encryptedFilePath = path.join(outputDir, encryptedFileName);
            } else {
                // Save in same directory as original file
                encryptedFilePath = `${filePath}.pgp`;
            }

            // 8. Save encrypted file
            // fs.writeFileSync(encryptedFilePath, Buffer.from(encrypted));
            await fs.promises.writeFile(encryptedFilePath, Buffer.from(encrypted));

            return {
                success: true,
                originalFile: filePath,
                encryptedFile: encryptedFilePath,
                fileName: fileName,
                encryptedFileName: encryptedFileName,
                fileSize: fileBuffer.length,
                encryptedSize: Buffer.from(encrypted).length,
            };
        } catch (error) {
            console.error('❌ Encryption failed:', error.message);
            return {
                success: false,
                error: error.message,
                originalFile: filePath,
            };
        }
    }

    /**
     * Decrypt a PGP encrypted file
     * @param {string} encryptedFilePath - Path to the encrypted file
     * @param {string} privateKeyPath - Path to the private key file
     * @param {string} passphrase - Passphrase for the private key (if encrypted)
     * @param {string} outputPath - Output path for decrypted file (optional)
     * @returns {Promise<Object>} Decryption result
     */
    async decryptFile(encryptedFilePath, privateKeyPath, passphrase = '', outputPath = null) {
        try {
            // 0. Validate paths
            if (!fs.existsSync(encryptedFilePath)) {
                throw new Error(`Encrypted file not found: ${encryptedFilePath}`);
            }

            if (!fs.existsSync(privateKeyPath)) {
                throw new Error(`Private key not found: ${privateKeyPath}`);
            }

            // 1. Read encrypted file (binary format)
            const encryptedData = fs.readFileSync(encryptedFilePath);

            // 2. Read private key
            const privateKeyArmored = fs.readFileSync(privateKeyPath, 'utf8');
            let privateKey = await openpgp.readPrivateKey({
                armoredKey: privateKeyArmored,
            });

            // 3. Decrypt the private key if it's encrypted with a passphrase
            if (!privateKey.isDecrypted()) {
                if (!passphrase) {
                    throw new Error('Private key is encrypted but no passphrase provided. Please provide passphrase as parameter.');
                }
                privateKey = await openpgp.decryptKey({
                    privateKey: privateKey,
                    passphrase: passphrase,
                });
            }

            // 4. Read the encrypted message (binary format)
            const message = await openpgp.readMessage({
                binaryMessage: encryptedData,
            });

            // 5. Decrypt the message
            const { data: decrypted } = await openpgp.decrypt({
                message,
                decryptionKeys: privateKey,
                format: 'binary',
            });

            // 6. Determine output path
            let decryptedFilePath;
            if (outputPath) {
                decryptedFilePath = outputPath;
            } else {
                // Remove .pgp extension if it exists
                decryptedFilePath = encryptedFilePath.replace(/\.pgp$/, '');
                // If no .pgp was removed, append _decrypted
                if (decryptedFilePath === encryptedFilePath) {
                    decryptedFilePath = `${encryptedFilePath}_decrypted`;
                }
            }

            // 7. Save decrypted file
            fs.writeFileSync(decryptedFilePath, Buffer.from(decrypted));

            return {
                success: true,
                encryptedFile: encryptedFilePath,
                decryptedFile: decryptedFilePath,
                fileSize: Buffer.from(decrypted).length,
                message: `File decrypted successfully: ${path.basename(decryptedFilePath)}`
            };
        } catch (error) {
            console.error('❌ Decryption failed:', error.message);
            return {
                success: false,
                error: error.message,
                encryptedFile: encryptedFilePath,
            };
        }
    }

    /**
     * Batch encrypt multiple files
     * @param {Array<string>} filePaths - Array of file paths to encrypt
     * @param {string} publicKeyPath - Path to the public key file
     * @param {string} outputDir - Directory to save encrypted files
     * @returns {Promise<Object>} Batch encryption results
     */
    async encryptMultipleFiles(filePaths, publicKeyPath, outputDir) {
        const results = {
            success: [],
            failed: [],
            total: filePaths.length,
        };

        for (const filePath of filePaths) {
            const result = await this.encryptFile(filePath, publicKeyPath, outputDir);
            
            if (result.success) {
                results.success.push(result);
            } else {
                results.failed.push(result);
            }
        }

        return results;
    }
}

module.exports = PGPEncryptionService;
