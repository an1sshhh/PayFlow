# API Rate Limiting Implementation

## Overview

This implementation provides comprehensive API rate limiting to address VAPT (Vulnerability Assessment and Penetration Testing) security requirements. It protects against:

- **Brute force attacks** on authentication endpoints
- **DDoS attacks** through request flooding
- **API abuse** from excessive usage
- **Resource exhaustion** from upload spam

## Rate Limiting Strategy

### 1. Authentication Endpoints (Strictest)
**Applied to:** `/api/auth/login`, `/api/auth/refresh-token`
- **Limit:** 10 requests per 15 minutes
- **Purpose:** Prevent brute force password attacks
- **Key:** Combined IP + User ID

### 2. Password Reset Endpoints
**Applied to:** `/api/auth/update/password`, `/api/auth/update/forgotpassword`, etc.
- **Limit:** 10 requests per hour
- **Purpose:** Prevent password reset abuse
- **Key:** Combined IP + User ID

### 3. General API Endpoints
**Applied to:** All `/api/*` routes
- **Limit:** 100 requests per minute per user
- **Purpose:** General protection against API abuse
- **Key:** Combined IP + User ID (or IP only for unauthenticated)

### 4. Sensitive Operations Endpoints
**Applied to:** `/api/merchant/refund`, `/api/base/transactionUpdate`, etc.
- **Limit:** 50 requests per 2 minutes
- **Purpose:** Protect critical business operations
- **Key:** Combined IP + User ID

### 5. File Upload Endpoints
**Applied to:** `/api/upload`
- **Limit:** 10 uploads per 15 minutes
- **Purpose:** Prevent resource exhaustion
- **Key:** Combined IP + User ID

## Implementation Details

### Key Generation Logic
Rate limits are enforced based on:
1. **Authenticated Users:** `user:{userId}:{ip}` - Prevents users from bypassing limits by switching IPs
2. **Unauthenticated Users:** `ip:{ip}` - IP-based limiting for anonymous requests

### IP Detection
The system correctly identifies client IPs behind proxies by checking:
- `X-Forwarded-For` header (first IP)
- `X-Real-IP` header
- Direct connection IP

### Response Headers
When rate limiting is active, the following headers are returned:
- `RateLimit-Limit` - Maximum requests allowed
- `RateLimit-Remaining` - Requests remaining in window
- `RateLimit-Reset` - Time when the limit resets

### Error Response (HTTP 429)
```json
{
  "status": false,
  "message": "Too many requests. Please try again later.",
  "retryAfter": "2026-01-15T10:30:00.000Z",
  "error": "RATE_LIMIT_EXCEEDED"
}
```

## Files Modified/Created

1. **Created:** `/server/middleware/rateLimiter.js` - Rate limiting middleware
2. **Modified:** `/server/app.js` - Applied global rate limiting
3. **Modified:** `/server/routes/auth.js` - Applied strict rate limiting to auth endpoints

## Configuration Options

### Adjusting Limits
To modify rate limits, edit `/server/middleware/rateLimiter.js`:

```javascript
// Example: Increase general API limit
const apiRateLimiter = rateLimit({
    windowMs: 1 * 60 * 1000,  // Time window
    max: 150,                  // Change from 100 to 150
    // ... other options
});
```

### Whitelisting IPs
To whitelist internal services, modify the `skipRateLimit` function:

```javascript
const skipRateLimit = (req) => {
    const whitelistedIPs = ['10.0.0.1', '192.168.1.100'];
    const clientIP = req.ip;
    return whitelistedIPs.includes(clientIP);
};
```

### Adding Endpoint-Specific Limits
For sensitive operations on specific routes:

```javascript
const { sensitiveOperationsRateLimiter } = require('../middleware/rateLimiter');

// In your route file
router.post('/critical-operation', 
    verifyToken, 
    sensitiveOperationsRateLimiter, 
    controller.criticalOperation
);
```

## Testing Rate Limits

### Test Authentication Endpoint
```bash
# Send 11 requests in quick succession (should get 429 on 11th)
for i in {1..11}; do
  curl -X POST http://localhost:3000/api/auth/login \
    -H "Content-Type: application/json" \
    -d '{"username":"test","password":"test"}'
  echo "\nRequest $i completed"
done
```

### Test General API Endpoint
```bash
# Send 101 requests in one minute (should get 429 on 101st)
for i in {1..101}; do
  curl http://localhost:3000/api/base/some-endpoint
done
```

## Monitoring

### Recommended Monitoring
1. **Track 429 responses** in application logs
2. **Monitor rate limit headers** in API responses
3. **Set up alerts** for excessive rate limit violations
4. **Review user patterns** to adjust limits appropriately

### Log Analysis
Rate limit violations are logged with:
- Client IP address
- User ID (if authenticated)
- Endpoint hit
- Number of requests made

## Security Best Practices

✅ **Implemented:**
- Multi-layered rate limiting (by endpoint sensitivity)
- Combined IP + User tracking (IPv6 compatible)
- Secure key generation
- Proper error messages (no sensitive info leaked)
- Standard rate limit headers

✅ **Recommended Additional Measures:**
- Set up distributed rate limiting with Redis for multi-server deployments
- Implement CAPTCHA after repeated rate limit violations
- Use WAF (Web Application Firewall) for network-level protection
- Monitor and analyze rate limit patterns regularly

## Distributed Setup (Future Enhancement)

For production environments with multiple servers, consider using Redis as a shared store:

```javascript
const RedisStore = require('rate-limit-redis');
const redis = require('redis');
const client = redis.createClient();

const apiRateLimiter = rateLimit({
    store: new RedisStore({
        client: client,
        prefix: 'rl:',
    }),
    // ... other options
});
```

## VAPT Compliance

This implementation addresses the following VAPT requirements:

✅ Rate limiting based on IP address (IPv4 and IPv6)
✅ Rate limiting based on authenticated user
✅ Endpoint-specific sensitivity limits
✅ Lower limits for authentication APIs (10 per 15 min)
✅ Password reset protection (10 per hour)
✅ Sensitive operations protection (50 per 2 min)
✅ Reasonable limits for general APIs (100 per min)
✅ Upload limits (10 per 15 min)
✅ Protection against brute force attacks
✅ Protection against DDoS attempts
✅ Resource exhaustion prevention

## Support

For questions or issues:
- Review rate limiter middleware: `/server/middleware/rateLimiter.js`
- Check application logs for rate limit violations
- Adjust limits based on legitimate usage patterns
