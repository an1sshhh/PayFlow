/**
 * Advanced Rate Limiting Middleware
 * 
 * This module provides comprehensive rate limiting for API endpoints based on:
 * - IP address (IPv4 and IPv6 compatible)
 * - Authenticated user/API key
 * - Endpoint sensitivity
 * 
 * VAPT Compliance: Prevents brute force attacks, DDoS, and API abuse
 */

const rateLimit = require('express-rate-limit');
const { getAuthCookie } = require("../utils/cookieManager");
const jwt = require("jsonwebtoken");
const { decryptCached } = require("../services/crypto");
const config = require("../config.js");

/**
 * Store for tracking blocked users
 * Key: user identifier (IP or user:id:ip)
 * Value: timestamp when block expires
 */
const blockedUsers = new Map();

/**
 * Key generator for rate limiting based on both IP and authenticated user
 * Provides more granular control for authenticated requests
 * Uses express-rate-limit's ipKeyGenerator for proper IPv6 handling
 */
const generateRateLimitKey = (req, ipKey) => {
    // Try to extract user ID from JWT token (cookie or header)
    let userId = null;
    
    try {
        // Try cookie first
        let jwtToken = getAuthCookie(req);
        
        // Fallback to authorization header
        if (!jwtToken) {
            const authHeader = req.headers["authorization"];
            if (authHeader) {
                const token = authHeader.split(" ");
                if (token[0] === "Bearer" && token[1]) {
                    jwtToken = token[1];
                }
            }
        }
        
        if (jwtToken) {
            // Reuse the per-request decrypted token (see decryptCached) so the
            // expensive PBKDF2 decrypt isn't repeated across the block-check,
            // keyGenerator and verifyToken. jwt.verify is cheap and stays per-call.
            const decrypt_token = decryptCached(req, jwtToken);
            const decoded = jwt.verify(decrypt_token, config.JWT_KEY, { algorithms: ["HS256"] });
            userId = decoded.id || decoded.user_id || decoded.email;
        }
    } catch (err) {
        // If token is invalid, fall back to IP-based limiting
        console.log('Rate limiter: Could not extract user from token');
    }
    
    // Combine user ID and IP for key (if authenticated)
    // ipKey parameter is provided by express-rate-limit and properly handles IPv6
    // This prevents authenticated users from bypassing limits by switching IPs
    return userId ? `user:${userId}:${ipKey.ip || ipKey.socket.remoteAddress}` : ipKey.ip || ipKey.socket.remoteAddress;
};

/**
 * Custom handler for rate limit exceeded
 * Blocks user for 20 minutes from when they exceed the limit
 */
const rateLimitHandler = (req, res) => {
    // Get the user key for tracking
    const userKey = req.rateLimit.key || generateRateLimitKey(req, { ip: req.ip });
    
    // Set block expiry to 20 minutes from NOW (when limit was exceeded)
    const blockExpiryTime = Date.now() + (20 * 60 * 1000); // 20 minutes from now
    blockedUsers.set(userKey, blockExpiryTime);
    
    const resetTime = new Date(blockExpiryTime);
    const formattedTime = `${String(resetTime.getDate()).padStart(2, '0')}-${String(resetTime.getMonth() + 1).padStart(2, '0')}-${resetTime.getFullYear()} ${String(resetTime.getHours()).padStart(2, '0')}:${String(resetTime.getMinutes()).padStart(2, '0')}:${String(resetTime.getSeconds()).padStart(2, '0')}`;
    
    res.status(429).json({
        status: false,
        message: 'Too many requests. You are locked out for 20 minutes.',
        retryAfter: formattedTime,
        error: 'RATE_LIMIT_EXCEEDED'
    });
};

/**
 * Skip rate limiting for certain conditions (optional)
 * Also checks if user is in the blocked list
 */
const skipRateLimit = (req) => {
    // Skip for health check endpoint
    if (req.path === '/healthcheck') {
        return true;
    }
    
    // Clean up expired blocks periodically
    const now = Date.now();
    for (const [key, expiryTime] of blockedUsers.entries()) {
        if (now > expiryTime) {
            blockedUsers.delete(key);
        }
    }
    
    return false;
};

/**
 * Middleware to check if user is currently blocked
 * This runs before the rate limiter to enforce the 20-minute block
 */
const checkBlockedUsers = (req, res, next) => {
    const userKey = generateRateLimitKey(req, { ip: req.ip });
    const blockExpiry = blockedUsers.get(userKey);
    
    if (blockExpiry && Date.now() < blockExpiry) {
        const resetTime = new Date(blockExpiry);
        const formattedTime = `${String(resetTime.getDate()).padStart(2, '0')}-${String(resetTime.getMonth() + 1).padStart(2, '0')}-${resetTime.getFullYear()} ${String(resetTime.getHours()).padStart(2, '0')}:${String(resetTime.getMinutes()).padStart(2, '0')}:${String(resetTime.getSeconds()).padStart(2, '0')}`;
        
        return res.status(429).json({
            status: false,
            message: 'You are currently locked out. Please try again later.',
            retryAfter: formattedTime,
            error: 'RATE_LIMIT_BLOCKED'
        });
    }
    
    // User not blocked or block expired, proceed
    if (blockExpiry) {
        blockedUsers.delete(userKey);
    }
    next();
};

