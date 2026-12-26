const fs = require('fs');
const path = require('path');
const openpgp = require('openpgp');

/**
 * PGP Encryption Service
 * Provides utilities for PGP decryption of files
 */
class PGPEncryptionService {
    /**
     * Decrypt a PGP encrypted file using key content (from database)
     * 
     * @param {string} encryptedFilePath - Path to the encrypted file
     * @param {string} privateKeyContent - Private key content as string (PEM format)
     * @param {string} passphrase - Passphrase for the private key (if encrypted)
     * @param {string} outputPath - Output path for decrypted file (optional)
     * @returns {Promise<Object>} Decryption result
     */
    async decryptFileWithKeyContent(encryptedFilePath, privateKeyContent, passphrase = '', outputPath = null) {
        try {
            // Validate inputs
            if (!fs.existsSync(encryptedFilePath)) {
                throw new Error(`Encrypted file not found: ${encryptedFilePath}`);
            }

            if (!privateKeyContent || typeof privateKeyContent !== 'string') {
                throw new Error('Private key content is required and must be a string');
            }

            console.log(`[PGP] Decrypting file: ${encryptedFilePath}`);

            // 1. Read encrypted file (binary format)
            const encryptedData = fs.readFileSync(encryptedFilePath);

            // 2. Read private key from content
            let privateKey = await openpgp.readPrivateKey({
                armoredKey: privateKeyContent,
            });

            // 3. Decrypt the private key if it's encrypted with a passphrase
            if (!privateKey.isDecrypted()) {
                if (!passphrase) {
                    throw new Error('Private key is encrypted but no passphrase provided');
                }
                console.log('[PGP] Decrypting private key with passphrase...');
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
            console.log('[PGP] Decrypting message...');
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
                // Remove .pgp or .gpg extension
                decryptedFilePath = encryptedFilePath.replace(/\.(pgp|gpg)$/, '');
                // If no extension was removed, append _decrypted
                if (decryptedFilePath === encryptedFilePath) {
                    decryptedFilePath = `${encryptedFilePath}_decrypted`;
                }
            }

            // 7. Save decrypted file
            fs.writeFileSync(decryptedFilePath, Buffer.from(decrypted));

            console.log(`[PGP] File decrypted successfully: ${decryptedFilePath}`);

            return {
                success: true,
                encryptedFile: encryptedFilePath,
                decryptedFile: decryptedFilePath,
                fileSize: Buffer.from(decrypted).length,
                message: `File decrypted successfully: ${path.basename(decryptedFilePath)}`
            };

        } catch (error) {
            console.error('[PGP] Decryption failed:', error.message);
            return {
                success: false,
                error: error.message,
                encryptedFile: encryptedFilePath,
            };
        }
    }

    /**
     * Decrypt a PGP encrypted file using a key file path
     * 
     * @param {string} encryptedFilePath - Path to the encrypted file
     * @param {string} privateKeyPath - Path to the private key file
     * @param {string} passphrase - Passphrase for the private key (if encrypted)
     * @param {string} outputPath - Output path for decrypted file (optional)
     * @returns {Promise<Object>} Decryption result
     */
    async decryptFile(encryptedFilePath, privateKeyPath, passphrase = '', outputPath = null) {
        try {
            // Validate inputs
            if (!fs.existsSync(encryptedFilePath)) {
                throw new Error(`Encrypted file not found: ${encryptedFilePath}`);
            }

            if (!fs.existsSync(privateKeyPath)) {
                throw new Error(`Private key file not found: ${privateKeyPath}`);
            }

            // Read the private key from file
            const privateKeyContent = fs.readFileSync(privateKeyPath, 'utf8');

            // Delegate to decryptFileWithKeyContent
            return await this.decryptFileWithKeyContent(
                encryptedFilePath,
                privateKeyContent,
                passphrase,
                outputPath
            );

        } catch (error) {
            console.error('[PGP] Decryption failed:', error.message);
            return {
                success: false,
                error: error.message,
                encryptedFile: encryptedFilePath,
            };
        }
    }
}

module.exports = PGPEncryptionService;
