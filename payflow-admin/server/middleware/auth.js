const jwt = require("jsonwebtoken");
const {decryptCached} = require("../services/crypto")
const config = require("../config.js")
const { getAuthCookie } = require("../utils/cookieManager");

const verifyToken = async (req, res, next) => {
    // Only the favicon may skip auth. ("/settlement/generate/report/" was here
    // and is now authenticated; keeping it would be a latent bypass.)
    const exceptionPath = ["/favicon.ico", "/site/image/fevicon.png"];
   
    if (exceptionPath.includes(req.path)) {
      return next();
    }

    // Try to get token from cookie first (new secure method)
    let jwtToken = getAuthCookie(req);
    
    // Fallback to authorization header for backwards compatibility during migration
    if (!jwtToken) {
      const authHeader = req.headers["authorization"];
      if (authHeader) {
        const token = authHeader.split(" ");
        if (token[0] === "Bearer" && token[1]) {
          jwtToken = token[1];
        }
      }
    }
    
    console.log("JWT Token:", jwtToken ? "Token found" : "No token");
    if (!jwtToken) {
      console.log('❌ Auth failed: No token provided for', req.path);
      return res.status(401).json({
        status: false,
        message: "A token is required for authentication",
        code: "TOKEN_MISSING"
      });
    }

    try {
      // Reuse the per-request decrypted token if the rate limiter already
      // decrypted it (see decryptCached); otherwise this decrypts once.
      const decrypt_token = decryptCached(req, jwtToken);
      const decoded = await jwt.verify(decrypt_token, config.JWT_KEY, { algorithms: ["HS256"] });
      req.user = decoded;
      console.log("Decoded User:", req.user?.email || req.user?.id);
    } catch (err) {
      console.error('❌ Token verification failed:', err.message);
      
      // Determine if token expired or invalid
      const isExpired = err.name === 'TokenExpiredError';
      
      return res.status(401).json({
        status: false,
        message: isExpired ? "Token has expired" : "Invalid token",
        code: isExpired ? "TOKEN_EXPIRED" : "TOKEN_INVALID",
        shouldRefresh: isExpired // Client should try refresh token if expired
      });
    }
    return next();
  };
  
  module.exports = verifyToken;