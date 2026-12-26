const {
    dataEncrypt,
    dataDecrypt
} = require("../services/crypto")
const keystore = require("../services/keystore")
const config = require("../config.js")
const crypto = require('crypto');
const forge = require('node-forge');

// Load RSA private key (PEM format)
const RSA_PRIVATE_KEY = config.rsa_private_key;

// Parse the RSA private key ONCE at module load into a native KeyObject.
// Re-parsing per request is wasteful, and the native OpenSSL path is ~27x
// faster than node-forge's pure-JS RSA (which blocks the event loop ~37ms/call).
let nativePrivateKey = null;
try {
    if (RSA_PRIVATE_KEY) {
        nativePrivateKey = crypto.createPrivateKey(RSA_PRIVATE_KEY);
    }
} catch (error) {
    console.error('Failed to parse RSA private key for native crypto; will fall back to node-forge:', error.message);
}

// Debug logging for this (very hot) middleware is off by default. It previously
// logged full request bodies and DECRYPTED payloads on every call — a perf drag
// (synchronous stdout writes on the event loop) and a PCI/data-handling risk.
// Enable only when debugging: DEBUG_CRYPT=true.
const CRYPT_DEBUG = process.env.DEBUG_CRYPT === 'true';

function aesGcmEncrypt(plaintext, key) {
    const iv = crypto.randomBytes(12); // 12 bytes for GCM
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    
    let encrypted = cipher.update(plaintext, 'utf8', 'base64');
    encrypted += cipher.final('base64');
    
    const authTag = cipher.getAuthTag();
    
    // Combine encrypted data and auth tag, then base64 encode
    const encryptedWithTag = Buffer.concat([
        Buffer.from(encrypted, 'base64'),
        authTag
    ]).toString('base64');
    
    return {
        encryptedData: encryptedWithTag,
        iv: iv
    };
}

function rsaEncryptKey(iv) {
    // Load RSA public key from config
    const publicKeyPem = config.rsa_public_key;
    if (!publicKeyPem) {
        throw new Error('RSA public key not found in config');
    }
    
    const publicKey = forge.pki.publicKeyFromPem(publicKeyPem);
    
    // Encrypt IV with RSA-OAEP
    const encryptedIv = publicKey.encrypt(iv.toString('binary'), 'RSA-OAEP', {
        md: forge.md.sha256.create(),
        mgf1: { md: forge.md.sha256.create() }
    });
    
    return Buffer.from(encryptedIv, 'binary').toString('base64');
}

function aesGcmEncryptWithStoredIV(data, key, iv) {
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    
    let encrypted = cipher.update(data, 'utf8');
    cipher.final();
    
    const tag = cipher.getAuthTag();
    const encryptedWithTag = Buffer.concat([encrypted, tag]);
    
    return {
        encryptedData: encryptedWithTag.toString('base64'),
        iv: iv
    };
}

function aesGcmDecrypt(encryptedData, key, iv) {
    // Decode base64 to buffer
    const encryptedBuffer = Buffer.from(encryptedData, 'base64');
    // Extract tag and ciphertext
    const tag = encryptedBuffer.slice(encryptedBuffer.length - 16);
    const ciphertext = encryptedBuffer.slice(0, encryptedBuffer.length - 16);
    
    try {
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
        decipher.setAuthTag(tag);
        let decrypted = Buffer.concat([
            decipher.update(ciphertext),
            decipher.final()
        ]);
        return decrypted.toString('utf8');
    } catch (err) { //NOSONAR
        console.error('AES-GCM decryption error:', err);
        throw err;
    }
}

