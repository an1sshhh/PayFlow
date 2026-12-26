# Rate Limiting Architecture

## Flow Diagram

```
┌─────────────────────────────────────────────────────────────────┐
│                         Client Request                           │
│                         (IP: 192.168.1.100)                      │
└────────────────────────┬────────────────────────────────────────┘
                         │
                         ▼
┌─────────────────────────────────────────────────────────────────┐
│                    Express Application                           │
│                    (server/app.js)                               │
└────────────────────────┬────────────────────────────────────────┘
                         │
                         ▼
         ┌───────────────────────────────────┐
         │   Request to /api/* endpoint?     │
         └───────────┬───────────────────────┘
                     │ YES
                     ▼
┌─────────────────────────────────────────────────────────────────┐
│              Global API Rate Limiter                             │
│              (100 requests/minute)                               │
│              Key: user:{userId}:{ip} OR ip:{ip}                  │
└────────┬────────────────────────────────────┬───────────────────┘
         │                                     │
         │ PASS (< 100 req/min)               │ FAIL (≥ 100 req/min)
         ▼                                     ▼
┌─────────────────────────┐           ┌──────────────────────────┐
│   Route-Specific Check  │           │   HTTP 429 Response      │
└────────┬────────────────┘           │   "Too many requests"    │
         │                             │   + Rate limit headers   │
         ▼                             └──────────────────────────┘
┌─────────────────────────────────────────────────────────────────┐
│                    Route Matching                                │
├─────────────────────────────────────────────────────────────────┤
│  /api/auth/login                → Auth Rate Limiter (10/15min)  │
│  /api/auth/refresh-token        → Auth Rate Limiter (10/15min)  │
│  /api/auth/update/password      → Password Limiter (10/hour)    │
│  /api/merchant/refund           → Sensitive Limiter (50/2min)   │
│  /api/base/transactionUpdate    → Sensitive Limiter (50/2min)   │
│  /api/upload                    → Upload Limiter (10/15min)     │
│  /api/base/other-endpoints      → (No additional limit)         │
└────────┬────────────────────────────────────┬───────────────────┘
         │                                     │
         │ PASS                                │ FAIL
         ▼                                     ▼
┌─────────────────────────┐           ┌──────────────────────────┐
│   Auth Middleware       │           │   HTTP 429 Response      │
│   (verifyToken)         │           │   Endpoint-specific msg  │
└────────┬────────────────┘           └──────────────────────────┘
         │
         ▼
┌─────────────────────────────────────────────────────────────────┐
│                    Controller/Handler                            │
│                    (Business Logic)                              │
└────────────────────────┬────────────────────────────────────────┘
                         │
                         ▼
┌─────────────────────────────────────────────────────────────────┐
│                    Response to Client                            │
│                    (200/201 + Data)                              │
│                    + Rate limit headers                          │
└─────────────────────────────────────────────────────────────────┘
```

## Key Generation Logic

```
┌─────────────────────────────────────────────────────────────────┐
│                    Rate Limiter Key Generator                    │
└────────────────────────┬────────────────────────────────────────┘
                         │
                         ▼
         ┌───────────────────────────────────┐
         │   Check for JWT Token             │
         │   (Cookie or Authorization Header)│
         └───────────┬───────────────────────┘
                     │
        ┌────────────┴────────────┐
        │                         │
        ▼                         ▼
┌──────────────┐          ┌──────────────┐
│ Token Found  │          │ No Token     │
└──────┬───────┘          └──────┬───────┘
       │                         │
       ▼                         ▼
┌──────────────┐          ┌──────────────────┐
│ Decrypt JWT  │          │ Use IP Address   │
│ Extract User │          │ Format: ip:{ip}  │
└──────┬───────┘          └──────────────────┘
       │
       ▼
┌──────────────────┐
│ Get IP Address   │
│ (Proxy-aware)    │
└──────┬───────────┘
       │
       ▼
┌──────────────────────────┐
│ Key: user:{userId}:{ip}  │
│ Example:                 │
│ user:123:192.168.1.100   │
└──────────────────────────┘
```

## Rate Limit Tiers

```
┌─────────────────────────────────────────────────────────────────┐
│                     Rate Limit Hierarchy                         │
│                     (Strictest to Most Lenient)                  │
└─────────────────────────────────────────────────────────────────┘

    ┌──────────────────────────────────────────┐
    │  TIER 1: Authentication (10/15min)       │  ◀── STRICTEST
    │  • Login attempts                        │
    │  • Token refresh                         │
    │  Purpose: Prevent brute force            │
    └──────────────────┬───────────────────────┘
                       │
    ┌──────────────────▼───────────────────────┐
    │  TIER 2: Password Reset (10/hour)        │
    │  • Password changes                      │
    │  • Forgot password                       │
    │  Purpose: Prevent reset abuse            │
    └──────────────────┬───────────────────────┘
                       │
    ┌──────────────────▼───────────────────────┐
    │  TIER 3: Sensitive Ops (50/2min)        │
    │  • Refunds                               │
    │  • Settlements                           │
    │  • Transaction updates                   │
    │  Purpose: Protect critical operations    │
    └──────────────────┬───────────────────────┘
                       │
    ┌──────────────────▼───────────────────────┐
    │  TIER 4: File Upload (10/15min)          │
    │  • Document uploads                      │
    │  Purpose: Prevent resource exhaustion    │
    └──────────────────┬───────────────────────┘
                       │
    ┌──────────────────▼───────────────────────┐
    │  TIER 5: General API (100/min)           │
    │  • All /api/* routes (baseline)          │
    │  Purpose: General abuse prevention       │
    └──────────────────┬───────────────────────┘
                       │
    ┌──────────────────▼───────────────────────┐
    │  TIER 6: Read-Only (200/min)             │  ◀── MOST LENIENT
    │  • GET requests (future use)             │
    │  Purpose: Allow higher read throughput   │
    └──────────────────────────────────────────┘
```

