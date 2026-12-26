/**
 * Cookie Manager Utility
 * Handles secure cookie operations for authentication tokens
 */

const config = require('../config');

/**
 * Set authentication token in httpOnly cookie
 * @param {Object} res - Express response object
 * @param {string} token - Authentication token to store
 * @param {string} cookieName - Name of the cookie (default: 'auth_token')
 */
function setAuthCookie(res, token, cookieName = 'auth_token') {
    // const isProduction = process.env.NODE_ENV === 'PROD' || process.env.NODE_ENV === 'UAT' || process.env.NODE_ENV === 'SIT';
    res.cookie(cookieName, token, {
        httpOnly: true,           // Prevents JavaScript access - XSS protection
        secure: true,      // Only send over HTTPS in production
        sameSite: 'strict',       // CSRF protection
        maxAge: 1 * 60 * 60 * 1000, // 1 hour
        path: '/',
    });
}

/**
 * Set refresh token in httpOnly cookie
 * @param {Object} res - Express response object
 * @param {string} token - Refresh token to store
 */
function setRefreshCookie(res, token) {
    // const isProduction = process.env.NODE_ENV === 'PROD' || process.env.NODE_ENV === 'UAT' || process.env.NODE_ENV === 'SIT';
    res.cookie('refreshToken', token, {
        httpOnly: true,
        secure: true,
        sameSite: 'strict',
        maxAge: 1 * 60 * 60 * 1000, // 1 hour
        path: '/', // Available to all endpoints
    });
}

/**
 * Get authentication token from cookie
 * @param {Object} req - Express request object
 * @param {string} cookieName - Name of the cookie (default: 'auth_token')
 * @returns {string|null} Token or null if not found
 */
function getAuthCookie(req, cookieName = 'auth_token') {
    return req.cookies[cookieName] || null;
}

/**
 * Get refresh token from cookie
 * @param {Object} req - Express request object
 * @returns {string|null} Refresh token or null if not found
 */
function getRefreshCookie(req) {
    return req.cookies['refreshToken'] || null;
}

/**
 * Clear authentication cookies
 * @param {Object} res - Express response object
 */
function clearAuthCookies(res) {
    // const isProduction = process.env.NODE_ENV === 'PROD' || process.env.NODE_ENV === 'UAT' || process.env.NODE_ENV === 'SIT';
    res.clearCookie('auth_token', {
        httpOnly: true,
        secure: true,
        sameSite: 'strict',
        path: '/',
    });

    // Clear both old and new cookie names for backward compatibility
    res.clearCookie('refreshToken', {
        httpOnly: true,
        secure: true,
        sameSite: 'strict',
        path: '/',
    });


}

module.exports = {
    setAuthCookie,
    setRefreshCookie,
    getAuthCookie,
    getRefreshCookie,
    clearAuthCookies
};
