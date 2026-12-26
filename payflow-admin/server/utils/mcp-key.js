'use strict';

/**
 * Per-merchant MCP key: `vmcp_<key_id>_<secret>`.
 *
 *   key_id  16 hex chars. Public lookup handle: safe to show, store and log.
 *   secret  64 hex chars (256 random bits). Shown once at issue, never stored.
 *
 * The MCP server (mcp/merchantKey.js in the hosted-page repo) looks the row up by
 * key_id and compares sha256(secret) with the stored key_hash. So what is stored
 * must be the hash of the SECRET HALF ONLY. Hashing the whole token would make
 * every key fail to authenticate. Contract: MCP_ADMIN_PANEL.md section 10.
 */

const crypto = require('crypto');
const { encryptAsync, decryptAsync } = require('../services/crypto');

const KEY_PREFIX = 'vmcp_';
const KEY_ID_PATTERN = /^[0-9a-f]{16}$/;
const TOKEN_PATTERN = /^vmcp_([0-9a-f]{16})_([0-9a-f]{64})$/;

/** Hex SHA-256 of the secret half of a key: the only thing stored. */
function hashSecret(secret) {
    return crypto.createHash('sha256').update(String(secret ?? ''), 'utf8').digest('hex');
}

/**
 * Mint a new key.
 * @returns {{token: string, keyId: string, keyHash: string}} Show `token` once and never keep it; store `keyId` and `keyHash`.
 */
function generateMerchantKey() {
    const keyId = crypto.randomBytes(8).toString('hex');
    const secret = crypto.randomBytes(32).toString('hex');
    return { token: `${KEY_PREFIX}${keyId}_${secret}`, keyId, keyHash: hashSecret(secret) };
}

/**
 * The token, encrypted with AES_SECRET, for `key_token_enc`. This is what lets an admin show the token again;
 * the MCP server never reads it (it checks `key_hash`). Only the admin panel can open it.
 * @returns {Promise<string>}
 */
const sealToken = (token) => encryptAsync(token);

/**
 * Opens a stored copy. Returns the token only if it is well formed, belongs to `keyId`, and its secret hashes
 * to `keyHash`: what is shown is exactly what authenticates. Anything else (corrupt, another key, AES_SECRET
 * changed) is null, never a partial value.
 * @returns {Promise<string|null>}
 */
async function openToken(sealed, { keyId, keyHash }) {
    try {
        const token = await decryptAsync(String(sealed ?? ''));
        const parts = TOKEN_PATTERN.exec(token);
        if (!parts || parts[1] !== keyId || hashSecret(parts[2]) !== keyHash) return null;
        return token;
    } catch {
        return null;
    }
}

/**
 * Reads the optional `expected_key_id` from a request body: the key the operator
 * was looking at, so a stale screen cannot rotate or revoke a newer key.
 * @returns {string|null|undefined|false} undefined = not sent, null = "had no key", a key id, or false = malformed.
 */
function parseExpectedKeyId(body) {
    if (!body || body.expected_key_id === undefined) return undefined;
    if (body.expected_key_id === null) return null;
    return typeof body.expected_key_id === 'string' && KEY_ID_PATTERN.test(body.expected_key_id) ? body.expected_key_id : false;
}

module.exports = { KEY_PREFIX, KEY_ID_PATTERN, hashSecret, generateMerchantKey, sealToken, openToken, parseExpectedKeyId };
