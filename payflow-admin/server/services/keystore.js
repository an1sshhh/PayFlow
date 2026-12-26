let crypto = require('crypto');
const config = require("../config.js")
const dotenv = require('dotenv').config();

const ENC_KEY = process.env.SECRET_KEY;
const IV = process.env.IV;

let encrypt = ((val) => {
    let cipher = crypto.createCipheriv('aes-256-cbc', ENC_KEY, IV); // NOSONAR
    let encrypted = cipher.update(val, 'utf8', 'base64');
    encrypted += cipher.final('base64');
    return encrypted;
});

module.exports.decrypt = function (encrypted) {
    let decipher = crypto.createDecipheriv('aes-256-cbc', ENC_KEY, IV);
    let decrypted = decipher.update(encrypted, 'base64', 'utf8');
    return (decrypted + decipher.final('utf8'));
};

module.exports.decryptCreditCardNumber = function (encryptedData, encryptionKey) {
    try {
        if (!encryptedData || !encryptionKey) {
            console.warn('Missing encrypted data or encryption key for credit card decryption');
            return '****-****-****-****';
        }

        if (encryptedData.includes(':')) {
            const [ivHex, encryptedHex] = encryptedData.split(':');

            if (!ivHex || !encryptedHex) {
                console.warn('Invalid encrypted data format for credit card');
                return '****-****-****-****';
            }

            const iv = Buffer.from(ivHex, 'hex');
            const encrypted = Buffer.from(encryptedHex, 'hex');

            const key = crypto.createHash('sha256').update(encryptionKey).digest();

            const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
            let decrypted = decipher.update(encrypted, null, 'utf8');
            decrypted += decipher.final('utf8');

            return decrypted;
        }

        console.warn('Using legacy decryption method for credit card data. Consider migrating to IV-based encryption.');

        const algorithm = 'aes-256-cbc';
        const key = crypto.createHash('sha256').update(encryptionKey).digest();
        const iv = Buffer.alloc(16, 0);

        const decipher = crypto.createDecipheriv(algorithm, key, iv);
        let decrypted = decipher.update(encryptedData, 'hex', 'utf8');
        decrypted += decipher.final('utf8');

        return decrypted;

    } catch (error) {
        console.error('Credit card decryption error:', error.message);
        return '****-****-****-****';
    }
};

module.exports.encryptCreditCardNumber = function (plaintext, encryptionKey) {
    try {
        if (!plaintext || !encryptionKey) {
            throw new Error('Missing plaintext or encryption key');
        }

        const iv = crypto.randomBytes(16);

        const key = crypto.createHash('sha256').update(encryptionKey).digest();

        const cipher = crypto.createCipheriv('aes-256-cbc', key, iv); // NOSONAR
        let encrypted = cipher.update(plaintext, 'utf8', 'hex');
        encrypted += cipher.final('hex');

        return iv.toString('hex') + ':' + encrypted;

    } catch (error) {
        console.error('Credit card encryption error:', error.message);
        throw new Error('Failed to encrypt credit card data');
    }
};