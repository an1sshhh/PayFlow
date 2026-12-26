const axios = require('axios');
const crypto = require('crypto');
const merchant = require('../models/merchant');
const config = require('../config.js');

/**
 * Encrypt token using AES-256-CBC
 * @param {string} token - Token to encrypt
 * @param {string} aesSalt - AES salt from merchant
 * @returns {string} Encrypted token in hex format
 */
function encryptToken(token, aesSalt) {
    if (!aesSalt) {
        throw new Error('AES salt is required for encryption');
    }

    // Derive 32-byte key from salt using SHA-256
    const key = crypto.createHash('sha256').update(aesSalt).digest();
    // Generate random 16-byte IV
    const iv = crypto.randomBytes(16);
    // Encrypt
    const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
    let encrypted = cipher.update(token, 'utf8');
    encrypted = Buffer.concat([encrypted, cipher.final()]);
    // Prepend IV to encrypted data
    const encryptedWithIV = Buffer.concat([iv, encrypted]);
    return encryptedWithIV.toString('hex');
}

class TokenService {
    /**
     * Check if token needs refresh (based on configured retry minutes)
     * @param {Date} lastUpdated - Last token update timestamp
     * @returns {boolean} True if token needs refresh
     */
    isTokenExpired(lastUpdated) {
        if (!lastUpdated) return true;

        const now = new Date();
        const timeDiff = (now - new Date(lastUpdated)) / (1000 * 60); // Difference in minutes
        const retryMinutes = config.retryMinutes || 55;
        return timeDiff >= retryMinutes;
    }

    /**
     * Get merchant information by MID
     * @param {string} mid - Merchant ID
     * @returns {Promise<Object>} Merchant data
     */
    async getMerchantData(mid) {
        const merchantData = await merchant.findOne({ mid }).lean();
        return merchantData;
    }

    /**
     * Check if stored token is valid
     * @param {string} mid - Merchant ID
     * @returns {Promise<Object>} Token validation result
     */
    async checkStoredToken(mid) {
        const merchantData = await this.getMerchantData(mid);

        if (!merchantData) {
            return {
                isValid: false,
                shouldFetch: true,
                reason: 'Merchant not found',
            };
        }

        // Case 1: No token exists - need to fetch
        if (!merchantData.token_storage) {
            return {
                isValid: false,
                shouldFetch: true,
                reason: 'No token exists',
            };
        }

        // Case 2: Token exists but no timestamp - need to fetch and update timestamp
        if (merchantData.token_storage && !merchantData.token_updatedAt) {
            return {
                isValid: false,
                shouldFetch: true,
                reason: 'Token exists but missing timestamp',
            };
        }

        // Case 3: Both token and timestamp exist - check if expired
        if (merchantData.token_storage && merchantData.token_updatedAt) {
            const isExpired = this.isTokenExpired(merchantData.token_updatedAt);

            if (!isExpired) {
                // Case 3a: Token still valid (less than retry minutes) - don't fetch
                const retryMinutes = config.retryMinutes || 55;
                return {
                    isValid: true,
                    shouldFetch: false,
                    token: merchantData.token_storage,
                    reason: `Token still valid (less than ${retryMinutes} minutes)`,
                };
            }

            // Case 3b: Token expired (retry minutes passed) - need to fetch
            const retryMinutes = config.retryMinutes || 55;
            return {
                isValid: false,
                shouldFetch: true,
                reason: `Token expired (${retryMinutes}+ minutes passed)`,
            };
        }

        // Fallback - should not reach here
        return {
            isValid: false,
            shouldFetch: true,
            reason: 'Unknown state',
        };
    }

    /**
     * Generate new OAuth2 token from external provider
     * @param {Object} merchantData - Merchant information
     * @returns {Promise<Object>} Token generation result
     */
    async generateNewToken(merchantData) {
        const oauth2Config = merchantData.oauth2_config || {};
        const { client_id, client_secret, grant_type } = oauth2Config;

        // Validate required OAuth2 credentials
        if (!client_id || !client_secret) {
            throw new Error('Client credentials not found in merchant oauth2_config');
        }

        // Validate token API URL
        const tokenUrl = merchantData.token_api;
        if (!tokenUrl) {
            throw new Error('Token API URL not configured');
        }

        // Validate AES salt for encryption
        const aesSalt = merchantData.aes_salt;
        if (!aesSalt) {
            throw new Error('AES salt not configured for merchant');
        }

        // Prepare request body
        const requestBody = {
            grant_type: grant_type || 'client_credentials',
            client_id,
            client_secret,
        };

        // Request token from external provider
        const response = await axios.post(
            tokenUrl,
            new URLSearchParams(requestBody).toString(),
            {
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded',
                },
                timeout: 10000, // 10 second timeout
            }
        );

        // Encrypt token before returning
        const encryptedToken = encryptToken(response.data.access_token, aesSalt);

        return {
            access_token: encryptedToken,
            token_type: response.data.token_type,
            expires_in: response.data.expires_in,
        };
    }

    /**
     * Store token in merchant document
     * @param {string} mid - Merchant ID
     * @param {string} token - Access token to store
     * @returns {Promise<Object>} Update result
     */
    async storeToken(mid, token) {
        const updateResult = await merchant.updateOne(
            { mid },
            {
                $set: {
                    token_storage: token,
                    token_updatedAt: new Date(),
                },
            }
        );

        return updateResult;
    }

    /**
     * Main method to get or refresh token
     * @param {string} mid - Merchant ID
     * @returns {Promise<Object>} Token result
     */
    async getOrRefreshToken(mid) {
        // Check if stored token is valid
        const tokenCheck = await this.checkStoredToken(mid);

        // If token is valid and less than 55 minutes old, return it without API call
        if (tokenCheck.isValid && !tokenCheck.shouldFetch) {
            return {
                success: true,
                fromCache: true,
                token: tokenCheck.token,
                message: tokenCheck.reason,
            };
        }

        // Need to fetch new token from API
        const merchantData = await this.getMerchantData(mid);

        if (!merchantData) {
            throw new Error('Merchant not found');
        }

        // Generate new token from external API
        const tokenData = await this.generateNewToken(merchantData);

        // Store token and timestamp in database
        await this.storeToken(mid, tokenData.access_token);

        return {
            success: true,
            fromCache: false,
            token: tokenData.access_token,
            tokenType: tokenData.token_type,
            expiresIn: tokenData.expires_in,
            message: `New token generated: ${tokenCheck.reason}`,
        };
    }
}

module.exports = TokenService;