function rsaDecryptKey(encryptedKey) {
    const encryptedBuffer = Buffer.from(encryptedKey, 'base64');

    // Fast path: native OpenSSL RSA-OAEP (SHA-256). Same padding/hash the client
    // uses (WebCrypto RSA-OAEP with SHA-256 => MGF1-SHA256), so this is a drop-in
    // for the node-forge call below. OAEP verifies padding, so a mismatch throws
    // rather than returning garbage — making the fallback safe.
    if (nativePrivateKey) {
        try {
            return crypto.privateDecrypt(
                {
                    key: nativePrivateKey,
                    padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
                    oaepHash: 'sha256'
                },
                encryptedBuffer
            );
        } catch (error) {
            console.error('Native RSA-OAEP decrypt failed, falling back to node-forge:', error.message);
        }
    }

    // Fallback: original node-forge path (pure-JS). Guarantees interop if the
    // native path is ever unavailable or mismatches.
    if (!RSA_PRIVATE_KEY) {
        throw new Error('RSA_PRIVATE_KEY is not configured');
    }
    const privateKey = forge.pki.privateKeyFromPem(RSA_PRIVATE_KEY);
    const encryptedBytes = encryptedBuffer.toString('binary');
    const decrypted = privateKey.decrypt(encryptedBytes, 'RSA-OAEP', {
        md: forge.md.sha256.create(),
        mgf1: { md: forge.md.sha256.create() }
    });
    return Buffer.from(decrypted, 'binary');
}

module.exports.resEncrypt = (req, res, next) => { // NOSONAR
    try {
        // Check if encryption is enabled from config
        const encryptionEnabled = config.encryption_enabled === 'true' || config.encryption_enabled === true;
        
        // Check encryption_enabled from headers first, then from body (after decryption if applicable)
        let clientEncryptionEnabledBody = undefined; // NOSONAR
        
        // First check headers
        if (req.headers['x-encryption-enabled']) {
            clientEncryptionEnabledBody = req.headers['x-encryption-enabled'] === 'true';
         
        } else if (req.body && req.body.encryption_enabled !== undefined) {
            // Check from body (after decryption)
            clientEncryptionEnabledBody = req.body.encryption_enabled === true;
        
        }
 
        // Validate encryption settings match between server and client
        if (encryptionEnabled !== clientEncryptionEnabledBody) {
            console.warn('Encryption mismatch - Server config vs Client:', encryptionEnabled, 'vs', clientEncryptionEnabledBody);
            
            // For authentication endpoints, allow with warning
            if (req.path && (req.path.includes('/login') || req.path.includes('/auth') || req.path.includes('/refresh') || req.path.includes('/forgotpassword'))) {
             
            } else {
                return res.status(400).json({
                    error: 'Encryption Configuration Mismatch',
                    message: `Server encryption is ${encryptionEnabled ? 'enabled' : 'disabled'} but client indicates ${clientEncryptionEnabledBody ? 'enabled' : 'disabled'}. Please check your environment configuration.`,
                    serverEncryption: encryptionEnabled,
                    clientEncryption: clientEncryptionEnabledBody
                });
            }
        }
        
        // Handle GET requests or requests without body - check for encryption headers
        if (!req.isAESGCMRequest && req.headers['x-encryption-iv'] && req.headers['x-encryption-key']) {
          
            try {
                // Decrypt the IV from headers using RSA private key
                const encryptedIv = req.headers['x-encryption-key'];
                let iv = rsaDecryptKey(encryptedIv);
                if (!Buffer.isBuffer(iv)) {
                    iv = Buffer.from(iv);
                }
                if (iv.length !== 12) {
                    if (typeof iv === 'string') {
                        iv = Buffer.from(iv, 'binary');
                    }
                    if (iv.length !== 12) {
                        throw new Error('IV must be 12 bytes for AES-GCM');
                    }
                }
                
                // Use common AES key from config
                let aesKeyHex = config.AES_SECRET;
                if (!aesKeyHex) {
                    throw new Error('AES_SECRET not configured');
                }
                let aesKey = Buffer.from(aesKeyHex, 'hex');
                
                // Set up request for AES-GCM encryption
                req.isAESGCMRequest = true;
                req.requestIV = iv;
                req.requestAESKey = aesKey;
                
              
            } catch (error) { //NOSONAR
                console.error('Error processing GET request encryption headers:', error);
                // Continue without encryption for this request
            }
        }
        
        // Only encrypt responses if both server and client have encryption enabled
        if (!encryptionEnabled || !clientEncryptionEnabledBody) {
          
            return next();
        }

        const originalSend = res.send; // NOSONAR
        const oldSend = res.send;
        res.send = function(data) { // NOSONAR
            // Skip encryption for certain response types
            if (data === null || data === undefined || typeof data === 'string' && data.includes('<!DOCTYPE')) {
                return oldSend.apply(res, arguments);
            }
            
            try {
                // Encrypt for AES-GCM requests (both POST requests with body and GET requests with headers)
                if (req.isAESGCMRequest && req.requestIV && req.requestAESKey) {
                    const dataString = typeof data === 'string' ? data : JSON.stringify(data);
                    const { encryptedData, iv } = aesGcmEncryptWithStoredIV(dataString, req.requestAESKey, req.requestIV); // NOSONAR
                    
                    res.setHeader('Content-Type', 'application/json');
                    return oldSend.call(res, JSON.stringify({
                        data: encryptedData,
                        // iv: req.requestIV.toString('base64')
                    }));
                } else if (req.isFormDataRequest && encryptionEnabled && clientEncryptionEnabledBody) {
                    // Handle FormData response encryption using same method as regular requests
                    try {
                        const dataString = typeof data === 'string' ? data : JSON.stringify(data);
                        
                        // Use the same IV and AES key that were used for request decryption
                        if (req.requestIV && req.requestAESKey) {
                            const { encryptedData } = aesGcmEncryptWithStoredIV(dataString, req.requestAESKey, req.requestIV);
                            
                            res.setHeader('Content-Type', 'application/json');
                            return oldSend.call(res, JSON.stringify({
                                data: encryptedData
                            }));
                        } else {
                            console.warn('FormData request missing encryption context, sending unencrypted response');
                            return oldSend.apply(res, arguments);
                        }
                    } catch (formEncryptErr) { //NOSONAR
                        console.error('FormData response encryption error:', formEncryptErr);
                        return oldSend.apply(res, arguments);
                    }
                } else {
                    return oldSend.apply(res, arguments);
                }
            } catch (e) { //NOSONAR
                console.error('Response encryption error:', e);
                // Keep original error handling - send original data on encryption error
                return oldSend.apply(res, arguments);
            }
        }
        next()
    } catch (err) { //NOSONAR
        res.sendStatus(500)
    }
};

