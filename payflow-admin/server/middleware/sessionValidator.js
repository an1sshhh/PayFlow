const SessionService = require("../services/sessionService");
const jwt = require("jsonwebtoken");
const { decrypt } = require("../services/crypto");
const config = require("../config");
const { getAuthCookie } = require("../utils/cookieManager");

/**
 * Middleware to validate concurrent sessions
 * Checks if the session is still active before allowing access
 * Applied globally to enforce session limits
 */
const validateSession = async (req, res, next) => {
    try {
        // Skip validation for public/exception paths
        const exceptionPaths = [
            "/favicon.ico",
            "/site/image/fevicon.png",
            "/api/auth/login",
            "/api/auth/refresh-token",
            "/api/auth/logout",
            "/api/auth/update/forgotpassword",
            "/api/auth/update/password/verify",
            "/api/auth/update/merchantpassword",
            "/api/auth/user/reset",
            "/api/base/sendOTPVerify",
            "/api/base/checkotp",
            "/api/base/resendOtpCount"
        ];

        // Check if current path matches any exception (exact match or starts with)
        const shouldSkip = exceptionPaths.some(path =>
            req.path === path || req.path.startsWith(path) || req.originalUrl === path || req.originalUrl.startsWith(path)
        );

        if (shouldSkip) {
            console.log(`Session validator: Skipping validation for ${req.path}`);
            return next();
        }

        // Get token (same logic as auth middleware)
        let jwtToken = getAuthCookie(req);

        if (!jwtToken) {
            const authHeader = req.headers["authorization"];
            if (authHeader) {
                const token = authHeader.split(" ");
                if (token[0] === "Bearer" && token[1]) {
                    jwtToken = token[1];
                }
            }
        }

        // If no token, skip session validation (auth middleware will handle)
        if (!jwtToken) {
            return next();
        }

        // Validate the session AND refresh last-activity in one DB round trip
        // (previously an isSessionActive findOne followed by an updateActivity
        // updateOne — two sequential queries on every authenticated request).
        const isActive = await SessionService.validateAndTouchSession(jwtToken);

        if (!isActive) {
            console.log(`⚠ Session is no longer active or expired (${req.method} ${req.originalUrl})`);

            // Use the centralized cookie manager for consistency
            const { clearAuthCookies } = require('../utils/cookieManager');
            clearAuthCookies(res);

            return res.status(401).json({
                status: false,
                message: "Your session has expired or was terminated. Please login again.",
                code: "SESSION_EXPIRED",
                shouldLogout: true, // Client should call logout API only, no retry or refresh
                skipTokenRefresh: true // Do not attempt to refresh token
            });
        }

        // Session validated and last-activity refreshed above in one round trip.
        // Continue to next middleware
        next();
    } catch (error) {
        console.error("Error in session validation middleware:", error);
        // Don't block the request on validation errors, let auth middleware handle it
        next();
    }
};

module.exports = validateSession;
