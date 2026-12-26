# Session Management Architecture

## System Architecture

```
┌─────────────────────────────────────────────────────────────────────┐
│                         CLIENT DEVICES                               │
│  ┌──────────┐    ┌──────────┐    ┌──────────┐    ┌──────────┐     │
│  │ Chrome   │    │ Firefox  │    │  Safari  │    │  Mobile  │     │
│  │ Device 1 │    │ Device 2 │    │ Device 3 │    │ Device 4 │     │
│  └────┬─────┘    └────┬─────┘    └────┬─────┘    └────┬─────┘     │
└───────┼──────────────┼──────────────┼──────────────┼──────────────┘
        │              │              │              │
        └──────────────┴──────────────┴──────────────┘
                            │
                            ▼
        ┌───────────────────────────────────────────────┐
        │         AUTHENTICATION MIDDLEWARE              │
        │  ┌─────────────────────────────────────────┐  │
        │  │  1. Verify JWT Token                    │  │
        │  │  2. Validate Session Active Status      │  │
        │  │  3. Update Last Activity                │  │
        │  └─────────────────────────────────────────┘  │
        └───────────────────┬───────────────────────────┘
                            │
                            ▼
        ┌───────────────────────────────────────────────┐
        │         SESSION SERVICE LAYER                  │
        │  ┌─────────────────────────────────────────┐  │
        │  │  • createSession()                      │  │
        │  │  • enforceSessionLimit()                │  │
        │  │  • isSessionActive()                    │  │
        │  │  • updateActivity()                     │  │
        │  │  • deactivateSession()                  │  │
        │  │  • getActiveSessions()                  │  │
        │  │  • cleanupUserSessions()                │  │
        │  └─────────────────────────────────────────┘  │
        └───────────────────┬───────────────────────────┘
                            │
                            ▼
        ┌───────────────────────────────────────────────┐
        │         DATABASE LAYER (MongoDB)               │
        │  ┌─────────────────────────────────────────┐  │
        │  │  Collection: user_sessions              │  │
        │  │  ├─ userId (indexed)                    │  │
        │  │  ├─ email (indexed)                     │  │
        │  │  ├─ sessionToken (unique, indexed)      │  │
        │  │  ├─ refreshToken                        │  │
        │  │  ├─ deviceInfo                          │  │
        │  │  ├─ isActive (indexed)                  │  │
        │  │  ├─ lastActivity (indexed)              │  │
        │  │  └─ expiresAt (TTL indexed)             │  │
        │  └─────────────────────────────────────────┘  │
        └───────────────────────────────────────────────┘
```

## Login Flow Diagram

```
┌──────────┐
│  START   │
└────┬─────┘
     │
     ▼
┌─────────────────────────┐
│ User Submits Credentials│
└────────┬────────────────┘
         │
         ▼
┌─────────────────────────┐      ┌──────────────┐
│ Validate Credentials    │─────▶│  Auth Failed │
└────────┬────────────────┘      └──────────────┘
         │ ✓ Valid
         ▼
┌─────────────────────────┐
│ Generate JWT Tokens     │
│  - Access Token         │
│  - Refresh Token        │
└────────┬────────────────┘
         │
         ▼
┌─────────────────────────────────────┐
│ CREATE SESSION                      │
│  • Capture device info              │
│  • Store encrypted tokens           │
│  • Record IP address                │
│  • Set expiry date                  │
└────────┬────────────────────────────┘
         │
         ▼
┌─────────────────────────────────────┐
│ CHECK ACTIVE SESSION COUNT          │
└────────┬────────────────────────────┘
         │
         ▼
    ┌────────┐
    │Count >=│
    │ Limit? │
    └───┬────┘
        │
    ┌───┴───┐
    │       │
    NO      YES
    │       │
    │       ▼
    │  ┌──────────────────────────┐
    │  │ AUTO-TERMINATE OLD       │
    │  │  • Sort by lastActivity  │
    │  │  • Keep newest N-1       │
    │  │  • Deactivate oldest     │
    │  └──────────┬───────────────┘
    │             │
    └────┬────────┘
         │
         ▼
┌─────────────────────────┐
│ CREATE NEW SESSION      │
│  • Store in database    │
│  • Track device info    │
└────────┬────────────────┘
         │
         ▼
┌─────────────────────────┐
│ CLEANUP OLD SESSIONS    │
│  • Remove inactive      │
│  • Remove expired       │
└────────┬────────────────┘
         │
         ▼
┌─────────────────────────┐
│ Store Tokens in Cookies │
│  • httpOnly             │
│  • secure               │
│  • sameSite             │
└────────┬────────────────┘
         │
         ▼
┌─────────────────────────┐
│   LOGIN SUCCESSFUL      │
└─────────────────────────┘
```

## Request Validation Flow

