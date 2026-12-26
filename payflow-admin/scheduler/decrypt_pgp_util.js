#!/usr/bin/env node

const path = require('path');
const fs = require('fs');
const PGPEncryptionService = require('./sevices/pgp_encryption');

/**
 * PGP Decryption Utility
 * 
 * Decrypts PGP encrypted files using private key
 * 
 * Usage Examples:
 *   node decrypt_pgp_util.js <encrypted_file> <output_file> <private_key_path> [key_passphrase]
 *   
 * Example:
 *   node decrypt_pgp_util.js ./encrypted.csv.pgp ./decrypted.csv ./pgp_enc_keys/SIT/private.key "key-passphrase"
 *   node decrypt_pgp_util.js ./encrypted.csv.pgp ./decrypted.csv ./pgp_enc_keys/SIT/private.key
 */

const args = process.argv.slice(2);


// Validate arguments
if (args.length < 3) {
    process.exit(1);
}

const encryptedFilePath = args[0];
const outputFilePath = args[1];
const privateKeyPath = args[2];
const providedKeyPassphrase = args.length > 3 ? args[3] : null;

// Validate file paths
if (!fs.existsSync(encryptedFilePath)) {
    console.error(`❌ Error: Encrypted file not found: ${encryptedFilePath}`);
    process.exit(1);
}

if (!fs.existsSync(privateKeyPath)) {
    console.error(`❌ Error: Private key file not found: ${privateKeyPath}`);
    process.exit(1);
}

async function decryptFile() {
    try {
        const pgpService = new PGPEncryptionService();
        
        // Determine key passphrase
        let keyPassphrase = '';
        if (providedKeyPassphrase !== null) {
            keyPassphrase = providedKeyPassphrase;
        }
        // Perform decryption
        const result = await pgpService.decryptFile(
            encryptedFilePath,
            privateKeyPath,
            keyPassphrase,
            outputFilePath
        );
        
        if (!result.success) {
            console.log(`Error: ${result.error}\n`);
            process.exit(1); 
        }
        
    } catch (error) {
        console.error(`\n❌ Fatal Error: ${error.message}`);
        console.error(error.stack);
        process.exit(1);
    }
}

// Run decryption
decryptFile().catch(error => {
    console.error(`\n❌ Error: ${error.message}`);
    process.exit(1);
});