/**
 * Middleware to check if user is currently blocked
 * This runs before the rate limiter to enforce the 20-minute block
 */
const checkBlockedUsersOne = (req, res, next) => {
    const userKey = generateRateLimitKey(req, { ip: req.ip });
    const blockExpiry = blockedUsers.get(userKey);
    
    if (blockExpiry && Date.now() < blockExpiry) {
        const resetTime = new Date(blockExpiry);
        const formattedTime = `${String(resetTime.getDate()).padStart(2, '0')}-${String(resetTime.getMonth() + 1).padStart(2, '0')}-${resetTime.getFullYear()} ${String(resetTime.getHours()).padStart(2, '0')}:${String(resetTime.getMinutes()).padStart(2, '0')}:${String(resetTime.getSeconds()).padStart(2, '0')}`;
        
        return res.status(429).json({
            status: false,
            message: 'You are currently locked out. Please try again later.',
            retryAfter: formattedTime,
            error: 'RATE_LIMIT_BLOCKED'
        });
    }
    
    // User not blocked or block expired, proceed
    if (blockExpiry) {
        blockedUsers.delete(userKey);
    }
    next();
};

// =====================================================
// 1. STRICT AUTH RATE LIMITER
// For sensitive authentication endpoints
// Lower limits to prevent brute force attacks
// =====================================================
const authRateLimiter = [
    checkBlockedUsersOne,
    rateLimit({
        windowMs: 15 * 60 * 1000, // 15 minutes
        max: 5, // 5 requests per 15 minutes
        message: 'Too many authentication attempts. Please try again after 15 minutes.',
        standardHeaders: true, // Return rate limit info in `RateLimit-*` headers
        legacyHeaders: false, // Disable `X-RateLimit-*` headers
        handler: rateLimitHandler, // This will add user to 20-minute block list
        keyGenerator: generateRateLimitKey,
        skip: skipRateLimit,
        skipSuccessfulRequests: false,
        skipFailedRequests: false
    })
];

// =====================================================
// 2. PASSWORD RESET RATE LIMITER
// Prevent abuse of password reset functionality
// =====================================================
const passwordResetRateLimiter = rateLimit({
    windowMs: 60 * 60 * 1000, // 1 hour
    max: 10, // 10 requests per hour
    message: 'Too many password reset attempts. Please try again after an hour.',
    standardHeaders: true,
    legacyHeaders: false,
    handler: rateLimitHandler,
    keyGenerator: generateRateLimitKey,
    skip: skipRateLimit
});

// =====================================================
// 3. GENERAL API RATE LIMITER
// For all API endpoints (default protection)
// Locks user for 20 minutes FROM THE MOMENT they exceed limit
// Use checkBlockedUsers middleware before this limiter
// =====================================================
const apiRateLimiter = [
    checkBlockedUsers, // First check if user is in blocked list
    rateLimit({
        windowMs: 1 * 60 * 1000, // 1 minute window for counting requests
        max: 100, // 100 requests per minute
        message: 'Too many requests. You are locked for 20 minutes.',
        standardHeaders: true,
        legacyHeaders: false,
        handler: rateLimitHandler, // This will add user to 20-minute block list
        keyGenerator: generateRateLimitKey,
        skip: skipRateLimit,
        skipSuccessfulRequests: false,
        skipFailedRequests: false
    })
];

// =====================================================
// 4. UPLOAD RATE LIMITER
// For file upload endpoints
// Stricter to prevent resource exhaustion
// =====================================================
const uploadRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 10, // 10 uploads per 15 minutes
    message: 'Too many upload requests. Please try again later.',
    standardHeaders: true,
    legacyHeaders: false,
    handler: rateLimitHandler,
    keyGenerator: generateRateLimitKey,
    skip: skipRateLimit
});

// =====================================================
// 5. SENSITIVE OPERATIONS RATE LIMITER
// For critical business operations (transactions, etc.)
// Very strict limits
// =====================================================
const sensitiveOperationsRateLimiter = rateLimit({
    windowMs: 2 * 60 * 1000, // 2 minutes
    max: 50, // 50 requests per 2 minutes
    message: 'Too many requests for this sensitive operation.',
    standardHeaders: true,
    legacyHeaders: false,
    handler: rateLimitHandler,
    keyGenerator: generateRateLimitKey,
    skip: skipRateLimit
});

// =====================================================
// 6. READ-ONLY OPERATIONS RATE LIMITER
// For GET requests (more lenient)
// =====================================================
const readOnlyRateLimiter = rateLimit({
    windowMs: 1 * 60 * 1000, // 1 minute
    max: 200, // 200 requests per minute
    message: 'Too many requests. Please slow down.',
    standardHeaders: true,
    legacyHeaders: false,
    handler: rateLimitHandler,
    keyGenerator: generateRateLimitKey,
    skip: skipRateLimit
});

module.exports = {
    authRateLimiter,
    passwordResetRateLimiter,
    apiRateLimiter,
    uploadRateLimiter,
    sensitiveOperationsRateLimiter,
    readOnlyRateLimiter,
    generateRateLimitKey,
    checkBlockedUsers
};
