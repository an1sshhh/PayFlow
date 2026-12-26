const crypto = require("crypto");
const config = require("../config.js");
const Cryptr = require("cryptr");
const CryptoJS = require("crypto-js")

const iv = "7c2127a1c79d5155";

// scryptSync is deliberately slow (~30ms) and blocks the event loop, but its
// output only depends on AES_SECRET. Derive the key once per secret and reuse it.
let aesKeyCache = null;
function aes256Key() {
    const secret = config.AES_SECRET;
    if (!aesKeyCache || aesKeyCache.secret !== secret) {
        aesKeyCache = { secret, key: crypto.scryptSync(secret, 'salt', 32) };
    }
    return aesKeyCache.key;
}

module.exports.aes256Encrypt=(message)=>{
    const key = aes256Key();
    const encrypter = crypto.createCipheriv("aes-256-cbc", key, iv); // NOSONAR
    let encryptedMsg = encrypter.update(message, "utf8", "hex"); 
    encryptedMsg += encrypter.final("hex");
    return encryptedMsg
}

module.exports.aes256Decrypt=(message)=>{
    const key = aes256Key();
    const decrypter = crypto.createDecipheriv("aes-256-cbc", key, iv);
    let decryptedMsg = decrypter.update(message, "hex", "utf8");
    // AES-256-CBC withholds the final block (and strips PKCS#7 padding) until
    // final() is called. Without it, any plaintext that fits in a single
    // 16-byte block — e.g. a 10-char PAN card number — decrypts to an empty
    // string, and longer values are silently truncated by one block.
    decryptedMsg += decrypter.final("utf8");
    return decryptedMsg
}

module.exports.encrypt=(message)=>{
    const cryptr = new Cryptr(config.AES_SECRET);
    return cryptr.encrypt(message)
}

// Same output/input format as encrypt()/decrypt(), but the 100k-iteration PBKDF2
// runs on the libuv thread pool instead of blocking the event loop. Use these
// wherever the caller can await (e.g. Mongoose hooks over many values).
module.exports.encryptAsync=(message)=>{
    const cryptr = new Cryptr.CryptrAsync(config.AES_SECRET);
    return cryptr.encrypt(message)
}

module.exports.decryptAsync=(message)=>{
    const cryptr = new Cryptr.CryptrAsync(config.AES_SECRET);
    return cryptr.decrypt(message)
}

module.exports.decrypt=(message)=>{
    const cryptr = new Cryptr(config.AES_SECRET);
    return cryptr.decrypt(message)
}

// Process-wide cache of decrypted auth tokens. Cryptr.decrypt runs a synchronous
// 100k-iteration PBKDF2 (~35-50ms) that blocks the event loop, and a session
// sends the SAME ciphertext on every request, so without this every API call
// (incl. the 20s auto-refresh polls) pays it again. Entries are keyed by the
// exact ciphertext, expire after TOKEN_CACHE_TTL_MS and the map is capped at
// TOKEN_CACHE_MAX (oldest-used evicted first; Map keeps insertion order).
// jwt.verify and the DB session check still run on every request, so token
// expiry and logout behave exactly as before.
const TOKEN_CACHE_TTL_MS = 5 * 60 * 1000;
const TOKEN_CACHE_MAX = 500;
const tokenCache = new Map();

function tokenCacheGet(message) {
    const hit = tokenCache.get(message);
    if (!hit) return undefined;
    if (hit.expiresAt <= Date.now()) {
        tokenCache.delete(message);
        return undefined;
    }
    // Re-insert so the most recently used entry is the last to be evicted.
    tokenCache.delete(message);
    tokenCache.set(message, hit);
    return hit.val;
}

function tokenCacheSet(message, val) {
    tokenCache.set(message, { val, expiresAt: Date.now() + TOKEN_CACHE_TTL_MS });
    if (tokenCache.size > TOKEN_CACHE_MAX) {
        tokenCache.delete(tokenCache.keys().next().value);
    }
}

// Decrypt an auth token at most once per request AND at most once per
// TOKEN_CACHE_TTL_MS per distinct token. The plaintext is also cached on req,
// keyed by the exact source string so a different token can never return a
// stale value. On a decrypt failure nothing is cached, so invalid tokens still
// throw and fall through to the existing IP-fallback / 401 handling unchanged.
module.exports.decryptCached=(req, message)=>{
    if (req && req._authDecryptSrc === message && req._authDecryptVal !== undefined) {
        return req._authDecryptVal;
    }
    let val = tokenCacheGet(message);
    if (val === undefined) {
        val = module.exports.decrypt(message);
        tokenCacheSet(message, val);
    }
    if (req) {
        req._authDecryptSrc = message;
        req._authDecryptVal = val;
    }
    return val;
}


module.exports.dataEncrypt=(data,secret)=>{
    return CryptoJS.AES.encrypt(JSON.stringify(data), secret).toString();
}
module.exports.dataDecrypt=(data,secret)=>{
   return JSON.parse(CryptoJS.AES.decrypt(data, secret).toString(CryptoJS.enc.Utf8))
}