## Request Processing Example

### Scenario: Login Attempt

```
1. Client sends POST /api/auth/login
   └─ IP: 203.0.113.45
   └─ No auth token (first login)

2. Global API Limiter (100/min)
   └─ Key: ip:203.0.113.45
   └─ Count: 15/100 ✓ PASS

3. Auth Rate Limiter (10/15min)
   └─ Key: ip:203.0.113.45
   └─ Count: 2/10 ✓ PASS

4. Request proceeds to controller
   └─ User authenticated successfully

5. Response with headers:
   ├─ RateLimit-Limit: 10
   ├─ RateLimit-Remaining: 8
   ├─ RateLimit-Reset: 1642249200
   └─ Status: 200 OK
```

### Scenario: Refund Request (Authenticated)

```
1. Client sends POST /api/merchant/refund
   └─ IP: 203.0.113.45
   └─ JWT Token: user_id=123

2. Global API Limiter (100/min)
   └─ Key: user:123:203.0.113.45
   └─ Count: 45/100 ✓ PASS

3. Sensitive Ops Limiter (50/2min)
   └─ Key: user:123:203.0.113.45
   └─ Count: 42/50 ✓ PASS

4. Auth Middleware
   └─ Token verified ✓

5. Request proceeds to refund controller
   └─ Refund processed

6. Response with headers:
   ├─ RateLimit-Limit: 50
   ├─ RateLimit-Remaining: 8
   └─ Status: 200 OK
```

### Scenario: Rate Limit Exceeded

```
1. Client sends POST /api/auth/login (11th attempt)
   └─ IP: 203.0.113.45

2. Global API Limiter (100/min)
   └─ Count: 20/100 ✓ PASS

3. Auth Rate Limiter (10/15min)
   └─ Count: 11/10 ✗ FAIL

4. Rate limit handler triggered

5. Response:
   ├─ Status: 429 Too Many Requests
   ├─ RateLimit-Limit: 10
   ├─ RateLimit-Remaining: 0
   ├─ RateLimit-Reset: 1642249200
   └─ Body: {
         "status": false,
         "message": "Too many authentication attempts...",
         "retryAfter": "2026-01-15T10:45:00.000Z",
         "error": "RATE_LIMIT_EXCEEDED"
       }
```

## IP Detection Logic

```
┌─────────────────────────────────────────────────────────────────┐
│                    IP Address Detection                          │
│                    (Proxy-Aware)                                 │
└─────────────────────────────────────────────────────────────────┘

Request Headers Analysis:
┌────────────────────────────────────┐
│ X-Forwarded-For: 203.0.113.45,     │  ◀── Priority 1
│                  10.0.0.1           │     (First IP = Real Client)
└────────────────────────────────────┘
                │
                ├─ Split by comma
                └─ Take first IP: 203.0.113.45
                
┌────────────────────────────────────┐
│ X-Real-IP: 203.0.113.45            │  ◀── Priority 2
└────────────────────────────────────┘

┌────────────────────────────────────┐
│ req.connection.remoteAddress       │  ◀── Priority 3
│ (Direct connection)                │
└────────────────────────────────────┘

Result: IP = 203.0.113.45
```

## Security Layers

```
┌─────────────────────────────────────────────────────────────────┐
│                     Defense in Depth                             │
└─────────────────────────────────────────────────────────────────┘

Layer 1: Network/WAF (External)
├─ DDoS protection
├─ Firewall rules
└─ Geographic blocking

Layer 2: Global Rate Limiting ◀── IMPLEMENTED
├─ 100 req/min per user/IP
├─ Applied to all /api/* routes
└─ Baseline protection

Layer 3: Endpoint-Specific Limiting ◀── IMPLEMENTED
├─ Auth: 10/15min
├─ Password Reset: 10/hour
├─ Sensitive Ops: 50/2min
└─ Uploads: 10/15min

Layer 4: Authentication ◀── EXISTING
├─ JWT token verification
├─ User permissions
└─ Role-based access

Layer 5: Business Logic ◀── EXISTING
├─ Input validation
├─ Authorization checks
└─ Transaction verification
```

---

**This architecture provides comprehensive protection against:**
- ✅ Brute force attacks
- ✅ DDoS attempts
- ✅ API abuse
- ✅ Resource exhaustion
- ✅ Credential stuffing
- ✅ Account enumeration
