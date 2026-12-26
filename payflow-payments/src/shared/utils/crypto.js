const crypto = require('crypto');

// AES settings
const ALGORITHM = 'aes-256-cbc';
const IV_LENGTH = 16; // AES block size

function getKey(secret) {
	// Derive a 32-byte key (for AES-256) from the secret
	return crypto.createHash('sha256').update(secret).digest();
}

module.exports.dataEncrypt = (data, secret) => {
	const iv = crypto.randomBytes(IV_LENGTH);
	const key = getKey(secret);
	const cipher = crypto.createCipheriv(ALGORITHM, key, iv);  //NOSONAR

	const encrypted = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);

	// Combine IV + encrypted data (Base64 encode for storage)
	return iv.toString('hex') + ':' + encrypted.toString('hex');
};

module.exports.dataDecrypt = (encryptedData, secret) => {
	const [ivHex, encryptedHex] = encryptedData.split(':');
	const iv = Buffer.from(ivHex, 'hex');
	const encryptedText = Buffer.from(encryptedHex, 'hex');
	const key = getKey(secret);

	const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
	const decrypted = Buffer.concat([decipher.update(encryptedText), decipher.final()]);

	return JSON.parse(decrypted.toString('utf8'));
};