```
┌──────────────────┐
│ API Request      │
└────────┬─────────┘
         │
         ▼
┌─────────────────────────┐
│ Extract Token           │
│  • Cookie (preferred)   │
│  • Header (fallback)    │
└────────┬────────────────┘
         │
         ▼
    ┌────────┐
    │ Token  │
    │ Exists?│
    └───┬────┘
        │
    ┌───┴───┐
    │       │
    NO      YES
    │       │
    │       ▼
    │  ┌─────────────────────┐
    │  │ Verify JWT          │
    │  │  • Check signature  │
    │  │  • Check expiry     │
    │  └────────┬────────────┘
    │           │
    │           ▼
    │  ┌──────────────────────────┐
    │  │ VALIDATE SESSION         │
    │  │  • Check exists          │
    │  │  • Check isActive        │
    │  │  • Check expiresAt       │
    │  └────────┬─────────────────┘
    │           │
    │      ┌────┴────┐
    │      │         │
    │    VALID    INVALID
    │      │         │
    │      │         ▼
    │      │    ┌─────────────────┐
    │      │    │ Return 401      │
    │      │    │ SESSION_EXPIRED │
    │      │    └─────────────────┘
    │      │
    │      ▼
    │  ┌─────────────────────┐
    │  │ Update Activity     │
    │  │  • lastActivity     │
    │  └────────┬────────────┘
    │           │
    └────┬──────┘
         │
         ▼
┌─────────────────────────┐
│ Process Request         │
└─────────────────────────┘
```

## Session Limit Enforcement

```
┌────────────────────────────────────────────────┐
│              ACTIVE SESSIONS                   │
│  (MAX_CONCURRENT_SESSIONS = 1)                 │
└────────────────────────────────────────────────┘

Before New Login:
┌──────────┬──────────┐
│ Device 1 │ Device 2 │
│ (active) │ (trying) │
│  ACTIVE  │  LOGIN   │
└──────────┴──────────┘

During Login Process:
┌──────────┬──────────┐
│ Device 1 │ Device 2 │
│ (active) │ (trying) │
│TERMINATE │  CREATE  │
└──────────┴──────────┘

After Enforcement:
┌──────────┬──────────┐
│ Device 1 │ Device 2 │
│ (oldest) │ (newest) │
│ INACTIVE │  ACTIVE  │
│    ❌    │    ✅    │
└──────────┴──────────┘

Result: Device 1 automatically logged out
       Device 2 login succeeds
       Device 1 gets "Session Expired" on next request
```

## Database Index Strategy

```
user_sessions Collection
│
├─ userId_1_isActive_1_lastActivity_-1  (Compound Index)
│  └─ Fast queries for active sessions sorted by activity
│
├─ sessionToken_1  (Unique Index)
│  └─ Fast token lookup and validation
│
├─ expiresAt_1  (TTL Index)
│  └─ Automatic cleanup of expired sessions
│
├─ email_1  (Index)
│  └─ User session queries by email
│
└─ isActive_1  (Index)
   └─ Filter active/inactive sessions
```

## Configuration Flow

```
.env File
    │
    ├─ MAX_CONCURRENT_SESSIONS ─────┐
    ├─ SESSION_EXPIRY_DAYS ─────────┤
    └─ ENFORCE_SESSION_LIMIT ───────┤
                                     │
                                     ▼
                            ┌────────────────┐
                            │   config.js    │
                            └────────┬───────┘
                                     │
                    ┌────────────────┼────────────────┐
                    │                │                │
                    ▼                ▼                ▼
            ┌──────────────┐  ┌──────────────┐  ┌──────────────┐
            │Session       │  │Login         │  │Session       │
            │Service       │  │Controller    │  │Validator     │
            └──────────────┘  └──────────────┘  └──────────────┘
```

## API Endpoints Map

```
Authentication Routes (/api/auth)
│
├─ POST /login
│  └─ Creates new session, enforces limit
│
├─ POST /logout
│  └─ Deactivates current session
│
├─ GET /sessions/active
│  └─ Returns list of active sessions
│
├─ POST /sessions/revoke/:sessionId
│  └─ Deactivates specific session
│
└─ POST /sessions/revoke-all
   └─ Deactivates all sessions except current
```

## Error Handling Flow

```
Request → Middleware
             │
        ┌────┴────┐
        │         │
    SUCCESS    ERROR
        │         │
        │         ├─ No Token → 401 Unauthorized
        │         ├─ Invalid JWT → 401 Invalid Token
        │         ├─ Inactive Session → 401 SESSION_EXPIRED
        │         ├─ Expired Session → 401 SESSION_EXPIRED
        │         └─ Not Found → 401 SESSION_EXPIRED
        │
        ▼
   Continue Request
```

## Session Lifecycle

```
   CREATE                ACTIVE              INACTIVE            DELETE
      │                    │                    │                  │
      ├─ New Login         ├─ API Requests     ├─ Logout          ├─ Cleanup
      │                    ├─ Activity Update  ├─ Limit Exceeded  │
      │                    │                    ├─ Manual Revoke  │
      └──────▶ Store ──────┴──────▶ Validate ──┴──────▶ Mark ────┴──▶ Remove
                                                         Inactive      (TTL)
```

## Security Layers

```
┌──────────────────────────────────────────────────────┐
│                   Security Layers                    │
├──────────────────────────────────────────────────────┤
│  1. httpOnly Cookies    │ Prevents XSS attacks       │
│  2. JWT Verification    │ Ensures token integrity    │
│  3. Session Validation  │ Checks active status       │
│  4. Activity Tracking   │ Identifies stale sessions  │
│  5. Expiry Management   │ Automatic cleanup          │
│  6. Device Fingerprint  │ Track login devices        │
│  7. IP Logging          │ Security monitoring        │
│  8. Manual Revocation   │ User control               │
└──────────────────────────────────────────────────────┘
```

---

This architecture ensures:
- ✅ Scalable session management
- ✅ Secure token handling
- ✅ Fast session validation
- ✅ Automatic cleanup
- ✅ User control over sessions
- ✅ Comprehensive tracking