module.exports.reqDecrypt = (req, res, next) => { // NOSONAR
    try {
        
        // Check if encryption is enabled from config
        const encryptionEnabled = config.encryption_enabled === 'true' || config.encryption_enabled === true;
    
        
        // First decrypt the request to check body encryption_enabled (if encrypted)
        let tempBody = req.body;
        let clientEncryptionEnabledBody = undefined; // NOSONAR
        
        // Check encryption_enabled from headers first
        if (req.headers['x-encryption-enabled']) {
            clientEncryptionEnabledBody = req.headers['x-encryption-enabled'] === 'true';
        } else {
            // Try to decrypt and extract encryption_enabled from body if it's encrypted
            // NOTE: We attempt decryption regardless of server encryption config to check client's preference
            if (req.body && req.body.data && req.body.key) { // NOSONAR
                try {
                    // Decrypt the IV (key) using RSA private key
                    let iv = rsaDecryptKey(req.body.key);
                    if (!Buffer.isBuffer(iv)) {
                        iv = Buffer.from(iv);
                    }
                    if (iv.length !== 12) {
                        if (typeof iv === 'string') {
                            iv = Buffer.from(iv, 'binary');
                        }
                    }
                    
                    // Use common AES key from config
                    let aesKeyHex = config.AES_SECRET;
                    if (!aesKeyHex) {
                        throw new Error('AES_SECRET not set in config/.env - cannot decrypt request');
                    }
                    let aesKey = Buffer.from(aesKeyHex, 'hex');
                    
                    // Decrypt the data to check encryption_enabled
                    const decrypted = aesGcmDecrypt(req.body.data, aesKey, iv);
                 
                    tempBody = JSON.parse(decrypted);
                    clientEncryptionEnabledBody = req.body.encryption_enabled;
                } catch (decryptError) {  //NOSONAR
                    console.warn('Could not decrypt request to check encryption_enabled:', decryptError.message);
                    console.error('Decryption error details:', decryptError);
                    // If decryption fails, assume client doesn't want encryption
                    clientEncryptionEnabledBody = false;
                }
            } else if (req.body && typeof req.body === 'object') {
                // For plain requests, check encryption_enabled directly
                clientEncryptionEnabledBody = req.body.encryption_enabled;
            } else {
              
            }
        }
        
        
        // Validate encryption settings match between server and client
        if (encryptionEnabled !== clientEncryptionEnabledBody) {
            console.warn('Encryption mismatch - Server config vs Client:', encryptionEnabled, 'vs', clientEncryptionEnabledBody);
            
            // For authentication endpoints, allow with warning
            if (req.path && (req.path.includes('/login') || req.path.includes('/auth') || req.path.includes('/refresh') || req.path.includes('/forgotpassword'))) {

            } else {
                return res.status(400).json({
                    error: 'Encryption Configuration Mismatch',
                    message: `Server encryption is ${encryptionEnabled ? 'enabled' : 'disabled'} but client indicates ${clientEncryptionEnabledBody ? 'enabled' : 'disabled'}. Please check your environment configuration.`,
                    serverEncryption: encryptionEnabled,
                    clientEncryption: clientEncryptionEnabledBody
                });
            }
        }
        
        const exceptionPath = ["/login", "/update/forgotpassword", "/base/checkotp", "/base/sendOTPVerify", "/update/merchantpassword"];
        let secret_key = keystore.decrypt(config.encrypt_password)//"Th!$_0ur_$3cr3t"
        if (!exceptionPath.includes(req.path) && req.user) {
            secret_key = req.user.id
        }
        
        // Only decrypt if both server and client have encryption enabled
        if (!encryptionEnabled || !clientEncryptionEnabledBody) {
          
            // Mark as non-encrypted request
            req.isAESGCMRequest = false;
            
            // Remove encryption_enabled from body if it exists in plain requests
            if (req.body && req.body.encryption_enabled !== undefined) {
                delete req.body.encryption_enabled;
            }
            return next();
        }
        
        // Handle GET requests with encryption headers
        if ((req.method === 'GET' || !req.body) && req.headers['x-encryption-iv'] && req.headers['x-encryption-key']) {

            
            // Decrypt the IV (key) using RSA private key
            let iv = rsaDecryptKey(req.headers['x-encryption-key']);
            
            // Ensure IV is a Buffer of length 12
            if (!Buffer.isBuffer(iv)) {
                iv = Buffer.from(iv);
            }
            if (iv.length !== 12) {
                // Try to fix: if it's a string, convert to Buffer
                if (typeof iv === 'string') {
                    iv = Buffer.from(iv, 'binary');
                }
                // If still not 12 bytes, log error and abort
                if (iv.length !== 12) {
                    console.error('IV after RSA decryption is not 12 bytes for GET request:', iv.length);
                    throw new Error('Invalid IV length for GET request AES-GCM');
                }
            }
            
            // Store the IV and AES key in req object for response encryption
            req.requestIV = iv;
            req.requestAESKey = Buffer.from(config.AES_SECRET, 'hex');
            req.isAESGCMRequest = true;
            
            // No need to decrypt body for GET requests, just set up encryption context
            return next();
        }
        
        // If request is encrypted with AES-GCM and IV is encrypted with RSA
        if (req.body && req.body.data && req.body.key) {
            // Decrypt the IV (key) using RSA private key
            let iv = rsaDecryptKey(req.body.key);
            // Ensure IV is a Buffer of length 12
            if (!Buffer.isBuffer(iv)) {
                iv = Buffer.from(iv);
            }
            if (iv.length !== 12) {
                // Try to fix: if it's a string, convert to Buffer
                if (typeof iv === 'string') {
                    iv = Buffer.from(iv, 'binary');
                }
                // If still not 12 bytes, log error and abort
                if (iv.length !== 12) {
                    console.error('IV after RSA decryption is not 12 bytes:', iv.length);
                    throw new Error('Invalid IV length for AES-GCM');
                }
            }
            
            // Store the IV and AES key in req object for response encryption
            req.requestIV = iv;
            req.requestAESKey = Buffer.from(config.AES_SECRET, 'hex');
            req.isAESGCMRequest = true;
            
            // Use common AES key from config (from .env)
            let aesKeyHex = config.AES_SECRET;
            if (!aesKeyHex) {
                throw new Error('AES_SECRET not set in config/.env');
            }
            // Convert hex string to Buffer
            let aesKey = Buffer.from(aesKeyHex, 'hex');
            // Decrypt the data using AES-GCM
            const decrypted = aesGcmDecrypt(req.body.data, aesKey, iv);
            req.body = JSON.parse(decrypted);
            
            // Remove encryption_enabled from the decrypted body since it's no longer needed
            if (req.body && req.body.encryption_enabled !== undefined) {
                delete req.body.encryption_enabled;
            }
        } else if (encryptionEnabled && clientEncryptionEnabledBody && req.body && req.body.fd_chk) {
            // Handle FormData encryption when encryption is enabled
            req.isFormDataRequest = true;
            const result = formDataConvert(req.body, secret_key);
            req.body = result.body;
            
            // Store encryption context for response encryption
            if (result.iv && result.aesKey) {
                req.requestIV = result.iv;
                req.requestAESKey = result.aesKey;
            }
        } else if (encryptionEnabled && clientEncryptionEnabledBody) {
            // Handle legacy encryption when encryption is enabled
            const decryptData = req.body ? req.body.data : ""
            req.body = decryptData ? dataDecrypt(decryptData, secret_key) : {}
        } else {
            // Encryption is disabled, keep request body as is
          
            req.isAESGCMRequest = false;
            // req.body remains unchanged for plain requests
        }
        next()
    } catch (err) { //NOSONAR
        console.error('Request decryption error:', err);
        res.sendStatus(500)
    }
};

