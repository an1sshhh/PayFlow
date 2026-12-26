const crypto = require('crypto');
const zlib = require('zlib');

// Maximum plaintext size (bytes) to allow encryption. Default 50MB.
const MAX_PLAINTEXT_BYTES = parseInt(process.env.RSA_MAX_PLAINTEXT_BYTES || String(50 * 1024 * 1024), 10);
// If set to 'true', attempt gzip compression before rejecting large payloads.
const ENABLE_RSA_COMPRESSION = (process.env.RSA_ENABLE_COMPRESSION || 'false').toLowerCase() === 'true';

/**
 * Middleware to decrypt incoming request body using RSA private key
 */
function rsaDecryptMiddleware(req, privateKeyInput) {
	const payload = req.body;
	privateKeyInput = privateKeyInput.replace(/\\n/g, '\n').replace(/^'|'$/g, '');
	if (!payload) throw new Error('No payload provided');

	if (payload.encryptedKey && payload.encryptedData) {
		const encryptedKeyBuf = Buffer.from(payload.encryptedKey, 'base64');
		const privKey = privateKeyInput;
		const symKey = crypto.privateDecrypt(
			{
				key: privKey,
				padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
				oaepHash: 'sha256',
			},
			encryptedKeyBuf
		);

		const packaged = Buffer.from(payload.encryptedData, 'base64');
		const iv = packaged.slice(0, 12);
		const authTag = packaged.slice(12, 28);
		const ciphertext = packaged.slice(28);

		const decipher = crypto.createDecipheriv('aes-256-gcm', symKey, iv);
		decipher.setAuthTag(authTag);
		const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
		return JSON.parse(decrypted);
	}

	if (payload.encrypted) {
		const buffer = Buffer.from(payload.encrypted, 'base64');
		const privKey = privateKeyInput;
		const decrypted = crypto.privateDecrypt(
			{
				key: privKey,
				padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
			},
			buffer
		);
		return JSON.parse(decrypted.toString('utf8'));
	}

	throw new Error('Unsupported payload format');
}

function rsaEncryptMiddleware(publicKeyInput, data) {
	if (!publicKeyInput) throw new Error('RSA public key is required for encryption');
	const pubKey = publicKeyInput.replace(/\\n/g, '\n').replace(/^'|'$/g, '');
	let key = pubKey;
	if (!/-----BEGIN [A-Z ]+-----/.test(key)) {
		const raw = key.replace(/\s+/g, '');
		key = '-----BEGIN PUBLIC KEY-----' + raw.match(/.{1,64}/g).join('\n') + '-----END PUBLIC KEY-----';
	}
	// Symmetric key and iv
	const symKey = crypto.randomBytes(32); // AES-256
	const iv = crypto.randomBytes(12); // recommended IV size for GCM

	// Prepare plaintext buffer
	let plaintextBuffer = Buffer.isBuffer(data)
		? data
		: Buffer.from(typeof data === 'string' ? data : JSON.stringify(data), 'utf8');

	// If payload is too large, optionally try gzip compression, else reject early with a clear error
	if (plaintextBuffer.length > MAX_PLAINTEXT_BYTES) {
		if (ENABLE_RSA_COMPRESSION) {
			try {
				const gz = zlib.gzipSync(plaintextBuffer);
				// only accept compressed payload if it reduces size below limit
				if (gz.length <= MAX_PLAINTEXT_BYTES) {
					plaintextBuffer = gz;
				} else {
					throw new Error(`Payload too large after gzip: ${gz.length} bytes (limit ${MAX_PLAINTEXT_BYTES})`);
				}
			} catch (err) {
				throw new Error(
					`Payload too large to encrypt: ${plaintextBuffer.length} bytes; compression failed or insufficient`
				);
			}
		} else {
			throw new Error(
				`Payload too large to encrypt: ${plaintextBuffer.length} bytes (limit ${MAX_PLAINTEXT_BYTES}). Set RSA_ENABLE_COMPRESSION=true to attempt gzip.`
			);
		}
	}

	// Encrypt data with AES-256-GCM
	const cipher = crypto.createCipheriv('aes-256-gcm', symKey, iv);
	const encrypted = Buffer.concat([cipher.update(plaintextBuffer), cipher.final()]);
	const authTag = cipher.getAuthTag();

	// Package iv + authTag + ciphertext
	const packaged = Buffer.concat([iv, authTag, encrypted]).toString('base64');

	// Encrypt symmetric key with RSA-OAEP SHA-256
	const encryptedKeyBuf = crypto.publicEncrypt(
		{
			key: key,
			padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
			oaepHash: 'sha256',
		},
		symKey
	);

	return {
		encryptedKey: encryptedKeyBuf.toString('base64'),
		encryptedData: packaged,
	};
}

module.exports = {
	rsaDecryptMiddleware,
	rsaEncryptMiddleware,
};