function formDataConvert(fData, secret_key) {
    try {
        let obj = {}
        let encryptionContext = { iv: null, aesKey: null };
        delete fData.fd_chk
        
        const data = Object.keys(fData).map(key => { // NOSONAR
            if (fData[key] == undefined || fData[key] == null) {
                obj[key] = fData[key]
                return key
            } else {
                // Check if this field has an associated encrypted key (AES-GCM with RSA)
                const keyField = key + '_key';
                if (fData[keyField]) {
                    try {
                        // Decrypt the IV using RSA private key
                        const encryptedIv = fData[keyField];
                        const iv = rsaDecryptKey(encryptedIv);
                        
                        // Use common AES key from config
                        let aesKeyHex = config.AES_SECRET;
                        if (!aesKeyHex) {
                            console.error('AES_SECRET not configured for FormData decryption');
                            obj[key] = fData[key]; // Return as is if no AES key
                            return key;
                        }
                        
                        let aesKey = Buffer.from(aesKeyHex, 'hex');
                        if (aesKey.length !== 32) {
                            console.error('AES_SECRET must be 32 bytes for AES-256-GCM');
                            obj[key] = fData[key]; // Return as is if invalid key
                            return key;
                        }
                        
                        // Store encryption context from first encrypted field for response encryption
                        if (!encryptionContext.iv) {
                            encryptionContext.iv = iv;
                            encryptionContext.aesKey = aesKey;
                        }
                        
                        // Decrypt the field data using AES-GCM
                        const decryptedValue = aesGcmDecrypt(fData[key], aesKey, iv);
                        obj[key] = JSON.parse(decryptedValue);
                        
                        // Remove the key field from processing
                        delete fData[keyField];
                        
                    } catch (decryptErr) {  //NOSONAR
                        console.error(`Failed to decrypt FormData field ${key}:`, decryptErr);
                        // Fallback to old decryption method
                        obj[key] = dataDecrypt(fData[key], secret_key);
                    }
                } else {
                    // No associated key field, use old decryption method
                    obj[key] = dataDecrypt(fData[key], secret_key);
                }
                return key;
            }
        });
        
        return {
            body: obj,
            iv: encryptionContext.iv,
            aesKey: encryptionContext.aesKey
        };
    } catch (err) {  //NOSONAR
        console.error('FormData conversion error:', err);
        return {
            body: {},
            iv: null,
            aesKey: null
        };
    }
}